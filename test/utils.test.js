const assert = require("node:assert/strict");
const test = require("node:test");
const { isAutomatedExpensePrompt } = require("../dist/notifications");
const {
  buildExpenseSummary,
} = require("../dist/telegram/handlers/expenseSummary");
const { escapeMarkdownV2 } = require("../dist/utils");

test("escapeMarkdownV2 escapes all Telegram MarkdownV2 special characters", () => {
  assert.equal(
    escapeMarkdownV2("a_b*c[d]e(f)g~h`i>j#k+l-m=n|o{p}q.r!s\\t"),
    "a\\_b\\*c\\[d\\]e\\(f\\)g\\~h\\`i\\>j\\#k\\+l\\-m\\=n\\|o\\{p\\}q\\.r\\!s\\\\t",
  );
  assert.equal(escapeMarkdownV2(123.45), "123\\.45");
  assert.equal(escapeMarkdownV2(undefined), "");
});

test("buildExpenseSummary escapes values while preserving formatting", () => {
  const summary = buildExpenseSummary({
    name: "Cafe_Bar",
    paymentMethodName: "VISA (Galicia)",
    currency: "ARS",
    amount: 1234.5,
    categoryName: "Comida",
    subcategoryName: "Cafes - Bares",
    date: "2026-12-18",
  });

  assert.match(summary, /- \*__Nombre:__\* Cafe\\_Bar/);
  assert.match(summary, /- \*__Metodo de pago:__\* VISA \\\(Galicia\\\)/);
  assert.match(summary, /- \*__Monto:__\* 1234\\.5/);
  assert.match(summary, /- \*__Subcategoria:__\* Cafes \\- Bares/);
  assert.match(summary, /- \*__Fecha:__\* 2026\\-12\\-18/);
});

test("isAutomatedExpensePrompt matches only messages starting with the prompt", () => {
  assert.equal(
    isAutomatedExpensePrompt(
      "Detectamos el siguiente gasto en la aplicacion *Banco Galicia*",
    ),
    true,
  );
  assert.equal(
    isAutomatedExpensePrompt(
      "\n    Detectamos el siguiente gasto en la aplicacion *Banco Galicia*",
    ),
    false,
  );
});
