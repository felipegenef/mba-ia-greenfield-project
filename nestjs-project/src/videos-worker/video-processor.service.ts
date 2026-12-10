import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { ConfigType } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';

interface ProbeOutput {
  format?: { duration?: string };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
  }>;
}

/** Result of a finished ffprobe run, ready for the single final UPDATE. */
interface ProbeMetadata {
  rawDuration: number;
  durationSeconds: number;
  width: number;
  height: number;
}

/** Max bytes captured from a child process' stdout/stderr (probe JSON + ffmpeg stderr). */
const MAX_CHILD_BUFFER_BYTES = 10 * 1024 * 1024;
/** error_message is a summary, not a full ffmpeg log dump. */
const MAX_ERROR_MESSAGE_LENGTH = 500;

/**
 * The video processing pipeline (TD-04, SI-03.7 core): download the original
 * from MinIO, probe it with ffprobe, generate thumbnail + HLS with ffmpeg,
 * upload the artifacts back and finish with ONE idempotent UPDATE to `ready`.
 *
 * Invocations are idempotent per videoId: an unknown video is skipped
 * silently, an already-`ready` video is skipped, and the terminal state is a
 * single UPDATE. Any pipeline failure marks the video `error` with a short
 * message, cleans the tmp dir, and re-throws so the caller decides
 * nack/DLQ (TD-07). No presigned URLs server-side: the MinIO SDK
 * authenticates with the storage config credentials.
 */
@Injectable()
export class VideoProcessorService implements OnModuleDestroy {
  private readonly logger = new Logger(VideoProcessorService.name);
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    @Inject(storageConfig.KEY)
    private readonly storage: ConfigType<typeof storageConfig>,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {
    this.bucket = storage.bucket;
    // Same client pattern as VideosStorageService: forcePathStyle is
    // mandatory for MinIO and WHEN_REQUIRED keeps the SDK's crc32 checksums
    // off requests MinIO releases reject.
    this.s3 = new S3Client({
      region: storage.region,
      endpoint: storage.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: storage.accessKey,
        secretAccessKey: storage.secretKey,
      },
    });
  }

  onModuleDestroy(): void {
    this.s3.destroy();
  }

  /**
   * Processes one video end to end.
   *
   * @returns resolves when the video reached `ready` (or was skipped).
   * @throws the original pipeline error after having marked the video
   *   `error` — the caller (consumer) decides ack/nack/DLQ.
   */
  async process(videoId: string): Promise<void> {
    const video = await this.videos.findOneBy({ id: videoId });

    if (!video) {
      this.logger.warn(`video ${videoId} not found — skipping`);
      return;
    }
    if (video.status === VideoStatus.READY) {
      this.logger.log(`video ${videoId} already ready — skipping (idempotent)`);
      return;
    }
    if (!video.original_key) {
      const err = new Error(`video ${videoId} has no original file key`);
      await this.markError(video, err);
      throw err;
    }

    const tmpDir = `${this.config.workerTmpDir}/${videoId}`;
    try {
      await this.runPipeline(video, video.original_key, tmpDir);
    } catch (err) {
      await this.markError(video, err);
      throw err;
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  /** Runs download → probe → thumbnail → HLS → uploads → final UPDATE. */
  private async runPipeline(
    video: Video,
    originalKey: string,
    tmpDir: string,
  ): Promise<void> {
    const { channel_id: channelId, id: videoId } = video;

    await mkdir(tmpDir, { recursive: true });
    const originalPath = `${tmpDir}/original.${extractExtension(originalKey)}`;
    await this.downloadOriginal(originalKey, originalPath);

    const probe = await this.probeOriginal(originalPath);

    const thumbnailPath = `${tmpDir}/thumb.jpg`;
    await this.run('ffmpeg', [
      '-y',
      '-ss',
      String(
        Math.max(0, probe.rawDuration * this.config.thumbnailTimestampFraction),
      ),
      '-i',
      originalPath,
      '-frames:v',
      '1',
      '-f',
      'image2',
      thumbnailPath,
    ]);

    const hlsDir = `${tmpDir}/hls`;
    await mkdir(hlsDir, { recursive: true });
    await this.run('ffmpeg', [
      '-y',
      '-i',
      originalPath,
      '-vf',
      `scale=-2:${this.config.hlsTargetHeight}`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-c:a',
      'aac',
      '-hls_time',
      '6',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      `${hlsDir}/seg%03d.ts`,
      `${hlsDir}/playlist.m3u8`,
    ]);

    const thumbnailKey = `thumbnails/${channelId}/${videoId}.jpg`;
    await this.uploadFile(thumbnailKey, thumbnailPath, 'image/jpeg');

    const hlsKeys = await this.uploadHlsArtifacts(channelId, videoId, hlsDir);

    // Terminal state: a single idempotent UPDATE with every artifact.
    await this.videos.update(
      { id: videoId },
      {
        status: VideoStatus.READY,
        duration_seconds: probe.durationSeconds,
        width: probe.width,
        height: probe.height,
        thumbnail_key: thumbnailKey,
        hls_playlist_key: hlsKeys.playlistKey,
      },
    );
    this.logger.log(`video ${videoId} processed — status ready`);
  }

  /** Streams the original object from MinIO to the local tmp file. */
  private async downloadOriginal(
    key: string,
    destinationPath: string,
  ): Promise<void> {
    const response = await this.s3.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    await pipeline(
      response.Body as Readable,
      createWriteStream(destinationPath),
    );
  }

  /**
   * `ffprobe -v quiet -print_format json -show_format -show_streams <file>`
   * via execFile with an argument array (no shell).
   */
  private async probeOriginal(originalPath: string): Promise<ProbeMetadata> {
    const { stdout } = await this.run('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      originalPath,
    ]);

    let parsed: ProbeOutput;
    try {
      parsed = JSON.parse(stdout) as ProbeOutput;
    } catch {
      throw new Error(`ffprobe returned invalid JSON for ${originalPath}`);
    }

    const rawDuration = Number(parsed.format?.duration);
    const videoStream = parsed.streams?.find(
      (stream) => stream.codec_type === 'video',
    );
    if (
      !Number.isFinite(rawDuration) ||
      !videoStream?.width ||
      !videoStream?.height
    ) {
      throw new Error(
        `ffprobe could not read video metadata from ${originalPath}`,
      );
    }

    return {
      rawDuration,
      durationSeconds: Math.round(rawDuration) || 0,
      width: videoStream.width,
      height: videoStream.height,
    };
  }

  /** Uploads playlist.m3u8 + every seg*.ts of the HLS dir to the video prefix. */
  private async uploadHlsArtifacts(
    channelId: string,
    videoId: string,
    hlsDir: string,
  ): Promise<{ playlistKey: string }> {
    const files = await readdir(hlsDir);
    const playlistKey = `videos/${channelId}/${videoId}/hls/playlist.m3u8`;

    for (const file of files) {
      if (file !== 'playlist.m3u8' && !/^seg\d+\.ts$/.test(file)) continue;

      const key = `videos/${channelId}/${videoId}/hls/${file}`;
      const contentType = file.endsWith('.m3u8')
        ? 'application/vnd.apple.mpegurl'
        : 'video/mp2t';
      await this.uploadFile(key, `${hlsDir}/${file}`, contentType);
    }

    return { playlistKey };
  }

  /** Puts one local file into the bucket with the given content type. */
  private async uploadFile(
    key: string,
    filePath: string,
    contentType: string,
  ): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: createReadStream(filePath),
        ContentType: contentType,
      }),
    );
  }

  /** Marks the video as terminally failed with a short error message. */
  private async markError(video: Video, err: unknown): Promise<void> {
    const message = summarizeError(err);
    try {
      await this.videos.update(
        { id: video.id },
        { status: VideoStatus.ERROR, error_message: message },
      );
      this.logger.error(`video ${video.id} failed: ${message}`);
    } catch (updateErr) {
      // Never mask the original pipeline error with a bookkeeping failure.
      this.logger.error(
        `could not mark video ${video.id} as error: ${summarizeError(updateErr)}`,
      );
    }
  }

  /** execFile with an argument array and no shell, promisified. */
  private run(
    command: 'ffprobe' | 'ffmpeg',
    args: string[],
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        { maxBuffer: MAX_CHILD_BUFFER_BYTES },
        (error, stdout, stderr) => {
          if (error) {
            reject(
              new Error(
                `${command} failed (exit ${error.code ?? 'unknown'}): ${summarizeError(stderr || error)}`,
              ),
            );
            return;
          }
          resolve({ stdout: String(stdout), stderr: String(stderr) });
        },
      );
    });
  }
}

/** Bucket key file extension without the dot, defaulting to mp4. */
function extractExtension(key: string): string {
  const dot = key.lastIndexOf('.');
  if (dot <= 0 || dot === key.length - 1) return 'mp4';
  const ext = key.slice(dot + 1);
  return /^[A-Za-z0-9]{1,10}$/.test(ext) ? ext : 'mp4';
}

/** One-line, bounded error summary for the `error_message` column. */
function summarizeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${collapsed.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…`
    : collapsed;
}
