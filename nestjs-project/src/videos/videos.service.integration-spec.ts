import { DataSource, Repository } from 'typeorm';
import type { ConfigType } from '@nestjs/config';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video } from './entities/video.entity';
import { VideoStatus } from './enums/video-status.enum';
import {
  VideoNotOwnedException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './video.exceptions';
import { VideoSlugService } from './video-slug.service';
import { VideosService } from './videos.service';
import { VideosStorageService } from './videos-storage.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

function realStorageConfig(): ConfigType<typeof storageConfig> {
  return {
    endpoint: process.env.MINIO_ENDPOINT || 'http://minio:9000',
    accessKey: process.env.MINIO_ACCESS_KEY || 'streamtube',
    secretKey: process.env.MINIO_SECRET_KEY || 'streamtube',
    bucket: process.env.MINIO_BUCKET || 'streamtube',
    region: process.env.MINIO_REGION || 'us-east-1',
    maxVideoSizeBytes: Number(process.env.MAX_VIDEO_SIZE_BYTES || 10737418240),
    uploadPartSizeBytes: Number(
      process.env.UPLOAD_PART_SIZE_BYTES || 104857600,
    ),
    presignPartsExpiration: 3600,
    presignPlaylistExpiration: 600,
    presignThumbnailExpiration: 3600,
    presignDownloadExpiration: 900,
  };
}

function draftDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
  return {
    title: 'Meu Vídeo de Integração',
    fileName: 'video.mp4',
    contentType: 'video/mp4',
    sizeBytes: 2048,
    ...overrides,
  };
}

describe('VideosService (integration — real DB and MinIO)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let storage: VideosStorageService;
  let seedS3: S3Client;
  let service: VideosService;
  let bucket: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);

    const config = realStorageConfig();
    bucket = config.bucket;
    storage = new VideosStorageService(config);
    seedS3 = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
    });

    service = new VideosService(
      videoRepository,
      channelRepository,
      dataSource,
      new VideoSlugService(),
      storage,
      config,
    );
  });

  afterAll(async () => {
    storage.onModuleDestroy();
    seedS3.destroy();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let userCounter = 0;
  async function createUserWithChannel(): Promise<{
    user: User;
    channel: Channel;
  }> {
    const user = await userRepository.save(
      userRepository.create({
        email: `videos_svc_${++userCounter}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await channelRepository.save(
      channelRepository.create({
        name: `channel-${userCounter}`,
        nickname: `channel_${userCounter}`,
        user_id: user.id,
      }),
    );
    return { user, channel };
  }

  describe('createDraft', () => {
    it('persists the draft with a unique slug and the declared size/mime', async () => {
      const { user, channel } = await createUserWithChannel();

      const result = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );

      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(result.title).toBe('Meu Vídeo de Integração');
      expect(result.slug).toMatch(/^meu-video-de-integracao-[a-z0-9]{8}$/);

      const persisted = await videoRepository.findOneByOrFail({
        id: result.id,
      });
      expect(persisted.slug).toBe(result.slug);
      expect(persisted.channel_id).toBe(channel.id);
      expect(persisted.status).toBe(VideoStatus.DRAFT);
      expect(persisted.original_mime_type).toBe('video/mp4');
      expect(persisted.original_size_bytes).toBe(2048);
      expect(persisted.upload_id).toBeNull();
    });

    it('gives two drafts of the same title different slugs', async () => {
      const { user } = await createUserWithChannel();

      const first = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );
      const second = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );

      expect(first.slug).not.toBe(second.slug);

      const videos = await videoRepository.find();
      expect(videos).toHaveLength(2);
      expect(new Set(videos.map((v) => v.slug)).size).toBe(2);
    });
  });

  describe('listByChannel', () => {
    it('returns only the caller channel videos', async () => {
      const mine = await createUserWithChannel();
      const other = await createUserWithChannel();

      await service.createDraft(
        { sub: mine.user.id, email: mine.user.email },
        draftDto({ title: 'Meu' }),
      );
      await service.createDraft(
        { sub: other.user.id, email: other.user.email },
        draftDto({ title: 'De Outro' }),
      );

      const list = await service.listByChannel({
        sub: mine.user.id,
        email: mine.user.email,
      });

      expect(list).toHaveLength(1);
      expect(list[0].title).toBe('Meu');
      expect(list[0].status).toBe(VideoStatus.DRAFT);
      expect(list[0].durationSeconds).toBeNull();
    });
  });

  describe('deleteVideo', () => {
    it('removes the storage artifacts and the row for the owner', async () => {
      const { user } = await createUserWithChannel();
      const created = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );

      const video = await videoRepository.findOneByOrFail({ id: created.id });
      const prefix = `videos/${video.channel_id}/${video.id}/`;
      await seedS3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `${prefix}original.mp4`,
          Body: Buffer.from('bytes'),
        }),
      );

      await service.deleteVideo(created.id, {
        sub: user.id,
        email: user.email,
      });

      expect(await videoRepository.findOneBy({ id: created.id })).toBeNull();
      expect(await storage.headObject(`${prefix}original.mp4`)).toBeNull();
    });

    it('rejects deletion by a user that does not own the video', async () => {
      const owner = await createUserWithChannel();
      const intruder = await createUserWithChannel();
      const created = await service.createDraft(
        { sub: owner.user.id, email: owner.user.email },
        draftDto(),
      );

      await expect(
        service.deleteVideo(created.id, {
          sub: intruder.user.id,
          email: intruder.user.email,
        }),
      ).rejects.toThrow(VideoNotOwnedException);

      expect(
        await videoRepository.findOneBy({ id: created.id }),
      ).not.toBeNull();
    });

    it('rejects deletion of an unknown video', async () => {
      const { user } = await createUserWithChannel();

      await expect(
        service.deleteVideo('00000000-0000-0000-0000-000000000000', {
          sub: user.id,
          email: user.email,
        }),
      ).rejects.toThrow(VideoNotFoundException);
    });
  });

  describe('getBySlugPublic (draft)', () => {
    it('returns metadata without playback URLs and 404s unknown slugs', async () => {
      const { user } = await createUserWithChannel();
      const created = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );

      const metadata = await service.getBySlugPublic(created.slug);
      expect(metadata.status).toBe(VideoStatus.DRAFT);
      expect(metadata.playlistUrl).toBeUndefined();
      expect(metadata.thumbnailUrl).toBeUndefined();

      await expect(service.getBySlugPublic('missing-slug')).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });

  describe('playback artifacts for a ready video (real MinIO presigns)', () => {
    async function seedReadyVideo(): Promise<Video> {
      const { user, channel } = await createUserWithChannel();
      const created = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );
      const video = await videoRepository.findOneByOrFail({ id: created.id });

      const originalKey = `videos/${channel.id}/${video.id}/original.mp4`;
      const playlistKey = `videos/${channel.id}/${video.id}/hls/playlist.m3u8`;
      const thumbnailKey = `thumbnails/${channel.id}/${video.id}.jpg`;

      for (const [key, body] of [
        [originalKey, 'original-bytes'],
        [playlistKey, '#EXTM3U'],
        [thumbnailKey, 'jpeg-bytes'],
      ] as const) {
        await seedS3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: Buffer.from(body),
          }),
        );
      }

      await videoRepository.update(video.id, {
        status: VideoStatus.READY,
        original_key: originalKey,
        hls_playlist_key: playlistKey,
        thumbnail_key: thumbnailKey,
        duration_seconds: 2,
        width: 1280,
        height: 720,
      });

      return videoRepository.findOneByOrFail({ id: video.id });
    }

    async function fetchOk(url: string): Promise<Response> {
      const res = await fetch(url);
      expect(res.status).toBe(200);
      return res;
    }

    it('presigns the playlist and the thumbnail and both resolve against MinIO', async () => {
      const video = await seedReadyVideo();

      const metadata = await service.getBySlugPublic(video.slug);

      expect(metadata.status).toBe(VideoStatus.READY);
      expect(metadata.durationSeconds).toBe(2);
      expect(metadata.width).toBe(1280);
      expect(metadata.height).toBe(720);

      const playlist = await fetchOk(metadata.playlistUrl!);
      expect(await playlist.text()).toBe('#EXTM3U');
      await fetchOk(metadata.thumbnailUrl!);
    });

    it('presigns the original download with attachment filename slug.ext', async () => {
      const video = await seedReadyVideo();

      const download = await service.getDownloadBySlug(video.slug);

      expect(download.expiresIn).toBe(900);
      const res = await fetchOk(download.downloadUrl);
      expect(res.headers.get('content-disposition')).toContain('attachment');
      expect(res.headers.get('content-disposition')).toContain(
        `${video.slug}.mp4`,
      );
      expect(Buffer.from(await res.arrayBuffer()).toString()).toBe(
        'original-bytes',
      );
    });

    it('still 409s the download for a video that is not ready', async () => {
      const { user } = await createUserWithChannel();
      const created = await service.createDraft(
        { sub: user.id, email: user.email },
        draftDto(),
      );

      await expect(service.getDownloadBySlug(created.slug)).rejects.toThrow(
        VideoNotReadyException,
      );
    });
  });
});
