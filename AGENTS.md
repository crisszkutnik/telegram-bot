# AGENTS.md

## Overview

`telegram-bot` is a Node.js/TypeScript Telegram bot (`telegraf`) for personal expense tracking. It allows users to log expenses manually via structured multi-line Telegram messages, via voice notes/audio files processed by an AI provider, or by confirming/categorizing automated expense notifications delivered via Kafka, forwarding validated expenses to `expenses-save-api` over gRPC.

## Architecture & Flows

### Entrypoint (`src/index.ts`)
1. `GrpcService.init()` waits for the `expenses-save-api` gRPC client to be ready (exits with code `1` on timeout/error).
2. `PostgresService.init()` verifies database connectivity (`SELECT COUNT(*) FROM users LIMIT 1`).
3. `createExpenseExtractionService()` constructs the configured AI provider (validated at startup; throws if configuration is invalid, e.g. missing `GEMINI_API_KEY` for Gemini).
4. `TemporaryAudioStore.cleanup()` deletes orphaned audio files left in the pod's ephemeral directory by a previous process/crash.
5. Handlers are composed in `src/index.ts` and injected into `TelegramService`:
   `CancelHandler`, `AudioExpenseHandler`, `GastoHandler`, `AutomatedExpenseHandler`, `DefaultHandler`.
6. `TelegramService` and `KafkaService` are started concurrently via `Promise.all([telegramService.launch(), kafkaService.init()])`.
7. `main().catch()` logs startup/runtime bootstrap failures and exits with code `1`.

### Telegram Message Flow (`src/telegram/`)
- `TelegramService` (`src/telegram/telegramService.ts`) accepts the `MessageHandler[]` list via constructor injection, listens for `message` updates, filters for text, voice, and audio messages, attaches a UUID `correlationId`, and delegates to `MessageHandlerService`. `sendMessage()` only sets `parse_mode: "MarkdownV2"` when `ResponseOptions.isMarkdownV2` is `true`; it does **not** globally escape messages.
- `MessageHandlerService` (`src/telegram/messageHandlerService.ts`) holds an in-memory `chatStatus` map (`Map<number, ActiveChatInfo>`) and dispatches to the first handler whose `shouldHandle(ctx, chatStatus)` returns `true`:
  1. `CancelHandler` (`src/telegram/handlers/cancelHandler.ts`): Matches `"cancelar"` (case-insensitive), clears `chatStatus` for the chat, and replies `"Cancelado exitosamente"`.
  2. `AudioExpenseHandler` (`src/telegram/handlers/audioExpenseHandler.ts`): Matches voice notes and audio files (see [Audio Expense Flow](#audio-expense-flow)). Refuses audio replies to automated expense notification prompts (the user must reply with text category/subcategory).
  3. `GastoHandler` (`src/telegram/handlers/gastoHandler.ts`): Matches non-reply text messages with 4, 5, or 6 newlines (5–7 lines). Parses `name`, `paymentMethodName`, optional `currency` (defaults to `"ARS"`), numeric `amount`, `categoryName`, optional `subcategoryName`, and `date` (`"hoy"`, `"ayer"`, or a `Date`-parseable string formatted as `YYYY-MM-DD` in `America/Argentina/Buenos_Aires`). Resolves `userId` from `telegram_user_info`, calls `grpcService.addExpense()`, and replies with the shared MarkdownV2 summary.
  4. `AutomatedExpenseHandler` (`src/telegram/handlers/automatedExpenseHandler.ts`): Matches replies to messages identified by `isAutomatedExpensePrompt()` (`src/notifications.ts`, prefix `"Detectamos el siguiente gasto en la aplicacion"`); note that `shouldHandle` currently also checks `!repliedMessageSenderIsBot(ctx)`. Fetches `userId` and the pending notification from `public.notifications` by `(user_id, telegram_message_id)`. Parses the reply (`category`, optional `subcategory`, and optional `Field: value` overrides for `Nombre`, `Metodo de pago`, `Moneda`, `Monto`, `Fecha`), validates fields, submits via `grpcService.addExpense()`, replies with `buildExpenseSummary(..., "Se guardo exitosamente el siguiente gasto")`, and deletes the notification row in `postMessageHandle`.
  5. `DefaultHandler` (`src/telegram/handlers/defaultHandler.ts`): Catch-all fallback returning `"Hola!"`.
- **Error Handling & Logging**: `UserError` (`src/exceptions.ts`) replies with `e.message`; `GrpcError` (`src/grpcService.ts`) maps `ResponseCode` to localized Spanish messages via `getUserMessage()`; unexpected errors send a generic Spanish error message, clear `chatStatus` for the chat, and log the error. All errors are logged with `serializeError()` (`src/utils.ts`: name/message/stack plus gRPC `code`/`details`/`metadata`, filesystem fields, and nested `cause`) rather than `console.error`/raw `Error` objects. `MessageHandlerService` logs every failure (including `UserError` and `GrpcError`) with handler name, `correlationId`, `chatId`, duration, described original message, and user-facing response, and also logs Telegram send failures. `AudioExpenseHandler` logs each stage (`guard_reply`, typing, user lookup, format/size, download/catalog, validation, temp storage, extraction, gRPC submission) and on failure logs the current `stage` with correlation/user/timing context. `GrpcService` logs the target, `userId`, source, duration, and gRPC error details for each `AddExpense` call; gRPC `UNAVAILABLE` (e.g. `read ECONNRESET`) maps to a Spanish "servicio de gastos no disponible" `UserError`. Each `AddExpense` call opens and closes a fresh gRPC client/channel to avoid stale idle HTTP/2 connections; it never retries automatically because the operation is non-idempotent and a retry could duplicate an expense. Telegram dispatch and startup failures (`main().catch`) and Kafka consumer failures (with topic/partition/offset) are also structured-logged.
- **MarkdownV2**: handlers escape dynamic/user-provided values with `escapeMarkdownV2()` (`src/utils.ts`) before interpolating them into MarkdownV2 templates. Formatting tokens (`*`, `_`, etc.) are written literally in the templates, but any literal MarkdownV2-special characters in static template text (such as the `-` list marker) must also be escaped (`\\-` in TypeScript source), so never blanket-escape an entire message. `buildExpenseSummary()` (`src/telegram/handlers/expenseSummary.ts`, accepts an optional title) and `buildAutomatedExpensePrompt()` (`src/notifications.ts`) escape every field.

### Audio Expense Flow (`src/telegram/handlers/audioExpenseHandler.ts`, `src/audio/`, `src/ai/`)
1. Resolves `userId` from `public.telegram_user_info`; validates the incoming audio MIME type with `resolveAudioFormat()` (`src/audio/mime.ts`), which normalizes aliases (e.g. `audio/mp4` → `audio/m4a`, `audio/x-wav` → `audio/wav`) and rejects unsupported formats before download.
2. Enforces the provider-owned `maxAudioBytes` limit using Telegram's `file_size` and then authoritatively on the downloaded `Buffer.byteLength` (`14 MiB` for Gemini because its inline request cap is ~20 MB with base64 inflation; `24 MiB` for OpenAI-compatible). Sends a `typing` chat action immediately and re-sends it every 4 seconds while processing, clearing the interval in `finally`.
3. Fetches the user's expense catalog (`payment_method`, `category`, `subcategory`) via `PostgresService.getExpenseCatalog()` (parameterized queries use `postgres` generics) and validates it with `validateExpenseCatalog()` (non-empty payment methods and categories) before calling the AI provider.
4. Downloads the Telegram file with `downloadTelegramAudio()` (`src/audio/telegramAudio.ts`), which uses the normalized `AudioFormat` for extension/name and aborts downloads after 30 seconds.
5. Persists the bytes with `TemporaryAudioStore` (`src/audio/temporaryAudioStore.ts`) under the pod's ephemeral filesystem (`<tmpdir>/telegram-bot-audio`), reads them back, and always removes the file in a `finally` block. Orphaned files are swept by `cleanup()` at startup; it deletes the directory contents only, because the directory itself is the `emptyDir` mount point and removing it fails with `EBUSY`. The Kubernetes deployment mounts an `emptyDir` (`sizeLimit: 50Mi`) at `/tmp/telegram-bot-audio`.
6. `ExpenseExtractionService` (`src/ai/`) sends the raw audio to the configured provider and returns a validated JSON expense. The default provider is **Gemini** (`src/ai/geminiExpenseExtractionService.ts`, default free-tier model `gemini-3.5-flash-lite`): one multimodal call to the Interactions API (`POST https://generativelanguage.googleapis.com/v1beta/interactions`) with base64 audio, a system prompt embedding the user's payment methods/categories/subcategories and today's date, a dynamic JSON Schema with catalog `enum`s plus `"Unspecified"`, `generation_config: { temperature: 0 }`, and `store: false`. The alternative `openai-compatible` provider transcribes via `/audio/transcriptions` then extracts via `/chat/completions`.
7. Both providers call `fetchAi()` (`src/ai/httpClient.ts`): applies `AI_REQUEST_TIMEOUT_MS` via `AbortSignal.timeout`, retries once on `429`/`5xx` after a short delay, logs provider/status/attempt (and error body) without logging user content, and maps timeouts/saturation to Spanish `UserError`s.
8. Shared extraction logic (`src/ai/extraction.ts`): `buildExpenseFieldDescriptions()` / `buildExpenseSystemPrompt()` and `validateExtractedExpense()` validate locally (positive amount rounded to 2 decimals, `ARS`/`USD`, exact case-insensitive catalog matches, valid date rejected if future, `"Unspecified"` handling). `parseExtractionJson()` strips markdown fences and logs only `contentLength` on parse failures (no raw model response/PII).
9. The extracted expense is submitted through `grpcService.addExpense()`; the reply uses `buildExpenseSummary()` with escaped values.
10. **Scalability note**: audio processing runs inline, without a queue. This is fine for a single-user bot but will not scale; if concurrency grows, move audio processing to a worker backed by a queue to avoid overloading the pod. The AI provider is swapped through `createExpenseExtractionService()` (`src/ai/index.ts`) with `AI_PROVIDER` (`gemini` | `openai-compatible`).

### Kafka Consumer Flow (`src/kafka/kafkaService.ts`)
- Subscribes to topic `notification.new` (`fromBeginning: false`).
- Parses `NewExpenseMessage` (`userId`, `notificationInfo: { app, vendor, paymentMethod, amount, strTimestamptz }`).
- Looks up `telegram_user_id` from `public.telegram_user_info`, sends a MarkdownV2 prompt starting directly with `AUTOMATED_EXPENSE_PROMPT_PREFIX` (shared with the reply detector) with dynamic values escaped via `escapeMarkdownV2()`, and inserts a row into `public.notifications` keyed by `(user_id, telegram_message_id)`.

## Tech Stack & Project Structure

- **Runtime / Package Manager**: Node.js `22.14.0`, `pnpm` `10.6.5`
- **Language**: TypeScript `^5.8.2` (`target: ES2018`, `module: CommonJS`, `strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`)
- **Core Dependencies**: `telegraf` (Telegram bot), `@grpc/grpc-js` & `@grpc/proto-loader` (gRPC), `postgres` (PostgreSQL), `kafkajs` (Kafka), `winston` & `logform` (JSON console logging), `dotenv`
- **Linting / Formatting**: `@biomejs/biome` (`1.9.4`) with `husky` pre-commit hook running `pnpm check` (`biome check --write src/`, which formats, lints, and organizes imports)
- **Testing**: `node:test` suite under `test/*.test.js` importing the compiled `dist/` modules; `pnpm test` runs `pnpm build && node --test test`. No external services are needed. Covers MarkdownV2 escaping/summary, prompt detection, extraction validation/JSON parsing, audio MIME/temp-store, and AI HTTP success/timeout behavior.

```text
src/
├── index.ts                     # Bootstrap / composition root (handlers, cleanup, startup error handling)
├── config.ts                    # Environment variable loading, defaults & validation
├── environment.d.ts             # ProcessEnv TypeScript declarations
├── exceptions.ts                # UserError class
├── grpcService.ts               # gRPC client, ResponseCode enum, GrpcError
├── ctxHelpers.ts                # Telegraf context helpers
├── notifications.ts             # Shared automated-expense prompt prefix/helper
├── utils.ts                     # Date formatting/parsing, escapeMarkdownV2, Winston logger
├── ai/
│   ├── index.ts                 # AI provider/model factory (swap point, validates AI_PROVIDER)
│   ├── extraction.ts            # Shared prompt/descriptions, JSON parsing & local validation
│   ├── httpClient.ts            # fetchAi(): timeout, retry on 429/5xx, UserError mapping
│   ├── geminiExpenseExtractionService.ts   # Default: native audio + structured output
│   ├── openAiCompatibleExpenseExtractionService.ts
│   └── types.ts                 # AudioInput, ExpenseCatalog, ExtractedExpense, ExpenseExtractionService (incl. maxAudioBytes)
├── audio/
│   ├── mime.ts                  # AudioFormat, MIME alias normalization & validation
│   ├── telegramAudio.ts         # Downloads Telegram audio with timeout & normalized format
│   └── temporaryAudioStore.ts   # Ephemeral per-pod audio storage + startup cleanup
├── kafka/
│   └── kafkaService.ts          # Kafka consumer & notification.new handler
├── postgres/
│   └── postgresService.ts       # PostgreSQL queries for users/notifications/catalog
└── telegram/
    ├── telegramService.ts       # Telegraf bot setup, injected handlers & message sending
    ├── messageHandlerService.ts # Handler dispatch, post-hooks & error handling
    └── handlers/
        ├── messageHandler.interface.ts  # Message context types & guards (ResponseOptions.isMarkdownV2)
        ├── expenseSummary.ts            # Shared escaped expense confirmation message
        ├── cancelHandler.ts
        ├── audioExpenseHandler.ts
        ├── gastoHandler.ts
        ├── automatedExpenseHandler.ts
        └── defaultHandler.ts
test/
├── audio.test.js
├── extraction.test.js
├── httpClient.test.js
└── utils.test.js
```

### Build & Protobuf Codegen
- `prepare.sh` clones `crisszkutnik/k8s-cluster-apps` (`expenses-save-api-v1.3.0`) to copy `expenses-save-api/proto` into `./proto`.
- `pnpm build` runs `pnpm build:proto` (`proto-loader-gen-types` generating types into `src/proto`, which is gitignored and ignored by Biome) followed by `tsc` (emitting to `dist/`).
- Key scripts: `pnpm test`, `pnpm build`, `pnpm start`, `pnpm check` / `pnpm format` / `pnpm lint`, `pnpm clean` / `pnpm clean:all`, `pnpm docker`.

### Coding Conventions
- **Formatting**: Configured in `biome.json` — spaces for indentation, double quotes, automatic import organization, `noUnusedImports: "warn"`, `useLiteralKeys: "off"`.
- **Services & Logging**: Services use constructor-based dependency injection and `createLogger(ClassName.name)` for structured JSON logging. `TelegramService` receives handlers from the composition root (`src/index.ts`).
- **Language**: Code, comments, and logs are in English; user-facing Telegram messages are in Spanish.
- **Dates & Markdown**: Dates are formatted in `America/Argentina/Buenos_Aires` (`YYYY-MM-DD`). Escape all dynamic values interpolated into Telegram MarkdownV2 with `escapeMarkdownV2()` (`src/utils.ts`); keep template formatting markers literal and mark responses with `isMarkdownV2: true`.

## External Services & Databases

- **`expenses-save-api` (gRPC)**: Connected via insecure credentials (`credentials.createInsecure()`) at `EXPENSES_API_URL` using `./proto/Expense.proto` (`Expenses.AddExpense`). `GrpcService.trimRequestInfo()` trims all string fields in `expenseInfo` before sending.
- **PostgreSQL (`db-schema`)**: Connected via `postgres` at `DB_URL`. Queries:
  - `public.users` (startup connectivity check)
  - `public.telegram_user_info` (`user_id` UUID <-> `telegram_user_id` BIGINT)
  - `public.notifications` (pending automated expense notifications keyed by `(user_id, telegram_message_id)`)
  - `public.payment_method`, `public.category`, `public.subcategory` (user catalog used to constrain AI categorization; `getExpenseCatalog()` uses typed `sql<...>` generics and pre-loads categories/subcategories with a `LEFT JOIN`)
- **AI provider (swappable via `AI_PROVIDER`)**: `src/ai/` selects the implementation in `createExpenseExtractionService()`. `AI_PROVIDER` is trimmed/lowercased; unsupported values fail at startup. `GEMINI_API_KEY` is required at startup when the provider is `gemini`.
  - `gemini` (default): calls the Gemini Interactions API (`POST https://generativelanguage.googleapis.com/v1beta/interactions`, header `x-goog-api-key`) with base64 audio, `system_instruction`, `response_format` JSON Schema (`response_format: { type: "text", mime_type: "application/json", schema }`), `generation_config: { temperature: 0 }`, and `store: false`; reads the text from the last `model_output` step (or `output_text`). Uses the free-tier `gemini-3.5-flash-lite` model by default; max raw audio size `14 MiB`.
  - `openai-compatible`: calls `${AI_BASE_URL}/audio/transcriptions` and `${AI_BASE_URL}/chat/completions` with `AI_API_KEY`; max raw audio size `24 MiB`.
  - All provider requests go through `fetchAi()` (`src/ai/httpClient.ts`) for per-request timeouts and one retry on retryable statuses.
- **Kafka**: Consumes `notification.new` via `kafkajs`. Local development stack (Zookeeper, Kafka, Kafka UI) is defined in `docker-compose.yaml`.
- **Telegram Bot API**: Long-polling via `telegraf` (`bot.launch()`).

## Deployment & Configuration

- **Docker (`Dockerfile`)**: Multi-stage `node:22.14-slim` build running `pnpm run build`, packaging `dist/`, `proto/`, and production `node_modules/`, and starting with `pnpm start` (`NODE_ENV=production`).
- **Kubernetes (`home-lab`)**: Deployed in namespace `default` as `telegram-bot-deployment` (`replicas: 1`, image `ghcr.io/crisszkutnik/telegram-bot`) with secrets synced from 1Password via `ExternalSecret`, including `GEMINI_API_KEY`. The deployment sets `AI_REQUEST_TIMEOUT_MS: "90000"` and otherwise relies on config defaults for `AI_PROVIDER` (`gemini`) and `GEMINI_MODEL` (`gemini-3.5-flash-lite`) instead of duplicating defaults in the manifest. Audio files are stored in an `emptyDir` volume (`sizeLimit: 50Mi`) mounted at `/tmp/telegram-bot-audio`.
- **CI/CD (`.github/workflows/`)**: Uses reusable workflows from `crisszkutnik/gh-actions` for credential scanning (`scan-credentials.yaml`), semver tagging (`tag.yaml`), and building/pushing container images on `v*` tags (`create-release.yaml`).

### Environment Variables (`src/config.ts`, `.env.example`)
| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Yes | — | Telegram Bot API token |
| `EXPENSES_API_URL` | Yes | — | gRPC address for `expenses-save-api` (e.g., `localhost:5000`) |
| `GRPC_WAIT_FOR_READY_TIMEOUT` | No | `5000` | gRPC readiness timeout in ms |
| `DB_URL` | Yes | `""` | PostgreSQL connection URI |
| `DB_MAX_CONNECTIONS` | No | `2` | Maximum PostgreSQL connection pool size |
| `KAFKA_BROKERS` | Yes | — | Comma-separated Kafka broker addresses (e.g., `localhost:9092`) |
| `KAFKA_CLIENT_ID` | No | `"telegram-bot"` | Kafka client identifier |
| `KAFKA_CONSUMER_GROUP_ID` | No | `"telegram-bot"` | Kafka consumer group ID |
| `AI_BASE_URL` | No | `"https://api.openai.com/v1"` | OpenAI-compatible API base URL |
| `AI_API_KEY` | No | `""` | AI provider API key (omit for unauthenticated local providers) |
| `AI_TRANSCRIPTION_MODEL` | No | `"gpt-4o-mini-transcribe"` | Speech-to-text model |
| `AI_EXTRACTION_MODEL` | No | `"gpt-4o-mini"` | JSON expense extraction model |
| `AI_REQUEST_TIMEOUT_MS` | No | `60000` | Positive timeout for AI provider requests in ms (deployment uses `90000`) |
| `AI_PROVIDER` | No | `"gemini"` | Provider: `gemini` or `openai-compatible` (trimmed/lowercased; invalid values fail startup) |
| `GEMINI_API_KEY` | Yes (for Gemini) | `""` | Google AI Studio / Gemini API key; required at startup for `AI_PROVIDER=gemini` |
| `GEMINI_MODEL` | No | `"gemini-3.5-flash-lite"` | Gemini model used for audio expense extraction |

## Debugging

- Structured JSON logs include `service`, `correlationId` (Telegram messages), `chatId`, `handler`, `stage` (audio processing), `durationMs`, `target`/`userId` (gRPC), and serialized `error` details (`name`, `message`, `stack`, gRPC `code`/`details`/`metadata`, filesystem `errno`/`syscall`/`path`).
- An `AddExpense gRPC call failed` log with `code: 14`/`details: "read ECONNRESET"` means the gRPC transport was reset before a response arrived. It is not an AI extraction or validation failure. If `expenses-save-api` has no matching `received:` log, the request never reached the handler (stale/idle connection, endpoints down, or network reset), which is why the bot uses a fresh gRPC channel per `AddExpense` call rather than reusing an idle connection.
- Private data (audio bytes, transcripts, model output bodies, expense fields) is intentionally not logged; parse failures log only `contentLength`.
