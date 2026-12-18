import "dotenv/config";

function parsePositiveNumber(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number, got "${value}"`);
  }

  return parsed;
}

export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
export const EXPENSES_API_URL = process.env.EXPENSES_API_URL;
export const GRPC_WAIT_FOR_READY_TIMEOUT =
  Number(process.env.GRPC_WAIT_FOR_READY_TIMEOUT) || 5000;
export const DB_URL = process.env.DB_URL || "";
export const DB_MAX_CONNECTIONS = Number(process.env.DB_MAX_CONNECTIONS) || 2;

export const KAFKA_CLIENT_ID = process.env.KAFKA_CLIENT_ID || "telegram-bot";
export const KAFKA_BROKERS = process.env.KAFKA_BROKERS.split(",");
export const KAFKA_CONSUMER_GROUP_ID =
  process.env.KAFKA_CONSUMER_GROUP_ID || "telegram-bot";

export const AI_PROVIDER = (process.env.AI_PROVIDER || "gemini")
  .trim()
  .toLowerCase();
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
export const AI_BASE_URL =
  process.env.AI_BASE_URL || "https://api.openai.com/v1";
export const AI_API_KEY = process.env.AI_API_KEY || "";
export const AI_TRANSCRIPTION_MODEL =
  process.env.AI_TRANSCRIPTION_MODEL || "gpt-4o-mini-transcribe";
export const AI_EXTRACTION_MODEL =
  process.env.AI_EXTRACTION_MODEL || "gpt-4o-mini";
export const AI_REQUEST_TIMEOUT_MS = parsePositiveNumber(
  "AI_REQUEST_TIMEOUT_MS",
  process.env.AI_REQUEST_TIMEOUT_MS,
  60000,
);
