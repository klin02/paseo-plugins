import type { PluginCleanup, RpcOutput } from "@getpaseo/plugin";
import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { listDocuments, openDocument } from "../shared/preview";
import type { DocumentOpener } from "./document-context";

type Document = RpcOutput<typeof openDocument>;

/** Reconnect persisted tabs even when the daemon is still starting up. */
export function createDocumentTabs(
  client: PluginClientContext,
  ComponentFor: (document: Document) => ComponentType<PluginWorkspacePanelProps>,
) {
  const panels = new Map<string, PluginCleanup>();
  const registering = new Set<string>();
  const listeners = new Set<() => void>();
  let snapshot: readonly Document[] = [];
  let disposed = false;
  let inflight: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;

  const report = (error: unknown) => {
    if (!disposed) console.warn("Could not restore preview document tabs", error);
  };
  const notify = () => {
    for (const listener of listeners) {
      try { listener(); } catch (error) { report(error); }
    }
  };
  const scheduleRetry = () => {
    if (disposed || retry !== undefined) return;
    const delay = Math.min(1000 * 2 ** Math.min(retryAttempt++, 5), 30_000);
    retry = setTimeout(() => {
      retry = undefined;
      void restore().catch(report);
    }, delay);
  };
  const register = (document: Document) => {
    if (disposed || panels.has(document.id) || registering.has(document.id)) return;
    registering.add(document.id);
    try {
      const Component = ComponentFor(document);
      if (disposed) return;
      const remove = client.addWorkspacePanel({
        id: document.id, title: document.title,
        icon: document.kind === "image" ? "Image" : "FileText", Component,
      });
      if (disposed) { void remove(); return; }
      panels.set(document.id, remove);
      snapshot = [...snapshot, document];
      notify();
    } finally {
      registering.delete(document.id);
    }
  };
  const restore = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (inflight) return inflight;
    if (retry !== undefined) { clearTimeout(retry); retry = undefined; }
    inflight = Promise.resolve().then(async () => {
      if (disposed) return;
      try {
        const documents = await client.rpc(listDocuments, {});
        if (disposed) return;
        const registrationErrors: unknown[] = [];
        for (const document of documents) {
          try { register(document); }
          catch (error) { registrationErrors.push(error); report(error); }
        }
        if (registrationErrors.length) throw new AggregateError(registrationErrors, "Some preview document tabs could not be restored. Retrying automatically.");
        retryAttempt = 0;
      } catch (error) {
        scheduleRetry();
        throw error;
      }
    }).finally(() => { inflight = undefined; });
    return inflight;
  };
  const open: DocumentOpener = async (input, beforeFocus) => {
    if (disposed) return;
    const document = await client.rpc(openDocument, input);
    if (disposed) return;
    register(document);
    if (!disposed) beforeFocus?.();
    if (!disposed) client.openPanel(document.id, { workspaceId: document.workspaceId });
  };

  void restore().catch(report);
  return {
    open, restore,
    subscribe(listener: () => void) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (retry !== undefined) clearTimeout(retry);
      listeners.clear();
      for (const remove of panels.values()) {
        try { void Promise.resolve(remove()).catch(() => {}); } catch {}
      }
      panels.clear();
      snapshot = [];
    },
  };
}
