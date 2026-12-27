# Paseo plugins

Each directory contains a Paseo plugin, its installation requirements, and its source. Install a plugin on the daemon that should run it.

| Plugin | Purpose | Git install source |
| --- | --- | --- |
| [Web Notifier](./web-gpt-notifier) | ChatGPT and Gemini reply completion notices | `github:klin02/paseo-plugins:web-gpt-notifier` |
| [File Bridge](./file-bridge) | Windows ↔ SSH file transfer | `github:klin02/paseo-plugins:file-bridge` |
| [Overleaf](./overleaf) | Browse and sync Overleaf projects | `github:klin02/paseo-plugins:overleaf` |
| [File Preview Local](./file-preview-local) | Preview workspace files and PDFs | `github:klin02/paseo-plugins:file-preview-local` |
| [PDF reader](./pdf-panel) | Preserve reading position when a PDF changes | `github:klin02/paseo-plugins:pdf-panel` |
| [Android PDF and Markdown preview](./android-pdf-md-preview) | Native document preview for Paseo 0.15.x | `github:klin02/paseo-plugins:android-pdf-md-preview` |
| [Antigravity accounts](./agy-auth) | Manage saved Antigravity CLI accounts | `github:klin02/paseo-plugins:agy-auth` |
| [Antigravity CLI](./antigravity-cli) | Run agy with optional host proxy settings | `github:klin02/paseo-plugins:antigravity-cli` |
| [Antigravity Switch](./agy-switch) | Switch local agy logins and resume idle Default sessions | `github:klin02/paseo-plugins:agy-switch` |
| [Antigravity usage](./antigravity-usage) | Report Antigravity quota | `github:klin02/paseo-plugins:antigravity-usage` |
| [Copilot quota](./copilot-usage) | Report GitHub Copilot quota | `github:klin02/paseo-plugins:copilot-usage` |
| [KXYAI Usage](./kxyai-usage) | Report KXYAI costs, quota, telemetry and local Gemini estimates | `github:klin02/paseo-plugins:kxyai-usage` |
| [JobWatch](./jobwatch) | Show job progress in parent and child chats | `github:klin02/paseo-plugins:jobwatch` |
| [Node Web](./node-web) | Browse from the daemon host in a workspace panel | `github:klin02/paseo-plugins:node-web` |
| [Clash / Mihomo](./clash-manager) | Manage Mihomo subscriptions, residential proxy chains, and routing rules | `github:klin02/paseo-plugins:clash-manager` |
| [Code Review](./code-review) | Local multi-subdirectory code review with AI explanations and folded chat feedback | `github:klin02/paseo-plugins:code-review` |

## Install

In **Settings → Plugins**, add the Git source from the table. The CLI accepts the same source.

```sh
paseo plugin install github:klin02/paseo-plugins:web-gpt-notifier
```

Check the plugin's manifest and documentation for its supported Paseo versions and external tools. File Bridge runs on both the Windows daemon and the Linux coordinator. Use `paseo plugin update <id>` for a later Git revision.

`agy-auth` is a front end for the separate `agy-auth` executable. The [Switch fork](./agy-switch/README.md) uses the official `agy` CLI and its own snapshots. Choose one account manager. Install the CLI provider separately. Antigravity CLI and Switch each have a proxy port field in **Settings → Plugins → ⚙**. Set the same mixed port in both to share an exit, or leave both empty to inherit the environment. KXYAI reads Switch’s cached reset boundary for weekly Gemini estimates.

## Develop

```sh
npm install --ignore-scripts
npm run typecheck
npm test # Linux test suites; see plugin docs for Windows-specific portable checks
```

See each plugin's documentation for browser, mobile, and external-service checks.
