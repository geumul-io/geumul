// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
//
// From mycelium-desktop's paths.rs: the login shell's PATH, the bundled
// program among the app's resources, the link into ~/.local/bin (a real file
// there is never replaced), the lasting copy an AppImage's program needs, and
// opening a file or link. geumul's: one program, `geumul`; no Windows; and no
// link at all while another geumul (install.sh's) is on the PATH.

//! Finding the geumul the app runs, and putting it where agents find it.
//!
//! A packaged app carries geumul (the PyInstaller folder `geumul/` among its
//! resources) and always runs that one, so the app and its server are one
//! version. In development nothing is carried, and the geumul installed on
//! this machine is used. Agents run `geumul` from their own shells, so the
//! carried one is linked into ~/.local/bin, unless another geumul is already
//! on the PATH: someone who installed the CLI keeps it as the one their
//! agents run, and `geumul update` keeps updating it.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

pub fn home() -> PathBuf {
    std::env::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

/// geumul's own folder (`~/.geumul`, or GEUMUL_HOME), where its settings,
/// projects list and logs live, the app's log among them.
pub fn geumul_home() -> PathBuf {
    std::env::var_os("GEUMUL_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".geumul"))
}

pub fn command(program: impl AsRef<OsStr>) -> Command {
    Command::new(program)
}

/// The shell to ask for a login PATH: the user's own, else the platform's.
fn login_shell() -> String {
    let fallback = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
    std::env::var("SHELL").unwrap_or_else(|_| fallback.into())
}

fn login_shell_path() -> Option<String> {
    command(login_shell())
        .args(["-lc", "printf %s \"$PATH\""])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|p| !p.is_empty())
}

pub fn local_bin() -> PathBuf {
    home().join(".local").join("bin")
}

/// The PATH a login shell gets, with ~/.local/bin first. A GUI app on macOS
/// starts with a bare PATH, which would hide install.sh's geumul (and
/// Blender, git) from the app and the server it starts.
pub fn shell_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let base = login_shell_path()
            .or_else(|| std::env::var("PATH").ok())
            .unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into());
        let mut dirs: Vec<PathBuf> = std::env::split_paths(&base).collect();
        if !dirs.contains(&local_bin()) {
            dirs.insert(0, local_bin());
        }
        std::env::join_paths(dirs).map(|p| p.to_string_lossy().to_string()).unwrap_or(base)
    })
}

/// The folder geumul ships in among the app's resources: a PyInstaller
/// directory build (scripts/package.sh's), so it never unpacks itself into a
/// temporary folder on each run.
const GEUMUL_DIR: &str = "geumul";

/// Where the app keeps its resources: `Contents/Resources` on a Mac,
/// `usr/lib/geumul` in an AppImage.
fn resources() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    if cfg!(target_os = "macos") {
        Some(dir.parent()?.join("Resources"))
    } else {
        Some(dir.parent()?.join("lib").join("geumul"))
    }
}

/// The geumul this app carries, if it's a packaged app.
pub fn bundled() -> Option<PathBuf> {
    let candidate = resources()?.join(GEUMUL_DIR).join("geumul");
    candidate.is_file().then_some(candidate)
}

/// Whether `path` is the app's own link in ~/.local/bin (or a copy it made):
/// a symlink there that leads into this app or its lasting copy.
fn ours(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return false };
    if !meta.file_type().is_symlink() {
        return false;
    }
    let Ok(points_at) = std::fs::read_link(path) else { return false };
    let roots = [resources(), Some(stable_root())];
    roots.iter().flatten().any(|root| points_at.starts_with(root))
}

/// Every `geumul` on the login PATH that isn't the app's own link, in PATH
/// order, with install.sh's folder looked in too (its line in a shell profile
/// may not have been read yet).
pub fn others_on_path() -> Vec<PathBuf> {
    let dirs = std::env::split_paths(shell_path()).chain(std::iter::once(geumul_home().join("bin")));
    let mut found: Vec<PathBuf> = Vec::new();
    for dir in dirs {
        let candidate = dir.join("geumul");
        if candidate.is_file() && !ours(&candidate) && !found.contains(&candidate) {
            found.push(candidate);
        }
    }
    found
}

/// The geumul to run: `GEUMUL_DESKTOP_GEUMUL` (for development), the one this
/// app carries, else the one installed on this machine.
pub fn program() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("GEUMUL_DESKTOP_GEUMUL") {
        return Some(PathBuf::from(p));
    }
    bundled().or_else(|| others_on_path().into_iter().next())
}

/// What happened to the link in ~/.local/bin.
#[derive(Debug, PartialEq)]
pub enum Link {
    /// Nothing is carried (development): the installed geumul is used as it is.
    NotBundled,
    /// Linked, to this.
    Linked(PathBuf),
    /// Left alone: another geumul is on the PATH, or a file that isn't the
    /// app's link is already at ~/.local/bin/geumul.
    Skipped(String),
}

/// Link the geumul this app carries into ~/.local/bin, unless another one is
/// on the PATH.
pub fn link_bundled() -> Link {
    let Some(source) = bundled() else { return Link::NotBundled };
    let Some(source) = stable_copy(&source) else {
        return Link::Skipped("its copy outside the AppImage couldn't be made".into());
    };
    link_into(&local_bin(), &source, &others_on_path())
}

/// The decision, in a folder of the caller's: link `dir/geumul` to `source`
/// unless one of `others` would be found instead, or something that isn't a
/// link is there. Only a symlink is ever replaced.
pub fn link_into(dir: &Path, source: &Path, others: &[PathBuf]) -> Link {
    let target = dir.join("geumul");
    if let Some(other) = others.iter().find(|o| **o != target) {
        return Link::Skipped(format!("{} is on the PATH, and stays the geumul agents run", other.display()));
    }
    match std::fs::symlink_metadata(&target) {
        Ok(meta) if !meta.file_type().is_symlink() => {
            return Link::Skipped(format!("{} is a file of yours", target.display()));
        }
        Ok(_) => {
            let _ = std::fs::remove_file(&target);
        }
        Err(_) => {}
    }
    if let Err(e) = std::fs::create_dir_all(dir).and_then(|()| std::os::unix::fs::symlink(source, &target)) {
        return Link::Skipped(format!("couldn't link {}: {e}", target.display()));
    }
    Link::Linked(target)
}

/// Where an AppImage's geumul is copied to last beyond the app's run.
fn stable_root() -> PathBuf {
    home().join(".local").join("share").join("geumul")
}

/// Where the carried geumul can be linked from for as long as it's installed.
///
/// Inside an AppImage (`$APPIMAGE` is set) its files live in a mount that is
/// new on every launch and gone once the app exits, while agents keep running
/// `geumul`. So the folder is copied to ~/.local/share/geumul/geumul,
/// refreshed when this launch's differs, and linked from there. Anywhere else
/// the carried geumul already has a lasting path.
fn stable_copy(source: &Path) -> Option<PathBuf> {
    if std::env::var_os("APPIMAGE").is_none() {
        return Some(source.to_path_buf());
    }
    let folder = stable_folder(source.parent()?, &stable_root().join(GEUMUL_DIR), source)?;
    Some(folder.join("geumul"))
}

/// Whether two files look like the same copy: same size and modified time.
fn same_file(a: &Path, b: &Path) -> bool {
    let (Ok(a), Ok(b)) = (std::fs::metadata(a), std::fs::metadata(b)) else { return false };
    a.len() == b.len() && a.modified().ok() == b.modified().ok()
}

/// A lasting copy of the folder `source` at `target`, refreshed when its
/// program (`program`, inside `source`) differs from the copy's. The new copy
/// is written beside the old one and swapped in; the old one's files are
/// unlinked, which a geumul still running them doesn't notice.
fn stable_folder(source: &Path, target: &Path, program: &Path) -> Option<PathBuf> {
    let name = program.file_name()?;
    if same_file(program, &target.join(name)) {
        return Some(target.to_path_buf());
    }
    let parent = target.parent()?;
    std::fs::create_dir_all(parent).ok()?;
    let partial = parent.join(".geumul.partial");
    let old = parent.join(".geumul.old");
    let _ = std::fs::remove_dir_all(&partial);
    copy_dir(source, &partial).ok()?;
    let _ = std::fs::remove_dir_all(&old);
    if target.exists() {
        std::fs::rename(target, &old).ok()?;
    }
    std::fs::rename(&partial, target).ok()?;
    let _ = std::fs::remove_dir_all(&old);
    Some(target.to_path_buf())
}

/// Copy a folder, keeping each file's modified time and permissions, and its
/// symlinks as symlinks.
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            std::os::unix::fs::symlink(std::fs::read_link(&src)?, &dst)?;
        } else if kind.is_dir() {
            copy_dir(&src, &dst)?;
        } else {
            std::fs::copy(&src, &dst)?;
            if let Ok(modified) = std::fs::metadata(&src).and_then(|m| m.modified()) {
                let _ = std::fs::File::options().write(true).open(&dst).and_then(|f| f.set_modified(modified));
            }
        }
    }
    Ok(())
}

/// Open a web link, a file or a folder with what this machine opens it with.
pub fn open(target: &OsStr) -> std::io::Result<()> {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    command(opener).arg(target).spawn().map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("geumul-desktop-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn links_when_no_other_geumul_is_on_the_path() {
        let dir = scratch("links");
        let source = dir.join("app-geumul");
        std::fs::write(&source, "").unwrap();
        let bin = dir.join("bin");
        assert_eq!(link_into(&bin, &source, &[]), Link::Linked(bin.join("geumul")));
        assert_eq!(std::fs::read_link(bin.join("geumul")).unwrap(), source);
        // Again: the app's own link is replaced, not refused.
        assert_eq!(link_into(&bin, &source, &[]), Link::Linked(bin.join("geumul")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn another_geumul_on_the_path_keeps_its_place() {
        let dir = scratch("other");
        let source = dir.join("app-geumul");
        let installed = dir.join(".geumul").join("bin").join("geumul");
        let bin = dir.join("bin");
        match link_into(&bin, &source, std::slice::from_ref(&installed)) {
            Link::Skipped(why) => assert!(why.contains(&installed.display().to_string()), "{why}"),
            other => panic!("{other:?}"),
        }
        assert!(std::fs::symlink_metadata(bin.join("geumul")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_isnt_a_link_is_left_alone() {
        let dir = scratch("file");
        let source = dir.join("app-geumul");
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("geumul"), "#!/bin/sh\n").unwrap();
        assert!(matches!(link_into(&bin, &source, &[]), Link::Skipped(_)));
        assert_eq!(std::fs::read_to_string(bin.join("geumul")).unwrap(), "#!/bin/sh\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
