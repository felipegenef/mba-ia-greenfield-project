import { Injectable } from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import queueConfig from '../config/queue.config';

export interface VideoProcessingMessage {
  videoId: string;
}

/**
 * Thin, unit-mockable wrapper over the RabbitMQ publisher: one job type
 * (`video.process`) carrying the video pointer only (TD-07).
 *
 * The queue config is read straight from the environment (the same factory
 * registered in the `queue` namespace), so the provider does not need a
 * ConfigModule in every module context that uses VideosModule.
 */
@Injectable()
export class VideosQueuePublisherService {
  private readonly queue = queueConfig();

  constructor(private readonly amqpConnection: AmqpConnection) {}

  /** Publishes a persistent processing job for the given video. */
  publishVideoProcessing(videoId: string): Promise<boolean> {
    const message: VideoProcessingMessage = { videoId };

    return this.amqpConnection.publish(
      this.queue.exchange,
      this.queue.routingKey,
      message,
    );
  }
}
