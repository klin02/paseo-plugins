import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DocumentRegistry, readMarkdown } from "../server/documents.ts";

test("document IDs persist, dedupe concurrent clicks and resolve document-relative links", async () => {
  const root = await mkdtemp(join(tmpdir(), "preview-documents-"));
  try {
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs", "readme.md"), "# Example\n");
    await writeFile(join(root, "test file.pdf"), "%PDF-1.4");
    const path = join(root, "state", "documents.json");
    const registry = new DocumentRegistry(path);
    assert.deepEqual(await registry.list(), []);
    const [one, same] = await Promise.all([
      registry.open(root, "workspace-a", "../test%20file.pdf", join(root, "docs/readme.md")),
      registry.open(root, "workspace-a", join(root, "test file.pdf")),
    ]);
    assert.equal(one.id, same.id);
    assert.equal(one.kind, "pdf");
    assert.equal(one.title, "test file.pdf");
    const markdown = await registry.open(root, "workspace-a", "docs/readme.md");
    assert.notEqual(markdown.id, one.id);
    assert.equal(markdown.kind, "markdown");
    assert.equal((await registry.open(root, "workspace-a", pathToFileURL(one.path).href)).id, one.id);
    assert.equal((await registry.open(root, "workspace-a", one.path + "#page=2")).id, one.id);
    assert.equal((await new DocumentRegistry(path).list()).length, 2);
    assert.equal((await readMarkdown(root, markdown.path)).text, "# Example\n");
    await assert.rejects(registry.open(root, "workspace-a", "https://example.com/a.pdf"), /local document/);
    await writeFile(join(root, "unsafe.txt"), "text");
    await assert.rejects(registry.open(root, "workspace-a", "unsafe.txt"), /support PDF/);
    const other = await registry.open(root, "workspace-b", one.path);
    assert.notEqual(other.id, one.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});
