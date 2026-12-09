import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configureProxy } from "../server/network.ts";

test("load a proxy file or Git config and tunnel HTTPS through it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kxyai-proxy-"));
  const config = join(dir, "network.json");
  const targets: string[] = [];
  const server = createServer();
  server.on("connect", (request, socket) => {
    targets.push(request.url ?? "");
    socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const proxy = `http://127.0.0.1:${address.port}`;
    assert.equal(configureProxy(config), undefined);
    for (const [name, content] of [
      [".gitproxy", `# proxy\n${proxy}\n`],
      [".gitconfig", `[http "https://github.com/"]\n  proxy = ${proxy}\n`],
    ]) {
      await writeFile(join(dir, name), content);
      await writeFile(config, JSON.stringify({ proxyFile: name }));
      const restore = configureProxy(config);
      assert.ok(restore);
      try {
        await assert.rejects(fetch("https://kxyai.top/api/v1/auth/me", {
          signal: AbortSignal.timeout(2_000),
        }));
      } finally {
        restore();
      }
    }
    assert.deepEqual(targets, ["kxyai.top:443", "kxyai.top:443"]);
  } finally {
    server.close();
    await rm(dir, { recursive: true });
  }
});
