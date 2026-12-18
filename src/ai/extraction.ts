import type { Logger } from "winston";
import { UserError } from "../exceptions";
import { formatDate, isValidDate, parseDate } from "../utils";
import type {
  CategoryCatalogEntry,
  ExpenseCatalog,
  ExtractedExpense,
} from "./types";

export interface RawExtraction {
  name?: unknown;
  amount?: unknown;
  currency?: unknown;
  paymentMethodName?: unknown;
  categoryName?: unknown;
  subcategoryName?: unknown;
  date?: unknown;
}

export const SUPPORTED_CURRENCIES: string[] = ["ARS", "USD"];
export const UNSPECIFIED_VALUE = "Unspecified";
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function buildExpenseFieldDescriptions() {
  const today = formatDate(new Date());

  return {
    name: "Descripcion corta del gasto.",
    amount: "Numero positivo, sin separadores de miles ni simbolos de moneda.",
    currency: 'Moneda del gasto ("ARS" o "USD"). Si no se menciona, usa "ARS".',
    paymentMethodName: `Debe ser exactamente uno de los medios de pago disponibles, o "${UNSPECIFIED_VALUE}" si no se menciona. Nunca inventes uno.`,
    categoryName: `Debe ser exactamente una de las categorias disponibles, o "${UNSPECIFIED_VALUE}" si no se puede determinar. Nunca inventes una.`,
    subcategoryName: `Debe ser exactamente una subcategoria de la categoria elegida, o "${UNSPECIFIED_VALUE}" si no aplica.`,
    date: `Fecha del gasto en formato YYYY-MM-DD. La fecha de hoy es ${today}. Si no se menciona, usa la fecha de hoy.`,
  };
}

export function validateExpenseCatalog(catalog: ExpenseCatalog) {
  if (catalog.paymentMethods.length === 0) {
    throw new UserError(
      "No tenes medios de pago cargados. Cargalos en la app antes de enviar un audio",
    );
  }

  if (catalog.categories.length === 0) {
    throw new UserError(
      "No tenes categorias cargadas. Cargalas en la app antes de enviar un audio",
    );
  }
}

export function buildExpenseSystemPrompt(
  catalog: ExpenseCatalog,
  inputDescription: string,
): string {
  const paymentMethods = catalog.paymentMethods.join(", ");
  const categories = catalog.categories
    .map((category) => formatCategory(category))
    .join("\n");
  const descriptions = buildExpenseFieldDescriptions();

  return [
    `Sos un asistente que registra gastos personales a partir de ${inputDescription}.`,
    "Extrae los datos del gasto y devolve exclusivamente un objeto JSON con las claves: name, amount, currency, paymentMethodName, categoryName, subcategoryName, date.",
    "",
    "Reglas:",
    `- "name": ${descriptions.name}`,
    `- "amount": ${descriptions.amount}`,
    `- "currency": ${descriptions.currency}`,
    `- "paymentMethodName": ${descriptions.paymentMethodName}`,
    `- "categoryName": ${descriptions.categoryName}`,
    `- "subcategoryName": ${descriptions.subcategoryName}`,
    `- "date": ${descriptions.date}`,
    "",
    `Medios de pago disponibles: ${paymentMethods}`,
    "",
    "Categorias disponibles (con sus subcategorias):",
    categories,
  ].join("\n");
}

function formatCategory(category: CategoryCatalogEntry): string {
  if (category.subcategories.length === 0) {
    return `- ${category.name}`;
  }

  return `- ${category.name} (subcategorias: ${category.subcategories.join(", ")})`;
}

export function parseExtractionJson(
  content: string,
  logger: Logger,
): RawExtraction {
  const json = content
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();

  try {
    const parsed: unknown = JSON.parse(json);

    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("Extraction is not a JSON object");
    }

    return parsed as RawExtraction;
  } catch {
    logger.error("Failed to parse AI extraction", {
      contentLength: content.length,
    });

    throw new UserError(
      "No pude entender el audio. Por favor vuelve a intentar",
    );
  }
}

export function validateExtractedExpense(
  raw: RawExtraction,
  catalog: ExpenseCatalog,
): ExtractedExpense {
  const paymentMethodName = matchCatalogOption(
    requireString(raw.paymentMethodName, "metodo de pago"),
    catalog.paymentMethods,
    "metodo de pago",
  );

  const categoryName = matchCatalogOption(
    requireString(raw.categoryName, "categoria"),
    catalog.categories.map((category) => category.name),
    "categoria",
  );

  const category = catalog.categories.find(
    (entry) => entry.name === categoryName,
  );

  return {
    name: requireString(raw.name, "nombre"),
    amount: parseAmount(raw.amount),
    currency: parseCurrency(raw.currency),
    paymentMethodName,
    categoryName,
    subcategoryName: parseSubcategory(raw.subcategoryName, category),
    date: normalizeDate(requireString(raw.date, "fecha")),
  };
}

function isUnspecified(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim().toLowerCase() === UNSPECIFIED_VALUE.toLowerCase()
  );
}

function requireString(value: unknown, field: string): string {
  if (isUnspecified(value)) {
    throw new UserError(
      `No pude identificar el ${field} del gasto en el audio. Por favor indicalo y vuelve a intentar`,
    );
  }

  if (typeof value !== "string" || value.trim() === "") {
    throw new UserError(
      `No pude interpretar el ${field} del gasto en el audio. Por favor vuelve a intentar`,
    );
  }

  return value.trim();
}

function parseAmount(value: unknown): number {
  const amount = typeof value === "number" ? value : Number(value);

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new UserError(
      "No pude interpretar el monto del gasto en el audio. Por favor vuelve a intentar",
    );
  }

  const roundedAmount = Math.round(amount * 100) / 100;

  if (roundedAmount <= 0) {
    throw new UserError(
      "El monto del gasto en el audio es demasiado chico. Por favor vuelve a intentar",
    );
  }

  return roundedAmount;
}

function parseCurrency(value: unknown): string {
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    isUnspecified(value)
  ) {
    return "ARS";
  }

  const currency = String(value).trim().toUpperCase();

  if (!SUPPORTED_CURRENCIES.includes(currency)) {
    throw new UserError(
      `La moneda "${currency}" no es valida. Por favor elegi ARS o USD`,
    );
  }

  return currency;
}

function parseSubcategory(
  value: unknown,
  category: CategoryCatalogEntry | undefined,
): string | undefined {
  if (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    value === "null" ||
    isUnspecified(value)
  ) {
    return undefined;
  }

  const options = category?.subcategories ?? [];

  if (options.length === 0) {
    return undefined;
  }

  return matchCatalogOption(
    requireString(value, "subcategoria"),
    options,
    "subcategoria",
  );
}

function normalizeDate(value: string): string {
  const isoMatch = ISO_DATE_PATTERN.exec(value);

  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    const date = new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(day)),
    );

    const isSameDate =
      date.getUTCFullYear() === Number(year) &&
      date.getUTCMonth() === Number(month) - 1 &&
      date.getUTCDate() === Number(day);

    if (isSameDate) {
      return ensureNotFuture(value);
    }
  }

  const parsedDate = parseDate(value);

  if (!isValidDate(parsedDate)) {
    throw new UserError(`La fecha "${value}" no es una fecha valida`);
  }

  return ensureNotFuture(formatDate(parsedDate));
}

function ensureNotFuture(formattedDate: string): string {
  if (formattedDate > formatDate(new Date())) {
    throw new UserError(`La fecha "${formattedDate}" no puede ser futura`);
  }

  return formattedDate;
}

function matchCatalogOption(
  value: string,
  options: string[],
  field: string,
): string {
  const match = options.find(
    (option) =>
      option.localeCompare(value, "es", { sensitivity: "base" }) === 0,
  );

  if (match === undefined) {
    throw new UserError(
      `No pude asociar el ${field} "${value}" a uno existente. Opciones: ${options.join(", ")}`,
    );
  }

  return match;
}
