import { randomBytes, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigType } from '@nestjs/config';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { CompletedPart, VideosStorageService } from './videos-storage.service';

// MinIO (like AWS S3) rejects multipart completes whose non-last parts are
// smaller than 5MB ("EntityTooSmall"): 2 parts of 5MB + a 1MB last part.
const TEST_PART_SIZE_BYTES = 5 * 1024 * 1024;
const OBJECT_SIZE_BYTES = 2 * TEST_PART_SIZE_BYTES + 1024 * 1024;

function realStorageConfig(): ConfigType<typeof storageConfig> {
  return {
    endpoint: process.env.MINIO_ENDPOINT || 'http://minio:9000',
    accessKey: process.env.MINIO_ACCESS_KEY || 'streamtube',
    secretKey: process.env.MINIO_SECRET_KEY || 'streamtube',
    bucket: process.env.MINIO_BUCKET || 'streamtube',
    region: process.env.MINIO_REGION || 'us-east-1',
    maxVideoSizeBytes: Number(process.env.MAX_VIDEO_SIZE_BYTES || 10737418240),
    uploadPartSizeBytes: TEST_PART_SIZE_BYTES,
    presignPartsExpiration: 3600,
    presignPlaylistExpiration: 600,
    presignThumbnailExpiration: 3600,
    presignDownloadExpiration: 900,
  };
}

describe('VideosStorageService (integration — real MinIO)', () => {
  let service: VideosStorageService;
  let seedClient: S3Client;
  let bucket: string;
  let suitePrefix: string;

  beforeAll(async () => {
    const config = realStorageConfig();
    bucket = config.bucket;

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosStorageService,
        { provide: storageConfig.KEY, useValue: config },
      ],
    }).compile();

    service = moduleRef.get(VideosStorageService);

    seedClient = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
    });

    suitePrefix = `videos/test-storage/${randomUUID()}/`;
  });

  afterAll(async () => {
    await service.deletePrefix(suitePrefix);
    seedClient.destroy();
  });

  async function seedObject(key: string, body: Buffer): Promise<void> {
    await seedClient.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }),
    );
  }

  async function fetchObjectBytes(url: string): Promise<Buffer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`object fetch failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  it('should complete a 3-part multipart round-trip with real bytes', async () => {
    const key = `${suitePrefix}roundtrip.bin`;

    const { uploadId } = await service.createMultipartUpload(key, 'video/mp4');
    expect(uploadId).toBeTruthy();

    const parts = await service.presignParts(key, uploadId, OBJECT_SIZE_BYTES);
    expect(parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);

    // Real part sizes: full parts of TEST_PART_SIZE_BYTES, remainder last.
    const partBodies = parts.map((part) => {
      const remaining =
        OBJECT_SIZE_BYTES - (part.partNumber - 1) * TEST_PART_SIZE_BYTES;
      return randomBytes(Math.min(TEST_PART_SIZE_BYTES, remaining));
    });

    const completed: CompletedPart[] = [];
    for (const [index, part] of parts.entries()) {
      const res = await fetch(part.url, {
        method: 'PUT',
        body: new Uint8Array(partBodies[index]),
      });
      expect(res.ok).toBe(true);
      const etag = res.headers.get('etag');
      expect(etag).toBeTruthy();
      completed.push({ etag: etag!, partNumber: part.partNumber });
    }

    await service.completeMultipartUpload(key, uploadId, completed);

    expect(await service.headObject(key)).toEqual({
      sizeBytes: OBJECT_SIZE_BYTES,
    });

    const downloadUrl = await service.presignGet(key, 600);
    const stored = await fetchObjectBytes(downloadUrl);
    expect(Buffer.compare(stored, Buffer.concat(partBodies))).toBe(0);
  });

  it('should expose attachment disposition on the presigned download URL', async () => {
    const key = `${suitePrefix}download.bin`;
    await seedObject(key, Buffer.from('download me'));

    const url = await service.presignDownload(key, 900);
    const res = await fetch(url);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('download me');
  });

  it('should abort the session and leave no object behind', async () => {
    const key = `${suitePrefix}aborted.bin`;

    const { uploadId } = await service.createMultipartUpload(key, 'video/mp4');
    const [part] = await service.presignParts(key, uploadId, OBJECT_SIZE_BYTES);

    const res = await fetch(part.url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(TEST_PART_SIZE_BYTES)),
    });
    expect(res.ok).toBe(true);

    await service.abortMultipartUpload(key, uploadId);

    expect(await service.headObject(key)).toBeNull();
    await expect(
      service.completeMultipartUpload(key, uploadId, [
        { etag: '"deadbeef"', partNumber: 1 },
      ]),
    ).rejects.toThrow(/NoSuchUpload|does not exist/i);
  });

  it('should delete every object under a prefix', async () => {
    const prefix = `${suitePrefix}batch/`;
    for (let i = 0; i < 3; i++) {
      await seedObject(`${prefix}object-${i}.bin`, Buffer.from(`payload ${i}`));
    }

    expect(await service.deletePrefix(prefix)).toBe(3);

    for (let i = 0; i < 3; i++) {
      expect(await service.headObject(`${prefix}object-${i}.bin`)).toBeNull();
    }
    expect(await service.deletePrefix(prefix)).toBe(0);
  });
});
