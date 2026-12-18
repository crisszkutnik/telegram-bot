import {
  AI_API_KEY,
  AI_BASE_URL,
  AI_EXTRACTION_MODEL,
  AI_PROVIDER,
  AI_REQUEST_TIMEOUT_MS,
  AI_TRANSCRIPTION_MODEL,
  GEMINI_API_KEY,
  GEMINI_MODEL,
} from "../config";
import { GeminiExpenseExtractionService } from "./geminiExpenseExtractionService";
import { OpenAiCompatibleExpenseExtractionService } from "./openAiCompatibleExpenseExtractionService";
import type { ExpenseExtractionService } from "./types";

type AiProvider = "gemini" | "openai-compatible";

function parseProvider(value: string): AiProvider {
  if (value === "gemini" || value === "openai-compatible") {
    return value;
  }

  throw new Error(
    `Unsupported AI_PROVIDER "${value}". Expected "gemini" or "openai-compatible"`,
  );
}

/*
Single place to swap the AI provider/model used to understand audio expenses.
`AI_PROVIDER` selects the implementation:
- "gemini" (default): native audio + structured output via the Gemini Interactions API.
- "openai-compatible": transcription + chat completions on any OpenAI-compatible endpoint.
*/
export function createExpenseExtractionService(): ExpenseExtractionService {
  const provider = parseProvider(AI_PROVIDER);

  switch (provider) {
    case "gemini":
      return new GeminiExpenseExtractionService({
        apiKey: GEMINI_API_KEY,
        model: GEMINI_MODEL,
        timeoutMs: AI_REQUEST_TIMEOUT_MS,
      });
    case "openai-compatible":
      return new OpenAiCompatibleExpenseExtractionService({
        baseUrl: AI_BASE_URL,
        apiKey: AI_API_KEY,
        transcriptionModel: AI_TRANSCRIPTION_MODEL,
        extractionModel: AI_EXTRACTION_MODEL,
        timeoutMs: AI_REQUEST_TIMEOUT_MS,
      });
  }
}
