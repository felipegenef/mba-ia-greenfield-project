---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-09T16:48:18-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T17:41:06-03:00"
  docs/phases/phase-03-videos/context.md: "2026-12-09T18:30:00-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-09T18:35:00-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the complete video ingestion pipeline: direct-to-MinIO multipart upload of files up to 10GB without the API touching video bytes, automatic background processing (metadata via ffprobe, thumbnail + HLS via ffmpeg) through RabbitMQ consumed by a dedicated worker container, unique public slug URLs, HLS streaming and original-file download — all wired in Docker Compose with real-infrastructure tests at unit/integration/e2e levels.

**Validation status:** clean (`docs/phases/phase-03-videos/validation.md`).

---

## Technical Specifications

### Data Model

**Table `videos`** (migration `CreateVideos`, entity `src/videos/entities/video.entity.ts`):

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `channel_id` | `uuid` | NOT NULL, FK → `channels.id`, `ON DELETE CASCADE` |
| `title` | `varchar(255)` | NOT NULL |
| `description` | `text` | NULL |
| `slug` | `varchar(160)` | NOT NULL, UNIQUE (global) |
| `status` | `varchar(20)` | NOT NULL, default `'draft'`, CHECK IN (`draft`,`processing`,`ready`,`error`) |
| `original_key` | `varchar(512)` | NULL — storage key of the uploaded original |
| `original_mime_type` | `varchar(100)` | NULL |
| `original_size_bytes` | `bigint` | NULL — filled by `HeadObject` on upload complete |
| `thumbnail_key` | `varchar(512)` | NULL — set by worker |
| `hls_playlist_key` | `varchar(512)` | NULL — set by worker |
| `duration_seconds` | `integer` | NULL — set by worker (ffprobe) |
| `width` | `integer` | NULL — set by worker |
| `height` | `integer` | NULL — set by worker |
| `error_message` | `text` | NULL — set on terminal failure |
| `processing_started_at` | `timestamptz` | NULL — set when processing is queued/started (sweep reference) |
| `uploaded_at` | `timestamptz` | NULL — set when multipart completes |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |
| `updated_at` | `timestamptz` | NOT NULL, default `now()` |

Indexes: `UNIQUE(slug)`; `INDEX(channel_id)`; `INDEX(status, processing_started_at)` (recovery sweep query).

**Entity relations:** `Video.belongsTo(Channel)`; `Channel.hasMany(Video)`. New enum `src/videos/enums/video-status.enum.ts` (`draft | processing | ready | error`).

### API Contracts

Base path `/videos`. All DTOs validated by the global `ValidationPipe` (class-validator), responses follow the Phase 02 error shape on failure. All routes documented via `@nestjs/swagger` (OpenAPI) following the existing conventions.

| # | Method + Path | Auth | Purpose | Request | Success Response |
|---|---|---|---|---|---|
| 1 | `POST /videos` | JWT | Creates the video draft (pré-cadastro) | `{ title, description?, fileName, contentType, sizeBytes }` | `201 { id, slug, title, status: 'draft' }` |
| 2 | `POST /videos/:id/upload` | JWT owner | Opens the multipart session; presigns every part | `{}` | `200 { uploadId, key, parts: [{ partNumber, url }] }` |
| 3 | `POST /videos/:id/upload/complete` | JWT owner | Validates part list, completes multipart (`HeadObject` for size), sets `processing`, publishes job after commit | `{ parts: [{ etag, partNumber }] }` | `200 { id, slug, status: 'processing' }` |
| 4 | `GET /videos/:slug` | public | Video metadata + playback artifacts | — | `200 { id, slug, title, description, status, durationSeconds, width, height, thumbnailUrl, playlistUrl? }` (`playlistUrl` only when `ready`) |
| 5 | `GET /videos/:slug/download` | public | Presigned download URL of the original (attachment) | — | `200 { downloadUrl, expiresIn }` |
| 6 | `DELETE /videos/:id` | JWT owner | Deletes storage prefix + row | — | `204` |
| 7 | `GET /videos` | JWT | Lists the authenticated user's channel videos | — | `200 [{ id, slug, title, status, durationSeconds }]` |

**Upload limits:** `sizeBytes ≤ 10737418240` (10GB, env `MAX_VIDEO_SIZE_BYTES`); part size env `UPLOAD_PART_SIZE_BYTES` default `104857600` (100MB → ~103 parts for 10GB). `Content-Type` must be `video/*` (validation against allowlist of common video mimes: mp4, quicktime, webm, mkv, avi, mpeg).

**Client part uploads** go **directly to MinIO** using the presigned part URLs (`PUT`); the client collects each response's `ETag` header and reports them in endpoint #3 (`{ etag, partNumber }`, ascending order).

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (owner) | Authenticated (other user) |
|---|---|---|---|
| `POST /videos` | 401 | 201 (own channel) | 201 (own channel) |
| `POST /videos/:id/upload` | 401 | 200 | 403 `VIDEO_NOT_OWNED` |
| `POST /videos/:id/upload/complete` | 401 | 200 | 403 `VIDEO_NOT_OWNED` |
| `DELETE /videos/:id` | 401 | 204 | 403 `VIDEO_NOT_OWNED` |
| `GET /videos` (own list) | 401 | 200 | 200 (own list) |
| `GET /videos/:slug` | 200 (any status; `playlistUrl` only when `ready`) | 200 | 200 |
| `GET /videos/:slug/download` | 200 when `ready`; 409 otherwise | same | same |

Rationale (TD-05/TD-06): anonymous watching/downloading is the product premise (YouTube-like); mutations are owner-only via the global JWT guard + in-service ownership check (`video.channelId === me.channel.id`). The global guard stays; `@Public()`-equivalent decorator is **not** used for public GETs — instead the controller uses the existing pattern (check how `auth`/`channels` expose public routes; if none exists, add a minimal `@SkipAuth()` decorator in `common/` — same mechanism the project already uses for `POST /users`).

### Error Catalog

| `error` code | HTTP | Thrown when |
|---|---|---|
| `VIDEO_NOT_FOUND` | 404 | id/slug does not exist |
| `VIDEO_NOT_OWNED` | 403 | actor is not the channel owner |
| `VIDEO_TOO_LARGE` | 413 | `sizeBytes > MAX_VIDEO_SIZE_BYTES` |
| `VIDEO_INVALID_MIME` | 422 | `contentType` outside the video allowlist |
| `UPLOAD_NOT_INITIALIZED` | 409 | complete called with no multipart session for the video |
| `UPLOAD_STATE_CONFLICT` | 409 | upload started on non-`draft` video; or second start while session open (idempotent re-start allowed: reuses session) |
| `INVALID_PART_LIST` | 422 | part numbers not ascending/unique, count mismatch, or empty |
| `VIDEO_NOT_READY` | 409 | stream/download requested while `status !== 'ready'` |
| `VALIDATION_ERROR` | 400 | DTO validation (existing filter) |

Domain exceptions extend the existing `DomainException` base (`src/common/exceptions/`) and are mapped by the existing `DomainExceptionFilter`.

### Events / Messages (RabbitMQ)

- **Exchange:** `streamtube.videos` — `topic`, durable. **DLX:** `streamtube.dlx` — `topic`, durable. **DLQ:** `video-processing-dlq` (bound to DLX, routing key `video.process`).
- **Queue:** `video-processing` — durable, `deadLetterExchange: streamtube.dlx`, competing consumers (named queue).
- **Routing key:** `video.process`.
- **Payload:** `{ videoId: string }` — published persistent (`defaultPublishOptions: { persistent: true }`).
- **Producer:** API, in endpoint #3, **after** the transaction commit (no lost job / no job for rolled-back state).
- **Consumer:** worker, `@RabbitSubscribe` on `video-processing` with `prefetchCount: 1`; sets `processing_started_at = now()` (idempotency + sweep clock), runs the pipeline, then:
  - success → `status = 'ready'` + artifacts → auto-ack (return void)
  - failure → `status = 'error'` + `error_message` → `return new Nack(false)` → message dead-letters to DLQ
- **Idempotency guard:** if video already `ready` on delivery → ack and skip (sweep can re-deliver).
- **Recovery sweep (worker):** on boot and every `SWEEP_INTERVAL_MINUTES`: videos with `status='processing' AND processing_started_at < now() - PROCESSING_STALE_MINUTES` → re-publish `video.process`. Race window (two workers on same video) is safe: the pipeline is idempotent and the terminal state is a single idempotent UPDATE.
- **Non-goal:** automatic multi-attempt requeue (`Nack(true)`) — no retry counter infrastructure in this phase; terminal failure goes straight to `error` + DLQ (TD-07).

### Storage Contract (MinIO, S3-compatible)

- **Bucket:** `streamtube` (created by the `minio-init` one-shot Compose job; CORS applied: `AllowOrigin *`, methods `GET/PUT/HEAD/POST`, headers `*` — browser part-uploads and future HLS player).
- **Key scheme:** originals `videos/{channelId}/{videoId}/original.{ext}`; HLS `videos/{channelId}/{videoId}/hls/playlist.m3u8` + `videos/{channelId}/{videoId}/hls/seg%03d.ts`; thumbnails `thumbnails/{channelId}/{videoId}.jpg`.
- **Presign TTLs:** parts `3600s`; playlist (stream) `600s`; thumbnail `3600s`; download (attachment) `900s`.
- **S3 client:** `forcePathStyle: true`, endpoint `http://minio:9000` (Compose service name — Docker Networking rule).

---

## Dependency Map

```
SI-03.1 (deps, config, compose, libs)
  └─ SI-03.2 (entity + migration)
       └─ SI-03.3 (storage adapter over MinIO)
            ├─ SI-03.4 (draft creation + slug)
            │    └─ SI-03.5 (upload handshake + producer publish)
            ├─ SI-03.6 (playback/download endpoints)
            └─ SI-03.7 (worker app: consumer + processor)
                 └─ SI-03.8 (recovery sweep + failure path)
                      └─ SI-03.9 (e2e happy path + authz)
                           └─ SI-03.10 (CLAUDE.md, DoD full run, progress final)
```

Hard gates: `validation.md` = clean (done); DoD full run before SI-03.10 closes.

---

## Step Implementations

### SI-03.1 — Dependencies, Configuration Namespaces, and Docker Compose Infrastructure

**Description:** Install the new production dependencies, create the `storage`, `queue` and `videos` config namespaces (Joi-validated), add MinIO + MinIO-init + RabbitMQ + video-worker services to Compose, and put FFmpeg in the base image.

**Technical actions:**

- Install in `nestjs-project`: `@aws-sdk/client-s3@^3.1188.0`, `@aws-sdk/s3-request-presigner@^3.1188.0`, `@golevelup/nestjs-rabbitmq@^9.3.0`, `nanoid@^3.3.8`; bump `rxjs` to `^7.8.2` (peer range of golevelup v9.3.0)
- `Dockerfile.dev`: add `ffmpeg` to the apt install line (API image gains ffmpeg for integration tests; worker reuses the same image)
- `compose.yaml` additions (all with Compose service-name hosts):
  - `minio` — `minio/minio`, command `server /data --console-address ":9001"`, ports `9000/9001`, volume `minio-data`, healthcheck `curl -f http://localhost:9000/minio/health/live`
  - `minio-init` — `minio/mc` one-shot: creates bucket `streamtube` + applies bucket CORS (anonymous read needed for presigned flows; CORS via `mc cors set`), `depends_on minio healthy`
  - `rabbitmq` — `rabbitmq:3.13-management-alpine`, ports `5672/15672`, healthcheck `rabbitmq-diagnostics -q ping`
  - `video-worker` — same build context/Dockerfile.dev, command `npm run worker`, `depends_on` db+rabbitmq+minio healthy, volume as api, `security_opt: label:disable`
- Config files (registerAs pattern): `src/config/storage.config.ts` (MINIO_ENDPOINT default `http://minio:9000`, MINIO_ACCESS_KEY, MINIO_SECRET_KEY required, MINIO_BUCKET default `streamtube`, MINIO_REGION default `us-east-1`, MAX_VIDEO_SIZE_BYTES default `10737418240`, UPLOAD_PART_SIZE_BYTES default `104857600`, presign TTLs as in Storage Contract), `src/config/queue.config.ts` (RABBITMQ_URI default `amqp://streamtube:streamtube@rabbitmq:5672`, RABBITMQ_EXCHANGE, RABBITMQ_DLX, RABBITMQ_QUEUE names), `src/config/videos.config.ts` (PROCESSING_STALE_MINUTES `15`, SWEEP_INTERVAL_MINUTES `5`, THUMBNAIL_TIMESTAMP_FRACTION `0.1`, HLS_TARGET_HEIGHT `720`, WORKER_TMP_DIR `/tmp/video-worker`)
- Update `env.validation.ts` (Joi) + `.env.example`; fix `MAIL_FROM` quoting per CLAUDE.md convention (done in setup commit)
- `package.json`: script `"worker": "ts-node -r tsconfig-paths/register src/worker/main.ts"`
- Exchanges/queues declared by the application (API declares exchange + DLX + DLQ on module init; worker declares `video-processing` with DLX option) — no manual broker setup needed

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/config/env.validation.spec.ts` (extend) | Unit | New vars validated; missing MINIO_ACCESS_KEY/SECRET_KEY fail bootstrap |

**Acceptance criteria:**

- `docker compose up -d` brings all services healthy: api, db, mailpit, minio, rabbitmq, video-worker (worker logs show Nest context boot without crash even if handlers warn)
- Bucket `streamtube` exists and CORS is applied after `minio-init` completes
- App boots with new env vars; existing suites stay green

---

### SI-03.2 — Data Model: Video Entity and Migration

**Description:** Create the `Video` entity, status enum, and the versioned migration creating the `videos` table; wire the entity into the TypeORM module and register `VideosModule` in `AppModule`.

**Technical actions:**

- `src/videos/enums/video-status.enum.ts` — `VideoStatus { DRAFT='draft', PROCESSING='processing', READY='ready', ERROR='error' }`
- `src/videos/entities/video.entity.ts` — per Data Model; relations to `Channel`; snake_case column mapping consistent with existing entities
- Migration `src/database/migrations/<timestamp>-CreateVideos.ts` (manual, versioned — hand-written following the existing migration style; `migration:run` + `migration:revert` both verified)
- `src/videos/videos.module.ts` registered in `AppModule` (providers wired progressively in later SIs)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | CRUD against real DB: defaults, CHECK constraint, FK cascade, unique slug violation |

**Acceptance criteria:**

- `migration:run` creates the table; `migration:revert` drops it cleanly
- Insert with duplicate slug rejected by unique index; channel delete cascades videos

---

### SI-03.3 — Storage Adapter (VideosStorageService)

**Description:** Wrap the AWS S3 SDK behind a domain service exposing only what the phase needs (multipart session, presigned parts, complete/abort, presigned download, head, delete-prefix), with MinIO config from `storage.config.ts`.

**Technical actions:**

- `src/videos/videos-storage.service.ts` — methods: `createMultipartUpload(key, contentType)` → `{ uploadId }`; `presignParts(key, uploadId, sizeBytes)` → `[{ partNumber, url }]`; `completeMultipartUpload(key, uploadId, parts)`; `abortMultipartUpload(key, uploadId)`; `presignDownload(key, expiresIn)` (attachment disposition); `presignGet(key, expiresIn)`; `headObject(key)` → `{ sizeBytes } | null`; `deletePrefix(prefix)` (list + delete in batches)
- `S3Client` built from config (`forcePathStyle: true`); presigner via `getSignedUrl`
- Unit test mocks the S3Client; integration test drives **real MinIO** from Compose

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos-storage.service.spec.ts` | Unit | Presign parameters (expiry, part count math), complete/abort delegation, prefix delete batching |
| `src/videos/videos-storage.service.integration-spec.ts` | Integration | Real multipart round-trip against MinIO: create → presign → PUT bytes per part → complete → head size; abort cleans partial session; deletePrefix removes objects |

**Acceptance criteria:**

- Round-trip with 3 parts of ~1MB works; completed object size equals sum of parts; aborted sessions leave no objects

---

### SI-03.4 — Draft Creation and Unique Slug

**Description:** `POST /videos` creates the draft (capability: pré-cadastro automático) with a globally unique slug (TD-09), ownership via the authenticated user's channel (1:1 from Phase 02).

**Technical actions:**

- `src/videos/dto/create-video.dto.ts` — `title` (1..255), `description?`, `fileName`, `contentType` (allowlist video/*), `sizeBytes` (≤ max)
- `src/videos/video-slug.util.ts` — slugify (lowercase, ASCII fold, collapse dashes) + `nanoid` suffix (8 chars); `VideoSlugService.generateUnique(title, repo)` with collision retry (≤5 attempts, then domain error)
- `src/videos/videos.service.ts` — `createDraft(user, dto)` (transactional insert; `original_key` derived later in SI-03.5), `getBySlugPublic`, `listByChannel`, `deleteVideo` (storage prefix + row)
- Domain exceptions per Error Catalog; controller `src/videos/videos.controller.ts` with Swagger decorators

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/video-slug.util.spec.ts` | Unit | Slugify rules, suffix alphabet/length |
| `src/videos/videos.service.spec.ts` | Unit | Draft creation, collision retry, size/mime rejection paths (mocks) |
| `src/videos/videos.service.integration-spec.ts` | Integration | Real DB: draft persisted with `status='draft'`; slug unique across videos; ownership uses caller's channel |
| `test/videos.e2e-spec.ts` (partial) | E2E | `POST /videos` 201 anonymous 401; `VIDEO_TOO_LARGE` 413; `VIDEO_INVALID_MIME` 422 |

**Acceptance criteria:**

- Draft exists in DB with `draft` status right after `POST /videos`
- Two drafts with same title get different slugs

---

### SI-03.5 — Upload Handshake and Job Publishing

**Description:** The multipart handshake endpoints: open session + presigned parts; complete + size check + status transition + job publish after commit.

**Technical actions:**

- `src/videos/videos-uploads.service.ts` — `startUpload(videoId, user)`: video must exist, be owned, and be `draft` (idempotent: reuse an open `uploadId` — store `upload_id` transient in-memory? No — RabbitMQ/MinIO `uploadId` must survive restarts: persist `upload_id` + `upload_parts_count` + `original_key` columns — **add to Data Model**: `upload_id varchar(256) NULL`, `upload_parts_count integer NULL`, `original_key varchar(512)` set here; migration adjusted in SI-03.2 to include these from the start) → `createMultipartUpload` → presign parts → return; `completeUpload(videoId, user, parts)`: validate part list vs stored count/size math, `completeMultipartUpload`, `headObject` → `original_size_bytes`, `uploaded_at=now()`, `status='processing'`, `processing_started_at=now()`, clear `upload_id`; **after commit** publish `{ videoId }` (producer below)
- `src/videos/videos-queue-publisher.service.ts` — thin wrapper over `AmqpConnection.publish` (persistent, exchange/routing key from queue config); unit-mockable; API-side `RabbitMQModule` config with `registerHandlers: false`
- `RabbitMQModule.forRootAsync` in a shared `src/rabbitmq/rabbitmq.module.ts` (exchanges + DLX + DLQ declared; API `registerHandlers:false`)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos-uploads.service.spec.ts` | Unit | Part math (100MB parts for 10GB), invalid part list rejection, state guards, publish-after-commit ordering |
| `src/videos/videos-uploads.service.integration-spec.ts` | Integration | Real MinIO + RabbitMQ: start → PUT 3 parts (real bytes) → complete → video `processing`, `original_size_bytes` correct, message visible in queue (consumer-less check via `AmqpConnection` or queue depth) |
| `test/videos-upload.e2e-spec.ts` | E2E | Full HTTP handshake as owner; 403 for other user; 409 without start |

**Acceptance criteria:**

- 10GB math: `ceil(size/partSize)` parts, each ≤ partSize, last may be smaller
- Job message lands in `video-processing` (persistent) after commit; video is `processing` with `processing_started_at` set

---

### SI-03.6 — Playback and Download Endpoints

**Description:** Public metadata endpoint with presigned playback artifacts (HLS playlist + thumbnail) and the download URL (original + attachment disposition); `VIDEO_NOT_READY` guard until processing completes.

**Technical actions:**

- `videos.service.getBySlugPublic(slug)`: presigns `thumbnailUrl` always (when `thumbnail_key` present), `playlistUrl` only when `status='ready'`; response per API Contracts #4
- `GET /videos/:slug/download`: 409 `VIDEO_NOT_READY` unless `ready`; presign original with `ResponseContentDisposition: 'attachment; filename="<slug>.<ext>"'`
- Routes public: use the project's existing skip-auth decorator pattern (introduce `@SkipAuth()` in `common/` only if no equivalent exists — same mechanism as public auth routes)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` (extend) | Unit | Presign branching by status; attachment filename composition |
| `src/videos/videos.service.integration-spec.ts` (extend) | Integration | Public fetch without JWT; `playlistUrl` present only when `ready`; download presign resolves 200 against MinIO with Range-less GET |
| `test/videos-playback.e2e-spec.ts` | E2E | Anonymous `GET /videos/:slug` 200; 409 `VIDEO_NOT_READY` for draft before processing |

**Acceptance criteria:**

- Presigned URLs returned are fetchable directly (integration proves 200 from MinIO)
- Anonymous access works (public GETs), mutations still gated

---

### SI-03.7 — Worker Application: Consumer and Processor

**Description:** Second application entry point (`src/worker/main.ts`) with its own Nest context: RabbitMQ consumer (named queue, prefetch 1, DLX) + `VideoProcessor` (download original → ffprobe → ffmpeg thumbnail + HLS → upload artifacts → final status) — all invocations via `execFile` with argument arrays (no shell).

**Technical actions:**

- `src/worker/main.ts` — standalone bootstrap: `NestFactory.createApplicationContext(VideosWorkerModule)` (no HTTP); imports TypeORM (same config), `RabbitMQModule` (handlers enabled), storage/config modules; graceful shutdown (`app.enableShutdownHooks()`, SIGTERM → close)
- `src/videos-worker/videos-worker.module.ts` + `videos-consumer.service.ts` (`@RabbitSubscribe` queue `video-processing`, DLX option, prefetch via channel config, `defaultSubscribeErrorBehavior: NACK` global): on message `{videoId}` → idempotency guard (`ready` → ack/skip) → set `processing_started_at=now()` → `VideoProcessor.process(videoId)`; on success update `ready` + artifacts; on error → `error` + `error_message` + `new Nack(false)` (dead-letter)
- `src/videos-worker/video-processor.service.ts`:
  1. fetch video (must exist; skip if `ready`)
  2. stream original from MinIO to `WORKER_TMP_DIR/{videoId}/original.{ext}` (SDK `GetObject` → `fs.createWriteStream` pipeline)
  3. `ffprobe -v quiet -print_format json -show_format -show_streams` → duration/width/height (+ `format.size`)
  4. `ffmpeg -ss {duration*THUMBNAIL_TIMESTAMP_FRACTION} -i in -frames:v 1 -f image2 thumb.jpg` → upload to `thumbnails/...`
  5. `ffmpeg -i in -vf scale=-2:{HLS_TARGET_HEIGHT} -c:v libx264 -preset veryfast -crf 23 -c:a aac -hls_time 6 -hls_playlist_type vod -hls_segment_filename {tmp}/hls/seg%03d.ts {tmp}/hls/playlist.m3u8` → upload `playlist.m3u8` + all segments under `videos/{channel}/{video}/hls/`
  6. single UPDATE: `status='ready'`, `duration_seconds`, `width`, `height`, `thumbnail_key`, `hls_playlist_key`
  7. cleanup tmp dir (finally)
- ffmpeg filter-safe edge: very short videos (thumbnail at 10% of duration; guard `-ss` ≥ 0)
- `VideosStorageService` reused for artifact uploads (presign not needed server-side)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos-worker/video-processor.service.spec.ts` | Unit | Command construction (ffprobe/ffmpeg args), tmp cleanup on failure, error mapping |
| `src/videos-worker/video-processor.service.integration-spec.ts` | Integration | Real ffmpeg+MinIO+DB: fixture mp4 (generated by ffmpeg in test setup) published as original → run processor → video `ready` with duration≈2s, thumbnail downloadable (200), playlist downloadable (200), segments present |
| `src/videos-worker/videos-consumer.integration-spec.ts` | Integration | Publish job to real queue → consumer processes it end-to-end (DB transitions `draft→ready`), acks; corrupt file → `error` + message in DLQ |

**Acceptance criteria:**

- `npm run worker` boots and consumes; processing a small mp4 yields `ready` with real ffprobe numbers
- Failure (corrupt file) lands `error` + DLQ message, container stays alive

---

### SI-03.8 — Recovery Sweep and Failure Semantics

**Description:** The sweep (TD-07): re-enqueue stale `processing` videos; covers worker crash mid-processing and lost messages.

**Technical actions:**

- `src/videos-worker/videos-recovery.service.ts` — `onModuleInit` boot sweep + `setInterval` every `SWEEP_INTERVAL_MINUTES`: query `status='processing' AND processing_started_at < now() - PROCESSING_STALE_MINUTES` → publish `{videoId}` per video (batch-safe); log summary
- Publish idempotency already handled by consumer guard (SI-03.7)
- Compose `video-worker` restart policy `unless-stopped` (self-healing worker)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos-worker/videos-recovery.service.spec.ts` | Unit | Query window math, interval scheduling (fake timers), batch publish |
| `src/videos-worker/videos-recovery.integration-spec.ts` | Integration | Seed video `processing` with stale timestamp → run sweep → message in queue (verified via AmqpConnection/queue depth) |

**Acceptance criteria:**

- Stale video is re-enqueued exactly once per sweep; fresh `processing` videos are untouched

---

### SI-03.9 — E2E Full Happy Path and Authorization

**Description:** One e2e suite exercising the real product loop over real infra: draft → multipart upload (real bytes via presigned PUTs from the test client) → complete → **in-process worker context** consumes → `ready` → stream/download artifacts verified → download 200.

**Technical actions:**

- `test/videos-lifecycle.e2e-spec.ts`: boots API app (supertest) **and** worker app context in-process (both connect to real db/minio/rabbitmq; worker module reused from SI-03.7)
- Fixture: small mp4 generated by ffmpeg (`testsrc=duration=2:size=1280x720:rate=30`) at suite setup
- Flow: register+confirm+login (Phase 02 helpers) → `POST /videos` → `POST /upload` → `PUT` parts to MinIO (collecting ETags) → `complete` → poll `GET /videos/:slug` until `status='ready'` (timeout 90s) → assert duration/thumbnail/playlist/download all 200
- Authorization e2e: other-user upload 403; anonymous mutations 401; public GETs 200
- Failure path e2e: complete with corrupt bytes → polls to `status='error'`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/videos-lifecycle.e2e-spec.ts` | E2E | The full loop above, end to end, real infra |

**Acceptance criteria:**

- Suite green with real MinIO/RabbitMQ/DB/ffmpeg — nothing mocked at the infra level
- `GET /videos/:slug` goes public-ready without JWT

---

### SI-03.10 — Documentation, Definition of Done, and Closure

**Description:** Update the AI foundation docs to reflect the shipped code, run the full DoD, and close the phase artifacts.

**Technical actions:**

- Root `CLAUDE.md`: video section in Repository Structure/Architecture (module `src/videos/`, worker `src/worker/`, storage/queue/worker containers, new env vars), Docker Networking examples updated
- `nestjs-project/CLAUDE.md`: services list (minio, rabbitmq, video-worker), container-only commands (`npm run worker`), test notes (ffmpeg fixture), `.env` additions
- `docs/phases/phase-03-videos/progress.md` finalized (status + tests per SI)
- DoD full run: `docker compose exec nestjs-api npm test -- --runInBand` + `npm run test:e2e` + `npx tsc --noEmit` + `npm run lint` — all green
- Cross-check against the challenge's Critérios de Aceite item by item

**Acceptance criteria:**

- DoD green; docs mention no file/behavior that does not exist in the code (audit against `src/`)

---

## Deliverables

1. `docs/decisions/technical-decisions-phase-03-videos.md` — 9 TDs, decided (done)
2. `docs/phases/phase-03-videos/{context,validation,library-refs,progress}.md` + this plan (done except progress)
3. `nestjs-project/src/videos/**` — module (entity, dto, services, controller, storage adapter, queue publisher)
4. `nestjs-project/src/videos-worker/**` + `src/worker/main.ts` — worker application
5. `nestjs-project/src/config/{storage,queue,videos}.config.ts` + `src/rabbitmq/rabbitmq.module.ts`
6. `nestjs-project/src/database/migrations/<ts>-CreateVideos.ts`
7. `nestjs-project/compose.yaml` — minio, minio-init, rabbitmq, video-worker (+ healthchecks)
8. `Dockerfile.dev` with ffmpeg; `package.json` new deps + `worker` script
9. Tests: unit, integration (real MinIO/RabbitMQ/DB/ffmpeg), e2e lifecycle
10. `CLAUDE.md` (root) + `nestjs-project/CLAUDE.md` updated
