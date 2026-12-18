import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
Audio files live in the pod's ephemeral filesystem and are removed once the
expense is processed. Audio processing runs inline, without a queue: that is
fine for a personal bot but will not scale. If concurrency grows, move this
work to a worker backed by a queue to avoid overloading the pod.
*/
export class TemporaryAudioStore {
  private readonly directory = join(tmpdir(), "telegram-bot-audio");

  async save(data: Buffer, extension: string): Promise<string> {
    await mkdir(this.directory, { recursive: true });

    const filePath = join(this.directory, `${randomUUID()}.${extension}`);
    await writeFile(filePath, data);

    return filePath;
  }

  read(filePath: string): Promise<Buffer> {
    return readFile(filePath);
  }

  async remove(filePath: string): Promise<void> {
    await rm(filePath, { force: true });
  }

  // Removes files left behind by a previous pod/process (for example after a
  // crash before the `finally` cleanup ran).
  async cleanup(): Promise<void> {
    await rm(this.directory, { recursive: true, force: true });
  }
}
