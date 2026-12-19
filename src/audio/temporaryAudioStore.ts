import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
  // crash before the `finally` cleanup ran). The directory itself must stay in
  // place because in Kubernetes it is the mount point of an `emptyDir` volume,
  // and removing a mount point fails with EBUSY.
  async cleanup(): Promise<void> {
    let entries: string[];

    try {
      entries = await readdir(this.directory);
    } catch (error: unknown) {
      if (isMissingDirectoryError(error)) {
        return;
      }

      throw error;
    }

    await Promise.all(
      entries.map((entry) =>
        rm(join(this.directory, entry), { recursive: true, force: true }),
      ),
    );
  }
}

function isMissingDirectoryError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
