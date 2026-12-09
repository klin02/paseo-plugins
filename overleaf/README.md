# paseo-overleaf

Manual Push and automatic or manual Pull for Overleaf files in Paseo. Open **Overleaf** in the
sidebar to log in and manage your explicitly bound **project → absolute local directory** mappings.
No Paseo workspace is required. Directories belong to the selected daemon host.

## Sync policy

**手动同步** is the default. **自动 Pull** checks about every 60 seconds in the daemon process.
Push is always an explicit operation with a selected file list. Automatic Pull never invokes
Push or starts `leafrelay serve`.

| Remote change | Automatic Pull | Human action |
| --- | --- | --- |
| Unambiguous new remote file with no local counterpart | Download with exclusive creation | None |
| Different content at an existing local path | Leave the local file unchanged | Choose remote or local |
| Remote deletion of an existing local file | Leave the local file unchanged | Choose remote deletion or local |
| Both sides changed, including edit-versus-delete | Leave local unchanged | Inspect both versions and choose |
| Local-only changes | Leave both sides unchanged | Select files for manual Push |

Every modification or deletion of an existing local file needs an explicit decision, including
remote-only edits that LeafRelay's two-way engine would normally apply automatically. A new
remote file is created with an exclusive filesystem operation, so a local file created during
the final check cannot be silently replaced.

1. Choose **Pull 检查**, or open the automatic Pull pending list.
2. Use **查看两端内容** and select **采用远端** or **保留本地** for individual files.
3. Choose **备份并应用所选处理**. Unselected updates/deletions/conflicts stay pending. New,
   unambiguous remote files can be downloaded alongside the selected decisions.
4. **保留本地** leaves the local file unchanged and accepts the observed remote version as the
   baseline. The local difference can then be selected for a manual Push.

Text previews show up to 16000 characters per side. Binary files show size information; check
the local and Overleaf versions before deciding. A content preview displays the checked
snapshot, not a live editor buffer. File lists paginate in the panel.

Automatic Pull continues when the panel closes. Explicitly enabled directories are registered
under `~/.leafrelay/paseo-overleaf/automatic.json` (or `LEAFRELAY_HOME`) and restored after a
plugin reload. The file contains only directory paths and is written with `0600` permissions.
A project must still be explicitly in automatic mode when restored. At most 20 directories can
be registered. **停止自动 Pull** disables automatic Pull for that directory. Leaving the project
list leaves existing automatic jobs running; removing a mapping stops its automatic Pull. Errors and pending files remain visible in the panel. Offline/login
errors retry on the normal interval without performing an upload.

## Manual Push

1. Choose **Push 检查**.
2. Inspect the list and select the local additions, updates, or deletions to send.
3. Choose **确认 Push**. Deletions are explicit selections too.

Push rechecks both sides and refuses stale previews. It only sends local changes whose remote
copy still matches the accepted baseline. Remote-only changes and conflicts cannot be forced
through the Push list: first review them through Pull, keep local if intended, then regenerate
the Push preview. Push never writes local paper files.

The bridge opens a LeafRelay project without attaching a local replica. Existing text documents
use an explicitly checked document version for OT instead of LeafRelay's blind full-file
reconciliation. Every selected path is checked before writing and verified afterward. The
application does not resubmit a failed Push automatically. However, Overleaf can transform
concurrent OT updates, and LeafRelay's HTTP layer may retry some 429/5xx/network errors
internally. Binary replacement and deletion have no server-side atomic compare-and-swap.
Concurrent collaborators therefore remain a limitation. A failed/timeout result can mean that
some files changed remotely; inspect the result and create a new preview before proceeding.

This bridge uses an internal export from the fixed LeafRelay **0.2.10** distribution because
that release has no public directional Push CLI. Other versions are refused rather than
silently falling back to continuous two-way sync.

## Project actions and Overleaf History labels

Each bound project has eight common actions directly in the list:

| Button | Effect |
| --- | --- |
| **Pull 检查** | Preview remote changes; existing local files wait for per-file approval. |
| **Push 检查** | Preview local changes; select files, then confirm Push. |
| **开启自动 Pull** / **停止自动 Pull** | Toggle background checks for new files and pending changes. Never Push automatically. |
| **History 标签** | Expand remote version labels and a form to create one. |
| **设置** | Expand additive ignores, manual mode and refresh controls. |
| **Git 历史** | Expand the latest snapshot commits and repository location (Pull: local files; Push: remote files). |
| **打开 Overleaf** | Open this project in the browser. |
| **移除对应关系** | Confirm removal of the local mapping; retain paper files and Git history. |

The preview retains **查看两端内容**, **采用远端**, **保留本地** and per-file upload
selection. **备份并应用所选处理** or **确认 Push** performs the reviewed operation;
opening a preview alone never writes project files.

In **History 标签**, enter a single-line name (1–200 characters), then choose
**为当前远端版本加标签**. The backend reads the latest Overleaf history version and
creates the label at that exact version. Edits arriving after that read are not included.
Tags do not upload local files; complete Push
first if the tag should include local edits. **刷新 History 标签** reloads remote tags.
These remote labels are distinct from the independent local Git backup history below.
No tag deletion or automatic tagging is performed. A failed creation can be uncertain:
refresh the remote label list before resubmitting. LeafRelay may retry transient HTTP
errors internally even though this plugin never retries a failed creation.

## Git history and recovery

Snapshots are stored separately in `.overleaf/paseo-pull/history.git`. The original repository,
branches, HEAD, and staging area are not modified.

- Pull records managed **local** files before and after applying selected changes.
- Push records managed **remote** files before and after uploading the selected changes.
- Failure of the before snapshot prevents writes. Failure of the after snapshot marks the
  operation incomplete; it does not roll back files already applied.

The panel shows the operation, repository path, and commit IDs. For example:

```sh
git --git-dir=.overleaf/paseo-pull/history.git log --oneline
git --git-dir=.overleaf/paseo-pull/history.git diff BEFORE AFTER
git --git-dir=.overleaf/paseo-pull/history.git show BEFORE:source/main.tex
```

`show` prints saved contents without changing current files. Snapshots are local and are not
pushed anywhere. They exclude ignored files, dotfiles, and unsaved editor buffers. Unignored
symlinks block operations. Add `.overleaf/` to your own repository's ignores if you do not want
its local state/history to appear as untracked files; the plugin does not edit your ignore file.

Per-file SHA-256 checkpoints live in `.overleaf/paseo-pull/state.json`. Only successful or
explicitly accepted paths advance their baselines. Partial failures retain the before snapshot
and mark history incomplete. A crash may leave `.overleaf/paseo-pull/apply.lock`; remove that
directory only after confirming no operation is running. Git does not provide a transaction
with external editors or Overleaf collaborators. During an explicitly approved overwrite,
an external editor can still save between the final check and replacement.

## Setup and association

- Paseo daemon and app **0.15.4+**.
- Linux or macOS host with **Node.js 24+**, **Git**, and **Python 3** on the daemon PATH.
- **LeafRelay 0.2.10** for login, active-client detection, and manual Push.
- An Overleaf account with read/write access to the project for Push.

```sh
npm install --global leafrelay@0.2.10
paseo plugin install /absolute/path/to/paseo-overleaf
```

The sidebar opens an independent account and project page. Choose **Cookie 登录** or
**邮箱密码登录** in **账号登录**, and enter the server origin. Cookie login accepts the complete
Cookie request-header value from a browser already logged in to that server. Email/password
login submits the credentials through LeafRelay to that server. Passwords are not persisted;
password and Cookie inputs clear on submission. If a deployment requires CAPTCHA, SSO, or
second-factor login, complete login in a browser and use its Cookie instead.

The form sends credentials to the selected daemon over Paseo's connection. LeafRelay validates
and saves the resulting session in plaintext JSON with `0600` permissions, normally
`~/.leafrelay/config.json`. Passwords and Cookies never appear in process arguments, project files,
Git history, or returned account metadata.
The account list shows saved sessions, not a live validity check. Expired sessions require
login again. Each server host stores one account. Switching or removing an account stops
its registered automatic Pull jobs. **退出账号** forgets the local session; it does not sign
out the original browser.

The main page shows **已绑定项目** only. Login does not open the candidate list or bind any
project. Choose **绑定项目**, or **绑定此账号的项目**, when you want to select another project.
The separate picker reads project names and modification dates, sorted newest first, with
100 rows at a time. Equal timestamps retain server order; unknown dates appear last.
Closing the picker hides and clears candidates. It does not download files or create mappings.

Choose **绑定此项目**, enter an **absolute directory on the selected host**, optionally supply
a name and additive ignore rules, then choose **确认绑定项目**. New associations require an
empty or new directory. The picker also offers **手动填写链接或导入目录**. To import an existing
LeafRelay association, enter its directory and choose **导入已有目录**; its files, ignores,
checkpoints and history remain intact. Binding/importing alone never starts a transfer.
Each bound project exposes Pull, Push, automatic Pull, History labels, settings and Git history
directly in its card. Previews and forms expand in place. VS Code and a Paseo workspace are unnecessary.

Bound projects display their remote modification time and sort newest first. Refreshing
bound dates reads account catalog metadata for registered origins, returns only registered
mapping IDs and timestamps, and never opens project contents or attaches a replica. When no
projects are bound it makes no catalog requests. Candidate discovery happens only in the
explicit picker. Both metadata operations use LeafRelay's read-only `getProjectsJson`
(`POST /api/project`); the legacy `GET /user/projects` response can omit modification dates.
Errors leave local mappings visible with unknown or previously known times. Refresh to retry.
Unbound projects never get a local directory, download, Push, or automatic Pull from this page.

Mappings are stored in `~/.leafrelay/paseo-overleaf/mappings.json` (or `LEAFRELAY_HOME`) with
`0600` permissions. Each project can have one registered directory; overlapping directories
are rejected. Removing a mapping stops its automatic Pull and preserves all local files and
Git history. Existing valid automatic Pull registrations are imported on plugin reload;
other existing associations can be imported explicitly. Missing directories remain visible
with an error and can be removed. Operations reject mappings whose project identity changed.
If saving a new mapping fails after creating its association, recover it with **导入已有目录**.

`LEAFRELAY_CONFIG` and `LEAFRELAY_HOME` must be set in the daemon environment when customized.
`LEAFRELAY_COOKIE` overrides saved sessions for transfers and blocks account changes in the
UI until the environment override is removed. Project discovery also refuses this override,
so an environment account cannot be mislabeled as a saved account. Saved sessions must match the server's complete
origin, including protocol.

Project URLs must be `https://host[:port]/project/<24-character-project-id>` or an explicitly
HTTP self-hosted origin. Domain-root deployments are supported; subpaths and public read-only
share URLs are not. The account form supports Cookie and email/password login; a manual
project-link form is available through the binding picker.

Ignore rules are read from `.overleaf/settings.json` →
`localReplica.settings["ignore-patterns"]`, plus LeafRelay 0.2.10's built-in generated-file
exclusions. Pull/Push use Node's glob matcher; rules are additive and `!` reinclusion is rejected.
Each linked project has an editable **项目忽略列表** in **项目设置**. Stop automatic Pull before
saving changes; saving invalidates earlier previews. Newly ignored files are left in place.
PDF figures are included; `main.pdf` and `output.pdf`
are excluded by default. Managed snapshots and ZIPs are limited to 128 MiB and 10000 entries.
Python's standard ZIP reader checks CRCs and rejects unsafe paths, duplicates, and symlinks.

Before operations or mode changes, the plugin checks the selected host's LeafRelay daemon.
A detected replica for the same project or overlapping directory blocks the action. Other
hosts, other daemon homes, and clients started afterward are not locked out. The panel no
longer enables automatic two-way sync; a legacy two-way configuration must be stopped and
switched to a supported mode. Pull's checkpoints remain separate from LeafRelay's own state.

## Development and verification

```sh
npm ci
npm run typecheck
npm test
paseo plugin reload paseo-overleaf
```

Tests use temporary projects, fake sessions, local HTTP responses, isolated Git repositories,
and a fake LeafRelay project client. They check Cookie/password login, read-only project discovery, per-project ignore settings,
automatic polling/cancellation/restoration,
explicit overwrite decisions, manual Push selection, version checks, and partial failures.
These tests never transfer a real paper or create labels in a real Overleaf project.

LeafRelay and this wrapper are AGPL-3.0-only.
