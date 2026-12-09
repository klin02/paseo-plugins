import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { accountServer, listAccounts, loginAccount, logoutAccount } from "../server/accounts.ts";

const FAKE = String.raw`
import { readFile, writeFile } from 'node:fs/promises';
export async function o() {
  const path = process.env.LEAFRELAY_CONFIG;
  const fixture = process.env.PASEO_OVERLEAF_ACCOUNT_FIXTURE;
  const read = async () => { try { return JSON.parse(await readFile(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return { version: 1, servers: {}, knownServers: {} }; throw error; } };
  const save = config => writeFile(path, JSON.stringify(config), { mode: 0o600 });
  return {
    async login({ server, cookie, email, password }) {
      await writeFile(fixture, JSON.stringify({ argv: process.argv, method: 'login', server, cookieFromStdin: cookie === 'fixture-secret', passwordFromStdin: password === '  fixture-password  ', email }));
      if (cookie === 'fixture-fail-secret' || password === 'fixture-fail-password') { console.error('Cookie: ' + cookie + ' Password: ' + password); throw new Error(cookie || password); }
      if (cookie === 'fixture-unsaved') return;
      const config = await read(), host = new URL(server).host;
      config.servers[host] = { url: server, userEmail: email || 'paper@example.test', identity: { cookies: cookie || 'password-login-session', csrfToken: 'fixture-csrf' } };
      config.knownServers ??= {}; config.knownServers[host] = { name: host, url: server };
      await save(config);
    },
    async removeServer(server) {
      await writeFile(fixture, JSON.stringify({ argv: process.argv, method: 'removeServer', server }));
      const config = await read(), host = new URL(server).host;
      delete config.servers[host]; delete config.knownServers?.[host]; await save(config);
    },
    async logout() { throw new Error('must not invalidate browser login'); },
    close() {},
  };
}
`;

await test("standalone Cookie and email/password account management", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-account-"));
  const names = ["LEAFRELAY_HOME", "LEAFRELAY_CONFIG", "LEAFRELAY_COOKIE", "PATH", "PASEO_OVERLEAF_ACCOUNT_FIXTURE"] as const;
  const previous = new Map(names.map(name => [name, process.env[name]]));
  t.after(async () => {
    for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(temporary, { recursive: true, force: true });
  });
  const dist = join(temporary, "package", "dist"), bin = join(temporary, "bin"), config = join(temporary, "config.json"), fixture = join(temporary, "events.json");
  await mkdir(dist, { recursive: true }); await mkdir(bin);
  await writeFile(join(dist, "..", "package.json"), JSON.stringify({ name: "leafrelay", version: "0.2.10", type: "module" }));
  await writeFile(join(dist, "cli.js"), "#!/usr/bin/env node\n", { mode: 0o700 });
  await writeFile(join(dist, "serve-fixture.js"), FAKE);
  await symlink(join(dist, "cli.js"), join(bin, "leafrelay"));
  process.env.PATH = `${bin}${delimiter}${previous.get("PATH") ?? ""}`;
  process.env.LEAFRELAY_CONFIG = config; delete process.env.LEAFRELAY_COOKIE;
  process.env.PASEO_OVERLEAF_ACCOUNT_FIXTURE = fixture;
  const read = async () => JSON.parse(await readFile(config, "utf8"));
  const event = async () => JSON.parse(await readFile(fixture, "utf8"));

  await t.test("validates service origins and cookies before invoking the bridge", async () => {
    for (const server of ["overleaf.example", "file:///tmp/test", "https://user:pass@overleaf.example/", "https://overleaf.example/subpath", "https://overleaf.example/?secret=1", "https://overleaf.example/#secret"]) assert.throws(() => accountServer(server), /服务地址/);
    for (const cookie of ["", "  ", "session=x\r\nsecret=y", "session=\x00x", "x".repeat(65537)]) await assert.rejects(loginAccount("https://overleaf.example/", { cookie }), /Cookie/);
    await assert.rejects(readFile(fixture), { code: "ENOENT" });
    assert.deepEqual(await listAccounts(), []);
  });
  await t.test("logs in using stdin and lists only public metadata", async () => {
    await loginAccount("https://overleaf.example/", { cookie: "fixture-secret" });
    assert.deepEqual(await listAccounts(), [{ serverUrl: "https://overleaf.example/", email: "paper@example.test" }]);
    const recorded = await event();
    assert.equal(recorded.cookieFromStdin, true);
    assert(!JSON.stringify(recorded.argv).includes("fixture-secret"));
    assert.equal((await stat(config)).mode & 0o777, 0o600);
    assert.equal((await read()).servers["overleaf.example"].identity.cookies, "fixture-secret");
  });
  await t.test("failed login never exposes cookie or upstream diagnostics", async () => {
    await assert.rejects(loginAccount("https://overleaf.example/", { cookie: "fixture-fail-secret" }), error => {
      assert(error instanceof Error); assert.match(error.message, /登录失败/); assert(!error.message.includes("fixture-fail-secret")); return true;
    });
    assert.equal((await listAccounts()).length, 1);
    await assert.rejects(loginAccount("https://unsaved.example/", { cookie: "fixture-unsaved" }), /登录结果未能保存/);
  });
  await t.test("requires exactly one complete login method", async () => {
    for (const credentials of [{}, { email: "paper@example.test" }, { password: "secret" }, { email: " ", password: "secret" }, { email: "paper@example.test", password: "" }, { cookie: "fixture-secret", email: "paper@example.test", password: "secret" }, { cookie: "fixture-secret", email: "" }]) {
      await assert.rejects(loginAccount("https://overleaf.example/", credentials), /登录|邮箱|密码/);
    }
  });
  await t.test("password login preserves whitespace and persists only session credentials", async () => {
    await loginAccount("https://password.example/", { email: "  paper@example.test  ", password: "  fixture-password  " });
    const recorded = await event();
    assert.equal(recorded.passwordFromStdin, true); assert.equal(recorded.email, "paper@example.test");
    assert(!JSON.stringify(recorded.argv).includes("fixture-password"));
    const saved = await readFile(config, "utf8");
    assert(!saved.includes("fixture-password")); assert(!saved.includes('"password"'));
    assert.equal(JSON.parse(saved).servers["password.example"].identity.cookies, "password-login-session");
    await logoutAccount("https://password.example/");
  });
  await t.test("password login failures are sanitized and suggest Cookie fallback", async () => {
    await assert.rejects(loginAccount("https://password.example/", { email: "paper@example.test", password: "fixture-fail-password" }), error => {
      assert(error instanceof Error); assert.match(error.message, /登录失败/); assert.match(error.message, /Cookie/); assert(!error.message.includes("fixture-fail-password")); return true;
    });
  });
  await t.test("ignores malformed saved sessions and refuses a different origin logout", async () => {
    const raw = await read();
    raw.servers["other.example"] = { url: "https://other.example/", userEmail: "other@example.test", identity: { cookies: "other-secret" } };
    raw.servers["wrong.example"] = { url: "https://another.example/", identity: { cookies: "secret" } };
    raw.servers["missing.example"] = { url: "https://missing.example/" };
    raw.servers["array.example"] = null;
    await writeFile(config, JSON.stringify(raw));
    assert.deepEqual((await listAccounts()).map(account => account.serverUrl), ["https://other.example/", "https://overleaf.example/"]);
    await assert.rejects(logoutAccount("http://overleaf.example/"), /协议不一致/);
    assert.equal((await read()).servers["overleaf.example"].identity.cookies, "fixture-secret");
  });
  await t.test("locally forgets one account while retaining other host sessions", async () => {
    await logoutAccount("https://overleaf.example/");
    assert.equal((await event()).method, "removeServer");
    const saved = await read();
    assert(!Object.hasOwn(saved.servers, "overleaf.example"));
    assert(!Object.hasOwn(saved.knownServers, "overleaf.example"));
    assert.equal(saved.servers["other.example"].identity.cookies, "other-secret");
    assert.equal((await stat(config)).mode & 0o777, 0o600);
    await logoutAccount("https://overleaf.example/");
  });
  await t.test("environment overrides and malformed config fail closed", async () => {
    process.env.LEAFRELAY_COOKIE = "environment-secret";
    await assert.rejects(loginAccount("https://overleaf.example/", { cookie: "fixture-secret" }), /LEAFRELAY_COOKIE/);
    await assert.rejects(logoutAccount("https://other.example/"), /LEAFRELAY_COOKIE/);
    delete process.env.LEAFRELAY_COOKIE;
    await writeFile(config, "not-json-secret");
    await assert.rejects(listAccounts(), error => { assert(error instanceof Error); assert.match(error.message, /账号配置/); assert(!error.message.includes("not-json-secret")); return true; });
  });
});
