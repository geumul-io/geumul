# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul render`'s side of the work that needs no browser: views, the
options it sends the server (as JSON.stringify would), and the usage errors.
The pictures themselves are parity's (parity/cases.py, the render part)."""

from __future__ import annotations

from typing import Any

import pytest

from geumul.commands.render import render_options
from geumul.exceptions import UsageError
from geumul.render.jobs import (
    Loaded,
    RenderInputError,
    Target,
    file_label,
    movie_note,
    parse_view,
    shot_range,
    view_label,
)


def test_views() -> None:
    assert parse_view("3/4") == "iso"
    assert parse_view(" Front ") == "front"
    assert parse_view("30,-10") == [30, -10]
    assert parse_view("12.5, 45") == [12.5, 45]
    assert view_label([12.5, 45]) == "12.5,45"
    assert file_label([30, -10]) == "az30el-10"
    with pytest.raises(ValueError, match="elevation 90 is out of range"):
        parse_view("0,90")
    with pytest.raises(ValueError, match="isn't a view"):
        parse_view("sideways")


def opts(**flags: Any) -> dict[str, Any]:
    return render_options(flags, flags.pop("views", []) if "views" in flags else [])


def test_the_options_as_the_server_gets_them() -> None:
    assert opts() == {
        "views": [],
        "camera": "scene",
        "background": "theme",
        "theme": "dark",
        "clean": False,
        "unique": False,
    }
    o = opts(views=["iso", "0,20"], size="400x300", fit="0.5", clean=True)
    assert (o["views"], o["size"], o["fit"], o["clean"]) == (
        ["iso", [0, 20]],
        [400, 300],
        0.5,
        True,
    )
    assert opts(size="240")["size"] == [240, 240]
    assert opts(sheet=True)["sheet"] == ["light", "dark"]
    assert opts(sheet="dark")["sheet"] == ["dark"]
    assert opts(variants=True)["variants"] == []
    assert opts(variants="A,C")["variants"] == ["A", "C"]
    assert opts(turntable=True)["turntable"] == {"frames": 24, "gif": False}
    assert opts(turntable=True, video=True)["turntable"] == {
        "frames": 24,
        "gif": False,
        "video": True,
    }
    assert opts(turntable="8", swing="35", gif=True)["turntable"] == {
        "frames": 8,
        "swing": 35,
        "gif": True,
    }
    assert opts(shot="push-in")["shot"] == "push-in"
    assert (opts(shot="push-in", at="2.5")["shot"], opts(shot="push-in", at="2.5")["at"]) == (
        "push-in",
        2.5,
    )
    # a shot's video: cut, and half size
    assert {
        k: v
        for k, v in opts(
            shot="push-in", video=True, **{"from": "1", "to": "2.5"}, draft=True
        ).items()
        if k in ("shot", "video", "from", "to", "draft")
    } == {"shot": "push-in", "video": True, "from": 1, "to": 2.5, "draft": True}
    assert opts(shot="push-in", gif=True)["gif"] is True
    # Keys in renderOptions' order, the unset ones left out.
    assert list(opts(variant="B", fit="1", size="64")) == [
        "views", "variant", "camera", "fit", "size", "background", "theme", "clean", "unique",
    ]  # fmt: skip


@pytest.mark.parametrize(
    ("flags", "message"),
    [
        ({"fit": "0"}, '--fit must be more than 0 and at most 1, not "0"'),
        ({"fit": "x"}, '--fit must be more than 0 and at most 1, not "x"'),
        ({"size": "8x8"}, "--size must be WxH or one number, 16 to 8192 pixels"),
        (
            {"background": "red"},
            '--background must be transparent or a color such as #ffffff, not "red"',
        ),
        ({"theme": "sepia"}, '--theme must be dark or light, not "sepia"'),
        ({"camera": "drone"}, '--camera must be scene or studio, not "drone"'),
        ({"sheet": "dim"}, '--sheet takes light, dark or light+dark, not "dim"'),
        (
            {"variant": "A", "variants": True},
            "--variant renders one variant and --variants a lineup",
        ),
        ({"turntable": "1"}, '--turntable takes 2 to 360 frames, not "1"'),
        ({"swing": "20"}, "--swing needs --turntable"),
        ({"gif": True}, "--gif needs --turntable"),
        ({"video": True}, "--video needs --turntable or --shot"),
        ({"shot": "x", "video": True, "gif": True}, "--gif or --video, not both"),
        ({"shot": "x", "video": True, "at": "1"}, "--at is one frame of the shot"),
        ({"shot": "x", "draft": True}, "--draft is for a shot's video"),
        ({"from": "1"}, "--from is for a shot's video"),
        ({"shot": "x", "video": True, "to": "-1"}, "--to must be a time in the shot in seconds"),
        ({"shot": "x", "video": True, "from": "3", "to": "1"}, "--from 3 must come before --to 1"),
        ({"turntable": True, "gif": True, "video": True}, "--gif or --video, not both"),
        ({"sheet": True, "turntable": True}, "--sheet and --turntable make different pictures"),
        ({"camera": "studio", "sheet": True}, "--camera studio renders one view, not --sheet"),
        (
            {"camera": "studio", "views": ["iso"]},
            "--camera studio and --view both say where the camera is",
        ),
        ({"views": ["0,95"]}, "--view elevation 95 is out of range"),
        ({"shot": "add"}, '--shot takes a shot\'s name, such as push-in, not "add"'),
        ({"shot": "a b"}, '--shot takes a shot\'s name, such as push-in, not "a b"'),
        ({"shot": "x", "sheet": True}, "--shot and --sheet make different pictures"),
        ({"shot": "x", "turntable": True}, "--shot and --turntable make different pictures"),
        ({"shot": "x", "camera": "studio"}, "--camera studio and --shot both say"),
        ({"shot": "x", "views": ["front", "top"]}, "--shot renders from one --view at a time"),
    ],
)
def test_what_render_refuses(flags: dict[str, Any], message: str) -> None:
    with pytest.raises(UsageError) as e:
        opts(**flags)
    assert message in str(e.value)


def test_render_needs_a_target(project: Any, geumul: Any) -> None:
    code, _out, err = geumul("render")
    assert code == 2
    assert err.startswith("[geumul] error: render needs a scene or a model.")
    code, _out, err = geumul("render", "a", "b")
    assert (code, err.strip()) == (
        2,
        '[geumul] error: render takes one scene or model, got "b" as well',
    )


def test_a_shots_range_and_its_versions_note(tmp_path: Any) -> None:
    shot = {"duration": 8, "fps": 24, "tracks": {}}
    assert shot_range(shot, {}) == (0, 8, 8)
    assert shot_range(shot, {"from": 1, "to": 3}) == (1, 3, 8)
    with pytest.raises(
        RenderInputError, match="--to 9 is past the end of the shot, which is 8 s long"
    ):
        shot_range(shot, {"to": 9})
    with pytest.raises(RenderInputError, match="--from 8 must come before --to 8"):
        shot_range(shot, {"from": 8})

    ref = type("Ref", (), {"name": "arm"})()
    target = Target("scene", tmp_path, "shop", ref=ref)  # type: ignore[arg-type]
    base = Loaded("arm", "arm.scene.json", {"shots": {"push-in": shot}}, None, {}, "k", [])
    # the change a message's line saw, when it names one; the range when cut; draft when half size
    assert movie_note(target, base, "push-in", {"seen": 14}) == "Rendered at change 14"
    assert (
        movie_note(target, base, "push-in", {"seen": 14, "from": 1, "to": 3, "draft": True})
        == "Rendered at change 14 · 1 to 3 s of 8 s · draft, half size"
    )


def test_annotate_takes_dims_and_names() -> None:
    from geumul.commands.render import annotate_options

    assert annotate_options(["dims"]) == {"dims": []}
    assert annotate_options(["names,dims"]) == {"names": True, "dims": []}
    assert annotate_options(["dims=table-1,chair-A01", "names"]) == {
        "dims": ["table-1", "chair-A01"],
        "names": True,
    }
    # a group's name, spaces and all
    assert annotate_options(["dims=Seating / Left"]) == {"dims": ["Seating / Left"]}
    assert annotate_options(["checks,names"]) == {"checks": True, "names": True}
    assert annotate_options(["pins"]) == {"pins": True}
    with pytest.raises(
        UsageError, match='--annotate takes dims, names, checks or pins .* not "arrows"'
    ):
        annotate_options(["arrows"])
    with pytest.raises(UsageError, match='--annotate checks takes no things, not "checks=x"'):
        annotate_options(["checks=x"])
    with pytest.raises(UsageError, match='--annotate names takes no things, not "names=x"'):
        annotate_options(["names=x"])
    assert opts(annotate=["dims=stage"])["annotate"] == {"dims": ["stage"]}


def test_annotate_checks_draws_each_thing_a_failing_check_found() -> None:
    from geumul.render.jobs import checks_found

    tested = {
        "checks": [
            {"name": "sizes", "ok": True, "says": "fine", "found": []},
            {
                "name": "overlapping",
                "ok": False,
                "says": "ball and ring overlap … and 1 more",
                "found": [
                    {"a": "ball", "b": "ring", "at": [1, 2, 3], "says": "ball and ring overlap"},
                    {"a": "ring", "b": "block", "at": [4, 5, 6], "says": "ring and block overlap"},
                ],
            },
            {"name": "chairs", "ok": False, "says": "3 match 4 (exactly)", "objects": [], "at": []},
            {"name": "aisle", "ok": None, "says": "couldn't run", "found": []},
        ]
    }
    assert checks_found(tested) == [
        {
            "check": "overlapping",
            "says": "ball and ring overlap",
            "of": ["ball", "ring"],
            "at": [1, 2, 3],
        },
        {
            "check": "overlapping",
            "says": "ring and block overlap",
            "of": ["ring", "block"],
            "at": [4, 5, 6],
        },
        # a failure with no place: drawn in the picture's corner
        {"check": "chairs", "says": "3 match 4 (exactly)", "of": [], "at": None},
    ]


def test_annotate_pins_are_the_messages_own(tmp_path: Any) -> None:
    from geumul.commands.render import _pins

    line = {"pins": [{"label": "top rail", "point": [0.4, 0.8, 0]}, {"label": "leg"}]}
    assert _pins(line, None) == [
        {"label": "top rail", "point": [0.4, 0.8, 0]},
        # the line didn't say where: listed, not drawn
        {"label": "leg", "point": None},
    ]
    with pytest.raises(UsageError, match="the message has no pins"):
        _pins({"pins": []}, None)
    with pytest.raises(UsageError, match="render the message's id"):
        _pins(None, None)
    with pytest.raises(UsageError, match="was rendered without pins"):
        _pins(None, str(tmp_path / "old.png"))


def test_the_strip_names_the_scenes_camera_not_the_studios(tmp_path: Any) -> None:
    """`render <scene>` from the scene's own camera (camera.at) captions it as that."""
    import asyncio
    import base64
    import json
    import struct
    import zlib

    from geumul.render.jobs import render as render_jobs
    from geumul.scene.files import SceneRef

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(b"\x00\x00\x00\x00")) + chunk(b"IEND", b"")
    jobs: list[dict[str, Any]] = []

    class Page:
        async def render(self, job: dict[str, Any]) -> dict[str, Any]:
            jobs.append(job)
            return {"png": base64.b64encode(png).decode()}

    class Engine:
        async def run(self, work: Any) -> tuple[Any, bool, float]:
            return await work(Page()), False, 0.0

    (tmp_path / "scenes").mkdir()
    file = tmp_path / "scenes" / "hall.scene.json"
    scene = {"geumul": 1, "camera": {"at": [4, 2, 4]}, "objects": {}}
    file.write_text(json.dumps(scene))
    target = Target("scene", tmp_path, "p", ref=SceneRef("hall", file, "scenes/hall.scene.json"))
    out = asyncio.run(render_jobs(Engine(), target, {"clean": True}))  # type: ignore[arg-type]
    assert [j["viewName"] for j in jobs] == ["the scene's camera"]
    assert out["what"] == "the scene's camera"
    # a picture render exports carries geumul's mark, a clean one too
    assert [j["mark"] for j in jobs] == [True]
    # unless it's asked to go without, as `npm run samples` asks for its stills (GEUMUL_RENDER_NO_MARK)
    asyncio.run(render_jobs(Engine(), target, {"clean": True, "mark": False}))  # type: ignore[arg-type]
    assert [j["mark"] for j in jobs] == [True, False]


def test_the_servers_thumbnails_go_without_the_mark() -> None:
    """The Library's 256 px pictures stay plain: only what render exports has the mark."""
    from geumul.render.jobs import _thumb_job

    job = _thumb_job("k", {"camera": {"fov": 30}, "units": "m"}, "models/a.glb", "/a.glb", 256)
    assert "mark" not in job
