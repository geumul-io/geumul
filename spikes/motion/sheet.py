"""Lay the six passes out as one sheet, like the Rex breakdown's "The passes".

    uv run --with pillow --with fonttools --with brotli python3 sheet.py out/sheet out/passes.png [ms per frame]
"""

import io
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from PIL import Image, ImageDraw, ImageFont

NM = Path(__file__).resolve().parents[2] / "node_modules"


def font(path, size, wght=None):
    f = TTFont(path)
    f.flavor = None
    if wght and "fvar" in f:
        instantiateVariableFont(f, {"wght": wght}, inplace=True)
    b = io.BytesIO()
    f.save(b)
    b.seek(0)
    return ImageFont.truetype(b, size)


PASSES = [
    ("scene", "PASS 1", "Scene", "linear light · depth in alpha"),
    ("depth", "ALPHA", "Depth", "distance from the lens, around the focus"),
    ("coc", "FROM DEPTH", "Circle of confusion", "how wide each pixel's blur disc is"),
    ("dof", "PASS 2", "Depth of field", "a disc gathered on a golden-angle spiral, 96 taps"),
    ("bloom", "PASS 3–8", "Bloom", "per channel, ¼ size, blurred three times"),
    ("final", "PASS 9", "Final", "exposure, shoulder, vignette, sRGB, grain"),
]


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    ms = sys.argv[3] if len(sys.argv) > 3 else None
    sans = NM / "@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2"
    mono = NM / "@fontsource/geist-mono/files/geist-mono-latin-400-normal.woff2"
    f_title, f_head = font(sans, 30, 600), font(sans, 26, 600)
    f_small, f_mono = font(mono, 17), font(mono, 18)

    W, H = 1920 * 2, 1080 * 2
    tw, th, gap, top = 1240, 698, 24, 110
    left = (W - 3 * tw - 2 * gap) // 2
    s = Image.new("RGB", (W, H), (13, 13, 14))
    d = ImageDraw.Draw(s)
    d.text((left, 44), "geumul", font=f_title, fill=(240, 240, 240))
    d.text((left + 140, 52), "spike / motion  ·  The passes", font=f_mono, fill=(150, 150, 150))
    right = "a screenshot of the studio on a 3D display  ·  three.js, 1920 × 1080, 24 fps, CPU"
    if ms:
        right += f"  ·  {ms} ms a frame"
    rw = d.textlength(right, font=f_mono)
    d.text((W - left - rw, 52), right, font=f_mono, fill=(110, 110, 110))
    for i, (key, kicker, name, line) in enumerate(PASSES):
        x = left + (i % 3) * (tw + gap)
        y = top + (i // 3) * (th + gap)
        im = Image.open(src / f"pass-{key}.png").convert("RGB").resize((tw, th), Image.LANCZOS)
        mask = Image.new("L", (tw, th), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, tw - 1, th - 1), 14, fill=255)
        s.paste(im, (x, y), mask)
        dark = key not in ("depth",)
        ink = (235, 235, 235) if dark else (20, 20, 20)
        sub = (170, 170, 170) if dark else (60, 60, 60)
        # a soft scrim so the label reads over any pass
        sc = Image.new("RGBA", (tw, 150), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sc)
        for k in range(150):
            a = int(150 * (k / 150) ** 1.6) if dark else int(90 * (k / 150) ** 1.6)
            sd.line([(0, k), (tw, k)], fill=(0, 0, 0, a) if dark else (255, 255, 255, a))
        s.paste(sc, (x, y + th - 150), Image.composite(sc, Image.new("RGBA", sc.size), mask.crop((0, th - 150, tw, th))))
        d.text((x + 28, y + th - 110), kicker, font=f_small, fill=sub)
        d.text((x + 28, y + th - 86), name, font=f_head, fill=ink)
        d.text((x + 28, y + th - 46), line, font=f_small, fill=sub)
    s = s.crop((0, 0, W, top + 2 * th + gap + 40))
    s.save(out)


main()
