import { Test } from '@nestjs/testing';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { CompletedPart, VideosStorageService } from './videos-storage.service';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

const presignMock = jest.mocked(getSignedUrl);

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

type AnyS3Command = { input: unknown };

describe('VideosStorageService', () => {
  let service: VideosStorageService;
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

  /** Input + presign options of the i-th getSignedUrl call. */
  function presignCall(index: number): {
    input: Record<string, unknown>;
    options: Record<string, unknown>;
  } {
    const [, command, options] = presignMock.mock.calls[index] as unknown as [
      unknown,
      AnyS3Command,
      Record<string, unknown>,
    ];
    return { input: command.input as Record<string, unknown>, options };
  }

  function presignCommand(index: number): unknown {
    return presignMock.mock.calls[index][1] as unknown;
  }

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosStorageService,
        { provide: storageConfig.KEY, useValue: storageConfigStub },
      ],
    }).compile();

    service = moduleRef.get(VideosStorageService);
    sendMock = jest.fn();
    // The real S3Client was built in the constructor; swap the instance so
    // commands can be captured without a live connection.
    Object.defineProperty(service, 's3', { value: { send: sendMock } });

    presignMock.mockReset().mockImplementation((_client, command) => {
      const input = (command as AnyS3Command).input as {
        PartNumber?: number;
        ResponseContentDisposition?: string;
      };
      return Promise.resolve(
        [
          'url',
          String(input.PartNumber ?? 'obj'),
          input.ResponseContentDisposition ? 'dl' : 'view',
        ].join('-'),
      );
    });
  });

  describe('createMultipartUpload', () => {
    it('should create the multipart session and return its UploadId', async () => {
      sendMock.mockResolvedValueOnce({ UploadId: 'upload-1' });

      const created = await service.createMultipartUpload(
        'videos/c1/v1/original.mp4',
        'video/mp4',
      );

      expect(created).toEqual({ uploadId: 'upload-1' });

      const inputs = sentInputs(CreateMultipartUploadCommand);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toEqual({
        Bucket: 'streamtube',
        Key: 'videos/c1/v1/original.mp4',
        ContentType: 'video/mp4',
      });
    });
  });

  describe('presignParts', () => {
    it('should presign ceil(size / partSize) parts ascending with the configured expiry', async () => {
      // 10GB / 100MB = 103 parts (last one smaller)
      const parts = await service.presignParts(
        'videos/c1/v1/original.mp4',
        'upload-1',
        10737418240,
      );

      expect(parts).toHaveLength(103);
      expect(parts[0]).toEqual({ partNumber: 1, url: 'url-1-view' });
      expect(parts[102]).toEqual({ partNumber: 103, url: 'url-103-view' });

      expect(presignMock).toHaveBeenCalledTimes(103);
      expect(presignCommand(102)).toBeInstanceOf(UploadPartCommand);
      expect(presignCall(102)).toEqual({
        input: {
          Bucket: 'streamtube',
          Key: 'videos/c1/v1/original.mp4',
          UploadId: 'upload-1',
          PartNumber: 103,
        },
        options: { expiresIn: 3600 },
      });
    });

    it('should presign at least one part even for tiny uploads', async () => {
      const parts = await service.presignParts(
        'videos/c1/v1/original.mp4',
        'upload-1',
        1,
      );

      expect(parts).toHaveLength(1);
      expect(parts[0].partNumber).toBe(1);
    });
  });

  describe('completeMultipartUpload', () => {
    it('should send the part list sorted ascending with ETag mapping', async () => {
      const parts: CompletedPart[] = [
        { etag: 'e3', partNumber: 3 },
        { etag: 'e1', partNumber: 1 },
        { etag: 'e2', partNumber: 2 },
      ];

      await service.completeMultipartUpload(
        'videos/c1/v1/original.mp4',
        'upload-1',
        parts,
      );

      const inputs = sentInputs(CompleteMultipartUploadCommand);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toEqual({
        Bucket: 'streamtube',
        Key: 'videos/c1/v1/original.mp4',
        UploadId: 'upload-1',
        MultipartUpload: {
          Parts: [
            { ETag: 'e1', PartNumber: 1 },
            { ETag: 'e2', PartNumber: 2 },
            { ETag: 'e3', PartNumber: 3 },
          ],
        },
      });
    });
  });

  describe('abortMultipartUpload', () => {
    it('should delegate the abort to the S3 client', async () => {
      await service.abortMultipartUpload(
        'videos/c1/v1/original.mp4',
        'upload-1',
      );

      const inputs = sentInputs(AbortMultipartUploadCommand);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toEqual({
        Bucket: 'streamtube',
        Key: 'videos/c1/v1/original.mp4',
        UploadId: 'upload-1',
      });
    });
  });

  describe('presignDownload', () => {
    it('should sign a GET with attachment disposition and the given expiry', async () => {
      const url = await service.presignDownload(
        'videos/c1/v1/original.mp4',
        900,
      );

      expect(url).toBe('url-obj-dl');
      expect(presignMock).toHaveBeenCalledTimes(1);
      expect(presignCommand(0)).toBeInstanceOf(GetObjectCommand);
      expect(presignCall(0)).toEqual({
        input: {
          Bucket: 'streamtube',
          Key: 'videos/c1/v1/original.mp4',
          ResponseContentDisposition: 'attachment',
        },
        options: { expiresIn: 900 },
      });
    });

    it('should include the filename in the disposition when given', async () => {
      const url = await service.presignDownload(
        'videos/c1/v1/original.webm',
        900,
        'meu-video.webm',
      );

      expect(url).toBe('url-obj-dl');
      expect(presignCall(0)).toEqual({
        input: {
          Bucket: 'streamtube',
          Key: 'videos/c1/v1/original.webm',
          ResponseContentDisposition: 'attachment; filename="meu-video.webm"',
        },
        options: { expiresIn: 900 },
      });
    });
  });

  describe('presignGet', () => {
    it('should sign a plain GET without disposition', async () => {
      const url = await service.presignGet('thumbnails/c1/v1.jpg', 600);

      expect(url).toBe('url-obj-view');
      expect(presignCall(0)).toEqual({
        input: {
          Bucket: 'streamtube',
          Key: 'thumbnails/c1/v1.jpg',
        },
        options: { expiresIn: 600 },
      });
    });
  });

  describe('headObject', () => {
    it('should map ContentLength to sizeBytes', async () => {
      sendMock.mockResolvedValueOnce({ ContentLength: 5242880 });

      expect(await service.headObject('videos/c1/v1/original.mp4')).toEqual({
        sizeBytes: 5242880,
      });
    });

    it('should return null when the object does not exist', async () => {
      sendMock.mockRejectedValueOnce(
        Object.assign(new Error('Not Found'), { name: 'NotFound' }),
      );

      expect(await service.headObject('videos/c1/v1/original.mp4')).toBeNull();
    });

    it('should rethrow unexpected errors', async () => {
      sendMock.mockRejectedValueOnce(
        Object.assign(new Error('denied'), { name: 'AccessDenied' }),
      );

      await expect(
        service.headObject('videos/c1/v1/original.mp4'),
      ).rejects.toThrow('denied');
    });
  });

  describe('deletePrefix', () => {
    it('should delete listed objects in batches and return the total', async () => {
      const page1Keys = Array.from({ length: 1000 }, (_, i) => `p/${i}`);
      const page2Keys = Array.from({ length: 250 }, (_, i) => `p/x${i}`);
      const listPages = [
        {
          Contents: page1Keys.map((Key) => ({ Key })),
          IsTruncated: true,
          NextContinuationToken: 'tok-1',
        },
        {
          Contents: page2Keys.map((Key) => ({ Key })),
          IsTruncated: false,
        },
      ];
      sendMock.mockImplementation((command: unknown) => {
        if (command instanceof ListObjectsV2Command) {
          return Promise.resolve(listPages.shift() ?? { Contents: [] });
        }
        if (command instanceof DeleteObjectsCommand) {
          return Promise.resolve({ Deleted: [] });
        }
        return Promise.reject(new Error('unexpected command in test'));
      });

      const deleted = await service.deletePrefix('videos/c1/v1/');

      expect(deleted).toBe(1250);

      const deletes = sentInputs(DeleteObjectsCommand);
      expect(deletes).toHaveLength(2);
      const batch0 = deletes[0].Delete as {
        Objects: unknown[];
        Quiet: boolean;
      };
      const batch1 = deletes[1].Delete as { Objects: unknown[] };
      expect(batch0.Objects).toHaveLength(1000);
      expect(batch0.Quiet).toBe(true);
      expect(batch1.Objects).toHaveLength(250);

      const lists = sentInputs(ListObjectsV2Command);
      expect(lists).toHaveLength(2);
      expect(lists[1].ContinuationToken).toBe('tok-1');
    });

    it('should not issue a delete when the prefix is empty', async () => {
      sendMock.mockResolvedValueOnce({ Contents: [] });

      expect(await service.deletePrefix('videos/c1/missing/')).toBe(0);
      expect(sentInputs(DeleteObjectsCommand)).toHaveLength(0);
    });
  });
});
