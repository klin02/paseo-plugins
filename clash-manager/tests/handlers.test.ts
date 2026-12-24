import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  checkEgressRpc,
  closeConnectionRpc,
  deleteGroupRpc,
  deleteListenerRpc,
  deleteProviderRpc,
  deleteProxyRpc,
  deleteRuleProviderRpc,
  getRawYamlRpc,
  getStateRpc,
  manageLocalIsolationRpc,
  reloadConfigRpc,
  revealSecretRpc,
  saveRawYamlRpc,
  saveRulesRpc,
  selectProxyRpc,
  setModeRpc,
  testDelayRpc,
  updateProviderRpc,
  upsertGroupRpc,
  upsertListenerRpc,
  upsertProviderRpc,
  upsertProxyRpc,
  upsertRuleProviderRpc,
  validateYamlRpc,
} from "../shared/contracts.ts";
import { getWriteQueueDepth, waitForWriteQueueDepth } from "../server/apply.ts";
import { computeRevision } from "../server/yaml-config.ts";
import { resolveMihomoBinary } from "../server/paths.ts";
import type { mihomoSettings, MihomoSettingsValues } from "../shared/settings.ts";
import { registerMihomoHandlers } from "../server/handlers.ts";
import { createDefaultIsolationDeps, type ExecResult, type LocalIsolationDeps } from "../server/local-isolation.ts";

type TestSettingsInput = Omit<MihomoSettingsValues, "defaultLocalIsolation"> & {
  defaultLocalIsolation?: boolean;
};

function createHarness(
  readState: () => Promise<
    | { status: "ready"; values: TestSettingsInput; revision: string }
    | { status: "invalid"; error: string; revision: string }
  >,
  isolationDepsOverride?: Partial<LocalIsolationDeps>,
) {
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const server = {
    handle(contract: { name: string }, handler: (input: unknown) => Promise<unknown>) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  const settingsStore = {
    read: async () => {
      const res = await readState();
      if (res.status === "ready") {
        return {
          ...res,
          values: {
            defaultLocalIsolation: true,
            ...res.values,
          },
        };
      }
      return res;
    },
  } as unknown as PluginSettings<typeof mihomoSettings.schema>;

  registerMihomoHandlers(server, settingsStore, isolationDepsOverride);
  return {
    invoke: async <T>(contract: { name: string }, input: unknown): Promise<T> => {
      const fn = handlers.get(contract.name);
      assert.ok(fn, `Missing handler ${contract.name}`);
      return (await fn(input)) as T;
    },
  };
}

test("M12 & R2-H6: invalid settings block getState, checkEgress, and setMode", async () => {
  const harness = createHarness(async () => ({
    status: "invalid",
    error: "Corrupt settings",
    revision: "bad",
  }));

  const state = await harness.invoke<{ resolved: { settingsError: string | null }; live: { reachable: boolean } }>(
    getStateRpc,
    {},
  );
  assert.ok(state.resolved.settingsError);
  assert.equal(state.live.reachable, false);

  await assert.rejects(
    () => harness.invoke(checkEgressRpc, { port: 7891 }),
    /插件连接设置无效/,
  );
  await assert.rejects(
    () => harness.invoke(setModeRpc, { mode: "direct", persist: false }),
    /插件连接设置无效/,
  );
});

test("R2-H6 & R5-H2: unreadable or malformed config refuses fallback and sanitizes configError", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r2h6-"));
  const badConfigPath = join(dir, "broken.yaml");
  await writeFile(badConfigPath, "secret: STATE_SECRET_LEAK\ninvalid: [UNTERMINATED_SECRET\n", "utf8");

  try {
    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: {
        configPath: badConfigPath,
        controllerUrl: "",
        secret: "",
        mihomoBinary: "",
      },
    }));

    const state = await harness.invoke<{
      resolved: { configError: string | null; revision: string };
      live: { reachable: boolean };
    }>(getStateRpc, {});
    assert.ok(state.resolved.configError);
    assert.ok(!state.resolved.configError.includes("STATE_SECRET_LEAK"));
    assert.ok(!state.resolved.configError.includes("UNTERMINATED_SECRET"));
    assert.match(state.resolved.configError, /第 \d+ 行/);
    assert.equal(state.resolved.revision, "");
    assert.equal(state.live.reachable, false);

    await assert.rejects(
      () => harness.invoke(setModeRpc, { mode: "direct", persist: false }),
      /无法从当前配置确定目标控制器地址/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("H4 handler ordering: persisted setMode with stale revision rejects BEFORE hitting live controller", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-h4-"));
  const configPath = join(dir, "config.yaml");
  let patchCalled = false;

  const mockController = http.createServer((req, res) => {
    if (req.method === "PATCH" && req.url === "/configs") {
      patchCalled = true;
    }
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((resolve) => mockController.listen(0, "127.0.0.1", resolve));
  const addr = mockController.address() as net.AddressInfo;

  await writeFile(
    configPath,
    `mixed-port: 17890\nmode: rule\nexternal-controller: 127.0.0.1:${addr.port}\nrules:\n  - MATCH,DIRECT\n`,
    "utf8",
  );

  try {
    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: {
        configPath,
        controllerUrl: `http://127.0.0.1:${addr.port}`,
        secret: "",
        mihomoBinary: "",
      },
    }));

    await assert.rejects(
      () =>
        harness.invoke(setModeRpc, {
          mode: "direct",
          persist: true,
          revision: "stale-rev-000000",
        }),
      /外部修改|配置路径已切换/,
    );
    assert.equal(patchCalled, false);
  } finally {
    mockController.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R3-H5, R3-M3 & R3-H6: empty YAML refuses live fallback, revealSecret checks revision, and queued reload targets updated controller", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r3-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBinary = await resolveMihomoBinary({});
  assert.ok(mihomoBinary, "Expected mihomo binary on host");

  // R3-H5: empty YAML must NOT activate default controller
  await writeFile(configPath, "", "utf8");
  const emptyHarness = createHarness(async () => ({
    status: "ready",
    revision: "r1",
    values: { configPath, controllerUrl: "", secret: "", mihomoBinary },
  }));
  const emptyState = await emptyHarness.invoke<{
    resolved: { configError: string | null };
    live: { reachable: boolean };
  }>(getStateRpc, {});
  assert.ok(emptyState.resolved.configError);
  assert.equal(emptyState.live.reachable, false);

  // R3-H6 & R3-M3: deterministic save-first queue ordering with controller & secret rotation, plus mandatory revision on revealSecret
  let hitA = 0;
  const authHeadersB: Array<string | undefined> = [];
  const serverA = http.createServer((_req, res) => {
    hitA += 1;
    res.writeHead(204);
    res.end();
  });
  const serverB = http.createServer((req, res) => {
    authHeadersB.push(req.headers.authorization);
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((resolve) => serverA.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => serverB.listen(0, "127.0.0.1", resolve));
  const portA = (serverA.address() as net.AddressInfo).port;
  const portB = (serverB.address() as net.AddressInfo).port;

  const yamlA = `mixed-port: 17890\nmode: rule\nexternal-controller: 127.0.0.1:${portA}\nsecret: ctrl-secret-A\nproxies:\n  - name: P1\n    type: socks5\n    server: 198.51.100.1\n    port: 1080\n    password: secretA\nrules:\n  - MATCH,DIRECT\n`;
  const yamlB = `mixed-port: 17890\nmode: rule\nexternal-controller: 127.0.0.1:${portB}\nsecret: ctrl-secret-B\nproxies:\n  - name: P1\n    type: socks5\n    server: 198.51.100.1\n    port: 1080\n    password: secretB\nrules:\n  - MATCH,DIRECT\n`;

  try {
    await writeFile(configPath, yamlA, { encoding: "utf8", mode: 0o600 });
    const revA = computeRevision(yamlA, configPath);

    // R3-M3: contract rejects omitted or empty revision unconditionally
    assert.equal(revealSecretRpc.input.safeParse({ kind: "proxy", name: "P1" }).success, false);
    assert.equal(
      revealSecretRpc.input.safeParse({ kind: "proxy", name: "P1", revision: "" }).success,
      false,
    );

    // R5-M4: deterministic barrier inside saveRawYaml's mihomo -t validation + queue-depth waiter.
    // While saveRawYaml is paused inside writeQueue (with yamlA still on disk), reloadConfig reads yamlA
    // and enters writeQueue at depth 2; only then is saveRawYaml released to commit yamlB.
    const inQueueMarker = join(dir, "save-in-queue");
    const releaseMarker = join(dir, "release-save");
    const callLogPath = join(dir, "mihomo-calls.log");
    const barrierMihomo = join(dir, "barrier-mihomo.sh");
    await writeFile(
      barrierMihomo,
      `#!/usr/bin/env bash
set -euo pipefail
echo "call" >> "${callLogPath}"
if [ ! -f "${inQueueMarker}" ]; then
  touch "${inQueueMarker}"
  while [ ! -f "${releaseMarker}" ]; do
    sleep 0.01
  done
fi
exec "${mihomoBinary}" "$@"
`,
      { encoding: "utf8", mode: 0o700 },
    );
    await chmod(barrierMihomo, 0o700);

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "", mihomoBinary: barrierMihomo },
    }));

    await assert.rejects(
      () => harness.invoke(revealSecretRpc, { kind: "proxy", name: "P1", revision: "wrong-rev" }),
      /配置版本已变更/,
    );
    const okReveal = await harness.invoke<{ value: string }>(revealSecretRpc, {
      kind: "proxy",
      name: "P1",
      revision: revA,
    });
    assert.equal(okReveal.value, "secretA");

    let savePromise: Promise<{ reloaded: boolean }> | undefined;
    let reloadPromise: Promise<{ ok: boolean }> | undefined;
    try {
      // 1. Start saveRawYaml and wait until it is guaranteed inside writeQueue (paused in mihomo -t)
      savePromise = harness.invoke<{ reloaded: boolean }>(saveRawYamlRpc, {
        revision: revA,
        yaml: yamlB,
      });
      let saveFailed: unknown = null;
      savePromise.catch((err) => {
        saveFailed = err;
      });
      const waitDeadline = Date.now() + 5000;
      while (true) {
        if (saveFailed) throw saveFailed;
        try {
          await access(inQueueMarker);
          break;
        } catch {
          if (Date.now() > waitDeadline) throw new Error("Timed out waiting for saveRawYaml in queue");
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      assert.equal(getWriteQueueDepth(), 1);
      assert.equal(await readFile(configPath, "utf8"), yamlA);

      // 2. Start reloadConfig while disk still holds yamlA and wait with bounded timeout + early-rejection race
      const depthTwo = waitForWriteQueueDepth(2, 5000);
      reloadPromise = harness.invoke<{ ok: boolean }>(reloadConfigRpc, {});
      let queued = false;
      const watchEarly = (p: Promise<unknown>, label: string) =>
        p.then(
          () => {
            if (!queued) throw new Error(`${label} finished before queue depth reached 2`);
          },
          (err) => {
            if (!queued) throw err;
          },
        );
      await Promise.race([
        depthTwo.then(() => {
          queued = true;
        }),
        watchEarly(savePromise, "saveRawYaml"),
        watchEarly(reloadPromise, "reloadConfig"),
      ]);
      assert.equal(getWriteQueueDepth(), 2);

      // 3. Release saveRawYaml; both queued tasks must complete against controller B + ctrl-secret-B
      await writeFile(releaseMarker, "go", "utf8");
      const [saveRes, reloadRes] = await Promise.all([savePromise, reloadPromise]);

      assert.equal(saveRes.reloaded, true);
      assert.equal(reloadRes.ok, true);
      assert.equal(hitA, 0, "Neither save nor queued reload should hit stale controller A");
      assert.deepEqual(authHeadersB, ["Bearer ctrl-secret-B", "Bearer ctrl-secret-B"]);
      const calls = (await readFile(callLogPath, "utf8")).trim().split("\n").filter(Boolean);
      assert.equal(calls.length, 2);
    } finally {
      // R6-L1: always release the barrier and settle in-flight operations even on assertion failure
      await writeFile(releaseMarker, "go", "utf8").catch(() => undefined);
      await Promise.allSettled([savePromise, reloadPromise].filter(Boolean));
    }

    // R6-L1: verify waitForWriteQueueDepth bounds its wait and rejects on timeout
    await assert.rejects(() => waitForWriteQueueDepth(99, 25), /Timed out waiting for write queue depth/);
  } finally {
    serverA.close();
    serverB.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R7-H4 & R7-M2: full getStateRpc masks live-derived sensitive identifiers and RPC contracts reject whitespace-padded names", async () => {
  // R7-M2: RPC schemas reject whitespace-padded target and original names instead of silently trimming
  assert.equal(
    upsertProxyRpc.input.safeParse({
      revision: "r1",
      name: " Edge ",
      type: "socks5",
      server: "198.51.100.1",
      port: 1080,
    }).success,
    false,
  );
  assert.equal(
    upsertProxyRpc.input.safeParse({
      revision: "r1",
      originalName: " Edge ",
      name: "Edge",
      type: "socks5",
      server: "198.51.100.1",
      port: 1080,
    }).success,
    false,
  );
  assert.equal(
    upsertProviderRpc.input.safeParse({
      revision: "r1",
      name: " sub1 ",
      url: "https://example.org/sub",
    }).success,
    false,
  );
  assert.equal(
    upsertListenerRpc.input.safeParse({
      revision: "r1",
      name: " agy ",
      type: "mixed",
      listen: "127.0.0.1",
      port: 7891,
    }).success,
    false,
  );
  assert.equal(
    upsertGroupRpc.input.safeParse({
      revision: "r1",
      name: " G1 ",
      type: "select",
    }).success,
    false,
  );
  assert.equal(
    upsertRuleProviderRpc.input.safeParse({
      revision: "r1",
      name: " rp1 ",
      type: "file",
      behavior: "classical",
    }).success,
    false,
  );
  for (const delRpc of [
    deleteProviderRpc,
    deleteProxyRpc,
    deleteListenerRpc,
    deleteGroupRpc,
    deleteRuleProviderRpc,
  ]) {
    assert.equal(delRpc.input.safeParse({ revision: "r1", name: " Edge " }).success, false);
  }
  // R10-M2: saveRulesRpc allows preserved outer-padded read-only lines through transport (enforced by mutateRules)
  assert.equal(
    saveRulesRpc.input.safeParse({ revision: "r1", rules: ["MATCH,DIRECT "] }).success,
    true,
  );
  assert.equal(
    saveRulesRpc.input.safeParse({ revision: "r1", rules: ["   "] }).success,
    false,
  );
  const parsedProvFilter = upsertProviderRpc.input.parse({
    revision: "r1",
    name: "sub1",
    url: "https://example.org/sub",
    filter: " US-",
  });
  assert.equal(parsedProvFilter.filter, " US-");
  const parsedGroupFilter = upsertGroupRpc.input.parse({
    revision: "r1",
    name: "G1",
    type: "select",
    filter: " US-",
  });
  assert.equal(parsedGroupFilter.filter, " US-");

  // R7-H4, R8-H2 & R8-H4: full getStateRpc + selectProxyRpc + testDelayRpc with mocked live controller
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r7h4-"));
  const configPath = join(dir, "config.yaml");
  let selectHitCount = 0;
  let failVersionWithSecret = false;
  const liveCtrl = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/version") {
      if (failVersionWithSecret) {
        res.writeHead(500);
        res.end(JSON.stringify({ message: "controller fault on SUPER_SECRET_PROXY_NAME" }));
        return;
      }
      res.end(JSON.stringify({ version: "v1.19.32", meta: true }));
      return;
    }
    if (req.url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 17890, "allow-lan": false, "log-level": "info" }));
      return;
    }
    if (req.url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            G1: {
              type: "Selector",
              now: "SUPER_SECRET_PROXY_NAME",
              alive: true,
              all: ["SUPER_SECRET_PROXY_NAME", "SECOND_SECRET_PROXY_NAME", "DIRECT"],
            },
            SUPER_SECRET_PROXY_NAME: {
              type: "Socks5",
              alive: true,
              "dialer-proxy": "SUPER_SECRET_PROXY_NAME",
              history: [{ delay: 42 }],
            },
            SECOND_SECRET_PROXY_NAME: {
              type: "Socks5",
              alive: true,
              history: [{ delay: 88 }],
            },
            DIRECT: { type: "Direct", alive: true, history: [] },
          },
        }),
      );
      return;
    }
    if (req.url?.startsWith("/group/G1/delay")) {
      res.end(
        JSON.stringify({
          SUPER_SECRET_PROXY_NAME: 42,
          SECOND_SECRET_PROXY_NAME: 88,
          DIRECT: 10,
        }),
      );
      return;
    }
    if (req.method === "PUT" && req.url?.startsWith("/proxies/")) {
      selectHitCount += 1;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/providers/proxies") {
      res.end(
        JSON.stringify({
          providers: {
            sub1: {
              vehicleType: "HTTP",
              proxies: [{ name: "SUPER_SECRET_PROXY_NAME", type: "Shadowsocks", alive: true, history: [{ delay: 50 }] }],
            },
          },
        }),
      );
      return;
    }
    if (req.url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
      return;
    }
    if (req.url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((resolve) => liveCtrl.listen(0, "127.0.0.1", resolve));
  const ctrlPort = (liveCtrl.address() as net.AddressInfo).port;

  try {
    const yaml = `mixed-port: 17890
secret: &ctrlAddr "127.0.0.1:${ctrlPort}"
external-controller: *ctrlAddr
proxy-providers:
  sub1:
    type: http
    url: "https://airport.example.com/sub/tok"
proxies:
  - name: &secName SUPER_SECRET_PROXY_NAME
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: *secName
  - name: &secName2 SECOND_SECRET_PROXY_NAME
    type: socks5
    server: 198.51.100.2
    port: 1081
    password: *secName2
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: G1
proxy-groups:
  - name: G1
    type: select
    use:
      - sub1
    proxies:
      - *secName
      - *secName2
      - DIRECT
rules:
  - MATCH,G1
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });
    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "", mihomoBinary: "" },
    }));
    const fullState = await harness.invoke<{
      resolved: { controllerUrl: string };
      live: { reachable: boolean; error: string | null };
      groups: Array<{
        name: string;
        live: {
          all: Array<{ name: string; masked?: boolean; selected?: boolean }>;
        } | null;
      }>;
    }>(getStateRpc, {});
    const json = JSON.stringify(fullState);
    assert.ok(!json.includes("SUPER_SECRET_PROXY_NAME"));
    assert.ok(!json.includes("SECOND_SECRET_PROXY_NAME"));
    // R8-H4: resolved.controllerUrl is also sanitized when external-controller aliases a sensitive scalar
    assert.ok(!json.includes(`127.0.0.1:${ctrlPort}`));
    assert.equal(fullState.live.reachable, true);

    // R8-H2: masked live members carry distinct masked/selected metadata and cannot be submitted as controller names
    const members = fullState.groups[0].live!.all;
    assert.equal(members[0].masked, true);
    assert.equal(members[0].selected, true);
    assert.equal(members[1].masked, true);
    assert.equal(members[1].selected, false);
    assert.equal(members[2].masked, false);
    assert.equal(members[2].selected, false);

    await assert.rejects(
      () => harness.invoke(selectProxyRpc, { group: "G1", proxy: "••••••••" }),
      /脱敏占位节点/,
    );
    assert.equal(selectHitCount, 0);

    // R8-H2: multiple masked delay keys do not overwrite one another
    const delayRes = await harness.invoke<{ delays: Record<string, number | null> }>(
      testDelayRpc,
      { kind: "group", name: "G1" },
    );
    const delayJson = JSON.stringify(delayRes);
    assert.ok(!delayJson.includes("SUPER_SECRET_PROXY_NAME"));
    assert.ok(!delayJson.includes("SECOND_SECRET_PROXY_NAME"));
    assert.equal(Object.keys(delayRes.delays).length, 3);

    // R8-H4: controller-derived error messages are sanitized too
    failVersionWithSecret = true;
    const errState = await harness.invoke<{ live: { reachable: boolean; error: string | null } }>(
      getStateRpc,
      {},
    );
    assert.equal(errState.live.reachable, false);
    assert.ok(errState.live.error);
    assert.ok(!errState.live.error.includes("SUPER_SECRET_PROXY_NAME"));
    assert.ok(!errState.live.error.includes(`127.0.0.1:${ctrlPort}`));
  } finally {
    liveCtrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R9-H2, R9-H4, R9-M2, R9-M3 & R9-M4: comma RPC guard, universal controller error sanitization, collision-free delay keys, selectionToken, and provenance-based controller URL masking", async () => {
  // R9-H2: RPC identifier contracts reject commas
  assert.equal(
    upsertProxyRpc.input.safeParse({
      revision: "r1",
      name: "DIRECT,no-resolve",
      type: "socks5",
      server: "198.51.100.1",
      port: 1080,
    }).success,
    false,
  );

  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r9-"));
  const configPath = join(dir, "config.yaml");
  let activeMember = "SUPER_SECRET_A";
  let delayOrder: "literal-first" | "masked-first" = "literal-first";
  const settingsSecret = "SETTINGS_OVERRIDE_SECRET_999";

  const ctrl = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/version") {
      res.end(JSON.stringify({ version: "v1.19.32", meta: true }));
      return;
    }
    if (req.url === "/configs" && req.method === "GET") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 17890, "allow-lan": false, "log-level": "info" }));
      return;
    }
    if (req.url === "/configs" && req.method === "PATCH") {
      res.writeHead(500);
      res.end(JSON.stringify({ message: `patch failed for SUPER_SECRET_A and ${settingsSecret}` }));
      return;
    }
    if (req.url?.startsWith("/providers/proxies/") && req.method === "PUT") {
      res.writeHead(500);
      res.end(JSON.stringify({ message: `provider fault SUPER_SECRET_A ${settingsSecret}` }));
      return;
    }
    if (req.url?.startsWith("/connections") && req.method === "DELETE") {
      res.writeHead(500);
      res.end(JSON.stringify({ message: `close fault SUPER_SECRET_A ${settingsSecret}` }));
      return;
    }
    if (req.url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            G1: {
              type: "Selector",
              now: activeMember,
              alive: true,
              all: ["SUPER_SECRET_A", "SUPER_SECRET_B", "•••••••• #1"],
            },
            SUPER_SECRET_A: { type: "Socks5", alive: true, history: [{ delay: 30 }] },
            SUPER_SECRET_B: { type: "Socks5", alive: true, history: [{ delay: 40 }] },
            "•••••••• #1": { type: "Direct", alive: true, history: [{ delay: 5 }] },
          },
        }),
      );
      return;
    }
    if (req.url?.startsWith("/group/G1/delay")) {
      const payload =
        delayOrder === "literal-first"
          ? { "•••••••• #1": 5, SUPER_SECRET_A: 30, SUPER_SECRET_B: 40 }
          : { SUPER_SECRET_A: 30, SUPER_SECRET_B: 40, "•••••••• #1": 5 };
      res.end(JSON.stringify(payload));
      return;
    }
    if (req.url === "/providers/proxies" || req.url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
      return;
    }
    if (req.url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", resolve));
  const port = (ctrl.address() as net.AddressInfo).port;

  try {
    // R9-M4: mixed-case hostname `LocalHost:<port>` aliased to `secret` normalizes to `http://localhost:<port>`
    const yaml = `mixed-port: 17890
secret: &mixedHost "LocalHost:${port}"
external-controller: *mixedHost
proxies:
  - name: &sa SUPER_SECRET_A
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: *sa
  - name: &sb SUPER_SECRET_B
    type: socks5
    server: 198.51.100.2
    port: 1081
    password: *sb
proxy-groups:
  - name: G1
    type: select
    proxies:
      - *sa
      - *sb
rules:
  - MATCH,G1
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: settingsSecret, mihomoBinary: "" },
    }));

    // R9-M4: provenance masks normalized origin even when hostname casing changed
    const stateA = await harness.invoke<{
      resolved: { controllerUrl: string };
      groups: Array<{ live: { now: string | null; selectionToken?: string } | null }>;
    }>(getStateRpc, {});
    assert.equal(stateA.resolved.controllerUrl, "http://••••••••");
    assert.ok(!JSON.stringify(stateA).toLowerCase().includes(`localhost:${port}`));

    // R9-M3: switching between two distinct masked members produces distinct non-sensitive selectionTokens
    const tokenA = stateA.groups[0].live?.selectionToken ?? "";
    assert.ok(tokenA.length > 0);
    assert.ok(!tokenA.includes("SUPER_SECRET"));
    activeMember = "SUPER_SECRET_B";
    const stateB = await harness.invoke<{
      groups: Array<{ live: { now: string | null; selectionToken?: string } | null }>;
    }>(getStateRpc, {});
    const tokenB = stateB.groups[0].live?.selectionToken ?? "";
    assert.equal(stateA.groups[0].live?.now, "••••••••");
    assert.equal(stateB.groups[0].live?.now, "••••••••");
    assert.notEqual(tokenA, tokenB);

    // R9-M4: separately configured controllerUrl override is preserved
    const overrideHarness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: {
        configPath,
        controllerUrl: `http://127.0.0.1:${port}`,
        secret: settingsSecret,
        mihomoBinary: "",
      },
    }));
    const overrideState = await overrideHarness.invoke<{ resolved: { controllerUrl: string } }>(
      getStateRpc,
      {},
    );
    assert.equal(overrideState.resolved.controllerUrl, `http://127.0.0.1:${port}`);

    // R9-M2: collision-free delay keys in BOTH enumeration orders when literal `•••••••• #1` exists
    for (const order of ["literal-first", "masked-first"] as const) {
      delayOrder = order;
      const delayRes = await overrideHarness.invoke<{ delays: Record<string, number | null> }>(
        testDelayRpc,
        { kind: "group", name: "G1" },
      );
      assert.equal(Object.keys(delayRes.delays).length, 3);
      assert.equal(delayRes.delays["•••••••• #1"], 5);
      assert.ok(!JSON.stringify(delayRes).includes("SUPER_SECRET_"));
    }

    // R9-H4: updateProviderRpc, non-persistent setModeRpc, and closeConnectionRpc all sanitize controller errors
    for (const invokeErr of [
      () => overrideHarness.invoke(setModeRpc, { mode: "direct", persist: false }),
      () => overrideHarness.invoke(updateProviderRpc, { kind: "proxy", name: "sub1" }),
      () => overrideHarness.invoke(closeConnectionRpc, { all: true }),
    ]) {
      await assert.rejects(invokeErr, (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes("SUPER_SECRET_A"));
        assert.ok(!msg.includes(settingsSecret));
        return true;
      });
    }
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R10-H2, R10-H3 & R10-M4: short controller secrets in errors, live chain effective-map redaction, and __proto__ delay key preservation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r10-"));
  const configPath = join(dir, "config.yaml");
  const shortSecret = "abc";
  const liveNodeSecret = "LIVE_ONLY_SETTINGS_SECRET";
  let activeSettingsSecret = shortSecret;

  const ctrl = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/version") {
      res.end(JSON.stringify({ version: "v1.19.32", meta: true }));
      return;
    }
    if (req.url === "/configs" && req.method === "GET") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 17890, "allow-lan": false, "log-level": "info" }));
      return;
    }
    if (req.url === "/configs" && req.method === "PATCH") {
      res.writeHead(401);
      res.end(JSON.stringify({ message: `invalid credential ${activeSettingsSecret}` }));
      return;
    }
    if (req.url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            G1: {
              type: "Selector",
              now: liveNodeSecret,
              alive: true,
              all: [liveNodeSecret, "__proto__"],
            },
            [liveNodeSecret]: { type: "Socks5", alive: true, history: [{ delay: 25 }] },
            __proto__: { type: "Direct", alive: true, history: [{ delay: 7 }] },
          },
        }),
      );
      return;
    }
    if (req.url?.startsWith("/group/G1/delay")) {
      res.end(`{"__proto__":42,"${liveNodeSecret}":25}`);
      return;
    }
    if (req.url === "/providers/proxies" || req.url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
      return;
    }
    if (req.url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", resolve));
  const port = (ctrl.address() as net.AddressInfo).port;

  try {
    const yaml = `mixed-port: 17890
external-controller: 127.0.0.1:${port}
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: G1
proxy-groups:
  - name: G1
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,G1
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    // R10-H2: short 3-char secret `abc` is unconditionally redacted from controller error diagnostics
    const shortHarness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: shortSecret, mihomoBinary: "" },
    }));
    await assert.rejects(
      () => shortHarness.invoke(setModeRpc, { mode: "direct", persist: false }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(shortSecret));
        return true;
      },
    );

    // R10-H3: buildChainSummaries uses effectiveRedactionMap so chains[].hops[].activeNode masks settings.secret
    activeSettingsSecret = liveNodeSecret;
    const liveHarness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: liveNodeSecret, mihomoBinary: "" },
    }));
    const fullState = await liveHarness.invoke<Record<string, unknown>>(getStateRpc, {});
    assert.ok(!JSON.stringify(fullState).includes(liveNodeSecret));

    // R10-M4: literal delay key `__proto__` is preserved through handler AND testDelayRpc.output schema
    const delayRaw = await liveHarness.invoke<{ ok: boolean; delays: Record<string, number | null>; message: string }>(
      testDelayRpc,
      { kind: "group", name: "G1" },
    );
    const delayParsed = testDelayRpc.output.parse(delayRaw);
    assert.equal(Object.keys(delayParsed.delays).length, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(delayParsed.delays, "__proto__"), true);
    assert.equal(delayParsed.delays["__proto__"], 42);
    assert.ok(!JSON.stringify(delayParsed).includes(liveNodeSecret));
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R11-M1, R11-M5, R11-H2 & provider node live delays in group members", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r11-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "fake-mihomo");
  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  let failReload = false;
  let returnPrefixAbError = false;
  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (returnPrefixAbError) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("invalid credential=prefix_ab");
      return;
    }
    if (req.method === "PUT" && url.startsWith("/configs")) {
      if (failReload) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("reload rejected");
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      // Simulate real Mihomo behavior: provider nodes are absent from top-level /proxies
      res.end(
        JSON.stringify({
          proxies: {
            "US-HOP": {
              name: "US-HOP",
              type: "Selector",
              now: "US-Node-1",
              alive: true,
              all: ["US-Node-1", "US-Node-2"],
            },
          },
        }),
      );
    } else if (url === "/providers/proxies") {
      res.end(
        JSON.stringify({
          providers: {
            sub1: {
              name: "sub1",
              vehicleType: "HTTP",
              proxies: [
                {
                  name: "US-Node-1",
                  type: "Vless",
                  alive: true,
                  history: [{ time: "2026-12-22T00:00:00Z", delay: 153 }],
                },
                {
                  name: "US-Node-2",
                  type: "Vless",
                  alive: false,
                  history: [{ time: "2026-12-22T00:00:00Z", delay: 0 }],
                },
              ],
            },
          },
        }),
      );
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
proxy-providers:
  sub1:
    type: http
    url: https://example.org/sub1
proxy-groups:
  - name: US-HOP
    type: select
    use:
      - sub1
  - name: SETTINGS_SECRET_GRP
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,SETTINGS_SECRET_GRP
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "SETTINGS_SECRET_GRP", mihomoBinary: mihomoBin },
    }));

    // Provider-sourced group members resolve live delay & tested status from /providers/proxies
    const state = await harness.invoke<{
      resolved: { revision: string };
      groups: Array<{
        name: string;
        live: { all: Array<{ name: string; delay: number | null; tested?: boolean; alive: boolean }> } | null;
      }>;
    }>(getStateRpc, {});
    const hop = state.groups.find((g) => g.name === "US-HOP");
    assert.ok(hop?.live);
    assert.equal(hop.live.all[0].name, "US-Node-1");
    assert.equal(hop.live.all[0].delay, 153);
    assert.equal(hop.live.all[0].tested, true);
    assert.equal(hop.live.all[0].alive, true);
    assert.equal(hop.live.all[1].name, "US-Node-2");
    assert.equal(hop.live.all[1].delay, null);
    assert.equal(hop.live.all[1].tested, true);
    assert.equal(hop.live.all[1].alive, false);

    // R11-H2: getRawYamlRpc masks literal references matching settings.secret
    const rawPreview = await harness.invoke<{ yaml: string }>(getRawYamlRpc, {
      includeSecrets: false,
    });
    assert.ok(!rawPreview.yaml.includes("SETTINGS_SECRET_GRP"));

    // R11-M5: persisted setModeRpc returns reloaded: false when reload fails after disk write
    failReload = true;
    const modeRes = await harness.invoke(setModeRpc, {
      mode: "global",
      persist: true,
      revision: state.resolved.revision,
    });
    const parsedModeRes = setModeRpc.output.parse(modeRes);
    assert.equal(parsedModeRes.persisted, true);
    assert.equal(parsedModeRes.reloaded, false);

    // R11-M1: 2-char secret `ab` embedded in `prefix_ab` is stripped unconditionally from controller errors
    returnPrefixAbError = true;
    const shortSecretHarness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "ab", mihomoBinary: mihomoBin },
    }));
    await assert.rejects(
      () => shortSecretHarness.invoke(setModeRpc, { mode: "direct", persist: false }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes("ab"));
        return true;
      },
    );
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R12-H1, R12-H5 & R12-M2: chain provider redaction, settings-only mutator guards, and prototype-named provider members", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r12-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "fake-mihomo");
  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  const secretName = "EXT_SECRET_R12";
  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            "PROTO-GRP": {
              name: "PROTO-GRP",
              type: "Selector",
              now: "constructor",
              alive: true,
              all: ["constructor", "__proto__"],
            },
          },
        }),
      );
    } else if (url === "/providers/proxies") {
      res.end(
        JSON.stringify({
          providers: {
            [secretName]: {
              name: secretName,
              vehicleType: "HTTP",
              proxies: [
                {
                  name: "constructor",
                  type: "Vless",
                  alive: true,
                  history: [{ time: "2026-12-22T00:00:00Z", delay: 88 }],
                },
                {
                  name: "__proto__",
                  type: "Vless",
                  alive: true,
                  history: [{ time: "2026-12-22T00:00:00Z", delay: 99 }],
                },
              ],
            },
          },
        }),
      );
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
proxy-providers:
  ${secretName}:
    type: http
    url: https://example.org/sub
  ordinary:
    type: http
    url: https://example.org/ordinary
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: PROTO-GRP
proxy-groups:
  - name: PROTO-GRP
    type: select
    use:
      - ${secretName}
  - name: ${secretName}
    type: select
    use:
      - ordinary
sub-rules:
  ${secretName}:
    - MATCH,DIRECT
  "••••••••":
    - MATCH,REJECT
rules:
  - MATCH,PROTO-GRP
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: secretName, mihomoBinary: mihomoBin },
    }));

    const state = await harness.invoke<{
      resolved: { revision: string };
      groups: Array<{
        name: string;
        live: { all: Array<{ name: string; delay: number | null; tested?: boolean; alive: boolean }> } | null;
      }>;
    }>(getStateRpc, {});

    // R12-H1: serialized getStateRpc output excludes secret-matching provider name from chains[].hops[].detail
    assert.ok(!JSON.stringify(state).includes(secretName));

    // R12-M2: provider-only nodes named `constructor` and `__proto__` resolve real live latency
    const protoGrp = state.groups.find((g) => g.name === "PROTO-GRP");
    assert.ok(protoGrp?.live);
    const ctorNode = protoGrp.live.all.find((n) => n.name === "constructor");
    const protoNode = protoGrp.live.all.find((n) => n.name === "__proto__");
    assert.equal(ctorNode?.delay, 88);
    assert.equal(ctorNode?.alive, true);
    assert.equal(ctorNode?.tested, true);
    assert.equal(protoNode?.delay, 99);
    assert.equal(protoNode?.alive, true);
    assert.equal(protoNode?.tested, true);

    // R12-H5: RPC mutators enforce settings-only secret redactions
    await assert.rejects(
      () =>
        harness.invoke(upsertListenerRpc, {
          revision: state.resolved.revision,
          originalName: "app",
          name: "app",
          type: "mixed",
          listen: "127.0.0.1",
          port: 7891,
          rule: "••••••••",
        }),
      /脱敏占位标签冲突/,
    );
    await assert.rejects(
      () =>
        harness.invoke(deleteProviderRpc, {
          revision: state.resolved.revision,
          name: "ordinary",
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(secretName));
        assert.ok(msg.includes("••••••••"));
        return true;
      },
    );
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R13-H3 & R13-H4: cache path masking in getStateRpc and validator diagnostic sanitization", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r13-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "echo-mihomo");
  const extSecret = "EXT_SECRET_R13";
  const urlToken = "SECRET_URL_TOK_R13";
  await writeFile(
    mihomoBin,
    `#!/usr/bin/env sh
echo "ok ${extSecret} https://example.org/sub/${urlToken}?token=${urlToken}"
echo "err ${extSecret} https://example.org/sub/${urlToken}?token=${urlToken}" >&2
if grep -q "FAIL_NOW" "$5"; then
  exit 1
fi
exit 0
`,
    { encoding: "utf8", mode: 0o755 },
  );

  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "PUT" && url.startsWith("/configs")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      res.end(JSON.stringify({ proxies: {} }));
    } else if (url === "/providers/proxies") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
proxy-providers:
  ${extSecret}:
    type: http
    url: https://example.org/sub/${urlToken}?token=${urlToken}
    path: ./providers/${extSecret}.yaml
rules:
  - MATCH,DIRECT
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: extSecret, mihomoBinary: mihomoBin },
    }));

    // R13-H3: generated cache path is masked in serialized getStateRpc output
    const state = await harness.invoke<{ resolved: { revision: string } }>(getStateRpc, {});
    assert.ok(!JSON.stringify(state).includes(extSecret));
    assert.ok(!JSON.stringify(state).includes(urlToken));

    // R13-H4: validateYamlRpc masks stdout/stderr on both success and failure
    const valOk = await harness.invoke<{ ok: boolean; output: string }>(validateYamlRpc, {
      yaml,
    });
    assert.equal(valOk.ok, true);
    assert.ok(!valOk.output.includes(extSecret));
    assert.ok(!valOk.output.includes(urlToken));

    const valFail = await harness.invoke<{ ok: boolean; output: string }>(validateYamlRpc, {
      yaml: `${yaml}# FAIL_NOW\n`,
    });
    assert.equal(valFail.ok, false);
    assert.ok(!valFail.output.includes(extSecret));
    assert.ok(!valFail.output.includes(urlToken));

    // R13-H4: failing saveRawYamlRpc sanitizes validator stderr
    await assert.rejects(
      () =>
        harness.invoke(saveRawYamlRpc, {
          revision: state.resolved.revision,
          yaml: `${yaml}# FAIL_NOW\n`,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(extSecret));
        assert.ok(!msg.includes(urlToken));
        return true;
      },
    );

    // R13-H4: failing reloadConfigRpc sanitizes validator stderr
    await writeFile(configPath, `${yaml}# FAIL_NOW\n`, { encoding: "utf8", mode: 0o600 });
    await assert.rejects(
      () => harness.invoke(reloadConfigRpc, {}),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(extSecret));
        assert.ok(!msg.includes(urlToken));
        return true;
      },
    );
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R17-H3: structurally masked entity identities propagate to live projections, chains, and saveRulesRpc round-trip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r17-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "ok-mihomo");
  const rawEntity = "./providers/abc-1a2b3c4d-2.yaml";
  const expectedMask = "./providers/••••••••-••••••••-2.yaml";

  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "PUT" && url.startsWith("/configs")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            [rawEntity]: { type: "Socks5", alive: true, history: [{ delay: 42 }] },
            G1: { type: "Selector", alive: true, now: rawEntity, all: [rawEntity] },
          },
        }),
      );
    } else if (url === "/providers/proxies") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
secret: abc
proxy-providers:
  abc:
    type: http
    url: https://example.org/abc
    path: &cache ${rawEntity}
proxies:
  - name: *cache
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: 1a2b3c4d
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: ${rawEntity}
proxy-groups:
  - name: G1
    type: select
    proxies:
      - ${rawEntity}
rules:
  - MATCH,${rawEntity}
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "", mihomoBinary: mihomoBin },
    }));

    const state = await harness.invoke<{
      resolved: { revision: string };
      groups: Array<{
        name: string;
        live: { now: string | null; all: Array<{ name: string; masked: boolean }> } | null;
      }>;
      chains: Array<{ boundProxy: string; hops: Array<{ name: string; alive: boolean | null }> }>;
      rules: Array<{ raw: string; editable: boolean }>;
    }>(getStateRpc, {});

    const serialized = JSON.stringify(state);
    assert.ok(!serialized.includes("abc-"));
    assert.ok(!serialized.includes("1a2b3c4d"));
    assert.equal(state.chains[0].boundProxy, expectedMask);
    assert.equal(state.chains[0].hops[1].name, expectedMask);
    assert.equal(state.chains[0].hops[1].alive, true);
    assert.equal(state.groups[0].live?.now, expectedMask);
    assert.equal(state.groups[0].live?.all[0].name, expectedMask);
    assert.equal(state.groups[0].live?.all[0].masked, true);
    assert.equal(state.rules[0].raw, `MATCH,${expectedMask}`);
    assert.equal(state.rules[0].editable, false);

    // Round-trip saveRulesRpc preserves the original disk rule line
    await harness.invoke(saveRulesRpc, {
      revision: state.resolved.revision,
      rules: ["DOMAIN,example.com,DIRECT", `MATCH,${expectedMask}`],
      sourceIndices: [null, 0],
    });
    const afterDisk = await readFile(configPath, "utf8");
    assert.ok(afterDisk.includes(`- MATCH,${rawEntity}`));
    assert.ok(!afterDisk.includes(expectedMask));
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R18-H3: nested derived path mappings stay consistent across getStateRpc, live projections, and saveRulesRpc", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r18-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "ok-mihomo");
  const rawEntity = "abc.yaml.bak/abc.yaml";
  const expectedMask = "••••••••.yaml.bak/••••••••.yaml";

  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "PUT" && url.startsWith("/configs")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            [rawEntity]: { type: "Socks5", alive: true, history: [{ delay: 33 }] },
            G1: { type: "Selector", alive: true, now: rawEntity, all: [rawEntity] },
          },
        }),
      );
    } else if (url === "/providers/proxies") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
secret: abc
proxy-providers:
  p1:
    type: file
    path: abc.yaml
  p2:
    type: file
    path: ${rawEntity}
proxies:
  - name: ${rawEntity}
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: ${rawEntity}
proxy-groups:
  - name: G1
    type: select
    proxies:
      - ${rawEntity}
rules:
  - MATCH,${rawEntity}
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "", mihomoBinary: mihomoBin },
    }));

    const state = await harness.invoke<{
      resolved: { revision: string };
      groups: Array<{
        live: { now: string | null; all: Array<{ name: string; masked: boolean }> } | null;
      }>;
      chains: Array<{ boundProxy: string; hops: Array<{ name: string; alive: boolean | null }> }>;
      rules: Array<{ raw: string; editable: boolean }>;
    }>(getStateRpc, {});

    assert.ok(!JSON.stringify(state).includes("abc.yaml"));
    assert.equal(state.chains[0].boundProxy, expectedMask);
    assert.equal(state.groups[0].live?.now, expectedMask);
    assert.equal(state.groups[0].live?.all[0].name, expectedMask);
    assert.equal(state.rules[0].raw, `MATCH,${expectedMask}`);
    assert.equal(state.rules[0].editable, false);

    await harness.invoke(saveRulesRpc, {
      revision: state.resolved.revision,
      rules: ["DOMAIN,example.com,DIRECT", state.rules[0].raw],
      sourceIndices: [null, 0],
    });
    const afterDisk = await readFile(configPath, "utf8");
    assert.ok(afterDisk.includes(`- MATCH,${rawEntity}`));
    assert.ok(!afterDisk.includes(expectedMask));
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R19-H4: placeholder-collision password keeps getStateRpc, live projections, preview, and indexed saveRulesRpc aligned", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r19-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "ok-mihomo");
  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "PUT" && url.startsWith("/configs")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            "abc.yaml": { type: "Socks5", alive: true, history: [{ delay: 25 }] },
            G1: { type: "Selector", alive: true, now: "abc.yaml", all: ["abc.yaml"] },
          },
        }),
      );
    } else if (url === "/providers/proxies") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
secret: abc
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: "••••••••.yaml"
  - name: abc.yaml
    type: socks5
    server: 198.51.100.2
    port: 1081
proxy-providers:
  p:
    type: file
    path: abc.yaml
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: abc.yaml
proxy-groups:
  - name: G1
    type: select
    proxies:
      - abc.yaml
rules:
  - MATCH,abc.yaml
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "", mihomoBinary: mihomoBin },
    }));

    const state = await harness.invoke<{
      resolved: { revision: string };
      groups: Array<{
        live: { now: string | null; all: Array<{ name: string; masked: boolean }> } | null;
      }>;
      chains: Array<{ boundProxy: string; hops: Array<{ name: string; alive: boolean | null }> }>;
      rules: Array<{ raw: string; editable: boolean }>;
    }>(getStateRpc, {});

    const serialized = JSON.stringify(state);
    assert.ok(!serialized.includes("abc.yaml"));
    assert.ok(!serialized.includes("••••••••.yaml"));
    assert.equal(state.chains[0].boundProxy, "••••••••");
    assert.equal(state.groups[0].live?.now, "••••••••");
    assert.equal(state.groups[0].live?.all[0].name, "••••••••");
    assert.equal(state.rules[0].raw, "MATCH,••••••••");
    assert.equal(state.rules[0].editable, false);

    const preview = await harness.invoke<{ yaml: string }>(getRawYamlRpc, {});
    assert.ok(!preview.yaml.includes("abc.yaml"));
    assert.ok(!preview.yaml.includes("••••••••.yaml"));

    await harness.invoke(saveRulesRpc, {
      revision: state.resolved.revision,
      rules: ["DOMAIN,example.com,DIRECT", state.rules[0].raw],
      sourceIndices: [null, 0],
    });
    const afterDisk = await readFile(configPath, "utf8");
    assert.ok(afterDisk.includes("- MATCH,abc.yaml"));
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("R20-H2 & R20-H3: reconciled colon credentials and pathless placeholder collisions stay aligned across getStateRpc, live projections, preview, and saveRulesRpc", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-r20-"));
  const configPath = join(dir, "config.yaml");
  const mihomoBin = join(dir, "ok-mihomo");
  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "PUT" && url.startsWith("/configs")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") {
      res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    } else if (url === "/configs") {
      res.end(JSON.stringify({ mode: "rule", "mixed-port": 7890, "allow-lan": false }));
    } else if (url === "/proxies") {
      res.end(
        JSON.stringify({
          proxies: {
            "alice:pw": { type: "Socks5", alive: true, history: [{ delay: 20 }] },
            "abcd.yaml": { type: "Socks5", alive: true, history: [{ delay: 30 }] },
            G1: {
              type: "Selector",
              alive: true,
              now: "alice:pw",
              all: ["alice:pw", "abcd.yaml"],
            },
          },
        }),
      );
    } else if (url === "/providers/proxies") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/providers/rules") {
      res.end(JSON.stringify({ providers: {} }));
    } else if (url === "/rules") {
      res.end(JSON.stringify({ rules: [] }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const yaml = `mixed-port: 7890
mode: rule
external-controller: 127.0.0.1:${port}
secret: alice
authentication:
  - "alice:pw"
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: abcd
  - name: P2
    type: socks5
    server: 198.51.100.2
    port: 1081
    password: "••••••••.yaml"
  - name: alice:pw
    type: socks5
    server: 198.51.100.3
    port: 1082
  - name: abcd.yaml
    type: socks5
    server: 198.51.100.4
    port: 1083
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: alice:pw
proxy-groups:
  - name: G1
    type: select
    proxies:
      - alice:pw
      - abcd.yaml
rules:
  - DOMAIN,one.example,alice:pw
  - MATCH,abcd.yaml
`;
    await writeFile(configPath, yaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(async () => ({
      status: "ready",
      revision: "r1",
      values: { configPath, controllerUrl: "", secret: "", mihomoBinary: mihomoBin },
    }));

    const state = await harness.invoke<{
      resolved: { revision: string };
      groups: Array<{
        live: { now: string | null; all: Array<{ name: string; masked: boolean }> } | null;
      }>;
      chains: Array<{ boundProxy: string; hops: Array<{ name: string; alive: boolean | null }> }>;
      rules: Array<{ raw: string; editable: boolean }>;
    }>(getStateRpc, {});

    const serialized = JSON.stringify(state);
    assert.ok(!serialized.includes("alice"));
    assert.ok(!serialized.includes("abcd.yaml"));
    assert.ok(!serialized.includes("••••••••.yaml"));
    assert.equal(state.chains[0].boundProxy, "••••••••:••••");
    assert.equal(state.groups[0].live?.now, "••••••••:••••");
    assert.deepEqual(
      state.groups[0].live?.all.map((m) => m.name),
      ["••••••••:••••", "••••••••"],
    );
    assert.equal(state.rules[0].raw, "DOMAIN,one.example,••••••••:••••");
    assert.equal(state.rules[1].raw, "MATCH,••••••••");

    const preview = await harness.invoke<{ yaml: string }>(getRawYamlRpc, {});
    assert.ok(!preview.yaml.includes("alice"));
    assert.ok(!preview.yaml.includes("abcd.yaml"));
    assert.ok(!preview.yaml.includes("••••••••.yaml"));

    await harness.invoke(saveRulesRpc, {
      revision: state.resolved.revision,
      rules: [state.rules[0].raw, "DOMAIN,two.example,DIRECT", state.rules[1].raw],
      sourceIndices: [0, null, 1],
    });
    const afterDisk = await readFile(configPath, "utf8");
    assert.ok(afterDisk.includes("- DOMAIN,one.example,alice:pw"));
    assert.ok(afterDisk.includes("- MATCH,abcd.yaml"));
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Local user isolation RPC lifecycle: enable, port edit auto-sync, rotate-certs, and disable with port handover", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-iso-rpc-"));
  const homeDir = join(dir, "home");
  const configDir = join(homeDir, ".config", "mihomo");
  const configPath = join(configDir, "config.yaml");
  const mihomoBin = join(dir, "ok-mihomo");

  await writeFile(mihomoBin, "#!/usr/bin/env sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });

  let reloadCount = 0;
  const ctrl = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "PUT" && url.startsWith("/configs")) {
      reloadCount += 1;
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url === "/version") res.end(JSON.stringify({ version: "1.19.0", meta: true }));
    else if (url === "/configs") res.end(JSON.stringify({ mode: "rule", "allow-lan": false }));
    else if (url === "/proxies") res.end(JSON.stringify({ proxies: {} }));
    else if (url === "/providers/proxies") res.end(JSON.stringify({ providers: {} }));
    else if (url === "/providers/rules") res.end(JSON.stringify({ providers: {} }));
    else if (url === "/rules") res.end(JSON.stringify({ rules: [] }));
    else res.end(JSON.stringify({}));
  });
  await new Promise<void>((resolve) => ctrl.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctrl.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  let serviceActive = false;
  let serviceEnabled = false;
  const events: string[] = [];
  const realDeps = createDefaultIsolationDeps({ homeDir });

  try {
    await import("node:fs/promises").then((fs) => fs.mkdir(configDir, { recursive: true }));
    const initialYaml = `mixed-port: 27364
allow-lan: false
bind-address: 127.0.0.1
mode: rule
external-controller: 127.0.0.1:${port}
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 27365
rules:
  - MATCH,DIRECT
`;
    await writeFile(configPath, initialYaml, { encoding: "utf8", mode: 0o600 });

    const harness = createHarness(
      async () => ({
        status: "ready",
        revision: "r1",
        values: {
          configPath,
          controllerUrl: "",
          secret: "",
          mihomoBinary: mihomoBin,
          defaultLocalIsolation: true,
        },
      }),
      {
        platform: "linux",
        homeDir,
        uid: 1000,
        execCmd: async (cmd, args): Promise<ExecResult> => {
          if (cmd === realDeps.opensslBin || cmd === realDeps.pythonBin) {
            return realDeps.execCmd(cmd, args);
          }
          if (cmd === "systemctl") {
            const action = args[1] ?? "";
            events.push(`systemctl:${action}`);
            if (action === "is-active") {
              return { stdout: serviceActive ? "active\n" : "inactive\n", stderr: "", exitCode: serviceActive ? 0 : 3 };
            }
            if (action === "is-enabled") {
              return { stdout: serviceEnabled ? "enabled\n" : "disabled\n", stderr: "", exitCode: serviceEnabled ? 0 : 1 };
            }
            if (action === "enable") serviceEnabled = true;
            if (action === "disable") serviceEnabled = false;
            if (action === "restart" || action === "start") serviceActive = true;
            if (action === "stop") serviceActive = false;
            return { stdout: "", stderr: "", exitCode: 0 };
          }
          return { stdout: "", stderr: "unexpected", exitCode: 1 };
        },
        verifyPortOpen: async () => true,
      },
    );

    // 1) Initial state shows supported + defaultLocalIsolation === true + 1 unisolated listener + mixed-port
    const s0 = await harness.invoke<{
      resolved: { revision: string; defaultLocalIsolation: boolean };
      localIsolation: {
        supported: boolean;
        serviceActive: boolean;
        unisolatedListenerCount: number;
        hasGlobalMixedPort: boolean;
      };
    }>(getStateRpc, {});
    assert.equal(s0.resolved.defaultLocalIsolation, true);
    assert.equal(s0.localIsolation.supported, true);
    assert.equal(s0.localIsolation.serviceActive, false);
    assert.equal(s0.localIsolation.unisolatedListenerCount, 1);
    assert.equal(s0.localIsolation.hasGlobalMixedPort, true);

    // 2) Enable isolation: creates certs, migrates mixed-port & listeners, adds secret, starts gate
    const enabled = await harness.invoke<{ ok: boolean; revision: string }>(
      manageLocalIsolationRpc,
      { action: "enable", revision: s0.resolved.revision },
    );
    assert.equal(enabled.ok, true);
    assert.equal(serviceActive, true);
    assert.equal(serviceEnabled, true);

    const s1 = await harness.invoke<{
      resolved: { revision: string; hasSecret: boolean };
      localIsolation: { inSync: boolean; expectedRoutes: Array<{ port: number }> };
    }>(getStateRpc, {});
    assert.equal(s1.resolved.hasSecret, true);
    assert.equal(s1.localIsolation.inSync, true);
    assert.deepEqual(
      s1.localIsolation.expectedRoutes.map((r) => r.port),
      [27364, 27365],
    );

    // 3) Editing isolated listener port auto-syncs gate routes to new port
    const edited = await harness.invoke<{ ok: boolean; revision: string }>(upsertListenerRpc, {
      revision: s1.resolved.revision,
      originalName: "app",
      name: "app",
      type: "mixed",
      listen: "127.0.0.2",
      port: 27368,
      localIsolation: true,
    });
    assert.equal(edited.ok, true);
    const s2 = await harness.invoke<{
      resolved: { revision: string };
      localIsolation: { inSync: boolean; expectedRoutes: Array<{ port: number }> };
    }>(getStateRpc, {});
    assert.equal(s2.localIsolation.inSync, true);
    assert.deepEqual(
      s2.localIsolation.expectedRoutes.map((r) => r.port),
      [27364, 27368],
    );

    // 4) Rotate certs reloads Mihomo and restarts gate
    const reloadsBefore = reloadCount;
    const rotated = await harness.invoke<{ ok: boolean }>(manageLocalIsolationRpc, {
      action: "rotate-certs",
    });
    assert.equal(rotated.ok, true);
    assert.ok(reloadCount > reloadsBefore);

    // 5) Disable isolation stops gate BEFORE reload and restores 127.0.0.1 listeners
    const disabled = await harness.invoke<{ ok: boolean }>(manageLocalIsolationRpc, {
      action: "disable",
      revision: s2.resolved.revision,
    });
    assert.equal(disabled.ok, true);
    assert.equal(serviceActive, false);
    const afterDisk = await readFile(configPath, "utf8");
    assert.ok(afterDisk.includes("listen: 127.0.0.1"));
    assert.ok(!afterDisk.includes("client-auth-cert:"));
    assert.ok(events.includes("systemctl:stop"));
  } finally {
    ctrl.close();
    await rm(dir, { recursive: true, force: true });
  }
});
