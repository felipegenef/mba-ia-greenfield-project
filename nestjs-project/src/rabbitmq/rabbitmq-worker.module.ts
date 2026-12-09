import { Module } from '@nestjs/common';
import {
  MessageHandlerErrorBehavior,
  RabbitMQModule as NestRabbitMQModule,
  type RabbitMQConfig,
} from '@golevelup/nestjs-rabbitmq';
import queueConfig from '../config/queue.config';

/**
 * RabbitMQ wiring for the WORKER side of the video pipeline (TD-08): this
 * process CONSUMES `video-processing` jobs, so @RabbitSubscribe handlers are
 * registered (the lib asserts + binds the queue from the decorator options —
 * durable, dead-lettered to `streamtube.dlx`). Exchanges, DLQ and persistent
 * publishes mirror the API module so a worker can bootstrap with the broker
 * alone.
 *
 * `wait: true` (15s) because consuming is the worker's whole life: booting
 * without a broker connection would leave it idle and undetectable.
 * `prefetchCount: 1` makes the worker process one heavy job at a time.
 * `defaultSubscribeErrorBehavior: NACK` dead-letters unexpected handler
 * crashes instead of requeue-looping them forever (TD-07).
 */
const ConfiguredWorkerRabbitMQModule = NestRabbitMQModule.forRootAsync({
  useFactory: (): RabbitMQConfig => {
    const queue = queueConfig();

    return {
      uri: queue.uri,
      exchanges: [
        { name: queue.exchange, type: 'topic', options: { durable: true } },
        {
          name: queue.deadLetterExchange,
          type: 'topic',
          options: { durable: true },
        },
      ],
      queues: [
        {
          name: queue.deadLetterQueue,
          options: { durable: true },
          exchange: queue.deadLetterExchange,
          routingKey: queue.routingKey,
        },
      ],
      defaultPublishOptions: { persistent: true },
      prefetchCount: 1,
      defaultSubscribeErrorBehavior: MessageHandlerErrorBehavior.NACK,
      registerHandlers: true,
      connectionInitOptions: { wait: true, timeout: 15_000, reject: true },
    };
  },
});

/** Single application-wide consuming RabbitMQ connection for the worker. */
@Module({
  imports: [ConfiguredWorkerRabbitMQModule],
  exports: [ConfiguredWorkerRabbitMQModule],
})
export class VideoWorkerRabbitMQModule {}
