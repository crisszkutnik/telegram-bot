import { escapeMarkdownV2 } from "./utils";

export const AUTOMATED_EXPENSE_PROMPT_PREFIX =
  "Detectamos el siguiente gasto en la aplicacion";

export function isAutomatedExpensePrompt(text: string): boolean {
  return text.startsWith(AUTOMATED_EXPENSE_PROMPT_PREFIX);
}

export interface AutomatedExpensePromptInfo {
  app: string;
  vendor: string;
  paymentMethod: string;
  amount: number;
  date: string;
}

export function buildAutomatedExpensePrompt(
  info: AutomatedExpensePromptInfo,
): string {
  return [
    `${AUTOMATED_EXPENSE_PROMPT_PREFIX} *${escapeMarkdownV2(info.app)}*`,
    "",
    `\\- *__Nombre:__* ${escapeMarkdownV2(info.vendor)}`,
    `\\- *__Metodo de pago:__* ${escapeMarkdownV2(info.paymentMethod)}`,
    "\\- *__Moneda:__* ARS",
    `\\- *__Monto:__* ${escapeMarkdownV2(info.amount)}`,
    `\\- *__Fecha:__* ${escapeMarkdownV2(info.date)}`,
  ].join("\n");
}
