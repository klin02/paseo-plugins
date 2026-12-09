import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderScript } from "./render-script.ts";
import { pageRenderEdge } from "../shared/resolution.ts";
import { pdfPageSizes } from "./pdf-metadata.ts";

const execute = promisify(execFile);
const MAX_IMAGE = 8 * 1024 * 1024;
type Image = { uri: string; width: number; height: number };

export function pngImage(bytes: Buffer): Image {
  if (bytes.length < 24 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("The renderer did not return a PNG image.");
  if (bytes.length > MAX_IMAGE) throw new Error("The rendered image is too large; reduce the zoom.");
  return { uri: `data:image/png;base64,${bytes.toString("base64")}`, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export async function containedFile(root: string, name: string, base = root): Promise<string> {
  const directory = await realpath(root);
  const path = await realpath(resolve(base, name));
  const tail = relative(directory, path);
  if (tail === ".." || tail.startsWith("../") || isAbsolute(tail)) throw new Error("Preview files must stay inside the active workspace, including symlink targets.");
  const metadata = await stat(path);
  if (!metadata.isFile()) throw new Error("The preview target is not a regular file.");
  if (metadata.size > 64 * 1024 * 1024) throw new Error("Preview is limited to files up to 64 MiB.");
  return path;
}

export class PreviewService {
  private temp = mkdtemp(join(tmpdir(), "android-pdf-md-preview-"));
  private cache = new Map<string, Image>();
  private pending = new Map<string, Promise<Image>>();
  private cacheBytes = 0;
  private queue: Promise<unknown> = Promise.resolve();

  async close() { await this.queue.catch(() => {}); await rm(await this.temp, { recursive: true, force: true }); }

  private render(key: string, create: () => Promise<Image>): Promise<Image> {
    const cached = this.cache.get(key);
    if (cached) { this.cache.delete(key); this.cache.set(key, cached); return Promise.resolve(cached); }
    const active = this.pending.get(key);
    if (active) return active;
    if (this.pending.size >= 32) return Promise.reject(new Error("The preview queue is full. Retry shortly."));
    const task = this.queue.then(create).then((value) => {
      this.cache.set(key, value); this.cacheBytes += value.uri.length;
      for (const [old, image] of this.cache) {
        if (this.cacheBytes <= 24 * 1024 * 1024) break;
        this.cache.delete(old); this.cacheBytes -= image.uri.length;
      }
      return value;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, task); this.queue = task.catch(() => {});
    return task;
  }

  private async command(command: string, args: string[]) {
    try { return await execute(command, args, { timeout: 30000, maxBuffer: MAX_IMAGE + 1024, encoding: "buffer" }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`Preview needs ${command} on the daemon. See the plugin README for setup.`);
      const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim().slice(-450);
      throw new Error(stderr || `Preview renderer ${command} failed or exceeded 30 seconds.`);
    }
  }

  async info(root: string, source: string) {
    const path = await containedFile(root, source);
    const bytes = await readFile(path);
    if (!bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) throw new Error("This file is not a PDF.");
    const { stdout } = await this.command("pdfinfo", [path]);
    const pages = Number(/^Pages:\s+(\d+)/m.exec(stdout.toString())?.[1]);
    if (!pages) throw new Error("PDF has no readable pages (it may be encrypted).");
    const details = await this.command("pdfinfo", ["-f", "1", "-l", String(pages), path]);
    const sizes = pdfPageSizes(details.stdout.toString(), pages);
    const s = await stat(path);
    return { pages, sizes, version: `${s.mtimeMs}:${s.ctimeMs}:${s.size}` };
  }

  async page(root: string, input: { path: string; page: number; width: number; version: string }) {
    const path = await containedFile(root, input.path);
    const s = await stat(path);
    if (`${s.mtimeMs}:${s.ctimeMs}:${s.size}` !== input.version) throw new Error("The PDF changed. Press Refresh to reload it.");
    return this.render(`pdf:${path}:${input.version}:${input.page}:${input.width}`, async () => {
      const output = await mkdtemp(join(await this.temp, "page-"));
      try {
        const details = await this.command("pdfinfo", ["-f", String(input.page), "-l", String(input.page), path]);
        const size = /^Page(?:\s+\d+)?\s+size:\s+([\d.]+) x ([\d.]+) pts/m.exec(details.stdout.toString());
        if (!size || Number(size[1]) <= 0 || Number(size[2]) <= 0) throw new Error("The PDF page dimensions could not be read.");
        let [pageWidth, pageHeight] = [Number(size[1]), Number(size[2])];
        const rotation = Number(/^Page(?:\s+\d+)?\s+rot:\s+(-?\d+)/m.exec(details.stdout.toString())?.[1] ?? 0);
        if (Math.abs(rotation % 180) === 90) [pageWidth, pageHeight] = [pageHeight, pageWidth];
        const edge = pageRenderEdge(pageWidth, pageHeight, input.width);
        await this.command("pdftoppm", ["-f", String(input.page), "-l", String(input.page), "-singlefile", "-scale-to", String(edge), "-png", path, join(output, "page")]);
        return pngImage(await readFile(join(output, "page.png")));
      } finally { await rm(output, { recursive: true, force: true }); }
    });
  }

  async image(root: string, input: { source: string; documentPath?: string; width: number }): Promise<Image> {
    let bytes: Buffer;
    let svg = false;
    if (/^\s*<svg\b/i.test(input.source)) { bytes = Buffer.from(input.source); svg = true; }
    else if (input.source.startsWith("data:image/")) {
      const data = /^data:(image\/(?:svg\+xml|png|jpeg|gif|webp))((?:;[^,]*)?),(.*)$/s.exec(input.source);
      if (!data) throw new Error("Unsupported image data URL.");
      bytes = data[2].split(";").includes("base64") ? Buffer.from(data[3], "base64") : Buffer.from(decodeURIComponent(data[3]));
      svg = data[1] === "image/svg+xml";
    } else {
      if (/^[a-z][a-z0-9+.-]*:/i.test(input.source) && !input.source.startsWith("file:")) throw new Error("Remote SVG previews are disabled. Save the SVG in the workspace first.");
      const document = input.documentPath ? await containedFile(root, input.documentPath) : undefined;
      let source = input.source.split(/[?#]/, 1)[0];
      try { source = decodeURIComponent(source); } catch { /* Keep literal filenames with percent signs. */ }
      if (source.startsWith("file:")) source = fileURLToPath(source);
      const path = await containedFile(root, source, document ? dirname(document) : root);
      bytes = await readFile(path);
      svg = /\.svg$/i.test(path) || /^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(bytes.toString("utf8", 0, 300));
    }
    if (bytes.length > (svg ? 2 * 1024 * 1024 : MAX_IMAGE)) throw new Error("Image exceeds the preview size limit.");
    const key = `${svg ? "svg" : "image"}:${createHash("sha256").update(bytes).digest("hex")}:${input.width}`;
    return this.render(key, async () => {
      const directory = await mkdtemp(join(await this.temp, "image-"));
      try {
        const path = join(directory, svg ? "image.svg" : "image.bin");
        await writeFile(path, bytes);
        const helper = join(directory, "render.py");
        await writeFile(helper, renderScript);
        const result = await this.command("python3", [helper, path, String(input.width), svg ? "svg" : "image"]);
        return pngImage(result.stdout);
      } finally { await rm(directory, { recursive: true, force: true }); }
    });
  }
}
