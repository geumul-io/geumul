// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
// From mycelium-desktop's build.rs: the commands declared, so each gets an
// `allow-<command>` permission that capabilities/default.json grants.

// Every command the app answers. Only the app's own page (the loading screen)
// may call them: capabilities/default.json grants them to it, and no
// capability names the geumul server's pages, so the studio can call none.
const COMMANDS: &[&str] =
    &["get_state", "retry", "open_log", "get_autostart", "set_autostart", "update_progress", "update_retry"];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
