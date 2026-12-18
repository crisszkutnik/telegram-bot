export const AUTOMATED_EXPENSE_PROMPT_PREFIX =
  "Detectamos el siguiente gasto en la aplicacion";

export function isAutomatedExpensePrompt(text: string): boolean {
  return text.startsWith(AUTOMATED_EXPENSE_PROMPT_PREFIX);
}
