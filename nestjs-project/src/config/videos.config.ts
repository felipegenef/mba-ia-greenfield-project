import { registerAs } from '@nestjs/config';

/** Video processing pipeline knobs (worker sweep, thumbnail, HLS). */
export default registerAs('videos', () => ({
  processingStaleMinutes: parseInt(
    process.env.PROCESSING_STALE_MINUTES || '15',
    10,
  ),
  sweepIntervalMinutes: parseInt(process.env.SWEEP_INTERVAL_MINUTES || '5', 10),
  thumbnailTimestampFraction: parseFloat(
    process.env.THUMBNAIL_TIMESTAMP_FRACTION || '0.1',
  ),
  hlsTargetHeight: parseInt(process.env.HLS_TARGET_HEIGHT || '720', 10),
  workerTmpDir: process.env.WORKER_TMP_DIR || '/tmp/video-worker',
}));
