#!/usr/bin/env python3
"""Generate the Peel It extension icons (16/32/48/128 PNG).

The mark, per the approved concept sheet: a dark rounded-square tile
carrying an amber square outline whose top-right corner is folded
(filled triangle) — a surface being peeled back.

Drawn at 8x supersampling and downscaled with LANCZOS so the small
sizes stay crisp. Output: public/icons/icon-<size>.png
"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZES = [16, 32, 48, 128]
SS = 8  # supersampling factor

TILE_TOP = (46, 46, 54)
TILE_BOTTOM = (28, 28, 33)
AMBER = (255, 205, 80, 255)


def draw_icon(size: int) -> Image.Image:
    s = size * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Dark tile with a subtle vertical gradient.
    tile = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    td = ImageDraw.Draw(tile)
    for y in range(s):
        t = y / max(s - 1, 1)
        col = tuple(
            round(TILE_TOP[i] + (TILE_BOTTOM[i] - TILE_TOP[i]) * t)
            for i in range(3)
        ) + (255,)
        td.line([(0, y), (s, y)], fill=col)
    mask = Image.new("L", (s, s), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, s - 1, s - 1], radius=0.24 * s, fill=255)
    img.paste(tile, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # Amber square outline, inset — the surface.
    inset = 0.27 * s
    x0, y0, x1, y1 = inset, inset, s - inset, s - inset
    w = max(2, round(0.055 * s))
    d.rounded_rectangle([x0, y0, x1, y1], radius=0.05 * s,
                        outline=AMBER, width=w)

    # The fold: filled triangle at the top-right corner.
    f = 0.20 * s
    d.polygon([(x1 - f, y0), (x1, y0), (x1, y0 + f)], fill=AMBER)

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "public" / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        path = out_dir / f"icon-{size}.png"
        draw_icon(size).save(path)
        print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    main()
