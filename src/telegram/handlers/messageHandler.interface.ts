import type { Context, NarrowedContext } from "telegraf";
import type { Message, Update } from "telegraf/typings/core/types/typegram";
import type { ActiveChatInfo } from "../messageHandlerService";

type SupportedMessage =
  | Message.TextMessage
  | Message.VoiceMessage
  | Message.AudioMessage;

export type MessageContext = NarrowedContext<
  Context<Update>,
  Update.MessageUpdate<SupportedMessage>
> & { correlationId: string };

export type TextMessageContext = MessageContext & {
  message: Message.TextMessage;
};

export type VoiceMessageContext = MessageContext & {
  message: Message.VoiceMessage;
};

export type AudioMessageContext = MessageContext & {
  message: Message.AudioMessage;
};

export function isTextMessage(ctx: MessageContext): ctx is TextMessageContext {
  return "text" in ctx.message;
}

export function isVoiceMessage(
  ctx: MessageContext,
): ctx is VoiceMessageContext {
  return "voice" in ctx.message;
}

export function isAudioMessage(
  ctx: MessageContext,
): ctx is AudioMessageContext {
  return "audio" in ctx.message;
}

export function isVoiceOrAudioMessage(
  ctx: MessageContext,
): ctx is VoiceMessageContext | AudioMessageContext {
  return isVoiceMessage(ctx) || isAudioMessage(ctx);
}

export function assertTextMessage(
  ctx: MessageContext,
): asserts ctx is TextMessageContext {
  if (!isTextMessage(ctx)) {
    throw new Error("Expected a text message");
  }
}

export function describeMessage(ctx: MessageContext): string {
  if (isTextMessage(ctx)) {
    return ctx.message.text;
  }

  if (isVoiceMessage(ctx)) {
    return `[voice note, ${ctx.message.voice.duration}s]`;
  }

  if (isAudioMessage(ctx)) {
    return `[audio, ${ctx.message.audio.duration}s]`;
  }

  return "[unsupported message]";
}

export interface ResponseOptions {
  isMarkdownV2?: boolean;
  replyToMessage?: number;
}

export interface AdvancedResponse {
  message: string;
  options?: ResponseOptions;
  postMessageHandle?: (() => void) | (() => Promise<void>);
}

export interface MessageHandler {
  shouldHandle(
    ctx: MessageContext,
    chatInfo: Map<number, ActiveChatInfo>,
  ): boolean;
  handle(
    ctx: MessageContext,
    chatInfo: Map<number, ActiveChatInfo>,
  ): Promise<AdvancedResponse | string>;
}
