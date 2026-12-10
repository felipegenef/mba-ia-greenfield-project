import { Test } from '@nestjs/testing';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { VideosQueuePublisherService } from './videos-queue-publisher.service';

describe('VideosQueuePublisherService', () => {
  let service: VideosQueuePublisherService;
  let publishMock: jest.Mock;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosQueuePublisherService,
        { provide: AmqpConnection, useValue: { publish: jest.fn() } },
      ],
    }).compile();

    service = moduleRef.get(VideosQueuePublisherService);
    publishMock = moduleRef.get(AmqpConnection).publish as jest.Mock;
  });

  it('publishes the video pointer to the configured exchange and routing key', async () => {
    publishMock.mockResolvedValue(true);

    await expect(service.publishVideoProcessing('video-1')).resolves.toBe(true);

    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith(
      'streamtube.videos',
      'video.process',
      { videoId: 'video-1' },
    );
  });

  it('propagates publish failures to the caller', async () => {
    publishMock.mockRejectedValue(new Error('broker unreachable'));

    await expect(service.publishVideoProcessing('video-2')).rejects.toThrow(
      'broker unreachable',
    );
  });
});
