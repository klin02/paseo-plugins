import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createMihomoApi } from "../server/mihomo-api.ts";
import { checkProxyEgress } from "../server/egress.ts";
import { closeConnectionRpc, setModeRpc } from "../shared/contracts.ts";

test("M9: incomplete HTTP response rejects instead of stalling the client", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "500" });
    res.write('{"partial":');
    // Abruptly destroy the TCP socket mid-response without calling res.end()
    res.socket?.destroy();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;

  try {
    const api = createMihomoApi({ controllerUrl: `http://127.0.0.1:${addr.port}` });
    await assert.rejects(() => api.getVersion(), /中断|关闭|socket|ECONNRESET/i);
  } finally {
    server.close();
  }
});

test("M7: checkProxyEgress supports native SOCKS5 handshake path and reports explicit rejection", async () => {
  let sawSocks5Greeting = false;
  let sawSocks5Connect = false;

  const mockSocks = net.createServer((socket) => {
    let stage = 0;
    socket.on("data", (chunk) => {
      if (stage === 0) {
        if (chunk[0] === 0x05 && chunk[1] === 0x01 && chunk[2] === 0x00) {
          sawSocks5Greeting = true;
          stage = 1;
          socket.write(Buffer.from([0x05, 0x00]));
        }
      } else if (stage === 1) {
        if (chunk[0] === 0x05 && chunk[1] === 0x01 && chunk[3] === 0x03) {
          sawSocks5Connect = true;
          // Reply with host unreachable (0x04) so no external network is needed
          socket.write(Buffer.from([0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          socket.end();
        }
      }
    });
  });

  await new Promise<void>((resolve) => mockSocks.listen(0, "127.0.0.1", resolve));
  const addr = mockSocks.address() as net.AddressInfo;

  try {
    const res = await checkProxyEgress({
      host: "127.0.0.1",
      port: addr.port,
      protocol: "socks5",
      timeoutMs: 3000,
    });
    assert.equal(res.ok, false);
    assert.equal(res.protocol, "socks5");
    assert.equal(sawSocks5Greeting, true);
    assert.equal(sawSocks5Connect, true);
    assert.match(res.error ?? "", /SOCKS5 CONNECT 失败/);
  } finally {
    mockSocks.close();
  }
});

test("M10 & H4 contracts: closeConnection requires explicit id or all=true, persisted setMode requires revision", () => {
  assert.equal(closeConnectionRpc.input.safeParse({}).success, false);
  assert.equal(closeConnectionRpc.input.safeParse({ id: "" }).success, false);
  assert.equal(closeConnectionRpc.input.safeParse({ id: "conn-1" }).success, true);
  assert.equal(closeConnectionRpc.input.safeParse({ all: true }).success, true);

  assert.equal(setModeRpc.input.safeParse({ mode: "direct", persist: false }).success, true);
  assert.equal(setModeRpc.input.safeParse({ mode: "direct", persist: true }).success, false);
  assert.equal(
    setModeRpc.input.safeParse({ mode: "direct", persist: true, revision: "" }).success,
    false,
  );
  assert.equal(
    setModeRpc.input.safeParse({ mode: "direct", persist: true, revision: "abc123" }).success,
    true,
  );
});

test("R2-M8: checkProxyEgress enforces a single overall deadline across multiple endpoints", async () => {
  // Silent TCP sink that accepts connections and never replies
  const sink = net.createServer(() => {});
  await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
  const addr = sink.address() as net.AddressInfo;

  try {
    const started = Date.now();
    const res = await checkProxyEgress({
      host: "127.0.0.1",
      port: addr.port,
      protocol: "socks5",
      timeoutMs: 350,
    });
    const elapsed = Date.now() - started;
    assert.equal(res.ok, false);
    // Must stay strictly below two independent 350ms timeouts (700ms)
    assert.ok(elapsed < 600, `Expected single deadline <600ms, got ${elapsed}ms`);
  } finally {
    sink.close();
  }
});
