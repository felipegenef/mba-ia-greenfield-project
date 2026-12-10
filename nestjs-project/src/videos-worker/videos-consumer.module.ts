import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VideoWorkerRabbitMQModule } from '../rabbitmq/rabbitmq-worker.module';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessorModule } from './videos-worker.module';
import { VideosConsumerService } from './videos-consumer.service';

/**
 * Wires the RabbitMQ consumer with the processing pipeline (SI-03.7): the
 * consumer service registers its `@RabbitSubscribe` on the consuming
 * connection and drives `VideoProcessorService.process(videoId)`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Video]),
    VideoProcessorModule,
    VideoWorkerRabbitMQModule,
  ],
  providers: [VideosConsumerService],
  exports: [VideosConsumerService],
})
export class VideosConsumerModule {}
