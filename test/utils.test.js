const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildAutomatedExpensePrompt,
  isAutomatedExpensePrompt,
} = require("../dist/notifications");
const {
  buildExpenseSummary,
} = require("../dist/telegram/handlers/expenseSummary");
const { escapeMarkdownV2, serializeError } = require("../dist/utils");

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

  assert.match(summary, /\\- \*__Nombre:__\* Cafe\\_Bar/);
  assert.match(summary, /\\- \*__Metodo de pago:__\* VISA \\\(Galicia\\\)/);
  assert.match(summary, /\\- \*__Moneda:__\* ARS/);
  assert.match(summary, /\\- \*__Monto:__\* 1234\\.5/);
  assert.match(summary, /\\- \*__Subcategoria:__\* Cafes \\- Bares/);
  assert.match(summary, /\\- \*__Fecha:__\* 2026\\-12\\-18/);
  assert.equal((summary.match(/(?<!\\)\- /g) || []).length, 0);
});

test("buildAutomatedExpensePrompt escapes MarkdownV2 markers and values", () => {
  const prompt = buildAutomatedExpensePrompt({
    app: "Banco Galicia",
    vendor: "Cafe_Bar",
    paymentMethod: "VISA (Galicia)",
    amount: 1234.5,
    date: "2026-12-18",
  });

  assert.ok(
    prompt.startsWith(
      "Detectamos el siguiente gasto en la aplicacion *Banco Galicia*",
    ),
  );
  assert.match(prompt, /\\- \*__Nombre:__\* Cafe\\_Bar/);
  assert.match(prompt, /\\- \*__Metodo de pago:__\* VISA \\\(Galicia\\\)/);
  assert.match(prompt, /\\- \*__Moneda:__\* ARS/);
  assert.match(prompt, /\\- \*__Monto:__\* 1234\\.5/);
  assert.match(prompt, /\\- \*__Fecha:__\* 2026\\-12\\-18/);
  assert.equal((prompt.match(/(?<!\\)\- /g) || []).length, 0);
});

test("serializeError preserves debugging fields from Error objects", () => {
  const error = Object.assign(new Error("connection reset"), {
    code: 14,
    details: "read ECONNRESET",
    metadata: { key: "value" },
  });

  const serialized = serializeError(error);

  assert.equal(serialized.name, "Error");
  assert.equal(serialized.message, "connection reset");
  assert.equal(serialized.code, 14);
  assert.equal(serialized.details, "read ECONNRESET");
  assert.deepEqual(serialized.metadata, { key: "value" });
  assert.equal(typeof serialized.stack, "string");
  assert.deepEqual(serializeError("plain failure"), {
    message: "plain failure",
  });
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
