// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
//
// From mycelium-desktop's lib.rs: the main window (its own page first, then
// the server's), commands that answer the app's own page alone, the tray and
// the macOS menu (zoom, Developer Console), start at login, one copy running,
// closing to the tray, and the WebKitGTK DMA-BUF fallback. geumul's: what it
// shows is `geumul app`'s studio; and none of Mycelium's hubs, agents,
// terminal, links or settings.

//! geumul for macOS and Linux: a thin shell over `geumul app`.
//!
//! The shell finds or starts the geumul server (`supervisor.rs`), shows a
//! loading page of its own until there is one, then points the main window at
//! the studio it serves. Around that: a menu-bar icon with the server's state,
//! start at login, the app's log, and quit. The studio's pages can call none
//! of the app's commands; each command answers the loading page alone.

mod download;
mod paths;
mod server;
mod signature;
mod supervisor;
mod updates;
mod zoom;

use std::io::Write as _;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, RunEvent, Url, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};

use supervisor::{Snapshot, Supervisor};

#[derive(Default)]
struct Shell {
    /// Where the app's own page is served: the dev server, or the bundle.
    local_base: Mutex<Option<Url>>,
    tray: Mutex<Option<TrayItems>>,
}

struct TrayItems {
    status: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    updates: MenuItem<Wry>,
}

// ── the log ─────────────────────────────────────────────────────────────────

/// The app's log: `~/.geumul/logs/desktop.log`, with the server's own lines.
fn desktop_log() -> PathBuf {
    paths::geumul_home().join("logs").join("desktop.log")
}

/// The log is started over at this size, the old one kept as desktop.log.1.
const LOG_LIMIT: u64 = 5 * 1024 * 1024;

/// A line in the app's log (and on stderr, for `tauri dev`).
pub(crate) fn log(line: &str) {
    eprintln!("[geumul] {line}");
    let path = desktop_log();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_LIMIT) {
        let _ = std::fs::rename(&path, path.with_extension("log.1"));
    }
    let at =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default();
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{at} {line}");
    }
}

// ── pages ───────────────────────────────────────────────────────────────────

/// Where Tauri serves the app's own page: the dev server, or the bundle.
/// Known from the platform rather than read off the window, whose URL isn't
/// settled when it is built.
fn app_base(app: &AppHandle) -> Option<Url> {
    if tauri::is_dev() {
        return app.config().build.dev_url.clone();
    }
    Url::parse("tauri://localhost/").ok()
}

fn local_url(app: &AppHandle) -> Option<Url> {
    let base = app.state::<Shell>().local_base.lock().unwrap().clone()?;
    base.join("index.html").ok()
}

/// Whether a webview shows the app's own page (not the studio, nor anything
/// it links to).
fn is_local(app: &AppHandle, webview: &Webview) -> bool {
    let Some(base) = app.state::<Shell>().local_base.lock().unwrap().clone() else { return false };
    webview.url().is_ok_and(|url| url.origin() == base.origin())
}

fn local_only(app: &AppHandle, webview: &Webview) -> Result<(), String> {
    if is_local(app, webview) {
        Ok(())
    } else {
        Err("only the app's own page can ask that".into())
    }
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Send the main window to the studio at `url`, once the server says where.
pub(crate) fn show_studio(app: &AppHandle, url: &str) {
    let Ok(url) = Url::parse(url) else { return };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.navigate(url);
    }
}

/// The server's state changed: the tray says so, the loading page is told,
/// and a window showing a studio that's gone goes back to the loading page,
/// which says why.
pub(crate) fn on_state(app: &AppHandle, snapshot: &Snapshot) {
    if let Some(items) = app.state::<Shell>().tray.lock().unwrap().as_ref() {
        let _ = items.status.set_text(tray_status(snapshot));
    }
    let _ = app.emit_to("main", "state", snapshot.clone());
    if snapshot.phase == "ready" {
        return;
    }
    let Some(window) = app.get_webview_window("main") else { return };
    let local_origin = app.state::<Shell>().local_base.lock().unwrap().as_ref().map(Url::origin);
    let on_studio = window.url().is_ok_and(|u| Some(u.origin()) != local_origin);
    if on_studio {
        if let Some(local) = local_url(app) {
            let _ = window.navigate(local);
        }
    }
}

fn tray_status(s: &Snapshot) -> String {
    match s.phase {
        "ready" => format!("● {}", s.url.as_deref().unwrap_or("Running")),
        "installing" => "○ Fetching the browser…".into(),
        "starting" => "○ Starting…".into(),
        _ => "○ Stopped".into(),
    }
}

// ── commands (the loading page's alone) ─────────────────────────────────────

#[tauri::command]
fn get_state(app: AppHandle, webview: Webview) -> Result<Snapshot, String> {
    local_only(&app, &webview)?;
    Ok(app.state::<Supervisor>().snapshot())
}

#[tauri::command]
fn retry(app: AppHandle, webview: Webview) -> Result<(), String> {
    local_only(&app, &webview)?;
    supervisor::restart(&app);
    Ok(())
}

fn open_log_file() -> Result<(), String> {
    let log = desktop_log();
    if !log.exists() {
        return Err(format!("There's no log yet ({}).", log.display()));
    }
    paths::open(log.as_os_str()).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_log(app: AppHandle, webview: Webview) -> Result<(), String> {
    local_only(&app, &webview)?;
    open_log_file()
}

/// Start at login on or off. Returns what it ended up as.
fn set_autostart_to(app: &AppHandle, on: bool) -> bool {
    let launcher = app.autolaunch();
    let _ = if on { launcher.enable() } else { launcher.disable() };
    let now = launcher.is_enabled().unwrap_or(on);
    if let Some(items) = app.state::<Shell>().tray.lock().unwrap().as_ref() {
        let _ = items.autostart.set_checked(now);
    }
    now
}

#[tauri::command]
fn get_autostart(app: AppHandle, webview: Webview) -> Result<bool, String> {
    local_only(&app, &webview)?;
    Ok(app.autolaunch().is_enabled().unwrap_or(false))
}

#[tauri::command]
fn set_autostart(app: AppHandle, webview: Webview, on: bool) -> Result<bool, String> {
    local_only(&app, &webview)?;
    Ok(set_autostart_to(&app, on))
}

/// The menu bar's update item: what an update is doing (and not clickable
/// meanwhile), else that a newer version is there, else Check for Updates….
pub(crate) fn set_update_status(app: &AppHandle, status: Option<&str>) {
    if let Some(items) = app.state::<Shell>().tray.lock().unwrap().as_ref() {
        let idle = match updates::available() {
            Some(version) => format!("Update to geumul {version}…"),
            None => "Check for Updates…".to_string(),
        };
        let _ = items.updates.set_text(status.map(str::to_string).unwrap_or(idle));
        let _ = items.updates.set_enabled(status.is_none());
    }
}

/// How an update's download is going, for the update window's first look.
#[tauri::command]
fn update_progress(app: AppHandle, webview: Webview) -> Result<Option<updates::Progress>, String> {
    local_only(&app, &webview)?;
    Ok(updates::progress())
}

/// The update window's Try again, after a download failed: the person already
/// said yes, so it carries on from the partial download without asking.
#[tauri::command]
fn update_retry(app: AppHandle, webview: Webview) -> Result<(), String> {
    local_only(&app, &webview)?;
    updates::check(app, updates::Check::Retry);
    Ok(())
}

// ── tray and menus ──────────────────────────────────────────────────────────

/// The menus' Developer Console item.
const DEVTOOLS: &str = "devtools";

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", tray_status(&Snapshot::default()), true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open geumul", true, Some("CmdOrCtrl+O"))?;
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start at Login",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    // Where to look when it won't start: the app's log, geumul's folder, and
    // the window's own console.
    let logs = Submenu::with_id_and_items(
        app,
        "logs",
        "Logs",
        true,
        &[
            &MenuItem::with_id(app, "log", "App log", true, None::<&str>)?,
            &MenuItem::with_id(app, "folder", "Open the geumul folder", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, DEVTOOLS, "Developer Console", true, None::<&str>)?,
        ],
    )?;
    let updates = MenuItem::with_id(app, "updates", "Check for Updates…", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit geumul", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &autostart,
            &logs,
            &updates,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("geumul").tooltip("geumul").menu(&menu).show_menu_on_left_click(true);
    // A template image: one colour with transparency, which macOS tints to
    // match the menu bar like its own icons. Linux doesn't tint, so it gets
    // the app's own icon.
    if cfg!(target_os = "macos") {
        let template = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;
        tray = tray.icon(template).icon_as_template(true);
    } else {
        tray = tray.icon(tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?);
    }
    tray.build(app)?;
    *app.state::<Shell>().tray.lock().unwrap() = Some(TrayItems { status, autostart, updates });
    Ok(())
}

/// The window in front, if one of the app's is, else the main one.
fn front_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| app.get_webview_window("main"))
}

/// Every menu item's click, the tray's and the app menu's: Tauri hands them
/// all to this one handler.
fn on_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    match event.id().as_ref() {
        "open" | "status" => show_main(app),
        "autostart" => {
            let on = !app.autolaunch().is_enabled().unwrap_or(false);
            set_autostart_to(app, on);
        }
        "log" => {
            if let Err(e) = open_log_file() {
                log(&e);
            }
        }
        "folder" => {
            if let Err(e) = paths::open(paths::geumul_home().as_os_str()) {
                log(&format!("couldn't open {}: {e}", paths::geumul_home().display()));
            }
        }
        "updates" => updates::check(app.clone(), updates::Check::Asked),
        "quit" => quit(app),
        DEVTOOLS => {
            if let Some(window) = front_window(app) {
                show_main(app);
                window.open_devtools();
            }
        }
        id => {
            if let Some(step) = zoom::Step::from_id(id) {
                zoom::apply(app, step);
            }
        }
    }
}

/// The macOS app menu: the standard one, with View's zoom items (⌘0, ⌘=, ⌘−)
/// and the Developer Console (⌥⌘I). Linux gets no menu bar; the tray has
/// everything, and a script in the window takes the zoom keys.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    let actual = MenuItem::with_id(app, "zoom:reset", "Actual Size", true, Some("CmdOrCtrl+0"))?;
    let zoom_in = MenuItem::with_id(app, "zoom:in", "Zoom In", true, Some("CmdOrCtrl+="))?;
    let zoom_out = MenuItem::with_id(app, "zoom:out", "Zoom Out", true, Some("CmdOrCtrl+-"))?;
    let devtools = MenuItem::with_id(app, DEVTOOLS, "Developer Console", true, Some("Alt+CmdOrCtrl+I"))?;
    let view = menu
        .items()?
        .into_iter()
        .filter_map(|item| item.as_submenu().cloned())
        .find(|sub| sub.text().is_ok_and(|t| t == "View"));
    match view {
        Some(view) => {
            view.insert(&actual, 0)?;
            view.insert(&zoom_in, 1)?;
            view.insert(&zoom_out, 2)?;
            view.insert(&PredefinedMenuItem::separator(app)?, 3)?;
            view.append(&PredefinedMenuItem::separator(app)?)?;
            view.append(&devtools)?;
        }
        None => {
            let view = Submenu::with_items(
                app,
                "View",
                true,
                &[&actual, &zoom_in, &zoom_out, &PredefinedMenuItem::separator(app)?, &devtools],
            )?;
            menu.append(&view)?;
        }
    }
    Ok(menu)
}

/// Stop the server the app started (one it found keeps running).
pub(crate) fn shut_down(app: &AppHandle) {
    app.state::<Supervisor>().stop();
}

fn quit(app: &AppHandle) {
    shut_down(app);
    app.exit(0);
}

// ── the app ─────────────────────────────────────────────────────────────────

fn main_window(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));
    // A Mac has the menu bar's shortcuts; on Linux a script catches the keys.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.initialization_script(zoom::keys_script());
    builder
        .title("geumul")
        .inner_size(1400.0, 900.0)
        .min_inner_size(800.0, 560.0)
        // Tauri's own drop handler (for files dropped from Finder) takes every
        // drag in the window, so the studio's own drag and drop would never
        // see a drop. The studio listens for none of Tauri's drop events.
        .disable_drag_drop_handler()
        // A new page starts at 100%: put it back at the window's zoom.
        .on_page_load(|window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                zoom::restore(window.app_handle());
            }
        })
        // The keyboard script's zoom steps arrive as navigations to an
        // address that never resolves; each is carried out and cancelled.
        .on_navigation({
            let app = app.clone();
            move |url| {
                if !zoom::is_zoom_address(url) {
                    return true;
                }
                if let Some(step) = zoom::from_navigation(url) {
                    let app = app.clone();
                    let _ = app.clone().run_on_main_thread(move || zoom::apply(&app, step));
                }
                false
            }
        })
        // A link the studio opens in a new tab goes to the default browser:
        // the app never opens a second web window, and passes on only web and
        // mail links.
        .on_new_window(|url, _features| {
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = paths::open(url.as_str().as_ref());
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()
}

pub fn run() {
    // WebKitGTK's DMA-BUF renderer draws a blank window on some GPUs (NVIDIA's
    // driver among them) and in VMs; the person can still turn it back on.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let builder = tauri::Builder::default()
        // First, so a second launch brings this one's window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu);
    let app = builder
        .on_menu_event(on_menu_event)
        .manage(Shell::default())
        .manage(Supervisor::default())
        .manage(zoom::Zoom::default())
        .invoke_handler(tauri::generate_handler![
            get_state,
            retry,
            open_log,
            get_autostart,
            set_autostart,
            update_progress,
            update_retry
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            *app.state::<Shell>().local_base.lock().unwrap() = app_base(&handle);
            main_window(&handle)?;
            zoom::restore(&handle);
            build_tray(&handle)?;
            match paths::link_bundled() {
                paths::Link::NotBundled => log("not packaged: using the geumul installed here"),
                paths::Link::Linked(at) => log(&format!("linked {}", at.display())),
                paths::Link::Skipped(why) => log(&format!("left ~/.local/bin alone: {why}")),
            }
            supervisor::restart(&handle);
            // A look for an update once the app has settled, which asks only
            // if there is one; then a quiet look every few hours, which the
            // menu bar's item shows. Not in development, where every release
            // is newer.
            if !cfg!(debug_assertions) {
                let later = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(10));
                    updates::check(later.clone(), updates::Check::Launch);
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(6 * 60 * 60));
                        updates::check(later.clone(), updates::Check::Quiet);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window hides it; the tray keeps the app and its server.
            if let ("main", WindowEvent::CloseRequested { api, .. }) = (window.label(), event) {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building geumul");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, code, .. } if code.is_none() => api.prevent_exit(),
        RunEvent::Exit => app.state::<Supervisor>().stop(),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tray_says_where_the_studio_is_once_its_up() {
        let mut s = Snapshot::default();
        assert_eq!(tray_status(&s), "○ Starting…");
        s.phase = "ready";
        s.url = Some("http://127.0.0.1:5180/".into());
        assert_eq!(tray_status(&s), "● http://127.0.0.1:5180/");
        s.phase = "stopped";
        assert_eq!(tray_status(&s), "○ Stopped");
    }
}
