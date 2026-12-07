# Geumul for macOS and Linux

A thin desktop shell over `geumul app`: it finds the Geumul server already
running, or starts one, and shows the studio in its own window. A menu-bar
icon, as Mycelium's, says whether Geumul is running, and has Open Geumul,
Settings…, Logs (the app's log, `~/.geumul/logs/desktop.log`, the Geumul
folder and the Developer Console), Check for Updates… and Quit Geumul. On a
Mac the app menu has Check for Updates… and Settings… (⌘,) too. Settings… opens
the studio's Settings at **Geumul app**, a page only the app shows, with
Start at Login (the studio may call `get_autostart` and `set_autostart` and
nothing else: `capabilities/studio.json`). Closing the window leaves the app in the menu bar; quitting
stops a server the app started, and leaves alone one it found running.

While the app knows of a newer version, the studio says **Update available**
beside Settings. The app tells the page (`__geumulUpdate` and a
`geumul:update` event, on every page load), and the badge's `geumul://update`
link is Check for Updates…, which asks before it downloads.

The first time, if no browser for `geumul render` is installed, the app fetches
one (`geumul install`), as the CLI's installer does.

## Develop

Needs Rust, Node 22, and on Linux Tauri's packages
(`libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`).
Not packaged, the app runs the `geumul` on your PATH (or
`GEUMUL_DESKTOP_GEUMUL=/path/to/geumul`); `bin/geumul` from this checkout works:

```sh
cd geumul-desktop
npm install
GEUMUL_DESKTOP_GEUMUL="$PWD/../bin/geumul" npx tauri dev
```

Tests: `cd src-tauri && cargo test`.

## Package

`.github/workflows/desktop.yml` builds `geumul-macos-arm64.dmg` and
`geumul-linux-x86_64.AppImage`; a pull request that changes the app runs it as
a dry run, and saves both as the run's artifacts. By hand, on a Mac:

```sh
cd geumul-desktop && npm install
bash scripts/stage.sh                  # this machine's release build of geumul, into src-tauri/resources/
npx tauri build --bundles app --config src-tauri/tauri.bundle.conf.json
bash scripts/package-mac.sh            # signs (ad hoc without SIGN_IDENTITY), then the .dmg
```

On Linux, `bash scripts/stage.sh && bash scripts/package-linux.sh`.

## Updates

The app checks the latest release's `latest.json` ten seconds after it
starts, then quietly every six hours, and Check for Updates… in the
menu-bar menu asks. It downloads the update itself (a dropped connection
resumes), installs it only if it is signed by the release's updater key (the
public half is `plugins.updater.pubkey` in `tauri.conf.json`), and restarts.
A release (release.yml → desktop.yml) signs each platform's update with the
`TAURI_SIGNING_PRIVATE_KEY` secret and merges their manifests into
`latest.json`; it refuses to build without that key or the public one.

A packaged app always runs the `geumul` inside it, and links it into
`~/.local/bin` when no other `geumul` is on the PATH.

## What the studio can do in the window

Nothing more than in a browser: it can call none of the app's commands. Only
the app's own loading page (`index.html`) can, and each command checks that
the page asking is that one. Links the studio opens in a new tab go to your
default browser.
