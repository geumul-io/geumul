"""Send one job to a running server.py. Plain Python, no Blender needed.

    python3 client.py /tmp/geumul.sock '{"model": "a.glb", "out": "a.png", "engine": "cycles"}'
"""

import json
import socket
import sys


def send(sock_path, req, timeout=600):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        s.connect(sock_path)
        with s.makefile("rwb") as f:
            f.write((json.dumps(req) + "\n").encode())
            f.flush()
            return json.loads(f.readline())


if __name__ == "__main__":
    print(json.dumps(send(sys.argv[1], json.loads(sys.argv[2]))))
