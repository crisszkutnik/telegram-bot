import { UserError } from "../exceptions";
import { createLogger, formatDate } from "../utils";
import {
  SUPPORTED_CURRENCIES,
  UNSPECIFIED_VALUE,
  buildExpenseSystemPrompt,
  parseExtractionJson,
  validateExpenseCatalog,
  validateExtractedExpense,
} from "./extraction";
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

const MIME_TYPE_ALIASES: Record<string, string> = {
  "audio/x-m4a": "audio/m4a",
  "audio/mp4": "audio/m4a",
  "audio/x-wav": "audio/wav",
};

/*
Extracts the expense in a single multimodal call through the Gemini
Interactions API. The audio is sent natively (no transcription step) and the
response is constrained to a JSON Schema built from the user's catalog.
*/
export class GeminiExpenseExtractionService
  implements ExpenseExtractionService
{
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
    validateExpenseCatalog(catalog);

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
    const response = await fetch(GEMINI_INTERACTIONS_URL, {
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
            mime_type: this.normalizeAudioMimeType(audio.mimeType),
          },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: this.buildExpenseSchema(catalog),
        },
        store: false,
      }),
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });

    if (!response.ok) {
      const errorBody = await response.text();

      this.logger.error("Gemini request failed", {
        status: response.status,
        errorBody,
      });

      throw new Error(`Gemini request failed with status ${response.status}`);
    }

    return (await response.json()) as InteractionResponse;
  }

  private buildExpenseSchema(catalog: ExpenseCatalog): Record<string, unknown> {
    const paymentMethods = uniqueValues([
      ...catalog.paymentMethods,
      UNSPECIFIED_VALUE,
    ]);
    const categories = uniqueValues([
      ...catalog.categories.map((category) => category.name),
      UNSPECIFIED_VALUE,
    ]);
    const subcategories = uniqueValues([
      ...catalog.categories.flatMap((category) => category.subcategories),
      UNSPECIFIED_VALUE,
    ]);

    return {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Descripcion corta del gasto.",
        },
        amount: {
          type: "number",
          description:
            "Monto positivo, sin separadores de miles ni simbolos de moneda.",
        },
        currency: {
          type: "string",
          enum: SUPPORTED_CURRENCIES,
          description: 'Moneda del gasto. Si no se menciona, usa "ARS".',
        },
        paymentMethodName: {
          type: "string",
          enum: paymentMethods,
          description: `Medio de pago exacto de la lista disponible, o "${UNSPECIFIED_VALUE}" si no se menciona.`,
        },
        categoryName: {
          type: "string",
          enum: categories,
          description: `Categoria exacta de la lista disponible, o "${UNSPECIFIED_VALUE}" si no se puede determinar.`,
        },
        subcategoryName: {
          type: "string",
          enum: subcategories,
          description: `Subcategoria exacta de la categoria elegida, o "${UNSPECIFIED_VALUE}" si no aplica.`,
        },
        date: {
          type: "string",
          description: `Fecha del gasto en formato YYYY-MM-DD. La fecha de hoy es ${formatDate(new Date())}. Si no se menciona, usa la fecha de hoy.`,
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

  private normalizeAudioMimeType(mimeType: string): string {
    const normalized = mimeType.split(";")[0].trim().toLowerCase();

    return MIME_TYPE_ALIASES[normalized] ?? normalized;
  }
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values)];
}
