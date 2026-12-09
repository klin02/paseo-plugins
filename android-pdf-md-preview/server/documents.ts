import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { documentSchema } from "../shared/document-schema.ts";
import { containedFile } from "./preview.ts";

type Document = z.infer<typeof documentSchema>;
export class DocumentRegistry {
  private queue: Promise<unknown> = Promise.resolve();
  private path: string;
  constructor(path: string) { this.path = path; }

  async list(): Promise<Document[]> {
    await this.queue;
    return this.read();
  }
  private async read(): Promise<Document[]> {
    try { return z.array(documentSchema).parse(JSON.parse(await readFile(this.path, "utf8"))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  async open(root: string, workspaceId: string, source: string, documentPath?: string) {
    const document = documentPath ? await containedFile(root, documentPath) : undefined;
    if (/^[a-z][a-z0-9+.-]*:/i.test(source) && !source.startsWith("file:")) throw new Error("Only local document links can open in preview tabs.");
    let name = source.replace(/(?:#.*|\?[^/]*$)/, "").replace(/:\d+(?::\d+)?(?:-\d+)?$/, "");
    if (name.startsWith("file:")) name = fileURLToPath(name);
    else { try { name = decodeURIComponent(name); } catch { /* Keep literal percent filenames. */ } }
    const path = await containedFile(root, resolve(document ? dirname(document) : root, name));
    const extension = path.split(".").pop()!.toLowerCase();
    const kind = extension === "pdf" ? "pdf" : ["md", "markdown", "mdown", "mkd"].includes(extension) ? "markdown" : ["svg", "png", "jpg", "jpeg", "gif", "webp"].includes(extension) ? "image" : undefined;
    if (!kind) throw new Error("Preview tabs support PDF, Markdown, SVG, PNG, JPEG, GIF and WebP.");
    const entry = { id: "document-" + createHash("sha256").update(workspaceId + "\0" + path).digest("hex").slice(0, 24), workspaceId, path, title: path.split("/").pop()!, kind } satisfies Document;
    const task = this.queue.then(async () => {
      const entries = await this.read();
      if (!entries.some((item) => item.id === entry.id)) {
        entries.push(entry);
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path + ".tmp", JSON.stringify(entries), { mode: 0o600 });
        await rename(this.path + ".tmp", this.path);
      }
      return entry;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}

export async function readMarkdown(root: string, source: string) {
  const path = await containedFile(root, source);
  const metadata = await stat(path);
  if (metadata.size > 2 * 1024 * 1024) throw new Error("Markdown preview is limited to 2 MiB.");
  return { text: (await readFile(path, "utf8")).replace(/^\uFEFF/, ""), version: `${metadata.mtimeMs}:${metadata.size}` };
}
