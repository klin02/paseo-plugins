import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRemote, type RemoteChange } from "../server/leafrelay.ts";

const project = { name: "Paper", id: "0123456789abcdef01234567", serverUrl: "https://overleaf.example/", url: "https://overleaf.example/project/0123456789abcdef01234567" };
const content = (text: string) => Buffer.from(text);
const file = (text: string | Buffer, type = "doc") => ({ type, data: Buffer.from(text).toString("base64"), version: 17 });
const FAKE = String.raw`
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
export async function o() {
  const path = process.env.PASEO_OVERLEAF_PUSH_FIXTURE;
  const state = JSON.parse(await readFile(path, 'utf8'));
  state.events ??= [];
  state.argv = process.argv;
  const save = () => writeFile(path, JSON.stringify(state));
  state.events.push({ method: 'connect' }); await save();
  return {
    async attachReplica() { throw new Error('attachReplica must never be called'); },
    async openProject(server, id) { state.events.push({ method: 'openProject', server, id }); await save(); return { projectKey: 'key' }; },
    async closeProject(key) { state.events.push({ method: 'closeProject', key }); await save(); },
    close() { state.events.push({ method: 'close' }); void save(); },
    async callProject(key, operation, args) {
      state.events.push({ method: operation, key, args: args.map(value => value instanceof Uint8Array ? { bytes: true, data: Buffer.from(value).toString('base64') } : value) });
      const name = args[0]; let current = state.files[name];
      if (operation === 'remote.entry') { await save(); return current ? { type: current.type, entity: { _id: name } } : undefined; }
      if (operation === 'remote.read') { await save(); if (!current) throw new Error('no file'); return Buffer.from(current.data, 'base64'); }
      if (operation === 'joinDoc') {
        if (state.changeOnJoin === name) { current.data = Buffer.from('collaborator edit').toString('base64'); current.version++; }
        await save(); return { docLines: Buffer.from(current.data, 'base64').toString('utf8').split('\n'), version: current.version };
      }
      if (state.failPath === name) { await save(); throw new Error('Cookie: DO-NOT-EXPOSE-secret'); }
      if (operation === 'applyOtUpdate') {
        const update = args[1];
        if (update.v !== current.version || update.doc !== name) throw new Error('invalid version');
        let text = Buffer.from(current.data, 'base64').toString('utf8');
        for (const op of update.op) {
          if (op.p !== 0) throw new Error('invalid position');
          if ('d' in op) { if (text !== op.d) throw new Error('wrong deletion base'); text = ''; }
          if ('i' in op) text = op.i + text;
        }
        if (update.hash !== createHash('sha1').update('blob ' + text.length + '\x00' + text).digest('hex')) throw new Error('invalid hash');
        current.data = Buffer.from(text).toString('base64'); current.version++;
        if (state.transformAfter === name) current.data = Buffer.from(text + ' concurrent').toString('base64');
      } else if (operation === 'remote.write') {
        if (!(args[1] instanceof Uint8Array)) throw new Error('must pass bytes');
        state.files[name] = { type: args[1].includes(0) ? 'file' : 'doc', data: Buffer.from(args[1]).toString('base64'), version: 1 };
      } else if (operation === 'remote.remove') delete state.files[name];
      else throw new Error('unexpected operation ' + operation);
      await save();
    },
  };
}
`;

await test("manual LeafRelay Push transport", async t => {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-overleaf-transport-"));
  const previous = process.env.PASEO_OVERLEAF_PUSH_FIXTURE;
  t.after(async () => {
    if (previous === undefined) delete process.env.PASEO_OVERLEAF_PUSH_FIXTURE; else process.env.PASEO_OVERLEAF_PUSH_FIXTURE = previous;
    await rm(temporary, { recursive: true, force: true });
  });
  async function fixture(name: string, files: Record<string, ReturnType<typeof file>>, extra: Record<string, unknown> = {}, version = "0.2.10") {
    const root = join(temporary, name), dist = join(root, "package", "dist");
    await mkdir(dist, { recursive: true });
    await writeFile(join(root, "package", "package.json"), JSON.stringify({ name: "leafrelay", version, type: "module" }));
    await writeFile(join(dist, "cli.js"), "#!/usr/bin/env node\nthrow new Error('serve must never start');\n", { mode: 0o700 });
    await writeFile(join(dist, "serve-fixture.js"), FAKE);
    const binary = join(root, "leafrelay"); await symlink(join(dist, "cli.js"), binary);
    const state = join(root, "remote.json");
    await writeFile(state, JSON.stringify({ files, ...extra })); process.env.PASEO_OVERLEAF_PUSH_FIXTURE = state;
    return { binary, state: async () => JSON.parse(await readFile(state, "utf8")) };
  }
  const writeOperations = (state: { events: { method: string }[] }) => state.events.filter(event => ["remote.write", "remote.remove", "applyOtUpdate"].includes(event.method));

  await t.test("rejects unsupported versions and unsafe paths before opening any connection", async () => {
    const fx = await fixture("wrong-version", {}, {}, "0.2.11");
    await assert.rejects(writeRemote(project, [{ path: "main.tex", before: undefined, after: content("draft") }], fx.binary), /仅支持/);
    assert.equal((await fx.state()).events, undefined);
    await assert.rejects(writeRemote(project, [{ path: "../escape", before: undefined, after: content("draft") }], fx.binary), /不安全/);
  });
  await t.test("stale remote contents stop before writes and still close the project", async () => {
    const fx = await fixture("stale", { "main.tex": file("collaborator edit") });
    const result = await writeRemote(project, [{ path: "main.tex", before: content("old"), after: content("new") }], fx.binary);
    assert.deepEqual(result.applied, []); assert.match(result.failure!.message, /远端文件已变化/);
    const state = await fx.state(); assert.equal(writeOperations(state).length, 0);
    assert(state.events.some((event: { method: string }) => event.method === "closeProject"));
  });
  await t.test("existing text uses the joined version and explicit OT without a second blind write", async () => {
    const before = "old\ntext\n", after = "new\n中文 text\n";
    const fx = await fixture("document", { "main.tex": file(before) });
    const result = await writeRemote(project, [{ path: "main.tex", before: content(before), after: content(after) }], fx.binary);
    assert.deepEqual(result, { applied: ["main.tex"], failure: null });
    const state = await fx.state();
    assert.equal(Buffer.from(state.files["main.tex"].data, "base64").toString(), after);
    assert.deepEqual(writeOperations(state).map((event: { method: string }) => event.method), ["applyOtUpdate"]);
    const joins = state.events.filter((event: { method: string }) => event.method === "joinDoc"); assert.equal(joins.length, 1);
    assert.equal(state.events.find((event: { method: string }) => event.method === "applyOtUpdate").args[1].v, 17);
    assert(!state.argv.some((argument: string) => argument.includes(after) || argument.includes(content(after).toString("base64"))));
    assert(!state.events.some((event: { method: string }) => event.method === "attachReplica"));
  });
  await t.test("a document changed during join is refused and transformed results are unconfirmed", async () => {
    let fx = await fixture("join-race", { "main.tex": file("old") }, { changeOnJoin: "main.tex" });
    let result = await writeRemote(project, [{ path: "main.tex", before: content("old"), after: content("new") }], fx.binary);
    assert.deepEqual(result.applied, []); assert.match(result.failure!.message, /写入前已变化/);
    assert.equal(writeOperations(await fx.state()).length, 0);
    fx = await fixture("ot-transform", { "main.tex": file("old") }, { transformAfter: "main.tex" });
    result = await writeRemote(project, [{ path: "main.tex", before: content("old"), after: content("new") }], fx.binary);
    assert.deepEqual(result.applied, []); assert.match(result.failure!.message, /结果未确认/);
    assert.equal(writeOperations(await fx.state()).length, 1);
  });
  await t.test("explicit additions, binary replacement and deletion use byte-aware remote operations", async () => {
    const before = Buffer.from([0, 1, 2]), after = Buffer.from([0, 3, 4]);
    const fx = await fixture("files", { "figure.pdf": file(before, "file"), "removed.tex": file("delete me") });
    const changes: RemoteChange[] = [
      { path: "new.tex", before: undefined, after: content("new file") },
      { path: "figure.pdf", before, after },
      { path: "removed.tex", before: content("delete me"), after: undefined },
    ];
    const result = await writeRemote(project, changes, fx.binary);
    assert.deepEqual(result, { applied: changes.map(change => change.path), failure: null });
    const state = await fx.state(); assert.equal(state.files["removed.tex"], undefined);
    assert.deepEqual(Buffer.from(state.files["figure.pdf"].data, "base64"), after);
    assert.deepEqual(writeOperations(state).map((event: { method: string }) => event.method), ["remote.write", "remote.write", "remote.remove"]);
  });
  await t.test("partial failure reports only verified writes and never exposes daemon diagnostics", async () => {
    const fx = await fixture("partial", {}, { failPath: "second.tex" });
    const result = await writeRemote(project, [
      { path: "first.tex", before: undefined, after: content("first") },
      { path: "second.tex", before: undefined, after: content("second") },
      { path: "third.tex", before: undefined, after: content("third") },
    ], fx.binary);
    assert.deepEqual(result.applied, ["first.tex"]); assert.equal(result.failure?.path, "second.tex");
    assert.match(result.failure!.message, /结果未确认/); assert(!JSON.stringify(result).includes("DO-NOT-EXPOSE"));
    const state = await fx.state(); assert.equal(state.files["third.tex"], undefined);
    assert(state.events.some((event: { method: string }) => event.method === "closeProject"));
  });
});
