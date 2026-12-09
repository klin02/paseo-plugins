import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { PdfReader } from "./pdf-document";

export function PdfFilePanel({ file, workspaceId, host, layout, theme }: PluginFilePanelProps) {
  return <WatchedPdf key={JSON.stringify([host.id, workspaceId, file.path])}
    file={file} workspaceId={workspaceId} layout={layout} theme={theme} />;
}

function WatchedPdf({ file, workspaceId, layout, theme }: Pick<PluginFilePanelProps, "file" | "workspaceId" | "layout" | "theme">) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const unwatch = file.watch(() => {
      clearTimeout(timeout);
      timeout = setTimeout(() => setRevision((current) => current + 1), 250);
    });
    return () => {
      clearTimeout(timeout);
      unwatch();
    };
  }, [file]);
  return <PdfReader workspaceId={workspaceId} path={file.path} layout={layout} theme={theme} refreshRevision={revision} />;
}
