import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pdfReadingPosition, type PdfReadingPosition } from "../shared/preview.ts";
import type { WorkspaceLookup } from "./preview.ts";
import { resolvePdf } from "./remote.ts";

type Document = { workspaceId: string; path: string };
type Context = { paseo: WorkspaceLookup };

async function positionFile(document: Document, { paseo }: Context) {
  const { root, file } = await resolvePdf(document.workspaceId, document.path, paseo);
  const key = createHash("sha256")
    .update(JSON.stringify([document.workspaceId, root, path.relative(root, file)]))
    .digest("hex");
  const home = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo");
  return path.join(home, "file-preview-local", "pdf-positions", key + ".json");
}

export async function readPdfPosition(document: Document, context: Context) {
  const file = await positionFile(document, context);
  try {
    const stored = pdfReadingPosition.safeParse(JSON.parse(await readFile(file, "utf8")));
    return { position: stored.success ? stored.data : null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) {
      return { position: null };
    }
    throw error;
  }
}

export async function writePdfPosition(input: Document & { position: PdfReadingPosition }, context: Context) {
  const file = await positionFile(input, context);
  const position = pdfReadingPosition.parse(input.position);
  const temporary = file + "." + randomUUID() + ".tmp";
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, JSON.stringify(position), { mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  return { saved: true as const };
}
