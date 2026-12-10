import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { MailService } from '../src/mail/mail.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';

type ResBody = Record<string, any>;
const bodyOf = (res: { body: unknown }): ResBody => res.body as ResBody;

const MAX_VIDEO_SIZE_BYTES = Number(
  process.env.MAX_VIDEO_SIZE_BYTES || 10737418240,
);

function draftPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    title: 'Meu Vídeo E2E',
    description: 'vídeo criado pelo e2e',
    fileName: 'video.mp4',
    contentType: 'video/mp4',
    sizeBytes: 1024,
    ...overrides,
  };
}

describe('Videos — draft creation (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let accessToken: string;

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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    accessToken = await registerConfirmAndLogin('videoowner@example.com');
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

  describe('POST /videos', () => {
    it('returns 201 with { id, slug, title, status: draft } for the authenticated user', async () => {
      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(draftPayload())
        .expect(201);

      const body = bodyOf(res);
      expect(body.id).toBeDefined();
      expect(body.slug).toMatch(/^[a-z0-9-]+$/);
      expect(body.title).toBe('Meu Vídeo E2E');
      expect(body.status).toBe('draft');
    });

    it('returns 401 for an anonymous request', async () => {
      await request(app.getHttpServer())
        .post('/videos')
        .send(draftPayload())
        .expect(401);
    });

    it('returns 413 with VIDEO_TOO_LARGE when sizeBytes exceeds the maximum', async () => {
      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(draftPayload({ sizeBytes: MAX_VIDEO_SIZE_BYTES + 1 }))
        .expect(413);

      expect(bodyOf(res).error).toBe('VIDEO_TOO_LARGE');
    });

    it('returns 422 with VIDEO_INVALID_MIME for a non-video content type', async () => {
      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(draftPayload({ contentType: 'text/plain' }))
        .expect(422);

      expect(bodyOf(res).error).toBe('VIDEO_INVALID_MIME');
    });

    it('returns 400 with VALIDATION_ERROR on missing fields', async () => {
      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ title: 'only title' })
        .expect(400);

      expect(bodyOf(res).error).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /videos', () => {
    it('lists the channel videos of the authenticated user', async () => {
      await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(draftPayload({ title: 'Listado' }))
        .expect(201);

      const res = await request(app.getHttpServer())
        .get('/videos')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      const list = bodyOf(res) as unknown[];
      expect(list).toHaveLength(1);
      expect((list[0] as ResBody).title).toBe('Listado');
      expect((list[0] as ResBody).status).toBe('draft');
    });

    it('returns 401 for an anonymous request', async () => {
      await request(app.getHttpServer()).get('/videos').expect(401);
    });
  });
});
