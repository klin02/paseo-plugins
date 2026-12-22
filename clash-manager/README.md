# Paseo Clash / Mihomo Manager (`clash-manager`)

A focused, native cross-platform Paseo plugin for managing Clash / Mihomo on the daemon host.

## Interface

1. **端口与规则 (Ports & Rules)**
   - **Per-App Dedicated Port Cards** (e.g., `app · 127.0.0.1:7891`): shows the full chain (`middle transit group → fixed residential static IP`), renders nested auto-select (`url-test` / `fallback`) and manual transit nodes side by side as directly clickable boxes (no mode toggle), displays live per-node latency and timeout badges resolved from Mihomo `proxy-providers`, lets you update subscription sources and US/region filters in one click (atomically syncing dedicated companion auto-select groups when unambiguous), and runs strict local egress checks over HTTP CONNECT or SOCKS5 without fallback.
   - **Default Port & Routing Rules**: default-persisted mode switch (`rule` / `global` / `direct`) written directly to `config.yaml`, default group node selector, and visual rule editing/reordering (preserving per-rule YAML comments and extra parameters; complex logical, padded, and redacted rules stay read-only).
2. **订阅与家宽 (Subscriptions & Residential IPs)**
   - Manage `proxy-providers` (subscription URLs, regex filters, User-Agent, health-check, and configurable auto-update interval defaulting to 60 minutes or manual-only) and static residential `proxies` (`socks5`/`http`, credentials, `dialer-proxy`).
   - Collapsible **Advanced** section at the bottom for proxy groups, automatic backup restore, and `mihomo -t` raw YAML validation/editing.

## Write Safety Pipeline

Every persistent config write is serialized and enforces:
1. Non-empty optimistic `revision` precondition (and plugin settings validity check).
2. Comment-preserving, alias-safe `yaml` v2 AST mutation (`merge: true`).
3. Mandatory `mihomo -t -d <configDir> -f <tempFile>` validation (writes are blocked if no `mihomo` binary is found).
4. Immediate pre-commit disk revision re-check (aborts cleanly if an external editor modified the file during validation; a narrow OS-level race remains only with uncooperative external editors between the pre-commit check and atomic rename).
5. Exclusive `0600` backup creation under `<configDir>/backups/` with millisecond + random suffix.
6. Atomic rename preserving original file mode + controller hot-reload (`PUT /configs?force=true`) with overall HTTP deadline and incomplete-response handling.

## Development

```sh
npm run typecheck
npm test
```
