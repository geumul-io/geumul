# geumul for macOS and Linux

A thin desktop shell over `geumul app`: it finds the geumul server already
running, or starts one, and shows the studio in its own window. A menu-bar
icon says whether the server is up, and has Open geumul, Start at Login, the
app's log (`~/.geumul/logs/desktop.log`) and Quit. Closing the window keeps the
app in the menu bar; quitting stops a server the app started, and leaves alone
one it found running.

The first time, if no browser for `geumul render` is installed, the app fetches
one (`geumul install`), as the CLI's installer does.

## Develop

Needs Rust, Node 22, and on Linux Tauri's packages
(`libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`).
Not packaged, the app runs the geumul on your PATH (or
`GEUMUL_DESKTOP_GEUMUL=/path/to/geumul`); `bin/geumul` from this checkout works:

```sh
cd geumul-desktop
npm install
GEUMUL_DESKTOP_GEUMUL="$PWD/../bin/geumul" npx tauri dev
```

Tests: `cd src-tauri && cargo test`.

## What the studio can do in the window

Nothing more than in a browser: it can call none of the app's commands. Only
the app's own loading page (`index.html`) can, and each command checks that
the page asking is that one. Links the studio opens in a new tab go to your
default browser.
