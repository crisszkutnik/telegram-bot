import type { Logger } from "winston";
import { UserError } from "../exceptions";
import { serializeError } from "../utils";

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1000;

export interface AiRequestContext {
  provider: string;
  timeoutMs: number;
  logger: Logger;
}

export async function fetchAi(
  url: string,
  context: AiRequestContext,
  createInit: () => RequestInit,
): Promise<Response> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        ...createInit(),
        signal: AbortSignal.timeout(context.timeoutMs),
      });

      if (response.ok) {
        return response;
      }

      const errorBody = await response.text();

      context.logger.error("AI provider request failed", {
        provider: context.provider,
        url,
        status: response.status,
        errorBody,
        attempt,
      });

      if (RETRYABLE_STATUS_CODES.has(response.status)) {
        if (attempt < MAX_ATTEMPTS) {
          await sleep(RETRY_DELAY_MS * attempt);
          continue;
        }

        throw new UserError(
          "El servicio de IA esta saturado. Por favor intenta nuevamente en unos minutos",
        );
      }

      throw new Error(
        `${context.provider} request failed with status ${response.status}`,
      );
    } catch (error: unknown) {
      if (error instanceof UserError) {
        throw error;
      }

      if (isTimeoutError(error)) {
        context.logger.error("AI provider request timed out", {
          provider: context.provider,
          url,
          timeoutMs: context.timeoutMs,
          attempt,
        });

        throw new UserError(
          "El servicio de IA tardo demasiado en responder. Por favor vuelve a intentar",
        );
      }

      context.logger.error("AI provider request error", {
        provider: context.provider,
        url,
        attempt,
        error: serializeError(error),
      });
      throw error;
    }
  }

  throw new Error(`${context.provider} request failed`);
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
