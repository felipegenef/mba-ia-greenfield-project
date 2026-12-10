---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-09T16:48:18-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T17:41:06-03:00"
  docs/phases/phase-01-configuracao-base/phase-01-configuracao-base.md: "2026-12-09T16:48:18-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (bullets literais de `docs/project-plan.md` § Fase 03 + entregável do desafio marcado com \*)

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- \* Download do vídeo pelo usuário (entregável do desafio Fase 03; não listado como bullet em `project-plan.md` — rastreabilidade no TD-06)

**Out of scope:** Frontend de vídeo (player HLS.js, tela de upload), comentários, likes, subscrições (fases posteriores).

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming HLS funcionando e URLs únicas geradas; worker, fila (RabbitMQ) e storage (MinIO) subindo no `compose.yaml`; migration da tabela de vídeos; testes unit/integração/e2e verdes; CLAUDE.md atualizado.

**Affected subprojects:** `nestjs-project/` (módulo de vídeos, worker, infra Compose)

**Deferred subprojects:** `next-frontend/` — interface de vídeo fora do escopo da fase (backend-only, por definição do desafio).

**Sequencing notes:** Depends on Fase 01 (base do projeto) e Fase 02 (auth/channels — vídeos pertencem a um canal).

**Neighbors (for boundary detection only):** Fase 02 (prior), Fase 04 — Comments (next, depende de Fase 03).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | B (RabbitMQ) | @golevelup/nestjs-rabbitmq@^9.3.0 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | Upload Protocol for Large Videos (10GB) | decided | B (Presigned multipart direto ao MinIO) | @aws-sdk/client-s3@^3.1188.0, @aws-sdk/s3-request-presigner@^3.1188.0 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Object Storage Usage (buckets/keys) | decided | A (Bucket único com prefixos por vídeo) | — |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Video Processing Pipeline | decided | A (ffprobe metadados + ffmpeg thumbnail/HLS) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Streaming Strategy | decided | B (HLS rendição única 720p) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Video Download Strategy | decided | A (Presigned GET + content-disposition) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle | decided | A (draft→processing→ready\|error + DLQ + sweep) | — |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Worker Runtime Topology | decided | A (Container próprio, mesmo codebase) | — |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Unique Public URL Strategy | decided | B (Slug + nanoid, índice único) | nanoid@^3.3.8 |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-08 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-07, phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-01 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-09 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-05, phase-03-videos/TD-03 |
| \* Download do vídeo pelo usuário (entregável do desafio) | phase-03-videos/TD-06 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** RabbitMQ — o upload/processamento de vídeo é o core do produto; a garantia at-least-once de fábrica (fila durable + mensagem persistente + publisher confirms) compensa o overhead operacional, que ainda é pequeno (um broker, uma fila). BullMQ fica documentado como alternativa de MVP; Kafka descartado por overkill.

**Libraries:** `@golevelup/nestjs-rabbitmq@^9.3.0` (peer: rxjs bump para `^7.8.2` — ver library-refs.md)

### phase-03-videos/TD-02

**Recommendation:** Presigned multipart direto ao MinIO — usa a API S3 que já está no stack, mantém a API fora do caminho dos dados (zero bytes de vídeo por ela), partes independentes e reenviáveis resolvem resiliência a queda de rede, e o pré-cadastro como rascunho é o primeiro passo natural do handshake.

**Libraries:** `@aws-sdk/client-s3@^3.1188.0`, `@aws-sdk/s3-request-presigner@^3.1188.0`

### phase-03-videos/TD-03

**Recommendation:** Bucket único `streamtube` com chaves `videos/{channelId}/{videoId}/original.<ext>`, `videos/{channelId}/{videoId}/hls/...` e `thumbnails/{channelId}/{videoId}.jpg`: uma configuração de bucket/CORS, chaves autoexplicativas, exclusão por prefixo alinhada ao ciclo de vida do vídeo.

**Libraries:** — (uso do MinIO definido pelas libs do TD-02)

### phase-03-videos/TD-04

**Recommendation:** ffprobe para metadados (JSON estruturado) + ffmpeg para thumbnail (frame em ~10% da duração) e segmentos HLS: cada ferramenta no seu papel, pipeline idempotente.

**Libraries:** FFmpeg/ffprobe como binário na imagem do worker (`apt-get install ffmpeg`); invocação via `child_process.execFile` — sem lib npm (ver library-refs.md)

### phase-03-videos/TD-05

**Recommendation:** HLS com uma rendição (720p) — formato profissional de VOD, nativo em Apple e universal via HLS.js no futuro frontend; segmentos direto do MinIO mantêm a API fora do caminho dos dados (coerente com `software-arch.mermaid`: frontend → storage `Streams`). **Próximos passos registrados:** ladder multi-resolução/ABR e integração HLS.js no frontend.

**Libraries:** — (geração via FFmpeg do TD-04; player deferido)

### phase-03-videos/TD-06

**Recommendation:** Presigned GET do arquivo original com `response-content-disposition: attachment` — zero bytes pela API, reutiliza a mecânica de presigned URLs já decidida.

**Libraries:** — (mesmas libs do TD-02)

### phase-03-videos/TD-07

**Recommendation:** Estados no banco (`draft → processing → ready | error`) como fonte da verdade, DLQ após esgotar retries e sweep de recuperação (re-enfileira vídeos em `processing` há mais de X minutos) — atende o ciclo do desafio com resiliência sem infra extra; idempotência do job exigida pelo at-least-once do RabbitMQ.

**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Container próprio no Compose (mesma imagem base Node + FFmpeg), mesmo codebase com entry point separado: API sobe HTTP, worker sobe o consumidor RabbitMQ; módulos de domínio compartilhados. Escala em réplicas sem tocar a API; coerente com o container `Video Worker (FFmpeg)` do C4.

**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** Slug derivado do título + sufixo curto (nanoid) com índice único global: legível, estável mesmo com mudança de título, unicidade garantida por constraint no banco.

**Libraries:** `nanoid@^3.3.8` (v6 ESM-only incompatível com o projeto CommonJS — ver library-refs.md)
