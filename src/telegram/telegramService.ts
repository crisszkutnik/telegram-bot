import { randomUUID } from "node:crypto";
import { Telegraf } from "telegraf";
import type { ExtraReplyMessage } from "telegraf/typings/telegram-types";
import { TELEGRAM_BOT_TOKEN } from "../config";
import { createLogger, serializeError } from "../utils";
import type { ResponseOptions } from "./handlers/messageHandler.interface";
import {
  type MessageContext,
  type MessageHandler,
  describeMessage,
  isTextMessage,
  isVoiceOrAudioMessage,
} from "./handlers/messageHandler.interface";
import { MessageHandlerService } from "./messageHandlerService";

export class TelegramService {
  readonly bot: Telegraf;
  private readonly logger = createLogger(TelegramService.name);
  private readonly messageHandlerService: MessageHandlerService;

  constructor(
    handlers: MessageHandler[],
    bot = new Telegraf(TELEGRAM_BOT_TOKEN),
  ) {
    this.bot = bot;
    this.messageHandlerService = new MessageHandlerService(this, handlers);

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

      void this.messageHandlerService
        .handleMessage(messageContext)
        .catch((error: unknown) => {
          this.logger.error("Unhandled error while dispatching message", {
            correlationId: messageContext.correlationId,
            chatId: messageContext.message.chat.id,
            error: serializeError(error),
          });
        });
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
    const opts: ExtraReplyMessage = {};

    if (options?.isMarkdownV2) {
      opts.parse_mode = "MarkdownV2";
    }

    if (options?.replyToMessage !== undefined) {
      opts.reply_parameters = {
        message_id: options.replyToMessage,
      };
    }

    return await this.bot.telegram.sendMessage(chatId, msg, opts);
  }
}
