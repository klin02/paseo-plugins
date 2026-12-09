import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const accountId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const account = z.object({
  id: accountId.optional(),
  alias: z.string().optional(),
  email: z.string().optional(),
  stored: z.boolean().optional(),
});
export const accounts = z.object({ accounts: z.array(account), current: account.nullable() });
export const usage = z.object({
  accounts: z.array(z.object({
    id: accountId,
    usage_error: z.string().optional(),
    groups: z.array(z.object({
      name: z.string(),
      buckets: z.array(z.object({
        id: z.string(),
        name: z.string(),
        window: z.string(),
        remaining_percent: z.number().min(0).max(100),
        reset_time: z.string().optional(),
      })),
    })).optional(),
  })),
});
const empty = z.object({});
export const listAccounts = defineRpc({ name: "accounts.list", input: empty, output: accounts });
export const readQuota = defineRpc({ name: "accounts.quota", input: empty, output: usage });
export const saveAccount = defineRpc({ name: "accounts.save", input: empty, output: accounts });
export const switchAccount = defineRpc({
  name: "accounts.switch", input: z.object({ id: accountId }), output: accounts,
});
export const reloadAgents = defineRpc({
  name: "agents.reload",
  input: empty,
  output: z.object({ reloaded: z.number(), skipped: z.number(), failed: z.number() }),
});
