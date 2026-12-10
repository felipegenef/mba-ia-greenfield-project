import { Test } from '@nestjs/testing';
import type { ConfigType } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import storageConfig from '../config/storage.config';
import { Channel } from '../channels/entities/channel.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './enums/video-status.enum';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoSlugService } from './video-slug.service';
import {
  ChannelNotFoundException,
  VideoInvalidMimeTypeException,
  VideoNotOwnedException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from './video.exceptions';
import { VideosService } from './videos.service';
import { VideosStorageService } from './videos-storage.service';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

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

const OWNER = { sub: 'user-owner-uuid', email: 'owner@example.com' };
const OTHER = { sub: 'user-other-uuid', email: 'other@example.com' };

function draftDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
  return {
    title: 'Meu Vídeo Legal',
    fileName: 'video.mp4',
    contentType: 'video/mp4',
    sizeBytes: 1024,
    ...overrides,
  };
}

function videoEntity(overrides: Partial<Video> = {}): Video {
  return {
    id: 'video-uuid',
    channel_id: 'channel-uuid',
    title: 'Meu Vídeo Legal',
    description: null,
    slug: 'meu-video-legal-ab234567',
    status: VideoStatus.DRAFT,
    upload_id: null,
    upload_parts_count: null,
    original_key: null,
    original_mime_type: 'video/mp4',
    original_size_bytes: 1024,
    thumbnail_key: null,
    hls_playlist_key: null,
    duration_seconds: null,
    width: null,
    height: null,
    error_message: null,
    processing_started_at: null,
    uploaded_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    channel: {
      id: 'channel-uuid',
      name: 'channel',
      nickname: 'channel',
      description: null,
      user_id: OWNER.sub,
      created_at: new Date(),
      updated_at: new Date(),
      user: undefined,
      videos: [],
    },
    ...overrides,
  } as Video;
}

describe('VideosService', () => {
  let service: VideosService;
  let videoRepository: {
    findOne: jest.Mock;
    findOneBy: jest.Mock;
    find: jest.Mock;
    delete: jest.Mock;
  };
  let channelRepository: { findOneBy: jest.Mock };
  let slugRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  let manager: { getRepository: jest.Mock };
  let transactionMock: jest.Mock;
  let storage: {
    presignGet: jest.Mock;
    presignDownload: jest.Mock;
    deletePrefix: jest.Mock;
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        VideoSlugService,
        {
          provide: getRepositoryToken(Video),
          useValue: {
            findOne: jest.fn(),
            findOneBy: jest.fn(),
            find: jest.fn(),
            delete: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(Channel),
          useValue: { findOneBy: jest.fn() },
        },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        {
          provide: VideosStorageService,
          useValue: {
            presignGet: jest.fn(),
            presignDownload: jest.fn(),
            deletePrefix: jest.fn(),
          },
        },
        { provide: storageConfig.KEY, useValue: storageConfigStub },
      ],
    }).compile();

    service = moduleRef.get(VideosService);
    videoRepository = moduleRef.get(getRepositoryToken(Video));
    channelRepository = moduleRef.get(getRepositoryToken(Channel));
    storage = moduleRef.get(VideosStorageService);
    transactionMock = moduleRef.get(DataSource).transaction as jest.Mock;

    slugRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockImplementation((data: Record<string, unknown>) => data),
      save: jest.fn(),
    };
    manager = {
      getRepository: jest.fn().mockReturnValue(slugRepo),
    };
    transactionMock.mockImplementation(
      (cb: (mgr: unknown) => Promise<unknown>) => cb(manager),
    );
  });

  describe('createDraft', () => {
    it('persists the draft with declared mime/size and returns the capability shape', async () => {
      channelRepository.findOneBy.mockResolvedValue({
        id: 'channel-uuid',
        user_id: OWNER.sub,
      });
      slugRepo.save.mockImplementation((data: { title: string }) =>
        Promise.resolve({
          id: 'video-uuid',
          slug: 'meu-video-legal-ab234567',
          title: data.title,
          status: VideoStatus.DRAFT,
        }),
      );

      const result = await service.createDraft(OWNER, draftDto());

      expect(result).toEqual({
        id: 'video-uuid',
        slug: 'meu-video-legal-ab234567',
        title: 'Meu Vídeo Legal',
        status: VideoStatus.DRAFT,
      });
      expect(slugRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          channel_id: 'channel-uuid',
          status: VideoStatus.DRAFT,
          original_mime_type: 'video/mp4',
          original_size_bytes: 1024,
        }),
      );
    });

    it('rejects sizes above the configured maximum with VIDEO_TOO_LARGE', async () => {
      await expect(
        service.createDraft(OWNER, draftDto({ sizeBytes: 10737418241 })),
      ).rejects.toThrow(VideoTooLargeException);
      expect(channelRepository.findOneBy).not.toHaveBeenCalled();
    });

    it('rejects non-video content types with VIDEO_INVALID_MIME', async () => {
      await expect(
        service.createDraft(OWNER, draftDto({ contentType: 'text/plain' })),
      ).rejects.toThrow(VideoInvalidMimeTypeException);
      expect(channelRepository.findOneBy).not.toHaveBeenCalled();
    });

    it('retries with a new slug when the insert hits a slug unique violation', async () => {
      channelRepository.findOneBy.mockResolvedValue({
        id: 'channel-uuid',
        user_id: OWNER.sub,
      });
      const duplicate = Object.assign(
        new QueryFailedError('insert', [], new Error('duplicate key')),
        {
          code: '23505',
          detail: 'Key (slug)=(meu-video-legal-ab234567) already exists.',
        },
      );
      slugRepo.save
        .mockRejectedValueOnce(duplicate)
        .mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: 'video-uuid', ...data }),
        );

      const result = await service.createDraft(OWNER, draftDto());

      expect(slugRepo.save).toHaveBeenCalledTimes(2);
      const firstSlug = (slugRepo.save.mock.calls[0] as [{ slug: string }])[0]
        .slug;
      const secondSlug = (result as { slug: string }).slug;
      expect(secondSlug).not.toBe(firstSlug);
      expect(secondSlug.startsWith('meu-video-legal-')).toBe(true);
    });

    it('throws CHANNEL_NOT_FOUND when the user has no channel', async () => {
      channelRepository.findOneBy.mockResolvedValue(null);

      await expect(service.createDraft(OWNER, draftDto())).rejects.toThrow(
        ChannelNotFoundException,
      );
    });
  });

  describe('getBySlugPublic', () => {
    it('throws VIDEO_NOT_FOUND for an unknown slug', async () => {
      videoRepository.findOneBy.mockResolvedValue(null);

      await expect(service.getBySlugPublic('nope')).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('returns draft metadata without playback URLs', async () => {
      videoRepository.findOneBy.mockResolvedValue(videoEntity());

      const result = await service.getBySlugPublic('meu-video-legal-ab234567');

      expect(result).toEqual({
        id: 'video-uuid',
        slug: 'meu-video-legal-ab234567',
        title: 'Meu Vídeo Legal',
        description: null,
        status: VideoStatus.DRAFT,
        durationSeconds: null,
        width: null,
        height: null,
      });
      expect(result.playlistUrl).toBeUndefined();
      expect(result.thumbnailUrl).toBeUndefined();
      expect(storage.presignGet).not.toHaveBeenCalled();
    });

    it('presigns the playlist (stream TTL) only when the video is ready', async () => {
      videoRepository.findOneBy.mockResolvedValue(
        videoEntity({
          status: VideoStatus.READY,
          hls_playlist_key: 'videos/c/v/hls/playlist.m3u8',
          thumbnail_key: 'thumbnails/c/v.jpg',
          duration_seconds: 61,
          width: 1280,
          height: 720,
        }),
      );
      storage.presignGet.mockImplementation((key: string) =>
        Promise.resolve(
          key.includes('playlist')
            ? 'https://minio/playlist-signed'
            : 'https://minio/thumb-signed',
        ),
      );

      const result = await service.getBySlugPublic('slug');

      expect(result.playlistUrl).toBe('https://minio/playlist-signed');
      expect(result.thumbnailUrl).toBe('https://minio/thumb-signed');
      expect(result.durationSeconds).toBe(61);
      expect(storage.presignGet).toHaveBeenCalledWith(
        'thumbnails/c/v.jpg',
        3600,
      );
      expect(storage.presignGet).toHaveBeenCalledWith(
        'videos/c/v/hls/playlist.m3u8',
        600,
      );
    });

    it('omits playlistUrl for a ready video without an hls key', async () => {
      videoRepository.findOneBy.mockResolvedValue(
        videoEntity({ status: VideoStatus.READY }),
      );

      const result = await service.getBySlugPublic('slug');

      expect(result.playlistUrl).toBeUndefined();
    });
  });

  describe('getDownloadBySlug', () => {
    it('throws VIDEO_NOT_FOUND for an unknown slug', async () => {
      videoRepository.findOneBy.mockResolvedValue(null);

      await expect(service.getDownloadBySlug('nope')).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('throws VIDEO_NOT_READY while the video is a draft', async () => {
      videoRepository.findOneBy.mockResolvedValue(videoEntity());

      await expect(service.getDownloadBySlug('slug')).rejects.toThrow(
        VideoNotReadyException,
      );
      expect(storage.presignDownload).not.toHaveBeenCalled();
    });

    it('presigns the original with attachment filename slug.ext and the download TTL', async () => {
      videoRepository.findOneBy.mockResolvedValue(
        videoEntity({
          status: VideoStatus.READY,
          original_key: 'videos/c1/v1/original.webm',
        }),
      );
      storage.presignDownload.mockResolvedValue('https://minio/signed-dl');

      const result = await service.getDownloadBySlug(
        'meu-video-legal-ab234567',
      );

      expect(result).toEqual({
        downloadUrl: 'https://minio/signed-dl',
        expiresIn: 900,
      });
      expect(storage.presignDownload).toHaveBeenCalledWith(
        'videos/c1/v1/original.webm',
        900,
        'meu-video-legal-ab234567.webm',
      );
    });
  });

  describe('listByChannel', () => {
    it('lists only the caller channel videos mapped to the list item shape', async () => {
      channelRepository.findOneBy.mockResolvedValue({
        id: 'channel-uuid',
        user_id: OWNER.sub,
      });
      videoRepository.find.mockResolvedValue([
        videoEntity({ id: 'v2', duration_seconds: 30 }),
        videoEntity({ id: 'v1' }),
      ]);

      const result = await service.listByChannel(OWNER);

      expect(videoRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { channel_id: 'channel-uuid' },
          order: { created_at: 'DESC' },
        }),
      );
      expect(result).toEqual([
        {
          id: 'v2',
          slug: 'meu-video-legal-ab234567',
          title: 'Meu Vídeo Legal',
          status: VideoStatus.DRAFT,
          durationSeconds: 30,
        },
        {
          id: 'v1',
          slug: 'meu-video-legal-ab234567',
          title: 'Meu Vídeo Legal',
          status: VideoStatus.DRAFT,
          durationSeconds: null,
        },
      ]);
    });

    it('throws CHANNEL_NOT_FOUND when the user has no channel', async () => {
      channelRepository.findOneBy.mockResolvedValue(null);

      await expect(service.listByChannel(OWNER)).rejects.toThrow(
        ChannelNotFoundException,
      );
    });
  });

  describe('deleteVideo', () => {
    it('deletes the video prefix, the thumbnail and the row for the owner', async () => {
      videoRepository.findOne.mockResolvedValue(videoEntity());

      await service.deleteVideo('video-uuid', OWNER);

      expect(storage.deletePrefix).toHaveBeenNthCalledWith(
        1,
        'videos/channel-uuid/video-uuid/',
      );
      expect(storage.deletePrefix).toHaveBeenNthCalledWith(
        2,
        'thumbnails/channel-uuid/video-uuid.jpg',
      );
      expect(videoRepository.delete).toHaveBeenCalledWith('video-uuid');
    });

    it('throws VIDEO_NOT_FOUND for an unknown video', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      await expect(service.deleteVideo('missing', OWNER)).rejects.toThrow(
        VideoNotFoundException,
      );
      expect(storage.deletePrefix).not.toHaveBeenCalled();
    });

    it('throws VIDEO_NOT_OWNED when another user owns the channel', async () => {
      videoRepository.findOne.mockResolvedValue(videoEntity());

      await expect(service.deleteVideo('video-uuid', OTHER)).rejects.toThrow(
        VideoNotOwnedException,
      );
      expect(videoRepository.delete).not.toHaveBeenCalled();
    });
  });
});
