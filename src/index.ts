import { createExpenseExtractionService } from "./ai";
import { TemporaryAudioStore } from "./audio/temporaryAudioStore";
import { GrpcService } from "./grpcService";
import { KafkaService } from "./kafka/kafkaService";
import { PostgresService } from "./postgres/postgresService";
import { AudioExpenseHandler } from "./telegram/handlers/audioExpenseHandler";
import { AutomatedExpenseHandler } from "./telegram/handlers/automatedExpenseHandler";
import { CancelHandler } from "./telegram/handlers/cancelHandler";
import { DefaultHandler } from "./telegram/handlers/defaultHandler";
import { GastoHandler } from "./telegram/handlers/gastoHandler";
import { TelegramService } from "./telegram/telegramService";
import { createLogger, serializeError } from "./utils";

const logger = createLogger("Index");

async function main() {
  const grpcService = new GrpcService();
  await grpcService.init();

  const postgresService = new PostgresService();

  await postgresService.init();

  const expenseExtractionService = createExpenseExtractionService();
  const temporaryAudioStore = new TemporaryAudioStore();

  await temporaryAudioStore.cleanup();

  const telegramService = new TelegramService([
    new CancelHandler(),
    new AudioExpenseHandler(
      grpcService,
      postgresService,
      expenseExtractionService,
      temporaryAudioStore,
    ),
    new GastoHandler(grpcService, postgresService),
    new AutomatedExpenseHandler(grpcService, postgresService),
    new DefaultHandler(),
  ]);

  const kafkaService = new KafkaService(postgresService, telegramService);

  await Promise.all([telegramService.launch(), kafkaService.init()]);
}

main().catch((error: unknown) => {
  logger.error("Application startup or runtime failed", {
    error: serializeError(error),
  });
  process.exit(1);
});
