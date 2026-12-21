# Antigravity Switch for Paseo

This is a modified copy of [yantaolu/paseo-agy-switch 0.1.1](https://github.com/yantaolu/paseo-agy-switch/tree/be49842b7151b7a5e20dd3c7109b983f452410da), distributed under the [Apache 2.0 license](LICENSE). It keeps the upstream runtime ID `paseo-agy-switch`. Use one installation at a time.

The fork checks Linux `agy` processes against Paseo's saved conversation IDs before changing the active login. It reloads idle Default sessions so the next message can resume the conversation. Busy sessions, pending requests, or workers it cannot identify block the switch. On systems without Linux `/proc`, close running `agy` sessions first.

At startup, the plugin reads `agents.providers["antigravity-cli"].env` from `$PASEO_HOME/config.json` (default `~/.paseo/config.json`). It copies `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` into its own environment in both cases for child commands such as `agy usage` and `agy acp --login`. Uppercase settings take precedence. Reload Switch after editing those settings. No proxy address is embedded in the plugin.

See [setup and data access](OVERVIEW.md) or [中文说明](OVERVIEW.zh-CN.md). Switch uses the official `agy` binary and stores its own snapshots; it does not import `agy-auth` accounts.
