---
kind: phase
name: phase-03-videos
status: in-progress
current_si: SI-03.1
sources_mtime:
  docs/phases/phase-03-videos/phase-03-videos.md: "2026-12-09T18:50:00-03:00"
---

# phase-03-videos — Progress

| SI | Status | Tests | Notes |
|----|--------|-------|-------|
| Setup | done | — | Clone, branches (`dev`, `feature/phase-03-videos`), Compose up, migrations, **baseline verde: 144/144 unit+int, 52/52 e2e, TSC 0, lint 0 erros**. Fixes de baseline: reset de schema no teste de migrations, extensão uuid-ossp na 1ª migration, SELinux `label:disable`, MAIL_FROM, **dívida de lint (150 erros) resolvida** |
| Research | done | — | `docs/decisions/technical-decisions-phase-03-videos.md` (TD-01..TD-09 decididos com o usuário) |
| plan-context | done | — | `context.md` |
| plan-validate | done | — | `validation.md` status clean (dependency gaps resolvidos via plan-resolve) |
| plan-resolve | done | — | `library-refs.md` (context7 indisponível na sessão — npm registry + READMEs oficiais) |
| plan-build | done | — | `phase-03-videos.md` (SIs SI-03.1..SI-03.10, Technical Specs, Dependency Map, Deliverables) |
| SI-03.1 | done | env.validation.integration-spec +7 | Deps, configs storage/queue/videos, Compose (minio, minio-init, rabbitmq, video-worker), ffmpeg na imagem; imagens mirrored (upstream fechou pulls anônimos) |
| SI-03.2 | done | video.entity.integration-spec 7/7 | Entidade + enum + migration CreateVideos (colunas do handshake incluídas); migrations.integration-spec atualizada p/ 3 migrations/5 tabelas; ALL_ENTITIES atualizado em 10 suites |
| SI-03.3 | done | storage unit 12/12 + integration 4/4 (MinIO real) | VideosStorageService (multipart, presigns, head, deletePrefix em lote); middleware Content-MD5 p/ DeleteObjects no MinIO |
| SI-03.4 | done | slug unit + service unit/int + e2e parcial | Draft com slug único, exceções de domínio, controller + Swagger, @Public() reutilizado |
| SI-03.5 | done | uploads unit/int (MinIO+RabbitMQ real) + e2e | Handshake multipart idempotente, publish pós-commit validado via checkQueue; RabbitMQModule compartilhado; test:e2e --runInBand fix |
| SI-03.6 | done | storage filename + int com presign 200 + e2e | Playback/download públicos presignados, 409 VIDEO_NOT_READY |
| SI-03.7 | pending | | |
| SI-03.8 | pending | | |
| SI-03.9 | pending | | |
| SI-03.10 | pending | | |
