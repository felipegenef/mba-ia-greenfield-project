import { Test } from '@nestjs/testing';
import type { ConfigType } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import storageConfig from '../config/storage.config';
import { Video } from './entities/video.entity';
import { VideoStatus } from './enums/video-status.enum';
import {
  InvalidPartListException,
  UploadNotInitializedException,
  UploadStateConflictException,
  VideoNotOwnedException,
  VideoNotFoundException,
} from './video.exceptions';
import { VideosQueuePublisherService } from './videos-queue-publisher.service';
import { VideosUploadsService } from './videos-uploads.service';
import { VideosStorageService } from './videos-storage.service';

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
const TEN_GB = 10737418240;
const PART_SIZE = 104857600;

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

describe('VideosUploadsService', () => {
  let service: VideosUploadsService;
  let videoRepository: {
    findOne: jest.Mock;
    update: jest.Mock;
    findOneByOrFail: jest.Mock;
  };
  let transactionMock: jest.Mock;
  let storage: {
    createMultipartUpload: jest.Mock;
    presignParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    abortMultipartUpload: jest.Mock;
    headObject: jest.Mock;
  };
  let publisher: { publishVideoProcessing: jest.Mock };
  /** Records the order of side effects for the publish-after-commit rule. */
  let callOrder: string[];

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosUploadsService,
        {
          provide: getRepositoryToken(Video),
          useValue: {
            findOne: jest.fn(),
            update: jest.fn(),
            findOneByOrFail: jest.fn(),
          },
        },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        {
          provide: VideosStorageService,
          useValue: {
            createMultipartUpload: jest.fn(),
            presignParts: jest.fn(),
            completeMultipartUpload: jest.fn(),
            abortMultipartUpload: jest.fn(),
            headObject: jest.fn(),
          },
        },
        {
          provide: VideosQueuePublisherService,
          useValue: { publishVideoProcessing: jest.fn() },
        },
        { provide: storageConfig.KEY, useValue: storageConfigStub },
      ],
    }).compile();

    service = moduleRef.get(VideosUploadsService);
    videoRepository = moduleRef.get(getRepositoryToken(Video));
    storage = moduleRef.get(VideosStorageService);
    publisher = moduleRef.get(VideosQueuePublisherService);
    transactionMock = moduleRef.get(DataSource).transaction as jest.Mock;

    callOrder = [];
    transactionMock.mockImplementation(
      async (cb: (mgr: unknown) => Promise<unknown>) => {
        callOrder.push('transaction');
        return cb({ update: jest.fn().mockResolvedValue(undefined) });
      },
    );
    storage.createMultipartUpload.mockImplementation(() => {
      callOrder.push('createMultipartUpload');
      return Promise.resolve({ uploadId: 'upload-1' });
    });
    storage.presignParts.mockImplementation(() => {
      callOrder.push('presignParts');
      return Promise.resolve([]);
    });
    storage.completeMultipartUpload.mockImplementation(() => {
      callOrder.push('completeMultipartUpload');
      return Promise.resolve();
    });
    storage.headObject.mockImplementation(() => {
      callOrder.push('headObject');
      return Promise.resolve({ sizeBytes: 3072 });
    });
    publisher.publishVideoProcessing.mockImplementation(() => {
      callOrder.push('publish');
      return Promise.resolve(true);
    });
  });

  describe('startUpload', () => {
    it('throws VIDEO_NOT_FOUND for an unknown video', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      await expect(service.startUpload('missing', OWNER)).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('throws VIDEO_NOT_OWNED for another user channel', async () => {
      videoRepository.findOne.mockResolvedValue(videoEntity());

      await expect(service.startUpload('video-uuid', OTHER)).rejects.toThrow(
        VideoNotOwnedException,
      );
    });

    it('throws UPLOAD_STATE_CONFLICT for a non-draft video', async () => {
      videoRepository.findOne.mockResolvedValue(
        videoEntity({ status: VideoStatus.PROCESSING }),
      );

      await expect(service.startUpload('video-uuid', OWNER)).rejects.toThrow(
        UploadStateConflictException,
      );
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('opens the session, persists upload metadata and presigns parts', async () => {
      videoRepository.findOne.mockResolvedValue(videoEntity());
      storage.presignParts.mockImplementation(() => {
        callOrder.push('presignParts');
        return Promise.resolve([
          { partNumber: 1, url: 'https://minio/part1' },
          { partNumber: 2, url: 'https://minio/part2' },
        ]);
      });

      const result = await service.startUpload('video-uuid', OWNER);

      expect(result).toEqual({
        uploadId: 'upload-1',
        key: 'videos/channel-uuid/video-uuid/original.mp4',
        parts: [
          { partNumber: 1, url: 'https://minio/part1' },
          { partNumber: 2, url: 'https://minio/part2' },
        ],
      });
      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        'videos/channel-uuid/video-uuid/original.mp4',
        'video/mp4',
      );
      expect(storage.presignParts).toHaveBeenCalledWith(
        'videos/channel-uuid/video-uuid/original.mp4',
        'upload-1',
        1024,
      );
      expect(videoRepository.update).toHaveBeenCalledWith('video-uuid', {
        upload_id: 'upload-1',
        upload_parts_count: 1,
        original_key: 'videos/channel-uuid/video-uuid/original.mp4',
      });
    });

    it('computes 103 parts for a 10GB upload with 100MB parts', async () => {
      videoRepository.findOne.mockResolvedValue(
        videoEntity({ original_size_bytes: TEN_GB }),
      );

      await service.startUpload('video-uuid', OWNER);

      expect(videoRepository.update).toHaveBeenCalledWith(
        'video-uuid',
        expect.objectContaining({ upload_parts_count: 103 }),
      );
      expect(storage.presignParts).toHaveBeenCalledWith(
        'videos/channel-uuid/video-uuid/original.mp4',
        'upload-1',
        TEN_GB,
      );
    });

    it('reuses the open session idempotently: re-presigns without a new session', async () => {
      videoRepository.findOne.mockResolvedValue(
        videoEntity({
          upload_id: 'upload-open',
          original_key: 'videos/c/v/original.mp4',
          upload_parts_count: 2,
        }),
      );

      const result = await service.startUpload('video-uuid', OWNER);

      expect(result).toEqual({
        uploadId: 'upload-open',
        key: 'videos/c/v/original.mp4',
        parts: [],
      });
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
      expect(videoRepository.update).not.toHaveBeenCalled();
      // 2 stored parts * part size → presignParts re-signs exactly 2 parts.
      expect(storage.presignParts).toHaveBeenCalledWith(
        'videos/c/v/original.mp4',
        'upload-open',
        2 * PART_SIZE,
      );
    });
  });

  describe('completeUpload', () => {
    const validParts = [
      { etag: 'e1', partNumber: 1 },
      { etag: 'e2', partNumber: 2 },
    ];

    function openVideo(overrides: Partial<Video> = {}): Video {
      return videoEntity({
        upload_id: 'upload-1',
        original_key: 'videos/channel-uuid/video-uuid/original.mp4',
        upload_parts_count: 2,
        ...overrides,
      });
    }

    it('throws VIDEO_NOT_FOUND / VIDEO_NOT_OWNED like every owner route', async () => {
      videoRepository.findOne.mockResolvedValue(null);
      await expect(
        service.completeUpload('missing', OWNER, validParts),
      ).rejects.toThrow(VideoNotFoundException);

      videoRepository.findOne.mockResolvedValue(openVideo());
      await expect(
        service.completeUpload('video-uuid', OTHER, validParts),
      ).rejects.toThrow(VideoNotOwnedException);
    });

    it('throws UPLOAD_NOT_INITIALIZED with no open session', async () => {
      videoRepository.findOne.mockResolvedValue(videoEntity());

      await expect(
        service.completeUpload('video-uuid', OWNER, validParts),
      ).rejects.toThrow(UploadNotInitializedException);
    });

    it('throws UPLOAD_STATE_CONFLICT when the video is not a draft', async () => {
      videoRepository.findOne.mockResolvedValue(
        openVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.completeUpload('video-uuid', OWNER, validParts),
      ).rejects.toThrow(UploadStateConflictException);
    });

    it('rejects part lists that are empty, wrong size, duplicated, descending or ETag-less', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());

      const invalidLists = [
        [],
        [{ etag: 'e1', partNumber: 1 }],
        [...validParts, { etag: 'e3', partNumber: 3 }],
        [
          { etag: 'e1', partNumber: 1 },
          { etag: 'e1b', partNumber: 1 },
        ],
        [
          { etag: 'e2', partNumber: 2 },
          { etag: 'e1', partNumber: 1 },
        ],
        [
          { etag: 'e1', partNumber: 1 },
          { etag: '', partNumber: 2 },
        ],
      ];

      for (const list of invalidLists) {
        await expect(
          service.completeUpload('video-uuid', OWNER, list),
        ).rejects.toThrow(InvalidPartListException);
      }

      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('completes, records the real size and publishes the job strictly after the commit', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());
      videoRepository.findOneByOrFail.mockResolvedValue(
        openVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      const result = await service.completeUpload(
        'video-uuid',
        OWNER,
        validParts,
      );

      expect(result).toEqual({
        id: 'video-uuid',
        slug: 'meu-video-legal-ab234567',
        status: VideoStatus.PROCESSING,
      });
      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/channel-uuid/video-uuid/original.mp4',
        'upload-1',
        validParts,
      );
      expect(callOrder).toEqual([
        'completeMultipartUpload',
        'headObject',
        'transaction',
        'publish',
      ]);
      expect(publisher.publishVideoProcessing).toHaveBeenCalledWith(
        'video-uuid',
      );
    });

    it('updates the row with processing state inside the transaction', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());
      videoRepository.findOneByOrFail.mockResolvedValue(
        openVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );
      const managerUpdate = jest.fn().mockResolvedValue(undefined);
      transactionMock.mockImplementation(
        (cb: (mgr: unknown) => Promise<unknown>) =>
          cb({ update: managerUpdate }),
      );

      await service.completeUpload('video-uuid', OWNER, validParts);

      const updateCalls = managerUpdate.mock.calls as unknown as Array<
        [unknown, string, Record<string, unknown>]
      >;
      expect(managerUpdate).toHaveBeenCalledWith(
        Video,
        'video-uuid',
        expect.objectContaining({
          original_size_bytes: 3072,
          status: VideoStatus.PROCESSING,
          upload_id: null,
        }),
      );
      expect(updateCalls[0][2]).toHaveProperty('uploaded_at');
      expect(updateCalls[0][2]).toHaveProperty('processing_started_at');
    });

    it('throws UPLOAD_STATE_CONFLICT when the object is missing after completion', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());
      storage.headObject.mockResolvedValue(null);

      await expect(
        service.completeUpload('video-uuid', OWNER, validParts),
      ).rejects.toThrow(UploadStateConflictException);
      expect(transactionMock).not.toHaveBeenCalled();
      expect(publisher.publishVideoProcessing).not.toHaveBeenCalled();
    });
  });
});
