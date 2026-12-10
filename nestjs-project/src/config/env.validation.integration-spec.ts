import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  MINIO_ACCESS_KEY: 'minio-key',
  MINIO_SECRET_KEY: 'minio-secret',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({}) as {
      value?: Record<string, unknown>;
      error?: Error;
    };
    expect(error).toBeUndefined();
    expect(value?.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage / queue / videos namespaces', () => {
  const baseEnv = {
    DB_USERNAME: 'user',
    DB_PASSWORD: 'pass',
    DB_NAME: 'db',
    JWT_SECRET: 'secret',
    JWT_REFRESH_SECRET: 'refresh-secret',
  };

  const validateBase = (env: Record<string, string>) =>
    envValidationSchema.validate(
      { ...baseEnv, ...env },
      { allowUnknown: true, abortEarly: false },
    );

  it('should reject bootstrap when MINIO_ACCESS_KEY is missing', () => {
    const { error } = validateBase({ MINIO_SECRET_KEY: 'minio-secret' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('MINIO_ACCESS_KEY');
  });

  it('should reject bootstrap when MINIO_SECRET_KEY is missing', () => {
    const { error } = validateBase({ MINIO_ACCESS_KEY: 'minio-key' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('MINIO_SECRET_KEY');
  });

  it('should apply defaults for the storage namespace', () => {
    const { error, value } = validateBase({
      MINIO_ACCESS_KEY: 'minio-key',
      MINIO_SECRET_KEY: 'minio-secret',
    }) as { error?: Error; value: Record<string, unknown> };

    expect(error).toBeUndefined();
    expect(value.MINIO_ENDPOINT).toBe('http://minio:9000');
    expect(value.MINIO_BUCKET).toBe('streamtube');
    expect(value.MINIO_REGION).toBe('us-east-1');
    expect(value.MAX_VIDEO_SIZE_BYTES).toBe(10737418240);
    expect(value.UPLOAD_PART_SIZE_BYTES).toBe(104857600);
    expect(value.PRESIGN_PARTS_EXPIRATION).toBe(3600);
    expect(value.PRESIGN_PLAYLIST_EXPIRATION).toBe(600);
    expect(value.PRESIGN_THUMBNAIL_EXPIRATION).toBe(3600);
    expect(value.PRESIGN_DOWNLOAD_EXPIRATION).toBe(900);
  });

  it('should reject a MAX_VIDEO_SIZE_BYTES that is not a positive integer', () => {
    const { error } = validateBase({ MAX_VIDEO_SIZE_BYTES: '-1' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('MAX_VIDEO_SIZE_BYTES');
  });

  it('should apply defaults for the queue namespace', () => {
    const { error, value } = validateBase({
      MINIO_ACCESS_KEY: 'minio-key',
      MINIO_SECRET_KEY: 'minio-secret',
    }) as { error?: Error; value: Record<string, unknown> };

    expect(error).toBeUndefined();
    expect(value.RABBITMQ_URI).toBe(
      'amqp://streamtube:streamtube@rabbitmq:5672',
    );
    expect(value.RABBITMQ_EXCHANGE).toBe('streamtube.videos');
    expect(value.RABBITMQ_DLX).toBe('streamtube.dlx');
    expect(value.RABBITMQ_DLQ).toBe('video-processing-dlq');
    expect(value.RABBITMQ_QUEUE).toBe('video-processing');
  });

  it('should apply defaults for the videos namespace', () => {
    const { error, value } = validateBase({
      MINIO_ACCESS_KEY: 'minio-key',
      MINIO_SECRET_KEY: 'minio-secret',
    }) as { error?: Error; value: Record<string, unknown> };

    expect(error).toBeUndefined();
    expect(value.PROCESSING_STALE_MINUTES).toBe(15);
    expect(value.SWEEP_INTERVAL_MINUTES).toBe(5);
    expect(value.THUMBNAIL_TIMESTAMP_FRACTION).toBe(0.1);
    expect(value.HLS_TARGET_HEIGHT).toBe(720);
    expect(value.WORKER_TMP_DIR).toBe('/tmp/video-worker');
  });

  it('should reject a THUMBNAIL_TIMESTAMP_FRACTION outside 0..1', () => {
    const { error } = validateBase({ THUMBNAIL_TIMESTAMP_FRACTION: '1.5' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('THUMBNAIL_TIMESTAMP_FRACTION');
  });
});
