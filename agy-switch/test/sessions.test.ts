import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { restartAgySessions } from "../server/sessions";

function snapshot(id: string, accountId = "default") {
  return {
    id, provider: "antigravity-cli", status: "idle", title: id,
    activeTurn: null as object | null,
    pendingPermissions: [] as object[],
    backgroundWork: { count: 0 },
    persistence: { metadata: { pluginProviderPersistence: {
      version: 1, data: { accountId, conversationId: "conversation-" + id },
    } } },
  };
}

function fixture(...agents: ReturnType<typeof snapshot>[]) {
  const reloaded: string[] = [];
  const base = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
  const processes = agents.map(({ id, persistence }, i) => {
    const accountId = persistence.metadata.pluginProviderPersistence.data.accountId;
    return { pid: i + 100, agentId: id as string | undefined,
      home: accountId === "default" ? homedir() : join(base, "plugin-data", "antigravity-cli", "accounts", accountId, "home") };
  });
  const scan = async () => processes.filter(p => !reloaded.includes(p.agentId ?? ""));
  const paseo = { agents: { ref(id: string) {
    const agent = agents.find(a => a.id === id);
    return {
      refresh: async () => agent && { agent },
      reload: async () => {
        reloaded.push(id);
        return { agent };
      },
    };
  } } } as unknown as Parameters<typeof restartAgySessions>[0];
  return { reloaded, processes, scan, paseo };
}

test("only restarts the Default worker, even when it has multiple processes", async () => {
  const f = fixture(snapshot("target"), snapshot("other", "work"));
  f.processes.push({ ...f.processes[0], pid: 150 });
  await restartAgySessions(f.paseo, f.scan);
  assert.deepEqual(f.reloaded, ["target"]);
});

test("busy, pending approval and background work block the whole switch before reload", async () => {
  for (const patch of [{ status: "running" }, { activeTurn: {} }, { pendingPermissions: [{}] }, { backgroundWork: { count: 1 } }]) {
    const f = fixture(snapshot("idle"), Object.assign(snapshot("busy"), patch));
    await assert.rejects(restartAgySessions(f.paseo, f.scan), /busy/);
    assert.deepEqual(f.reloaded, []);
  }
});

test("standalone or ambiguous workers block the switch before touching idle sessions", async () => {
  for (const unsafe of [{ agentId: undefined }, { agentId: "unknown" }, { home: homedir() }]) {
    const f = fixture(snapshot("idle"), snapshot("other", "named"));
    Object.assign(f.processes[1], unsafe);
    await assert.rejects(restartAgySessions(f.paseo, f.scan), /PID 101/);
    assert.deepEqual(f.reloaded, []);
  }
});

test("no workers does not reopen closed or unstarted sessions", async () => {
  const f = fixture(snapshot("closed"));
  await restartAgySessions(f.paseo, async () => []);
  assert.deepEqual(f.reloaded, []);
});

test("a Default worker still present after reload blocks credential replacement", async () => {
  const f = fixture(snapshot("target"));
  await assert.rejects(restartAgySessions(f.paseo, async () => f.processes), /重新开始工作/);
});

test("a changed native conversation ID is reported before credentials are written", async () => {
  const original = snapshot("target");
  const f = fixture(original);
  const ref = f.paseo.agents.ref("target");
  const reopened = snapshot("target");
  reopened.persistence.metadata.pluginProviderPersistence.data.conversationId = "different";
  Object.assign(ref, { reload: async () => ({ agent: reopened }) });
  f.paseo.agents.ref = () => ref;
  await assert.rejects(restartAgySessions(f.paseo, f.scan), /未能恢复原 agy 会话 target/);
});
