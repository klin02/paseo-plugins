import { z } from "zod";
export const documentSchema = z.object({ id: z.string(), workspaceId: z.string(), path: z.string(), title: z.string(), kind: z.enum(["pdf", "markdown", "image"]) });
