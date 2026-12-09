Overleaf adds a standalone sidebar page for account login and explicitly bound
project-to-directory mappings, manual Push, and automatic or manual Pull. No Paseo workspace is required.
Pull, Push, automatic Pull, History labels, settings, and Git history are available directly
on each bound project card. Previews and forms expand in place. Choose local files explicitly before uploading. Automatic Pull checks about every 60 seconds
and downloads new remote files only when their local paths do not exist. Changes that would
modify or delete a local file always wait for a person to review them, even when there is no
textual conflict. Inspect both versions, choose the remote version or keep the local version,
then apply the selected decisions. Keeping a local version makes it eligible for a later manual
Push. Unselected files remain untouched.

Pull records local files before and after applying changes. Push records the remote snapshot
before and after uploading selected files. History uses a separate local Git repository and
preserves existing branches and staging areas. Ignore rules exclude generated files; PDF
figures remain included. Ignored files and unsaved editor buffers are not backed up.

The selected daemon host requires Linux or macOS, Node.js 24+, Git, Python 3, and exactly
LeafRelay 0.2.10. The app and daemon require Paseo 0.15.4+. Paste a project URL and associate a
new/empty absolute directory on the selected host, or import an existing LeafRelay association.
The login form accepts a browser Cookie or email/password and saves the session in
LeafRelay’s local plaintext configuration with owner-only permissions. Passwords are not saved. Both secret fields clear
on submission; secrets are never returned in account metadata. The main page shows bound
projects only, sorted by remote modification time. Click Bind project to open a temporary
metadata picker, choose one project and confirm its local directory. Closing the picker does
not create a mapping or download any files. Bound-date refresh reads catalog metadata and
returns only bound project dates. Open a bound project’s settings to edit additive ignore rules
or select manual sync versus automatic Pull. Stop automatic Pull
before editing ignore rules. History labels mark a specific remote history version without
uploading local changes; Push first to include local edits. Remote labels are separate from
the local Git backups. Manual links and existing directories can be entered through the binding flow.
Each server host stores one account. Sessions stay on that host. Self-hosted servers
must use a domain root.

Automatic Pull continues when the panel closes and restores explicitly enabled directories
after plugin reload. Removing a mapping or changing its account stops its automatic Pull;
local files and Git history remain intact. Detected LeafRelay two-way replicas
for the same project or an overlapping directory block operations. This panel no longer
provides an entry to enable automatic two-way sync. Other hosts and later clients cannot be
locked out.

Checks reject stale previews, but manual writes cannot lock external editors or remote
collaborators. Push uses a version-pinned internal LeafRelay bridge; server OT, binary file
replacement, and deletion are not atomic compare-and-swap operations. LeafRelay may retry
some HTTP errors internally. An incomplete operation can have applied some files; inspect
its before snapshot and recheck rather than repeating the old request. Managed snapshots
are limited to 128 MiB and 10000 files. Tests use isolated accounts and projects; they do not create remote labels in a real project.
