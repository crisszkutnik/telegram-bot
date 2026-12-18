import type { ExpenseExtractionService } from "../../ai/types";
import { downloadTelegramAudio } from "../../audio/telegramAudio";
import type { TemporaryAudioStore } from "../../audio/temporaryAudioStore";
import { UserError } from "../../exceptions";
import type { GrpcService } from "../../grpcService";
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

const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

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

    const chatId = ctx.message.chat.id;
    await ctx.telegram.sendChatAction(chatId, "typing");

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
          mimeType: ctx.message.audio.mime_type ?? "audio/mpeg",
        };

    if (
      audioFile.fileSize !== undefined &&
      audioFile.fileSize > MAX_AUDIO_BYTES
    ) {
      throw new UserError(
        "El audio supera el limite de 20 MB. Por favor envia un audio mas corto",
      );
    }

    const [downloadedAudio, catalog] = await Promise.all([
      downloadTelegramAudio(ctx.telegram, audioFile.fileId, audioFile.mimeType),
      this.postgresService.getExpenseCatalog(userId),
    ]);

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

      expenseInfo = { ...extractedExpense } as ExpenseInfo;
    } finally {
      await this.temporaryAudioStore.remove(audioPath);
    }

    const expenseRequest = {
      userId,
      expenseInfo,
    } as NewExpenseRequest;

    await this.grpcService.addExpense(expenseRequest);

    return {
      message: buildExpenseSummary(expenseInfo),
      options: {
        isMarkdown: true,
        replyToMessage: ctx.message.message_id,
      },
    };
  }
}
