"""Turn build.py's renders into the README banners and turntable GIFs.

Backgrounds are composited here rather than in Blender, because a colour the
camera sees goes through Blender's view transform and comes out off by a few
points. Needs Pillow. See make.sh for the order.

    python3 compose.py <render dir> <out dir>
"""

import sys
from pathlib import Path

from PIL import Image

LIGHT = (255, 255, 255)
DARK = (13, 17, 23)  # GitHub's dark canvas


def on(im, bg):
    b = Image.new("RGBA", im.size, bg + (255,))
    b.alpha_composite(im)
    return b.convert("RGB")


def banner(src, bg, out, w=1280, h=640, fill=0.8):
    im = Image.open(src).convert("RGBA")
    im = im.crop(im.getbbox())
    s = fill * h / im.height
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    c = Image.new("RGBA", (w, h), bg + (255,))
    c.alpha_composite(im, ((w - im.width) // 2, (h - im.height) // 2))
    c.convert("RGB").save(out)


def gif(frames, bg, out, pad=16):
    fr = [Image.open(f).convert("RGBA") for f in frames]
    boxes = [f.getbbox() for f in fr]
    box = (min(b[0] for b in boxes) - pad, min(b[1] for b in boxes) - pad,
           max(b[2] for b in boxes) + pad, max(b[3] for b in boxes) + pad)
    q = [on(f.crop(box), bg).quantize(colors=128, method=Image.Quantize.MEDIANCUT) for f in fr]
    q[0].save(out, save_all=True, append_images=q[1:], duration=200, loop=0, optimize=True)


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    banner(src / "hero.png", LIGHT, out / "geumul-banner-light.png")
    banner(src / "hero-light-ink.png", DARK, out / "geumul-banner-dark.png")
    gif(sorted(src.glob("tt-[0-9]*.png")), LIGHT, out / "geumul-logo-turntable.gif")
    gif(sorted(src.glob("ttd-[0-9]*.png")), DARK, out / "geumul-logo-turntable-dark.gif")


main()
