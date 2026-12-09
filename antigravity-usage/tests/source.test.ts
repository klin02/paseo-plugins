import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { reportFromSnapshot, createUsageSource } from "../server/source.ts";
import { readerSource } from "../server/reader-source.ts";

// Keep the packed helper identical to the Python source tested below the TUI boundary.
test("the shipped helper matches the tested Python source", async () => {
  assert.equal(readerSource, await readFile(new URL("../server/read_quota.py", import.meta.url), "utf8"));
});

test("quota percentages map to native windows without inventing an Argon 5h window", () => {
  const report = reportFromSnapshot({
    account: "account@example.invalid", plan: "Google AI Pro",
    windows: [
      { id: "gemini_five_hour", label: "Gemini 5 hours", shortLabel: "Gem 5h", summary: true, remainingPct: 98.97, resetsAt: "2026-01-01T04:52:00Z" },
      { id: "argon_weekly", label: "Argon Weekly", shortLabel: "Argon wk", summary: true, remainingPct: 100, resetsAt: null },
    ],
  });
  assert.equal(report.status, "available");
  if (report.status !== "available") return;
  assert.equal(report.planLabel, "Google AI Pro");
  assert.equal(report.windows[0].usedPct, 1.03);
  assert.equal(report.windows[0].remainingPct, 98.97);
  assert.equal(report.windows[1].resetsAt, null);
  assert.equal(report.windows.length, 2);
});

test("discovery is local, excludes other sessions, and stores no proxy or credentials in account input", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "antigravity-discovery-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = root;
  const source = createUsageSource();
  try {
    await writeFile(path.join(root, "config.json"), JSON.stringify({ agents: { providers: { antigravity: {
      command: [process.execPath], env: { HTTPS_PROXY: "http://127.0.0.1:7890" },
    } } } }));
    const accounts = await source.discover({ kind: "global" });
    assert.equal(accounts.length, 1);
    assert.match(accounts[0].key, /^[A-Za-z0-9._-]{1,128}$/);
    assert.deepEqual(accounts[0].input, {});
    assert.deepEqual(await source.discover({ kind: "session", provider: "codex", env: {} }), []);
    await writeFile(path.join(root, "config.json"), JSON.stringify({ agents: { providers: { antigravity: { command: ["/nonexistent/agy"] } } } }));
    assert.deepEqual(await source.discover({ kind: "global" }), []);
    await writeFile(path.join(root, "config.json"), "invalid JSON");
    assert.deepEqual(await source.discover({ kind: "global" }), []);
  } finally {
    await source.close();
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    await rm(root, { recursive: true, force: true });
  }
});


test("registered fetch uses the provider environment and reports authentication failure honestly", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "antigravity-fetch-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = root;
  const source = createUsageSource();
  try {
    const fixture = await readFile(new URL("./fixtures/quota.txt", import.meta.url), "utf8");
    const fake = path.join(root, "fake_cli.py");
    await writeFile(fake, `import os,time
assert os.environ["HTTPS_PROXY"]=="http://127.0.0.1:7890"
print("? for shortcuts",flush=True)
assert input()=="/usage"
print(${JSON.stringify(fixture)},flush=True)
time.sleep(60)
`);
    await writeFile(path.join(root, "config.json"), JSON.stringify({ agents: { providers: { antigravity: {
      command: ["python3", fake], env: { HTTPS_PROXY: "http://127.0.0.1:7890" },
    } } } }));
    const report = await source.fetch({});
    assert.equal(report.status, "available");
    if (report.status === "available") assert.equal(report.windows.length, 5);
    await writeFile(fake, 'import time\nprint("Select login method:",flush=True)\ntime.sleep(60)\n');
    const failed = await source.fetch({});
    assert.equal(failed.status, "error");
    if (failed.status === "error") assert.match(failed.error, /Sign in/);
  } finally {
    await source.close();
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("closing during async launch does not spawn a new probe", async () => {
  const source = createUsageSource();
  const pending = source.fetch({});
  await source.close();
  const result = await pending;
  assert.equal(result.status, "error");
  if (result.status === "error") assert.match(result.error, /stopping/);
});
