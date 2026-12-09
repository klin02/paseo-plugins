import { createContext, useContext, type ReactNode } from "react";

export type OpenDocumentInput = { workspaceId?: string; agentId?: string; source: string; documentPath?: string };
export type DocumentOpener = (input: OpenDocumentInput, beforeFocus?: () => void) => Promise<void>;
const DocumentContext = createContext<DocumentOpener | null>(null);

export function OpenDocumentProvider({ open, children }: { open: DocumentOpener; children: ReactNode }) {
  return <DocumentContext.Provider value={open}>{children}</DocumentContext.Provider>;
}
export const useDocumentOpener = () => useContext(DocumentContext);
