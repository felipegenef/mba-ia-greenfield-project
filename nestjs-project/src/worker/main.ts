// First import: the RabbitMQ consumer decorator resolves the queue topology
// at module-import time, so the environment must be loaded before the module
// graph below. dotenv never overwrites variables already present.
import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VideosWorkerModule } from './worker.module';

async function bootstrap() {
  const logger = new Logger('VideoWorker');

  const app = await NestFactory.createApplicationContext(VideosWorkerModule);
  // SIGINT/SIGTERM → lifecycle shutdown: the RabbitMQ connection closes
  // (unregistering the consumer) and the process exits with the loop.
  app.enableShutdownHooks();

  logger.log('Video worker booted — consuming video.process jobs');
}

void bootstrap();
