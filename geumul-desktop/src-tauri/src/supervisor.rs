// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
//
// From mycelium-desktop's supervisor.rs: one process started and watched in
// a thread, a generation number so a loop left from before a restart stops
// on its own, a growing wait between restarts, and SIGTERM then SIGKILL after
// a grace period on quit. geumul's: the process is `geumul --json app`, which
// either serves or finds a server already running and exits; the browser is
// fetched first if there's none; and a server the app didn't start is
// watched, never stopped.

//! The geumul server the main window shows: `geumul app`, started or found.
//!
//! geumul runs one server per user (127.0.0.1:5180). If one is up already, a
//! `geumul app` from a terminal say, the app uses it, and it isn't the app's
//! to stop: it's watched, and if it goes away the app starts its own. A
//! server the app started is restarted if it stops, waiting a little longer
//! each time, and stopped when the app quits.

use std::io::{BufRead, BufReader};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::paths;
use crate::server::{self, Started};

/// Longest wait between restarts of a server that keeps stopping.
const MAX_BACKOFF: Duration = Duration::from_secs(30);
/// A server that ran this long before stopping starts over at the shortest wait.
const HEALTHY_RUN: Duration = Duration::from_secs(60);
/// How long a stopped server gets to close before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(8);
/// How often a server the app didn't start is asked whether it's still there.
const WATCH_EVERY: Duration = Duration::from_secs(5);

/// What the loading page shows, and the tray's first line.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// "starting", "installing", "ready" or "stopped".
    pub phase: &'static str,
    /// What's happening, or what went wrong, in a sentence.
    pub message: String,
    /// The studio's address, once there's a server.
    pub url: Option<String>,
    /// Whether the app started that server (and stops it on quit).
    pub owned: bool,
    /// The geumul this runs, for the loading page to name.
    pub program: Option<String>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self { phase: "starting", message: "Starting Geumul…".into(), url: None, owned: false, program: None }
    }
}

#[derive(Default)]
struct Inner {
    generation: u64,
    /// The server the app started: its pid, and whether it has exited since
    /// (a pid is only signalled while it's still the process we started).
    pid: Option<(i32, Arc<AtomicBool>)>,
    state: Snapshot,
    /// The generation whose studio the main window was sent to, so it's sent once.
    shown: Option<u64>,
}

#[derive(Default)]
pub struct Supervisor {
    inner: Mutex<Inner>,
    /// Whether this launch has looked for the browser yet (once is enough).
    browser_checked: AtomicBool,
}

impl Supervisor {
    pub fn snapshot(&self) -> Snapshot {
        self.inner.lock().unwrap().state.clone()
    }

    fn stale(&self, generation: u64) -> bool {
        self.inner.lock().unwrap().generation != generation
    }

    /// Whether this generation's studio is yet to be shown; marks it shown.
    fn take_ready(&self, generation: u64) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.generation != generation || inner.shown == Some(generation) {
            return false;
        }
        inner.shown = Some(generation);
        true
    }

    /// Stop a server the app started, and keep any loop from starting another.
    pub fn stop(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.generation += 1;
        stop_child(&mut inner);
    }
}

fn stop_child(inner: &mut Inner) {
    if let Some((pid, exited)) = inner.pid.take() {
        signal(pid, false);
        thread::spawn(move || {
            thread::sleep(STOP_GRACE);
            // Once it has exited its pid may belong to another program.
            if !exited.load(Ordering::SeqCst) {
                signal(pid, true);
            }
        });
    }
}

fn signal(pid: i32, kill: bool) {
    unsafe {
        if !kill {
            libc::kill(pid, libc::SIGTERM);
        } else if libc::kill(pid, 0) == 0 {
            libc::kill(pid, libc::SIGKILL);
        }
    }
}

/// Start (or start again) finding or running the server.
pub fn restart(app: &AppHandle) {
    let sup = app.state::<Supervisor>();
    let generation = {
        let mut inner = sup.inner.lock().unwrap();
        inner.generation += 1;
        inner.shown = None;
        stop_child(&mut inner);
        inner.generation
    };
    set(app, generation, "starting", "Starting Geumul…", None, false);
    let app = app.clone();
    thread::spawn(move || run(app, generation));
}

/// Record the state and tell the window and the tray.
fn set(app: &AppHandle, generation: u64, phase: &'static str, message: &str, url: Option<String>, owned: bool) {
    // Found before the lock: the first look asks a login shell for its PATH.
    let program = paths::program().map(|p| p.display().to_string());
    let sup = app.state::<Supervisor>();
    let snapshot = {
        let mut inner = sup.inner.lock().unwrap();
        if inner.generation != generation {
            return;
        }
        inner.state = Snapshot { phase, message: message.to_string(), url, owned, program };
        inner.state.clone()
    };
    crate::log(&format!("{phase}: {message}"));
    crate::on_state(app, &snapshot);
}

fn geumul(program: &std::path::Path) -> std::process::Command {
    let home = paths::geumul_home();
    let _ = std::fs::create_dir_all(&home);
    let mut cmd = paths::command(program);
    without_appimage_env(&mut cmd);
    // From geumul's own folder: never a project of the person's (a dotfiles
    // repository in their home would be one), and nothing there to scan.
    cmd.env("PATH", paths::shell_path()).current_dir(home);
    cmd
}

/// What an AppImage's launcher sets for the app's own GTK, kept from geumul
/// (and from Blender and the browser, which it starts).
#[cfg(target_os = "linux")]
fn without_appimage_env(cmd: &mut std::process::Command) {
    let Some(appdir) = std::env::var_os("APPDIR") else { return };
    for var in [
        "GTK_DATA_PREFIX",
        "GTK_THEME",
        "GTK_EXE_PREFIX",
        "GTK_PATH",
        "GTK_IM_MODULE_FILE",
        "GDK_PIXBUF_MODULE_FILE",
        "GSETTINGS_SCHEMA_DIR",
        "GI_TYPELIB_PATH",
        "GIO_MODULE_DIR",
        "WEBKIT_DISABLE_DMABUF_RENDERER",
    ] {
        cmd.env_remove(var);
    }
    if let Some(dirs) = std::env::var_os("XDG_DATA_DIRS") {
        let inside = std::path::Path::new(&appdir);
        let kept: Vec<_> = std::env::split_paths(&dirs).filter(|d| !d.starts_with(inside)).collect();
        match std::env::join_paths(kept) {
            Ok(joined) if !joined.is_empty() => cmd.env("XDG_DATA_DIRS", joined),
            _ => cmd.env_remove("XDG_DATA_DIRS"),
        };
    }
}

#[cfg(not(target_os = "linux"))]
fn without_appimage_env(_cmd: &mut std::process::Command) {}

/// The first time this launch: if no browser starts, fetch one, as
/// `geumul install` does. The studio works without it; `render` and
/// thumbnails don't, so a failure is said and the server starts anyway.
fn browser(app: &AppHandle, generation: u64, program: &std::path::Path) {
    if app.state::<Supervisor>().browser_checked.swap(true, Ordering::SeqCst) {
        return;
    }
    let doctor = geumul(program).args(["--json", "doctor"]).stderr(Stdio::null()).output();
    let ok = doctor.ok().and_then(|o| server::browser_ok(&String::from_utf8_lossy(&o.stdout)));
    if ok != Some(false) {
        return;
    }
    set(app, generation, "installing", "Fetching the browser Geumul renders with (once; about 100 MB)…", None, false);
    let installed = geumul(program).args(["--json", "install", "--yes", "--no-doctor"]).output();
    match installed {
        Ok(o) if o.status.success() => crate::log("the browser is installed"),
        Ok(o) => {
            // its answer, with the error, is on stdout; an older geumul said it on stderr
            let said =
                format!("{} {}", String::from_utf8_lossy(&o.stdout).trim(), String::from_utf8_lossy(&o.stderr).trim());
            crate::log(&format!("geumul install failed ({}): {}", o.status, said.trim()))
        }
        Err(e) => crate::log(&format!("geumul install didn't run: {e}")),
    }
}

fn run(app: AppHandle, generation: u64) {
    let mut backoff = Duration::from_secs(1);
    loop {
        let sup = app.state::<Supervisor>();
        if sup.stale(generation) {
            return;
        }
        let Some(program) = paths::program() else {
            set(
                &app,
                generation,
                "stopped",
                "Geumul isn't in this app or on this computer. Reinstall Geumul.",
                None,
                false,
            );
            return;
        };
        browser(&app, generation, &program);
        if sup.stale(generation) {
            return;
        }
        let started_at = Instant::now();
        let spawned = geumul(&program)
            .args(["--json", "app"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let reason = match spawned {
            Err(e) => format!("Geumul didn't start: {e}"),
            Ok(mut child) => {
                let exited = Arc::new(AtomicBool::new(false));
                {
                    let mut inner = sup.inner.lock().unwrap();
                    if inner.generation != generation {
                        let _ = child.kill();
                        return;
                    }
                    inner.pid = Some((child.id() as i32, Arc::clone(&exited)));
                }
                // Its stderr is its log: kept in the app's, and its last line
                // is what to say if it stops.
                let last_err: Arc<Mutex<String>> = Arc::default();
                if let Some(stderr) = child.stderr.take() {
                    let last = Arc::clone(&last_err);
                    thread::spawn(move || {
                        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                            crate::log(&format!("[server] {line}"));
                            if !line.trim().is_empty() {
                                *last.lock().unwrap() = line;
                            }
                        }
                    });
                }
                let mut lines = child.stdout.take().map(|s| BufReader::new(s).lines());
                let first = lines.as_mut().and_then(|l| l.next()).and_then(Result::ok);
                match first.as_deref().and_then(server::parse_started) {
                    Some(started) if started.reused => {
                        // Someone else's server: `geumul app` has exited.
                        let _ = child.wait();
                        exited.store(true, Ordering::SeqCst);
                        sup.inner.lock().unwrap().pid = None;
                        ready(&app, generation, &started, false);
                        watch(&app, generation, started.port);
                        "The Geumul server this was using stopped.".to_string()
                    }
                    Some(started) => {
                        ready(&app, generation, &started, true);
                        if let Some(lines) = lines {
                            for line in lines.map_while(Result::ok) {
                                crate::log(&format!("[server] {line}"));
                            }
                        }
                        let status = child.wait();
                        exited.store(true, Ordering::SeqCst);
                        let last = last_err.lock().unwrap().clone();
                        match status {
                            Ok(s) if last.is_empty() => format!("Geumul's server stopped ({s})."),
                            _ => format!("Geumul's server stopped: {last}"),
                        }
                    }
                    None => {
                        let _ = child.wait();
                        exited.store(true, Ordering::SeqCst);
                        let last = last_err.lock().unwrap().clone();
                        if last.is_empty() {
                            "geumul app stopped before it said where the studio is.".to_string()
                        } else {
                            last
                        }
                    }
                }
            }
        };
        if sup.stale(generation) {
            return;
        }
        if started_at.elapsed() > HEALTHY_RUN {
            backoff = Duration::from_secs(1);
        }
        // The window goes back to the loading page, which says why, and is
        // sent to the studio again once there's a server.
        sup.inner.lock().unwrap().shown = None;
        set(
            &app,
            generation,
            "stopped",
            &format!("{reason} Starting it again in {}s.", backoff.as_secs()),
            None,
            false,
        );
        thread::sleep(backoff);
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }
}

fn ready(app: &AppHandle, generation: u64, started: &Started, owned: bool) {
    let message = if owned { "Geumul is running." } else { "Using the Geumul server already running." };
    set(app, generation, "ready", message, Some(started.url.clone()), owned);
    if app.state::<Supervisor>().take_ready(generation) {
        crate::show_studio(app, &started.url);
    }
}

/// Until a server the app didn't start stops answering (twice in a row), or
/// this generation is over.
fn watch(app: &AppHandle, generation: u64, port: u16) {
    let mut misses = 0;
    loop {
        thread::sleep(WATCH_EVERY);
        if app.state::<Supervisor>().stale(generation) {
            return;
        }
        if server::healthy(port, Duration::from_secs(2)) {
            misses = 0;
        } else {
            misses += 1;
            if misses >= 2 {
                return;
            }
        }
    }
}
