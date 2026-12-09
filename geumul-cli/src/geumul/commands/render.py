# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul render`: one line in, a PNG path out, as src/cli/render-command.ts.

The picture is made by the geumul server, which holds a headless browser on
the studio's own scene code, so an agent's PNG and the person's viewport come
from the same code. If no server is running, this starts one in the
background; it goes away after 15 quiet minutes. If the server there runs
other code and isn't one of those background servers (someone's `geumul app`
from another worktree), renders go to a private background server on a free
port instead. The first render pays for the browser to start ("cold")."""

from __future__ import annotations

import math
import os
import re
import sys
import time
from pathlib import Path
from typing import Any

import typer

from geumul import cli_options, remote
from geumul.assets.derived import MODEL, ROBOT
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, _who, thread_arg
from geumul.commands.scenes import ScenesProblems
from geumul.context_line import token
from geumul.exceptions import GeumulError, UsageError
from geumul.linked import read_link
from geumul.output import OK, note, out, out_json, timing, warn
from geumul.render.jobs import parse_view
from geumul.scene.feeds import RUN_ID
from geumul.scene.files import is_scene_file
from geumul.scene.validate import SHOT_NAME, SHOT_WORDS
from geumul.server.client import call, call_lines, choose_server, port_from

RENDER_USAGE = """geumul render <scene|model|robot> [options]
geumul render <a message's id, or its context block>   that view of that version
geumul render <picture.png>   that picture again from its receipt, and the two side by side
  a model: .glb, .gltf, .stl, .obj, or .fbx, .usd, .usdz (read in Blender); a robot: .urdf
  --view front|back|left|right|top|iso|3/4|<az>,<el>   repeatable; default: the scene's
                           camera.at (and camera.target) when it has one, else its view
  --fit 0.85               how much of the frame the scene fills
  --camera scene|studio    studio: the camera Julia has open in the studio
  --size 1600x1200         or one number for a square
  --background transparent|#hex   laid under the picture after tone mapping
  --theme dark|light       the working render's colors
  --sheet [light+dark|light|dark]   front, right, top and iso on one image
  --variant <name>         render one variant;  --variants [A,C]  a lineup of them
  --turntable [24] [--swing 35] [--gif | --video]
  --shot <name> [--at 2.5]   a shot's keys on one sheet; with --at, its frame then
  --shot <name> --video|--gif [--from 1 --to 3] [--draft]   the shot played, added as a
                           version of renders/<scene>/<shot>.mp4 [--note …] [--thread work/…]
  --at 12.5 [--run <id>]   a scene at that time in a run (the newest, unless --run says);
                           with --shot, the shot's time, and a run plays under it only with --run
  --lighting default       a model lit by the default, not its own (`geumul lighting`)
  --clean                  no grid, triad, scale bar or caption
  --annotate dims|names|checks|pins
                           drawn onto the picture, each said in the result with its pixel;
                           dims=table-1,chair: measuring lines for those (else the whole scene);
                           checks: each failing check where it happens;
                           pins: a message's ①, ② where they were put (render its id or line)
  --unique                 a timestamp in the file name, so nothing is overwritten
  --json"""

#: The optional values: a word after the flag is its value only if it reads as one,
#: so `--sheet logo` still reads logo as the scene and `--variants --clean` leaves --clean a flag.
OPTIONAL = {
    "--sheet": r"(light|dark)(\+(light|dark))?",
    "--variants": r"\w[\w-]*(,\w[\w-]*)*",
    "--turntable": r"\d+",
}


def _js_number(text: str) -> float:
    """Number(text): NaN for what isn't one."""
    t = text.strip()
    if t == "":
        return 0.0
    try:
        return (
            float(t)
            if re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?|[+-]?Infinity", t, re.I)
            else float("nan")
        )
    except ValueError:
        return float("nan")


#: What --annotate draws (#215).
ANNOTATE = ("dims", "names", "checks", "pins")


def annotate_options(values: list[str]) -> dict[str, Any]:
    """``--annotate dims=table-1,chair --annotate names`` (or ``names,dims``) as the render page
    takes it: {"dims": [what to measure, none for the whole scene], "names": True}. A word after
    ``dims=`` that isn't a kind is one more thing to measure."""
    got: dict[str, Any] = {}
    for value in values:
        last = None
        for word in (w.strip() for w in value.split(",")):
            if not word:
                continue
            kind, _, first = word.partition("=")
            if kind in ANNOTATE:
                last = kind
                if kind == "dims":
                    got.setdefault("dims", [])
                    if first:
                        got["dims"].append(first)
                elif first:
                    raise UsageError(f'--annotate {kind} takes no things, not "{word}"')
                else:
                    got[kind] = True
            elif last == "dims" and "=" not in word:
                got["dims"].append(word)
            else:
                raise UsageError(
                    f'--annotate takes dims, names, checks or pins (dims=table-1 measures one thing), not "{word}"'
                )
    return got


def render_options(flags: dict[str, Any], views_given: list[str]) -> dict[str, Any]:
    """The options the server's render route takes, checked here first (renderOptions in TS)."""
    views: list[Any] = []
    for v in views_given:
        try:
            views.append(parse_view(v))
        except ValueError as e:
            raise UsageError(f"--view {e}") from None

    fit = None
    if flags.get("fit") is not None:
        fit = _js_number(flags["fit"])
        if not (0 < fit <= 1):
            raise UsageError(f'--fit must be more than 0 and at most 1, not "{flags["fit"]}"')
        fit = int(fit) if fit.is_integer() else fit

    size = None
    if flags.get("size") is not None:
        m = re.fullmatch(r"(\d+)(?:x(\d+))?", flags["size"], re.I)
        w, h = (int(m.group(1)), int(m.group(2) or m.group(1))) if m else (0, 0)
        if not m or w < 16 or h < 16 or w > 8192 or h > 8192:
            raise UsageError(
                f'--size must be WxH or one number, 16 to 8192 pixels, not "{flags["size"]}"'
            )
        size = [w, h]

    background = flags.get("background") or "theme"
    if not re.fullmatch(
        r"theme|transparent|#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}", background, re.I
    ):
        raise UsageError(
            f'--background must be transparent or a color such as #ffffff, not "{background}"'
        )

    theme = flags.get("theme") or "dark"
    if theme not in ("dark", "light"):
        raise UsageError(f'--theme must be dark or light, not "{theme}"')

    camera = flags.get("camera") or "scene"
    if camera not in ("scene", "studio"):
        raise UsageError(f'--camera must be scene or studio, not "{camera}"')

    sheet = None
    if flags.get("sheet") is not None:
        value = "light+dark" if flags["sheet"] is True else flags["sheet"]
        themes = value.split("+")
        if not all(t in ("light", "dark") for t in themes):
            raise UsageError(f'--sheet takes light, dark or light+dark, not "{value}"')
        sheet = themes

    variants = None
    if flags.get("variants") is not None:
        variants = (
            [] if flags["variants"] is True else [v for v in flags["variants"].split(",") if v]
        )
    variant = flags.get("variant")
    if variant and variants is not None:
        raise UsageError("--variant renders one variant and --variants a lineup; give one of them")

    turntable = None
    if flags.get("turntable") is not None:
        given = flags["turntable"]
        frames = 24.0 if given is True else _js_number(given)
        if not frames.is_integer() or frames < 2 or frames > 360:
            raise UsageError(
                f'--turntable takes 2 to 360 frames, not "{"true" if given is True else given}"'
            )
        swing = None
        if flags.get("swing") is not None:
            swing = _js_number(flags["swing"])
            if not (0 < swing <= 180):
                raise UsageError(
                    f'--swing must be more than 0 and at most 180 degrees, not "{flags["swing"]}"'
                )
            swing = int(swing) if swing.is_integer() else swing
        turntable = {
            "frames": int(frames),
            **({"swing": swing} if swing is not None else {}),
            "gif": bool(flags.get("gif")),
            **({"video": True} if flags.get("video") else {}),
        }
        if flags.get("gif") and flags.get("video"):
            raise UsageError("--gif or --video, not both")
    elif flags.get("swing") is not None:
        raise UsageError("--swing needs --turntable")
    elif (flags.get("gif") or flags.get("video")) and flags.get("shot") is None:
        raise UsageError(f"--{'gif' if flags.get('gif') else 'video'} needs --turntable or --shot")
    movie = flags.get("shot") is not None and (flags.get("gif") or flags.get("video"))
    if movie and flags.get("gif") and flags.get("video"):
        raise UsageError("--gif or --video, not both")
    for f in ("from", "to", "draft"):
        if flags.get(f) not in (None, False) and not movie:
            raise UsageError(f"--{f} is for a shot's video: --shot <name> --video (or --gif)")
    cut: dict[str, Any] = {}
    for f in ("from", "to"):
        if flags.get(f) is not None:
            n = _js_number(flags[f])
            if not math.isfinite(n) or n < 0:
                raise UsageError(
                    f'--{f} must be a time in the shot in seconds, such as 1.5, not "{flags[f]}"'
                )
            cut[f] = int(n) if n.is_integer() else n
    if "from" in cut and "to" in cut and cut["from"] >= cut["to"]:
        raise UsageError(f"--from {cut['from']} must come before --to {cut['to']}")

    kinds = [
        k
        for k, on in (
            ("--sheet", sheet and variants is None),
            ("--variants", variants is not None),
            ("--turntable", turntable),
        )
        if on
    ]
    if len(kinds) > 1:
        raise UsageError(f"{' and '.join(kinds)} make different pictures; ask for one at a time")
    if camera == "studio" and kinds:
        raise UsageError(f"--camera studio renders one view, not {kinds[0]}")
    if camera == "studio" and views:
        raise UsageError("--camera studio and --view both say where the camera is; give one")
    shot = flags.get("shot")
    if shot is not None:
        if not SHOT_NAME.fullmatch(shot) or shot in SHOT_WORDS:
            raise UsageError(f'--shot takes a shot\'s name, such as push-in, not "{shot}"')
        if kinds:
            raise UsageError(
                f"--shot and {kinds[0]} make different pictures; ask for one at a time"
            )
        if camera == "studio":
            raise UsageError("--camera studio and --shot both say where the camera is; give one")
        if len(views) > 1:
            raise UsageError("--shot renders from one --view at a time")
        if movie and flags.get("at") is not None:
            raise UsageError(
                "--at is one frame of the shot; for part of its video, give --from and --to"
            )

    # As JSON.stringify sends it: the unset ones left out.
    opts: dict[str, Any] = {"views": views}
    for k, v in (
        ("variant", variant),
        ("variants", variants),
        ("sheet", sheet),
        ("turntable", turntable),
    ):
        if v is not None:
            opts[k] = v
    opts["camera"] = camera
    if shot is not None:
        opts["shot"] = shot
    if movie:
        opts["video" if flags.get("video") else "gif"] = True
        opts |= cut
        if flags.get("draft"):
            opts["draft"] = True
    if flags.get("at") is not None:
        at = _js_number(flags["at"])
        if not math.isfinite(at):
            raise UsageError(f'--at must be a time in seconds, such as 12.5, not "{flags["at"]}"')
        opts["at"] = int(at) if at.is_integer() else at
    if flags.get("run") is not None:
        if flags.get("at") is None:
            raise UsageError("--run needs --at: the time in the run to render")
        if not RUN_ID.match(flags["run"]):
            raise UsageError(
                f'--run takes a run id such as 2026-12-07T04-31-05Z, not "{flags["run"]}"'
            )
        opts["run"] = flags["run"]
    if flags.get("lighting") is not None:
        if flags["lighting"] != "default":
            raise UsageError(
                f'--lighting takes "default" (a model\'s own lighting is used otherwise), not "{flags["lighting"]}"'
            )
        opts["lighting"] = "default"
    if fit is not None:
        opts["fit"] = fit
    if size is not None:
        opts["size"] = size
    if flags.get("annotate"):
        opts["annotate"] = annotate_options(flags["annotate"])
    opts |= {
        "background": background,
        "theme": theme,
        "clean": bool(flags.get("clean")),
        "unique": bool(flags.get("unique")),
    }
    return opts


def _shown(target: str) -> str:
    """The target as the timing line names it: a link whole, a file by its name."""
    return target if target.startswith("geumul:") else os.path.basename(target)


def _linked_target(line: dict[str, Any], flags: dict[str, Any], views: list[str]) -> str:
    """The link a message's line names, as render's target; refused with flags that place the camera
    another way, since the line says where it is."""
    if line.get("camera"):
        clash = [
            f
            for f, on in (
                ("--view", views),
                ("--camera", flags.get("camera")),
                ("--sheet", flags.get("sheet")),
                ("--variants", flags.get("variants")),
                ("--turntable", flags.get("turntable")),
                ("--shot", flags.get("shot")),
            )
            if on
        ]
        if clash:
            raise UsageError(
                f"the line says where the camera is, and so does {clash[0]}; give one of them"
            )
    r = line["ref"]
    return token(r["project"], asset=r["asset"], scene=r["scene"], v=r["v"], sha=r["sha"])


def _again(
    png: str, project: Path, flags: dict[str, Any], views: list[str], options: dict[str, Any]
) -> str:
    """`render <png>`: what a picture's receipt (#215) says it was made from, as render's target,
    with its camera, size and settings in ``options``; a flag given here wins over the receipt's,
    but not one that places the camera. The server lays the old picture beside the new one."""
    from geumul.render.receipt import read_file
    from geumul.scene.files import resolve_scene

    file = Path(png)
    if not file.is_file():
        raise UsageError(f"no such file {png}")
    r = read_file(file)
    if r is None:
        raise UsageError(
            f"{png} carries no receipt, so there's nothing to render it again from: "
            "Geumul didn't render it, or rendered it before pictures carried one"
        )
    if not r.get("camera"):
        said = f"; run its command again: {r['command']}" if r.get("command") else ""
        raise UsageError(
            f"{png} is several views in one picture, so it has no one camera to render again from{said}"
        )
    placed = [f for f, on in (("--view", views), ("--camera", flags.get("camera")), ("--sheet", flags.get("sheet")),
              ("--variants", flags.get("variants")), ("--turntable", flags.get("turntable")), ("--shot", flags.get("shot"))) if on]  # fmt: skip
    if placed:
        raise UsageError(
            f"the picture says where the camera was, and so does {placed[0]}; give one of them"
        )
    source = project / r["file"]
    target = str(source)
    if not source.is_file():
        # a scene's file can change format (.scene.json to .scene.usda); its name stays
        name = source.name.split(".scene.")[0] if ".scene." in source.name else None
        if r.get("kind") != "scene" or not name or not resolve_scene(project, name, Path.cwd()):
            raise UsageError(f"{png} was made from {r['file']}, which isn't in {project}")
        target = name
    options["beside"] = str(file.resolve())
    cam = r["camera"]
    options["look"] = {"position": cam["position"], "target": cam["target"], "fov": cam["fov"]}
    for key, flag in (
        ("theme", "theme"),
        ("background", "background"),
        ("size", "size"),
        ("lighting", "lighting"),
    ):
        if flags.get(flag) is None and r.get(key) is not None:
            options[key] = r[key]
    if r.get("clean"):
        options["clean"] = True
    if r.get("annotate") and not flags.get("annotate"):
        options["annotate"] = r["annotate"]
    if r.get("variant") and flags.get("variant") is None:
        options["variant"] = r["variant"]
    if r.get("shot") and r.get("at") is not None:
        options["shot"], options["at"] = r["shot"], r["at"]
    return target


def _pins(line: dict[str, Any] | None, png: str | None) -> list[dict[str, Any]]:
    """--annotate pins: the message's pins, in order (① first), each with its spot in the scene
    (metres, as the line's view) or null where the line doesn't say; given a picture, the pins its
    receipt drew."""
    if line:
        pins = line.get("pins") or []
        if not pins:
            raise UsageError("the message has no pins, so --annotate pins has nothing to draw")
    elif png:
        from geumul.render.receipt import read_file

        pins = ((read_file(Path(png)) or {}).get("annotate") or {}).get("pins") or []
        if not isinstance(pins, list) or not pins:
            raise UsageError(f"{png} was rendered without pins, so there are none to draw again")
    else:
        raise UsageError(
            "--annotate pins draws a message's pins: render the message's id or its ↳ geumul: line"
        )
    out: list[dict[str, Any]] = []
    for p in pins:
        point = p.get("point") if isinstance(p, dict) else None
        whole = isinstance(point, list) and len(point) == 3
        whole = whole and all(isinstance(n, int | float) for n in point or [])
        label = p.get("label") if isinstance(p, dict) else None
        out.append({"label": str(label or ""), "point": point if whole else None})
    return out


def _line_options(line: dict[str, Any]) -> dict[str, Any]:
    """The camera, clip and change a message's line names, as the render route takes them."""
    opts: dict[str, Any] = {}
    cam = line.get("camera")
    if cam:
        nums = [*cam["position"], *cam["target"], cam["fov"]]
        if len(cam["position"]) != 3 or len(cam["target"]) != 3 or any(n is None for n in nums):
            raise UsageError(
                "the line's view isn't whole (a ? or a missing number), so it can't be rendered from"
            )
        opts["look"] = {"position": cam["position"], "target": cam["target"], "fov": cam["fov"]}
    if line.get("clip") and line["ref"]["asset"]:
        opts["clip"] = line["clip"]
    if line.get("change") is not None:
        opts["seen"] = line["change"]
    shot = line.get("shot")
    if shot and line["ref"]["scene"] and shot.get("time") is not None:
        opts["shot"], opts["at"] = shot["name"], shot["time"]
    return opts


def _render_remote(
    ctx: typer.Context, target: str, options: dict[str, Any], started: float
) -> None:
    """Renders on the remote, then downloads the pictures into the folder this runs in."""
    assert remote.ACTIVE is not None
    c = remote.client()
    if (MODEL.search(target) and not is_scene_file(target)) or ROBOT.search(target):
        target = remote.upload_path(os.path.abspath(target), Path.cwd())
    body = c.render(target, options)
    here = [str(c.download(p, Path.cwd() / os.path.basename(p))) for p in body["paths"]]
    if ctx.obj.get("json"):
        ms = round((time.perf_counter() - started) * 1000)
        out_json({**body, "paths": here, "remote": [c.where(p) for p in body["paths"]], "ms": ms})
    else:
        for p in here:
            out(p)
    w, h = body["size"]
    timing("render", started, remote.ACTIVE.name, f"{w}x{h}", body["what"], _shown(target))
    for line in body.get("warnings") or []:
        warn(line)
    raise typer.Exit(OK)


@in_project(folder=True)
@emits_json()
def render(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None,
        help="The scene (its name or file), a model (.glb, .gltf, .stl, .obj, .fbx, .usd, .usdz), a robot (.urdf, .xml), or a geumul: link or the whole line under a message.",
    ),
    view: list[str] | None = typer.Option(
        None, "--view", help="front|back|left|right|top|iso|3/4|<az>,<el>; repeatable."
    ),
    fit: str | None = typer.Option(
        None, "--fit", help="How much of the frame the scene fills (0.85)."
    ),
    camera: str | None = typer.Option(
        None, "--camera", help="scene, or studio for the studio's current camera."
    ),
    size: str | None = typer.Option(None, "--size", help="WxH, or one number for a square."),
    background: str | None = typer.Option(None, "--background", help="transparent or #hex."),
    theme: str | None = typer.Option(None, "--theme", help="dark or light."),
    sheet: bool = typer.Option(
        False, "--sheet", help="Front, right, top and iso on one image [light+dark|light|dark]."
    ),
    variant: str | None = typer.Option(None, "--variant", help="Render one variant."),
    variants: bool = typer.Option(False, "--variants", help="A lineup of the variants [A,C]."),
    turntable: bool = typer.Option(False, "--turntable", help="Frames around the scene [24]."),
    swing: str | None = typer.Option(
        None, "--swing", help="With --turntable: swing this many degrees either side."
    ),
    gif: bool = typer.Option(False, "--gif", help="With --turntable or --shot: one GIF."),
    video: bool = typer.Option(
        False,
        "--video",
        help="With --turntable or --shot: one MP4. A shot's is added as a version.",
    ),
    from_: str | None = typer.Option(
        None, "--from", help="With --shot … --video: start this many seconds into the shot."
    ),
    to: str | None = typer.Option(
        None, "--to", help="With --shot … --video: stop this many seconds into the shot."
    ),
    draft: bool = typer.Option(False, "--draft", help="With --shot … --video: half size."),
    thread: str | None = THREAD_OPTION,
    note_: str | None = typer.Option(
        None, "--note", help='A shot video\'s version note. Default: "Rendered at change 14".'
    ),
    shot: str | None = typer.Option(
        None,
        "--shot",
        help="A shot (`geumul shot <scene>`): its keys on one sheet; with --at, one frame.",
    ),
    at: str | None = typer.Option(
        None,
        "--at",
        help="Render a scene at this time in a run, in seconds; with --shot, the shot's time.",
    ),
    run: str | None = typer.Option(
        None, "--run", help="With --at: the run (`geumul runs <scene>`); the newest by default."
    ),
    lighting: str | None = typer.Option(
        None,
        "--lighting",
        help="default: light a model by the default, not its own lighting (`geumul lighting`).",
    ),
    clean: bool = typer.Option(False, "--clean", help="No grid, triad, scale bar or caption."),
    annotate: list[str] | None = typer.Option(
        None,
        "--annotate",
        help="dims[=things], names, checks, pins: drawn onto the picture; repeatable.",
    ),
    unique: bool = typer.Option(
        False, "--unique", help="A timestamp in the file name, so nothing is overwritten."
    ),
    port: str | None = typer.Option(None, "--port", hidden=True, help="The geumul server's port."),
    project: Path | None = None,
) -> None:
    """Render a scene or model to a PNG.

    Prints the PNG's path. Given a message's id, or the context block it carries
    (or an older message's ↳ geumul:… line), renders what it names from its view:
    a model at the linked version, posed at the clip and time it gives.
    """
    started = time.perf_counter()
    positional = list(args or [])
    flags: dict[str, Any] = {
        "fit": fit, "camera": camera, "size": size, "background": background, "theme": theme,
        "variant": variant, "swing": swing, "gif": gif, "video": video, "clean": clean, "unique": unique,
        "at": at, "run": run, "lighting": lighting, "shot": shot,
        "from": from_, "to": to, "draft": draft, "annotate": annotate,
    }  # fmt: skip
    for flag, on in (("--sheet", sheet), ("--variants", variants), ("--turntable", turntable)):
        if not on:
            continue
        value = cli_options.optional_value(flag, OPTIONAL[flag])
        if value is not None and value in positional:
            positional.remove(value)
        flags[flag[2:]] = value if value is not None else True
    if not positional:
        raise UsageError(f"render needs a scene or a model.\n{RENDER_USAGE}")
    line = read_link(" ".join(positional))
    if line:
        positional = [_linked_target(line, flags, view or [])]
    if len(positional) > 1:
        raise UsageError(f'render takes one scene or model, got "{positional[1]}" as well')
    target = positional[0]
    options = render_options(flags, view or [])
    root = project
    png = target if not line and target.lower().endswith(".png") else None
    if not line and target.lower().endswith(".png"):
        if remote.ACTIVE:
            raise UsageError("render <png> renders on this machine, not on a remote")
        assert project is not None
        target = _again(target, project, flags, view or [], options)
    if line:
        options |= _line_options(line)
        from geumul.linked import locate

        assert project is not None
        root = locate(line, project).root or project
    if (options.get("annotate") or {}).get("pins") is True:
        options["annotate"]["pins"] = _pins(line, png)
    if root is not None:
        from geumul import cli_options as raw
        from geumul.render.receipt import command_text

        # for the picture's receipt: the command as typed, paths from the project's folder
        options["command"] = command_text(raw.RAW_ARGV, Path.cwd(), root)
    movie = bool(options.get("shot") and (options.get("video") or options.get("gif")))
    if movie:
        assert root is not None
        if made_in := thread_arg(thread):
            options["thread"] = made_in
        if note_:
            options["note"] = note_
        options["by"] = _who(root)
    elif thread or note_:
        raise UsageError(
            f"--{'thread' if thread else 'note'} is for a shot's video, which is added as a version"
        )
    if remote.ACTIVE:
        _render_remote(ctx, target, options, started)
    assert project is not None

    server = choose_server(port_from(port), studio=options["camera"] == "studio")
    ask = {"root": str(root), "target": target, "cwd": os.getcwd(), "options": options}
    try:
        if movie:
            # each frame as it's drawn: "frame 12/96 · 0.08 s a frame"
            ask["progress"] = True
            status, body = call_lines(server.port, "/api/render", ask, _progress())
        else:
            status, body = call(server.port, "/api/render", ask)
    except OSError as e:
        if server.note:
            note(server.note)
        raise GeumulError(
            f"the geumul server on port {server.port} stopped answering: {e}"
        ) from None
    if status != 200:
        if server.note:
            note(server.note)
        if status == 404:
            raise GeumulError(
                f"the geumul server on port {server.port} is older than `geumul render`; stop it and run this again"
            )
        lines = body.get("errors") or [body.get("error") or f"the server answered {status}"]
        if status >= 500:
            raise GeumulError("\n".join(lines))
        raise ScenesProblems(lines)
    cold = server.started or bool(body.get("cold"))
    if ctx.obj.get("json"):
        ms = round((time.perf_counter() - started) * 1000)
        out_json({**body, "cold": cold, "serverStarted": server.started, "ms": ms})
    else:
        for p in body["paths"]:
            out(p)
    w, h = body["size"]
    timing(
        "render",
        started,
        "cold" if cold else "warm",
        "preview",
        f"{w}x{h}",
        body["what"],
        _shown(target),
    )
    if added := body.get("added"):
        words = {"same": "the same as", "version": "a new version of", "added": "added as"}
        said = words.get(added["result"], added["result"])
        sys.stderr.write(f"  {said} {added['path']} (v{added['v']})\n")
    if server.note:
        note(server.note)
    for line in body.get("warnings") or []:
        warn(line)
    raise typer.Exit(OK)


def _progress() -> Any:
    """Says how far a shot's video has got, on stderr: over itself at a terminal; else a line
    every few seconds, and the last."""
    last = [0.0]
    tty = sys.stderr.isatty()

    def heard(line: dict[str, Any]) -> None:
        i, n, ms = line.get("frame"), line.get("of"), line.get("ms")
        if not isinstance(i, int) or not isinstance(n, int) or not isinstance(ms, int | float):
            return
        words = f"frame {i}/{n} · {ms / 1000:.2f} s a frame"
        if tty:
            sys.stderr.write(f"\r{words}" + ("\n" if i == n else ""))
            sys.stderr.flush()
        elif i == n or time.perf_counter() - last[0] >= 3:
            last[0] = time.perf_counter()
            sys.stderr.write(words + "\n")

    return heard
