# File Bridge

File Bridge transfers files between a Windows Paseo daemon and a Linux SSH coordinator. An optional browser worker can list tabs, take snapshots, and stage files into a browser agent workspace. It does not send messages or evaluate arbitrary page scripts.

## Install

Install the `file-bridge` plugin on both the Windows daemon and Linux coordinator from **Settings → Plugins** using:

```text
github:klin02/paseo-plugins:file-bridge
```

The CLI accepts the same source:

```sh
paseo plugin install github:klin02/paseo-plugins:file-bridge
```

Both the Paseo app and daemon must be version 0.21.1 or newer in the 0.21 release line. Windows requires PowerShell 5.1+ and OpenSSH. The coordinator requires Python 3.9+. SSH uses the configured key and host fingerprint. File Bridge does not store SSH passwords.

## Configure

Install on the Linux coordinator first. This writes the transfer helper to `~/.paseo/plugin-data/file-bridge/desktop_transfer.py`.

On Windows, open File Bridge on the Windows host. Set the SSH host to an existing alias or `user@host`, and the remote script path to `.paseo/plugin-data/file-bridge/desktop_transfer.py` relative to the SSH login directory. An optional Windows staging parent can be set, for example `D:\PaseoFiles`. Save settings, then acquire local control. Changing settings stops the worker, so acquire control again after saving.

For browser tasks, configure the Windows-local browser agent ID and loopback MCP endpoint, enable browser tasks, and save. The agent's actual workspace must contain the staging parent. Hidden file inputs require Desktop support. The Linux coordinator and Windows host must both run a compatible File Bridge release.

## Transfer

- Linux to Windows stages a file in `file-bridge/<job-id>/upload/<filename>` and displays its full path, size, and SHA-256.
- Windows to Linux reads a selected Windows path and writes a new Linux destination. Existing files are never overwritten.
- Browser upload assigns a staged file to a file input. Verify that the page has processed it before continuing.
- Browser download and legacy Open/Save actions use Windows file dialogs.

Transfers are limited to 32 MiB per file. Paths must be absolute and must not use UNC/device paths or reparse points. Browser tasks are bound to the active Windows device and session. An uncertain task is not replayed automatically.

## Coordinator commands

```sh
TRANSFER="$HOME/.paseo/plugin-data/file-bridge/desktop_transfer.py"
python3 "$TRANSFER" worker-status
python3 "$TRANSFER" queue-push /absolute/input.txt
python3 "$TRANSFER" queue-pull received.txt /absolute/new-result.txt 'C:\\Users\\me\\Desktop\\input.txt'
python3 "$TRANSFER" status JOB_ID
python3 "$TRANSFER" queue-cleanup-upload JOB_ID --confirm
```

Browser tasks can use `queue-browser-tabs`, `queue-browser-snapshot`, and `queue-browser-upload`. Use a fresh snapshot's file-input reference. Queueing an upload does not submit the page or confirm that the page processed the attachment.

## Development checks

On Linux:

```sh
npm run typecheck
npm test
pwsh -NoProfile -File tests/test_worker.ps1
node scripts/verify-live.mjs
```

On Windows:

```powershell
npm.cmd run typecheck
npm.cmd run test:portable
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/test_worker.ps1
```

The full test suite includes coordinator integration tests that use Unix `fcntl`. Run `npm run assets` after changing the embedded Python or PowerShell helpers.
