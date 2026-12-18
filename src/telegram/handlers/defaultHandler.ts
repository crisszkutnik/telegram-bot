import type { ActiveChatInfo } from "../messageHandlerService";
import type {
  MessageContext,
  MessageHandler,
} from "./messageHandler.interface";

export class DefaultHandler implements MessageHandler {
  shouldHandle(
    _ctx: MessageContext,
    _chatInfo: Map<number, ActiveChatInfo>,
  ): boolean {
    return true;
  }

  async handle(
    _ctx: MessageContext,
    _chatInfo: Map<number, ActiveChatInfo>,
  ): Promise<string> {
    return "Hola!";
  }
}
