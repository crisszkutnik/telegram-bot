import { validateExpenseCatalog } from "../../ai/extraction";
import type { ExpenseExtractionService } from "../../ai/types";
import { resolveAudioFormat } from "../../audio/mime";
import { downloadTelegramAudio } from "../../audio/telegramAudio";
import type { TemporaryAudioStore } from "../../audio/temporaryAudioStore";
import { UserError } from "../../exceptions";
import type { GrpcService } from "../../grpcService";
import { isAutomatedExpensePrompt } from "../../notifications";
import type { PostgresService } from "../../postgres/postgresService";
import type { ExpenseInfo } from "../../proto/proto/ExpenseInfo";
import type { NewExpenseRequest } from "../../proto/proto/NewExpenseRequest";
import { createLogger, serializeError } from "../../utils";
import type { ActiveChatInfo } from "../messageHandlerService";
import { buildExpenseSummary } from "./expenseSummary";
import {
  type AdvancedResponse,
  type MessageContext,
  type MessageHandler,
  isVoiceMessage,
  isVoiceOrAudioMessage,
} from "./messageHandler.interface";

const TYPING_ACTION_INTERVAL_MS = 4000;

export class AudioExpenseHandler implements MessageHandler {
  private readonly logger = createLogger(AudioExpenseHandler.name);

  constructor(
    private readonly grpcService: GrpcService,
    private readonly postgresService: PostgresService,
    private readonly expenseExtractionService: ExpenseExtractionService,
    private readonly temporaryAudioStore: TemporaryAudioStore,
  ) {}

  shouldHandle(
    ctx: MessageContext,
    _chatInfo: Map<number, ActiveChatInfo>,
  ): boolean {
    return isVoiceOrAudioMessage(ctx);
  }

  async handle(
    ctx: MessageContext,
    _chatInfo: Map<number, ActiveChatInfo>,
  ): Promise<AdvancedResponse> {
    if (!isVoiceOrAudioMessage(ctx)) {
      throw new Error("AudioExpenseHandler received a message without audio");
    }

    const startedAt = Date.now();
    const chatId = ctx.message.chat.id;
    const telegramUserId = ctx.message.from.id;
    let stage = "guard_reply";
    let userId: string | undefined;
    let typingInterval: ReturnType<typeof setInterval> | undefined;

    this.logger.info("Processing audio expense", {
      correlationId: ctx.correlationId,
      chatId,
      telegramUserId,
      messageId: ctx.message.message_id,
    });

    try {
      this.guardAutomatedExpenseReply(ctx);

      stage = "send_typing";
      await ctx.telegram.sendChatAction(chatId, "typing");
      typingInterval = setInterval(() => {
        void ctx.telegram.sendChatAction(chatId, "typing").catch(() => {});
      }, TYPING_ACTION_INTERVAL_MS);

      stage = "resolve_user";
      userId =
        await this.postgresService.getUserFromTelegramUserId(telegramUserId);

      if (userId === undefined) {
        throw new Error(
          `Failed to find userId for related telegramUserId ${telegramUserId}`,
        );
      }

      stage = "resolve_audio_format";
      const audioFile = isVoiceMessage(ctx)
        ? {
            fileId: ctx.message.voice.file_id,
            fileSize: ctx.message.voice.file_size,
            mimeType: ctx.message.voice.mime_type ?? "audio/ogg",
          }
        : {
            fileId: ctx.message.audio.file_id,
            fileSize: ctx.message.audio.file_size,
            mimeType: ctx.message.audio.mime_type,
          };

      const audioFormat = resolveAudioFormat(audioFile.mimeType ?? "");

      if (audioFormat === undefined) {
        throw new UserError(
          "El formato del audio no esta soportado. Por favor envia una nota de voz o un archivo de audio compatible",
        );
      }

      const maxAudioBytes = this.expenseExtractionService.maxAudioBytes;

      if (
        audioFile.fileSize !== undefined &&
        audioFile.fileSize > maxAudioBytes
      ) {
        throw new UserError(this.buildAudioTooLargeMessage(maxAudioBytes));
      }

      stage = "download_audio_and_catalog";
      const downloadStartedAt = Date.now();
      const [downloadedAudio, catalog] = await Promise.all([
        downloadTelegramAudio(ctx.telegram, audioFile.fileId, audioFormat),
        this.postgresService.getExpenseCatalog(userId),
      ]);

      this.logger.info("Audio downloaded and catalog loaded", {
        correlationId: ctx.correlationId,
        chatId,
        userId,
        bytes: downloadedAudio.data.byteLength,
        mimeType: downloadedAudio.mimeType,
        paymentMethods: catalog.paymentMethods.length,
        categories: catalog.categories.length,
        durationMs: Date.now() - downloadStartedAt,
      });

      if (downloadedAudio.data.byteLength > maxAudioBytes) {
        throw new UserError(this.buildAudioTooLargeMessage(maxAudioBytes));
      }

      stage = "validate_catalog";
      validateExpenseCatalog(catalog);

      stage = "save_temp_audio";
      const audioPath = await this.temporaryAudioStore.save(
        downloadedAudio.data,
        downloadedAudio.extension,
      );

      let expenseInfo: ExpenseInfo;

      try {
        stage = "extract_expense";
        const extractionStartedAt = Date.now();
        const extractedExpense =
          await this.expenseExtractionService.extractExpense(
            {
              data: await this.temporaryAudioStore.read(audioPath),
              fileName: downloadedAudio.fileName,
              mimeType: downloadedAudio.mimeType,
            },
            catalog,
          );

        this.logger.info("Audio expense extracted", {
          correlationId: ctx.correlationId,
          chatId,
          userId,
          provider: this.expenseExtractionService.constructor.name,
          durationMs: Date.now() - extractionStartedAt,
        });

        expenseInfo = { ...extractedExpense };
      } finally {
        try {
          await this.temporaryAudioStore.remove(audioPath);
        } catch (cleanupError: unknown) {
          this.logger.warn("Failed to remove temporary audio file", {
            correlationId: ctx.correlationId,
            chatId,
            audioPath,
            error: serializeError(cleanupError),
          });
        }
      }

      stage = "add_expense_grpc";
      const expenseRequest: NewExpenseRequest = {
        userId,
        expenseInfo,
      };

      await this.grpcService.addExpense(expenseRequest, {
        correlationId: ctx.correlationId,
        source: AudioExpenseHandler.name,
      });

      this.logger.info("Audio expense saved", {
        correlationId: ctx.correlationId,
        chatId,
        userId,
        durationMs: Date.now() - startedAt,
      });

      return {
        message: buildExpenseSummary(expenseInfo),
        options: {
          isMarkdownV2: true,
          replyToMessage: ctx.message.message_id,
        },
      };
    } catch (error: unknown) {
      this.logger.error("Audio expense processing failed", {
        stage,
        correlationId: ctx.correlationId,
        chatId,
        telegramUserId,
        userId,
        durationMs: Date.now() - startedAt,
        error: serializeError(error),
      });
      throw error;
    } finally {
      if (typingInterval !== undefined) {
        clearInterval(typingInterval);
      }
    }
  }

  private guardAutomatedExpenseReply(ctx: MessageContext) {
    const repliedMessage = ctx.message.reply_to_message;

    if (
      repliedMessage !== undefined &&
      "text" in repliedMessage &&
      repliedMessage.text !== undefined &&
      isAutomatedExpensePrompt(repliedMessage.text)
    ) {
      throw new UserError(
        "Para confirmar esta notificacion, responde con texto indicando la categoria y la subcategoria",
      );
    }
  }

  private buildAudioTooLargeMessage(maxAudioBytes: number): string {
    const maxAudioMiB = Math.floor(maxAudioBytes / (1024 * 1024));

    return `El audio supera el limite de ${maxAudioMiB} MB. Por favor envia un audio mas corto`;
  }
}
