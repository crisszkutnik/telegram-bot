import { normalizeAudioMimeType } from "../audio/mime";
import { UserError } from "../exceptions";
import { createLogger } from "../utils";
import {
  SUPPORTED_CURRENCIES,
  UNSPECIFIED_VALUE,
  buildExpenseFieldDescriptions,
  buildExpenseSystemPrompt,
  parseExtractionJson,
  validateExtractedExpense,
} from "./extraction";
import { fetchAi } from "./httpClient";
import type {
  AudioInput,
  ExpenseCatalog,
  ExpenseExtractionService,
  ExtractedExpense,
} from "./types";

export interface GeminiExpenseExtractionServiceOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
}

interface InteractionContentBlock {
  type?: unknown;
  text?: unknown;
}

interface InteractionStep {
  type?: unknown;
  content?: InteractionContentBlock[];
}

interface InteractionResponse {
  status?: unknown;
  output_text?: unknown;
  steps?: InteractionStep[];
}

const GEMINI_INTERACTIONS_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";

// Gemini's inline request cap is 20 MB; base64 inflates audio by ~4/3, so keep
// the raw audio comfortably below that limit.
const MAX_DOWNLOADED_AUDIO_BYTES = 14 * 1024 * 1024;

/*
Extracts the expense in a single multimodal call through the Gemini
Interactions API. The audio is sent natively (no transcription step) and the
response is constrained to a JSON Schema built from the user's catalog.
*/
export class GeminiExpenseExtractionService
  implements ExpenseExtractionService
{
  readonly maxAudioBytes = MAX_DOWNLOADED_AUDIO_BYTES;
  private readonly logger = createLogger(GeminiExpenseExtractionService.name);

  constructor(private readonly options: GeminiExpenseExtractionServiceOptions) {
    if (options.apiKey.trim() === "") {
      throw new Error("GEMINI_API_KEY is required when AI_PROVIDER is gemini");
    }
  }

  async extractExpense(
    audio: AudioInput,
    catalog: ExpenseCatalog,
  ): Promise<ExtractedExpense> {
    const response = await this.createInteraction(audio, catalog);
    const content = this.extractOutputText(response);

    if (content === undefined) {
      this.logger.error("Gemini response did not contain text output", {
        status: response.status,
      });

      throw new UserError(
        "No pude entender el audio. Por favor vuelve a intentar",
      );
    }

    const rawExtraction = parseExtractionJson(content, this.logger);

    return validateExtractedExpense(rawExtraction, catalog);
  }

  private async createInteraction(
    audio: AudioInput,
    catalog: ExpenseCatalog,
  ): Promise<InteractionResponse> {
    const response = await fetchAi(
      GEMINI_INTERACTIONS_URL,
      {
        provider: "Gemini",
        timeoutMs: this.options.timeoutMs,
        logger: this.logger,
      },
      () => ({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.options.apiKey,
        },
        body: JSON.stringify({
          model: this.options.model,
          system_instruction: buildExpenseSystemPrompt(catalog, "un audio"),
          input: [
            {
              type: "text",
              text: "Escucha el audio y extrae los datos del gasto.",
            },
            {
              type: "audio",
              data: audio.data.toString("base64"),
              mime_type: normalizeAudioMimeType(audio.mimeType),
            },
          ],
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: this.buildExpenseSchema(catalog),
          },
          generation_config: {
            temperature: 0,
          },
          store: false,
        }),
      }),
    );

    return (await response.json()) as InteractionResponse;
  }

  private buildExpenseSchema(catalog: ExpenseCatalog): Record<string, unknown> {
    const descriptions = buildExpenseFieldDescriptions();
    const paymentMethods = [
      ...new Set([...catalog.paymentMethods, UNSPECIFIED_VALUE]),
    ];
    const categories = [
      ...new Set([
        ...catalog.categories.map((category) => category.name),
        UNSPECIFIED_VALUE,
      ]),
    ];
    const subcategories = [
      ...new Set([
        ...catalog.categories.flatMap((category) => category.subcategories),
        UNSPECIFIED_VALUE,
      ]),
    ];

    return {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: descriptions.name,
        },
        amount: {
          type: "number",
          description: descriptions.amount,
        },
        currency: {
          type: "string",
          enum: SUPPORTED_CURRENCIES,
          description: descriptions.currency,
        },
        paymentMethodName: {
          type: "string",
          enum: paymentMethods,
          description: descriptions.paymentMethodName,
        },
        categoryName: {
          type: "string",
          enum: categories,
          description: descriptions.categoryName,
        },
        subcategoryName: {
          type: "string",
          enum: subcategories,
          description: descriptions.subcategoryName,
        },
        date: {
          type: "string",
          format: "date",
          description: descriptions.date,
        },
      },
      required: [
        "name",
        "amount",
        "currency",
        "paymentMethodName",
        "categoryName",
        "subcategoryName",
        "date",
      ],
    };
  }

  private extractOutputText(response: InteractionResponse): string | undefined {
    // Some SDKs expose a convenience output_text field; raw REST responses
    // carry the text in the last model_output step.
    if (typeof response.output_text === "string") {
      const outputText = response.output_text.trim();

      if (outputText !== "") {
        return outputText;
      }
    }

    const steps = Array.isArray(response.steps) ? response.steps : [];

    for (let index = steps.length - 1; index >= 0; index--) {
      const step = steps[index];

      if (step?.type !== "model_output" || !Array.isArray(step.content)) {
        continue;
      }

      const text = step.content
        .filter(
          (block) => block?.type === "text" && typeof block.text === "string",
        )
        .map((block) => block.text as string)
        .join("")
        .trim();

      if (text !== "") {
        return text;
      }
    }

    return undefined;
  }
}
