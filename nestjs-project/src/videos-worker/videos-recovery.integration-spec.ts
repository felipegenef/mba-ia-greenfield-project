import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  AmqpConnection,
  RabbitMQModule as NestRabbitMQModule,
} from '@golevelup/nestjs-rabbitmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import queueConfig from '../config/queue.config';
import videosConfig from '../config/videos.config';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { VideosRecoveryService } from './videos-recovery.service';

describe('VideosRecoveryService (integration — real DB and RabbitMQ)', () => {
  let dataSource: ReturnType<typeof createTestDataSource>;
  let amqpConnection: AmqpConnection;
  let queue: ConfigType<typeof queueConfig>;
  let videoRepo: Repository<Video>;
  let recovery: VideosRecoveryService;
  let userCounter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource([User, Channel, Video]);
    await dataSource.initialize();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, videosConfig],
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
        TypeOrmModule.forFeature([Video]),
        // Publish/checkQueue connection WITHOUT consumers: the sweep test
        // must see its own messages in the queue, not race a real consumer.
        NestRabbitMQModule.forRootAsync({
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
            queues: [
              {
                name: q.queue,
                options: {
                  durable: true,
                  deadLetterExchange: q.deadLetterExchange,
                },
                exchange: q.exchange,
                routingKey: q.routingKey,
              },
            ],
            defaultPublishOptions: { persistent: true },
            registerHandlers: false,
            connectionInitOptions: { wait: true, timeout: 10_000 },
          }),
          inject: [queueConfig.KEY],
        }),
      ],
      providers: [VideosRecoveryService],
    }).compile();

    amqpConnection = moduleRef.get(AmqpConnection);
    queue = moduleRef.get<ConfigType<typeof queueConfig>>(queueConfig.KEY);
    videoRepo = moduleRef.get(getRepositoryToken(Video));
    recovery = moduleRef.get(VideosRecoveryService);
  });

  afterAll(async () => {
    // No consumer in this suite: drain what the sweep published.
    await amqpConnection.channel.purgeQueue(queue.queue);
    await amqpConnection.managedChannel.close();
    await amqpConnection.managedConnection.close();
    await dataSource?.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await amqpConnection.channel.purgeQueue(queue.queue);
  });

  /** Inserts one channel + video row in the given state. */
  async function seedVideo(
    status: VideoStatus,
    processingStartedAt: Date | null,
  ): Promise<string> {
    const userId = randomUUID();
    await dataSource.getRepository(User).insert({
      id: userId,
      email: `recovery-it-${++userCounter}@example.com`,
      password: 'hashed',
      is_confirmed: true,
    });
    const channelId = randomUUID();
    await dataSource.getRepository(Channel).insert({
      id: channelId,
      name: `recovery-it-${userCounter}`,
      nickname: `recovery_it_${userCounter}`,
      user_id: userId,
    });
    const videoId = randomUUID();
    await videoRepo.insert({
      id: videoId,
      channel_id: channelId,
      title: `recovery it ${userCounter}`,
      slug: `recovery-it-${userCounter}`,
      status,
      processing_started_at: processingStartedAt,
    });

    return videoId;
  }

  it('should re-enqueue only stale processing videos exactly once per sweep', async () => {
    const staleId = await seedVideo(
      VideoStatus.PROCESSING,
      new Date(Date.now() - 60 * 60_000),
    );
    await seedVideo(
      VideoStatus.PROCESSING,
      new Date(Date.now() - 60_000), // fresh: inside the 15-minute window
    );
    await seedVideo(
      VideoStatus.READY,
      new Date(Date.now() - 60 * 60_000), // stale clock, but terminal state
    );

    const count = await recovery.sweepOnce();
    expect(count).toBe(1);

    // Delivery proof tolerant to a live container worker (competing
    // consumer): either the re-published message still sits in the queue
    // (depth 1 + payload), or the worker already picked it up and the stale
    // video left the `processing` state. Both prove the sweep re-enqueued.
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
      const stale = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: staleId });
      if (stale.status !== VideoStatus.PROCESSING) {
        delivered = true; // consumed by the live worker
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(delivered).toBe(true);
    if (message) {
      expect(
        JSON.parse((message as { content: Buffer }).content.toString()),
      ).toEqual({ videoId: staleId });
    }
  }, 40_000);

  it('should leave the queue untouched when no video is stale', async () => {
    await seedVideo(VideoStatus.PROCESSING, new Date(Date.now() - 60_000));

    const count = await recovery.sweepOnce();
    expect(count).toBe(0);

    const check = await amqpConnection.channel.checkQueue(queue.queue);
    expect(check.messageCount).toBe(0);
  });
});
