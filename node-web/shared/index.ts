import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

const point = z.number().min(0).max(1);
const workspaceId = z.string().min(1).max(120);
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open'), url: z.string().trim().min(1).max(8192), width: z.number().int().min(360).max(1600), height: z.number().int().min(240).max(1200) }),
  z.object({ kind: z.literal('click'), x: point, y: point }),
  z.object({ kind: z.literal('type'), text: z.string().max(4096) }),
  z.object({ kind: z.literal('handoff'), manual: z.boolean() }),
  z.object({ kind: z.enum(['back', 'reload', 'frame', 'up', 'down', 'enter', 'tab', 'erase', 'close']) }),
]);
export type Action = z.infer<typeof action>;
const frame = z.object({ id: z.string(), url: z.string(), image: z.string(), ratio: z.number(), manual: z.boolean() });
export type Frame = z.infer<typeof frame>;
export const browse = defineRpc({
  name: 'node-web.browse',
  input: z.object({ workspaceId, id: z.string().uuid().optional(), action }),
  output: frame.nullable(),
});

export const tabs = defineRpc({
  name: 'node-web.tabs', input: z.object({ workspaceId }),
  output: z.array(z.object({ id: z.string().uuid(), host: z.string() })),
});
const selector = z.string().min(1).max(1024);
export const assist = defineRpc({
  name: 'node-web.assist',
  input: z.object({ workspaceId, id: z.string().uuid(), origin: z.string().url(),
    action: z.discriminatedUnion('kind', [
      z.object({kind: z.literal('inspect')}),
      z.object({kind: z.literal('fill'), selector, value: z.string().max(16000)}),
      z.object({kind: z.literal('click'), selector}),
      z.object({kind: z.literal('upload'), selector, name: z.string().regex(/^[^/\\]+\.(pdf|jpg|jpeg|png)$/i),
        data: z.string().min(1).max(14000000)}),
    ]),
  }), output: z.string(),
});
