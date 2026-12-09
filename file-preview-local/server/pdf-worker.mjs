// PDF page renderer, run with the system `node` as a child of the plugin.
// Paseo Desktop's plugin runtime (a hardened, signed Electron helper on macOS) refuses to load
// third-party native addons, and pdf.js needs @napi-rs/canvas to rasterize pages in Node.
//
// Protocol: one JSON request per stdin line, one JSON response per stdout line.
//   { id, op: "info", file }                 -> { id, pages, sizes, outline }
//   { id, op: "page", file, page, width }     -> { id, base64, width, height }
//   { id, op: "text", file, page }            -> { id, text }
//   any failure                               -> { id, error }
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

// stdout carries the protocol; keep library warnings off it.
console.log = console.info = console.warn = (...args) => process.stderr.write(args.join(" ") + "\n");

const pdfjsRoot = process.argv[2];
const pdfjs = await import(pathToFileURL(path.join(pdfjsRoot, "legacy", "build", "pdf.mjs")).href);
const OPEN_DOCS = 3;
const docs = new Map();

async function pdfVersion(file) {
  const { ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
  return `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
}

async function openPdf(file, expectedVersion) {
  const version = await pdfVersion(file);
  if (expectedVersion && version !== expectedVersion) throw new Error("PDF changed; reload the document");
  const key = JSON.stringify([file, version]);
  let doc = docs.get(key);
  if (doc) {
    docs.delete(key); // refresh LRU position
  } else {
    const bytes = new Uint8Array(await readFile(file));
    if (version !== await pdfVersion(file)) throw new Error("PDF changed; reload the document");
    const task = pdfjs.getDocument({
      data: bytes,
      cMapUrl: path.join(pdfjsRoot, "cmaps") + path.sep,
      cMapPacked: true,
      standardFontDataUrl: path.join(pdfjsRoot, "standard_fonts") + path.sep,
      isEvalSupported: false,
      verbosity: 0,
    });
    task.onPassword = () => task.destroy();
    doc = task.promise.catch((error) => {
      docs.delete(key);
      throw new Error(/password|destroy/i.test(String(error)) ? "This PDF is password protected" : `Could not open PDF: ${error}`);
    });
  }
  docs.set(key, doc);
  while (docs.size > OPEN_DOCS) {
    const [oldest, oldDoc] = docs.entries().next().value;
    docs.delete(oldest);
    oldDoc.then((d) => d.destroy()).catch(() => {});
  }
  return doc;
}

async function readOutline(doc) {
  const outline = [];
  async function visit(items, depth) {
    for (const item of items) {
      try {
        const destination = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
        const ref = destination?.[0];
        const index = typeof ref === "number" ? ref : ref == null ? -1 : await doc.getPageIndex(ref);
        if (index >= 0 && index < doc.numPages) outline.push({ title: item.title, page: index + 1, depth });
      } catch {
        // Broken destinations must not hide the other bookmarks.
      }
      if (item.items?.length) await visit(item.items, depth + 1);
    }
  }
  await visit((await doc.getOutline()) ?? [], 0);
  return outline;
}

async function documentInfo(doc) {
  const sizes = [];
  for (let page = 1; page <= doc.numPages; page++) {
    const pdfPage = await doc.getPage(page);
    const { width, height } = pdfPage.getViewport({ scale: 1 });
    sizes.push({ width, height });
  }
  return { pages: doc.numPages, sizes, outline: await readOutline(doc) };
}

async function pageText(pdfPage) {
  const { items } = await pdfPage.getTextContent();
  let text = "";
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    if (item.str && text && !/\s$/.test(text) && !/^\s/.test(item.str)) text += " ";
    text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return { text: text.trim() };
}

async function handle({ op, file, page, width, version }) {
  const doc = await openPdf(file, version);
  if (op === "info") return documentInfo(doc);
  if (!Number.isInteger(page) || page < 1 || page > doc.numPages) throw new Error("No such page");
  const pdfPage = await doc.getPage(page);
  try {
    if (op === "text") return await pageText(pdfPage);
    const viewport = pdfPage.getViewport({ scale: width / pdfPage.getViewport({ scale: 1 }).width });
    const { canvas, context } = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await pdfPage.render({ canvasContext: context, viewport }).promise;
    const jpeg = canvas.toBuffer("image/jpeg", 85);
    return { base64: jpeg.toString("base64"), width: canvas.width, height: canvas.height };
  } finally {
    pdfPage.cleanup();
  }
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let id = null;
  try {
    const request = JSON.parse(line);
    id = request.id;
    process.stdout.write(JSON.stringify({ id, ...(await handle(request)) }) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({ id, error: error instanceof Error ? error.message : String(error) }) + "\n");
  }
});
// When stdin closes, Node exits on its own once in-flight renders finish.
