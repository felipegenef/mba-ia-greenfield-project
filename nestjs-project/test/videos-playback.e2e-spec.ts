import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { MailService } from '../src/mail/mail.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';

type ResBody = Record<string, any>;
const bodyOf = (res: { body: unknown }): ResBody => res.body as ResBody;

describe('Videos — public playback and download (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let draftSlug: string;
  let draftId: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();

    accessToken = await registerConfirmAndLogin('playbackowner@example.com');
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        title: 'Playback E2E',
        fileName: 'video.mp4',
        contentType: 'video/mp4',
        sizeBytes: 1024,
      })
      .expect(201);
    draftId = bodyOf(res).id as string;
    draftSlug = bodyOf(res).slug as string;
  });

  async function captureConfirmationToken(
    email: string,
    password = 'password123',
  ): Promise<string> {
    const authService = app.get(AuthService);
    const mailServiceInstance = (
      authService as unknown as { mailService: MailService }
    ).mailService;
    let capturedToken = '';
    jest
      .spyOn(mailServiceInstance, 'sendConfirmationEmail')
      .mockImplementationOnce((_e: string, _n: string, t: string) => {
        capturedToken = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password });
    return capturedToken;
  }

  async function registerConfirmAndLogin(
    email: string,
    password = 'password123',
  ): Promise<string> {
    const token = await captureConfirmationToken(email, password);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password });
    return bodyOf(res).access_token as string;
  }

  describe('GET /videos/:slug', () => {
    it('returns the public metadata anonymously for an existing video', async () => {
      const res = await request(app.getHttpServer())
        .get(`/videos/${draftSlug}`)
        .expect(200);

      const body = bodyOf(res);
      expect(body.id).toBe(draftId);
      expect(body.slug).toBe(draftSlug);
      expect(body.title).toBe('Playback E2E');
      expect(body.status).toBe('draft');
      expect(body.playlistUrl).toBeUndefined();
      expect(body.thumbnailUrl).toBeUndefined();
    });

    it('does not leak internal columns in the public payload', async () => {
      const res = await request(app.getHttpServer())
        .get(`/videos/${draftSlug}`)
        .expect(200);

      expect(bodyOf(res).channel_id).toBeUndefined();
      expect(bodyOf(res).upload_id).toBeUndefined();
      expect(bodyOf(res).original_key).toBeUndefined();
    });

    it('returns 404 with VIDEO_NOT_FOUND for an unknown slug', async () => {
      const res = await request(app.getHttpServer())
        .get('/videos/does-not-exist')
        .expect(404);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
    });
  });

  describe('GET /videos/:slug/download', () => {
    it('returns 409 with VIDEO_NOT_READY for a draft video', async () => {
      const res = await request(app.getHttpServer())
        .get(`/videos/${draftSlug}/download`)
        .expect(409);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_READY');
    });

    it('returns 404 with VIDEO_NOT_FOUND for an unknown slug', async () => {
      const res = await request(app.getHttpServer())
        .get('/videos/does-not-exist/download')
        .expect(404);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
    });
  });

  describe('DELETE /videos/:id', () => {
    it('removes the video for the owner and then 404s publicly', async () => {
      await request(app.getHttpServer())
        .delete(`/videos/${draftId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(204);

      await request(app.getHttpServer())
        .get(`/videos/${draftSlug}`)
        .expect(404);
    });

    it('returns 403 with VIDEO_NOT_OWNED for another user', async () => {
      const otherToken = await registerConfirmAndLogin(
        'playbackother@example.com',
      );

      const res = await request(app.getHttpServer())
        .delete(`/videos/${draftId}`)
        .set('Authorization', `Bearer ${otherToken}`)
        .expect(403);

      expect(bodyOf(res).error).toBe('VIDEO_NOT_OWNED');
    });

    it('returns 401 for an anonymous request', async () => {
      await request(app.getHttpServer())
        .delete(`/videos/${draftId}`)
        .expect(401);
    });
  });
});
