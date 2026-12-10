---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-09
scope_description: "Fase 03 — Upload e Processamento de Vídeos: tecnologia de fila, estratégia de upload de arquivos de até 10GB, uso do object storage, pipeline de processamento (metadados + thumbnail + HLS), streaming, download, ciclo de status do vídeo, topologia do worker e URL pública única."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend que entrega todo o ciclo de vídeo nesta fase: endpoints de upload (handshake multipart), entidade e migration de vídeos, publicação de jobs, worker FFmpeg, streaming e download. Também absorve as mudanças de infraestrutura no `compose.yaml` (MinIO, RabbitMQ, worker).
- `next-frontend/` — Frontend deferido: a interface de vídeo (player HLS.js, tela de upload) **não faz parte do escopo desta fase** (backend-only, por definição do desafio). No TD-05 o contrato de saída já é desenhado para o player consumir via HLS.js no futuro. No open decision in this document.

Fontes de escopo: `docs/project-plan.md` § Fase 03 (bullets literais citados em cada TD) + entregáveis do desafio Fase 03 (Download do vídeo pelo usuário, citado no TD-06 com nota de rastreabilidade).

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** O diagrama de arquitetura (`docs/diagrams/software-arch.mermaid`) deixa a fila explicitamente em aberto (`TBD`). É a principal decisão de stack da fase: a API publica um job "processe o vídeo X" e um worker separado consome. O processamento de vídeo é o core do produto (plataforma estilo YouTube) — a entrega precisa ser resiliente. Tipo de job: um só (processamento de vídeo), consumidor: um só (Node).

**Options:**

### Option A: BullMQ (Redis)
- Biblioteca Node tipada, integração oficial com NestJS; Redis como broker.
- **Pros:** Node-native, tipagem forte, menos peças de infraestrutura (Redis também serve para cache em fases futuras), sobe como um container leve no Compose.
- **Cons:** Durabilidade depende de configuração de persistência do Redis (AOF/RDB); perda de mensagem num crash destrói o job (mitigável com sweep de recuperação no banco); garantia de entrega mais fraca de fábrica que um broker real.

### Option B: RabbitMQ (AMQP)
- Broker de mensagens maduro; fila durable + mensagem persistente + publisher confirms.
- **Pros:** Garantia de entrega at-least-once sobrevivendo a restart do broker, de fábrica — crítica quando o processamento de vídeo é o core do negócio; DLQ nativa; observabilidade e operação bem estabelecidas; integração comunitária madura com NestJS.
- **Cons:** Container mais pesado que Redis; integração com NestJS via biblioteca comunitária (não oficial); overhead operacional maior que o necessário para um único tipo de job.

### Option C: Kafka
- Log de eventos distribuído para streaming em larga escala.
- **Pros:** Throughput altíssimo, múltiplos consumidores independentes, replay de eventos.
- **Cons:** Over-engineering declarado para este projeto: a carga é uma fila de jobs de processamento, não um stream de eventos; custo operacional e de aprendizado desproporcional.

**Recommendation:** **RabbitMQ** — o upload/processamento de vídeo é o core do produto e o desafio exige resiliência nesse caminho; a garantia at-least-once de fábrica compensa o overhead, que ainda é pequeno (um broker, uma fila). BullMQ fica documentado como alternativa de MVP; Kafka descartado por overkill.

**Decision:** B (RabbitMQ) — decisão tomada com o usuário (ping-pong de 2026-12-09): "resiliência do core do negócio > simplicidade de MVP".

---

## TD-02: Upload Protocol for Large Videos (10GB)

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** Um arquivo de 10GB não pode atravessar a API (desafio reprova automaticamente esse caminho): conexão aberta por minutos, banda e memória da API consumidas, queda de rede joga o upload inteiro fora. O object storage é S3-compatível (MinIO local, TD-03). O protocolo define também a sequência de handshake com o futuro cliente (Cross-layer implícito — frontend fora de escopo nesta fase, contrato desenhado para ele).

**Options:**

### Option A: Upload pass-through na API
- Cliente faz `POST` com o corpo de 10GB; API repassa ao storage.
- **Pros:** Cliente mais simples (um request).
- **Cons:** Reprovado pelo desafio; ocupa banda/memória da API, sem resiliência a queda de rede, sem retomada.

### Option B: Presigned multipart upload direto ao MinIO
- API cria o vídeo como rascunho no banco, abre sessão multipart no storage e devolve URLs pré-assinadas por parte; cliente envia cada parte **direto ao MinIO** (em paralelo); API completa a sessão e enfileira o job.
- **Pros:** A API só orquestra (zero bytes de vídeo por ela); partes independentes e reenviáveis (100 partes de ~100MB para 10GB); é a estratégia de produção do YouTube/S3; pré-cadastro como rascunho no início do upload sai de graça (capability literal).
- **Cons:** Cliente orquestra as partes (mais lógica no futuro frontend); requer CORS no MinIO.

### Option C: Protocolo tus (resumable upload)
- Protocolo aberto de upload com retomada via headers próprios.
- **Pros:** Retomada robusta e padronizada; projetado exatamente para arquivos grandes.
- **Cons:** Exige endpoint de protocolo próprio (`/tus`) + storage compatível; MinIO/S3 não fala tus nativamente (precisa de proxy ou bridge); adiciona um segundo protocolo ao projeto em vez de usar a API S3 que já é a decidida.

**Recommendation:** **Option B** — usa a API S3/MinIO que já está no stack, mantém a API fora do caminho dos dados, partes reenviáveis resolvem resiliência a queda de rede, e o pré-cadastro como rascunho (capability da fase) é o primeiro passo natural do handshake.

**Decision:** B (presigned multipart direto ao MinIO)

---

## TD-03: Object Storage Usage — Buckets, Keys e Presigned Policies

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** O storage **não é escolha em aberto** (o projeto já aponta para S3-compatível — MinIO local em Docker, trocável por S3 em produção). O que se decide aqui é como usá-lo: organização de buckets/chaves (as chaves ficam gravadas no banco e nas URLs pré-assinadas — contrato entre API, worker e futuro frontend) e política de URLs pré-assinadas.

**Options:**

### Option A: Um bucket único com prefixos por tipo
- Bucket `streamtube` com chaves `videos/{channelId}/{videoId}/original.<ext>`, `videos/{channelId}/{videoId}/hls/...` e `thumbnails/{channelId}/{videoId}.jpg`.
- **Pros:** Uma configuração de bucket/CORS; chaves autoexplicativas e colisionáveis por vídeo; apagar um vídeo = deletar um prefixo; espelha o modelo de dados (arquivo e artefatos pertencem ao vídeo).
- **Cons:** Políticas por tipo (se um dia houver) precisam de prefixo-IAM em vez de por-bucket — irrelevante no MinIO local.

### Option B: Buckets separados por tipo (vídeos, thumbnails, HLS)
- Três buckets com permissões isoladas.
- **Pros:** Isolamento de política por tipo.
- **Cons:** Três configurações de bucket/CORS no Compose e nos testes; sem benefício real no escopo local.

**Recommendation:** **Option A** — bucket único com prefixos por vídeo: menos configuração de infra para os mesmos ganhos de organização, e a exclusão por prefixo alinha com o ciclo de vida do vídeo.

**Decision:** A (bucket único `streamtube`, chaves por canal/vídeo)

---

## TD-04: Video Processing Pipeline (Metadata + Thumbnail + HLS)

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados) + Geração automática de thumbnail a partir de um frame do vídeo

**Context:** O worker precisa extrair duração/metadados, gerar thumbnail e (por TD-05) transcodificar para HLS. FFmpeg/ffprobe são o padrão de mercado para isso. A decisão é a composição do pipeline dentro do job.

**Options:**

### Option A: ffprobe para metadados + ffmpeg para artefatos
- `ffprobe` extrai duração/resolução/codecs em JSON; `ffmpeg` gera thumbnail (frame em ~10% da duração) e os segmentos HLS + playlist.
- **Pros:** Cada ferramenta no seu papel; ffprobe entrega metadados ricos sem transcodificar; pipeline idempotente (cada passo regenera seu artefato).
- **Cons:** Dois binários (vem no mesmo pacote ffmpeg — custo zero).

### Option B: Apenas ffmpeg, duas passadas
- Usar ffmpeg para ler metadados (parse de stderr/logs) e produzir artefatos.
- **Pros:** Um binário só na superfície.
- **Cons:** Parse de log é frágil; ffprobe existe exatamente para isso.

**Recommendation:** **Option A** — ffprobe/ffmpeg do mesmo pacote: metadados estruturados (JSON) sem fragilidade de parse, e o pipeline em passos idempotentes.

**Decision:** A (ffprobe para metadados, ffmpeg para thumbnail + HLS)

---

## TD-05: Streaming Strategy

**Scope:** Backend

**Capability:** Reprodução via streaming (sem necessidade de download completo)

**Context:** Requisito: reproduzir sem baixar o arquivo inteiro. O desafio cita `Range`/`206` apenas como exemplo ("ex.:"). O diagrama de arquitetura liga o frontend ao storage (`Streams`, HTTPS) — a estratégia deve manter os bytes fora da API. Escolha do usuário: HLS, pela simplicidade de player (nativo no Apple, hls.js no resto) e por ser o formato profissional de VOD (padrão das soluções AWS VOD cobertas no material do curso).

**Options:**

### Option A: Presigned GET com Range/206 sobre o arquivo original
- Player faz requests com `Range` direto ao MinIO sobre o arquivo único.
- **Pros:** Zero transcodificação no worker (pipeline mínimo); entrega progressiva suficiente.
- **Cons:** Não é streaming adaptativo; formato "arquivo único" é menos idiomático para VOD; eventualmente baixa o arquivo completo no cliente.

### Option B: HLS — transcodificação para segmentos + playlist
- Worker transcodifica para uma rendição única (720p), fatia em segmentos `.ts` e gera `playlist.m3u8`; cliente recebe URL pré-assinada da playlist e o player (nativo/hls.js) busca segmentos direto do MinIO.
- **Pros:** Formato de streaming profissional; nativo em Safari/iOS e universal via HLS.js no futuro frontend; segmentos pequenos = streaming de verdade sem download completo; caminho natural para multi-resolução/ABR (evolução); coerente com o material de VOD do curso e com o diagrama (frontend → storage).
- **Cons:** Worker transcodifica (mais CPU/tempo de processamento e mais espaço no bucket); CORS obrigatório no MinIO; latência inicial de `upload → ready` maior que a Option A.

### Option C: Proxy de streaming pela API
- API recebe `Range`, busca do storage e repassa.
- **Pros:** Controle total na API (auth fino por request).
- **Cons:** API vira gargalo de banda — contradiz o desenho da arquitetura e o espírito da fase.

**Recommendation:** **Option B** — decisão do usuário prioriza o formato profissional de streaming e o futuro do produto (multi-resolução como próximo passo); o custo de transcodificação é aceitável no worker dedicado. **Recorte aprovado:** Fase 03 entrega HLS com **uma rendição (720p)**; ladder multi-resolução e integração HLS.js no frontend ficam registrados como **próximos passos** (não impedem o aceite desta fase).

**Decision:** B (HLS, rendição única 720p; multi-resolução e HLS.js como próximos passos)

---

## TD-06: Video Download Strategy

**Scope:** Backend

**Capability:** Download do vídeo pelo usuário — **nota de rastreabilidade:** este entregável vem do enunciado do desafio Fase 03 ("A Fase 03 funcional: ... streaming e download"); o bullet list de `docs/project-plan.md` § Fase 03 não o lista explicitamente. TD mantido para cobertura do desafio.

**Context:** O arquivo original precisa estar disponível para download pelo usuário (mesmo com o streaming servindo HLS). Download não deve carregar a API.

**Options:**

### Option A: Presigned GET do original com `response-content-disposition: attachment`
- URL pré-assinada de curta duração que força o navegador a baixar em vez de reproduzir.
- **Pros:** Zero bytes pela API; reutiliza exatamente a mecânica de presigned URLs já decidida (TD-02/TD-03).
- **Cons:** URL vaza o acesso ao arquivo original por X minutos (aceitável: o dono já tem acesso ao recurso).

### Option B: Endpoint de download na API (proxy)
- API faz stream do storage para o cliente.
- **Pros:** Controle de auth por request.
- **Cons:** Banda pela API, mesmo problema evitado no upload/streaming.

**Recommendation:** **Option A** — consistente com o desenho da arquitetura (storage na borda) e com as decisões de presigned URLs.

**Decision:** A (presigned GET com content-disposition attachment)

---

## TD-07: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload (o ciclo completo governa o que acontece em cada transição, inclusive falha)

**Context:** O vídeo nasce rascunho no início do upload (capability literal), muda de estado quando o job é consumido e reflete o resultado do processamento. O Postgres é a fonte da verdade do estado; a fila carrega apenas o ponteiro do job (TD-01).

**Options:**

### Option A: Máquina de estados simples no banco + DLQ + sweep de recuperação
- Estados: `draft → processing → ready | error`. Falha esgotando retries → status `error` com mensagem + mensagem para DLQ. Sweep na inicialização do worker: vídeos em `processing` há mais de X minutos são re-enfileirados (job idempotente).
- **Pros:** O banco sempre reflete a realidade (requisito do desafio); recuperação automática de mensagens perdidas/worker morto; idempotência torna o reprocessamento seguro.
- **Cons:** Precisa de disciplina de transições (update condicional por estado) e de timestamp de início de processamento para o sweep.

### Option B: Ciclo mínimo sem estado de erro
- `draft → processing → ready`, falhas apenas logadas.
- **Pros:** Menos código.
- **Cons:** Vídeo pode ficar eternamente "processing" sem sinal; usuário não vê motivo da falha; não atende o requisito `ready/erro` do desafio.

### Option C: Máquina de estados formal (lib tipo xstate)
- Estados/transições declarados em biblioteca própria.
- **Pros:** Rigor formal.
- **Cons:** Over-engineering para 4 estados com transições lineares — guardas condicionais no service cobrem.

**Recommendation:** **Option A** — atende literalmente o ciclo pedido (`rascunho → processando → pronto/erro`), dá resiliência (DLQ + sweep) sem infra extra, e a idempotência do job é exigida de qualquer forma pelo design at-least-once do RabbitMQ.

**Decision:** A (estados no banco + DLQ + sweep de recuperação)

---

## TD-08: Worker Runtime Topology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas) — define onde o consumidor roda

**Context:** Processar vídeo é pesado (FFmpeg consome CPU/memória por minutos). Rodar dentro da API degrada os outros endpoints. A infraestrutura nova (storage, fila, worker) sobe via Compose (requisito do desafio).

**Options:**

### Option A: Container próprio no Compose, mesmo codebase, entry point separado
- Mesma imagem base do backend (Node) com FFmpeg instalado; comando de inicialização distinto (API sobe HTTP, worker sobe o consumidor RabbitMQ); módulos de domínio compartilhados (repositório de vídeos).
- **Pros:** Um só codebase e uma só imagem para manter; escala em réplicas sem tocar a API; coerente com o container `Video Worker (FFmpeg)` do diagrama C4.
- **Cons:** Precisa de bootstrap separado e de FFmpeg dentro da imagem (instalação única no Dockerfile).

### Option B: Worker como processo filho da própria API
- `child_process`/worker thread dentro do container da API.
- **Pros:** Sem novo serviço.
- **Cons:** Acoplamento de ciclo de vida; reinício do worker derruba a API; escala junto (errado: API leve, worker pesado); contraria o diagrama C4.

### Option C: Worker como projeto/serviço standalone separado
- Repositório/aplicação própria só para o worker.
- **Pros:** Isolamento total.
- **Cons:** Duplicação de entidades/repositórios ou custo de extração de pacote compartilhado — desproporcional à fase.

**Recommendation:** **Option A** — segunda aplicação do mesmo monorepo (padrão NestJS para microservices/consumidores), container dedicado no Compose com FFmpeg; mantém domínio compartilhado e a API enxuta.

**Decision:** A (container próprio, mesmo codebase, entry point separado)

---

## TD-09: Unique Public URL Strategy

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** A URL pública do vídeo (futura rota `/videos/:slug` no frontend, e o identificador nas URLs de playback/download) precisa ser única globalmente, legível e estável. O ID interno (UUID/serial) não deve vazar como único identificador público (padrão do projeto: `users`/`channels` já usam identificadores próprios).

**Options:**

### Option A: UUID v4 como identificador público
- URL tipo `/videos/550e8400-e29b-...`.
- **Pros:** Colisão impossível por construção; zero lógica de geração.
- **Cons:** URL ilegível e sem SEO; UX pobre para compartilhamento.

### Option B: Slug derivado do título + sufixo único curto (nanoid)
- URL tipo `/videos/meu-video-legal-x7Kp9q`; índice único global na coluna slug; geração no momento do pré-cadastro (rascunho).
- **Pros:** Legível e estável mesmo se o título mudar; sufixo curto resolve colisão na prática com índice único como garantia dura; UX comparável ao YouTube (que usa ID curto + slug em resultados).
- **Cons:** Lógica de slugificação + tratamento de colisão (regeneração de sufixo) — trivial e testável.

### Option C: Serial auto-incremento na URL
- `/videos/1234`.
- **Pros:** Simples.
- **Cons:** Vazia volume de cadastro; adivinhável; sem legibilidade semântica.

**Recommendation:** **Option B** — slug + sufixo nanoid com índice único global: legibilidade, estabilidade e garantia dura de unicidade (constraint no banco), com custo de implementação pequeno.

**Decision:** B (slug do título + sufixo nanoid, índice único global)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Message Queue Technology | RabbitMQ | B (RabbitMQ) |
| TD-02 | Backend | Upload Protocol for Large Videos (10GB) | Presigned multipart direto ao MinIO | B |
| TD-03 | Backend | Object Storage Usage (buckets/keys) | Bucket único com prefixos por vídeo | A |
| TD-04 | Backend | Video Processing Pipeline | ffprobe (metadados) + ffmpeg (thumbnail/HLS) | A |
| TD-05 | Backend | Streaming Strategy | HLS rendição única 720p | B |
| TD-06 | Backend | Video Download Strategy | Presigned GET + content-disposition | A |
| TD-07 | Backend | Video Status Lifecycle | draft→processing→ready\|error + DLQ + sweep | A |
| TD-08 | Backend | Worker Runtime Topology | Container próprio, mesmo codebase | A |
| TD-09 | Backend | Unique Public URL Strategy | Slug + nanoid, índice único | B |

**Registro da interação com o usuário (2026-12-09):** decisões fechadas em ping-pong falado (voz). Fila: usuário escolheu RabbitMQ explicitamente ("resiliência do core do negócio"). Upload/worker/HLS/download/status/URL: aprovações verbais do recorte proposto, incluindo o recorte do TD-05 (rendição única, multi-resolução e HLS.js como próximos passos).
