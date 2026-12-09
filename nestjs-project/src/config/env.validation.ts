import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),
  // Storage (MinIO, S3-compatible)
  MINIO_ENDPOINT: Joi.string().uri().default('http://minio:9000'),
  MINIO_ACCESS_KEY: Joi.string().required(),
  MINIO_SECRET_KEY: Joi.string().required(),
  MINIO_BUCKET: Joi.string().default('streamtube'),
  MINIO_REGION: Joi.string().default('us-east-1'),
  MAX_VIDEO_SIZE_BYTES: Joi.number().integer().positive().default(10737418240),
  UPLOAD_PART_SIZE_BYTES: Joi.number().integer().positive().default(104857600),
  PRESIGN_PARTS_EXPIRATION: Joi.number().integer().positive().default(3600),
  PRESIGN_PLAYLIST_EXPIRATION: Joi.number().integer().positive().default(600),
  PRESIGN_THUMBNAIL_EXPIRATION: Joi.number().integer().positive().default(3600),
  PRESIGN_DOWNLOAD_EXPIRATION: Joi.number().integer().positive().default(900),
  // Queue (RabbitMQ)
  RABBITMQ_URI: Joi.string().default(
    'amqp://streamtube:streamtube@rabbitmq:5672',
  ),
  RABBITMQ_EXCHANGE: Joi.string().default('streamtube.videos'),
  RABBITMQ_DLX: Joi.string().default('streamtube.dlx'),
  RABBITMQ_DLQ: Joi.string().default('video-processing-dlq'),
  RABBITMQ_QUEUE: Joi.string().default('video-processing'),
  // Video processing (worker)
  PROCESSING_STALE_MINUTES: Joi.number().integer().positive().default(15),
  SWEEP_INTERVAL_MINUTES: Joi.number().integer().positive().default(5),
  THUMBNAIL_TIMESTAMP_FRACTION: Joi.number().min(0).max(1).default(0.1),
  HLS_TARGET_HEIGHT: Joi.number().integer().positive().default(720),
  WORKER_TMP_DIR: Joi.string().default('/tmp/video-worker'),
});
