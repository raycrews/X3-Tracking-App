# X3 Workout Tracker - macOS Build

This file documents macOS builds for X3 Workout Tracker.

## Purpose

Use this project on macOS to build the `.app` bundle and `.dmg` installer for X3 Workout Tracker.

The manual Build Packages workflow packages a universal DMG for Apple silicon and Intel. It checks that the app bundle references and contains the X3 icon from `app/src-tauri/icons/icon.icns`. It does not launch the app or test the DMG. The release has no Developer ID signature or Apple notarization.

## Build Requirements

Run the build on a Mac with:

- Xcode command line tools
- Node.js 20.19 or newer, or Node.js 22.12 or newer
- Rust toolchain
- npm dependencies installed with `npm ci`

Install Xcode command line tools:

```bash
xcode-select --install
```

Install Rust if needed:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

## Build Commands

From the repository root on macOS:

```bash
cd app
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri -- build --bundles app,dmg --target universal-apple-darwin
```

Tauri should create macOS build artifacts under:

```text
app/src-tauri/target/universal-apple-darwin/release/bundle/macos/
app/src-tauri/target/universal-apple-darwin/release/bundle/dmg/
```

## Desktop verification

On a Mac, open the DMG and drag X3 Workout Tracker to Applications.
Launch the installed app, check its orange X icon in Finder and the Dock, and verify the version in Settings. macOS may
request approval for an unverified developer.

Create a disposable CSV. Add a custom exercise, record reps, rename the
exercise and move it. Wait for Saved, quit, reopen and confirm the name,
order and history persist. Keep your main workout file separate until the
test succeeds.
