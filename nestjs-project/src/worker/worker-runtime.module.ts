import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from '../videos/entities/video.entity';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { VideosConsumerModule } from '../videos-worker/videos-consumer.module';
import { VideosRecoveryModule } from '../videos-worker/videos-recovery.module';

/**
 * The worker's runtime graph (TD-08): consumer + recovery sweep + processing
 * pipeline on one consuming RabbitMQ connection. Imported by the standalone
 * bootstrap (`src/worker/main.ts` → `VideosWorkerModule`, which owns config
 * and the database) and by the e2e lifecycle suite, which runs the worker
 * in-process next to the API application.
 *
 * The three entities in the relation chain (User ↔ Channel ↔ Video) are
 * registered so the metadata resolves; the API does the same via its
 * feature modules (AuthModule/VideosModule).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, Channel, Video]),
    VideosConsumerModule,
    VideosRecoveryModule,
  ],
})
export class VideosWorkerRuntimeModule {}
