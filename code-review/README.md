# Code Review (Paseo Plugin)

Local-only, multi-subdirectory AI Code Review workspace plugin for [Paseo](https://paseo.sh), built on top of [Better Diff](https://github.com/jozuas/better-diff) (MIT).

## Install

Make sure plugins are enabled on your Paseo daemon (`pluginsEnabled: true`, Paseo `>= 0.20.0`), then install directly from GitHub:

```sh
paseo plugin install github:klin02/paseo-plugins:code-review
```

No extra skill files, rules, or manual MCP setup are needed. The plugin automatically attaches `code_review_publish`, `code_review_update`, and `code_review_clear` (plus usage instructions) to interactive workspace agents via Paseo's `agent.open.before` hook.

## Features

- **Multi-subdirectory / multi-PR reviews**: Group changes across multiple subdirectories, submodules, or git worktrees into concise PR tabs (`已解决/总数` progress badges), with clickable top PR browser links and a one-click jump link back to the source Paseo conversation.
- **Cross-section search & full-file context**: Search added and removed lines literally across all sections (50-hit paging, click to jump and highlight) and expand hidden context lines (`±20` lines) or browse the full file (`200` lines/page) for local Git diffs and supplied patches (`fileContents` or fully added/deleted patches).
- **Inline & side-by-side diff + explanations**: Syntax-highlighted diffs defaulting to **Inline Diff + Inline Explanations** (configurable under **Settings → Plugins → Code Review**, with quick top-bar switches), plus live auto-refresh on both file edits and new commits.
- **Built-in branch commits & PR scale**: Each section displays its local development branch, PR-vs-base diff scale (`files / +added / -removed`), exact total commit count (`Commits (N)`), and an inline collapsible commit list for in-place commit filtering alongside matching AI explanations.
- **Smooth review loop & status tracking**:
  - Always-visible reply input per card (persisted locally with zero flicker/scroll jump), defaulting to **Enter to send, Shift+Enter for newline**.
  - **Standalone line comments (`行内意见`)** support AI replies (`commentReplies`), follow-up questions, and green-check resolution just like AI explanation cards.
  - Amber `待回复` badges track sent feedback awaiting AI replies; green `新回复` / `更新` reminders auto-clear after reading; new AI replies on resolved items automatically reopen and clear the muted/checked state.
  - Smart busy-agent delivery (defaults to `steer` with queue coalescing + unanswered-feedback reminders) and configurable subagent delegation for long build/lint/test runs.
- **Clean main chat timeline**: Review feedback messages, `code_review_*` tool calls, and `[Code Review]` replies fold automatically into compact 1-line cards in the main conversation.
- **Strictly local**: All review state stays on the local daemon host (`~/.paseo/ai-code-review/`). Never reads from or posts comments to GitHub PRs.

## Attribution & License

MIT License — see [LICENSE](./LICENSE). Built on [Better Diff](https://github.com/jozuas/better-diff) by Juozas Norkus (MIT), which includes code ported from [delta](https://github.com/dandavison/delta) by Dan Davison (MIT).
