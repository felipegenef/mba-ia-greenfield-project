import { registerAs } from '@nestjs/config';

/**
 * Object storage (MinIO, S3-compatible) and upload/presign limits.
 * The endpoint must be the Compose service name (Docker Networking rule) —
 * never localhost.
 */
export default registerAs('storage', () => ({
  endpoint: process.env.MINIO_ENDPOINT || 'http://minio:9000',
  accessKey: process.env.MINIO_ACCESS_KEY!,
  secretKey: process.env.MINIO_SECRET_KEY!,
  bucket: process.env.MINIO_BUCKET || 'streamtube',
  region: process.env.MINIO_REGION || 'us-east-1',
  maxVideoSizeBytes: parseInt(
    process.env.MAX_VIDEO_SIZE_BYTES || '10737418240',
    10,
  ),
  uploadPartSizeBytes: parseInt(
    process.env.UPLOAD_PART_SIZE_BYTES || '104857600',
    10,
  ),
  presignPartsExpiration: parseInt(
    process.env.PRESIGN_PARTS_EXPIRATION || '3600',
    10,
  ),
  presignPlaylistExpiration: parseInt(
    process.env.PRESIGN_PLAYLIST_EXPIRATION || '600',
    10,
  ),
  presignThumbnailExpiration: parseInt(
    process.env.PRESIGN_THUMBNAIL_EXPIRATION || '3600',
    10,
  ),
  presignDownloadExpiration: parseInt(
    process.env.PRESIGN_DOWNLOAD_EXPIRATION || '900',
    10,
  ),
}));
