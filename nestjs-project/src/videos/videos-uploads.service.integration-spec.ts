import { randomBytes, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { ConfigType } from '@nestjs/config';
import {
  AmqpConnection,
  RabbitMQModule as NestRabbitMQModule,
} from '@golevelup/nestjs-rabbitmq';
import {
  ConfigModule,
  ConfigService,
  type ConfigFactory,
} from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { S3Client } from '@aws-sdk/client-s3';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { Video } from './entities/video.entity';
import { VideoStatus } from './enums/video-status.enum';
import { VideoNotFoundException } from './video.exceptions';
import { VideosQueuePublisherService } from './videos-queue-publisher.service';
import { VideosStorageService } from './videos-storage.service';
import { VideosUploadsService } from './videos-uploads.service';

// MinIO rejects multipart completes whose non-last parts are smaller than
// 5MB ("EntityTooSmall"): 2 parts of 5MB + a 1MB last part.
const TEST_PART_SIZE_BYTES = 5 * 1024 * 1024;
const OBJECT_SIZE_BYTES = 2 * TEST_PART_SIZE_BYTES + 1024 * 1024;

// Mirrors what the worker (SI-03.7) will declare for the queue: durable with
// the phase DLX. Declaring + binding here lets the test verify the real
// published message end-to-end without a consumer.
function queueAssertOptions(queue: ConfigType<typeof queueConfig>) {
  return {
    durable: true,
    deadLetterExchange: queue.deadLetterExchange,
  } as const;
}

describe('VideosUploadsService (integration — real MinIO, RabbitMQ and DB)', () => {
  let dataSource: ReturnType<typeof createTestDataSource>;
  let uploads: VideosUploadsService;
  let amqpConnection: AmqpConnection;
  let queue: ConfigType<typeof queueConfig>;
  let seedS3: S3Client;

  beforeAll(async () => {
    dataSource = createTestDataSource([User, Channel, Video]);
    await dataSource.initialize();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            storageConfig as unknown as ConfigFactory,
            queueConfig as unknown as ConfigFactory,
          ],
        }),
        TypeOrmModule.forRoot({
          type: 'postgres',
          host: process.env.DB_HOST || 'db',
          port: Number(process.env.DB_PORT || 5432),
          username: process.env.DB_USERNAME || 'streamtube',
          password: process.env.DB_PASSWORD || 'streamtube',
          database: process.env.DB_DATABASE || 'streamtube',
          entities: [User, Channel, Video],
          synchronize: true,
        }),
        TypeOrmModule.forFeature([Video, Channel]),
        // Real broker connection, blocked until connected (the Compose
        // rabbitmq service is a hard dependency of every test run).
        NestRabbitMQModule.forRootAsync({
          inject: [queueConfig.KEY],
          useFactory: (q: ConfigType<typeof queueConfig>) => ({
            uri: q.uri,
            exchanges: [
              { name: q.exchange, type: 'topic', options: { durable: true } },
              {
                name: q.deadLetterExchange,
                type: 'topic',
                options: { durable: true },
              },
            ],
            defaultPublishOptions: { persistent: true },
            registerHandlers: false,
            connectionInitOptions: { wait: true, timeout: 10000 },
          }),
        }),
      ],
      providers: [
        VideosStorageService,
        VideosQueuePublisherService,
        VideosUploadsService,
        {
          // Real MinIO endpoint, but a small part size so the handshake
          // exercises a multi-part session (100MB parts would give 1 part).
          provide: storageConfig.KEY,
          inject: [ConfigService],
          useFactory: (
            cs: ConfigService,
          ): ConfigType<typeof storageConfig> => ({
            ...cs.get<ConfigType<typeof storageConfig>>('storage')!,
            uploadPartSizeBytes: TEST_PART_SIZE_BYTES,
          }),
        },
      ],
    }).compile();

    uploads = moduleRef.get(VideosUploadsService);
    amqpConnection = moduleRef.get(AmqpConnection);
    queue = moduleRef
      .get(ConfigService)
      .get<ConfigType<typeof queueConfig>>('queue')!;

    const storageValues = moduleRef
      .get(ConfigService)
      .get<ConfigType<typeof storageConfig>>('storage')!;

    seedS3 = new S3Client({
      region: storageValues.region,
      endpoint: storageValues.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: storageValues.accessKey,
        secretAccessKey: storageValues.secretKey,
      },
    });

    // Declare + bind the processing queue exactly as the worker (SI-03.7)
    // will, so published jobs have a real destination to be verified in.
    await amqpConnection.channel.assertQueue(
      queue.queue,
      queueAssertOptions(queue),
    );
    await amqpConnection.channel.bindQueue(
      queue.queue,
      queue.exchange,
      queue.routingKey,
    );
  });

  afterAll(async () => {
    await amqpConnection.channel.deleteQueue(queue.queue);
    await amqpConnection.managedChannel.close();
    await amqpConnection.managedConnection.close();
    seedS3.destroy();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await amqpConnection.channel.purgeQueue(queue.queue);
  });

  let userCounter = 0;
  async function seedDraft(): Promise<{ video: Video; userId: string }> {
    const userId = randomUUID();
    await dataSource.getRepository(User).insert({
      id: userId,
      email: `uploads_int_${++userCounter}@example.com`,
      password: 'hashed',
      is_confirmed: true,
    });
    await dataSource.getRepository(Channel).insert({
      id: randomUUID(),
      name: `channel-${userCounter}`,
      nickname: `channel_${userCounter}`,
      user_id: userId,
    });

    const videoRepository = dataSource.getRepository(Video);
    const video = await videoRepository.save(
      videoRepository.create({
        title: 'Handshake Integration',
        slug: `handshake-int-${userCounter}`,
        status: VideoStatus.DRAFT,
        channel_id: (
          await dataSource.getRepository(Channel).findOneByOrFail({
            user_id: userId,
          })
        ).id,
        original_mime_type: 'video/mp4',
        original_size_bytes: OBJECT_SIZE_BYTES,
      }),
    );

    return { video, userId };
  }

  it('runs the full handshake with real bytes and lands the job in the queue', async () => {
    const { video, userId } = await seedDraft();
    const user = { sub: userId, email: 'x@example.com' };

    const handshake = await uploads.startUpload(video.id, user);
    expect(handshake.uploadId).toBeTruthy();
    expect(handshake.key).toBe(
      `videos/${video.channel_id}/${video.id}/original.mp4`,
    );
    expect(handshake.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);

    // PUT real bytes per part straight to MinIO, collecting the ETags.
    const completed: { etag: string; partNumber: number }[] = [];
    for (const part of handshake.parts) {
      const size =
        OBJECT_SIZE_BYTES - (part.partNumber - 1) * TEST_PART_SIZE_BYTES;
      const res = await fetch(part.url, {
        method: 'PUT',
        body: new Uint8Array(randomBytes(Math.min(TEST_PART_SIZE_BYTES, size))),
      });
      expect(res.ok).toBe(true);
      completed.push({
        etag: res.headers.get('etag')!,
        partNumber: part.partNumber,
      });
    }

    const result = await uploads.completeUpload(video.id, user, completed);

    expect(result).toEqual({
      id: video.id,
      slug: video.slug,
      status: VideoStatus.PROCESSING,
    });

    const persisted = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(persisted.status).toBe(VideoStatus.PROCESSING);
    expect(persisted.original_size_bytes).toBe(OBJECT_SIZE_BYTES);
    expect(persisted.upload_id).toBeNull();
    expect(persisted.uploaded_at).toBeInstanceOf(Date);
    expect(persisted.processing_started_at).toBeInstanceOf(Date);
    expect(persisted.original_key).toBe(handshake.key);

    // The job is delivered on the real broker. With no live consumer running
    // (documented runbook), it sits in the queue: depth 1 and payload
    // `{ videoId }`. With the container worker consuming, the message is
    // picked up within milliseconds and the video is processed to `ready`
    // instead — both outcomes prove delivery, so poll for either.
    const deadline = Date.now() + 30_000;
    let delivered = false;
    let message: { content: Buffer } | null = null;
    while (Date.now() < deadline) {
      const check = await amqpConnection.channel.checkQueue(queue.queue);
      if (check.messageCount >= 1) {
        const fetched = await amqpConnection.channel.get(queue.queue, {
          noAck: true,
        });
        message = fetched as { content: Buffer };
        delivered = true;
        break;
      }
      const current = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: video.id });
      if (current.status !== VideoStatus.PROCESSING) {
        // consumed by the live worker: it processed to `ready` (valid media)
        // or to `error` (the handshake test uploads random bytes, not a real
        // video) — either way the job was delivered and taken off the queue.
        delivered = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(delivered).toBe(true);
    if (message) {
      expect(JSON.parse(message.content.toString('utf8'))).toEqual({
        videoId: video.id,
      });
    }
  }, 40_000);

  it('reuses the open multipart session on a second start', async () => {
    const { video, userId } = await seedDraft();
    const user = { sub: userId, email: 'x@example.com' };

    const first = await uploads.startUpload(video.id, user);
    const second = await uploads.startUpload(video.id, user);

    expect(second.uploadId).toBe(first.uploadId);
    expect(second.key).toBe(first.key);
    expect(second.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
  });

  it('rejects completion with an invalid part list against the stored count', async () => {
    const { video, userId } = await seedDraft();
    const user = { sub: userId, email: 'x@example.com' };

    const handshake = await uploads.startUpload(video.id, user);
    await fetch(handshake.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(TEST_PART_SIZE_BYTES)),
    });

    await expect(
      uploads.completeUpload(video.id, user, [
        { etag: '"beef"', partNumber: 1 },
      ]),
    ).rejects.toThrow(/Expected 3 parts/i);

    const persisted = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(persisted.status).toBe(VideoStatus.DRAFT);
  });

  it('rejects completion with no open session', async () => {
    const { video, userId } = await seedDraft();
    const user = { sub: userId, email: 'x@example.com' };

    await expect(
      uploads.completeUpload(video.id, user, [{ etag: 'e', partNumber: 1 }]),
    ).rejects.toThrow(/No multipart upload session/i);
  });

  it('404s start for an unknown video', async () => {
    await expect(
      uploads.startUpload('00000000-0000-0000-0000-000000000000', {
        sub: randomUUID(),
        email: 'x@example.com',
      }),
    ).rejects.toThrow(VideoNotFoundException);
  });
});
