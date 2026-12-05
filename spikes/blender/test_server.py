"""Smoke test for the warm server. Plain Python, needs Blender.

    BLENDER=~/opt/blender-5.2.5-linux-x64/blender python3 test_server.py [model.glb]

Checks that one server process can take jobs back to back without one job's
scene leaking into the next, that a bad job is reported and leaves the server
up, and that every PNG written is a real PNG of the asked size.
"""

import os
import struct
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bench import start_server  # noqa: E402
from client import send  # noqa: E402


def png_info(path):
    with open(path, "rb") as f:
        head = f.read(26)
    assert head[:8] == b"\x89PNG\r\n\x1a\n", f"{path} is not a PNG"
    w, h = struct.unpack(">II", head[16:24])
    color_type = head[25]  # 2 = RGB, 6 = RGBA
    return w, h, color_type


def main():
    tmp = tempfile.mkdtemp()
    sock = os.path.join(tmp, "geumul.sock")
    glb = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else None
    proc, _ = start_server(sock)
    failures = []

    def check(name, cond, detail=""):
        print(("ok   " if cond else "FAIL ") + name + (f": {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    try:
        jobs = [("builtin:net", True), (glb, False), ("builtin:net", True)] if glb else \
               [("builtin:net", True), ("builtin:net", False)]
        stats = []
        for i, (model, transparent) in enumerate(jobs):
            out = os.path.join(tmp, f"job{i}.png")
            r = send(sock, {"model": model, "out": out, "engine": "workbench",
                            "size": 256, "transparent": transparent})
            check(f"job {i} ({model}) ok", r.get("ok"), r.get("error", ""))
            if r.get("ok"):
                w, h, ct = png_info(out)
                check(f"job {i} is 256x256", (w, h) == (256, 256), f"{w}x{h}")
                check(f"job {i} alpha matches transparent={transparent}",
                      ct == (6 if transparent else 2), f"color type {ct}")
            stats.append(send(sock, {"op": "stats"}))

        # The same scene rendered before and after another model must hold the
        # same data; more means the job in between leaked into it.
        check("no state leaks between jobs", stats[0] == stats[-1], f"{stats[0]} vs {stats[-1]}")
        check("server alive after jobs", send(sock, {"op": "ping"}).get("ok"))

        r = send(sock, {"model": os.path.join(tmp, "missing.glb"), "out": os.path.join(tmp, "x.png")})
        check("missing model reports an error", r.get("ok") is False and "error" in r)
        check("server alive after a bad job", send(sock, {"op": "ping"}).get("ok"))

        out = os.path.join(tmp, "after-error.png")
        r = send(sock, {"model": "builtin:net", "out": out, "size": 128})
        check("job after a bad job ok", r.get("ok"), r.get("error", ""))

        send(sock, {"op": "quit"})
        proc.wait(timeout=30)
        check("server exits on quit", proc.returncode == 0, f"code {proc.returncode}")
        check("socket removed on quit", not os.path.exists(sock))
    finally:
        if proc.poll() is None:
            proc.kill()
    print(f"\n{len(failures)} failed" if failures else "\nall passed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
