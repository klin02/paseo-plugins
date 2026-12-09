import type { PluginClientContext, PluginFilePanelProps, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import type { z } from "zod";
import { SvgMessage, timelineSchema } from "./client/preview";
import { OpenDocumentProvider } from "./client/document-context";
import { createDocumentTabs, FileLauncher } from "./client/tabs";
import { parsePreviewMarkdown } from "./shared/markdown";

export default function contribute(client: PluginClientContext) {
  // Desktop/Web keeps the PDF.js reader and its current file associations.
  if (Platform.OS === "web") return () => {};
  const documents = createDocumentTabs(client);
  const FilePreview = (props: PluginFilePanelProps) => <OpenDocumentProvider open={documents.open}><FileLauncher {...props} /></OpenDocumentProvider>;
  const MessagePreview = (props: PluginTimelineItemProps<z.infer<typeof timelineSchema>>) => <OpenDocumentProvider open={documents.open}><SvgMessage {...props} /></OpenDocumentProvider>;
  const cleanup = [
    client.addFilePanel({ id: "pdf-preview", title: "PDF preview", icon: "FileText", files: { extensions: ["pdf"] }, Component: FilePreview }),
    client.addFilePanel({ id: "svg-preview", title: "SVG preview", icon: "Image", files: { extensions: ["svg", "png", "jpg", "jpeg", "gif", "webp"] }, Component: FilePreview }),
    client.addFilePanel({ id: "markdown-preview", title: "Markdown preview", icon: "FileText", files: { extensions: ["md", "markdown", "mdown", "mkd"] }, Component: FilePreview }),
    client.addTimelineRenderer({ kind: "svg-message", version: 1, schema: timelineSchema, Component: MessagePreview }),
    client.addTimelineTransformer({ id: "svg-assistant", query: { itemType: "assistant_message" }, transform: transformMessage }),
    client.addTimelineTransformer({ id: "svg-user", query: { itemType: "user_message" }, transform: transformMessage }),
  ];
  return () => { documents.dispose(); for (const remove of cleanup.reverse()) void remove(); };
}

function transformMessage({ item, phase }: { item: { text: string }; phase: "streaming" | "complete" }) {
  const parsed = parsePreviewMarkdown(item.text);
  return parsed.hasSvg || parsed.hasDocumentLink
    ? { items: [{ type: "plugin" as const, kind: "svg-message", version: 1, data: { text: item.text, phase } }] }
    : undefined;
}
