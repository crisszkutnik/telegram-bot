import type { Telegram } from "telegraf";
import { UserError } from "../exceptions";
import type { AudioFormat } from "./mime";

const DOWNLOAD_TIMEOUT_MS = 30000;

export interface DownloadedAudio {
  data: Buffer;
  extension: string;
  fileName: string;
  mimeType: string;
}

export async function downloadTelegramAudio(
  telegram: Telegram,
  fileId: string,
  format: AudioFormat,
): Promise<DownloadedAudio> {
  const fileUrl = await telegram.getFileLink(fileId);

  let response: Response;

  try {
    response = await fetch(fileUrl, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new UserError(
      "No pude descargar el audio de Telegram. Por favor vuelve a intentar",
    );
  }

  if (!response.ok) {
    throw new Error(
      `Failed to download Telegram audio: ${response.status} ${response.statusText}`,
    );
  }

  return {
    data: Buffer.from(await response.arrayBuffer()),
    extension: format.extension,
    fileName: `audio.${format.extension}`,
    mimeType: format.mimeType,
  };
}
