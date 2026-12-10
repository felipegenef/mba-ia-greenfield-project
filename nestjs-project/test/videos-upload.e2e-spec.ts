import { randomBytes } from 'node:crypto';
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

describe('Videos — upload handshake (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let otherToken: string;
  let videoId: string;
  let videoSlug: string;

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

    ownerToken = await registerConfirmAndLogin('uploadowner@example.com');
    otherToken = await registerConfirmAndLogin('uploadother@example.com');

    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Upload Handshake E2E',
        fileName: 'video.mp4',
        contentType: 'video/mp4',
        sizeBytes: 3 * 1024 * 1024 + 1024,
      })
      .expect(201);
    videoId = bodyOf(res).id as string;
    videoSlug = bodyOf(res).slug as string;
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

  function startUpload(token: string | null, id = videoId) {
    const req = request(app.getHttpServer()).post(`/videos/${id}/upload`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  function completeUpload(
    token: string | null,
    id = videoId,
    parts: Array<{ etag: string; partNumber: number }>,
  ) {
    const req = request(app.getHttpServer())
      .post(`/videos/${id}/upload/complete`)
      .send({ parts });
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  it('runs the full handshake as the owner: start, direct PUT, complete → processing', async () => {
    const start = await startUpload(ownerToken).expect(200);
    const startBody = bodyOf(start);
    expect(startBody.uploadId).toBeTruthy();
    expect(startBody.key).toMatch(
      /^videos\/[0-9a-f-]+\/[0-9a-f-]+\/original\.mp4$/,
    );
    const parts = startBody.parts as Array<{ partNumber: number; url: string }>;
    expect(parts).toHaveLength(1);
    expect(parts[0].partNumber).toBe(1);
    expect(typeof parts[0].url).toBe('string');

    // Client uploads the bytes directly to MinIO with the presigned URL.
    const put = await fetch(parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(3 * 1024 * 1024 + 1024)),
    });
    expect(put.ok).toBe(true);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();

    const complete = await completeUpload(ownerToken, videoId, [
      { etag: etag!, partNumber: 1 },
    ]).expect(200);

    const completeBody = bodyOf(complete);
    expect(completeBody.id).toBe(videoId);
    expect(completeBody.slug).toBe(videoSlug);
    expect(completeBody.status).toBe('processing');

    const list = await request(app.getHttpServer())
      .get('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect((bodyOf(list)[0] as ResBody).status).toBe('processing');
  });

  it('reuses the open session on a second start (idempotent)', async () => {
    const first = await startUpload(ownerToken).expect(200);
    const second = await startUpload(ownerToken).expect(200);

    expect(bodyOf(second).uploadId).toBe(bodyOf(first).uploadId);
    expect(bodyOf(second).key).toBe(bodyOf(first).key);
  });

  it('returns 401 for anonymous start and complete', async () => {
    await startUpload(null).expect(401);
    await completeUpload(null, videoId, [{ etag: 'e', partNumber: 1 }]).expect(
      401,
    );
  });

  it('returns 403 with VIDEO_NOT_OWNED for another user start and complete', async () => {
    const res = await startUpload(otherToken).expect(403);
    expect(bodyOf(res).error).toBe('VIDEO_NOT_OWNED');

    // Complete must also be blocked even with a part list at hand.
    const start = await startUpload(ownerToken).expect(200);
    const resComplete = await completeUpload(otherToken, videoId, [
      { etag: 'x', partNumber: 1 },
    ]).expect(403);
    expect(bodyOf(resComplete).error).toBe('VIDEO_NOT_OWNED');

    expect(bodyOf(start).uploadId).toBeTruthy();
  });

  it('returns 404 with VIDEO_NOT_FOUND for an unknown video', async () => {
    const res = await startUpload(
      ownerToken,
      '00000000-0000-0000-0000-000000000000',
    ).expect(404);
    expect(bodyOf(res).error).toBe('VIDEO_NOT_FOUND');
  });

  it('returns 409 with UPLOAD_NOT_INITIALIZED when completing without start', async () => {
    const res = await completeUpload(ownerToken, videoId, [
      { etag: 'e', partNumber: 1 },
    ]).expect(409);

    expect(bodyOf(res).error).toBe('UPLOAD_NOT_INITIALIZED');
  });

  it('returns 422 with INVALID_PART_LIST when the part count does not match', async () => {
    const start = await startUpload(ownerToken).expect(200);
    const partUrl = (bodyOf(start).parts as Array<{ url: string }>)[0].url;
    const etag = (
      await fetch(partUrl, {
        method: 'PUT',
        body: new Uint8Array(randomBytes(1024)),
      })
    ).headers.get('etag');

    const res = await completeUpload(ownerToken, videoId, [
      { etag: etag ?? 'e', partNumber: 1 },
      { etag: 'fake', partNumber: 2 },
    ]).expect(422);

    expect(bodyOf(res).error).toBe('INVALID_PART_LIST');
  });
});
