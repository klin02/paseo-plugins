import assert from "node:assert/strict";
import { test } from "node:test";
import { saveAndroidPdf } from "../client/pdf-download.ts";

const directory = "content://test/tree/documents";
const uri = "content://test/document/paper.pdf";

test("Android Preview saves the original PDF and handles cancellation and transfer failures", async (t) => {
  const globals = globalThis as typeof globalThis & { expo?: unknown };
  const oldExpo = globals.expo;
  t.after(() => {
    if (oldExpo === undefined) delete globals.expo;
    else globals.expo = oldExpo;
  });

  const original = Buffer.from("%PDF-1.7\noriginal bytes\n");
  const writes: Buffer[] = [];
  const offsets: number[] = [];
  let granted = true;
  let created = 0;
  let removed = 0;
  globals.expo = { modules: { ExponentFileSystem: {
    async requestDirectoryPermissionsAsync(initial: unknown) {
      assert.equal(initial, null);
      return { granted, directoryUri: directory };
    },
    async createSAFFileAsync(folder: string, name: string, mime: string) {
      assert.deepEqual([folder, name, mime], [directory, "paper.pdf", "application/pdf"]);
      created++;
      writes.length = 0;
      return uri;
    },
    async writeAsStringAsync(target: string, bytes: string, options: object) {
      assert.equal(target, uri);
      assert.deepEqual(options, { encoding: "base64", append: writes.length > 0 });
      writes.push(Buffer.from(bytes, "base64"));
    },
    async deleteAsync(target: string, options: object) {
      assert.equal(target, uri);
      assert.deepEqual(options, { idempotent: true });
      removed++;
    },
  } } };

  const read = async (offset: number) => {
    offsets.push(offset);
    return { base64: original.subarray(offset, offset + 9).toString("base64"), size: original.length };
  };
  const { signal } = new AbortController();
  assert.equal(await saveAndroidPdf("paper.pdf", read, signal), true);
  assert.deepEqual(offsets, [0, 9, 18]);
  assert.deepEqual(Buffer.concat(writes), original);
  assert.equal(created, 1);
  assert.equal(removed, 0);

  granted = false;
  assert.equal(await saveAndroidPdf("paper.pdf", async () => assert.fail("Read after cancelling picker"), signal), false);
  assert.equal(created, 1);
  granted = true;

  await assert.rejects(saveAndroidPdf("paper.pdf", async (offset) => {
    if (offset > 0) throw new Error("Disconnected");
    return read(offset);
  }, signal), /Disconnected/);
  assert.equal(removed, 1);

  const controller = new AbortController();
  await assert.rejects(saveAndroidPdf("paper.pdf", async (offset) => {
    if (offset > 0) controller.abort();
    return read(offset);
  }, controller.signal), /cancelled/);
  assert.equal(removed, 2);
});
