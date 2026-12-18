import { format } from "logform";
import winston from "winston";

export function countCharacter(string: string, character: string) {
  let count = 0;

  for (const char of string) {
    if (char === character) {
      count++;
    }
  }

  return count;
}

export function isValidDate(date: Date) {
  return date instanceof Date && !Number.isNaN(date.getTime());
}

// TODO: Rework date handling in this bot
// Limitation here if we want to use it from another part of the world
// format as YYYY-MM-DD
export function formatDate(date: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(date)
    .replace(/\//g, "-");
}

// This function has limitations if we want to use it from different parts of the world
// since it does not contemplate other timezones
export function parseDate(dateStr: string) {
  const lowerCaseStr = dateStr.toLowerCase();
  if (lowerCaseStr === "hoy") {
    return new Date();
  }

  if (lowerCaseStr === "ayer") {
    const ret = new Date();
    ret.setDate(ret.getDate() - 1);
    return ret;
  }

  return new Date(dateStr);
}

// Telegram MarkdownV2 requires escaping every character with special meaning.
const MARKDOWN_V2_SPECIAL_CHARS = /[\\_*[\]()~`>#+\-=|{}.!]/g;

export function escapeMarkdownV2(value: string | number | undefined): string {
  return String(value ?? "").replace(MARKDOWN_V2_SPECIAL_CHARS, "\\$&");
}

export function createLogger(serviceName: string) {
  return winston.createLogger({
    level: "silly",
    defaultMeta: { service: serviceName },
    transports: [new winston.transports.Console()],
    format: format.combine(
      format.timestamp(),
      format.errors({ stack: true }),
      format.json(),
    ),
  });
}
