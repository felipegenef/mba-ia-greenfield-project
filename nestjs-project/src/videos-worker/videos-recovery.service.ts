import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { LessThan, Repository } from 'typeorm';
import queueConfig from '../config/queue.config';
import videosConfig from '../config/videos.config';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';

/**
 * Recovery sweep (TD-07): covers jobs lost to a worker crash mid-processing
 * or a lost message. On boot and every `SWEEP_INTERVAL_MINUTES`, videos stuck
 * in `processing` for longer than `PROCESSING_STALE_MINUTES` are re-published
 * to `video.process`. Re-publishing is safe by design: the consumer restarts
 * the sweep clock on delivery, the pipeline is idempotent and the terminal
 * state is a single UPDATE, so two workers racing on the same video converge
 * to the same result.
 */
@Injectable()
export class VideosRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VideosRecoveryService.name);
  private readonly queue = queueConfig();
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly amqpConnection: AmqpConnection,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /** Boot sweep first, then the recurring interval sweep. */
  async onModuleInit(): Promise<void> {
    await this.sweepOnce();

    this.sweepTimer = setInterval(
      () => void this.sweepOnce(),
      this.config.sweepIntervalMinutes * 60_000,
    );
    // A live timer alone must not hold the worker process hostage; the
    // AMQP consumer owns the process lifetime.
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
  }

  /**
   * Runs one sweep: re-enqueues every stale `processing` video.
   *
   * @returns how many videos were re-enqueued (for tests and logs).
   */
  async sweepOnce(): Promise<number> {
    const cutoff = new Date(
      Date.now() - this.config.processingStaleMinutes * 60_000,
    );
    const stale = await this.videos.find({
      where: {
        status: VideoStatus.PROCESSING,
        processing_started_at: LessThan(cutoff),
      },
      select: { id: true },
    });

    for (const video of stale) {
      await this.amqpConnection.publish(
        this.queue.exchange,
        this.queue.routingKey,
        { videoId: video.id },
      );
    }

    if (stale.length > 0) {
      this.logger.log(
        `recovery sweep re-enqueued ${stale.length} stale processing video(s)`,
      );
    }

    return stale.length;
  }
}
