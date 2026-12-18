import type { ActiveChatInfo } from "../messageHandlerService";
import {
  type MessageContext,
  type MessageHandler,
  assertTextMessage,
  isTextMessage,
} from "./messageHandler.interface";

export class CancelHandler implements MessageHandler {
  shouldHandle(
    ctx: MessageContext,
    _chatInfo: Map<number, ActiveChatInfo>,
  ): boolean {
    return isTextMessage(ctx) && ctx.message.text.toLowerCase() === "cancelar";
  }

  async handle(
    ctx: MessageContext,
    chatInfo: Map<number, ActiveChatInfo>,
  ): Promise<string> {
    assertTextMessage(ctx);

    chatInfo.delete(ctx.message.chat.id);

    return "Cancelado exitosamente";
  }
}
