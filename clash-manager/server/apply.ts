import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { LineCounter, isMap, parseDocument } from "yaml";
import type { BackupItem } from "../shared/contracts.ts";
import type { ResolvedMihomoPaths } from "./paths.ts";
import {
  computeRevision,
  formatSafeYamlParseError,
  sanitizeDiagnosticsForYaml,
} from "./yaml-config.ts";

const execFileAsync = promisify(execFile);

let writeQueue: Promise<unknown> = Promise.resolve();
let pendingQueueCount = 0;
const queueDepthWaiters = new Set<() => void>();

export function getWriteQueueDepth(): number {
  return pendingQueueCount;
}

export function waitForWriteQueueDepth(minDepth: number, timeoutMs = 5000): Promise<void> {
  if (pendingQueueCount >= minDepth) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      queueDepthWaiters.delete(check);
      reject(new Error(`Timed out waiting for write queue depth >= ${minDepth} (current: ${pendingQueueCount})`));
    }, timeoutMs);
    const check = () => {
      if (pendingQueueCount >= minDepth) {
        clearTimeout(timer);
        queueDepthWaiters.delete(check);
        resolve();
      }
    };
    queueDepthWaiters.add(check);
  });
}

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  pendingQueueCount += 1;
  for (const notify of queueDepthWaiters) notify();
  const next = writeQueue.then(task, task);
  const settled = next.finally(() => {
    pendingQueueCount -= 1;
  });
  writeQueue = settled.catch(() => undefined);
  return next;
}

export async function validateYamlWithMihomo(input: {
  yamlText: string;
  configDir: string;
  mihomoBinary: string | null;
  requireBinary?: boolean;
  extraRedactions?: ReadonlyMap<string, string>;
  extraSecrets?: ReadonlyArray<string>;
}): Promise<{ ok: boolean; syntaxOnly: boolean; output: string }> {
  const lineCounter = new LineCounter();
  const doc = parseDocument(input.yamlText, { merge: true, prettyErrors: false, lineCounter });
  if (doc.errors.length > 0) {
    return {
      ok: false,
      syntaxOnly: true,
      output: `YAML 语法错误：${formatSafeYamlParseError(doc.errors[0], lineCounter)}`,
    };
  }
  if (!isMap(doc.contents)) {
    return {
      ok: false,
      syntaxOnly: true,
      output: "YAML 根节点必须是映射对象（不能是纯文本或数组）。",
    };
  }

  if (!input.mihomoBinary) {
    if (input.requireBinary) {
      return {
        ok: false,
        syntaxOnly: true,
        output:
          "未检测到 mihomo 可执行文件，无法执行 mihomo -t 校验；为防止写入损坏配置已中止保存。请在「设置 → 插件 → Clash / Mihomo」填写 mihomo 二进制路径。",
      };
    }
    return {
      ok: true,
      syntaxOnly: true,
      output: "仅 YAML 语法校验通过（未检测到 mihomo 二进制，未执行 mihomo -t 语义校验）。",
    };
  }

  await mkdir(input.configDir, { recursive: true });
  const tmpPath = join(input.configDir, `.paseo-clash-validate-${randomUUID()}.yaml`);
  try {
    await writeFile(tmpPath, input.yamlText, { encoding: "utf8", mode: 0o600 });
    await chmod(tmpPath, 0o600).catch(() => undefined);
    const { stdout, stderr } = await execFileAsync(
      input.mihomoBinary,
      ["-t", "-d", input.configDir, "-f", tmpPath],
      { timeout: 15000, maxBuffer: 1024 * 1024 },
    );
    const combined = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
    const safeOutput = combined
      ? sanitizeDiagnosticsForYaml(
          combined,
          input.yamlText,
          input.extraRedactions,
          input.extraSecrets,
        )
      : "mihomo -t 校验通过。";
    return {
      ok: true,
      syntaxOnly: false,
      output: safeOutput,
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const detail = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim() || e.message || String(err);
    const safeDetail = sanitizeDiagnosticsForYaml(
      detail,
      input.yamlText,
      input.extraRedactions,
      input.extraSecrets,
    );
    return {
      ok: false,
      syntaxOnly: false,
      output: `mihomo -t 校验未通过：\n${safeDetail}`,
    };
  } finally {
    await unlink(tmpPath).catch(() => undefined);
  }
}

function formatBackupStamp(date = new Date()): string {
  return date.toISOString().replace(/[-:.]/g, "");
}

function sanitizeReason(reason: string): string {
  return reason.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 32) || "edit";
}

export interface ApplyConfigChangeInput {
  paths: ResolvedMihomoPaths;
  expectedRevision: string;
  reason: string;
  transform: (currentRaw: string) => string;
  reloadFn?: (configPath: string, validatedRaw: string) => Promise<void>;
  extraRedactions?: ReadonlyMap<string, string>;
  extraSecrets?: ReadonlyArray<string>;
  /** Test hook invoked after mihomo -t validation and right before the pre-commit re-check. */
  beforeCommitHook?: () => Promise<void>;
  /** Hook invoked after the atomic file write succeeds and immediately before reloadFn runs. */
  beforeReload?: () => Promise<void>;
}

export interface ApplyConfigChangeResult {
  ok: boolean;
  revision: string;
  backupPath: string | null;
  reloaded: boolean;
  reloadError: string | null;
  message: string;
}

export function applyConfigChange(
  input: ApplyConfigChangeInput,
): Promise<ApplyConfigChangeResult> {
  return enqueueWrite(async () => {
    const expectedRevision = input.expectedRevision.trim();
    if (!expectedRevision) {
      throw new Error("缺少有效的配置版本号（revision），已拒绝写入。请先刷新页面后重试。");
    }

    const currentRaw = await readFile(input.paths.configPath, "utf8");
    const currentRevision = computeRevision(currentRaw, input.paths.configPath);
    if (currentRevision !== expectedRevision) {
      throw new Error("配置文件已被外部修改或配置路径已切换，请先刷新后再保存。");
    }

    const currentStat = await stat(input.paths.configPath);
    const preserveMode = currentStat.mode & 0o777 ? currentStat.mode & 0o777 : 0o600;

    const nextRaw = input.transform(currentRaw);
    const validation = await validateYamlWithMihomo({
      yamlText: nextRaw,
      configDir: input.paths.configDir,
      mihomoBinary: input.paths.mihomoBinary,
      requireBinary: true,
      extraRedactions: input.extraRedactions,
      extraSecrets: input.extraSecrets,
    });
    if (!validation.ok) {
      throw new Error(validation.output);
    }

    if (input.beforeCommitHook) {
      await input.beforeCommitHook();
    }

    // Re-read immediately before creating backup & committing to catch external edits during validation.
    const latestRaw = await readFile(input.paths.configPath, "utf8");
    if (computeRevision(latestRaw, input.paths.configPath) !== currentRevision) {
      throw new Error("配置文件在校验期间被外部修改，已中止覆盖，请刷新后重试。");
    }

    await mkdir(input.paths.backupDir, { recursive: true, mode: 0o700 });
    const suffix = randomBytes(3).toString("hex");
    const backupName = `config-${formatBackupStamp()}-${sanitizeReason(input.reason)}-${suffix}.yaml`;
    const backupPath = join(input.paths.backupDir, backupName);
    await writeFile(backupPath, latestRaw, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await chmod(backupPath, 0o600).catch(() => undefined);

    const tmpWritePath = join(input.paths.configDir, `.paseo-clash-write-${randomUUID()}.yaml`);
    try {
      await writeFile(tmpWritePath, nextRaw, { encoding: "utf8", mode: preserveMode, flag: "wx" });
      await chmod(tmpWritePath, preserveMode).catch(() => undefined);
      await rename(tmpWritePath, input.paths.configPath);
    } catch (err) {
      await unlink(tmpWritePath).catch(() => undefined);
      throw err;
    }

    let reloaded = false;
    let reloadError: string | null = null;
    if (input.beforeReload) {
      await input.beforeReload();
    }
    if (input.reloadFn) {
      try {
        await input.reloadFn(input.paths.configPath, nextRaw);
        reloaded = true;
      } catch (err) {
        reloadError = err instanceof Error ? err.message : String(err);
      }
    }

    const nextRevision = computeRevision(nextRaw, input.paths.configPath);
    return {
      ok: true,
      revision: nextRevision,
      backupPath,
      reloaded,
      reloadError,
      message: reloaded
        ? `已校验、备份至 ${basename(backupPath)} 并热重载 Mihomo。`
        : reloadError
          ? `已校验并写入配置（备份：${basename(backupPath)}），但热重载失败：${reloadError}`
          : `已校验并写入配置（备份：${basename(backupPath)}）。`,
    };
  });
}

export function validatedReloadConfig(input: {
  paths: ResolvedMihomoPaths;
  reloadFn: (configPath: string, validatedRaw: string) => Promise<void>;
  extraRedactions?: ReadonlyMap<string, string>;
  extraSecrets?: ReadonlyArray<string>;
  beforeReloadHook?: () => Promise<void>;
}): Promise<{ ok: boolean; revision: string; message: string }> {
  return enqueueWrite(async () => {
    const rawBefore = await readFile(input.paths.configPath, "utf8");
    const revBefore = computeRevision(rawBefore, input.paths.configPath);
    const validation = await validateYamlWithMihomo({
      yamlText: rawBefore,
      configDir: input.paths.configDir,
      mihomoBinary: input.paths.mihomoBinary,
      requireBinary: true,
      extraRedactions: input.extraRedactions,
      extraSecrets: input.extraSecrets,
    });
    if (!validation.ok) {
      throw new Error(validation.output);
    }
    if (input.beforeReloadHook) {
      await input.beforeReloadHook();
    }
    const rawAfter = await readFile(input.paths.configPath, "utf8");
    if (computeRevision(rawAfter, input.paths.configPath) !== revBefore) {
      throw new Error("配置文件在校验期间被外部修改，已中止重载，请重试。");
    }
    await input.reloadFn(input.paths.configPath, rawAfter);
    return {
      ok: true,
      revision: revBefore,
      message: "mihomo -t 校验通过并已热重载。",
    };
  });
}

export function isSafeBackupFilename(filename: string): boolean {
  const trimmed = filename.trim();
  if (!trimmed || trimmed !== basename(trimmed)) return false;
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) return false;
  return /\.(ya?ml)$/i.test(trimmed);
}

export async function listBackups(backupDir: string): Promise<BackupItem[]> {
  try {
    const entries = await readdir(backupDir, { withFileTypes: true });
    const items: BackupItem[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !isSafeBackupFilename(entry.name)) continue;
      const fullPath = join(backupDir, entry.name);
      const st = await stat(fullPath);
      items.push({
        filename: entry.name,
        path: fullPath,
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      });
    }
    items.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return items.slice(0, 50);
  } catch {
    return [];
  }
}

export async function readBackupFile(backupDir: string, filename: string): Promise<string> {
  if (!isSafeBackupFilename(filename)) {
    throw new Error("非法的备份文件名。");
  }
  return readFile(join(backupDir, filename), "utf8");
}
