# Paseo JobWatch

`paseo-jobwatch` shows status in a Paseo chat without prompting the primary for routine progress. Optional DSH assessment uses a separate child prompt per poll. Each job ID has one timeline card. On web and desktop a collapsible card in the upper right of the active chat shows up to three experiments or job summaries with their stages and sampled durations (e.g. `8h01m`). It includes blocked and failed rows, and shows done or stopped rows only when no other rows remain. The card uses the web chat frame; if the host layout is unavailable, use the header. Native mobile apps use a summary pill. The active chat’s top-right workspace shortcut opens the running list (workspace actions on narrow screens); when a direct child is attached, use the detail link there to open its conversation. The main card receives the summary, progress and optional DSH verdict. The child's card includes the latest detail, expanded. Without a child, detail is folded into the main card. No new agent is created by this plugin.

The local installation keeps its original `paseo-progress` runtime ID and source directory for saved timeline cards and running watchers. The separate Progress dashboard has runtime ID `progress`.

Use Paseo 0.21.1 or later, Node 24, a local loopback daemon, and allow this plugin in each app. For the CLI, run `npm ci --ignore-scripts --workspaces=false` in the `jobwatch` directory on the daemon machine. Use `node progress.mjs` there in place of `paseo-jobwatch` unless the command is already on PATH. Only its `watch` command runs a checker, with the caller's permissions. The server does not run uploaded commands or read log paths. Send sanitized snapshots: the timeline persists them, and they are visible to people who can see that chat. This is a display split, not access control. Actual evidence belongs in the original log directory.

## One update from a supervisor

```sh
paseo-jobwatch report build-01 --agent MAIN_UUID --child CHILD_UUID < status.json
```

Use a full Paseo agent ID. `--agent` defaults to `PASEO_AGENT_ID`; remove `--child` for one chat. A child must have this parent and the same workspace. Use a unique job ID per run, with one writer. Every snapshot replaces its predecessor, including optional fields. Example:

```json
{"state":"running","summary":"4 of 6 built · 2 routing","percent":66.7,"detail":"worker-a · route_design\nworker-b · route_design"}
```

For parallel runs, include `experiments` (1–24 rows). Each row requires `name`, `stage`, `state`; optional fields are `percent`, `elapsedSec`, `remainingSec` and `estimateBasis`. Times are nonnegative integer seconds at the poll. Use actual start/end records, provide the estimate source, and omit unsupported estimates. A running row without an estimate shows 待估. Keep the job running while siblings continue. The header counts running rows plus one per ungrouped job. With no running rows it shows the active job count. An alert or warning takes precedence. Example:

```json
{"state":"running","summary":"1/2 finished","experiments":[{"name":"A","stage":"route","state":"running","elapsedSec":4500,"remainingSec":900,"estimateBasis":"median of 3 similar runs"},{"name":"B","stage":"rc=0","state":"done","elapsedSec":3800}]}
```

## Watching a script or an atomic status file

```sh
paseo-jobwatch watch build-01 --agent MAIN_UUID --child CHILD_UUID --interval 60 --wake never -- cat /path/to/status.json
```

Use a dedicated independent terminal. A checker must exit 0 in 45 seconds and print one status object. A bad check reports `blocked`; it does not prove the job failed. Required fields: `state` (running, done, failed, blocked, stopped), `summary` (1–240 characters). Optional `percent` (0–100), `detail` (≤5000 characters). Check after each interval in seconds (5–86400). Only changes are published. The timestamp is the last update, not proof of process liveness. The watcher stops at the first non-running state. Without `--judge`, `--wake never` is the default. `problem` queues one prompt for failed or blocked; `end` also queues one for any other terminal state. `report` never wakes a model. Creating a DSH child, requesting diagnosis and any queued prompts are separate model calls.

On CLI delivery error, check stderr and retry the latest snapshot with the same job ID. If the watcher exits or loses the daemon, confirm the producer's identity before restarting the watcher. Running shortcuts are in memory; after plugin reload, republish current status to restore them. Timeline cards persist. Stop only the designated watcher and publish `stopped` when monitoring is cancelled; the underlying job is independent.

## Optional DSH assessment

```sh
paseo-jobwatch watch build-01 --agent MAIN_UUID --child SCOUT_UUID --judge --interval 600 --wake problem -- cat /path/to/status.json
```

`--judge` is explicit in the CLI and preferred by the installed monitoring skills. Use a dedicated direct `dsh-scout` (DeepSeek Flash/high/read-only, `notifyOnFinish: false`). The watcher rechecks the child before each submission, including unchanged polls. It submits the current snapshot, poll interval and previous snapshot (previous detail capped at 1500 characters). DSH writes a Markdown report with per-experiment evidence, changes, estimates, risks and next checks. Only the final JSON line feeds the cards. The model sees this snapshot, so use sanitized data. The watcher pairs the response with the sent message ID and turn, then posts a status and short reason on both cards. Consecutive concerns in the same category escalate to `异常`; the first normal verdict after an alert shows `已恢复`. A busy scout skips intermediate requests; a final assessment can queue. The wait is capped at 90 seconds and shortened for short polling intervals. Busy, late or invalid responses are marked `证据不足`. A verdict never changes checker state or stops the job.

With `--judge`, `--wake problem` is the default. A clear anomaly or two consecutive `关注` verdicts in one category queue a primary prompt even while running. Alerts are deduplicated per category until a normal verdict or watcher restart. `end` adds completion wakes. Checker terminal events are independent, with at most one prompt per poll. A DSH alert prompt points to the scout for verification; it does not forward generated instructions. Use `--wake never` for cards without primary prompts. Alerts default to `queue` (wait for the active turn to finish). For a session that keeps a turn open, add `--steer` to deliver alerts at the next supported step. Hosts without steering may still queue them. Do not attach a second notification path. For no model calls omit `--judge` and use `--wake never`.

## Fleet Jobs input

```sh
paseo-jobwatch watch build-01 --agent MAIN_UUID --interval 60 -- node /path/to/jobwatch/fleet-check.mjs ~/.paseo-fleet-jobs/jobs/build-01.json build-01
```

The optional checker consumes one exact [v1 receipt](https://github.com/kevguy/paseo-fleet-jobs/blob/f2837d8c110a2de91ab9ac3b9bdec1217363221c/shared/receipt.ts), or a saved `detail`/`snapshot` JSON matching the given ID. It reads no referenced paths and ignores embedded evidence and raw logs. Only use sanitized title, resource, message and waitingFor fields. A stale running record (900 seconds by default), waiting, or unknown becomes `blocked` and ends this watch. `succeeded` indicates producer-reported completion only. The adapter neither installs Fleet Jobs nor writes its files. No Fleet Jobs daemon is needed for existing receipts.

## Alternatives checked on 2026-12-16

These are source comparisons of [Paseo directory](https://plugins.paseo.sh/index.json) entries, not installed dependencies:

- [Progress](https://github.com/stevecastaneda/paseo-plugins/blob/6e67f40a5bb5aacdf9c35a9e061ac0471a5c3e36/progress/README.md) — per-workspace Explorer dashboard; owns the `paseo-progress` command. Use `paseo-jobwatch` for monitoring and DSH assessments.
- [Workflow Progress](https://github.com/sbhas2k/paseo-plugins/blob/f433cbe0acd49262a46f186a524d2d527219685a/workflow-progress/OVERVIEW.md) — timeline updates specific to Claude Code Workflow steps.
- [Fleet Jobs](https://github.com/kevguy/paseo-fleet-jobs/blob/f2837d8c110a2de91ab9ac3b9bdec1217363221c/README.md) — monitoring jobs across local and SSH workers.

The local plugin uses [Paseo timeline items](https://paseo.sh/docs/plugins/reference#timeline-items) for separate parent/child views. Example child card: [desktop](examples/detail1200.png), [narrow](examples/detail390.png).
