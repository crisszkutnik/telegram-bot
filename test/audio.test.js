const assert = require("node:assert/strict");
const test = require("node:test");
const { resolveAudioFormat } = require("../dist/audio/mime");
const { TemporaryAudioStore } = require("../dist/audio/temporaryAudioStore");

test("resolveAudioFormat normalizes aliases and parameters", () => {
  assert.deepEqual(resolveAudioFormat("audio/mp4; codecs=opus"), {
    mimeType: "audio/m4a",
    extension: "m4a",
  });
  assert.deepEqual(resolveAudioFormat("AUDIO/X-WAV"), {
    mimeType: "audio/wav",
    extension: "wav",
  });
  assert.equal(resolveAudioFormat("video/mp4"), undefined);
  assert.equal(resolveAudioFormat(""), undefined);
});

test("TemporaryAudioStore saves, reads, removes and cleans up files", async () => {
  const store = new TemporaryAudioStore();

  const filePath = await store.save(Buffer.from("audio-data"), "ogg");
  assert.deepEqual(await store.read(filePath), Buffer.from("audio-data"));
  await store.remove(filePath);
  await assert.rejects(store.read(filePath));

  const orphanPath = await store.save(Buffer.from("orphan"), "ogg");
  await store.cleanup();
  await assert.rejects(store.read(orphanPath));

  // Cleanup must not remove the directory itself: in Kubernetes it is the
  // emptyDir mount point, and removing it fails with EBUSY.
  const afterCleanupPath = await store.save(Buffer.from("after"), "ogg");
  assert.deepEqual(await store.read(afterCleanupPath), Buffer.from("after"));
  await store.remove(afterCleanupPath);
});
