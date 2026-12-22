import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyConfigChange,
  isSafeBackupFilename,
  listBackups,
  readBackupFile,
  validatedReloadConfig,
  validateYamlWithMihomo,
} from "../server/apply.ts";
import { resolveMihomoBinary } from "../server/paths.ts";
import { computeRevision, mutateRules, parseConfigSummary } from "../server/yaml-config.ts";

const VALID_MINIMAL_CONFIG = `mixed-port: 17890
allow-lan: false
bind-address: 127.0.0.1
mode: rule
log-level: info
external-controller: 127.0.0.1:19090
proxies:
  - name: TEST-STATIC
    type: socks5
    server: 198.51.100.10
    port: 1080
listeners:
  - name: test-listener
    type: mixed
    listen: 127.0.0.1
    port: 17891
    proxy: TEST-STATIC
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - TEST-STATIC
      - DIRECT
rules:
  - MATCH,PROXY
`;

test("isSafeBackupFilename blocks path traversal", () => {
  assert.equal(isSafeBackupFilename("config-20261222T010203000Z-rules-a1b2c3.yaml"), true);
  assert.equal(isSafeBackupFilename("../config.yaml"), false);
  assert.equal(isSafeBackupFilename("sub/config.yaml"), false);
  assert.equal(isSafeBackupFilename("notes.txt"), false);
});

test("H1 & H3: missing mihomo binary and empty revision are rejected for persistent writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-h1h3-"));
  const configPath = join(dir, "config.yaml");
  const backupDir = join(dir, "backups");
  try {
    await writeFile(configPath, VALID_MINIMAL_CONFIG, { encoding: "utf8", mode: 0o600 });
    const rev = computeRevision(VALID_MINIMAL_CONFIG, configPath);

    // H3: empty revision rejected
    await assert.rejects(
      () =>
        applyConfigChange({
          paths: {
            configPath,
            configDir: dir,
            backupDir,
            controllerUrl: "http://127.0.0.1:19090",
            secret: "",
            mihomoBinary: null,
          },
          expectedRevision: "",
          reason: "empty-rev",
          transform: (raw) => raw,
        }),
      /缺少有效的配置版本号/,
    );

    // H1: missing binary rejected for persistent write
    await assert.rejects(
      () =>
        applyConfigChange({
          paths: {
            configPath,
            configDir: dir,
            backupDir,
            controllerUrl: "http://127.0.0.1:19090",
            secret: "",
            mihomoBinary: null,
          },
          expectedRevision: rev,
          reason: "no-bin",
          transform: (raw) => mutateRules(raw, ["DOMAIN-SUFFIX,a.com,DIRECT", "MATCH,PROXY"]),
        }),
      /未检测到 mihomo 可执行文件/,
    );

    // Dry-run distinguishes syntax-only validation
    const dryRunNoBin = await validateYamlWithMihomo({
      yamlText: VALID_MINIMAL_CONFIG,
      configDir: dir,
      mihomoBinary: null,
      requireBinary: false,
    });
    assert.equal(dryRunNoBin.ok, true);
    assert.equal(dryRunNoBin.syntaxOnly, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("H2, M1 & R2-M5: external edit during validation/reload aborts cleanly, and rapid saves create distinct backups", async () => {
  const mihomoBinary = await resolveMihomoBinary({});
  assert.ok(mihomoBinary, "Expected mihomo binary to be installed on this host for apply integration test");

  const dir = await mkdtemp(join(tmpdir(), "paseo-clash-h2m1-"));
  const configPath = join(dir, "config.yaml");
  const backupDir = join(dir, "backups");
  try {
    await writeFile(configPath, VALID_MINIMAL_CONFIG, { encoding: "utf8", mode: 0o600 });
    const rev1 = computeRevision(VALID_MINIMAL_CONFIG, configPath);

    // H2: external editor changes disk file while validation is running
    const externalContent = mutateRules(VALID_MINIMAL_CONFIG, [
      "DOMAIN-SUFFIX,external.example,DIRECT",
      "MATCH,PROXY",
    ]);
    await assert.rejects(
      () =>
        applyConfigChange({
          paths: {
            configPath,
            configDir: dir,
            backupDir,
            controllerUrl: "http://127.0.0.1:19090",
            secret: "",
            mihomoBinary,
          },
          expectedRevision: rev1,
          reason: "race",
          transform: (raw) => mutateRules(raw, ["DOMAIN-SUFFIX,plugin.example,DIRECT", "MATCH,PROXY"]),
          beforeCommitHook: async () => {
            await writeFile(configPath, externalContent, { encoding: "utf8", mode: 0o600 });
          },
        }),
      /校验期间被外部修改/,
    );
    assert.equal(await readFile(configPath, "utf8"), externalContent);
    assert.equal((await listBackups(backupDir)).length, 0);

    // R2-M5: manual validatedReloadConfig aborts if config changes during validation
    let reloadCalled = false;
    await assert.rejects(
      () =>
        validatedReloadConfig({
          paths: {
            configPath,
            configDir: dir,
            backupDir,
            controllerUrl: "http://127.0.0.1:19090",
            secret: "",
            mihomoBinary,
          },
          reloadFn: async () => {
            reloadCalled = true;
          },
          beforeReloadHook: async () => {
            await writeFile(configPath, VALID_MINIMAL_CONFIG, { encoding: "utf8", mode: 0o600 });
          },
        }),
      /已中止重载/,
    );
    assert.equal(reloadCalled, false);

    // M1: two rapid saves with the same reason within the same second create two distinct backups
    const revReset = computeRevision(VALID_MINIMAL_CONFIG, configPath);
    const save1 = await applyConfigChange({
      paths: {
        configPath,
        configDir: dir,
        backupDir,
        controllerUrl: "http://127.0.0.1:19090",
        secret: "",
        mihomoBinary,
      },
      expectedRevision: revReset,
      reason: "rules",
      transform: (raw) => mutateRules(raw, ["DOMAIN-SUFFIX,one.example,DIRECT", "MATCH,PROXY"]),
    });
    const save2 = await applyConfigChange({
      paths: {
        configPath,
        configDir: dir,
        backupDir,
        controllerUrl: "http://127.0.0.1:19090",
        secret: "",
        mihomoBinary,
      },
      expectedRevision: save1.revision,
      reason: "rules",
      transform: (raw) => mutateRules(raw, ["DOMAIN-SUFFIX,two.example,DIRECT", "MATCH,PROXY"]),
    });
    assert.notEqual(save1.backupPath, save2.backupPath);
    const backups = await listBackups(backupDir);
    assert.equal(backups.length, 2);

    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
    const restoredContent = await readBackupFile(backupDir, backups[backups.length - 1].filename);
    assert.equal(parseConfigSummary(restoredContent, configPath).rules.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
