import { Injectable, Inject, OnModuleDestroy } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';

export interface CreatedMultipartUpload {
  uploadId: string;
}

export interface PresignedPart {
  partNumber: number;
  url: string;
}

export interface CompletedPart {
  etag: string;
  partNumber: number;
}

export interface ObjectHead {
  sizeBytes: number;
}

/** Domain-facing S3 storage adapter for the video pipeline (MinIO, S3-compatible). */
@Injectable()
export class VideosStorageService implements OnModuleDestroy {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {
    this.bucket = config.bucket;
    // forcePathStyle is mandatory for MinIO: bucket goes in the URL path.
    // WHEN_REQUIRED keeps the SDK's default crc32 checksums off requests
    // where MinIO releases without flexible-checksum support reject them
    // (e.g. DeleteObjects demands Content-MD5).
    this.s3 = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
    });
    this.installContentMd5ForBatchDelete();
  }

  /**
   * MinIO releases without flexible-checksum support require the classic
   * Content-MD5 header on the multi-object DELETE (POST /?delete), which the
   * SDK's default checksum behavior no longer sends. Hash the serialized
   * request body ourselves right before it goes out.
   */
  private installContentMd5ForBatchDelete(): void {
    this.s3.middlewareStack.add(
      ((
          next: (args: unknown) => Promise<unknown>,
          context: { commandName?: string },
        ) =>
        async (args: {
          request: { body: unknown; headers: Record<string, string> };
        }) => {
          if (context.commandName === 'DeleteObjectsCommand') {
            const body = args.request.body;
            const buffer =
              typeof body === 'string'
                ? Buffer.from(body)
                : Buffer.from(body as ArrayBufferLike);
            args.request.headers['Content-MD5'] = createHash('md5')
              .update(buffer)
              .digest('base64');
          }
          return next(args);
        }) as never,
      { step: 'build', name: 'contentMd5ForBatchDelete' },
    );
  }

  onModuleDestroy(): void {
    this.s3.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<CreatedMultipartUpload> {
    const created = await this.s3.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );

    return { uploadId: created.UploadId! };
  }

  /** Presigns one UploadPart URL per part, ascending 1..N, for the given total size. */
  async presignParts(
    key: string,
    uploadId: string,
    sizeBytes: number,
  ): Promise<PresignedPart[]> {
    const partCount = Math.max(
      1,
      Math.ceil(sizeBytes / this.config.uploadPartSizeBytes),
    );

    const urls: PresignedPart[] = [];
    for (let partNumber = 1; partNumber <= partCount; partNumber++) {
      const url = await getSignedUrl(
        this.s3,
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: this.config.presignPartsExpiration },
      );
      urls.push({ partNumber, url });
    }

    return urls;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    const ascending = [...parts].sort((a, b) => a.partNumber - b.partNumber);

    await this.s3.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: ascending.map((part) => ({
            ETag: part.etag,
            PartNumber: part.partNumber,
          })),
        },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.s3.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /**
   * Presigned GET that forces the browser to download (attachment
   * disposition). When `filename` is given, the disposition names the file
   * for the browser's save dialog.
   */
  async presignDownload(
    key: string,
    expiresIn: number,
    filename?: string,
  ): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: filename
          ? `attachment; filename="${filename}"`
          : 'attachment',
      }),
      { expiresIn },
    );
  }

  async presignGet(key: string, expiresIn: number): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
      { expiresIn },
    );
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    try {
      const head = await this.s3.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );

      return { sizeBytes: Number(head.ContentLength) };
    } catch (err) {
      if (isNotFoundError(err)) return null;
      throw err;
    }
  }

  /** Deletes every object under the prefix, in batches; returns the count removed. */
  async deletePrefix(prefix: string): Promise<number> {
    const batchLimit = 1000;
    let deletedTotal = 0;
    let continuationToken: string | undefined;

    do {
      const listed = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          MaxKeys: batchLimit,
          ContinuationToken: continuationToken,
        }),
      );

      const contents = listed.Contents ?? [];
      if (contents.length === 0) break;

      const objects = contents.map((object) => ({ Key: object.Key! }));
      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: objects, Quiet: true },
        }),
      );
      deletedTotal += objects.length;

      continuationToken = listed.IsTruncated
        ? listed.NextContinuationToken
        : undefined;
    } while (continuationToken);

    return deletedTotal;
  }
}

function isNotFoundError(err: unknown): boolean {
  const { name, code } = err as { name?: unknown; code?: unknown };
  return (
    name === 'NotFound' ||
    name === 'NoSuchKey' ||
    code === 'NoSuchKey' ||
    code === '404'
  );
}
