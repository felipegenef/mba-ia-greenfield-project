import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Video } from '../videos/entities/video.entity';
import { VideosModule } from '../videos/videos.module';
import { VideoProcessorService } from './video-processor.service';

/**
 * Feature module of the video worker core (SI-03.7): wires the
 * VideoProcessorService with the Video repository and the MinIO storage
 * client. The RabbitMQ consumer (src/worker) imports this module and drives
 * `process(videoId)` from the `video-processing` queue.
 *
 * Named VideoProcessorModule (file videos-worker.module.ts) to avoid the
 * class-name clash with the standalone bootstrap module in src/worker.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Video]), VideosModule],
  providers: [VideoProcessorService],
  exports: [VideoProcessorService],
})
export class VideoProcessorModule {}
