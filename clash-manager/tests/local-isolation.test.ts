import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CERT_FILENAMES,
  LOCAL_ACCESS_SERVICE_NAME,
  createDefaultIsolationDeps,
  deriveIsolatedRoutes,
  ensureHelperScript,
  ensureMtlsCertificates,
  getLocalAccessPaths,
  inspectLocalIsolationStatus,
  inspectMtlsCertificates,
  parseUnitRoutes,
  renderSystemdUnit,
  rotateMtlsCertificates,
  syncLocalAccessService,
  type ExecResult,
} from "../server/local-isolation.ts";
import {
  mutateSetAllLocalIsolation,
  mutateUpsertListener,
  parseConfigSummary,
} from "../server/yaml-config.ts";

test("mutateSetAllLocalIsolation enables mTLS + migrates mixed-port + ensures controller secret, and disables cleanly while preserving secret", () => {
  const plainYaml = `mixed-port: 7890
allow-lan: false
bind-address: 127.0.0.1
mode: rule
external-controller: 127.0.0.1:9090
proxies:
  - name: EXIT
    type: socks5
    server: 198.51.100.5
    port: 1337
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: EXIT
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,PROXY
`;

  const enabled = mutateSetAllLocalIsolation(plainYaml, {
    enable: true,
    generatedSecret: "generated-secret-64hex-placeholder",
  });
  const enabledSummary = parseConfigSummary(enabled);
  assert.equal(enabledSummary.general.mixedPort, null);
  assert.equal(enabledSummary.secret, "generated-secret-64hex-placeholder");
  assert.equal(enabledSummary.listeners.length, 2);
  assert.equal(enabledSummary.listeners[0].name, "general");
  assert.equal(enabledSummary.listeners[0].port, 7890);
  assert.equal(enabledSummary.listeners[0].listen, "127.0.0.2");
  assert.equal(enabledSummary.listeners[0].clientListen, "127.0.0.1");
  assert.equal(enabledSummary.listeners[0].tlsClientAuth, true);
  assert.equal(enabledSummary.listeners[0].udp, false);
  assert.equal(enabledSummary.listeners[1].name, "app");
  assert.equal(enabledSummary.listeners[1].port, 7891);
  assert.equal(enabledSummary.listeners[1].proxy, "EXIT");
  assert.equal(enabledSummary.listeners[1].tlsClientAuth, true);

  const routes = deriveIsolatedRoutes(enabledSummary);
  assert.deepEqual(
    routes.map((r) => r.routeSpec),
    ["127.0.0.1:7890=127.0.0.2:7890", "127.0.0.1:7891=127.0.0.2:7891"],
  );

  // Disabling restores 127.0.0.1 listeners and removes mTLS fields while retaining controller secret
  const disabled = mutateSetAllLocalIsolation(enabled, { enable: false });
  const disabledSummary = parseConfigSummary(disabled);
  assert.equal(disabledSummary.secret, "generated-secret-64hex-placeholder");
  assert.equal(disabledSummary.listeners[0].listen, "127.0.0.1");
  assert.equal(disabledSummary.listeners[0].tlsClientAuth, undefined);
  assert.equal(disabledSummary.listeners[0].clientListen, undefined);
  assert.equal(disabledSummary.listeners[1].listen, "127.0.0.1");
  assert.equal(disabledSummary.listeners[1].proxy, "EXIT");
  assert.equal(deriveIsolatedRoutes(disabledSummary).length, 0);
});

test("mutateUpsertListener toggles localIsolation per listener", () => {
  const baseYaml = `allow-lan: false
mode: rule
external-controller: 127.0.0.1:27366
secret: s1
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 27365
rules:
  - MATCH,DIRECT
`;
  const isolated = mutateUpsertListener(baseYaml, {
    originalName: "app",
    name: "app",
    type: "mixed",
    listen: "127.0.0.1",
    port: 27365,
    localIsolation: true,
  });
  const isoSummary = parseConfigSummary(isolated);
  assert.equal(isoSummary.listeners[0].listen, "127.0.0.2");
  assert.equal(isoSummary.listeners[0].clientListen, "127.0.0.1");
  assert.equal(isoSummary.listeners[0].tlsClientAuth, true);
  assert.equal(isoSummary.listeners[0].udp, false);

  const plainAgain = mutateUpsertListener(isolated, {
    originalName: "app",
    name: "app",
    type: "mixed",
    listen: "127.0.0.2",
    port: 27365,
    localIsolation: false,
    udp: true,
  });
  const plainSummary = parseConfigSummary(plainAgain);
  assert.equal(plainSummary.listeners[0].listen, "127.0.0.1");
  assert.equal(plainSummary.listeners[0].tlsClientAuth, undefined);
  assert.equal(plainSummary.listeners[0].udp, true);
});

test("local-isolation certificate generation, rotation, helper install, systemd unit sync, and non-Linux reporting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-iso-"));
  const homeDir = join(dir, "home");
  const configDir = join(homeDir, ".config", "mihomo");

  let serviceActive = false;
  let serviceEnabled = false;
  const systemctlCalls: string[][] = [];

  const realDeps = createDefaultIsolationDeps({ homeDir });
  const mockDeps = createDefaultIsolationDeps({
    platform: "linux",
    homeDir,
    uid: 1000,
    execCmd: async (cmd, args): Promise<ExecResult> => {
      if (cmd === realDeps.opensslBin || cmd === realDeps.pythonBin) {
        return realDeps.execCmd(cmd, args);
      }
      if (cmd === "systemctl") {
        systemctlCalls.push(args);
        if (args[1] === "is-active") {
          return { stdout: serviceActive ? "active\n" : "inactive\n", stderr: "", exitCode: serviceActive ? 0 : 3 };
        }
        if (args[1] === "is-enabled") {
          return { stdout: serviceEnabled ? "enabled\n" : "disabled\n", stderr: "", exitCode: serviceEnabled ? 0 : 1 };
        }
        if (args[1] === "enable") {
          serviceEnabled = true;
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        if (args[1] === "disable") {
          serviceEnabled = false;
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        if (args[1] === "restart" || args[1] === "start") {
          serviceActive = true;
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        if (args[1] === "stop") {
          serviceActive = false;
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "unexpected cmd", exitCode: 1 };
    },
    verifyPortOpen: async () => true,
  });

  try {
    // 1) Non-Linux returns clean unsupported status without running Linux commands
    const macStatus = await inspectLocalIsolationStatus(
      configDir,
      null,
      createDefaultIsolationDeps({ platform: "darwin", homeDir, uid: 501 }),
    );
    assert.equal(macStatus.supported, false);
    assert.match(macStatus.unsupportedReason ?? "", /仅 Linux/);

    // 2) Generate mTLS certs with strict 0700/0600 permissions
    const ensured = await ensureMtlsCertificates(configDir, mockDeps);
    assert.equal(ensured.created, true);
    const certInfo = await inspectMtlsCertificates(configDir, mockDeps);
    assert.equal(certInfo.ready, true);
    assert.ok(certInfo.expiresAt);
    const paths = getLocalAccessPaths(configDir, mockDeps);
    assert.equal((await stat(paths.certDir)).mode & 0o777, 0o700);
    for (const fn of CERT_FILENAMES) {
      assert.equal((await stat(join(paths.certDir, fn))).mode & 0o777, 0o600);
    }

    // 3) Helper script installs with 0700 and is idempotent on second call
    const h1 = await ensureHelperScript(configDir, mockDeps);
    assert.equal(h1.updated, true);
    assert.equal((await stat(paths.helperPath)).mode & 0o777, 0o700);
    const h2 = await ensureHelperScript(configDir, mockDeps);
    assert.equal(h2.updated, false);

    // 4) Sync systemd unit for 2 isolated routes
    const sampleYaml = `allow-lan: false
mode: rule
external-controller: 127.0.0.1:27366
secret: s1
listeners:
  - name: general
    type: mixed
    listen: 127.0.0.2
    port: 27364
    udp: false
    certificate: ./local-access/server.pem
    private-key: ./local-access/server.key
    client-auth-cert: ./local-access/client.pem
    x-client-listen: 127.0.0.1
  - name: agy
    type: mixed
    listen: 127.0.0.2
    port: 27365
    udp: false
    certificate: ./local-access/server.pem
    private-key: ./local-access/server.key
    client-auth-cert: ./local-access/client.pem
    x-client-listen: 127.0.0.1
rules:
  - MATCH,DIRECT
`;
    const summary = parseConfigSummary(sampleYaml);
    const routes = deriveIsolatedRoutes(summary);
    const syncRes = await syncLocalAccessService(configDir, routes, mockDeps);
    assert.equal(syncRes.active, true);
    assert.equal(syncRes.routeCount, 2);

    const unitText = await readFile(paths.unitPath, "utf8");
    assert.equal((await stat(paths.unitPath)).mode & 0o777, 0o600);
    assert.deepEqual(parseUnitRoutes(unitText), [
      "127.0.0.1:27364=127.0.0.2:27364",
      "127.0.0.1:27365=127.0.0.2:27365",
    ]);
    assert.equal(
      renderSystemdUnit({
        pythonBin: mockDeps.pythonBin,
        helperPath: paths.helperPath,
        certDir: paths.certDir,
        routes,
      }),
      unitText,
    );

    const inSyncStatus = await inspectLocalIsolationStatus(configDir, summary, mockDeps);
    assert.equal(inSyncStatus.supported, true);
    assert.equal(inSyncStatus.serviceActive, true);
    assert.equal(inSyncStatus.serviceEnabled, true);
    assert.equal(inSyncStatus.inSync, true);
    assert.equal(inSyncStatus.controllerSecretConfigured, true);

    // 5) Rotate certs produces distinct certificate material with 0600 permissions
    const beforeCert = await readFile(join(paths.certDir, "server.pem"), "utf8");
    await rotateMtlsCertificates(configDir, mockDeps);
    const afterCert = await readFile(join(paths.certDir, "server.pem"), "utf8");
    assert.notEqual(afterCert, beforeCert);
    assert.equal((await stat(join(paths.certDir, "client.key"))).mode & 0o777, 0o600);

    // 6) Syncing empty routes stops and disables systemd unit
    const stopRes = await syncLocalAccessService(configDir, [], mockDeps);
    assert.equal(stopRes.active, false);
    assert.equal(serviceActive, false);
    assert.equal(serviceEnabled, false);
    assert.ok(systemctlCalls.some((c) => c[1] === "stop" && c[2] === LOCAL_ACCESS_SERVICE_NAME));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
