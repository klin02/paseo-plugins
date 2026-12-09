import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { MAX_RENDER_WIDTH } from "./resolution";
import { documentSchema } from "./document-schema";
export { documentSchema } from "./document-schema";

const target = z.object({ workspaceId: z.string().optional(), agentId: z.string().optional() });
export const imageSchema = z.object({ uri: z.string(), width: z.number().positive(), height: z.number().positive() });
export const pdfInfo = defineRpc({ name: "preview.pdf.info", input: target.extend({ path: z.string() }), output: z.object({ pages: z.number().int().positive(), sizes: z.array(z.object({ width: z.number().positive(), height: z.number().positive() })), version: z.string() }) });
export const pdfPage = defineRpc({ name: "preview.pdf.page", input: target.extend({ path: z.string(), page: z.number().int().min(1), width: z.number().int().min(320).max(MAX_RENDER_WIDTH), version: z.string() }), output: imageSchema });
export const previewImage = defineRpc({ name: "preview.image", input: target.extend({ source: z.string().max(3 * 1024 * 1024), documentPath: z.string().optional(), width: z.number().int().min(320).max(MAX_RENDER_WIDTH) }), output: imageSchema });
export const openDocument = defineRpc({ name: "preview.document.open", input: target.extend({ source: z.string().max(8192), documentPath: z.string().optional() }), output: documentSchema });
export const listDocuments = defineRpc({ name: "preview.document.list", input: z.object({}), output: z.array(documentSchema) });
export const readDocument = defineRpc({ name: "preview.document.read", input: target.extend({ path: z.string() }), output: z.object({ text: z.string(), version: z.string() }) });
