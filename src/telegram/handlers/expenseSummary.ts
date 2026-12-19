import type { ExpenseInfo } from "../../proto/proto/ExpenseInfo";
import { escapeMarkdownV2 } from "../../utils";

export function buildExpenseSummary(
  expenseInfo: ExpenseInfo,
  title = "Se registro exitosamente el siguiente gasto",
): string {
  return `${escapeMarkdownV2(title)}
      
      \\- *__Nombre:__* ${escapeMarkdownV2(expenseInfo.name)}
      \\- *__Metodo de pago:__* ${escapeMarkdownV2(expenseInfo.paymentMethodName)}
      \\- *__Moneda:__* ${escapeMarkdownV2(expenseInfo.currency)}
      \\- *__Monto:__* ${escapeMarkdownV2(expenseInfo.amount)}
      \\- *__Categoria:__* ${escapeMarkdownV2(expenseInfo.categoryName)}
      \\- *__Subcategoria:__* ${escapeMarkdownV2(expenseInfo.subcategoryName)}
      \\- *__Fecha:__* ${escapeMarkdownV2(expenseInfo.date)}
      `;
}
