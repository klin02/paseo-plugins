Code Review is a local-only Paseo workspace plugin built on Better Diff. It lets your active working conversation publish structured code reviews spanning multiple subdirectories alongside line-anchored Markdown explanations, and routes your replies directly back into the same conversation.

## How it works

1. During a normal working conversation, ask the agent to present and explain its modifications in the Code Review panel.
2. The plugin attaches `code_review_publish`, `code_review_update`, and `code_review_clear` tools automatically via Paseo's `agent.open.before` hook for interactive workspace sessions.
3. The agent publishes a structured overview (problem/goal, approach, outcome/verification), one section per modified subdirectory (supporting `working`, `staged`, `unstaged`, `commit`, `range`, or raw `patch` sources, plus optional file whitelists), and line-anchored Markdown explanations.
4. The Code Review workspace panel renders a resizable split left sidebar (files on top, explanations and comments jump guide below), a collapsible global overview banner, cross-section changed-line search, expandable file context / full-file browsing, and syntax-highlighted diffs (Unified or Split) with live auto-refresh on local Git edits and explanations placed beside each hunk on wide layouts or inline on narrow layouts.
5. Every explanation card includes an always-ready reply input (defaulting to Enter to send and Shift+Enter for newline, configurable in plugin settings), a Resolve checkbox that collapses resolved cards with one-click re-open, and automatic folding of earlier multi-round exchanges to keep the latest AI reply visible.
6. Replies sent from the Code Review panel and `code_review_*` tool calls collapse automatically into compact single-line cards in the main chat timeline so review iterations do not clutter the working conversation.

## Setup and requirements

Requires Paseo 0.20.0 or later with plugins enabled on the daemon host, plus a local `git` executable on the daemon `PATH`. No GitHub credentials, external accounts, or separate skill files are required.

## Local-only guarantees

All review metadata, explanations, replies, and diff reads stay strictly on the local daemon host (`~/.paseo/ai-code-review/`). GitHub pull request reads, thread resolution, and PR review posting are disabled.
