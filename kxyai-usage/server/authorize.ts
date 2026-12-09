import { createInterface } from "node:readline";
import { authorizeAccount } from "./account.ts";
import { configureProxy } from "./network.ts";

const input = createInterface({ input: process.stdin });
const lines: string[] = [];
for await (const line of input) lines.push(line);
const [email, password] = lines;
try {
  if (!email?.trim() || !password) throw new Error();
  const restoreProxy = configureProxy();
  try {
    await authorizeAccount(email.trim(), password);
  } finally {
    restoreProxy?.();
  }
  process.stdout.write("KXYAI authorized. Open the KXYAI popover and select Refresh.\n");
} catch {
  process.stderr.write("KXYAI login failed. Check your account details or sign-in requirements.\n");
  process.exitCode = 1;
}
