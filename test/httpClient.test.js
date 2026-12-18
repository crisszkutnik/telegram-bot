const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { UserError } = require("../dist/exceptions");
const { fetchAi } = require("../dist/ai/httpClient");

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function closeServer(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(resolve));
}

test("fetchAi returns successful responses", async () => {
  const { server, url } = await startServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });

  try {
    const response = await fetchAi(
      url,
      { provider: "Test", timeoutMs: 1000, logger: { error() {} } },
      () => ({ method: "POST", body: "{}" }),
    );
    assert.deepEqual(await response.json(), { ok: true });
  } finally {
    await closeServer(server);
  }
});

test("fetchAi maps request timeouts to UserError", async () => {
  const { server, url } = await startServer((req, res) => {
    const timer = setTimeout(() => res.end("late"), 500);
    req.on("close", () => clearTimeout(timer));
  });

  try {
    await assert.rejects(
      fetchAi(
        url,
        { provider: "Test", timeoutMs: 20, logger: { error() {} } },
        () => ({ method: "POST" }),
      ),
      UserError,
    );
  } finally {
    await closeServer(server);
  }
});
