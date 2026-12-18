export interface AudioFormat {
  mimeType: string;
  extension: string;
}

const AUDIO_FORMATS: Record<string, AudioFormat> = {
  "audio/ogg": { mimeType: "audio/ogg", extension: "ogg" },
  "audio/opus": { mimeType: "audio/opus", extension: "opus" },
  "audio/mpeg": { mimeType: "audio/mpeg", extension: "mp3" },
  "audio/m4a": { mimeType: "audio/m4a", extension: "m4a" },
  "audio/wav": { mimeType: "audio/wav", extension: "wav" },
  "audio/webm": { mimeType: "audio/webm", extension: "webm" },
  "audio/flac": { mimeType: "audio/flac", extension: "flac" },
  "audio/aiff": { mimeType: "audio/aiff", extension: "aiff" },
  "audio/aac": { mimeType: "audio/aac", extension: "aac" },
  "audio/l16": { mimeType: "audio/l16", extension: "l16" },
  "audio/alaw": { mimeType: "audio/alaw", extension: "alaw" },
  "audio/mulaw": { mimeType: "audio/mulaw", extension: "mulaw" },
};

const MIME_TYPE_ALIASES: Record<string, string> = {
  "audio/mp3": "audio/mpeg",
  "audio/mp4": "audio/m4a",
  "audio/x-m4a": "audio/m4a",
  "audio/x-wav": "audio/wav",
};

function normalizeBaseMimeType(mimeType: string): string {
  return mimeType.split(";")[0].trim().toLowerCase();
}

export function resolveAudioFormat(mimeType: string): AudioFormat | undefined {
  const baseMimeType = normalizeBaseMimeType(mimeType);
  const normalizedMimeType = MIME_TYPE_ALIASES[baseMimeType] ?? baseMimeType;

  return AUDIO_FORMATS[normalizedMimeType];
}

export function normalizeAudioMimeType(mimeType: string): string {
  const baseMimeType = normalizeBaseMimeType(mimeType);

  return MIME_TYPE_ALIASES[baseMimeType] ?? baseMimeType;
}
