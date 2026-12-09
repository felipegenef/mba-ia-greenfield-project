import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import { Not, Repository } from 'typeorm';
import queueConfig from '../config/queue.config';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';
import type { VideoProcessingMessage } from '../videos/videos-queue-publisher.service';
import { VideoProcessorService } from './video-processor.service';

/**
 * Resolved once at module-import time: the @RabbitSubscribe decorator needs
 * plain values (decorator arguments cannot be injected). `src/worker/main.ts`
 * loads dotenv before importing the module graph, so custom `.env` values
 * apply here the same way they do for the API-side publisher.
 */
const rabbitTopology = queueConfig();

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The consuming end of the video pipeline (TD-01/TD-07/TD-08): one job type
 * (`video.process`, payload `{ videoId }`) on the named durable queue
 * `video-processing`, dead-lettered to `streamtube.dlx`, prefetch 1 (module
 * config) so one worker processes one heavy job at a time.
 *
 * Per delivery: restart the sweep clock (conditional UPDATE — `ready` videos
 * are left untouched on idempotent re-deliveries), then run the processor.
 * Returning void acks; on failure the processor has already marked the video
 * `error`, and `new Nack(false)` dead-letters the job (no requeue loop —
 * TD-07 has no retry counter). `allowNonJsonMessages` keeps poison payloads
 * flowing into the handler instead of dying in the deserializer, so they are
 * dead-lettered with the evidence intact.
 */
@Injectable()
export class VideosConsumerService {
  private readonly logger = new Logger(VideosConsumerService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly processor: VideoProcessorService,
  ) {}

  @RabbitSubscribe({
    exchange: rabbitTopology.exchange,
    routingKey: rabbitTopology.routingKey,
    queue: rabbitTopology.queue,
    queueOptions: {
      durable: true,
      deadLetterExchange: rabbitTopology.deadLetterExchange,
    },
    allowNonJsonMessages: true,
  })
  async processVideoJob(message: unknown): Promise<void | Nack> {
    const videoId = (message as VideoProcessingMessage | null)?.videoId;

    if (typeof videoId !== 'string' || !UUID_PATTERN.test(videoId)) {
      this.logger.error(
        `malformed job payload — dead-lettering: ${JSON.stringify(message) ?? String(message)}`,
      );
      return new Nack(false);
    }

    try {
      // Sweep clock for this attempt; ready videos are left untouched.
      await this.videos.update(
        { id: videoId, status: Not(VideoStatus.READY) },
        { processing_started_at: new Date() },
      );

      // Resolves (ack) when the video reaches `ready` — or silently when it
      // is unknown (deleted between publish and consume) or already ready.
      // Throws after marking the video `error` on pipeline failure (TD-07).
      await this.processor.process(videoId);
    } catch (err) {
      this.logger.error(
        `video ${videoId} processing failed — dead-lettering job: ${String(err)}`,
      );
      return new Nack(false);
    }
  }
}
