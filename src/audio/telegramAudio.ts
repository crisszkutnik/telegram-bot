import type { Telegram } from "telegraf";

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "audio/flac": "flac",
};

export interface DownloadedAudio {
  data: Buffer;
  extension: string;
  fileName: string;
  mimeType: string;
}

export async function downloadTelegramAudio(
  telegram: Telegram,
  fileId: string,
  mimeType: string,
): Promise<DownloadedAudio> {
  const fileUrl = await telegram.getFileLink(fileId);
  const response = await fetch(fileUrl);

  if (!response.ok) {
    throw new Error(
      `Failed to download Telegram audio: ${response.status} ${response.statusText}`,
    );
  }

  const extension = EXTENSION_BY_MIME_TYPE[mimeType] ?? "ogg";

  return {
    data: Buffer.from(await response.arrayBuffer()),
    extension,
    fileName: `audio.${extension}`,
    mimeType,
  };
}
