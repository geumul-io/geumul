# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul find --get: a Poly Haven model brought in as one GLB, its license and source in
the file, added and normalized. A made-up Poly Haven; nothing reaches the network."""

from __future__ import annotations

import hashlib
import io
import json
import urllib.error
from pathlib import Path

import pytest

from geumul.scene.gltf import read_gltf
from geumul.scene.gltf_scale import read_doc
from geumul.sources import polyhaven

REPO = Path(__file__).resolve().parents[2]
ID = "plastic_chair_01"
BASE = "https://dl.polyhaven.org/file/ph-assets/Models"


def model() -> dict[str, bytes]:
    """chair.glb as Poly Haven gives a model: a .gltf, its .bin and a texture, 10 cm low."""
    doc, bin_ = read_doc(REPO / "parity/project/models/chair.glb")
    doc["buffers"] = [{"uri": f"{ID}.bin", "byteLength": len(bin_ or b"")}]
    doc["nodes"].append(
        {"name": "Root", "translation": [0, -0.1, 0], "children": list(doc["scenes"][0]["nodes"])}
    )
    doc["scenes"][0]["nodes"] = [len(doc["nodes"]) - 1]
    doc["images"] = [{"uri": f"textures/{ID}_diff_1k.png"}]
    doc["textures"] = [{"source": 0}]
    return {
        f"{BASE}/gltf/1k/{ID}/{ID}_1k.gltf": json.dumps(doc).encode(),
        f"{BASE}/gltf/4k/{ID}/{ID}.bin": bin_ or b"",
        f"{BASE}/jpg/1k/{ID}/{ID}_diff_1k.png": (REPO / "parity/inputs/checker.png").read_bytes(),
    }


@pytest.fixture
def poly(monkeypatch: pytest.MonkeyPatch) -> dict[str, bytes]:
    served = model()
    urls = list(served)
    files = {"gltf": {"1k": {"gltf": {
        "url": urls[0], "md5": hashlib.md5(served[urls[0]]).hexdigest(),
        "include": {
            f"{ID}.bin": {"url": urls[1], "md5": hashlib.md5(served[urls[1]]).hexdigest()},
            f"textures/{ID}_diff_1k.png": {"url": urls[2], "md5": hashlib.md5(served[urls[2]]).hexdigest()},
        },
    }}}}  # fmt: skip
    listing = {
        ID: {
            "name": "Plastic Chair 01",
            "tags": ["chair", "plastic"],
            "authors": {"K. Maker": "All"},
        }
    }
    served[polyhaven.LIST_URL] = json.dumps(listing).encode()
    served[polyhaven.FILES_URL.format(id=ID)] = json.dumps(files).encode()

    def get(url: str) -> bytes:
        if url not in served:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, io.BytesIO())  # type: ignore[arg-type]
        return served[url]

    monkeypatch.setattr(polyhaven, "_get", get)
    return served


def test_get_brings_a_model_in_as_one_glb_with_its_source(project: Path, geumul, poly) -> None:
    code, out, err = geumul("find", "--get", f"polyhaven:{ID}")
    assert code == 0, err
    got = json.loads(out)
    assert got["got"] == {
        "source": "polyhaven",
        "id": ID,
        "path": f"models/{ID}.glb",
        "file": str(project / f"models/{ID}.glb"),
    }
    assert [(a["v"], a["path"], a["result"]) for a in got["assets"]] == [
        (1, f"models/{ID}.glb", "added"),
        (2, f"models/{ID}.glb", "version"),
    ]
    assert "its origin moved to its bottom center (+0, +100, +0 mm)" in err
    assert f"`geumul add models/{ID}.glb --normalize --front -z` turns it" in err
    glb = project / f"models/{ID}.glb"
    doc, bin_ = read_doc(glb)
    # one file: the bin and the texture inside it
    assert len(doc["buffers"]) == 1 and "uri" not in doc["buffers"][0]
    assert doc["images"] == [{"bufferView": len(doc["bufferViews"]) - 1, "mimeType": "image/png"}]
    view = doc["bufferViews"][-1]
    assert bin_[view["byteOffset"] : view["byteOffset"] + 8] == b"\x89PNG\r\n\x1a\n"
    # where it came from, in the file
    assert doc["asset"]["copyright"] == (
        f"CC0 1.0 Universal (public domain) by K. Maker, from Poly Haven: https://polyhaven.com/a/{ID}"
    )
    assert doc["asset"]["extras"]["geumul"]["source"]["license"] == "CC0-1.0"
    # and in its metadata; standing on the floor
    code, out, _ = geumul("--json", "meta", f"models/{ID}.glb")
    meta = json.loads(out)["meta"]
    assert (
        meta["license"] == "CC0-1.0"
        and meta["author"] == "K. Maker"
        and meta["category"] == "chair"
    )
    assert read_gltf(glb)["min"][1] == pytest.approx(0, abs=1e-6)


def test_get_does_not_write_over_a_model_unless_told(project: Path, geumul, poly) -> None:
    assert geumul("find", "--get", f"polyhaven:{ID}")[0] == 0
    code, _, err = geumul("find", "--get", f"polyhaven:{ID}")
    assert code == 2 and "is there already; --force makes this its new version" in err
    code, out, err = geumul("find", "--get", f"polyhaven:{ID}", "--force")
    assert code == 0, err


def test_a_download_that_is_not_whole_leaves_nothing(project: Path, geumul, poly) -> None:
    poly[next(u for u in poly if u.endswith(".bin"))] = b"cut short"
    code, _, err = geumul("find", "--get", f"polyhaven:{ID}")
    assert code == 2 and "didn't download whole" in err
    assert not (project / "models").exists()


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (["find", "--get", "sketchfab:abc"], "as --online names it"),
        (["find", "--get", "polyhaven:nope"], "Poly Haven has no model nope"),
        (["find", "--get", f"polyhaven:{ID}", "--res", "8k"], "give 1k, 2k or 4k"),
        (["find", "chair", "--get", f"polyhaven:{ID}"], "without words"),
        (["find", "--get", f"polyhaven:{ID}", "--res", "2k"], f"no glTF of {ID} at 2k; it has 1k"),
    ],
)
def test_get_refuses(project: Path, geumul, poly, argv: list[str], says: str) -> None:
    code, _, err = geumul(*argv)
    assert code == 2
    assert says in err
