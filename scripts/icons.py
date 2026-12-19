#!/usr/bin/env python3
"""Draw the icons an installed copy of the site uses, from the page's own mark.

    python3 scripts/icons.py     rewrite src/icons/*.png

The mark is the favicon in src/template.html, and nothing else is read. The PNG
files are committed and the build only copies them: how MuPDF smooths an edge may
differ between its versions, and the build has to give the same bytes everywhere.
Run this again only when the mark changes.
"""
from pathlib import Path
import re
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / 'src' / 'icons'
BOX = 32  # the side of the mark's own drawing area
# name: (pixels, share of the square the mark fills, cut to the mark's rounded corners)
#   icon-*: the mark as the browser tab shows it, with clear corners.
#   icon-maskable-512: a full square for launchers that cut their own shape; the mark stays
#     inside the middle four fifths, which every such shape keeps.
#   apple-touch-icon: a full square with no clear pixels, which iOS rounds itself.
SIZES = {
    'icon-192.png': (192, 1, True),
    'icon-512.png': (512, 1, True),
    'icon-maskable-512.png': (512, 0.72, False),
    'apple-touch-icon.png': (180, 1, False),
}


def mark(root=ROOT):
    """The favicon's SVG text, as src/template.html carries it."""
    page = (root / 'src' / 'template.html').read_text(encoding='utf-8')
    return unquote(re.search(r'<link rel="icon" href="data:image/svg\+xml,([^"]+)">', page).group(1))


def square(svg, share):
    """The mark on a square of its own background colour, drawn at `share` of the full size."""
    opening, background, shapes = re.fullmatch(r"(<svg[^>]*>)(<rect[^>]*fill='([^']+)'[^>]*/>)(.*)</svg>", svg).group(1, 3, 4)
    middle = BOX / 2
    return (f"{opening}<rect width='{BOX}' height='{BOX}' fill='{background}'/>"
            f"<g transform='translate({middle} {middle}) scale({share}) translate(-{middle} -{middle})'>{shapes}</g></svg>")


def draw(svg, pixels, clear):
    """One PNG of the drawing, `pixels` wide; `clear` keeps what the drawing leaves empty see-through."""
    import pymupdf  # needed only to draw, so the build, which copies the files, never loads it

    with pymupdf.open(stream=svg.encode(), filetype='svg') as document:
        scale = pixels / BOX
        return document[0].get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=clear).tobytes('png')


def render(root=ROOT):
    """{file name: PNG bytes} for every icon."""
    svg = mark(root)
    return {name: draw(svg if rounded else square(svg, share), pixels, rounded)
            for name, (pixels, share, rounded) in SIZES.items()}


def main():
    ICONS.mkdir(exist_ok=True)
    for name, image in render().items():
        (ICONS / name).write_bytes(image)
        print(f'Wrote {name}: {len(image):,} bytes')


if __name__ == '__main__':
    main()
