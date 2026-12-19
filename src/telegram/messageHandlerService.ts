import { UserError } from "../exceptions";
import { GrpcError } from "../grpcService";
import { createLogger, serializeError } from "../utils";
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
    const startedAt = Date.now();
    const handler = this.handlers.find((h) => h.shouldHandle(ctx, chatStatus));

    if (!handler) {
      return;
    }

    const handlerName = handler.constructor.name;

    this.logger.info(`Message will be handled by ${handlerName}`, {
      correlationId: ctx.correlationId,
      chatId: ctx.message.chat.id,
      handler: handlerName,
    });

    let response: Awaited<ReturnType<MessageHandler["handle"]>>;

    try {
      response = await handler.handle(ctx, chatStatus);
    } catch (error: unknown) {
      await this.handleError(ctx, handlerName, error, startedAt);
      return;
    }

    const chatId = ctx.message.chat.id;
    const advancedResponse =
      typeof response === "string" ? undefined : response;
    const message = typeof response === "string" ? response : response.message;
    const options =
      typeof response === "string" ? {} : (response.options ?? {});

    try {
      await this.telegramService.sendMessage(chatId, message, options);
    } catch (error: unknown) {
      this.logger.error("Failed to send handler response to Telegram", {
        handler: handlerName,
        correlationId: ctx.correlationId,
        chatId,
        durationMs: Date.now() - startedAt,
        handlerSucceeded: true,
        originalMessage: describeMessage(ctx),
        error: serializeError(error),
      });
      return;
    }

    if (advancedResponse) {
      await this.runPostMessageHandler(ctx, advancedResponse, handlerName);
    }

    this.logger.info("Message handled successfully", {
      correlationId: ctx.correlationId,
      chatId,
      handler: handlerName,
      durationMs: Date.now() - startedAt,
    });
  }

  private async runPostMessageHandler(
    ctx: MessageContext,
    response: AdvancedResponse,
    handlerName: string,
  ) {
    try {
      if (response.postMessageHandle) {
        await response.postMessageHandle();
      }
    } catch (error: unknown) {
      this.logger.error("Post-message hook failed", {
        handler: handlerName,
        correlationId: ctx.correlationId,
        chatId: ctx.message.chat.id,
        originalMessage: describeMessage(ctx),
        error: serializeError(error),
      });
    }
  }

  private async handleError(
    ctx: MessageContext,
    handlerName: string,
    error: unknown,
    startedAt: number,
  ) {
    const chatId = ctx.message.chat.id;
    const logContext = {
      handler: handlerName,
      correlationId: ctx.correlationId,
      chatId,
      durationMs: Date.now() - startedAt,
      originalMessage: describeMessage(ctx),
      error: serializeError(error),
    };

    let userMessage = "Ocurrio un error. Por favor vuelve a intentar";

    if (error instanceof UserError) {
      userMessage = error.message;
      this.logger.warn("Handler failed with user-facing error", {
        ...logContext,
        userMessage,
      });
    } else if (error instanceof GrpcError) {
      userMessage = error.getUserMessage();
      this.logger.warn("gRPC expense was rejected", {
        ...logContext,
        grpcResponseCode: error.code,
        userId: error.expenseRequest.userId,
        userMessage,
      });
    } else {
      chatStatus.delete(chatId);
      this.logger.error("Unhandled handler error", logContext);
    }

    try {
      await ctx.telegram.sendMessage(chatId, userMessage);
    } catch (sendError: unknown) {
      this.logger.error("Failed to send error message to Telegram", {
        ...logContext,
        userMessage,
        sendError: serializeError(sendError),
      });
    }
  }
}
