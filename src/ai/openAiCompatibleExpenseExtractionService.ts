import { UserError } from "../exceptions";
import { createLogger } from "../utils";
import {
  type RawExtraction,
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

export interface OpenAiCompatibleExpenseExtractionServiceOptions {
  baseUrl: string;
  apiKey: string;
  transcriptionModel: string;
  extractionModel: string;
  timeoutMs: number;
}

interface TranscriptionResponse {
  text?: unknown;
}

interface ChatCompletionResponse {
  choices?: {
    message?: {
      content?: string | null;
    };
  }[];
}

// OpenAI audio transcription accepts files up to 25 MB.
const MAX_DOWNLOADED_AUDIO_BYTES = 24 * 1024 * 1024;

/*
Transcribes the audio and extracts the expense with an OpenAI-compatible
provider. Any provider exposing the /audio/transcriptions and /chat/completions
endpoints works; swapping models or providers is a matter of configuration.
*/
export class OpenAiCompatibleExpenseExtractionService
  implements ExpenseExtractionService
{
  readonly maxAudioBytes = MAX_DOWNLOADED_AUDIO_BYTES;
  private readonly logger = createLogger(
    OpenAiCompatibleExpenseExtractionService.name,
  );
  private readonly baseUrl: string;

  constructor(
    private readonly options: OpenAiCompatibleExpenseExtractionServiceOptions,
  ) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
  }

  async extractExpense(
    audio: AudioInput,
    catalog: ExpenseCatalog,
  ): Promise<ExtractedExpense> {
    const transcript = await this.transcribe(audio);
    this.logger.info("Audio transcribed", { characters: transcript.length });

    const rawExtraction = await this.requestExtraction(transcript, catalog);

    return validateExtractedExpense(rawExtraction, catalog);
  }

  private async transcribe(audio: AudioInput): Promise<string> {
    const response = (await this.post(
      "/audio/transcriptions",
      () => {
        const formData = new FormData();
        formData.append("model", this.options.transcriptionModel);
        formData.append("language", "es");
        formData.append(
          "file",
          new Blob([new Uint8Array(audio.data)], { type: audio.mimeType }),
          audio.fileName,
        );
        return formData;
      },
      {},
    )) as TranscriptionResponse;

    if (typeof response.text !== "string" || response.text.trim() === "") {
      throw new UserError(
        "No pude entender el audio. Por favor vuelve a intentar",
      );
    }

    return response.text.trim();
  }

  private async requestExtraction(
    transcript: string,
    catalog: ExpenseCatalog,
  ): Promise<RawExtraction> {
    const response = (await this.post(
      "/chat/completions",
      () =>
        JSON.stringify({
          model: this.options.extractionModel,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: buildExpenseSystemPrompt(
                catalog,
                "la transcripcion de un audio",
              ),
            },
            { role: "user", content: transcript },
          ],
        }),
      { "Content-Type": "application/json" },
    )) as ChatCompletionResponse;

    const content = response.choices?.[0]?.message?.content;

    if (typeof content !== "string" || content.trim() === "") {
      throw new UserError(
        "No pude entender el audio. Por favor vuelve a intentar",
      );
    }

    return parseExtractionJson(content, this.logger);
  }

  private async post(
    path: string,
    createBody: () => BodyInit,
    headers: Record<string, string>,
  ): Promise<unknown> {
    const response = await fetchAi(
      `${this.baseUrl}${path}`,
      {
        provider: "OpenAI-compatible",
        timeoutMs: this.options.timeoutMs,
        logger: this.logger,
      },
      () => ({
        method: "POST",
        headers: {
          ...(this.options.apiKey !== ""
            ? { Authorization: `Bearer ${this.options.apiKey}` }
            : {}),
          ...headers,
        },
        body: createBody(),
      }),
    );

    return await response.json();
  }
}
