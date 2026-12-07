// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
// From mycelium-desktop's build.rs: the commands declared, so each gets an
// `allow-<command>` permission that capabilities/default.json grants.

// Every command the app answers. The app's own pages (the loading screen, the
// update window) may call them: capabilities/default.json grants them. The
// studio's Settings page may call get_autostart and set_autostart alone
// (capabilities/studio.json), and only while it's the studio this app shows.
const COMMANDS: &[&str] =
    &["get_state", "retry", "open_log", "get_autostart", "set_autostart", "update_progress", "update_retry"];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
