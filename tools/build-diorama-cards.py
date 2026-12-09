#!/usr/bin/env python3
"""Bake the dioramas into square 'glass case' cards, one folder per console.

The Achievements tab's Diorama Wing used to be twenty NES Action cases. It now
covers every world of every console on the shelf, so the art is filed by console:

    /rool-drive/Retro Journey/Dioramas/<platform>/<Game> Diorama.png
    /rool-drive/Retro Journey/Dioramas/<Game> Diorama.png      (legacy, = NES)

`<platform>` is one of nes, sms, genesis, tg16, snes. The legacy flat files are
still read as NES art, so nothing had to move.

The source art is isometric pixel work generated on a dark grey/navy checkerboard
(a few have a painted backdrop). The checker is baked into the pixels, not an
alpha channel, so this script:

  1. reads the board's two tones off the border,
  2. flood-fills from the edge through anything within tolerance of either tone
     (8-connected, with a few nibble passes for the noisy blocks),
  3. composites what is left over a dark card with a soft centre glow,
  4. fades the outer edge of the card back to its own colour, so any leftover
     checker or a hard rectangle edge disappears instead of framing the art.

Output: img/dioramas/<platform>/<slug>-420.webp (case) and -900.webp (stage),
plus img/dioramas/manifest.json — the list of what actually exists, which is what
the wing reads to decide which cases it can hang. Re-runnable; sources are never
modified. An "Alt" variant is only used when there is no plain one.
"""
from PIL import Image, ImageFilter, ImageDraw
import numpy as np, os, json, re, sys
from collections import deque

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = "/rool-drive/Retro Journey/Dioramas"
OUT = os.path.join(ROOT, "img", "dioramas")
BG = (11, 14, 23)
PLATFORMS = ["nes", "sms", "genesis", "tg16", "snes"]


def key_out(path, tol=32):
    im = Image.open(path).convert("RGB")
    a = np.asarray(im).astype(np.int16)
    h, w, _ = a.shape
    border = np.concatenate([a[:6].reshape(-1, 3), a[-6:].reshape(-1, 3),
                             a[:, :6].reshape(-1, 3), a[:, -6:].reshape(-1, 3)])
    cols, counts = np.unique(border, axis=0, return_counts=True)
    tones = []
    for i in np.argsort(-counts):
        c = cols[i]
        if all(np.linalg.norm(c - t) > 18 for t in tones):
            tones.append(c)
        if len(tones) == 2:
            break
    dist = np.minimum.reduce([np.linalg.norm(a - t, axis=2) for t in tones])
    bg = dist < tol

    seen = np.zeros((h, w), bool)
    dq = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg[y, x] and not seen[y, x]:
                seen[y, x] = True; dq.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg[y, x] and not seen[y, x]:
                seen[y, x] = True; dq.append((y, x))
    nbrs = ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1))
    while dq:
        y, x = dq.popleft()
        for dy, dx in nbrs:
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and not seen[ny, nx] and bg[ny, nx]:
                seen[ny, nx] = True; dq.append((ny, nx))
    for _ in range(4):                      # the checker is noisy: nibble the crumbs
        grow = seen.copy()
        grow[1:, :] |= seen[:-1, :]; grow[:-1, :] |= seen[1:, :]
        grow[:, 1:] |= seen[:, :-1]; grow[:, :-1] |= seen[:, 1:]
        add = (~seen) & grow & bg
        if not add.any():
            break
        seen |= add

    frac = float(seen.mean())
    if frac < 0.02:                         # painted background, nothing to cut
        return im
    alpha = np.where(seen, 0, 255).astype(np.uint8)
    img = Image.fromarray(np.dstack([np.asarray(im), alpha]), "RGBA")
    img.putalpha(img.getchannel("A").filter(ImageFilter.GaussianBlur(0.8)))
    bb = img.getchannel("A").getbbox()
    return img.crop(bb) if bb else img


def card(art, size, inset=0.045):
    bg = Image.new("RGB", (size, size), BG)
    glowmask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(glowmask).ellipse((-size * .25, size * .18, size * 1.25, size * 1.15), fill=255)
    glowmask = glowmask.filter(ImageFilter.GaussianBlur(size * .12))
    bg = Image.composite(Image.new("RGB", (size, size), (24, 30, 52)), bg, glowmask)

    box = int(size * (1 - 2 * inset))
    fit = art.copy()
    fit.thumbnail((box, box), Image.LANCZOS)
    bg.paste(fit, ((size - fit.width) // 2, (size - fit.height) // 2),
             fit if fit.mode == "RGBA" else None)

    # fade the outer edge back to plain card colour: hides leftover checker and
    # stops a painted rectangle reading as a hard frame.
    edge = Image.new("L", (size, size), 0)
    m = int(size * .085)
    ImageDraw.Draw(edge).rounded_rectangle((m, m, size - m, size - m), radius=int(size * .04), fill=255)
    edge = edge.filter(ImageFilter.GaussianBlur(size * .045))
    return Image.composite(bg, Image.new("RGB", (size, size), BG), edge)


def js_slug(title):
    """The web page's own slug (js/dioramas.js), so a file name can never disagree with it."""
    s = str(title).lower().replace("!!", "")
    s = re.sub(r"[!.]", "", s)
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def norm(st):
    return re.sub(r"[^a-z0-9]", "", str(st).lower())


# Legacy file names that do not spell their library title. Nothing else needs one: a file is
# matched to its title by comparing letters and digits only, so punctuation and case are free.
ALIAS = {
    "smb3": "Super Mario Bros. 3",
    "smb": "Super Mario Bros.",
    "zelda2": "Zelda II: The Adventure of Link",
}


def library_titles():
    """Every title on the shelf, read from the page's own data rather than a copy."""
    src = open(os.path.join(ROOT, "js", "data.js")).read()
    i = src.index("const GAME_LIBRARY = ")
    j = src.index("\n};", i)
    lib = json.loads(src[i + len("const GAME_LIBRARY = "):j + 2])
    out = set()
    for genres in lib.values():
        for titles in genres.values():
            out.update(titles or [])
    return out


def title_of(path):
    """'DuckTales Diorama.png' -> 'Duck Tales'; None if it names no game on the shelf."""
    stem = os.path.splitext(os.path.basename(path))[0]
    for junk in (" Diorama", " diorama", " Alt", " alt"):
        stem = stem.replace(junk, "")
    by_norm = {norm(t): t for t in library_titles()}
    return by_norm.get(norm(stem)) or ALIAS.get(norm(stem))


def slugify(path_or_title):
    """Slug for a source path (via its library title) or for a title already resolved."""
    title = title_of(path_or_title) if os.path.sep in str(path_or_title) else path_or_title
    return js_slug(title) if title else None


def sources():
    """{platform: {slug: path}} — platform folders first, legacy flat files as NES."""
    found = {p: {} for p in PLATFORMS}
    def add(platform, path):
        s = slugify(path)
        if not s:
            print(f"  ?? {os.path.basename(path)}: no title on the shelf matches it — skipped")
            return
        found[platform].setdefault(s, path)

    for p in PLATFORMS:
        d = os.path.join(SRC, p)
        if not os.path.isdir(d):
            continue
        for fn in sorted(os.listdir(d)):
            if fn.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
                add(p, os.path.join(d, fn))
    for fn in sorted(os.listdir(SRC)):
        path = os.path.join(SRC, fn)
        if os.path.isfile(path) and os.path.splitext(fn)[1].lower() in (".png", ".jpg", ".jpeg", ".webp"):
            add("nes", path)
    # A plain diorama beats an "Alt" one, whatever order the folder listed them in.
    for p, items in found.items():
        for s in list(items):
            if s.endswith("-alt"):
                items.setdefault(s[:-4], items[s])
                del items[s]
    return found


ARCHIVE = ("source art is archived on the diorama-sources branch:\n"
           "  git fetch origin diorama-sources\n"
           "  git worktree add /tmp/diorama-src origin/diorama-sources\n"
           "then copy it back to {src} to bake.")


def main():
    if not os.path.isdir(SRC):
        print(f"{SRC} is not here — " + ARCHIVE.format(src=SRC))
        sys.exit(1)
    only = sys.argv[1:] or None
    manifest = {}
    for platform, items in sources().items():
        if only and platform not in only:
            continue
        if not items:
            continue
        out = os.path.join(OUT, platform)
        os.makedirs(out, exist_ok=True)
        slugs = []
        for s, path in sorted(items.items()):
            try:
                art = key_out(path)
            except Exception as e:                      # a broken source must not stop the batch
                print(f"  !! {platform}/{s}: {e}")
                continue
            for px, q in ((420, 80), (900, 84)):
                card(art, px).save(os.path.join(out, f"{s}-{px}.webp"), "WEBP", quality=q, method=6)
            slugs.append(s)
            print(f"{platform:8s} {s:34s} {art.size}")
        manifest[platform] = slugs

    # Merge, so baking one console does not wipe the record of the others.
    mpath = os.path.join(OUT, "manifest.json")
    if only and os.path.exists(mpath):
        old = json.load(open(mpath))
        old.update(manifest)
        manifest = old
    json.dump({k: sorted(v) for k, v in sorted(manifest.items())}, open(mpath, "w"), indent=1)
    total = sum(len(v) for v in manifest.values())
    print(f"\n{total} cases in the wing: " + ", ".join(f"{k} {len(v)}" for k, v in sorted(manifest.items())))


if __name__ == "__main__":
    main()
