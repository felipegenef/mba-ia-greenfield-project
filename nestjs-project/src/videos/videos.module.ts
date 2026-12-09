import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from './entities/video.entity';
import { VideosStorageService } from './videos-storage.service';

@Module({
  imports: [TypeOrmModule.forFeature([Video])],
  providers: [VideosStorageService],
  exports: [TypeOrmModule, VideosStorageService],
})
export class VideosModule {}
