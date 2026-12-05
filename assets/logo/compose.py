"""Turn build.py's renders into the README banners and turntable GIFs.

The README banner is the 3D logo and the name over banner_bg.py's net. Its
type is IBM Plex Sans, read from the app's own @fontsource package, so run
`npm ci` first.

Backgrounds are composited here rather than in Blender, because a colour the
camera sees goes through Blender's view transform and comes out off by a few
points. Needs Pillow and fontTools (with brotli, for woff2). See make.sh for the order.

    python3 compose.py <render dir> <out dir>
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
PLEX = ROOT / "node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2"

LIGHT = (255, 255, 255)
DARK = (13, 17, 23)  # GitHub's dark canvas


def on(im, bg):
    b = Image.new("RGBA", im.size, bg + (255,))
    b.alpha_composite(im)
    return b.convert("RGB")


def gif(frames, bg, out, pad=16):
    fr = [Image.open(f).convert("RGBA") for f in frames]
    boxes = [f.getbbox() for f in fr]
    box = (min(b[0] for b in boxes) - pad, min(b[1] for b in boxes) - pad,
           max(b[2] for b in boxes) + pad, max(b[3] for b in boxes) + pad)
    q = [on(f.crop(box), bg).quantize(colors=128, method=Image.Quantize.MEDIANCUT) for f in fr]
    q[0].save(out, save_all=True, append_images=q[1:], duration=200, loop=0, optimize=True)


def plex(weight, size, tmp):
    """IBM Plex Sans at one weight, instanced from the variable woff2."""
    from fontTools.ttLib import TTFont
    from fontTools.varLib.instancer import instantiateVariableFont

    if not PLEX.exists():
        sys.exit(f"compose.py: {PLEX.relative_to(ROOT)} is missing; run npm ci")
    out = tmp / f"plex-{weight}.ttf"
    if not out.exists():
        f = TTFont(PLEX)
        f.flavor = None
        instantiateVariableFont(f, {"wght": weight}, inplace=True)
        f.save(out)
    return ImageFont.truetype(str(out), size)


def readme_banner(bg, logo, out, tmp, tagline="a 3D pipeline for coding agents"):
    """Mark on the left, name and tagline on the right, centred as a group."""
    c = Image.open(bg).convert("RGBA")
    W, H = c.size

    # a soft dark pool behind the group, so it lifts off the net
    scrim = Image.new("L", (W, H), 0)
    ImageDraw.Draw(scrim).ellipse((W * 0.2, H * 0.08, W * 0.8, H * 0.92), fill=215)
    scrim = scrim.filter(ImageFilter.GaussianBlur(H * 0.14))
    dark = Image.new("RGBA", (W, H), DARK + (255,))
    c = Image.composite(dark, c, scrim)

    mark = Image.open(logo).convert("RGBA")
    mark = mark.crop(mark.getbbox())
    mh = round(H * 0.62)
    mark = mark.resize((round(mark.width * mh / mark.height), mh), Image.LANCZOS)

    name_font = plex(600, round(H * 0.27), tmp)
    tag_font = plex(400, round(H * 0.068), tmp)
    d = ImageDraw.Draw(c)
    name = "geumul"
    nb = d.textbbox((0, 0), name, font=name_font)
    tb = d.textbbox((0, 0), tagline, font=tag_font)
    gap = round(H * 0.07)
    text_w = max(nb[2] - nb[0], tb[2] - tb[0])
    group_w = mark.width + gap + text_w
    x = (W - group_w) // 2

    # a faint glow of the patch colours under the mark
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    g = mark.copy()
    g.putalpha(g.getchannel("A").point(lambda a: a * 0.55))
    glow.alpha_composite(g, (x, (H - mh) // 2))
    glow = glow.filter(ImageFilter.GaussianBlur(H * 0.05))
    c.alpha_composite(glow)
    c.alpha_composite(mark, (x, (H - mh) // 2))

    tx = x + mark.width + gap
    name_h = nb[3] - nb[1]
    tag_h = tb[3] - tb[1]
    block = name_h + round(H * 0.07) + tag_h
    ny = (H - block) // 2 - nb[1]
    d.text((tx - nb[0], ny), name, font=name_font, fill=(240, 243, 246))
    d.text((tx - tb[0], ny + nb[1] + name_h + round(H * 0.07) - tb[1]), tagline, font=tag_font, fill=(150, 176, 226))
    c.convert("RGB").save(out)


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    readme_banner(src / "banner-bg.png", src / "hero-light-ink.png", out / "geumul-banner.png", src)
    gif(sorted(src.glob("tt-[0-9]*.png")), LIGHT, out / "geumul-logo-turntable.gif")
    gif(sorted(src.glob("ttd-[0-9]*.png")), DARK, out / "geumul-logo-turntable-dark.gif")


main()
