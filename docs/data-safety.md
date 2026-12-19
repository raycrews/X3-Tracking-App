# CSV save safety

The app allows one active save at a time. Each save uses a snapshot of the document and the revision from the last successful load/save. Edits made while that request is running are collected into a subsequent save using the returned revision. `Saved` appears only when every pending edit has been written. A failed save stops the queue, keeps the latest document in memory, and offers Retry save. A revision conflict stops automatic saving until resolved; export a copy before choosing Reload file, which explicitly asks before discarding unsaved changes.

Opening or creating another file first finishes pending saves. If saving fails, the current document stays active. The desktop window's normal close request also waits for saves and remains open on failure. File transitions and closure temporarily block editing and duplicate operations. Browser preview uses a before-unload warning. Force quit, a process crash, power loss, and operating-system shutdown that kills the process cannot be intercepted reliably; unsaved edits are held in memory, not a recovery journal.

## Replacement and creation

Rust serializes file writes within this process. It stages the complete CSV in a uniquely named `.x3-save-*` file in the destination directory, flushes it with `sync_all`, and checks the current CSV revision again immediately before publication. The live CSV is never opened for truncation, copied over, or deleted first. On Windows, `tempfile` publishes with `MoveFileExW` and `MOVEFILE_REPLACE_EXISTING`, without the cross-volume copy fallback. On Linux and macOS it uses a same-directory rename. If staging or replacement fails on a filesystem honoring these operations, the prior CSV remains intact; temporary files are cleaned up on normal error paths when possible. No cleanup error after a successful commit is reported as a failed save.

New CSV and Export copy publish without replacement, using the backend's `persist_noclobber`, regardless of what the picker permits. An existing destination is preserved byte for byte, including when another process creates it while this app is staging its file. Normal saves require a revision and fail if the existing CSV cannot be read, including when it has disappeared. Export must use a new filename, and exporting does not clear the active document's unsaved/conflict status. The CSV schema is unchanged; legacy files and exercise ordering remain supported.

## Linux Flatpak document portal

The file dialog can return `/run/user/<uid>/doc/<document-id>/file.csv` (or
`/run/flatpak/doc/...`) instead of a normal host path. A portal grant can allow
reading/writing that one CSV without allowing sibling `.x3-save-*` files. This
caused `Could not create temporary file: Operation not supported (os error 95)`.
Adding access to the portal mount itself does not grant its backing directory.

On Linux, the backend recognizes portal paths, including symlink aliases, and
reads the portal's read-only `user.document-portal.host-path` extended attribute
from an open descriptor. It does not infer host paths from a filename, search
the home directory for matching files, invoke host commands, or broaden sandbox
permissions. The original host location must be accessible inside the sandbox,
absolute, UTF-8, outside the portal, and not remapped through symlinks. For an
existing CSV, both views must be regular readable files with identical bytes.
The backend rereads the held portal descriptor's metadata and checks the host
file identity after reading; the portal itself verifies that the reported path
still refers to the selected inode. A FUSE inode number is not compared with a
host inode number. These checks validate the portal mapping; they are not a
cross-process lock.

Successful load/create/save responses return the verified path. The frontend
uses and remembers that path, including for queued saves, so future operations
do not depend on an alias to a replaced portal inode. A previously remembered
portal path is resolved again on load or save. Ordinary paths and non-Linux
path handling retain their existing behavior.

For New CSV or Export copy, a missing portal destination has no file metadata.
The backend requires host-path metadata on its immediate portal directory,
verifies that the host directory is accessible and stable, and appends only the
selected filename. Publication still refuses any existing destination, including
a file created concurrently. A missing active CSV is never treated as a new file.

The manifest already grants `home`, `/mnt`, `/media`, and `/run/media`. These
grants are unchanged. Other locations, including some GVfs/network mounts, may
remain inaccessible; metadata reveals a path but does not grant access to it.
Older portal services may not provide host-path metadata at all. Missing,
invalid, inaccessible, stale, or mismatched mappings fail with a recovery message.
Accessible host paths still need permission to create a sibling file and a
filesystem that supports atomic publication. There is **no truncation, copy-over,
delete-first, or unsafe portal-write fallback**.

If this error occurs with unsaved edits:

1. Keep the window open. Do not force quit, reload, or discard the edits.
2. In Settings > Workout CSV, use **Export copy** with a new filename in a
   directly accessible folder, such as your home directory. Select the original
   host location in the picker rather than browsing `/run/user/.../doc`. Export
   does not need the failed autosave to succeed and never overwrites another CSV.
   If the picker still returns an unusable portal alias, the **New recovery CSV
   path** field accepts an explicit absolute host path, for example
   `/home/your-name/x3-workouts-recovery.csv`. **Save recovery copy and use it**
   bypasses the picker and creates a new file with all current edits, then switches
   to it only after successful no-clobber publication. An existing filename or
   inaccessible directory leaves the current document and edits intact. This
   option appears for a failed save with an active portal path and also works
   with older portal services lacking metadata.
3. Confirm the recovery copy exists before discarding anything. Export leaves the
   active document marked unsaved. After securing the copy, Reload file can
   explicitly discard those active edits, allowing Open CSV to select the copy.
4. For ongoing use, grant the Flatpak access to the original **containing folder**
   through its filesystem permissions, or move a copy into an already permitted
   location. Retry save only after checking the intended destination. If the
   picker still supplies an unresolved portal path, update the host's document
   portal service. Restart only after securing the recovery copy. If neither
   selection nor export can resolve an accessible host location, this version
   cannot safely write there; use the explicit recovery path in a permitted
   folder, or keep the edits open while correcting access.

References: [portal filesystem and host-path metadata](https://flatpak.github.io/xdg-desktop-portal/docs/documents-and-fuse.html),
[portal host-path implementation and inode verification](https://github.com/flatpak/xdg-desktop-portal/blob/main/document-portal/document-portal-fuse.c).

## Filesystem limits

- Revision checking is optimistic, not a distributed lock or an atomic compare-and-swap. A different process or computer can change/delete the destination in the narrow interval after the final check and before rename. The in-process mutex cannot prevent this race or coordinate separate app instances. Avoid simultaneous editing of the same CSV.
- Atomic visibility depends on the filesystem, OS, server, and sync provider honoring rename semantics. Cloud clients can upload changes later, generate conflict copies, or deliver another computer's changes after a locally successful save. A NAS outage can make the result ambiguous: for example, NFS can report a rename error after the server actually committed it. The app retains unsaved data on reported errors; inspect the shared file and export a recovery copy before reloading.
- Syncing the staged file is not a guarantee against sudden power loss. The containing directory is not explicitly synced after rename, and remote-server caches and cloud-upload completion are outside the app's control. `Saved` means the local filesystem operation succeeded, not that every device has received it.
- Unix mode permissions are copied on normal saves. Replacement creates a new file identity; ownership, custom ACLs, extended attributes, alternate data streams, hard links, and symlink identity are not guaranteed to survive. Use an ordinary CSV path in a directory with appropriate inherited access permissions.
- Filesystems that cannot support the required rename/no-replace operation (or the hard-link fallback used by `tempfile` for creation) return an error; there is no unsafe copy-over fallback. Windows sharing locks can also block replacement. Abrupt termination or cleanup failures may leave `.x3-save-*` files beside the CSV.

Platform references: [tempfile persistence](https://docs.rs/tempfile/3.25.0/tempfile/struct.NamedTempFile.html#method.persist), [Windows MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw), and [rename semantics and NFS caveats](https://man7.org/linux/man-pages/man2/rename.2.html).
