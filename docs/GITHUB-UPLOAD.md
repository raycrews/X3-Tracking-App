# Uploading to GitHub

This folder is intended to be the single source repository for X3 Workout Tracker.

## Before Publishing

Keep the app version in sync across npm, Cargo, Tauri, and the Flatpak
manifest and release metadata. Review the diff and run the tests before
pushing the shared project. Exclude local workout files and build outputs.

## Release Files

Do not commit generated installers or bundles. Put these files on the GitHub Releases page instead:

- Windows `.exe`
- Linux `.flatpak`, `.deb`, `.AppImage`, `.rpm`
- macOS `.dmg` or `.app`

The manual GitHub Actions workflow in `.github/workflows/build-packages.yml` packages Windows, macOS and Debian artifacts. Build the Flatpak using `build-flatpak.sh` at the same commit. Attach the installers and checksums to a draft release targeting that commit. Verify on the actual desktops before publishing.
