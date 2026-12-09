import { spawn } from "node:child_process";
import { chmod, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { bridgePath } from "./leafrelay.ts";

type Session = { url?: unknown; userEmail?: unknown; identity?: { cookies?: unknown } };
type Config = { version: number; servers: Record<string, Session> };
export type LoginCredentials = { cookie?: string; email?: string; password?: string };

export function accountServer(value: string): URL {
  let server: URL;
  try { server = new URL(value); } catch { throw new Error("请输入完整的 Overleaf 服务地址。"); }
  if (!["http:", "https:"].includes(server.protocol) || server.username || server.password || server.pathname !== "/" || server.search || server.hash) {
    throw new Error("Overleaf 服务地址只支持 http(s)://主机[:端口]/，不能包含账号、路径或查询参数。");
  }
  return server;
}
function configPath(): string {
  return process.env.LEAFRELAY_CONFIG ?? join(process.env.LEAFRELAY_HOME ?? join(homedir(), ".leafrelay"), "config.json");
}
async function readConfig(): Promise<Config> {
  try {
    const info = await lstat(configPath());
    if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error();
    const config = JSON.parse(await readFile(configPath(), "utf8"));
    if (config.version !== 1 || !config.servers || typeof config.servers !== "object" || Array.isArray(config.servers)) throw new Error();
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, servers: {} };
    throw new Error("无法读取 Overleaf 账号配置，请检查 LeafRelay 配置文件。");
  }
}
function matchingSession(config: Config, server: URL): Session | undefined {
  const session = Object.hasOwn(config.servers, server.host) ? config.servers[server.host] : undefined;
  try { if (session && typeof session.url === "string" && accountServer(session.url).origin === server.origin) return session; }
  catch { /* Invalid saved origins are not usable accounts. */ }
  return undefined;
}
export async function listAccounts(): Promise<Array<{ serverUrl: string; email: string | null }>> {
  const config = await readConfig();
  const accounts: Array<{ serverUrl: string; email: string | null }> = [];
  for (const [host, session] of Object.entries(config.servers)) {
    try {
      if (!session || typeof session.url !== "string") continue;
      const server = accountServer(session.url);
      if (server.host !== host || typeof session.identity?.cookies !== "string" || !session.identity.cookies || /[\r\n]/.test(session.identity.cookies)) continue;
      accounts.push({ serverUrl: server.href, email: typeof session.userEmail === "string" ? session.userEmail : null });
    } catch { /* Skip malformed account entries without exposing their contents. */ }
  }
  return accounts.sort((a, b) => a.serverUrl.localeCompare(b.serverUrl));
}

const ACCOUNT_BRIDGE = String.raw`
import { pathToFileURL } from 'node:url';
let client;
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const module = await import(pathToFileURL(process.argv[1]).href);
  client = await module.o();
  if (request.action === 'login') await client.login({ server: request.server, ...request.credentials });
  else if (request.action === 'logout') await client.removeServer(request.server);
  else throw new Error('unsupported action');
  process.stdout.write('ok');
} catch { process.exitCode = 1; }
finally { if (client) client.close(); }
`;
async function accountAction(action: "login" | "logout", server: URL, credentials?: LoginCredentials): Promise<void> {
  const chunk = await bridgePath("leafrelay");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", ACCOUNT_BRIDGE, chunk], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const fail = () => { child.kill("SIGKILL"); reject(new Error(action === "login" ? "Overleaf 登录失败，请检查账号、服务地址和网络；邮箱密码登录受限时可改用浏览器 Cookie。" : "无法清除 Overleaf 登录，请检查 LeafRelay 状态后重试。")); };
    const timer = setTimeout(fail, 60000);
    let output = "";
    child.stdout.on("data", (data: Buffer) => { output += data.toString("utf8"); if (output.length > 1024) fail(); });
    child.stderr.resume();
    child.stdin.on("error", fail);
    child.on("error", fail);
    child.on("close", code => { clearTimeout(timer); if (code === 0 && output === "ok") resolve(); else fail(); });
    child.stdin.end(JSON.stringify({ action, server: server.href, credentials }));
  });
}
let mutation: Promise<unknown> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutation.then(operation, operation);
  mutation = next.catch(() => {});
  return next;
}
function requireManagedSession(): void {
  if (process.env.LEAFRELAY_COOKIE) throw new Error("当前主机使用 LEAFRELAY_COOKIE 环境变量，请移除该覆盖配置后再管理登录。");
}
export async function loginAccount(serverUrl: string, credentials: LoginCredentials): Promise<void> {
  const server = accountServer(serverUrl);
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) throw new Error("请选择 Cookie 或邮箱密码登录。");
  const { cookie, email, password } = credentials;
  let validated: LoginCredentials;
  if (cookie !== undefined) {
    if (email !== undefined || password !== undefined) throw new Error("Cookie 和邮箱密码只能选择一种登录方式。");
    if (typeof cookie !== "string" || !cookie.trim() || cookie.length > 65536 || /[\x00-\x1f\x7f]/.test(cookie)) throw new Error("请输入有效的浏览器 Cookie，请勿包含换行或控制字符。");
    validated = { cookie: cookie.trim() };
  } else {
    if (typeof email !== "string" || !email.trim() || email.length > 320 || /[\x00-\x1f\x7f]/.test(email)
      || typeof password !== "string" || !password.length || password.length > 65536) throw new Error("请输入有效的邮箱和密码，或选择 Cookie 登录。");
    validated = { email: email.trim(), password };
  }
  requireManagedSession();
  await serialize(async () => {
    await readConfig();
    await accountAction("login", server, validated);
    const session = matchingSession(await readConfig(), server);
    if (!session || typeof session.identity?.cookies !== "string" || !session.identity.cookies) throw new Error("登录结果未能保存，请检查 LeafRelay 配置后重试。");
    await chmod(configPath(), 0o600);
  });
}
export async function logoutAccount(serverUrl: string): Promise<void> {
  const server = accountServer(serverUrl);
  requireManagedSession();
  await serialize(async () => {
    const config = await readConfig();
    if (!matchingSession(config, server)) {
      if (Object.hasOwn(config.servers, server.host)) throw new Error("保存的账号与服务地址协议不一致，无法退出该账号。");
      return;
    }
    await accountAction("logout", server);
    if (Object.hasOwn((await readConfig()).servers, server.host)) throw new Error("登录仍保留在配置中，请检查 LeafRelay 状态后重试。");
    await chmod(configPath(), 0o600);
  });
}
