import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Nack } from '@golevelup/nestjs-rabbitmq';
import { Not, type Repository } from 'typeorm';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';
import { VideoProcessorService } from './video-processor.service';
import { VideosConsumerService } from './videos-consumer.service';

describe('VideosConsumerService', () => {
  let service: VideosConsumerService;
  let update: jest.Mock<Promise<unknown>, [unknown, unknown]>;
  let processorProcess: jest.Mock<Promise<void>, [string]>;
  let processor: { process: (videoId: string) => Promise<void> };

  beforeEach(async () => {
    update = jest.fn<Promise<unknown>, [unknown, unknown]>().mockResolvedValue({
      affected: 1,
    });
    processorProcess = jest
      .fn<Promise<void>, [string]>()
      .mockResolvedValue(undefined);
    processor = { process: processorProcess };
    const videos = { update } as unknown as Pick<Repository<Video>, 'update'>;

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        VideosConsumerService,
        { provide: getRepositoryToken(Video), useValue: videos },
        { provide: VideoProcessorService, useValue: processor },
      ],
    }).compile();

    service = moduleRef.get(VideosConsumerService);
  });

  it('should restart the sweep clock and run the processor, acking by void', async () => {
    const videoId = '0b8f6f5e-9a1e-4f6e-8a2e-3f1d2c4b5a67';

    await expect(service.processVideoJob({ videoId })).resolves.toBeUndefined();

    expect(update).toHaveBeenCalledTimes(1);
    const [criteria, patch] = update.mock.calls[0];
    expect(criteria).toEqual({ id: videoId, status: Not(VideoStatus.READY) });
    expect(
      (patch as { processing_started_at: Date }).processing_started_at,
    ).toBeInstanceOf(Date);
    expect(processorProcess).toHaveBeenCalledTimes(1);
    expect(processorProcess).toHaveBeenCalledWith(videoId);
  });

  it('should dead-letter malformed payloads without touching the processor', async () => {
    const cases: unknown[] = [
      undefined,
      null,
      'not-an-object',
      {},
      { videoId: 42 },
      { videoId: 'not-a-uuid' },
      { videoId: '' },
    ];

    for (const message of cases) {
      const result = await service.processVideoJob(message);

      expect(result).toBeInstanceOf(Nack);
      expect((result as Nack).requeue).toBe(false);
    }

    expect(update).not.toHaveBeenCalled();
    expect(processorProcess).not.toHaveBeenCalled();
  });

  it('should dead-letter the job without requeueing when the pipeline fails', async () => {
    const videoId = 'f2d1c0b9-8a76-4c32-9b10-6f5e4d3c2b1a';
    processorProcess.mockRejectedValue(
      new Error('ffprobe failed (exit 1): Invalid data'),
    );

    const result = await service.processVideoJob({ videoId });

    expect(result).toBeInstanceOf(Nack);
    expect((result as Nack).requeue).toBe(false);
    // The processor marks the video `error` itself (TD-07); the consumer
    // must not swallow the job silently nor requeue it in a loop.
    expect(processorProcess).toHaveBeenCalledTimes(1);
  });
});
