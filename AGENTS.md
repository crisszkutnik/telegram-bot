# AGENTS.md

## Overview

`telegram-bot` is a Node.js/TypeScript Telegram bot (`telegraf`) for personal expense tracking. It allows users to log expenses manually via structured multi-line Telegram messages, via voice notes/audio files processed by an AI provider, or by confirming/categorizing automated expense notifications delivered via Kafka, forwarding validated expenses to `expenses-save-api` over gRPC.

## Architecture & Flows

### Entrypoint (`src/index.ts`)
1. `GrpcService.init()` waits for the `expenses-save-api` gRPC client to be ready (exits with code `1` on timeout/error).
2. `PostgresService.init()` verifies database connectivity (`SELECT COUNT(*) FROM users LIMIT 1`).
3. `TelegramService` and `KafkaService` are instantiated and started concurrently via `Promise.all([telegramService.launch(), kafkaService.init()])`.

### Telegram Message Flow (`src/telegram/`)
- `TelegramService` (`src/telegram/telegramService.ts`) listens for `message` updates, filters for text, voice, and audio messages, attaches a UUID `correlationId`, and delegates to `MessageHandlerService`.
- `MessageHandlerService` (`src/telegram/messageHandlerService.ts`) holds an in-memory `chatStatus` map (`Map<number, ActiveChatInfo>`) and dispatches to the first handler whose `shouldHandle(ctx, chatStatus)` returns `true`:
  1. `CancelHandler` (`src/telegram/handlers/cancelHandler.ts`): Matches `"cancelar"` (case-insensitive), clears `chatStatus` for the chat, and replies `"Cancelado exitosamente"`.
  2. `AudioExpenseHandler` (`src/telegram/handlers/audioExpenseHandler.ts`): Matches voice notes and audio files (see [Audio Expense Flow](#audio-expense-flow)).
  3. `GastoHandler` (`src/telegram/handlers/gastoHandler.ts`): Matches non-reply text messages with 4, 5, or 6 newlines (5–7 lines). Parses `name`, `paymentMethodName`, optional `currency` (defaults to `"ARS"`), numeric `amount`, `categoryName`, optional `subcategoryName`, and `date` (`"hoy"`, `"ayer"`, or a `Date`-parseable string formatted as `YYYY-MM-DD` in `America/Argentina/Buenos_Aires`). Resolves `userId` from `telegram_user_info`, calls `grpcService.addExpense()`, and replies with a MarkdownV2 summary.
  4. `AutomatedExpenseHandler` (`src/telegram/handlers/automatedExpenseHandler.ts`): Matches replies to messages starting with `"Detectamos el siguiente gasto en la aplicacion"` (note: currently checks `!repliedMessageSenderIsBot(ctx)` in `shouldHandle`). Fetches `userId` and the pending notification from `public.notifications` by `(user_id, telegram_message_id)`. Parses the reply (`category`, optional `subcategory`, and optional `Field: value` overrides for `Nombre`, `Metodo de pago`, `Moneda`, `Monto`, `Fecha`), submits via `grpcService.addExpense()`, replies with confirmation, and deletes the notification row in `postMessageHandle`.
  5. `DefaultHandler` (`src/telegram/handlers/defaultHandler.ts`): Catch-all fallback returning `"Hola!"`.
- **Error Handling**: `UserError` (`src/exceptions.ts`) replies with `e.message`; `GrpcError` (`src/grpcService.ts`) maps `ResponseCode` to localized Spanish messages via `getUserMessage()`; unexpected errors send a generic Spanish error message, clear `chatStatus` for the chat, and log the error.

### Audio Expense Flow (`src/telegram/handlers/audioExpenseHandler.ts`, `src/audio/`, `src/ai/`)
1. Resolves the `userId` from `public.telegram_user_info` and fetches the user's expense catalog (`payment_method`, `category`, `subcategory`) via `PostgresService.getExpenseCatalog()`.
2. Downloads the Telegram file with `downloadTelegramAudio()` (`src/audio/telegramAudio.ts`), which maps the MIME type to a file extension (defaults to `ogg`).
3. Persists the bytes with `TemporaryAudioStore` (`src/audio/temporaryAudioStore.ts`) under the pod's ephemeral filesystem (`<tmpdir>/telegram-bot-audio`), reads them back, and always removes the file in a `finally` block. The Kubernetes deployment mounts an `emptyDir` (`sizeLimit: 50Mi`) at that path.
4. `ExpenseExtractionService` (`src/ai/`) sends the raw audio to the configured provider and returns a validated JSON expense. The default provider is **Gemini** (`src/ai/geminiExpenseExtractionService.ts`): a single multimodal call to the Interactions API (`POST https://generativelanguage.googleapis.com/v1beta/interactions`) with the audio as base64, a system prompt embedding the user's payment methods, categories, subcategories, and today's date, and a dynamic JSON Schema with `enum`s of the user's catalog values plus an `"Unspecified"` escape hatch. The alternative `openai-compatible` provider (`src/ai/openAiCompatibleExpenseExtractionService.ts`) transcribes via `/audio/transcriptions` and extracts via `/chat/completions`.
5. The extraction is validated locally (`src/ai/extraction.ts`: positive amount, `ARS`/`USD`, exact case-insensitive catalog matches, valid date) and submitted through `grpcService.addExpense()`; the reply uses the shared `buildExpenseSummary()` (`src/telegram/handlers/expenseSummary.ts`).
6. **Scalability note**: audio processing runs inline, without a queue. This is fine for a single-user bot but will not scale; if concurrency grows, move audio processing to a worker backed by a queue to avoid overloading the pod. The AI provider is swapped through `createExpenseExtractionService()` (`src/ai/index.ts`) with `AI_PROVIDER` (`gemini` | `openai-compatible`).

### Kafka Consumer Flow (`src/kafka/kafkaService.ts`)
- Subscribes to topic `notification.new` (`fromBeginning: false`).
- Parses `NewExpenseMessage` (`userId`, `notificationInfo: { app, vendor, paymentMethod, amount, strTimestamptz }`).
- Looks up `telegram_user_id` from `public.telegram_user_info`, sends a MarkdownV2 prompt (`Detectamos el siguiente gasto en la aplicacion ...`) via `TelegramService.sendMessage()`, and inserts a row into `public.notifications` keyed by `(user_id, telegram_message_id)`.

## Tech Stack & Project Structure

- **Runtime / Package Manager**: Node.js `22.14.0`, `pnpm` `10.6.5`
- **Language**: TypeScript `^5.8.2` (`target: ES2018`, `module: CommonJS`, `strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`)
- **Core Dependencies**: `telegraf` (Telegram bot), `@grpc/grpc-js` & `@grpc/proto-loader` (gRPC), `postgres` (PostgreSQL), `kafkajs` (Kafka), `winston` & `logform` (JSON console logging), `dotenv`
- **Linting / Formatting**: `@biomejs/biome` (`1.9.4`) with `husky` pre-commit hook (`pnpm format && pnpm lint`)
- **Testing**: No automated test suite (`pnpm test` exits with `1`).

```text
src/
├── index.ts                     # Application bootstrap
├── config.ts                    # Environment variable loading & defaults
├── environment.d.ts             # ProcessEnv TypeScript declarations
├── exceptions.ts                # UserError class
├── grpcService.ts               # gRPC client, ResponseCode enum, GrpcError
├── ctxHelpers.ts                # Telegraf context helpers
├── utils.ts                     # Date formatting/parsing, Markdown escaping, Winston logger
├── ai/
│   ├── index.ts                 # AI provider/model factory (swap point)
│   ├── extraction.ts            # Shared prompt, JSON parsing & catalog validation
│   ├── geminiExpenseExtractionService.ts   # Default: native audio + structured output
│   ├── openAiCompatibleExpenseExtractionService.ts
│   └── types.ts                 # AudioInput, ExpenseCatalog, ExtractedExpense, ExpenseExtractionService
├── audio/
│   ├── telegramAudio.ts         # Downloads Telegram voice notes/audio files
│   └── temporaryAudioStore.ts   # Ephemeral per-pod audio storage
├── kafka/
│   └── kafkaService.ts          # Kafka consumer & notification.new handler
├── postgres/
│   └── postgresService.ts       # PostgreSQL queries for users/notifications/catalog
└── telegram/
    ├── telegramService.ts       # Telegraf bot setup & message sending
    ├── messageHandlerService.ts # Handler dispatch, post-hooks & error handling
    └── handlers/
        ├── messageHandler.interface.ts  # Message context types & guards
        ├── expenseSummary.ts            # Shared expense confirmation message
        ├── cancelHandler.ts
        ├── audioExpenseHandler.ts
        ├── gastoHandler.ts
        ├── automatedExpenseHandler.ts
        └── defaultHandler.ts
```

### Build & Protobuf Codegen
- `prepare.sh` clones `crisszkutnik/k8s-cluster-apps` (`expenses-save-api-v1.3.0`) to copy `expenses-save-api/proto` into `./proto`.
- `pnpm build` runs `pnpm build:proto` (`proto-loader-gen-types` generating types into `src/proto`, which is gitignored and ignored by Biome) followed by `tsc` (emitting to `dist/`).
- Key scripts: `pnpm build`, `pnpm start`, `pnpm check` / `pnpm format` / `pnpm lint`, `pnpm clean` / `pnpm clean:all`, `pnpm docker`.

### Coding Conventions
- **Formatting**: Configured in `biome.json` — spaces for indentation, double quotes, automatic import organization, `noUnusedImports: "warn"`, `useLiteralKeys: "off"`.
- **Services & Logging**: Services use constructor-based dependency injection and `createLogger(ClassName.name)` for structured JSON logging.
- **Language**: Code, comments, and logs are in English; user-facing Telegram messages are in Spanish.
- **Dates & Markdown**: Dates are formatted in `America/Argentina/Buenos_Aires` (`YYYY-MM-DD`). `escapeMarkdownMessage()` in `src/utils.ts` escapes `-` and `.` for Telegram `MarkdownV2`.

## External Services & Databases

- **`expenses-save-api` (gRPC)**: Connected via insecure credentials (`credentials.createInsecure()`) at `EXPENSES_API_URL` using `./proto/Expense.proto` (`Expenses.AddExpense`). `GrpcService.trimRequestInfo()` trims all string fields in `expenseInfo` before sending.
- **PostgreSQL (`db-schema`)**: Connected via `postgres` at `DB_URL`. Queries:
  - `public.users` (startup connectivity check)
  - `public.telegram_user_info` (`user_id` UUID <-> `telegram_user_id` BIGINT)
  - `public.notifications` (pending automated expense notifications keyed by `(user_id, telegram_message_id)`)
  - `public.payment_method`, `public.category`, `public.subcategory` (user catalog used to constrain AI categorization)
- **AI provider (swappable via `AI_PROVIDER`)**: `src/ai/` selects the implementation in `createExpenseExtractionService()`.
  - `gemini` (default): calls the Gemini Interactions API (`POST https://generativelanguage.googleapis.com/v1beta/interactions`, header `x-goog-api-key`) with base64 audio, `response_format` JSON Schema (`response_format: { type: "text", mime_type: "application/json", schema }`), and `store: false`; reads the text from the last `model_output` step (or `output_text`). Uses the free-tier `gemini-3.5-flash-lite` by default.
  - `openai-compatible`: calls `${AI_BASE_URL}/audio/transcriptions` and `${AI_BASE_URL}/chat/completions` with `AI_API_KEY`.
- **Kafka**: Consumes `notification.new` via `kafkajs`. Local development stack (Zookeeper, Kafka, Kafka UI) is defined in `docker-compose.yaml`.
- **Telegram Bot API**: Long-polling via `telegraf` (`bot.launch()`).

## Deployment & Configuration

- **Docker (`Dockerfile`)**: Multi-stage `node:22.14-slim` build running `pnpm run build`, packaging `dist/`, `proto/`, and production `node_modules/`, and starting with `pnpm start` (`NODE_ENV=production`).
- **Kubernetes (`home-lab`)**: Deployed in namespace `default` as `telegram-bot-deployment` (`replicas: 1`, image `ghcr.io/crisszkutnik/telegram-bot`) with secrets synced from 1Password via `ExternalSecret`. Audio files are stored in an `emptyDir` volume (`sizeLimit: 50Mi`) mounted at `/tmp/telegram-bot-audio`.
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
| `AI_REQUEST_TIMEOUT_MS` | No | `60000` | Timeout for AI provider requests in ms |
| `AI_PROVIDER` | No | `"gemini"` | Provider: `gemini` or `openai-compatible` |
| `GEMINI_API_KEY` | Yes (for Gemini) | `""` | Google AI Studio / Gemini API key |
| `GEMINI_MODEL` | No | `"gemini-3.5-flash-lite"` | Gemini model used for audio expense extraction |
