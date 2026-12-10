import { registerAs } from '@nestjs/config';

/**
 * RabbitMQ topology for video processing jobs (TD-01).
 * The broker host must be the Compose service name, never localhost.
 */
export default registerAs('queue', () => ({
  uri: process.env.RABBITMQ_URI || 'amqp://streamtube:streamtube@rabbitmq:5672',
  exchange: process.env.RABBITMQ_EXCHANGE || 'streamtube.videos',
  deadLetterExchange: process.env.RABBITMQ_DLX || 'streamtube.dlx',
  deadLetterQueue: process.env.RABBITMQ_DLQ || 'video-processing-dlq',
  queue: process.env.RABBITMQ_QUEUE || 'video-processing',
  // Routing key is fixed by the phase design: one job type only.
  routingKey: 'video.process',
}));
