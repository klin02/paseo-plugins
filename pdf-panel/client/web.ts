import { createElement, useEffect, useRef } from "react";
import { Platform } from "react-native";
import { viewerHtml } from "./viewer.generated";
import type { DownloadStatus } from "./download-state";
import { readPosition, type Position } from "./position";

type Frame = { contentWindow: { postMessage(data: unknown, origin: string): void } | null };
type Message = { source: unknown; data: { type?: string; position?: unknown; bytes?: unknown; error?: unknown } | null };
type Writable = { write(bytes: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> };
declare const window: {
  isSecureContext: boolean;
  showSaveFilePicker?: (options: unknown) => Promise<{ createWritable(): Promise<Writable> }>;
  addEventListener(type: "message", listener: (event: Message) => void): void;
  removeEventListener(type: "message", listener: (event: Message) => void): void;
};
declare const document: {
  createElement(tag: "a"): { href: string; download: string; click(): void; remove(): void };
  body: { appendChild(element: unknown): void };
};
declare const navigator: { userAgent: string };
declare const Blob: { new(parts: Uint8Array[], options: { type: string }): unknown };
declare const URL: { createObjectURL(blob: unknown): string; revokeObjectURL(url: string): void };
let downloadNumber = 0;
const downloadUrls = new Map<string, ReturnType<typeof setTimeout>>();
export function disposeDownloadUrls() {
  if (Platform.OS !== "web") return;
  for (const [url, timer] of downloadUrls) { clearTimeout(timer); URL.revokeObjectURL(url); }
  downloadUrls.clear();
}
export async function savePdf(name: string, bytes: Uint8Array | undefined, report: (status: DownloadStatus) => void, sourceError?: string) {
  const id = `${Date.now()}-${++downloadNumber}`;
  name = name.replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 255) || "document.pdf";
  const client = `${navigator.userAgent}; secure=${window.isSecureContext}; savePicker=${typeof window.showSaveFilePicker === "function"}`.slice(0, 600);
  const update = (phase: DownloadStatus["phase"], message: string, written = 0) => {
    report({ id, name, phase, written, total: bytes?.byteLength ?? 0, message, updatedAt: Date.now(), client });
  };
  update("preparing", "正在准备已加载的 PDF。");
  if (!bytes?.byteLength) { update("failed", sourceError || "PDF 尚未加载完成，请等待后重试。"); return; }
  let writer: Writable | undefined;
  let fallbackReason = "当前客户端未提供可确认保存结果的接口。";
  try {
    if (window.isSecureContext && typeof window.showSaveFilePicker === "function") {
      update("choosing", "请选择保存位置；保存对话框可能在其他窗口后面。");
      let handle;
      try {
        handle = await window.showSaveFilePicker({ suggestedName: name,
          types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }] });
      } catch (error) {
        // Some desktop clients expose this API but block it; the browser download remains available.
        if (!["SecurityError", "NotAllowedError", "NotSupportedError"].includes((error as { name?: string })?.name || "")) throw error;
        const blocked = error as { name: string; message?: string };
        fallbackReason = `保存对话框不可用：${blocked.name}: ${blocked.message || ""}`.slice(0, 700);
      }
      if (handle) {
        writer = await handle.createWritable();
        update("saving", "正在写入文件。", 0);
        for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) {
          const chunk = bytes.subarray(offset, offset + 1024 * 1024);
          await writer.write(chunk);
          update("saving", "正在写入文件。", offset + chunk.length);
        }
        await writer.close(); writer = undefined;
        update("saved", "文件已保存。", bytes.length);
        return;
      }
    }
    // Download from the app window rather than the embedded reader frame.
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    downloadUrls.set(url, setTimeout(() => { URL.revokeObjectURL(url); downloadUrls.delete(url); }, 60_000));
    const anchor = document.createElement("a");
    try {
      anchor.href = url; anchor.download = name; document.body.appendChild(anchor); anchor.click();
    } finally { anchor.remove(); }
    update("handed-off", `${fallbackReason} 已交给浏览器，请查看下载列表；未出现时检查下载拦截，或重试。`);
  } catch (error) {
    if (writer) await writer.abort().catch(() => {});
    const failure = error as { name?: string; message?: string };
    if (failure?.name === "AbortError") update("cancelled", "已取消保存。");
    else update("failed", `${failure?.name || "Error"}: ${failure?.message || String(error)}`.slice(0, 1200));
  }
}

export function WebReader(props: { name: string; onDownloadStatus(status: DownloadStatus): void; bytes?: Uint8Array; error?: string; initialPosition?: Position;
  onPosition(position: Position): void; foreground: string; background: string }) {
  const frame = useRef<Frame | null>(null);
  const ready = useRef(false);
  const latest = useRef(props);
  latest.current = props;
  const position = useRef(props.initialPosition);
  function send() {
    if (!ready.current) return;
    const current = latest.current;
    // PDF.js transfers its input buffer to a worker; never transfer Paseo's shared bytes.
    frame.current?.contentWindow?.postMessage({ type: "pdf-load", bytes: current.bytes?.slice(),
      position: position.current, error: current.error,
      foreground: current.foreground, background: current.background }, "*");
  }
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const listener = (event: Message) => {
      if (event.source !== frame.current?.contentWindow || !event.data) return;
      if (event.data.type === "pdf-ready") { ready.current = true; send(); }
      if (event.data.type === "pdf-download") {
        const bytes = event.data.bytes instanceof Uint8Array ? event.data.bytes : undefined;
        void savePdf(latest.current.name, bytes, status => {
          frame.current?.contentWindow?.postMessage({ type: "pdf-download-status", status }, "*");
          latest.current.onDownloadStatus(status);
        },
          typeof event.data.error === "string" ? event.data.error : undefined);
      }
      if (event.data.type === "pdf-position") {
        const next = readPosition(event.data.position);
        if (!next) return;
        position.current = next;
        // Host setters can retarget before unmount cleanup; persist only live frame events.
        latest.current.onPosition(next);
      }
    };
    window.addEventListener("message", listener);
    return () => {
      window.removeEventListener("message", listener);
    };
  }, []);
  useEffect(send, [props.bytes, props.error, props.foreground, props.background]);
  if (Platform.OS !== "web") return null;
  return createElement("iframe", { ref: frame, srcDoc: viewerHtml, title: "PDF reader",
    onLoad: () => { ready.current = true; send(); },
    sandbox: "allow-scripts allow-same-origin allow-downloads allow-popups",
    referrerPolicy: "no-referrer", style: { width: "100%", height: "100%", border: 0, flex: 1, minHeight: 0 } });
}
