import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { MihomoSettingsValues } from "../shared/settings.ts";

export interface ResolvedMihomoPaths {
  configPath: string;
  configDir: string;
  backupDir: string;
  controllerUrl: string;
  secret: string;
  mihomoBinary: string | null;
}

export function expandHome(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function resolveConfigPath(settings: Partial<MihomoSettingsValues>): string {
  const configured = settings.configPath?.trim();
  if (configured) {
    const expanded = expandHome(configured);
    return isAbsolute(expanded) ? expanded : resolve(expanded);
  }
  if (process.env.MIHOMO_CONFIG?.trim()) {
    return resolve(expandHome(process.env.MIHOMO_CONFIG));
  }
  if (process.env.MIHOMO_HOME?.trim()) {
    return join(resolve(expandHome(process.env.MIHOMO_HOME)), "config.yaml");
  }
  return join(homedir(), ".config", "mihomo", "config.yaml");
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function resolveMihomoBinary(
  settings: Partial<MihomoSettingsValues>,
): Promise<string | null> {
  const candidates: string[] = [];
  if (settings.mihomoBinary?.trim()) {
    candidates.push(expandHome(settings.mihomoBinary));
  }
  if (process.env.MIHOMO_BIN?.trim()) {
    candidates.push(expandHome(process.env.MIHOMO_BIN));
  }
  candidates.push(join(homedir(), ".local", "bin", "mihomo"));

  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(process.platform === "win32" ? ";" : ":")) {
    if (!dir) continue;
    candidates.push(join(dir, process.platform === "win32" ? "mihomo.exe" : "mihomo"));
  }
  candidates.push("/usr/local/bin/mihomo", "/usr/bin/mihomo");

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

export function normalizeControllerUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "http://127.0.0.1:9090";

  let normalized = trimmed;
  if (normalized.startsWith(":")) {
    normalized = `http://127.0.0.1${normalized}`;
  } else if (!normalized.includes("://")) {
    normalized = `http://${normalized}`;
  }

  const parsed = new URL(normalized);
  if (parsed.hostname === "0.0.0.0" || parsed.hostname === "::" || parsed.hostname === "[::]") {
    parsed.hostname = "127.0.0.1";
  }
  return parsed.origin;
}

export async function resolvePaths(
  settings: Partial<MihomoSettingsValues>,
  fromConfig?: { externalController?: string; secret?: string },
): Promise<ResolvedMihomoPaths> {
  const configPath = resolveConfigPath(settings);
  const configDir = dirname(configPath);
  const backupDir = join(configDir, "backups");
  const controllerUrl = normalizeControllerUrl(
    settings.controllerUrl?.trim() || fromConfig?.externalController || "http://127.0.0.1:9090",
  );
  const secret = settings.secret?.trim() || fromConfig?.secret || "";
  const mihomoBinary = await resolveMihomoBinary(settings);

  return {
    configPath,
    configDir,
    backupDir,
    controllerUrl,
    secret,
    mihomoBinary,
  };
}
