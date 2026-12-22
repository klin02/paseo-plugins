# Antigravity CLI for Paseo

This fork of [lefos13/paseo-plugin-antigravity-cli 0.13.1](https://github.com/lefos13/paseo-plugin-antigravity-cli) retains its [MIT license](LICENSE) and runtime ID `antigravity-cli`. It keeps the local ACP transport fix: a saved transport name selects a driver and is never passed as a stream pair. Install only one provider with this ID. Requires Paseo 0.18.2+, Node 24 and the official `agy` CLI on the daemon host. See [OVERVIEW](OVERVIEW.md) for accounts, permissions and transports.

## Proxy

In **Settings → Plugins → Antigravity CLI → ⚙**, enter a local mixed HTTP/SOCKS5 port (1–65535) and save. `127.0.0.1` means the daemon host. The optional setting belongs to this installation. Configure Antigravity Switch separately if you use it.

- With a port, new agy processes use that listener for HTTP, HTTPS, SOCKS and gRPC, bypassing only loopback. Connection failure does not retry via another proxy. A provider outage inside Clash is governed by its own rules.
- Clear and save to inherit the Paseo session environment. For standalone commands such as model and quota discovery the plugin reads proxy keys from `agents.providers["antigravity-cli"].env` in the daemon's config, overriding both spellings of each configured variable (uppercase wins within the provider). Missing pairs inherit the process environment. An unreadable or malformed config stops the command. No provider credentials are copied into sign-in commands; without an override those commands inherit the terminal environment.
- Already running agy processes keep their environment. Reload the agent when idle to apply a change to it. The plugin does not edit global variables or Clash.

For development use `npm run typecheck` and `npm test` after installing dev dependencies. Paseo loads the plugin source directly.
