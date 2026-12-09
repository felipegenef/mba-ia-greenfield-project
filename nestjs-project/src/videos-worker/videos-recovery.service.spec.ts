import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import videosConfig from '../config/videos.config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { LessThan } from 'typeorm';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/enums/video-status.enum';
import { VideosRecoveryService } from './videos-recovery.service';

describe('VideosRecoveryService', () => {
  const FIXED_NOW = new Date('2026-12-09T15:00:00.000Z').getTime();
  const STALE_MINUTES = 15;
  const SWEEP_INTERVAL_MS = 5 * 60_000;

  let service: VideosRecoveryService;
  let videos: {
    find: jest.Mock;
  };
  let publish: jest.Mock;

  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(FIXED_NOW);

    videos = { find: jest.fn().mockResolvedValue([]) };
    publish = jest.fn().mockResolvedValue(true);

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, load: [videosConfig] })],
      providers: [
        VideosRecoveryService,
        { provide: getRepositoryToken(Video), useValue: videos },
        { provide: AmqpConnection, useValue: { publish } },
      ],
    }).compile();

    service = moduleRef.get(VideosRecoveryService);
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  it('should re-publish one job per stale processing video with the phase topology', async () => {
    const staleId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const otherStaleId = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
    videos.find.mockResolvedValue([{ id: staleId }, { id: otherStaleId }]);

    const count = await service.sweepOnce();

    expect(count).toBe(2);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenNthCalledWith(
      1,
      'streamtube.videos',
      'video.process',
      { videoId: staleId },
    );
    expect(publish).toHaveBeenNthCalledWith(
      2,
      'streamtube.videos',
      'video.process',
      { videoId: otherStaleId },
    );
  });

  it('should query only processing videos older than the stale window', async () => {
    await service.sweepOnce();

    expect(videos.find).toHaveBeenCalledTimes(1);
    const [firstArgs] = videos.find.mock.calls as unknown as [unknown[]];
    const findOptions = firstArgs[0] as {
      where: { status: VideoStatus; processing_started_at: unknown };
    };
    const cutoff = findOptions.where.processing_started_at as ReturnType<
      typeof LessThan
    >;
    expect(findOptions.where.status).toBe(VideoStatus.PROCESSING);
    expect(cutoff.value).toEqual(new Date(FIXED_NOW - STALE_MINUTES * 60_000));
  });

  it('should sweep on boot and on every configured interval', async () => {
    videos.find.mockResolvedValue([{ id: 'boot-sweep' }]);
    await service.onModuleInit();
    // Boot sweep ran.
    expect(publish).toHaveBeenCalledTimes(1);

    // Nothing until the interval fires.
    await jest.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS - 1);
    expect(publish).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(publish).toHaveBeenCalledTimes(2);

    // Destroyed timer stops sweeping.
    service.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS * 3);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('should publish nothing when no video is stale', async () => {
    videos.find.mockResolvedValue([]);

    const count = await service.sweepOnce();

    expect(count).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });
});
