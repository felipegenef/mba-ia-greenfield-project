import { Module } from '@nestjs/common';
import {
  RabbitMQModule as NestRabbitMQModule,
  type RabbitMQConfig,
} from '@golevelup/nestjs-rabbitmq';
import queueConfig from '../config/queue.config';

/**
 * RabbitMQ wiring for the API side of the video pipeline (TD-01/TD-08):
 * the API only PUBLISHES jobs, so handlers are disabled. The topology is
 * declared here — exchanges `streamtube.videos` and `streamtube.dlx`
 * (topic, durable) plus the DLQ bound to the DLX with the job routing key.
 * The `video-processing` queue is declared by the worker (consumer side).
 *
 * `wait: false` bootstraps without blocking when the broker is briefly
 * unavailable; publishes buffer on the amqp-connection-manager channel.
 *
 * The queue config is resolved directly from the environment inside the
 * factory (same values the registered `queue` namespace produces), so the
 * module does not require a global ConfigModule in any boot context.
 */
const ConfiguredRabbitMQModule = NestRabbitMQModule.forRootAsync({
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
      registerHandlers: false,
      connectionInitOptions: { wait: false, reject: false },
    };
  },
});

/** Single application-wide RabbitMQ connection shared by API modules. */
@Module({
  imports: [ConfiguredRabbitMQModule],
  exports: [ConfiguredRabbitMQModule],
})
export class RabbitMQModule {}
