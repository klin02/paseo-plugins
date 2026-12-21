import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SwitcherService } from "../server/service";
import { AccountStore } from "../server/store";

test("a failed reload and concurrent switch both leave the first account selected", async () => {
  const root = await mkdtemp(join(tmpdir(), "agy-switch-test-"));
  try {
    const store = new AccountStore(root);
    for (const alias of ["first", "second"]) {
      await store.saveAccountSnapshot({
        alias, email: null, markActive: alias === "first",
        credential: { storage: "file", encoding: "base64", payload: "e30=" },
      });
    }
    const service = new SwitcherService(store, root);
    let onStart!: () => void;
    const started = new Promise<void>(resolve => { onStart = resolve; });
    let onStop!: (reason: Error) => void;
    const stopped = new Promise<void>((_, reject) => { onStop = reject; });
    const first = service.switchAccount("second", () => {
      onStart();
      return stopped;
    });
    await started;
    await assert.rejects(service.switchAccount("first", async () => {}), /正在切换账号/);
    onStop(new Error("reload failed"));
    await assert.rejects(first, /reload failed/);
    assert.equal((await store.readConfig()).activeAccountId, "first");
    await assert.rejects(service.switchAccount("missing", async () => {}), /目标账号不存在/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
