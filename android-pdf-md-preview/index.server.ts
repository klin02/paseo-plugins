import type { PluginServerContext } from "@getpaseo/plugin/server";
import { pdfInfo, pdfPage, previewImage, openDocument, listDocuments, readDocument } from "./shared/preview";
import { PreviewService } from "./server/preview";
import { DocumentRegistry, readMarkdown } from "./server/documents";
import { homedir } from "node:os";
import { join } from "node:path";

export default function contribute(server: PluginServerContext) {
  const service = new PreviewService();
  const documents = new DocumentRegistry(join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "android-pdf-md-preview", "documents.json"));
  server.handle(pdfInfo, async (input, { paseo }) => service.info(await directory(input, paseo), input.path));
  server.handle(pdfPage, async (input, { paseo }) => service.page(await directory(input, paseo), input));
  server.handle(previewImage, async (input, { paseo }) => service.image(await directory(input, paseo), input));
  server.handle(listDocuments, () => documents.list());
  server.handle(readDocument, async (input, { paseo }) => readMarkdown(await directory(input, paseo), input.path));
  server.handle(openDocument, async (input, { paseo }) => {
    const workspaceId = input.workspaceId || (input.agentId ? (await paseo.agents.ref(input.agentId).refresh())?.agent.workspaceId : undefined);
    if (!workspaceId) throw new Error("A workspace is required for document tabs.");
    const root = await directory({ workspaceId }, paseo);
    // Relative chat links follow the agent cwd, while containment follows its workspace.
    const agentRoot = input.agentId ? await directory({ agentId: input.agentId }, paseo) : root;
    const source = input.documentPath || input.source.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(input.source) ? input.source : join(agentRoot, input.source);
    return documents.open(root, workspaceId, source, input.documentPath);
  });
  return () => service.close();
}

async function directory(input: { workspaceId?: string; agentId?: string }, paseo: Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"]) {
  if (input.agentId) {
    const agent = await paseo.agents.ref(input.agentId).refresh();
    if (agent?.agent.cwd) return agent.agent.cwd;
  }
  if (input.workspaceId) {
    const workspace = await paseo.workspaces.ref(input.workspaceId).refresh();
    if (workspace?.workspaceDirectory) return workspace.workspaceDirectory;
  }
  throw new Error("The preview has no active workspace.");
}
