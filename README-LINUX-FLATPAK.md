# Linux Flatpak Build

This repository contains the Flatpak packaging files for X3 Workout Tracker in `flatpak/` and the build script at `build-flatpak.sh`.

## Requirements

Install Flatpak and Flatpak Builder, then install the GNOME runtime and SDK used by the manifest:

```bash
flatpak install flathub org.gnome.Platform//49 org.gnome.Sdk//49
```

The app build also requires Node.js, npm, Rust, and the normal Tauri Linux build dependencies.

## Build

From the repository root:

```bash
chmod +x build-flatpak.sh
./build-flatpak.sh
```

The script builds the Tauri Debian package first, then wraps it into:

```text
X3-Workout-Tracker.flatpak
```

## Install Locally

```bash
flatpak install --user --reinstall X3-Workout-Tracker.flatpak
flatpak run com.x3workout.tracker
```

Generated `.flatpak` files should be uploaded to GitHub Releases rather than committed to the repository.

## NAS shares

For a share mounted in Files via SMB, the app may get a document-portal
path with insufficient access to stage saves. If you trust the app with
all your GVfs mounts, you can opt in for your user account.

```bash
flatpak override --user --filesystem=xdg-run/gvfs com.x3workout.tracker
```

Connect to the share in Files, restart the app, then use Open CSV.
In the picker, press Ctrl+L and browse to the mount under
`/run/user/<uid>/gvfs/`. Check the path in Settings > Workout CSV.
Use a disposable copy on the share to test a change, wait for Saved,
close and reopen the app, and verify the edit persisted.
See [save safety](docs/data-safety.md) for recovery options.
