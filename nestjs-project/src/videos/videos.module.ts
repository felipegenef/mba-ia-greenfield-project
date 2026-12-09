import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { Channel } from '../channels/entities/channel.entity';
import { VideoSlugService } from './video-slug.service';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { VideosStorageService } from './videos-storage.service';

@Module({
  imports: [TypeOrmModule.forFeature([Video, Channel])],
  controllers: [VideosController],
  providers: [VideosStorageService, VideoSlugService, VideosService],
  exports: [TypeOrmModule, VideosStorageService, VideosService],
})
export class VideosModule {}
