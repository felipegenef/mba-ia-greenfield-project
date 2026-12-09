import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VideosWorkerModule } from './worker.module';

async function bootstrap() {
  const logger = new Logger('VideoWorker');

  const app = await NestFactory.createApplicationContext(VideosWorkerModule);

  // Temporary keep-alive: the RabbitMQ consumer registered in a later step
  // owns the process lifetime; until then an empty timer keeps the event
  // loop alive so the container does not exit after boot.
  const keepAlive = setInterval(() => undefined, 60_000);

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      clearInterval(keepAlive);
      void app.close().finally(() => process.exit(0));
    });
  }

  logger.log('Video worker context booted');
}

void bootstrap();
