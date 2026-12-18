import type { ExpenseInfo } from "../../proto/proto/ExpenseInfo";

export function buildExpenseSummary(expenseInfo: ExpenseInfo): string {
  return `Se registro exitosamente el siguiente gasto
      
      - *__Nombre:__* ${expenseInfo.name}
      - *__Metodo de pago:__* ${expenseInfo.paymentMethodName}
      - *__Moneda:__* ${expenseInfo.currency}
      - *__Monto:__* ${expenseInfo.amount}
      - *__Categoria:__* ${expenseInfo.categoryName}
      - *__Subcategoria:__* ${expenseInfo.subcategoryName || ""}
      - *__Fecha:__* ${expenseInfo.date}
      `;
}
