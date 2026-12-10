import { Injectable, Inject } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import type { JwtPayload } from '../auth/auth.types';
import { Channel } from '../channels/entities/channel.entity';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video } from './entities/video.entity';
import { VideoStatus } from './enums/video-status.enum';
import { VideoSlugService } from './video-slug.service';
import {
  ChannelNotFoundException,
  VideoInvalidMimeTypeException,
  VideoNotOwnedException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoSlugExhaustedException,
  VideoTooLargeException,
} from './video.exceptions';
import { isAllowedVideoMime } from './video-mime.util';
import { VideosStorageService } from './videos-storage.service';

const PG_UNIQUE_VIOLATION = '23505';
const SLUG_COLUMN = 'slug';
const MAX_SLUG_RETRIES = 5;

export interface CreatedVideoResponse {
  id: string;
  slug: string;
  title: string;
  status: VideoStatus;
}

export interface VideoListItem {
  id: string;
  slug: string;
  title: string;
  status: VideoStatus;
  durationSeconds: number | null;
}

export interface PublicVideoResponse {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  status: VideoStatus;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl?: string;
  playlistUrl?: string;
}

export interface VideoDownloadResponse {
  downloadUrl: string;
  expiresIn: number;
}

export interface PartInput {
  etag: string;
  partNumber: number;
}

function isPgUniqueViolationOnColumn(err: unknown, column: string): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  // pg surfaces driver error code/detail on the error object; TypeORM's type
  // does not expose them, so narrow explicitly here.
  const { code, detail } = err as unknown as {
    code?: unknown;
    detail?: unknown;
  };
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes(column)
  );
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepository: Repository<Channel>,
    private readonly dataSource: DataSource,
    private readonly slugService: VideoSlugService,
    private readonly storage: VideosStorageService,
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

  private async findUserChannelOrThrow(user: JwtPayload): Promise<Channel> {
    const channel = await this.channelRepository.findOneBy({
      user_id: user.sub,
    });
    if (!channel) throw new ChannelNotFoundException();
    return channel;
  }

  /** Creates the draft (pré-cadastro) with a globally unique slug. */
  async createDraft(
    user: JwtPayload,
    dto: CreateVideoDto,
  ): Promise<CreatedVideoResponse> {
    if (dto.sizeBytes > this.storageConfigValue.maxVideoSizeBytes) {
      throw new VideoTooLargeException();
    }
    if (!isAllowedVideoMime(dto.contentType)) {
      throw new VideoInvalidMimeTypeException();
    }

    const channel = await this.findUserChannelOrThrow(user);

    // Declared size/mime persist at draft creation: startUpload derives the
    // part count from them without a client-provided size (API contract #2
    // has an empty request body). HeadObject overwrites the real size on
    // upload completion.
    return this.dataSource.transaction(async (manager) => {
      const videoRepository = manager.getRepository(Video);

      for (let attempt = 0; attempt <= MAX_SLUG_RETRIES; attempt++) {
        const slug = await this.slugService.generateUnique(
          dto.title,
          videoRepository,
        );

        try {
          const video = await videoRepository.save(
            videoRepository.create({
              title: dto.title,
              description: dto.description ?? null,
              slug,
              status: VideoStatus.DRAFT,
              channel_id: channel.id,
              original_mime_type: dto.contentType,
              original_size_bytes: dto.sizeBytes,
            }),
          );

          return {
            id: video.id,
            slug: video.slug,
            title: video.title,
            status: video.status,
          };
        } catch (err) {
          if (!isPgUniqueViolationOnColumn(err, SLUG_COLUMN)) {
            throw err;
          }
          // Concurrent insert between pre-check and save — retry new suffix.
        }
      }

      // Six consecutive 23505 collisions on the same title are practically
      // impossible with the random suffix space; surface them as slug failure.
      throw new VideoSlugExhaustedException();
    });
  }

  /** Public metadata + presigned playback artifacts (playlist only when ready). */
  async getBySlugPublic(slug: string): Promise<PublicVideoResponse> {
    const video = await this.videoRepository.findOneBy({ slug });
    if (!video) throw new VideoNotFoundException();

    const thumbnailUrl = video.thumbnail_key
      ? await this.storage.presignGet(
          video.thumbnail_key,
          this.storageConfigValue.presignThumbnailExpiration,
        )
      : undefined;

    const playlistUrl =
      video.status === VideoStatus.READY && video.hls_playlist_key
        ? await this.storage.presignGet(
            video.hls_playlist_key,
            this.storageConfigValue.presignPlaylistExpiration,
          )
        : undefined;

    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      description: video.description,
      status: video.status,
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      ...(thumbnailUrl && { thumbnailUrl }),
      ...(playlistUrl && { playlistUrl }),
    };
  }

  /** Presigned download URL of the original file (attachment disposition). */
  async getDownloadBySlug(slug: string): Promise<VideoDownloadResponse> {
    const video = await this.videoRepository.findOneBy({ slug });
    if (!video) throw new VideoNotFoundException();

    if (video.status !== VideoStatus.READY || !video.original_key) {
      throw new VideoNotReadyException();
    }

    const key = video.original_key;
    const ext = key.includes('.') ? key.split('.').pop()! : 'bin';
    const downloadUrl = await this.storage.presignDownload(
      key,
      this.storageConfigValue.presignDownloadExpiration,
      `${video.slug}.${ext}`,
    );

    return {
      downloadUrl,
      expiresIn: this.storageConfigValue.presignDownloadExpiration,
    };
  }

  /** Lists the authenticated user's channel videos, newest first. */
  async listByChannel(user: JwtPayload): Promise<VideoListItem[]> {
    const channel = await this.findUserChannelOrThrow(user);

    const videos = await this.videoRepository.find({
      where: { channel_id: channel.id },
      order: { created_at: 'DESC' },
    });

    return videos.map((video) => ({
      id: video.id,
      slug: video.slug,
      title: video.title,
      status: video.status,
      durationSeconds: video.duration_seconds,
    }));
  }

  /** Deletes the storage artifacts (video prefix + thumbnail) and the row. */
  async deleteVideo(videoId: string, user: JwtPayload): Promise<void> {
    const video = await this.findOwnedVideoOrThrow(videoId, user);

    await this.storage.deletePrefix(`videos/${video.channel_id}/${video.id}/`);
    await this.storage.deletePrefix(
      `thumbnails/${video.channel_id}/${video.id}.jpg`,
    );
    await this.videoRepository.delete(video.id);
  }
}
