import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RabbitMQModule } from '../rabbitmq/rabbitmq.module';
import { VideoSlugService } from './video-slug.service';
import { VideosController } from './videos.controller';
import { VideosQueuePublisherService } from './videos-queue-publisher.service';
import { VideosService } from './videos.service';
import { VideosStorageService } from './videos-storage.service';
import { VideosUploadsService } from './videos-uploads.service';

@Module({
  imports: [TypeOrmModule.forFeature([Video, Channel]), RabbitMQModule],
  controllers: [VideosController],
  providers: [
    VideosStorageService,
    VideoSlugService,
    VideosService,
    VideosQueuePublisherService,
    VideosUploadsService,
  ],
  exports: [
    TypeOrmModule,
    VideosStorageService,
    VideosService,
    VideosUploadsService,
    VideosQueuePublisherService,
  ],
})
export class VideosModule {}
