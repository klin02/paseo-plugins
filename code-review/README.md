# Code Review (Paseo Plugin)

Local-only, multi-subdirectory AI Code Review workspace plugin for [Paseo](https://paseo.sh), built on top of [Better Diff](https://github.com/jozuas/better-diff) (MIT).

## Install

Make sure plugins are enabled on your Paseo daemon (`pluginsEnabled: true`, Paseo `>= 0.20.0`), then install directly from GitHub:

```sh
paseo plugin install github:klin02/paseo-plugins:code-review
```

No extra skill files, rules, or manual MCP setup are needed. The plugin automatically attaches `code_review_publish`, `code_review_update`, and `code_review_clear` (plus usage instructions) to interactive workspace agents via Paseo's `agent.open.before` hook.

## Features

- **Multi-subdirectory reviews**: Group changes across multiple subdirectories or sub-repositories into separate tabs (`working`, `staged`, `unstaged`, `commit`, `range`, or raw `patch`, with optional file whitelists).
- **Side-by-side & inline diff + explanations**: Syntax-highlighted Unified/Split diffs with AI Markdown explanations beside each hunk (wide layouts) or inline (narrow layouts), plus live auto-refresh when files change on disk.
- **Structured overview & navigation**: Collapsible top global summary (Problem / Approach / Outcome), Overview walkthrough tab, and a resizable split left sidebar (Files on top, Explanations & Comments jump guide below).
- **Smooth review loop**:
  - Always-visible reply input per explanation card (stored smoothly in client memory until sent—no auto-save flicker, no scroll jump).
  - Default **Enter to send, Shift+Enter for newline** (configurable under **Settings → Plugins → Code Review**).
  - **Resolved checkbox (`已解决`)** automatically collapses finished cards into a single line while allowing one-click re-open.
  - Earlier multi-round exchanges collapse by default, keeping the latest AI reply visible.
  - Persistent bottom global feedback dock bundles any global comment together with all filled card replies and sends them back into the same working conversation.
- **Clean main chat timeline**: Review feedback messages and `code_review_*` tool calls fold automatically into compact 1-line expandable cards in the main conversation, while the AI keeps its main-chat reply to a brief 1–2 line summary/reminder.
- **Local Git mode**: Top-left mode switch lets you toggle between AI Code Review and local-only Better Diff Git view (staging hunks/lines, commit history, branch comparison) with all GitHub PR access disabled.
- **Strictly local**: All review state stays on the local daemon host (`~/.paseo/ai-code-review/`). Never reads from or posts to GitHub PRs.

## Attribution & License

MIT License — see [LICENSE](./LICENSE). Built on [Better Diff](https://github.com/jozuas/better-diff) by Juozas Norkus (MIT), which includes code ported from [delta](https://github.com/dandavison/delta) by Dan Davison (MIT).
