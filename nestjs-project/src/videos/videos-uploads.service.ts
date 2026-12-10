import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import type { JwtPayload } from '../auth/auth.types';
import { Video } from './entities/video.entity';
import { VideoStatus } from './enums/video-status.enum';
import { extensionForMime } from './video-mime.util';
import {
  InvalidPartListException,
  UploadNotInitializedException,
  UploadStateConflictException,
  VideoNotOwnedException,
  VideoNotFoundException,
} from './video.exceptions';
import { VideosQueuePublisherService } from './videos-queue-publisher.service';
import type { CompletedPart, PresignedPart } from './videos-storage.service';
import { VideosStorageService } from './videos-storage.service';

export interface UploadHandshakeResponse {
  uploadId: string;
  key: string;
  parts: PresignedPart[];
}

export interface CompletedUploadResponse {
  id: string;
  slug: string;
  status: VideoStatus;
}

@Injectable()
export class VideosUploadsService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly dataSource: DataSource,
    private readonly storage: VideosStorageService,
    private readonly publisher: VideosQueuePublisherService,
    @Inject(storageConfig.KEY)
    private readonly storageConfigValue: ConfigType<typeof storageConfig>,
  ) {}

  /** Finds the video and enforces that it belongs to the caller's channel. */
  private async findOwnedVideoOrThrow(
    videoId: string,
    user: JwtPayload,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      relations: { channel: true },
    });
    if (!video) throw new VideoNotFoundException();
    if (video.channel.user_id !== user.sub) throw new VideoNotOwnedException();
    return video;
  }

  /**
   * Opens (or idempotently reuses) the multipart session and returns one
   * presigned URL per part. The client PUTs each part directly to MinIO.
   */
  async startUpload(
    videoId: string,
    user: JwtPayload,
  ): Promise<UploadHandshakeResponse> {
    const video = await this.findOwnedVideoOrThrow(videoId, user);

    // Idempotent re-start: an open session on a draft is reused as-is
    // (re-presigned; the original session in MinIO stays valid).
    if (video.upload_id && video.original_key) {
      if (video.status !== VideoStatus.DRAFT) {
        throw new UploadStateConflictException();
      }
      const storedCount = video.upload_parts_count ?? 1;
      // presignParts derives the count from ceil(size / partSize); sizing by
      // the stored count re-signs exactly the same part numbers.
      const resignedSize =
        storedCount * this.storageConfigValue.uploadPartSizeBytes;
      const parts = await this.storage.presignParts(
        video.original_key,
        video.upload_id,
        resignedSize,
      );

      return { uploadId: video.upload_id, key: video.original_key, parts };
    }

    if (video.status !== VideoStatus.DRAFT) {
      throw new UploadStateConflictException();
    }
    if (video.original_size_bytes == null || video.original_mime_type == null) {
      throw new UploadStateConflictException(
        'Video has no declared size or MIME type for the upload',
      );
    }

    const key = `videos/${video.channel_id}/${video.id}/original.${extensionForMime(video.original_mime_type)}`;
    const { uploadId } = await this.storage.createMultipartUpload(
      key,
      video.original_mime_type,
    );
    const partCount = this.partCountFor(video.original_size_bytes);

    await this.videoRepository.update(video.id, {
      upload_id: uploadId,
      upload_parts_count: partCount,
      original_key: key,
    });

    const parts = await this.storage.presignParts(
      key,
      uploadId,
      video.original_size_bytes,
    );

    return { uploadId, key, parts };
  }

  /**
   * Completes the multipart session, records the real size, moves the video
   * to `processing` and publishes the job — strictly AFTER the commit.
   */
  async completeUpload(
    videoId: string,
    user: JwtPayload,
    parts: CompletedPart[],
  ): Promise<CompletedUploadResponse> {
    const video = await this.findOwnedVideoOrThrow(videoId, user);

    if (!video.upload_id || !video.original_key) {
      throw new UploadNotInitializedException();
    }
    if (video.status !== VideoStatus.DRAFT) {
      throw new UploadStateConflictException();
    }

    this.validatePartList(parts, video.upload_parts_count ?? 0);

    await this.storage.completeMultipartUpload(
      video.original_key,
      video.upload_id,
      parts,
    );

    const head = await this.storage.headObject(video.original_key);
    if (!head) {
      throw new UploadStateConflictException(
        'Uploaded object is missing after multipart completion',
      );
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.update(Video, video.id, {
        original_size_bytes: head.sizeBytes,
        uploaded_at: new Date(),
        processing_started_at: new Date(),
        status: VideoStatus.PROCESSING,
        upload_id: null,
      });
    });

    // Outside the transaction callback: a rolled-back transaction must not
    // leave a job behind, and a committed one must not wait for the publish.
    // A lost publish is recovered later by the worker's sweep.
    await this.publisher.publishVideoProcessing(video.id);

    const updated = await this.videoRepository.findOneByOrFail({
      id: video.id,
    });

    return { id: updated.id, slug: updated.slug, status: updated.status };
  }

  /** `ceil(size / partSize)`, at least one part. */
  private partCountFor(sizeBytes: number): number {
    return Math.max(
      1,
      Math.ceil(sizeBytes / this.storageConfigValue.uploadPartSizeBytes),
    );
  }

  /**
   * Part list must be non-empty, match the stored part count, carry an ETag
   * per part and be strictly ascending over 1..count.
   */
  private validatePartList(
    parts: CompletedPart[],
    expectedCount: number,
  ): void {
    if (expectedCount <= 0) {
      throw new InvalidPartListException(
        'The multipart session has no expected part count',
      );
    }
    if (parts.length !== expectedCount) {
      throw new InvalidPartListException(
        `Expected ${expectedCount} parts, received ${parts.length}`,
      );
    }

    let previous = 0;
    for (const part of parts) {
      if (
        !Number.isInteger(part.partNumber) ||
        part.partNumber < 1 ||
        part.partNumber > expectedCount
      ) {
        throw new InvalidPartListException(
          `Part number out of range: ${String(part.partNumber)}`,
        );
      }
      if (part.partNumber <= previous) {
        throw new InvalidPartListException(
          'Part numbers must be unique and strictly ascending',
        );
      }
      if (typeof part.etag !== 'string' || part.etag.length === 0) {
        throw new InvalidPartListException(
          `Missing ETag for part ${part.partNumber}`,
        );
      }
      previous = part.partNumber;
    }
  }
}
