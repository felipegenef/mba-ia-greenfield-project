import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VideoWorkerRabbitMQModule } from '../rabbitmq/rabbitmq-worker.module';
import { Video } from '../videos/entities/video.entity';
import { VideosRecoveryService } from './videos-recovery.service';

/**
 * Wires the recovery sweep (SI-03.8): the service re-publishes stale
 * `processing` videos on the consuming connection's producer side.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Video]), VideoWorkerRabbitMQModule],
  providers: [VideosRecoveryService],
  exports: [VideosRecoveryService],
})
export class VideosRecoveryModule {}
