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

    this.guardAutomatedExpenseReply(ctx);

    const chatId = ctx.message.chat.id;
    await ctx.telegram.sendChatAction(chatId, "typing");
    const typingInterval = setInterval(() => {
      void ctx.telegram.sendChatAction(chatId, "typing").catch(() => {});
    }, TYPING_ACTION_INTERVAL_MS);

    try {
      const telegramUserId = ctx.message.from.id;
      const userId =
        await this.postgresService.getUserFromTelegramUserId(telegramUserId);

      if (userId === undefined) {
        throw new Error(
          `Failed to find userId for related telegramUserId ${telegramUserId}`,
        );
      }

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

      const [downloadedAudio, catalog] = await Promise.all([
        downloadTelegramAudio(ctx.telegram, audioFile.fileId, audioFormat),
        this.postgresService.getExpenseCatalog(userId),
      ]);

      if (downloadedAudio.data.byteLength > maxAudioBytes) {
        throw new UserError(this.buildAudioTooLargeMessage(maxAudioBytes));
      }

      validateExpenseCatalog(catalog);

      const audioPath = await this.temporaryAudioStore.save(
        downloadedAudio.data,
        downloadedAudio.extension,
      );

      let expenseInfo: ExpenseInfo;

      try {
        const extractedExpense =
          await this.expenseExtractionService.extractExpense(
            {
              data: await this.temporaryAudioStore.read(audioPath),
              fileName: downloadedAudio.fileName,
              mimeType: downloadedAudio.mimeType,
            },
            catalog,
          );

        expenseInfo = { ...extractedExpense };
      } finally {
        await this.temporaryAudioStore.remove(audioPath);
      }

      const expenseRequest: NewExpenseRequest = {
        userId,
        expenseInfo,
      };

      await this.grpcService.addExpense(expenseRequest);

      return {
        message: buildExpenseSummary(expenseInfo),
        options: {
          isMarkdownV2: true,
          replyToMessage: ctx.message.message_id,
        },
      };
    } finally {
      clearInterval(typingInterval);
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
