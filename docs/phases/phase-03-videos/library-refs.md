---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1188.0"
    context7_id: "n/a — context7 MCP indisponível na sessão; npm registry + README oficial (aws-sdk-js-v3)"
    fetched_at: "2026-12-09T18:20:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1188.0"
    context7_id: "n/a — context7 MCP indisponível na sessão; npm registry + README oficial (aws-sdk-js-v3)"
    fetched_at: "2026-12-09T18:20:00-03:00"
  "@golevelup/nestjs-rabbitmq":
    version: "^9.3.0"
    context7_id: "n/a — context7 MCP indisponível na sessão; npm registry + README oficial do pacote (v9.3.0)"
    fetched_at: "2026-12-09T18:20:00-03:00"
  nanoid:
    version: "^3.3.8"
    context7_id: "n/a — context7 MCP indisponível na sessão; npm registry (manifesto 3.3.8 e 6.0.2 comparados)"
    fetched_at: "2026-12-09T18:20:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T17:41:06-03:00"
---

# phase-03-videos — Library References

Distilled docs for libraries decided in this phase. **Nota de método:** o MCP context7 não estava conectado na sessão em que este artefato foi gerado; as fontes primárias usadas foram o **npm registry** (versões exatas + engines/peerDeps) e os **READMEs oficiais dos pacotes** (github.com). Re-fetch quando o TD correspondente mudar.

## @aws-sdk/client-s3 (v3.1188.0) — mapeia TD-02/TD-03/TD-06

**Source:** registry.npmjs.org (`engines: node >=20` — compatível com o container Node 25) + README oficial aws-sdk-js-v3.

### S3Client para MinIO

`forcePathStyle: true` é **obrigatório** para MinIO (endpoints de estilo path, ex.: `http://minio:9000/streamtube`). Região arbitrária (MinIO aceita qualquer uma, ex.: `us-east-1`).

```typescript
import { S3Client } from '@aws-sdk/client-s3';

const s3 = new S3Client({
  region: 'us-east-1',
  endpoint: config.MINIO_ENDPOINT,        // ex.: http://minio:9000 (nome do serviço Compose)
  forcePathStyle: true,
  credentials: { accessKeyId: config.MINIO_ACCESS_KEY, secretAccessKey: config.MINIO_SECRET_KEY },
});
```

### Comandos usados nesta fase

| Comando | Papel no fluxo |
|---|---|
| `CreateMultipartUploadCommand` | API abre a sessão multipart (servidor-side, cliente autenticado) — retorna `UploadId` |
| `UploadPartCommand` | Cada parte; a API **presigna** este comando por `partNumber` |
| `CompleteMultipartUploadCommand` | API conclui a sessão com a lista de `{ ETag, PartNumber }` retornada pelo cliente |
| `AbortMultipartUploadCommand` | Cancelamento/expiração de sessão abandonada |
| `GetObjectCommand` | Presign de download (com `ResponseContentDisposition: 'attachment'` no TD-06) |
| `HeadObjectCommand` | Verificar existence/tamanho do objeto (validação de upload completo) |

### Padrão multipart presignado (padrão do fluxo TD-02)

```typescript
const create = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType }));
// para cada parte 1..N:
const url = await getSignedUrl(s3, new UploadPartCommand({
  Bucket, Key, UploadId: create.UploadId, PartNumber: partNumber,
}), { expiresIn: 3600 });
// cliente envia a parte DIRETO ao MinIO e devolve o header ETag de cada PUT
await s3.send(new CompleteMultipartUploadCommand({
  Bucket, Key, UploadId: create.UploadId,
  MultipartUpload: { Parts: parts }, // [{ ETag, PartNumber }] na ordem
}));
```

**Gotchas:** as partes precisam ir ao MinIO **na ordem crescente** no `Complete`; o `ETag` de cada parte vem do header `ETag` da resposta do PUT do cliente; sessões multipart abertas não concluídas devem ser abortadas (limpeza via `AbortMultipartUploadCommand`).

## @aws-sdk/s3-request-presigner (v3.1188.0) — mapeia TD-02/TD-06

**Source:** README oficial do pacote.

- API única: `getSignedUrl(client, command, { expiresIn })` — funciona para **qualquer** comando S3 (`PutObject`, `GetObject`, `UploadPart`, ...). `expiresIn` default: `900` (15 min). Para partes de 10GB usar `expiresIn: 3600`.
- Para forçar headers assinados no URL: `signableHeaders` (ex.: `content-type`) ou `unhoistableHeaders` (headers `x-amz-*`). Nesta fase, presigns simples sem checksum.

## @golevelup/nestjs-rabbitmq (v9.3.0) — mapeia TD-01/TD-07/TD-08

**Source:** README oficial (packages/rabbitmq, repo golevelup/nestjs). PeerDeps: `@nestjs/common|^11.1.24 || ^12`, `rxjs|^7.8.2` — o projeto usa `^11.0.1`/`^7.8.1`: **atualizar `rxjs` para `^7.8.2`** no SI-03.1 (peer range estrito). usa `amqplib@^0.10.9` transitivamente.

### Módulo (API e worker)

```typescript
RabbitMQModule.forRoot({
  exchanges: [{ name: 'streamtube.videos', type: 'topic' }],
  uri: 'amqp://streamtube:streamtube@rabbitmq:5672',   // nome do serviço Compose
  defaultPublishOptions: { persistent: true },          // mensagem persistente (TD-01)
  connectionInitOptions: { wait: false },               // bootstrap sem broker no ar
})
```

- **API publica, worker consome:** na API, configurar `registerHandlers: false` (nenhum `@RabbitSubscribe` registrado); no worker, handlers ativos. Mesma codebase, dois módulos/entry points (TD-08).
- **Publisher:** `amqpConnection.publish(exchange, routingKey, payload)` — injetar `AmqpConnection`.
- **Consumer (worker):**

```typescript
@RabbitSubscribe({
  exchange: 'streamtube.videos',
  routingKey: 'video.process',
  queue: 'video-processing',                    // named queue = competing consumer (permite réplicas)
  queueOptions: { durable: true, deadLetterExchange: 'streamtube.dlx' },
  // errorHandler/defaultSubscribeErrorBehavior controla nack/requeue
})
async processVideo(msg: VideoProcessingMessage) { ... }
```

### Erros/retries (TD-07)

- Retornar `void`/`undefined` → **auto-ack**. Retornar `new Nack(false)` → nack **sem** requeue → roteia para a DLQ (`deadLetterExchange` no `queueOptions`). `new Nack(true)` → requeue imediato (**cuidado: loop infinito** — usar apenas com contador de retries no header `x-retry-count`).
- Default do lib é `MessageHandlerErrorBehavior.REQUEUE` (perigo de loop persistente): fixar `defaultSubscribeErrorBehavior: MessageHandlerErrorBehavior.NACK` ou `errorHandler` próprio por handler.
- **DLQ:** declarar exchange `streamtube.dlx` no módulo e fila DLQ ligada; esgotadas as tentativas o worker marca o vídeo `error` no banco antes do nack final.

### Testes

- Unit: passar config `undefined` ao `RabbitMQModule.forRoot` quando `NODE_ENV=test` (não conecta) e/ou override do módulo com provider mock de `AmqpConnection` (padrão `createMock` do `@golevelup/ts-jest` — ou mock manual).
- Integração/e2e: broker real do Compose (`rabbitmq` como host).

## nanoid (v3.3.8) — mapeia TD-09

**Source:** registry.npmjs.org (manifestos 3.3.8 vs 6.0.2 comparados).

- **Pin em `^3.3.8` e não v6:** v6 é `type: module` (ESM-only) e o projeto backend é CommonJS (`require`) — `nanoid` v6 quebra no jest/tsc do projeto. v3.3.8 exporta CJS (`"require": "./index.cjs"`) e ESM.
- API usada: `customAlphabet` (alfabeto alfanumérico lowercase+uppercase+digitos, sem ambíguos) para o sufixo curto do slug:

```typescript
import { customAlphabet } from 'nanoid';
const suffix = customAlphabet('23456789abcdefghjkmnpqrstuvwxyz', 8)();
// slug final: `${slugify(title)}-${suffix}` — unicidade garantida por índice UNIQUE no banco
```

## FFmpeg / ffprobe — binário, sem lib npm (TD-04)

- Instalado **na imagem do worker** (`apt-get install -y ffmpeg` no Dockerfile) — mesma imagem base do backend com comando de entrada distinto (TD-08).
- Invocação via `child_process.execFile` (promisificado) com argumentos em array (sem shell): `ffprobe -v quiet -print_format json -show_format -show_streams <file>` → JSON de metadados; `ffmpeg -ss <t> -i <file> -frames:v 1 <thumb.jpg>` para thumbnail; `ffmpeg -i <file> -c:v libx264 -preset veryfast -crf 23 -c:a aac -hls_time 6 -hls_playlist_type vod -hls_segment_filename '...%03d.ts' <out>/playlist.m3u8` para HLS 720p (escala `-vf scale=-2:720`).
- Sem `ffmpeg-static`/`@ffmpeg-installer` npm — o binário via apt evita bins dentro do node_modules e alinha com o diagrama C4 (Video Worker FFmpeg).
