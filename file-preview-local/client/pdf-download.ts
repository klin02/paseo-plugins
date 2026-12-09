type PdfChunk = { base64: string; size: number };

interface AndroidFileSystem {
  requestDirectoryPermissionsAsync(initialUri: null): Promise<{ granted: boolean; directoryUri?: string }>;
  createSAFFileAsync(directory: string, name: string, mimeType: string): Promise<string>;
  writeAsStringAsync(uri: string, base64: string, options: { encoding: "base64"; append: boolean }): Promise<void>;
  deleteAsync(uri: string, options: { idempotent: boolean }): Promise<void>;
}

declare const atob: (base64: string) => string;
declare const Blob: new (parts: ArrayBuffer[], options: { type: string }) => object;
declare const URL: { createObjectURL(blob: object): string; revokeObjectURL(url: string): void };
declare const document: {
  createElement(tag: "a"): { href: string; download: string; click(): void; remove(): void };
  body: { appendChild(element: object): void };
};

function checkAborted(signal: AbortSignal) {
  if (signal.aborted) throw new Error("PDF download cancelled");
}

async function transferPdf(
  read: (offset: number) => Promise<PdfChunk>,
  write: (base64: string, offset: number) => void | Promise<void>,
  signal: AbortSignal,
) {
  let offset = 0;
  let size: number | undefined;
  while (size === undefined || offset < size) {
    checkAborted(signal);
    const chunk = await read(offset);
    checkAborted(signal);
    size ??= chunk.size;
    const { base64 } = chunk;
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    const length = base64.length * 3 / 4 - padding;
    if (chunk.size !== size || length <= 0 || base64.length % 4 !== 0 || offset + length > size) {
      throw new Error("Incomplete PDF transfer");
    }
    await write(base64, offset);
    checkAborted(signal);
    offset += length;
  }
}

export async function saveAndroidPdf(name: string, read: (offset: number) => Promise<PdfChunk>, signal: AbortSignal) {
  // Paseo 0.16.2 bundles Expo FileSystem, but its plugin SDK does not expose Android's picker.
  const host = globalThis as typeof globalThis & { expo?: { modules?: { ExponentFileSystem?: Partial<AndroidFileSystem> } } };
  const files = host.expo?.modules?.ExponentFileSystem;
  if (!files || typeof files.requestDirectoryPermissionsAsync !== "function" ||
      typeof files.createSAFFileAsync !== "function" || typeof files.writeAsStringAsync !== "function" ||
      typeof files.deleteAsync !== "function") {
    throw new Error("Saving from Preview requires this Android build's file picker. Download is available in Files.");
  }

  const folder = await files.requestDirectoryPermissionsAsync(null);
  if (!folder.granted) return false;
  if (!folder.directoryUri) throw new Error("The file picker did not return a folder");
  const directory = folder.directoryUri;
  let uri: string | undefined;
  const { createSAFFileAsync, writeAsStringAsync, deleteAsync } = files;
  try {
    await transferPdf(read, async (base64, offset) => {
      uri ??= await createSAFFileAsync.call(files, directory, name, "application/pdf");
      await writeAsStringAsync.call(files, uri, base64, { encoding: "base64", append: offset > 0 });
    }, signal);
    return true;
  } catch (error) {
    if (uri) {
      try { await deleteAsync.call(files, uri, { idempotent: true }); }
      catch { throw new Error("PDF download failed and the incomplete file could not be removed", { cause: error }); }
    }
    throw error;
  }
}

export async function downloadPdf(name: string, read: (offset: number) => Promise<PdfChunk>, signal: AbortSignal) {
  const parts: ArrayBuffer[] = [];
  await transferPdf(read, (base64) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    parts.push(bytes.buffer);
  }, signal);

  const anchor = document.createElement("a");
  const url = URL.createObjectURL(new Blob(parts, { type: "application/pdf" }));
  try {
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // The browser may still be using the URL while its save prompt is open.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
