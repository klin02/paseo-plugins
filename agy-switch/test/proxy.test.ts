import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { agyEnv, registerProxy } from "../server/provider-proxy";
import { proxySettings } from "../shared/proxy";

test("the port is optional and accepts only a local port number", () => {
  assert.equal(proxySettings.schema.parse({}).port, "");
  for (const port of [" 1 ", "65535", "  "]) {
    assert.equal(proxySettings.schema.parse({ port }).port, port.trim());
  }
  for (const port of ["0", "65536", "010", "1.2", "1;echo", "http://localhost:80", 7891]) {
    assert.equal(proxySettings.schema.safeParse({ port }).success, false);
  }
});

test("new agy children honor changes without altering the process or exposing other provider values", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agy-proxy-"));
  const file = join(dir, "config.json");
  const previous = process.env;
  process.env = { ...previous, PASEO_HOME: dir, HTTP_PROXY: "process", https_proxy: "process-lower", NO_PROXY: "*" };
  t.after(async () => {
    process.env = previous;
    await rm(dir, { recursive: true, force: true });
  });
  let port = "";
  let status = "ready";
  registerProxy({
    registerSettings: () => ({ read: async () => ({ status, values: { port } }) }),
  } as unknown as PluginServerContext);
  assert.equal((await agyEnv()).HTTP_PROXY, "process");
  const env = {
    http_proxy: "provider", HTTPS_PROXY: "upper", https_proxy: "lower",
    grpc_proxy: "grpc", NO_GRPC_PROXY: "bypass", PRIVATE_FIXTURE_KEY: "sensitive",
  };
  await writeFile(file, JSON.stringify({ agents: { providers: { "antigravity-cli": { env } } } }));
  const inherited = await agyEnv();
  assert.equal(inherited.HTTP_PROXY, "provider");
  assert.equal(inherited.http_proxy, "provider");
  assert.equal(inherited.https_proxy, "upper");
  assert.equal(inherited.GRPC_PROXY, "grpc");
  assert.equal(inherited.no_grpc_proxy, "bypass");
  assert.equal(inherited.NO_PROXY, "*");
  assert.equal(inherited.PRIVATE_FIXTURE_KEY, undefined);
  port = "19001";
  const explicit = await agyEnv();
  for (const key of ["HTTP_PROXY", "https_proxy", "GRPC_PROXY", "grpc_proxy"]) {
    assert.equal(explicit[key], "http://127.0.0.1:19001");
  }
  assert.equal(explicit.all_proxy, "socks5h://127.0.0.1:19001");
  assert.equal(explicit.no_proxy, "localhost,127.0.0.1,::1");
  assert.equal(explicit.NO_GRPC_PROXY, explicit.no_proxy);
  assert.equal(process.env.HTTP_PROXY, "process");
  port = "";
  assert.equal((await agyEnv()).HTTP_PROXY, "provider");
  await writeFile(file, "sensitive broken config");
  await assert.rejects(agyEnv(), /^Error: Cannot read proxy settings from Paseo config\.json\. Check its permissions and JSON syntax\.$/);
  port = "19002";
  assert.equal((await agyEnv()).HTTPS_PROXY, "http://127.0.0.1:19002");
  status = "invalid";
  await assert.rejects(agyEnv(), /Invalid agy proxy settings/);
});
