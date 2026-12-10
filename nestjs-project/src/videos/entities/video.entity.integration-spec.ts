import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { Video } from './video.entity';
import { VideoStatus } from '../enums/video-status.enum';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let userCounter = 0;
  async function createUser(): Promise<User> {
    return userRepository.save(
      userRepository.create({
        email: `vid_user_${++userCounter}@example.com`,
        password: 'hashed',
      }),
    );
  }

  async function createChannel(user: User, nickname: string): Promise<Channel> {
    return channelRepository.save(
      channelRepository.create({
        name: nickname,
        nickname,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(channel: Channel, slug: string): Video {
    return videoRepository.create({
      title: 'My video',
      slug,
      channel_id: channel.id,
    });
  }

  it('should persist a draft with column defaults', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');

    const video = await videoRepository.save(buildVideo(channel, 'my-video'));

    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.created_at).toBeInstanceOf(Date);
    expect(video.updated_at).toBeInstanceOf(Date);
    expect(video.upload_id).toBeNull();
    expect(video.original_key).toBeNull();
    expect(video.original_size_bytes).toBeNull();
    expect(video.thumbnail_key).toBeNull();
    expect(video.hls_playlist_key).toBeNull();
    expect(video.duration_seconds).toBeNull();
    expect(video.error_message).toBeNull();
    expect(video.processing_started_at).toBeNull();
    expect(video.uploaded_at).toBeNull();
  });

  it('should enforce the status CHECK constraint', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');

    const video = buildVideo(channel, 'bogus-status');
    (video as { status: string }).status = 'bogus';

    await expect(videoRepository.save(video)).rejects.toThrow(
      /CHK_videos_status/,
    );
  });

  it('should enforce the globally unique slug constraint', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');

    await videoRepository.save(buildVideo(channel, 'same-slug'));
    await expect(
      videoRepository.save(buildVideo(channel, 'same-slug')),
    ).rejects.toThrow(/UQ_videos_slug/);
  });

  it('should cascade delete videos when the channel is removed', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');
    await videoRepository.save(buildVideo(channel, 'cascade-me'));
    expect(await videoRepository.count()).toBe(1);

    await channelRepository.delete(channel.id);

    expect(await videoRepository.count()).toBe(0);
  });

  it('should load the related channel via the ManyToOne relation', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');
    await videoRepository.save(buildVideo(channel, 'rel-video'));

    const found = await videoRepository.findOne({
      where: { slug: 'rel-video' },
      relations: ['channel'],
    });

    expect(found?.channel.nickname).toBe('vidchan');
    expect(found?.channel.user_id).toBe(user.id);
  });

  it('should round-trip a 10GB bigint size as a number', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');
    const saved = await videoRepository.save({
      ...buildVideo(channel, 'big-video'),
      original_size_bytes: 10737418240,
    });

    const found = await videoRepository.findOneOrFail({
      where: { slug: 'big-video' },
    });
    expect(found.original_size_bytes).toBe(10737418240);
    expect(saved.original_size_bytes).toBe(10737418240);
  });

  it('should persist processing transitions with timestamps', async () => {
    const user = await createUser();
    const channel = await createChannel(user, 'vidchan');
    const video = await videoRepository.save(buildVideo(channel, 'transition'));

    const now = new Date();
    video.status = VideoStatus.PROCESSING;
    video.processing_started_at = now;
    video.original_key = `videos/${channel.id}/${video.id}/original.mp4`;
    await videoRepository.save(video);

    const found = await videoRepository.findOneOrFail({
      where: { slug: 'transition' },
    });
    expect(found.status).toBe(VideoStatus.PROCESSING);
    expect(found.processing_started_at).toBeInstanceOf(Date);
    expect(found.original_key).toBe(
      `videos/${channel.id}/${video.id}/original.mp4`,
    );
  });
});
