#!/usr/bin/env python3
"""Slice a 2x2 diorama sheet into four named source images.

Generating four dioramas in one image costs a cut of generating them one at
a time, so the remaining art is produced as 2x2 sheets: four separate isometric
blocks on a single flat checkerboard, one per quadrant.

This script cuts the sheet into quadrants and files each one as a normal source
image, so tools/build-diorama-cards.py needs no changes at all:

    Dioramas/<platform>/<Game> Diorama.png

Each quadrant is cropped with a margin of the sheet's own checkerboard gutter,
because the baker keys the checkerboard out by flood-filling from the image
border and reading the two background tones off that border. If a quadrant's
edge is art rather than checker (a block that fills its cell), the crop is
padded with a synthetic checkerboard built from the sheet's own two tones
instead, so the baker always sees a clean frame.

Usage:
    slice-diorama-sheet.py SHEET.png <platform> "Game One" "Game Two" \\
                                            "Game Three" "Game Four"

Quadrants are read in reading order: top-left, top-right, bottom-left,
bottom-right — the order the sheet prompt lists them in.
"""
from PIL import Image
import numpy as np, os, sys, json

SRC = "/rool-drive/Retro Journey/Dioramas"
ORDER = [("top-left", 0, 0), ("top-right", 1, 0),
         ("bottom-left", 0, 1), ("bottom-right", 1, 1)]
MARGIN = 40        # how much gutter to keep around each quadrant
TOL = 34           # how close to a checker tone still counts as background


def sheet_tones(im):
    """The sheet's two checkerboard tones, read off its four corners."""
    a = np.asarray(im.convert("RGB")).astype(np.int16)
    h, w, _ = a.shape
    box = 40
    px = np.concatenate([a[:box, :box].reshape(-1, 3), a[:box, -box:].reshape(-1, 3),
                         a[-box:, :box].reshape(-1, 3), a[-box:, -box:].reshape(-1, 3)])
    cols, counts = np.unique(px, axis=0, return_counts=True)
    tones = []
    for i in np.argsort(-counts):
        c = cols[i]
        if all(np.linalg.norm(c - t) > 18 for t in tones):
            tones.append(c)
        if len(tones) == 2:
            break
    if len(tones) == 1:                        # a cell where one tone dominates
        tones.append(np.clip(tones[0] + np.array([40, 45, 55]), 0, 255))
    return tones


def border_is_checker(im, tone, tol=TOL):
    a = np.asarray(im.convert("RGB")).astype(np.int16)
    ring = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    near = np.minimum.reduce([np.linalg.norm(ring - t, axis=1) for t in tone])
    return float((near < tol).mean())


def checker_frame(size, tones, square=64):
    """A synthetic two-tone checkerboard of `size` (w,h)."""
    w, h = size
    a = np.zeros((h, w, 3), np.uint8)
    for y in range(0, h, square):
        for x in range(0, w, square):
            a[y:y + square, x:x + square] = tones[((x // square) + (y // square)) % 2]
    return Image.fromarray(a)


def main():
    sheet, platform, names = sys.argv[1], sys.argv[2], sys.argv[3:]
    # A grid wider than 2x2 is allowed: `--grid 3x3` reads nine names in reading order.
    cols = rows = 2
    if names and names[0] == "--grid":
        cols, rows = (int(x) for x in names[1].lower().split("x"))
        names = names[2:]
    # A tail group is short: the last sheet of the shelf holds seven, drawn on a 3x3 sheet with
    # two cells left empty. Names are read in reading order and the spare cells are ignored.
    if not 1 <= len(names) <= cols * rows:
        sys.exit(f"need at most {cols * rows} game names, in reading order")
    im = Image.open(sheet).convert("RGB")
    W, H = im.size
    cw, ch = W // cols, H // rows
    ORDER = [(f"r{r+1}c{c+1}", c, r) for r in range(rows) for c in range(cols)]
    tones = sheet_tones(im)
    os.makedirs(os.path.join(SRC, platform), exist_ok=True)
    report = []
    # A tighter grid leaves less gutter between cells, so the margin has to shrink with it: at 40px
    # on a 3x3 sheet the crop reaches into the neighbouring block and the baker keeps the fragment
    # as a stray shard at the top of the card.
    margin = min(MARGIN, max(6, cw // 24))
    for (label, cx, cy), name in zip(ORDER, names):
        # A sheet can straddle consoles (the tail of one world and the head of another), so a name
        # may carry its own console: "genesis::Sonic the Hedgehog 2".
        cellplat = platform
        if "::" in name:
            cellplat, name = name.split("::", 1)
        outdir = os.path.join(SRC, cellplat)
        os.makedirs(outdir, exist_ok=True)
        x0, y0 = max(0, cx * cw - margin), max(0, cy * ch - margin)
        x1, y1 = min(W, (cx + 1) * cw + margin), min(H, (cy + 1) * ch + margin)
        cell = im.crop((x0, y0, x1, y1))
        score = border_is_checker(cell, tones)
        if score < 0.92:                        # art reaches the edge: reframe
            pad = checker_frame((cell.width + 96, cell.height + 96), tones)
            pad.paste(cell, (48, 48))
            cell = pad
            score = border_is_checker(cell, tones)
        # square it up: the baker composites into a square card and a wide or
        # tall cell would shrink the block inside it
        if cell.width != cell.height:
            side = max(cell.width, cell.height)
            sq = checker_frame((side, side), tones)
            sq.paste(cell, ((side - cell.width) // 2, (side - cell.height) // 2))
            cell = sq
        path = os.path.join(outdir, f"{name} Diorama.png")
        cell.save(path)
        report.append({"game": name, "cell": label, "size": cell.size,
                       "border_checker": round(score, 3), "path": path})
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
