import { repliedMessageSenderIsBot } from "../../ctxHelpers";
import { UserError } from "../../exceptions";
import type { GrpcService } from "../../grpcService";
import { isAutomatedExpensePrompt } from "../../notifications";
import type {
  Notification,
  PostgresService,
} from "../../postgres/postgresService";
import type { ExpenseInfo } from "../../proto/proto/ExpenseInfo";
import type { NewExpenseRequest } from "../../proto/proto/NewExpenseRequest";
import { formatDate, isValidDate, parseDate } from "../../utils";
import type { ActiveChatInfo } from "../messageHandlerService";
import { buildExpenseSummary } from "./expenseSummary";
import type {
  AdvancedResponse,
  MessageContext,
  MessageHandler,
} from "./messageHandler.interface";
import { assertTextMessage, isTextMessage } from "./messageHandler.interface";

/*

Detectamos el siguiente gasto en la aplicacion *Banco Galicia*

Nombre: Vendor
Medio de pago: Payment Method
Moneda: Currency
Monto: Amount
Fecha: Date

Valid user inputs:

Category

Category
Subcategory


"""
Category
Subcategory

Modified field: somefield
"""

*/

export class AutomatedExpenseHandler implements MessageHandler {
  constructor(
    private readonly grpcService: GrpcService,
    private readonly postgresService: PostgresService,
  ) {}

  shouldHandle(ctx: MessageContext, _: Map<number, ActiveChatInfo>): boolean {
    if (
      !isTextMessage(ctx) ||
      !ctx.message.reply_to_message ||
      !("text" in ctx.message.reply_to_message)
    ) {
      return false;
    }

    const oldMessageText = ctx.message.reply_to_message.text;

    // Maybe try to validate message with the 'notifications' table
    // since we have the message ID there?

    return (
      !repliedMessageSenderIsBot(ctx) &&
      oldMessageText !== undefined &&
      isAutomatedExpensePrompt(oldMessageText)
    );
  }

  async handle(
    ctx: MessageContext,
    _: Map<number, ActiveChatInfo>,
  ): Promise<AdvancedResponse> {
    assertTextMessage(ctx);

    const oldMessage = ctx.message.reply_to_message;

    if (
      oldMessage === undefined ||
      !("text" in oldMessage) ||
      oldMessage.text === undefined
    ) {
      throw new Error("Expected a reply to an automated expense notification");
    }

    const oldMessageId = oldMessage.message_id;
    const telegramUserId = ctx.message.from.id;

    const userId =
      await this.postgresService.getUserFromTelegramUserId(telegramUserId);

    if (userId === undefined) {
      throw new Error(
        `Failed to find userId for related telegramUserId ${userId}`,
      );
    }

    const notification = await this.postgresService.getNotification(
      userId,
      oldMessageId,
    );

    if (notification === undefined) {
      throw new Error(
        `Failed to find related notification for (userId, telegramMessageId) = (${userId}, ${telegramUserId})`,
      );
    }

    const expenseInfo = this.processMessageText(ctx.message.text, notification);

    const expenseRequest: NewExpenseRequest = {
      userId,
      expenseInfo,
    };

    await this.grpcService.addExpense(expenseRequest, {
      correlationId: ctx.correlationId,
      source: AutomatedExpenseHandler.name,
    });

    const message = buildExpenseSummary(
      expenseInfo,
      "Se guardo exitosamente el siguiente gasto",
    );

    return {
      message,
      options: {
        isMarkdownV2: true,
        replyToMessage: ctx.message.message_id,
      },
      postMessageHandle: async () => {
        await this.postgresService.deleteNotification(
          notification.user_id,
          notification.telegram_message_id,
        );
      },
    };
  }

  private processMessageText(
    msgText: string,
    notification: Notification,
  ): ExpenseInfo {
    const parts = msgText.split("\n");

    const category = parts[0];

    const hasSubcategory = parts[1] !== "";
    const subcategory = hasSubcategory ? parts[1] : "";

    const firstOverrideIdx = hasSubcategory ? 3 : 2;

    const overrideFields = this.getOverrideFields(firstOverrideIdx, parts);

    const formattedDate = this.getFormattedDate(
      overrideFields["Fecha"],
      notification.timestamp,
    );

    return {
      name: overrideFields["Nombre"] || notification.vendor,
      paymentMethodName:
        overrideFields["Metodo de pago"] || notification.payment_method,
      currency: overrideFields["Moneda"] || "ARS",
      amount: Number(overrideFields["Monto"]) || notification.amount,
      categoryName: category,
      subcategoryName: subcategory,
      date: formattedDate,
    };
  }

  private getFormattedDate(
    overridedDate: string | undefined,
    notificationTimestamp: Date,
  ) {
    const date =
      overridedDate !== undefined && overridedDate !== ""
        ? parseDate(overridedDate)
        : notificationTimestamp;

    if (!isValidDate(date)) {
      throw new UserError(`La fecha '${date}' no es una fecha valida`);
    }

    return formatDate(date);
  }

  private getOverrideFields(firstOverrideIdx: number, parts: string[]) {
    const overrideFields: Record<string, string> = {};

    for (let i = firstOverrideIdx; i < parts.length; i++) {
      if (parts[i] === undefined) {
        break;
      }

      const line = parts[i];
      const separatorIndex = line.indexOf(":");

      if (separatorIndex === -1) {
        continue;
      }

      const fieldName = line.slice(0, separatorIndex).trim();
      const fieldValue = line.slice(separatorIndex + 1).trim();

      overrideFields[fieldName] = fieldValue;
    }

    return overrideFields;
  }
}
