const assert = require("node:assert/strict");
const test = require("node:test");
const {
  parseExtractionJson,
  validateExpenseCatalog,
  validateExtractedExpense,
} = require("../dist/ai/extraction");
const { UserError } = require("../dist/exceptions");

const catalog = {
  paymentMethods: ["Efectivo", "VISA Galicia"],
  categories: [
    { name: "Comida", subcategories: ["Cafeterias", "Restaurantes"] },
    { name: "Transporte", subcategories: [] },
  ],
};

const rawExpense = {
  name: "Cafe con leche",
  amount: 1234.567,
  currency: "ars",
  paymentMethodName: "efectivo",
  categoryName: "comida",
  subcategoryName: "cafeterias",
  date: "2020-01-02",
};

test("validateExpenseCatalog rejects empty catalog entries", () => {
  assert.throws(
    () => validateExpenseCatalog({ paymentMethods: [], categories: [] }),
    UserError,
  );
  assert.throws(
    () =>
      validateExpenseCatalog({
        paymentMethods: ["Efectivo"],
        categories: [],
      }),
    UserError,
  );
});

test("validateExtractedExpense normalizes case, amounts and defaults", () => {
  assert.deepEqual(validateExtractedExpense(rawExpense, catalog), {
    name: "Cafe con leche",
    amount: 1234.57,
    currency: "ARS",
    paymentMethodName: "Efectivo",
    categoryName: "Comida",
    subcategoryName: "Cafeterias",
    date: "2020-01-02",
  });
});

test("validateExtractedExpense defaults currency and rejects invalid values", () => {
  const withoutCurrency = {
    ...rawExpense,
    currency: undefined,
    subcategoryName: "Unspecified",
  };

  const validated = validateExtractedExpense(withoutCurrency, catalog);
  assert.equal(validated.currency, "ARS");
  assert.equal(validated.subcategoryName, undefined);

  assert.throws(
    () => validateExtractedExpense({ ...rawExpense, amount: 0 }, catalog),
    UserError,
  );
  assert.throws(
    () => validateExtractedExpense({ ...rawExpense, currency: "EUR" }, catalog),
    UserError,
  );
  assert.throws(
    () =>
      validateExtractedExpense({ ...rawExpense, date: "2999-01-01" }, catalog),
    UserError,
  );
  assert.throws(
    () =>
      validateExtractedExpense(
        { ...rawExpense, paymentMethodName: "Cheque" },
        catalog,
      ),
    UserError,
  );
  assert.throws(
    () =>
      validateExtractedExpense(
        { ...rawExpense, categoryName: "Unspecified" },
        catalog,
      ),
    UserError,
  );
});

test("parseExtractionJson strips markdown fences and rejects invalid JSON", () => {
  const logger = {
    errors: [],
    error(message, meta) {
      this.errors.push({ message, meta });
    },
  };

  const parsed = parseExtractionJson('```json\n{"name":"Test"}\n```', logger);
  assert.deepEqual(parsed, { name: "Test" });

  assert.throws(
    () => parseExtractionJson('{"name":"secret"', logger),
    UserError,
  );
  assert.equal(logger.errors.length, 1);
  assert.equal(logger.errors[0].meta.contentLength, 16);
  assert.equal(JSON.stringify(logger.errors[0]).includes("secret"), false);
});
