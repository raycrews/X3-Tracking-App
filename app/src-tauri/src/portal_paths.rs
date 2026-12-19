//! Linux document-portal aliases are grants to a file, not necessarily to its
//! siblings. Resolve only the portal's own metadata; never guess a host path.
use std::{
    fs::{self, File},
    io::Read,
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};

const HOST_PATH: &str = "user.document-portal.host-path";

fn recovery(detail: impl std::fmt::Display) -> String {
    format!("This document-portal location cannot be saved safely: {detail}. No CSV was overwritten. Keep unsaved edits open. In Settings > Workout CSV, use Export copy or enter a new host path under Save recovery copy and use it (for example in your home folder). Grant access to the original folder and Retry save, or update the document portal and select the original host location.")
}

fn is_portal_path(path: &Path) -> bool {
    if path.starts_with("/run/flatpak/doc") {
        return true;
    }
    let Ok(relative) = path.strip_prefix("/run/user") else {
        return false;
    };
    let mut parts = relative.iter();
    parts
        .next()
        .and_then(|uid| uid.to_str())
        .is_some_and(|uid| !uid.is_empty() && uid.bytes().all(|byte| byte.is_ascii_digit()))
        && parts.next().is_some_and(|part| part == "doc")
}

// Use a held descriptor: the portal computes this attribute from the selected
// inode and verifies that its host pathname still names that inode. stat's
// dev/ino cannot be compared directly across the FUSE and host mounts.
fn host_path(file: &File) -> Result<PathBuf, String> {
    let mut value = [0u8; 4096];
    let size = rustix::fs::fgetxattr(file, HOST_PATH, &mut value[..])
        .map_err(|error| format!("host-path metadata is unavailable ({error})"))?;
    let text =
        std::str::from_utf8(&value[..size]).map_err(|_| "host-path metadata is not valid UTF-8")?;
    let path = Path::new(text);
    if !path.is_absolute()
        || text.as_bytes().contains(&0)
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
        || is_portal_path(path)
    {
        return Err("host-path metadata is not an absolute host path".into());
    }
    // Do not accept symlink remapping into a different location (including back
    // into the portal). Flatpak may hide or remap a path visible to the host.
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("the original host location is inaccessible ({error})"))?;
    if canonical != path || is_portal_path(&canonical) {
        return Err("the original host location is remapped or ambiguous".into());
    }
    Ok(canonical)
}

fn same_host_file(file: &File, path: &Path) -> Result<(), String> {
    let held = file.metadata().map_err(|error| error.to_string())?;
    let current = fs::metadata(path).map_err(|error| error.to_string())?;
    if held.dev() != current.dev() || held.ino() != current.ino() {
        return Err("the original host location changed during verification".into());
    }
    Ok(())
}

fn resolve_existing(path: &Path) -> Result<PathBuf, String> {
    let mut selected = File::open(path).map_err(|error| error.to_string())?;
    if !selected
        .metadata()
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err("the selected document is not a regular file".into());
    }
    let host = host_path(&selected)?;
    let mut direct =
        File::open(&host).map_err(|error| format!("the original CSV is inaccessible ({error})"))?;
    if !direct
        .metadata()
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err("the original host location is not a regular file".into());
    }
    let mut selected_bytes = Vec::new();
    let mut direct_bytes = Vec::new();
    selected
        .read_to_end(&mut selected_bytes)
        .map_err(|error| error.to_string())?;
    direct
        .read_to_end(&mut direct_bytes)
        .map_err(|error| error.to_string())?;
    if selected_bytes != direct_bytes {
        return Err("the original CSV does not match the selected document".into());
    }
    // Requery the held portal inode after reading both views, so a stale mapping
    // or replacement during verification fails closed. Revision checks still run
    // before staging and again before commit in write_csv_with.
    if host_path(&selected)? != host {
        return Err("the document portal mapping changed during verification".into());
    }
    same_host_file(&direct, &host)?;
    Ok(host)
}

fn resolve_new(path: &Path) -> Result<PathBuf, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => return Err("A file already exists at this path. Choose a different name; the existing file was not replaced.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    // A new file has no inode/xattr yet. Only use metadata on the immediate
    // portal directory, append exactly the chosen name, and publish no-clobber.
    let parent = path
        .parent()
        .ok_or("the selected filename has no directory")?;
    let selected = File::open(parent).map_err(|error| error.to_string())?;
    if !selected
        .metadata()
        .map_err(|error| error.to_string())?
        .is_dir()
    {
        return Err("the selected parent is not a directory".into());
    }
    let host = host_path(&selected)?;
    let direct = File::open(&host).map_err(|error| error.to_string())?;
    if !direct
        .metadata()
        .map_err(|error| error.to_string())?
        .is_dir()
    {
        return Err("the original parent is not a directory".into());
    }
    if host_path(&selected)? != host {
        return Err("the document portal mapping changed during verification".into());
    }
    same_host_file(&direct, &host)?;
    Ok(host.join(path.file_name().ok_or("the selected filename is missing")?))
}

pub(super) fn resolve(path: &Path, creating: bool) -> Result<PathBuf, String> {
    // Also recognize a symlink alias to the portal, including a missing new
    // filename under a symlinked directory. Ordinary paths keep their behavior.
    let canonical = fs::canonicalize(path).ok().or_else(|| {
        Some(
            fs::canonicalize(path.parent()?)
                .ok()?
                .join(path.file_name()?),
        )
    });
    let portal = is_portal_path(path) || canonical.as_deref().is_some_and(is_portal_path);
    if !portal {
        return Ok(path.to_owned());
    }
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err(recovery("the selected path contains parent traversal"));
    }
    let selected = canonical.as_deref().unwrap_or(path);
    if creating {
        resolve_new(selected)
    } else {
        resolve_existing(selected)
    }
    .map_err(recovery)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{revision_for, write_csv};

    fn set_host(path: &Path, value: &[u8]) {
        rustix::fs::setxattr(path, HOST_PATH, value, rustix::fs::XattrFlags::empty()).unwrap();
    }

    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let selected = dir.path().join("selected.csv");
        let host = dir.path().join("host.csv");
        fs::write(&selected, b"original").unwrap();
        fs::write(&host, b"original").unwrap();
        set_host(&selected, host.to_str().unwrap().as_bytes());
        (dir, selected, host)
    }

    #[test]
    fn detects_portal_roots_without_hardcoding_uid() {
        for path in [
            "/run/user/1000/doc/abc/file.csv",
            "/run/user/42/doc/by-app/com.x3workout.tracker/abc/file.csv",
            "/run/flatpak/doc/abc/file.csv",
        ] {
            assert!(is_portal_path(Path::new(path)), "{path}");
        }
        for path in [
            "/run/user/1000/documents/file.csv",
            "/home/me/doc/file.csv",
            "/run/user/not-a-uid/doc/file.csv",
            "run/user/1000/doc/file.csv",
        ] {
            assert!(!is_portal_path(Path::new(path)), "{path}");
        }
    }

    #[test]
    fn verified_host_saves_atomically_and_keeps_revision_checks() {
        let (_dir, selected, host) = fixture();
        let resolved = resolve_existing(&selected).unwrap();
        assert_eq!(resolved, host);
        let before = fs::metadata(&host).unwrap().ino();
        let old_revision = revision_for(b"original");
        write_csv(&resolved, b"updated", Some(&old_revision)).unwrap();
        assert_ne!(fs::metadata(&host).unwrap().ino(), before);
        assert_eq!(fs::read(&host).unwrap(), b"updated");
        // The synthetic selected view is deliberately not a real FUSE mount.
        assert_eq!(fs::read(&selected).unwrap(), b"original");
        assert!(write_csv(&resolved, b"stale", Some(&old_revision))
            .unwrap_err()
            .contains("changed on another computer"));
        assert_eq!(fs::read(&host).unwrap(), b"updated");
    }

    #[test]
    fn rejects_mismatched_or_missing_host_without_writing_either_file() {
        let (_dir, selected, host) = fixture();
        fs::write(&host, b"someone else's CSV").unwrap();
        assert!(resolve_existing(&selected)
            .unwrap_err()
            .contains("does not match"));
        assert_eq!(fs::read(&host).unwrap(), b"someone else's CSV");
        fs::remove_file(&host).unwrap();
        assert!(resolve_existing(&selected)
            .unwrap_err()
            .contains("inaccessible"));
        assert_eq!(fs::read(&selected).unwrap(), b"original");
        assert!(!host.exists());
    }

    #[test]
    fn rejects_missing_malformed_relative_recursive_and_remapped_metadata() {
        let (dir, selected, host) = fixture();
        let missing = dir.path().join("no-metadata.csv");
        fs::write(&missing, b"untouched").unwrap();
        assert!(resolve_existing(&missing)
            .unwrap_err()
            .contains("metadata is unavailable"));
        for invalid in [
            b"relative.csv".as_slice(),
            b"",
            b"/tmp/a\0.csv",
            b"/tmp/../file.csv",
            b"/run/user/1000/doc/abc/file.csv",
            b"/tmp/\xff",
        ] {
            set_host(&selected, invalid);
            assert!(resolve_existing(&selected).is_err());
        }
        let link = dir.path().join("link.csv");
        std::os::unix::fs::symlink(&host, &link).unwrap();
        set_host(&selected, link.to_str().unwrap().as_bytes());
        assert!(resolve_existing(&selected)
            .unwrap_err()
            .contains("remapped"));
        assert_eq!(fs::read(host).unwrap(), b"original");
        assert_eq!(fs::read(selected).unwrap(), b"original");
    }

    #[test]
    fn new_and_export_paths_use_parent_metadata_and_never_clobber() {
        let dir = tempfile::tempdir().unwrap();
        let portal_dir = dir.path().join("portal");
        let host_dir = dir.path().join("host");
        fs::create_dir(&portal_dir).unwrap();
        fs::create_dir(&host_dir).unwrap();
        set_host(&portal_dir, host_dir.to_str().unwrap().as_bytes());
        let selected = portal_dir.join("recovery.csv");
        // Missing active files must never use the creation resolver.
        assert!(resolve_existing(&selected).is_err());
        let resolved = resolve_new(&selected).unwrap();
        assert_eq!(resolved, host_dir.join("recovery.csv"));
        write_csv(&resolved, b"recovered", None).unwrap();
        assert!(write_csv(&resolved, b"overwrite", None)
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(fs::read(&resolved).unwrap(), b"recovered");
        fs::write(&selected, b"selected existing").unwrap();
        assert!(resolve_new(&selected)
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(fs::read(&selected).unwrap(), b"selected existing");
    }

    #[test]
    fn portal_failures_explain_recovery_and_ordinary_paths_are_unchanged() {
        let path = Path::new("/run/user/999999999/doc/x3-test-missing/file.csv");
        let error = resolve(path, false).unwrap_err();
        assert!(error.contains("cannot be saved safely"));
        assert!(error.contains("Export copy"));
        assert!(error.contains("No CSV was overwritten"));
        assert_eq!(
            resolve(Path::new("ordinary.csv"), false).unwrap(),
            Path::new("ordinary.csv")
        );
        let (dir, selected, _) = fixture();
        // An arbitrary ordinary file's user-set xattr is never used as a hint.
        assert_eq!(resolve(&selected, false).unwrap(), selected);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
