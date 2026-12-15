"""Time cold and warm renders for each engine and mode. Plain Python.

    BLENDER=~/opt/blender-5.2.5-linux-x64/blender python3 bench.py model.glb outdir [--repeat 3]
    BLENDER=... python3 bench.py builtin:net outdir --transparent

Cold: a fresh `blender -b` per render, timed from spawn to exit.
Warm: one server.py process; the first job and the median of the later ones,
timed from send to reply on the client side.
Writes outdir/results.json and prints a markdown table.
"""

import argparse
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from client import send  # noqa: E402

BLENDER = os.path.expanduser(os.environ.get("BLENDER", "blender"))
BASE = [BLENDER, "-b", "--factory-startup", "-noaudio"]
CASES = [(e, m) for m in ("still", "sheet") for e in ("workbench", "eevee", "cycles")]
SIZE = {"still": 1024, "sheet": 512}  # sheet: 8 tiles of 512px -> one 2048x1024 PNG
SAMPLES = 16


TRANSPARENT = False


def job(model, out, engine, mode):
    return {"model": model, "out": out, "engine": engine, "mode": mode,
            "size": SIZE[mode], "samples": SAMPLES, "transparent": TRANSPARENT}


def cold(model, outdir, engine, mode):
    out = os.path.join(outdir, f"cold-{engine}-{mode}.png")
    j = job(model, out, engine, mode)
    cmd = BASE + ["--python", os.path.join(HERE, "render.py"), "--", model, out,
                  "--engine", engine, "--mode", mode, "--size", str(j["size"]),
                  "--samples", str(SAMPLES)] + (["--transparent"] if TRANSPARENT else [])
    t0 = time.perf_counter()
    p = subprocess.run(cmd, capture_output=True, text=True)
    wall = time.perf_counter() - t0
    line = next((l for l in p.stdout.splitlines() if l.startswith("GEUMUL ")), None)
    if p.returncode or not line:
        return {"ok": False, "error": (p.stderr or p.stdout)[-800:]}
    inner = json.loads(line[7:])
    return {"ok": True, "wall_ms": round(wall * 1000), "ms": inner["ms"], "out": out}


def start_server(sock):
    t0 = time.perf_counter()
    proc = subprocess.Popen(BASE + ["--python", os.path.join(HERE, "server.py"), "--", sock],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in proc.stdout:
        if line.startswith("GEUMUL ready"):
            return proc, round((time.perf_counter() - t0) * 1000)
    raise RuntimeError("server exited before it was ready")


def warm(sock, model, outdir, engine, mode, repeat):
    runs = []
    for i in range(repeat):
        out = os.path.join(outdir, f"warm-{engine}-{mode}-{i}.png")
        t0 = time.perf_counter()
        r = send(sock, job(model, out, engine, mode))
        r["wall_ms"] = round((time.perf_counter() - t0) * 1000)
        runs.append(r)
        if not r["ok"]:
            break
    return runs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("model")
    ap.add_argument("outdir")
    ap.add_argument("--repeat", type=int, default=3)
    ap.add_argument("--transparent", action="store_true")
    a = ap.parse_args()
    global TRANSPARENT
    TRANSPARENT = a.transparent
    model = a.model if a.model.startswith("builtin:") else os.path.abspath(a.model)
    outdir = os.path.abspath(a.outdir)
    os.makedirs(outdir, exist_ok=True)

    results = {"blender": BLENDER, "model": model, "samples": SAMPLES,
               "transparent": TRANSPARENT, "cases": {}}
    t0 = time.perf_counter()
    subprocess.run(BASE + ["--python-expr", "pass"], capture_output=True, check=True)
    results["bare_startup_ms"] = round((time.perf_counter() - t0) * 1000)
    for engine, mode in CASES:
        print(f"cold {engine} {mode}...", file=sys.stderr, flush=True)
        results["cases"][f"{engine}/{mode}"] = {"cold": cold(model, outdir, engine, mode)}

    sock = os.path.join(tempfile.mkdtemp(), "geumul.sock")
    proc, startup = start_server(sock)
    results["server_startup_ms"] = startup
    try:
        for engine, mode in CASES:
            print(f"warm {engine} {mode}...", file=sys.stderr, flush=True)
            results["cases"][f"{engine}/{mode}"]["warm"] = warm(sock, model, outdir, engine, mode, a.repeat)
        send(sock, {"op": "quit"})
    finally:
        proc.wait(timeout=30)

    with open(os.path.join(outdir, "results.json"), "w") as f:
        json.dump(results, f, indent=2)
    print(table(results))


def table(results):
    rows = ["| engine | mode | cold (spawn→exit) | warm 1st job | warm later (median) | render share of warm |",
            "|---|---|---:|---:|---:|---:|"]
    for key, c in results["cases"].items():
        engine, mode = key.split("/")
        cold_s = f"{c['cold']['wall_ms'] / 1000:.2f} s" if c["cold"]["ok"] else "FAIL"
        w = c.get("warm", [])
        if not w or not w[0]["ok"]:
            rows.append(f"| {engine} | {mode} | {cold_s} | FAIL | FAIL | |")
            continue
        later = [r for r in w[1:] if r["ok"]]
        med = statistics.median(r["wall_ms"] for r in later) if later else None
        share = (statistics.median(r["ms"]["render"] / r["ms"]["total"] for r in later) if later else None)
        rows.append(f"| {engine} | {mode} | {cold_s} | {w[0]['wall_ms'] / 1000:.2f} s | "
                    f"{med / 1000:.2f} s | {share:.0%} |" if med else
                    f"| {engine} | {mode} | {cold_s} | {w[0]['wall_ms'] / 1000:.2f} s | n/a | |")
    rows.append(f"\nBlender start and exit with no work: {results['bare_startup_ms'] / 1000:.2f} s. "
                f"Server startup (spawn → ready): {results['server_startup_ms'] / 1000:.2f} s")
    return "\n".join(rows)


if __name__ == "__main__":
    main()
