import { UserError } from "../exceptions";
import { GrpcError } from "../grpcService";
import { createLogger } from "../utils";
import type {
  AdvancedResponse,
  MessageContext,
  MessageHandler,
} from "./handlers/messageHandler.interface";
import { describeMessage } from "./handlers/messageHandler.interface";
import type { TelegramService } from "./telegramService";

export enum ChatStatus {
  SPENDING = "SPENDING",
}

export interface ActiveChatInfo<T = unknown> {
  status: ChatStatus;
  createdAt: number;
  lastMessageAt: number;
  data: T;
}

type ChatId = number;
const chatStatus = new Map<ChatId, ActiveChatInfo>();

export class MessageHandlerService {
  private readonly logger = createLogger(MessageHandlerService.name);

  constructor(
    private readonly telegramService: TelegramService,
    private readonly handlers: MessageHandler[],
  ) {}

  async handleMessage(ctx: MessageContext) {
    const handler = this.handlers.find((h) => h.shouldHandle(ctx, chatStatus));

    if (!handler) {
      return;
    }

    this.logger.info(`Message will be handled by ${handler.constructor.name}`, {
      correlationId: ctx.correlationId,
    });

    try {
      const response = await handler.handle(ctx, chatStatus);

      const chatId = ctx.message.chat.id;

      const isAdvancedResponse = typeof response !== "string";

      const message = isAdvancedResponse ? response.message : response;
      const options = isAdvancedResponse ? response.options || {} : {};

      await this.telegramService.sendMessage(chatId, message, options);

      if (isAdvancedResponse) {
        await this.runPostMessageHandler(ctx, response);
      }
    } catch (e: unknown) {
      await this.handleError(ctx, e as Error);
    }
  }

  private async runPostMessageHandler(
    ctx: MessageContext,
    response: AdvancedResponse,
  ) {
    try {
      if (response.postMessageHandle) {
        await response.postMessageHandle();
      }
    } catch (e: unknown) {
      this.logger.error({
        message: e,
        correlationId: ctx.correlationId,
        originalMessage: describeMessage(ctx),
      });
    }
  }

  private async handleError(ctx: MessageContext, e: Error) {
    if (e instanceof UserError) {
      await ctx.telegram.sendMessage(ctx.message.chat.id, e.message);
      return;
    }

    if (e instanceof GrpcError) {
      await this.handleGrpcError(ctx, e);
      return;
    }

    await ctx.telegram.sendMessage(
      ctx.message.chat.id,
      "Ocurrio un error. Por favor vuelve a intentar",
    );
    chatStatus.delete(ctx.message.chat.id);

    this.logger.error({
      message: e,
      correlationId: ctx.correlationId,
      originalMessage: describeMessage(ctx),
    });
  }

  private async handleGrpcError(ctx: MessageContext, e: GrpcError) {
    await ctx.telegram.sendMessage(ctx.message.chat.id, e.getUserMessage());
  }
}
