# Antigravity Switch for Paseo

This is a modified copy of [yantaolu/paseo-agy-switch 0.1.1](https://github.com/yantaolu/paseo-agy-switch/tree/be49842b7151b7a5e20dd3c7109b983f452410da), distributed under the [Apache 2.0 license](LICENSE). It keeps the upstream runtime ID `paseo-agy-switch`. Use one installation at a time.

The fork checks Linux `agy` processes against Paseo's saved conversation IDs before changing the active login. It reloads idle Default sessions so the next message can resume the conversation. Busy sessions, pending requests, or workers it cannot identify block the switch. On systems without Linux `/proc`, close running `agy` sessions first.

Open **Settings → Plugins → Antigravity Switch → ⚙** and optionally enter a local mixed HTTP/SOCKS5 port from 1 to 65535. New `agy usage` and `agy acp --login` processes use that port on the daemon host. Only loopback bypasses it. The plugin does not try other proxies on failure. Existing logins keep their environment. The Antigravity CLI provider has its own setting for conversations.

Clear and save to inherit the environment. For each launch, Switch then reads `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, `GRPC_PROXY` and `NO_GRPC_PROXY` from `agents.providers["antigravity-cli"].env` in `$PASEO_HOME/config.json` (default `~/.paseo/config.json`). Each provider variable overrides both spellings in the process environment (uppercase wins within the provider). Missing pairs inherit the process environment. An unreadable or malformed config stops the command. No proxy address is embedded and no global settings are changed.

See [setup and data access](OVERVIEW.md) or [中文说明](OVERVIEW.zh-CN.md). Switch uses the official `agy` binary and stores its own snapshots; it does not import `agy-auth` accounts.
