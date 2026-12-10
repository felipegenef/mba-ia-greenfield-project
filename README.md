# StreamTube — Fase 03: Upload e Processamento de Vídeos (English version below)

## Descrição

Este projeto foi desenvolvido como parte do **desafio da Fase 03 do MBA em Engenharia de Software com IA da Full Cycle**. Este repositório é um fork de `mba-ia-greenfield-project`, dando continuidade às Fases 01–02 (autenticação, usuários e canais).

A entrega desta fase é o pipeline completo de ingestão de vídeos, escopo backend (o frontend foi deferido por definição do desafio):

- Upload multipart presignado de arquivos de até **10 GB** direto ao MinIO — nenhum byte de vídeo atravessa a API.
- Worker dedicado com FFmpeg consumindo fila **RabbitMQ** (metadados via ffprobe, thumbnail + HLS 720p via ffmpeg).
- Ciclo de status no banco (`draft → processing → ready | error`) com DLQ e sweep de recuperação.
- URL pública única por vídeo (slug + sufixo nanoid), streaming HLS e download do original presignado.
- Artefatos do workflow de planejamento em `docs/` (decisões técnicas, plano de fase com SIs, progresso).

## Sobre o desafio

O cenário da Fase 03 (em `docs/project-plan.md`) pedia: serviço de armazenamento de arquivos, um serviço de processamento em segundo plano com uma fila ainda em aberto (TBD no diagrama C4), upload de 10 GB sem travar o sistema, pré-cadastro automático como rascunho, processamento automático com extração de metadados, thumbnail a partir de um frame, URL única por vídeo e streaming.

O trabalho consistiu em:

1. **Research com 9 decisões técnicas justificadas** (`docs/decisions/technical-decisions-phase-03-videos.md`): RabbitMQ por garantia at-least-once no core do produto (TD-01), multipart presignado direto ao storage (TD-02), bucket único com chaves por canal/vídeo (TD-03), ffprobe + ffmpeg (TD-04), HLS rendição única 720p (TD-05), download presignado com `content-disposition: attachment` (TD-06), ciclo de status no banco com DLQ + sweep (TD-07), worker em container próprio com o mesmo codebase (TD-08), slug + nanoid com índice único global (TD-09).
2. **Pipeline de planejamento**: contexto da fase, validação (`validation.md` status clean), referências de bibliotecas (`library-refs.md`) e plano com SIs implementáveis.
3. **Implementação SI a SI**, cada bloco com testes em três níveis (unit, integration contra infra real, e2e) e validação independente antes do próximo.

O enunciado original permanece disponível no [repositório-base](https://github.com/devfullcycle/mba-ia-greenfield-project).

## Ferramentas de IA utilizadas

- **OpenCode** (agente orquestrador + subagentes paralelos com zonas de arquivos exclusivas — endpoints, worker, testes — para evitar conflitos de escrita).
- **Documentação de bibliotecas via npm registry + READMEs oficiais dos pacotes**: o MCP context7 estava indisponível na sessão de planejamento; o registro do método e das fontes está em `docs/phases/phase-03-videos/library-refs.md`.
- **Interação com o usuário por ping-pong falado** (MCP de voz): as nove decisões técnicas foram aprovadas uma a uma antes da implementação.

## Workflow adotado

1. Clone do repositório-base, branches Git Flow (`dev`, `feature/phase-03-videos`) e baseline verde na branch de feature.
2. Correção de dívidas do baseline (lint do upstream, quoting de env, migrations) antes de qualquer feature.
3. Research das decisões técnicas com registro de opções, prós/contras e justificativa por TD.
4. Pipeline de planejamento: contexto → validação clean → resolução de libs → plano com SIs.
5. Implementação por subagentes, SI a SI, com suíte completa verde ao fim de cada bloco.
6. DoD final: ambiente deitado e recriado do zero, suítes unit/integração/e2e completas, `tsc --noEmit` e lint zerados.

## Prompts customizados

### Subagente de implementação com zonas de arquivo exclusivas

```text
Você fecha o SI X do repo. Escopo: ... Branch: feature/phase-03-videos.
Contexto obrigatório (nesta ordem): CLAUDE.md do projeto, plano da fase,
library-refs, decisões técnicas. Regras de ambiente: testes via
`docker compose exec -T nestjs-api`, hosts por serviço do Compose, jest com
--forceExit e --runInBand. Zonas de arquivo exclusivas: você só cria/edita os
arquivos listados; não modifique suítes de SIs anteriores. Piso: baseline
verde (unit+int e e2e, tsc 0, lint 0 erros) não pode degradar. Report de volta:
arquivos por SI, números das suítes, gates do DoD e desvios.
```

### Research de decisão técnica com capability gate

```text
Para a capability "upload de arquivos grandes sem travar o sistema": liste as
opções tecnicamente viáveis no stack atual, com prós/contras mensuráveis e o
custo operacional de cada uma. Recomende uma, ancorada no requisito do desafio
(resiliência do core do negócio). Nada de preferências: cada conclusão cita o
caminho real do código ou a doc da lib com a versão instalada no manifest.
```

### Validação de plano contra o código real

```text
Audite o plano da fase contra o estado atual do repositório: para cada SI,
confirme dependências instaladas, variáveis de ambiente previstas, serviços do
Compose e suítes de teste existentes. Marque como gap qualquer item que o plano
assuma existir e que não exista. Gaps viram contexto obrigatório do SI, não
sugestões opcionais.
```

## Iterações e ajustes

Foram realizadas iterações principais de correção durante a fase:

1. **Migrations:** reset de schema no teste de migrations e extensão `uuid-ossp` autocontida na primeira migration para o volume frio.
2. **Lint:** dívida de ~150 erros do upstream resolvida com tipagem real e override documentado de `unbound-method` em specs.
3. **Imagens:** MinIO/mc mirrored via Rancher (o upstream fechou pulls anônimos em 2025).
4. **Flake de ordem:** `UQ_videos_slug` nomeado na entity para bater com a migration no volume frio.
5. **Isolamento de e2e:** `test:e2e` com `--runInBand` — suites paralelas contaminavam o banco compartilhado.
6. **Worker em teste:** processos jest zumbis dentro do container tornavam o consumer não-determinístico entre suites (diagnóstico via `list_consumers` no broker); suites que afirmam profundidade de fila passaram a rodar com `docker compose stop video-worker`; a e2e de ciclo completo polla estado no banco e boot o worker in-process na ordem correta (guard estático de bootstrap da lib @golevelup).

## Como navegar a entrega

1. [`docs/decisions/technical-decisions-phase-03-videos.md`](./docs/decisions/technical-decisions-phase-03-videos.md): as nove decisões técnicas (TD-01..TD-09) com opções, trade-offs e registro da interação.
2. [`docs/phases/phase-03-videos/`](./docs/phases/phase-03-videos/): contexto, validação (clean), referências de libs, plano com SIs e progresso final.
3. [`nestjs-project/src/videos/`](./nestjs-project/src/videos/): módulo da API (entity, DTOs, services de upload/storage/publish, controller, exceções de domínio) com specs de unit e integração.
4. [`nestjs-project/src/videos-worker/`](./nestjs-project/src/videos-worker/) e [`nestjs-project/src/worker/`](./nestjs-project/src/worker/): pipeline FFmpeg, consumer RabbitMQ, recovery sweep e o entry point do worker.
5. [`nestjs-project/compose.yaml`](./nestjs-project/compose.yaml): serviços `minio` (+ `minio-init`), `rabbitmq` e `video-worker` com healthchecks.
6. Testes: `nestjs-project/src/**/*.spec.ts` (unit), `*.integration-spec.ts` (MinIO/RabbitMQ/Postgres reais) e `nestjs-project/test/*.e2e-spec.ts` (ciclo completo com worker in-process).

## Estado da entrega

- Suíte unit + integração: **38 suites / 254 testes** passando.
- Suíte e2e: **7 suites / 77 testes** passando (inclui o ciclo completo com worker real).
- `npx tsc --noEmit` sem erros; `npm run lint` com 0 erros (23 warnings de baseline).
- DoD rodado do zero: `docker compose down -v && up -d` healthy, migrations aplicadas, todas as suítes verdes no estado frio.
- Serviços do Compose: `db`, `mailpit`, `minio` (+ `minio-init`), `rabbitmq`, `nestjs-api`, `video-worker` (FFmpeg, `restart: unless-stopped`).
- Critérios de aceite atendidos: armazenamento de vídeos/thumbnails (MinIO), fila decidida e operante (RabbitMQ com DLQ), upload até 10 GB sem passar pela API, pré-cadastro como rascunho, processamento automático com metadados, thumbnail por frame, URL única por vídeo, streaming HLS e download do original.

---

# StreamTube — Phase 03: Video Upload and Processing (Portuguese version above)

## Description

This project was developed as part of the **Phase 03 challenge of the Full Cycle MBA in Software Engineering with AI**. This repository is a fork of `mba-ia-greenfield-project`, continuing Phases 01–02 (authentication, users, and channels).

This phase delivers the complete video ingestion pipeline, backend-only scope (the frontend was deferred by the challenge definition):

- Presigned multipart upload of files up to **10 GB** straight to MinIO — no video bytes ever cross the API.
- A dedicated FFmpeg worker consuming a **RabbitMQ** queue (metadata via ffprobe, thumbnail + 720p HLS via ffmpeg).
- Status lifecycle in the database (`draft → processing → ready | error`) with a DLQ and a recovery sweep.
- A unique public URL per video (slug + nanoid suffix), HLS streaming and presigned download of the original.
- The planning workflow artifacts in `docs/` (technical decisions, phase plan with SIs, progress).

## About the challenge

The Phase 03 scenario (in `docs/project-plan.md`) required: a file storage service, a background processing service with a queue still undecided (TBD in the C4 diagram), 10 GB uploads without stalling the system, automatic draft pre-registration, automatic processing with metadata extraction, thumbnail from a frame, a unique URL per video, and streaming.

The work consisted of:

1. **Research with 9 justified technical decisions** (`docs/decisions/technical-decisions-phase-03-videos.md`): RabbitMQ for at-least-once guarantees on the product core (TD-01), presigned multipart straight to storage (TD-02), a single bucket with per-channel/video keys (TD-03), ffprobe + ffmpeg (TD-04), single-rendition 720p HLS (TD-05), presigned download with `content-disposition: attachment` (TD-06), database-driven status lifecycle with DLQ + sweep (TD-07), a dedicated worker container sharing the codebase (TD-08), slug + nanoid with a global unique index (TD-09).
2. **Planning pipeline**: phase context, validation (`validation.md` status clean), library references (`library-refs.md`), and a plan broken into implementable SIs.
3. **Implementation SI by SI**, each block with three levels of tests (unit, integration against real infrastructure, e2e) and independent validation before the next one.

The original assignment remains available in the [base repository](https://github.com/devfullcycle/mba-ia-greenfield-project).

## AI tools used

- **OpenCode** (orchestrator agent + parallel subagents with exclusive file zones — endpoints, worker, tests — to prevent write conflicts).
- **Library documentation via npm registry + official package READMEs**: the context7 MCP was unavailable in the planning session; the method and sources are recorded in `docs/phases/phase-03-videos/library-refs.md`.
- **Voice ping-pong with the user** (voice MCP): all nine technical decisions were approved one by one before implementation.

## Workflow

1. Cloned the base repository, Git Flow branches (`dev`, `feature/phase-03-videos`), and a green baseline on the feature branch.
2. Fixed baseline debts (upstream lint, env quoting, migrations) before any feature work.
3. Researched the technical decisions with options, trade-offs, and a justification per TD.
4. Planning pipeline: context → clean validation → library resolution → SI-based plan.
5. Implementation by subagents, SI by SI, with the full suite green at the end of each block.
6. Final DoD: environment torn down and rebuilt from scratch, full unit/integration/e2e suites, zero `tsc --noEmit` and lint errors.

## Custom prompts

### Implementation subagent with exclusive file zones

```text
You close SI X in the repo. Scope: ... Branch: feature/phase-03-videos.
Mandatory context (in this order): project CLAUDE.md, phase plan, library
refs, technical decisions. Environment rules: tests run via
`docker compose exec -T nestjs-api`, hosts are Compose service names, jest
with --forceExit and --runInBand. Exclusive file zones: you only create/edit
the listed files; do not touch suites from previous SIs. Floor: the green
baseline (unit+int and e2e, tsc 0, lint 0 errors) cannot degrade. Report back:
files per SI, suite counts, DoD gates, and deviations.
```

### Technical decision research with a capability gate

```text
For the capability "upload large files without stalling the system": list the
technically viable options on the current stack, with measurable pros/cons and
the operational cost of each. Recommend one, anchored on the challenge
requirement (resilience of the business core). No preferences: every
conclusion cites a real code path or the library doc at the version installed
in the manifest.
```

### Plan validation against the real code

```text
Audit the phase plan against the current repository state: for each SI,
confirm installed dependencies, expected environment variables, Compose
services, and existing test suites. Flag as a gap anything the plan assumes
exists but does not. Gaps become mandatory context for the SI, not optional
suggestions.
```

## Iterations and adjustments

The main correction iterations during the phase were:

1. **Migrations:** schema reset in the migration test and a self-contained `uuid-ossp` extension in the first migration for cold volumes.
2. **Lint:** ~150 upstream lint errors resolved with real typing and a documented `unbound-method` override in specs.
3. **Images:** MinIO/mc mirrored via Rancher (upstream closed anonymous pulls in 2025).
4. **Order flake:** `UQ_videos_slug` named on the entity to match the migration on a cold volume.
5. **e2e isolation:** `test:e2e` with `--runInBand` — parallel suites contaminated the shared database.
6. **Worker under test:** zombie jest processes inside the container made the consumer non-deterministic across suites (diagnosed via `list_consumers` on the broker); suites that assert queue depth now run with `docker compose stop video-worker`; the full-lifecycle e2e polls database state and boots the in-process worker in the correct order (the @golevelup library's static bootstrap guard).

## Navigating the deliverable

1. [`docs/decisions/technical-decisions-phase-03-videos.md`](./docs/decisions/technical-decisions-phase-03-videos.md): the nine technical decisions (TD-01..TD-09) with options, trade-offs, and the user-interaction record.
2. [`docs/phases/phase-03-videos/`](./docs/phases/phase-03-videos/): context, validation (clean), library refs, the SI-based plan, and final progress.
3. [`nestjs-project/src/videos/`](./nestjs-project/src/videos/): the API module (entity, DTOs, upload/storage/publish services, controller, domain exceptions) with unit and integration specs.
4. [`nestjs-project/src/videos-worker/`](./nestjs-project/src/videos-worker/) and [`nestjs-project/src/worker/`](./nestjs-project/src/worker/): the FFmpeg pipeline, the RabbitMQ consumer, the recovery sweep, and the worker entry point.
5. [`nestjs-project/compose.yaml`](./nestjs-project/compose.yaml): the `minio` (+ `minio-init`), `rabbitmq`, and `video-worker` services with healthchecks.
6. Tests: `nestjs-project/src/**/*.spec.ts` (unit), `*.integration-spec.ts` (real MinIO/RabbitMQ/Postgres) and `nestjs-project/test/*.e2e-spec.ts` (full lifecycle with an in-process worker).

## Deliverable status

- Unit + integration suite: **38 suites / 254 tests** passing.
- E2E suite: **7 suites / 77 tests** passing (includes the full lifecycle with the real worker).
- `npx tsc --noEmit` with no errors; `npm run lint` with 0 errors (23 baseline warnings).
- DoD run from scratch: `docker compose down -v && up -d` healthy, migrations applied, all suites green on the cold state.
- Compose services: `db`, `mailpit`, `minio` (+ `minio-init`), `rabbitmq`, `nestjs-api`, `video-worker` (FFmpeg, `restart: unless-stopped`).
- Acceptance criteria met: video/thumbnail storage (MinIO), decided and working queue (RabbitMQ with DLQ), up to 10 GB uploads bypassing the API, draft pre-registration, automatic processing with metadata, per-frame thumbnail, unique URL per video, HLS streaming, and download of the original.
