"""A warm Blender: one process that stays up and renders jobs sent over a
Unix socket, the way shotkit keeps a browser daemon. Spike code.

    blender -b --factory-startup --python server.py -- /tmp/geumul.sock

Protocol: one JSON object per line in, one JSON object per line out.

    {"model": "a.glb", "out": "a.png", "engine": "cycles", "mode": "still", "size": 1024}
    -> {"ok": true, "out": "/abs/a.png", "ms": {"reset": .., "import": .., "setup": .., "render": .., "total": ..}}
    -> {"ok": false, "error": "..."}

{"op": "ping"} and {"op": "stats"} answer without rendering; {"op": "quit"} stops the server. bpy is not thread-safe, so jobs run one at a
time on Blender's main thread; this loop *is* the main thread.
"""

import json
import os
import socket
import sys
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import render  # noqa: E402

JOB_KEYS = {"model", "out", "engine", "mode", "size", "samples", "transparent"}


def handle(line):
    req = json.loads(line)
    if req.get("op") == "quit":
        return {"ok": True, "quit": True}
    if req.get("op") == "ping":
        return {"ok": True}
    if req.get("op") == "stats":  # what the scene holds now, to check jobs don't leak
        import bpy
        d = bpy.data
        return {"ok": True, "objects": len(d.objects), "meshes": len(d.meshes),
                "materials": len(d.materials), "images": len(d.images)}
    job = {k: v for k, v in req.items() if k in JOB_KEYS}
    return {"ok": True, **render.render_job(**job)}


def serve(path):
    if os.path.exists(path):
        os.remove(path)
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    srv.listen(8)
    print(f"GEUMUL ready {path}", flush=True)
    while True:
        conn, _ = srv.accept()
        with conn, conn.makefile("rwb") as f:
            for raw in f:
                try:
                    resp = handle(raw)
                except Exception as e:  # keep the server alive; report the job's error
                    resp = {"ok": False, "error": f"{type(e).__name__}: {e}",
                            "trace": traceback.format_exc(limit=3)}
                f.write((json.dumps(resp) + "\n").encode())
                f.flush()
                if resp.get("quit"):
                    srv.close()
                    os.remove(path)
                    return


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    t0 = time.perf_counter()
    serve(argv[0] if argv else "/tmp/geumul.sock")
    print(f"GEUMUL stopped after {time.perf_counter() - t0:.1f}s", flush=True)
