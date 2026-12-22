import type { AgyAcpClientTransport } from "./client";

/** The transport selector string is not an injected stream pair. */
export function resolveAcpTransport(
  injected: AgyAcpClientTransport | (() => AgyAcpClientTransport) | undefined,
  providerOptions: Record<string, unknown> | undefined,
): AgyAcpClientTransport | undefined {
  const legacy = providerOptions?.transport;
  const raw = injected ?? (typeof legacy === "string" ? undefined : legacy) ?? providerOptions?.acpTransport;
  return typeof raw === "function" ? raw() : raw as AgyAcpClientTransport | undefined;
}
