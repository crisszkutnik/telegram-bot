import { randomUUID } from "node:crypto";
import { Telegraf } from "telegraf";
import type { ExtraReplyMessage } from "telegraf/typings/telegram-types";
import type { ExpenseExtractionService } from "../ai/types";
import { TemporaryAudioStore } from "../audio/temporaryAudioStore";
import { TELEGRAM_BOT_TOKEN } from "../config";
import type { GrpcService } from "../grpcService";
import type { PostgresService } from "../postgres/postgresService";
import { createLogger, escapeMarkdownMessage } from "../utils";
import { AudioExpenseHandler } from "./handlers/audioExpenseHandler";
import { AutomatedExpenseHandler } from "./handlers/automatedExpenseHandler";
import { CancelHandler } from "./handlers/cancelHandler";
import { DefaultHandler } from "./handlers/defaultHandler";
import { GastoHandler } from "./handlers/gastoHandler";
import type { ResponseOptions } from "./handlers/messageHandler.interface";
import {
  type MessageContext,
  describeMessage,
  isTextMessage,
  isVoiceOrAudioMessage,
} from "./handlers/messageHandler.interface";
import { MessageHandlerService } from "./messageHandlerService";

export class TelegramService {
  readonly bot: Telegraf;
  private readonly logger = createLogger(TelegramService.name);
  private readonly messageHandlerService;

  constructor(
    private readonly grpcService: GrpcService,
    private readonly postgresService: PostgresService,
    expenseExtractionService: ExpenseExtractionService,
  ) {
    this.bot = new Telegraf(TELEGRAM_BOT_TOKEN);

    this.messageHandlerService = new MessageHandlerService(this, [
      new CancelHandler(),
      new AudioExpenseHandler(
        this.grpcService,
        this.postgresService,
        expenseExtractionService,
        new TemporaryAudioStore(),
      ),
      new GastoHandler(this.grpcService, this.postgresService),
      new AutomatedExpenseHandler(this.grpcService, this.postgresService),
      new DefaultHandler(),
    ]);

    this.bot.on("message", async (ctx) => {
      if (!("message" in ctx)) {
        return;
      }

      const messageContext = ctx as MessageContext;

      if (
        !isTextMessage(messageContext) &&
        !isVoiceOrAudioMessage(messageContext)
      ) {
        return;
      }

      messageContext.correlationId = randomUUID();

      this.logger.info("Message received", {
        messageContent: describeMessage(messageContext),
        chatId: messageContext.message.chat.id,
        correlationId: messageContext.correlationId,
      });

      this.messageHandlerService.handleMessage(messageContext);
    });
  }

  async launch() {
    this.logger.info("Launching bot");
    await this.bot.launch();
  }

  async sendMessage(
    chatId: string | number,
    msg: string,
    options?: ResponseOptions,
  ) {
    const finalMsg = options?.isMarkdown ? escapeMarkdownMessage(msg) : msg;

    const opts: ExtraReplyMessage = {};

    if (options?.isMarkdown) {
      opts.parse_mode = "MarkdownV2";
    }

    if (options?.replyToMessage !== undefined) {
      opts.reply_parameters = {
        message_id: options.replyToMessage,
      };
    }

    return await this.bot.telegram.sendMessage(chatId, finalMsg, opts);
  }
}
