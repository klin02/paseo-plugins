File Bridge transfers files between a Windows Paseo daemon and a Linux SSH coordinator. It displays the active Windows device, transfer state, file size, and SHA-256. Transfers use the existing SSH configuration, bind tasks to a device and session, and refuse to overwrite destinations.

An optional browser worker can list tabs, take snapshots, and assign staged files to browser inputs through a configured Windows-local agent. The agent workspace must contain the staging directory. Browser tasks do not send messages or run arbitrary scripts, and the page must be checked to confirm attachment processing.

Requires Paseo 0.21.1 or newer within the 0.21 release line, PowerShell 5.1+ and OpenSSH on Windows, and Python 3.9+ on the Linux coordinator. Each file is limited to 32 MiB. File Bridge does not store SSH passwords or browser login data.
