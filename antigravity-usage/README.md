# Antigravity usage

Adds Antigravity quota windows to Paseo's native Usage panel. It uses the official CLI's existing login and `/usage` panel, without API keys, token extraction, model prompts, custom frontend components, or changes to Paseo itself.

## Requirements

- Linux daemon, Python 3, Paseo >=0.14.0.
- `agy` installed and signed in on the daemon host. The terminal reader is verified with CLI 1.5.3 and 1.5.6.
- Working Google connectivity. Provider command/environment overrides are read from `agents.providers.antigravity` in the selected `PASEO_HOME/config.json`; unset `PASEO_HOME` uses `~/.paseo`.

## Install

```sh
paseo plugin install /absolute/path/to/paseo-plugins/antigravity-usage
paseo usage --refresh --json
```

Open the global Usage panel and refresh. Gemini and Claude/GPT expose the weekly and, when reported, five-hour windows from the CLI. Paid Pro accounts can also report an independent Argon weekly window. CLI 1.5.6 can return a weekly-only panel labeled Antigravity Starter Quota; the plugin preserves that label and omits windows the CLI does not report. Percentages describe remaining capacity, not fixed request counts.

Paseo's normal five-minute report cache applies. A forced refresh runs one bounded CLI probe (15-second reader deadline, 18-second plugin deadline). Quota probes disable the CLI self-updater with its documented `AGY_CLI_DISABLE_AUTO_UPDATE` flag. Authentication failure, missing Python, incompatible output, and network timeouts produce error reports rather than fabricated quota. An absent CLI hides the source. The reader closes its own process group and removes its temporary workspace; it passes workspace trust as a session-only setting and does not modify saved trusted folders. Reset timestamps are derived from the CLI's rounded countdowns and can differ by about a minute.

The source identifies one local CLI login store per home. Switching the CLI account retains that card's identity; force refresh after switching. Paseo 0.14 plugin-provider sessions do not expose `usageSession`, so `paseo usage --agent ...` still returns no account reports. The global panel works independently of that limitation.

## Development

```sh
npm run typecheck
npm test
paseo plugin reload antigravity-usage
```

The Python helper uses only the standard library. Typechecking reuses the same Paseo SDK, Zod and TypeScript development tooling as the other plugins. `scripts/build-assets.mjs` packs the tested Python source into the server bundle so the plugin does not depend on runtime source paths.
