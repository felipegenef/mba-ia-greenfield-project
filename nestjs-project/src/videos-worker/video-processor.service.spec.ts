import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';
import { VideoProcessorService } from './video-processor.service';

jest.mock('node:child_process', () => ({
  ...jest.requireActual<object>('node:child_process'),
  execFile: jest.fn(),
}));

jest.mock('node:fs', () => ({
  ...jest.requireActual<object>('node:fs'),
  createReadStream: jest.fn(),
  createWriteStream: jest.fn(),
}));

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual<object>('node:fs/promises'),
  mkdir: jest.fn(),
  readdir: jest.fn(),
  rm: jest.fn(),
}));

const execFileMock = execFile as unknown as jest.Mock;
const createReadStreamMock = createReadStream as unknown as jest.Mock;
const createWriteStreamMock = createWriteStream as unknown as jest.Mock;
const mkdirMock = jest.mocked(mkdir);
const readdirMock = jest.mocked(readdir);
const rmMock = jest.mocked(rm);

type AnyS3Command = { input: unknown };

const VIDEO_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const ORIGINAL_KEY = `videos/${CHANNEL_ID}/${VIDEO_ID}/original.mp4`;
const TMP_DIR = `/tmp/video-worker-test-unit/${VIDEO_ID}`;

const storageConfigStub: ConfigType<typeof storageConfig> = {
  endpoint: 'http://minio:9000',
  accessKey: 'minio-key',
  secretKey: 'minio-secret',
  bucket: 'streamtube',
  region: 'us-east-1',
  maxVideoSizeBytes: 10737418240,
  uploadPartSizeBytes: 104857600,
  presignPartsExpiration: 3600,
  presignPlaylistExpiration: 600,
  presignThumbnailExpiration: 3600,
  presignDownloadExpiration: 900,
};

const videosConfigStub: ConfigType<typeof videosConfig> = {
  processingStaleMinutes: 15,
  sweepIntervalMinutes: 5,
  thumbnailTimestampFraction: 0.1,
  hlsTargetHeight: 720,
  workerTmpDir: '/tmp/video-worker-test-unit',
};

const probeJson = JSON.stringify({
  format: { duration: '2.000000' },
  streams: [{ codec_type: 'video', width: 1280, height: 720 }],
});

function makeVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: VIDEO_ID,
    channel_id: CHANNEL_ID,
    title: 'test video',
    description: null,
    slug: 'test-video-abcd1234',
    status: VideoStatus.PROCESSING,
    upload_id: null,
    upload_parts_count: null,
    original_key: ORIGINAL_KEY,
    original_mime_type: 'video/mp4',
    original_size_bytes: 1024,
    thumbnail_key: null,
    hls_playlist_key: null,
    duration_seconds: null,
    width: null,
    height: null,
    error_message: null,
    processing_started_at: new Date(),
    uploaded_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
    channel: undefined,
    ...overrides,
  } as unknown as Video;
}

describe('VideoProcessorService', () => {
  let service: VideoProcessorService;
  let videos: { findOneBy: jest.Mock; update: jest.Mock };
  let sendMock: jest.Mock;

  /** Inputs of every command of the given class sent through the client. */
  function sentInputs(
    commandType: abstract new (...args: never[]) => AnyS3Command,
  ): Record<string, unknown>[] {
    return (sendMock.mock.calls as unknown as AnyS3Command[][])
      .map((call) => call[0])
      .filter((cmd): cmd is AnyS3Command => cmd instanceof commandType)
      .map((cmd) => cmd.input as Record<string, unknown>);
  }

  /** Args of the i-th execFile invocation. */
  function execCall(index: number): [string, string[]] {
    const [command, args] = execFileMock.mock.calls[index] as [
      string,
      string[],
    ];
    return [command, args];
  }

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessorService,
        {
          provide: getRepositoryToken(Video),
          useValue: {
            findOneBy: jest.fn(),
            update: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: storageConfig.KEY, useValue: storageConfigStub },
        { provide: videosConfig.KEY, useValue: videosConfigStub },
      ],
    }).compile();

    service = moduleRef.get(VideoProcessorService);
    videos = moduleRef.get(getRepositoryToken(Video));
    sendMock = jest.fn();
    // Default behavior for the whole pipeline: the original comes back as a
    // stream, uploads resolve. Individual tests override when needed.
    sendMock.mockImplementation((command: unknown) => {
      if (command instanceof GetObjectCommand) {
        return Promise.resolve({
          Body: Readable.from([Buffer.from('mp4-bytes')]),
        });
      }
      return Promise.resolve({});
    });
    // The real S3Client was built in the constructor; swap the instance so
    // commands can be captured without a live connection.
    Object.defineProperty(service, 's3', { value: { send: sendMock } });

    mkdirMock.mockResolvedValue(undefined);
    rmMock.mockResolvedValue(undefined);
    readdirMock.mockResolvedValue([
      'playlist.m3u8',
      'seg000.ts',
      'seg001.ts',
      'not-an-artifact.txt',
    ] as never);
    createWriteStreamMock.mockImplementation(() => new PassThrough());
    createReadStreamMock.mockImplementation(() =>
      Readable.from([Buffer.from('bytes')]),
    );

    execFileMock.mockImplementation(
      (
        command: string,
        _args: string[],
        _opts: unknown,
        callback: (err: Error | null, stdout: string, stderr: string) => void,
      ) => {
        if (command === 'ffprobe') callback(null, probeJson, '');
        else callback(null, '', '');
        return undefined;
      },
    );
  });

  describe('guards', () => {
    it('should skip silently when the video does not exist', async () => {
      videos.findOneBy.mockResolvedValue(null);

      await expect(service.process(VIDEO_ID)).resolves.toBeUndefined();

      expect(execFileMock).not.toHaveBeenCalled();
      expect(sendMock).not.toHaveBeenCalled();
      expect(videos.update).not.toHaveBeenCalled();
    });

    it('should skip when the video is already ready (idempotency)', async () => {
      videos.findOneBy.mockResolvedValue(
        makeVideo({ status: VideoStatus.READY }),
      );

      await expect(service.process(VIDEO_ID)).resolves.toBeUndefined();

      expect(execFileMock).not.toHaveBeenCalled();
      expect(sendMock).not.toHaveBeenCalled();
      expect(videos.update).not.toHaveBeenCalled();
    });

    it('should fail the video when the original key is missing', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo({ original_key: null }));

      await expect(service.process(VIDEO_ID)).rejects.toThrow(
        /no original file key/,
      );

      expect(execFileMock).not.toHaveBeenCalled();
      expect(videos.update).toHaveBeenCalledWith(
        { id: VIDEO_ID },
        {
          status: VideoStatus.ERROR,
          error_message: expect.stringContaining(
            'no original file key',
          ) as string,
        },
      );
      // The guard fires before the pipeline creates any tmp dir, so there is
      // nothing to clean up.
      expect(rmMock).not.toHaveBeenCalled();
    });
  });

  describe('command construction', () => {
    it('should probe with ffprobe using an argument array and no shell', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.process(VIDEO_ID);

      const [command, args] = execCall(0);
      expect(command).toBe('ffprobe');
      expect(args).toEqual([
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        `${TMP_DIR}/original.mp4`,
      ]);
    });

    it('should generate the thumbnail at duration * thumbnail fraction (min 0)', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.process(VIDEO_ID);

      const [, args] = execCall(1);
      expect(args.slice(0, 2)).toEqual(['-y', '-ss']);
      expect(Number(args[2])).toBeCloseTo(0.2, 6);
      expect(args.slice(3)).toEqual([
        '-i',
        `${TMP_DIR}/original.mp4`,
        '-frames:v',
        '1',
        '-f',
        'image2',
        `${TMP_DIR}/thumb.jpg`,
      ]);
    });

    it('should transcode to HLS with the configured target height', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.process(VIDEO_ID);

      const [, args] = execCall(2);
      expect(args).toEqual([
        '-y',
        '-i',
        `${TMP_DIR}/original.mp4`,
        '-vf',
        'scale=-2:720',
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
        `${TMP_DIR}/hls/seg%03d.ts`,
        `${TMP_DIR}/hls/playlist.m3u8`,
      ]);
    });
  });

  describe('happy path', () => {
    it('should stream the original from MinIO to the tmp dir', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      sendMock.mockImplementation((command: AnyS3Command) => {
        if (command instanceof GetObjectCommand) {
          return Promise.resolve({
            Body: Readable.from([Buffer.from('mp4-bytes')]),
          });
        }
        return Promise.resolve({});
      });

      await service.process(VIDEO_ID);

      const inputs = sentInputs(GetObjectCommand);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toEqual({ Bucket: 'streamtube', Key: ORIGINAL_KEY });
      expect(createWriteStreamMock).toHaveBeenCalledWith(
        `${TMP_DIR}/original.mp4`,
      );
    });

    it('should upload the thumbnail to thumbnails/{channelId}/{videoId}.jpg', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.process(VIDEO_ID);

      const thumbnailInputs = sentInputs(PutObjectCommand).filter(
        (input) => input.Key === `thumbnails/${CHANNEL_ID}/${VIDEO_ID}.jpg`,
      );
      expect(thumbnailInputs).toHaveLength(1);
      expect(thumbnailInputs[0]).toMatchObject({
        Bucket: 'streamtube',
        ContentType: 'image/jpeg',
      });
    });

    it('should upload the playlist and every HLS segment with the right content types', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.process(VIDEO_ID);

      const keys = sentInputs(PutObjectCommand).map((input) => input.Key);
      expect(keys).toEqual([
        `thumbnails/${CHANNEL_ID}/${VIDEO_ID}.jpg`,
        `videos/${CHANNEL_ID}/${VIDEO_ID}/hls/playlist.m3u8`,
        `videos/${CHANNEL_ID}/${VIDEO_ID}/hls/seg000.ts`,
        `videos/${CHANNEL_ID}/${VIDEO_ID}/hls/seg001.ts`,
      ]);

      const contentTypes = sentInputs(PutObjectCommand).map(
        (input) => input.ContentType,
      );
      expect(contentTypes).toEqual([
        'image/jpeg',
        'application/vnd.apple.mpegurl',
        'video/mp2t',
        'video/mp2t',
      ]);
    });

    it('should finish with a single UPDATE to ready carrying probe data and keys', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());

      await service.process(VIDEO_ID);

      expect(videos.update).toHaveBeenCalledTimes(1);
      expect(videos.update).toHaveBeenCalledWith(
        { id: VIDEO_ID },
        {
          status: VideoStatus.READY,
          duration_seconds: 2,
          width: 1280,
          height: 720,
          thumbnail_key: `thumbnails/${CHANNEL_ID}/${VIDEO_ID}.jpg`,
          hls_playlist_key: `videos/${CHANNEL_ID}/${VIDEO_ID}/hls/playlist.m3u8`,
        },
      );
      expect(rmMock).toHaveBeenCalledWith(TMP_DIR, {
        recursive: true,
        force: true,
      });
    });
  });

  describe('failure path', () => {
    it('should mark the video error, clean the tmp dir and rethrow on pipeline failure', async () => {
      videos.findOneBy.mockResolvedValue(makeVideo());
      sendMock.mockImplementation((command: AnyS3Command) => {
        if (command instanceof GetObjectCommand) {
          return Promise.resolve({
            Body: Readable.from([Buffer.from('mp4-bytes')]),
          });
        }
        return Promise.resolve({});
      });
      execFileMock.mockImplementation(
        (
          _command: string,
          _args: string[],
          _opts: unknown,
          callback: (err: Error | null, stdout: string, stderr: string) => void,
        ) => {
          callback(
            Object.assign(new Error('spawn failed'), { code: 1 }),
            '',
            '',
          );
          return undefined;
        },
      );

      await expect(service.process(VIDEO_ID)).rejects.toThrow(/ffprobe failed/);

      expect(videos.update).toHaveBeenCalledWith(
        { id: VIDEO_ID },
        {
          status: VideoStatus.ERROR,
          error_message: expect.stringContaining('ffprobe failed') as string,
        },
      );
      expect(rmMock).toHaveBeenCalledWith(TMP_DIR, {
        recursive: true,
        force: true,
      });
    });
  });
});
