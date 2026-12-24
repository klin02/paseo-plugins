# Clash / Mihomo

Manage a Clash / Mihomo instance directly inside Paseo with a focused two-tab interface.

- **Ports & Rules**: View each dedicated application port (such as a local mixed port bound to a fixed residential IP last hop and a transit node group), pick between the nested auto-select box and individual transit node boxes in one click (no mode toggle), inspect live latency or timeout badges pulled directly from Mihomo `proxy-providers`, edit subscription sources and region filters in one save (atomically syncing dedicated companion `url-test` groups when unambiguous), switch running mode (`rule` / `global` / `direct`) with direct persistence to `config.yaml`, verify actual egress IP through HTTP CONNECT or SOCKS5 without fallback, manage Linux per-UID local user isolation (default-on for new ports: independent `systemd --user` UID gate on `127.0.0.1` + backend mTLS on `127.0.0.2`, automatic route sync and cert rotation, keeping proxies alive across plugin reloads), and manage default routing rules.
- **Subscriptions & Residential IPs**: Add, edit, update, and remove subscription URLs (`proxy-providers`) with configurable auto-update intervals (toggle + minutes or quick presets, defaulting to 60 minutes, or manual-only) and static residential SOCKS5 / HTTP exits (`proxies` with `dialer-proxy`). Advanced proxy-group management, automatic backup restore, and raw YAML editing stay collapsed until needed.

## Setup

Run Mihomo on the daemon host with `external-controller` enabled in `config.yaml` (auto-detected at `~/.config/mihomo/config.yaml`, `http://127.0.0.1:9090`, and `~/.local/bin/mihomo` or `PATH`). Optionally override paths or the controller secret under Settings → Plugins → Clash / Mihomo. Requires Paseo 0.21.1 or later and Node 24.

## Safety and limits

- Every persistent save requires a non-empty config revision and a working `mihomo` binary to run `mihomo -t`. Invalid configs or missing binaries abort writes without changing `config.yaml`.
- Before replacing `config.yaml`, the plugin re-checks the on-disk revision, writes an exclusive `0600` timestamped backup in `<configDir>/backups/`, atomically renames the new file, and requests a hot-reload via `PUT /configs?force=true`. A tiny OS-level race remains only if an uncooperative external editor overwrites `config.yaml` at the exact instant between the pre-commit check and rename.
- Common secret fields (controller secret, proxy passwords, UUIDs, authentication entries, authorization headers, and subscription URL tokens) and literal references to redacted entity names are masked in default views, diagnostics, and masked YAML previews; reveal requires explicit user action.
- Unsupported proxy/listener/group protocols, complex logical rules (`AND`/`OR`/`NOT`/`SUB-RULE`), padded rules, and YAML alias-backed sections are kept read-only in structured editors to prevent silent conversion or data loss.
