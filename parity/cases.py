# SPDX-License-Identifier: Apache-2.0
"""The parity cases, in the order they run. Order matters: each step works on
the project the steps before it left behind (an asset added in one is
versioned in the next), so a case is never run alone; `run.py -k` only picks
which results to compare.

Step kinds:

  cli(name, argv, ...)       run `geumul <argv>` in the project; compare exit code, stdout, stderr
  do(name, action, ...)      change files between commands (not compared)
  server("start"|"stop")     `geumul app --port 0 --json`, kept running for the steps between
  http(name, method, path, ...)   one request to that server; compare status, headers, body
  ws(name, script)           a WebSocket conversation with that server; compare what it says

Arguments may name an asset by its path as `{id:<path>}` or `{token:<path>}`;
the runner reads the project's .geumul/assets.jsonl to fill it in. `{slug}`,
`{hash:<path>}` and `{own}` (the server's own origin) work the same way.
"""

from __future__ import annotations


def cli(
    name,
    argv,
    *,
    exit=0,
    stdout="json",
    compare="exact",
    images=False,
    tolerance="strict",
    mask_bottom=0.0,
    cwd="",
    record_only=False,
    env=None,
):
    """stdout: "json" (one JSON object), "text", or "none" (not compared).
    compare: "exact", or "shape" (keys and types only: doctor, whose checks
    depend on the machine). images: compare the PNGs the reply names, within
    `tolerance` (run.py's TOLERANCE: strict for --clean renders, text for
    pictures with labels). mask_bottom: leave out that fraction of each
    picture's height (the caption, which shows how long the render took).
    env: variables of its own, on top of run.py's."""
    return {
        "kind": "cli",
        "name": name,
        "argv": argv,
        "exit": exit,
        "stdout": stdout,
        "compare": compare,
        "images": images,
        "tolerance": tolerance,
        "mask_bottom": mask_bottom,
        "cwd": cwd,
        "record_only": record_only,
        "env": env or {},
    }


def do(name, action, *args):
    return {"kind": "do", "name": name, "action": action, "args": list(args)}


def server(what):
    return {"kind": "server", "name": f"server-{what}", "what": what}


def http(
    name,
    method,
    path,
    *,
    headers=None,
    body=None,
    raw_body=None,
    host=None,
    bytes_as="hash",
    image=False,
):
    """headers: as sent, nothing added but Host (and Content-Type with a JSON
    body). host: a Host header other than the server's own. bytes_as: how a
    body that isn't JSON or text is compared: "hash" (sha256 and length),
    "image" (decoded, within run.py's "lossy" tolerance) or "none"."""
    return {
        "kind": "http",
        "name": name,
        "method": method,
        "path": path,
        "headers": headers or {},
        "body": body,
        "raw_body": raw_body,
        "host": host,
        "bytes_as": "image" if image else bytes_as,
    }


def ws(name, script, *, origin="{own}", path="/api/live"):
    """script: a list of ("send", message) and ("expect", n, seconds) and
    ("post", path, body): receive until n messages came or the time is up."""
    return {
        "kind": "ws",
        "name": name,
        "script": script,
        "origin": origin,
        "path": path,
    }


# What a browser on another site, or a form, sends. The 30 refusals: each of
# the three write routes, with each of these, is refused (403 or 415).
REFUSE_403 = [
    ("origin-null", {"Origin": "null"}),
    ("origin-other-site", {"Origin": "https://evil.example"}),
    ("no-origin-cross-site", {"Sec-Fetch-Site": "cross-site"}),
    ("no-origin-same-site", {"Sec-Fetch-Site": "same-site"}),
    ("no-origin-same-origin", {"Sec-Fetch-Site": "same-origin"}),
    ("own-origin-cross-site", {"Origin": "{own}", "Sec-Fetch-Site": "cross-site"}),
]
REFUSE_415 = [
    ("text-plain", "text/plain"),
    ("form-urlencoded", "application/x-www-form-urlencoded"),
    ("multipart", "multipart/form-data; boundary=x"),
    ("jsonp", "application/jsonp"),
]
WRITE_ROUTES = [
    (
        "scene-set",
        "/api/projects/{slug}/scenes/example/set",
        {"edits": [{"path": "objects.ball.at", "value": [0, 20, 0]}]},
    ),
    (
        "asset-add",
        "/api/projects/{slug}/assets/add",
        {"files": ["{abs:models/robot-arm.glb}"]},
    ),
    ("render", "/api/render", {}),
]


def request_checks():
    steps = []
    for route, path, body in WRITE_ROUTES:
        for name, headers in REFUSE_403:
            steps.append(
                http(
                    f"refuse-{route}-{name}",
                    "POST",
                    path,
                    headers={"Content-Type": "application/json", **headers},
                    body=body,
                )
            )
        for name, ctype in REFUSE_415:
            steps.append(
                http(
                    f"refuse-{route}-{name}",
                    "POST",
                    path,
                    headers={"Content-Type": ctype},
                    body=body,
                )
            )
    # What passes: the CLI (no Origin, or Sec-Fetch-Site: none) and the app's own page.
    steps += [
        http(
            "pass-scene-set-cli",
            "POST",
            "/api/projects/{slug}/scenes/example/set",
            body={"edits": [{"path": "objects.ball.at", "value": [-6, 15, 2]}]},
        ),
        http(
            "pass-scene-set-typed-url",
            "POST",
            "/api/projects/{slug}/scenes/example/set",
            headers={"Sec-Fetch-Site": "none"},
            body={"edits": [{"path": "objects.ball.at", "value": [-6, 15, 3]}]},
        ),
        http(
            "pass-scene-set-own-page",
            "POST",
            "/api/projects/{slug}/scenes/example/set",
            headers={"Origin": "{own}", "Sec-Fetch-Site": "same-origin"},
            body={"edits": [{"path": "objects.ball.at", "value": [-6, 15, 2]}]},
        ),
        http(
            "pass-asset-add-charset",
            "POST",
            "/api/projects/{slug}/assets/add",
            headers={"Content-Type": "application/json; charset=utf-8"},
            body={"files": ["{abs:models/robot-arm.glb}"]},
        ),
    ]
    return steps


CASES = [
    # ── the CLI with no server: config, assets, scenes ─────────────────────
    cli("version", ["--version"], stdout="text"),
    cli("doctor", ["doctor", "--json"], compare="shape"),
    cli("config-defaults", ["config", "--json"]),
    cli("config-set-user", ["config", "set", "user.name", "parity", "--json"]),
    cli("config-get-user", ["config", "get", "user.name", "--json"]),
    cli(
        "config-set-project",
        [
            "config",
            "set",
            "server.public_url",
            "https://geumul.example",
            "--scope",
            "project",
            "--json",
        ],
    ),
    cli("config-sources", ["config", "--sources", "--json"]),
    cli(
        "config-set-bad-name",
        ["config", "set", "user.name", "Not A Name", "--json"],
        exit=2,
    ),
    cli(
        "config-get-unknown",
        ["config", "get", "no.such", "--json"],
        exit=2,
    ),
    cli("config-bad-verb", ["config", "unset", "user.name"], exit=2),
    cli("add-everything", ["add", ".", "--json"]),
    cli("add-again-unchanged", ["add", "models", "--json"]),
    cli("add-named-text", ["add", "notes.txt", "--tag", "doc", "--json"]),
    cli(
        "add-tag-note",
        [
            "add",
            "textures/swatch.png",
            "--tag",
            "texture",
            "--note",
            "a checker",
            "--json",
        ],
    ),
    cli("add-missing", ["add", "models/missing.glb", "--json"], exit=2),
    cli("add-nothing", ["add", "--json"], exit=2),
    cli("assets", ["assets", "--json"]),
    cli("assets-animated", ["assets", "--animated", "--json"]),
    cli("assets-static", ["assets", "--static", "--json"]),
    cli("assets-query-path", ["assets", "arm", "--json"]),
    cli("assets-query-clip", ["assets", "Bounce", "--json"]),
    cli("assets-tag", ["assets", "--tag", "texture", "--json"]),
    cli("assets-format", ["assets", "--format", "png", "--json"]),
    cli(
        "assets-both-kinds",
        ["assets", "--animated", "--static", "--json"],
        exit=2,
    ),
    do("chair-v2-on-disk", "copy", "inputs/chair-v2.glb", "models/chair.glb"),
    cli("assets-changed-on-disk", ["assets", "chair", "--json"]),
    cli(
        "add-new-version",
        ["add", "models/chair.glb", "--note", "taller back", "--json"],
    ),
    cli("versions", ["versions", "models/chair.glb", "--json"]),
    cli("versions-by-id", ["versions", "{id:models/chair.glb}", "--json"]),
    cli(
        "versions-missing",
        ["versions", "models/nope.glb", "--json"],
        exit=2,
    ),
    cli("ref", ["ref", "models/chair.glb", "--json"]),
    cli("ref-head", ["ref", "models/chair.glb", "--version", "--json"]),
    cli("ref-v1-url", ["ref", "models/chair.glb", "--version", "1", "--url", "--json"]),
    cli("ref-token", ["ref", "{token:models/chair.glb}@v2", "--json"]),
    # a message's whole line, read: the version it names, the newest, and what the message saw
    cli(
        "ref-line",
        [
            "ref",
            "↳ {token:models/chair.glb}@v1 · selected: seat · view from 0.6,0.5,0.9 to 0,0.25,0 at 45°",
            "--json",
        ],
    ),
    cli(
        "ref-no-such-version",
        ["ref", "models/chair.glb", "--version", "9", "--json"],
        exit=2,
    ),
    cli("restore-v1", ["restore", "models/chair.glb", "v1", "--json"]),
    cli(
        "restore-no-version",
        ["restore", "models/chair.glb", "--json"],
        exit=2,
    ),
    cli("versions-after-restore", ["versions", "models/chair.glb", "--json"]),
    cli("tag", ["tag", "models/chair.glb", "hero", "wip", "--json"]),
    cli("untag", ["untag", "models/chair.glb", "wip", "--json"]),
    cli("tag-no-tags", ["tag", "models/chair.glb", "--json"], exit=2),
    cli("mv-into-folder", ["mv", "models/chair.glb", "models/furniture/", "--json"]),
    cli("mv-notes", ["mv", "notes.txt", "docs/notes.txt", "--json"]),
    cli("rm-keep-file", ["rm", "docs/notes.txt", "--json"]),
    cli("rm-delete-file", ["rm", "textures/swatch.png", "--delete", "--json"]),
    cli("assets-after-rm", ["assets", "--json"]),
    do("orphan-object", "orphan", "an object no version names\n"),
    cli("gc-dry-run", ["gc", "--dry-run", "--json"]),
    cli("gc", ["gc", "--json"]),
    cli("gc-again", ["gc", "--json"]),
    cli("new", ["new", "demo", "--json"]),
    cli("ref-scene-line", ["ref", "↳ geumul:{slug}/scene/demo · change 0", "--json"]),
    cli(
        "new-from-model",
        ["new", "chair", "--from", "models/furniture/chair.glb", "--json"],
    ),
    cli("new-exists", ["new", "demo", "--json"], exit=2),
    cli("new-bad-name", ["new", "bad name", "--json"], exit=2),
    cli(
        "set",
        [
            "set",
            "example",
            "lights.key.intensity=4",
            "materials.brass.roughness=0.25",
            "--json",
        ],
    ),
    cli("set-same", ["set", "example", "lights.key.intensity=4", "--json"]),
    cli(
        "set-out-of-range",
        ["set", "example", "materials.brass.roughness=7", "--json"],
        exit=2,
    ),
    cli(
        "set-no-equals",
        ["set", "example", "lights.key.intensity", "--json"],
        exit=2,
    ),
    cli("set-no-scene", ["set", "nope", "a.b=1", "--json"], exit=2),
    cli("changes", ["changes", "example", "--json"]),
    cli("changes-since-last", ["changes", "example", "--since", "last", "--json"]),
    cli(
        "changes-bad-since",
        ["changes", "example", "--since", "yesterday", "--json"],
        exit=2,
    ),
    cli("inspect-model", ["inspect", "models/robot-arm.glb", "--json"]),
    cli("inspect-model-static", ["inspect", "models/furniture/chair.glb", "--json"]),
    cli("inspect-example", ["inspect", "example", "--json"]),
    cli("inspect-logo", ["inspect", "logo", "--json"]),
    cli("inspect-lineup", ["inspect", "lineup", "--json"]),
    cli("inspect-by-path", ["inspect", "scenes/lineup.scene.json", "--json"]),
    cli("inspect-broken", ["inspect", "broken", "--json"], exit=2),
    cli("inspect-missing", ["inspect", "nope", "--json"], exit=2),
    cli("unknown-command", ["frobnicate"], exit=2),
    cli("unknown-flag", ["assets", "--colour", "--json"], exit=2),
    # ── renders, through the server ────────────────────────────────────────
    server("start"),
    # The first render after the browser starts draws the axis labels before
    # its font is ready (a TS quirk); warm the renderer up first.
    cli(
        "render-warm-up",
        ["render", "example", "--size", "64", "--clean", "--json"],
        record_only=True,
    ),
    cli(
        "render-iso",
        ["render", "example", "--size", "400x300", "--clean", "--json"],
        images=True,
    ),
    cli(
        # #215: the picture again from its receipt, and the old one beside it
        "render-again",
        ["render", ".geumul/renders/example.iso.png", "--json"],
        images=True,
    ),
    cli(
        "render-views",
        [
            "render",
            "example",
            "--view",
            "front",
            "--view",
            "top",
            "--view",
            "30,20",
            "--size",
            "320x240",
            "--clean",
            "--json",
        ],
        images=True,
    ),
    cli(
        "render-caption",
        ["render", "example", "--size", "400x300", "--theme", "light", "--json"],
        images=True,
        tolerance="text",
        mask_bottom=0.12,
    ),
    cli(
        "render-sheet",
        ["render", "example", "--sheet", "dark", "--size", "240", "--json"],
        images=True,
        tolerance="text",
    ),
    cli(
        "render-variants",
        ["render", "lineup", "--variants", "--size", "320x180", "--clean", "--json"],
        images=True,
    ),
    cli(
        "render-variant",
        [
            "render",
            "lineup",
            "--variant",
            "red",
            "--size",
            "400x225",
            "--clean",
            "--json",
        ],
        images=True,
    ),
    # a shot: its keys on one sheet, then one frame between them
    cli(
        "render-shot-keys",
        ["render", "example", "--shot", "lift", "--size", "240x180", "--clean", "--json"],
        images=True,
    ),
    cli(
        "render-shot-frame",
        ["render", "example", "--shot", "lift", "--at", "1", "--size", "320x240", "--clean", "--json"],
        images=True,
    ),
    cli(
        "render-model",
        ["render", "models/robot-arm.glb", "--size", "300", "--clean", "--json"],
        images=True,
    ),
    # the view a message's line names: a model at an older version, and posed at a clip's time
    cli(
        "render-line-old-version",
        [
            "render",
            "↳ {token:models/furniture/chair.glb}@v1 · view from 0.7,0.6,0.9 to 0,0.25,0 at 40°",
            "--size",
            "300",
            "--clean",
            "--json",
        ],
        images=True,
    ),
    cli(
        "render-line-clip",
        [
            "render",
            "↳ {token:models/robot-arm.glb} · clip Wave at 0.5 s · view from 0.6,0.7,1.2 to 0,0.35,0 at 45°",
            "--size",
            "300",
            "--clean",
            "--json",
        ],
        images=True,
    ),
    cli(
        # #215: a message's pins where it put them; ③ has no spot, so it's listed and not drawn
        "render-annotate-pins",
        [
            "render",
            "↳ geumul:{slug}/scene/lineup · pins: ① the block's top, ② the ball, ③ somewhere · view from 0.9,0.7,1.1 to 0,0.1,0 at 40° · pinned ① 0.26,0.14,0 ② 0,0.06,0",
            "--size",
            "600x450",
            "--annotate",
            "pins",
            "--json",
        ],
        images=True,
        tolerance="text",
    ),
    # a scene as the message saw it: rebuilt at its change, from its log
    cli(
        "render-line-scene-then",
        [
            "render",
            "↳ geumul:{slug}/scene/example · change 0 · view from 2,1.5,2.5 to 0,0.3,0 at 40°",
            "--size",
            "300",
            "--clean",
            "--json",
        ],
        images=True,
    ),
    cli(
        "render-logo",
        [
            "render",
            "logo",
            "--size",
            "400x300",
            "--clean",
            "--background",
            "transparent",
            "--json",
        ],
        images=True,
    ),
    cli("render-broken", ["render", "broken", "--json"], exit=2),
    cli(
        "render-bad-turntable",
        ["render", "example", "--turntable", "1", "--json"],
        exit=2,
    ),
    cli(
        "render-two-kinds",
        ["render", "example", "--sheet", "--turntable", "--json"],
        exit=2,
    ),
    # ── shots: a camera that stands somewhere, and keys on it over time ──────
    cli("shot-scene", ["new", "dolly", "--json"]),
    cli("shot-camera-at", ["set", "dolly", "camera.at=[0.6,0.5,1.2]", "camera.target=[0,0.1,0]", "--json"]),  # fmt: skip
    cli("render-camera-at", ["render", "dolly", "--size", "300", "--clean", "--json"], images=True),
    # a material's texture, as the render page loads it (from the server's URL for the file)
    do("texture-file", "copy", "inputs/checker.png", "textures/checker.png"),
    cli("texture-scene", ["new", "swatch", "--json"]),
    cli(
        "texture-set",
        [
            "set",
            "swatch",
            'materials.checker={"baseColorTexture": "textures/checker.png"}',
            'objects.board={"build": {"primitive": "box"}, "material": "checker"}',
            "--json",
        ],
    ),
    cli(
        "render-texture",
        ["render", "swatch", "--view", "front", "--size", "300", "--clean", "--json"],
        images=True,
    ),
    cli("shot-add", ["shot", "dolly", "add", "push-in", "--duration", "8", "--json"]),
    # no value: the scene's own camera.at now
    cli("shot-key", ["shot", "dolly", "push-in", "key", "camera.at", "0", "--json"]),
    cli("shot-key-value", ["shot", "dolly", "push-in", "key", "camera.at", "8", "[0.2,0.3,0.5]", "--json"]),  # fmt: skip
    cli("shot-ls", ["shot", "dolly", "--json"]),
    cli("shot-show", ["shot", "dolly", "push-in", "--json"]),
    cli(
        "shot-no-object",
        ["shot", "dolly", "push-in", "key", "objects.nope.at", "1", "[0,0,0]", "--json"],
        exit=2,
    ),
    cli("shot-bad-name", ["shot", "dolly", "add", "ls", "--json"], exit=2),
    # ── the HTTP API ───────────────────────────────────────────────────────
    http("health", "GET", "/api/health"),
    http("projects", "GET", "/api/projects"),
    http("theme-none", "GET", "/api/theme"),
    http("no-route", "GET", "/api/nope"),
    http("wrong-host", "GET", "/api/health", host="evil.example"),
    # a page's request at another port: refused. The CLI's is let in, since an SSH
    # forward brings a geumul to an agent's machine at another port.
    http(
        "wrong-host-port",
        "GET",
        "/api/health",
        host="127.0.0.1:1",
        headers={"Sec-Fetch-Site": "same-origin"},
    ),
    http("forwarded-port-cli", "GET", "/api/health", host="127.0.0.1:1"),
    http("localhost-host", "GET", "/api/health", host="localhost:{port}"),
    http("stop-not-background", "POST", "/api/stop", body={}),
    http("forget-from-cli", "POST", "/api/projects/{slug}/forget", body={}),
    http(
        "forget-unknown",
        "POST",
        "/api/projects/nope/forget",
        headers={"Origin": "{own}"},
        body={},
    ),
    http("static-index", "GET", "/", bytes_as="none"),
    http("static-route", "GET", "/studio/parity-project/example", bytes_as="none"),
    http("static-favicon", "GET", "/favicon.svg", bytes_as="none"),
    http("static-missing", "GET", "/missing.js"),
    http("static-post", "POST", "/", body={}),
    http("static-escape", "GET", "/%2e%2e/%2e%2e/package.json"),
    http("scene", "GET", "/api/projects/{slug}/scenes/example"),
    http("scene-model", "GET", "/api/projects/{slug}/scenes/logo"),
    http("scene-variants", "GET", "/api/projects/{slug}/scenes/lineup"),
    http("scene-errors", "GET", "/api/projects/{slug}/scenes/broken"),
    http("scene-missing", "GET", "/api/projects/{slug}/scenes/nope"),
    http(
        "scene-set",
        "POST",
        "/api/projects/{slug}/scenes/example/set",
        body={
            "edits": [
                {"path": "lights.rim.intensity", "value": 55},
                {"path": ["materials", "glaze", "roughness"], "value": 0.2},
            ]
        },
    ),
    http(
        "scene-set-invalid",
        "POST",
        "/api/projects/{slug}/scenes/example/set",
        body={"edits": [{"path": "materials.glaze.roughness", "value": 3}]},
    ),
    http(
        "scene-set-no-edits",
        "POST",
        "/api/projects/{slug}/scenes/example/set",
        body={"edits": []},
    ),
    http(
        "scene-set-bad-json",
        "POST",
        "/api/projects/{slug}/scenes/example/set",
        headers={"Content-Type": "application/json"},
        raw_body=b"{nope",
    ),
    http(
        "scene-set-bad-path",
        "POST",
        "/api/projects/{slug}/scenes/example/set",
        body={"edits": [{"path": "lights..x", "value": 1}]},
    ),
    http(
        "scene-set-missing",
        "POST",
        "/api/projects/{slug}/scenes/nope/set",
        body={"edits": [{"path": "a", "value": 1}]},
    ),
    http("file", "GET", "/api/projects/{slug}/files/models/robot-arm.glb"),
    http("file-head", "HEAD", "/api/projects/{slug}/files/models/robot-arm.glb"),
    http(
        "file-range",
        "GET",
        "/api/projects/{slug}/files/models/robot-arm.glb",
        headers={"Range": "bytes=0-11"},
    ),
    http(
        "file-range-suffix",
        "GET",
        "/api/projects/{slug}/files/models/robot-arm.glb",
        headers={"Range": "bytes=-100"},
    ),
    http(
        "file-range-open",
        "GET",
        "/api/projects/{slug}/files/models/robot-arm.glb",
        headers={"Range": "bytes=93000-"},
    ),
    http(
        "file-range-unsatisfiable",
        "GET",
        "/api/projects/{slug}/files/models/robot-arm.glb",
        headers={"Range": "bytes=999999-"},
    ),
    http(
        "file-range-several",
        "GET",
        "/api/projects/{slug}/files/models/robot-arm.glb",
        headers={"Range": "bytes=0-1,4-5"},
    ),
    http(
        "file-range-if-range",
        "GET",
        "/api/projects/{slug}/files/models/robot-arm.glb",
        headers={"Range": "bytes=0-1", "If-Range": "x"},
    ),
    http("file-wrong-type", "GET", "/api/projects/{slug}/files/docs/notes.txt"),
    http("file-hidden", "GET", "/api/projects/{slug}/files/.git/config.png"),
    http(
        "file-geumul-dir",
        "GET",
        "/api/projects/{slug}/files/.geumul/renders/robot-arm.iso.png",
        bytes_as="image",
    ),
    http("file-dotdot", "GET", "/api/projects/{slug}/files/models/%2e%2e/%2e%2e/x.glb"),
    http("file-missing", "GET", "/api/projects/{slug}/files/models/nope.glb"),
    http(
        "file-unknown-project", "GET", "/api/projects/nope/files/models/robot-arm.glb"
    ),
    http("assets-list", "GET", "/api/projects/{slug}/assets"),
    http("assets-list-query", "GET", "/api/projects/{slug}/assets?q=chair"),
    http("assets-list-tag", "GET", "/api/projects/{slug}/assets?tag=hero"),
    http("assets-list-animated", "GET", "/api/projects/{slug}/assets?animated=1"),
    http(
        "assets-list-static",
        "GET",
        "/api/projects/{slug}/assets?animated=false&format=glb",
    ),
    http(
        "assets-list-bad-animated", "GET", "/api/projects/{slug}/assets?animated=maybe"
    ),
    http("assets-unknown-project", "GET", "/api/projects/nope/assets"),
    http(
        "asset-versions",
        "GET",
        "/api/projects/{slug}/assets/{id:models/furniture/chair.glb}/versions",
    ),
    http(
        "asset-versions-animated",
        "GET",
        "/api/projects/{slug}/assets/{id:models/robot-arm.glb}/versions",
    ),
    http(
        "asset-bytes",
        "GET",
        "/api/projects/{slug}/assets/{id:models/furniture/chair.glb}/v/2",
    ),
    http(
        "asset-bytes-range",
        "GET",
        "/api/projects/{slug}/assets/{id:models/furniture/chair.glb}/v/1",
        headers={"Range": "bytes=0-3"},
    ),
    http(
        "asset-bytes-no-version",
        "GET",
        "/api/projects/{slug}/assets/{id:models/furniture/chair.glb}/v/99",
    ),
    http("asset-bytes-unknown", "GET", "/api/projects/{slug}/assets/a_00000000/v/1"),
    http("object", "GET", "/api/projects/{slug}/objects/{hash:models/ball.glb}"),
    http("object-unnamed", "GET", "/api/projects/{slug}/objects/" + "0" * 64),
    http(
        "thumb-model",
        "GET",
        "/api/projects/{slug}/thumbs/{hash:models/furniture/chair.glb}.webp?r=2",
        image=True,
    ),
    http(
        "thumb-animated",
        "GET",
        "/api/projects/{slug}/thumbs/{hash:models/robot-arm.glb}.webp?r=2",
        image=True,
    ),
    http(
        "strip",
        "GET",
        "/api/projects/{slug}/thumbs/{hash:models/robot-arm.glb}.strip.webp",
        image=True,
    ),
    http(
        "strip-ball",
        "GET",
        "/api/projects/{slug}/thumbs/{hash:models/ball.glb}.strip.webp",
        image=True,
    ),
    http(
        "strip-no-clips",
        "GET",
        "/api/projects/{slug}/thumbs/{hash:models/furniture/chair.glb}.strip.webp",
    ),
    http("thumb-unknown", "GET", "/api/projects/{slug}/thumbs/" + "0" * 64 + ".webp"),
    http(
        "asset-op-tag",
        "POST",
        "/api/projects/{slug}/assets/tag",
        body={"asset": "{id:models/ball.glb}", "tags": ["toy"], "by": "agent:api"},
    ),
    http(
        "asset-op-tag-bad-who",
        "POST",
        "/api/projects/{slug}/assets/untag",
        body={"asset": "{id:models/ball.glb}", "tags": ["toy"], "by": "Not Valid"},
    ),
    http(
        "asset-op-unknown-asset",
        "POST",
        "/api/projects/{slug}/assets/tag",
        body={"asset": "a_00000000", "tags": ["x"]},
    ),
    http("asset-op-unknown", "POST", "/api/projects/{slug}/assets/frobnicate", body={}),
    http(
        "asset-op-bad-json",
        "POST",
        "/api/projects/{slug}/assets/tag",
        headers={"Content-Type": "application/json"},
        raw_body=b"[1,",
    ),
    http("asset-op-put", "PUT", "/api/projects/{slug}/assets", body={}),
    http("render-route-bad-body", "POST", "/api/render", body={"target": "example"}),
    http(
        "render-route-not-a-project",
        "POST",
        "/api/render",
        body={"root": "{work}", "target": "example", "cwd": "{work}", "options": {}},
    ),
    *request_checks(),
    # ── the live socket ────────────────────────────────────────────────────
    ws("ws-hello", [("expect", 1, 3)]),
    ws(
        "ws-watch-scene",
        [
            ("expect", 1, 3),
            ("send", {"type": "watch", "project": "{slug}", "scene": "example"}),
            ("expect", 1, 3),
            (
                "post",
                "/api/projects/{slug}/scenes/example/set",
                {"edits": [{"path": "lights.key.intensity", "value": 5}]},
            ),
            ("expect", 2, 3),
        ],
    ),
    ws(
        "ws-watch-missing",
        [
            ("expect", 1, 3),
            ("send", {"type": "watch", "project": "{slug}", "scene": "nope"}),
            ("expect", 1, 3),
        ],
    ),
    ws(
        "ws-watch-assets",
        [
            ("expect", 1, 3),
            ("send", {"type": "watch-assets", "project": "{slug}"}),
            (
                "post",
                "/api/projects/{slug}/assets/tag",
                {"asset": "{id:models/ball.glb}", "tags": ["watched"]},
            ),
            ("expect", 1, 3),
        ],
    ),
    ws(
        "ws-watch-all-assets",
        [
            ("expect", 1, 3),
            ("send", {"type": "watch-assets", "projects": "*"}),
            (
                "post",
                "/api/projects/{slug}/assets/untag",
                {"asset": "{id:models/ball.glb}", "tags": ["watched"]},
            ),
            ("expect", 1, 3),
        ],
    ),
    ws("ws-other-origin", [], origin="https://evil.example"),
    ws("ws-other-path", [], path="/api/other"),
    server("stop"),
    # ── scenes as USD (0.1.4): lineup converted, then the
    # same commands on it. Last, so the files they write change no other case.
    cli("usd-convert", ["convert", "lineup", "--json"]),
    cli("usd-inspect", ["inspect", "lineup", "--json"]),
    cli("usd-inspect-by-path", ["inspect", "scenes/lineup.scene.usda", "--json"]),
    cli("usd-set", ["set", "lineup", "lights.key.intensity=5", "objects.ball.at=[1,2,3]", "--json"]),  # fmt: skip
    cli("usd-set-same", ["set", "lineup", "lights.key.intensity=5", "--json"]),
    cli("usd-set-out-of-range", ["set", "lineup", "materials.paint.roughness=7", "--json"], exit=2),  # fmt: skip
    cli("usd-changes", ["changes", "lineup", "--json"]),
    cli("usd-changes-since-last", ["changes", "lineup", "--since", "last", "--json"]),
    cli("usd-shot-add", ["shot", "lineup", "add", "orbit", "--duration", "4", "--json"]),
    cli("usd-shot-key", ["shot", "lineup", "orbit", "key", "camera.at", "0", "[2,1.5,3]", "--json"]),  # fmt: skip
    cli("usd-shot-key-value", ["shot", "lineup", "orbit", "key", "camera.at", "4", "[-2,1.5,3]", "--json"]),  # fmt: skip
    cli("usd-shot-ls", ["shot", "lineup", "--json"]),
    cli("usd-shot-show", ["shot", "lineup", "orbit", "--json"]),
    cli("usd-inspect-after", ["inspect", "lineup", "--json"]),
    cli("usd-new", ["new", "usd-demo", "--json"]),
    cli("usd-new-exists", ["new", "usd-demo", "--json"], exit=2),
    cli("usd-inspect-new", ["inspect", "usd-demo", "--json"]),
    # moves, last: they change the lineup's sources and its name
    cli("usd-mv-folder", ["mv", "models", "shelf", "--json"]),
    cli("usd-mv-scene", ["mv", "scenes/lineup.scene.usda", "scenes/row.scene.usda", "--json"]),  # fmt: skip
    cli("usd-inspect-moved", ["inspect", "row", "--json"]),
    # undo: the last move (the scene's) runs backwards, its name and layers with it
    cli("usd-mv-undo", ["mv", "--undo", "--json"]),
    cli("usd-inspect-undone", ["inspect", "lineup", "--json"]),
    cli("mv-undo-unknown", ["mv", "--undo", "m_0000000000", "--json"], exit=2),
    cli("mv-into-itself", ["mv", "shelf", "shelf/inner/", "--json"], exit=2),
    # ── --annotate checks (#215), last: the example's block lifted off the plinth, so a check
    # fails whatever its other things do, and the change in its log reaches no other case
    cli("annotate-lift", ["set", "example", "objects.block.at=[6,30,10]", "--json"]),
    cli(
        # #215: measuring lines, names and failing checks drawn on, each in the result with its pixel
        "render-annotate",
        ["render", "example", "--view", "iso", "--size", "600x450", "--annotate", "dims,names", "--annotate", "checks", "--json"],
        images=True,
        tolerance="text",
    ),
]
