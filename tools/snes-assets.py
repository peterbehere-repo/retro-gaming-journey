#!/usr/bin/env python3
"""Fetch per-game art and achievement picks for the SNES journey maps.

Sources, both authoritative rather than scraped:
  * RetroAchievements Web API (console 3 = SNES/Super Famicom) for the three
    achievement tiers shown on each card.
  * libretro-thumbnails (No-Intro naming) for the box scan and in-game snap.

Every title is resolved against the RA SNES catalogue first, so a game that is
not a SNES release simply fails to resolve and never reaches a map.

Outputs, idempotent and cached so reruns cost nothing:
  .harvest/snes-art/<slug>-box.webp
  .harvest/snes-art/<slug>-snap.webp
  .harvest/snes-art/<slug>.json   {raId, raTitle, picks: [...]}
"""
import json, math, re, subprocess, sys, unicodedata, io
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".harvest"
OUT = CACHE / "snes-art"
UA = "Mozilla/5.0 (retro-gaming-journey bundle builder)"


def norm(s):
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
    s = s.replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    s = re.sub(r"\b(the|a|an)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", norm(s)).strip("-")


def api_key():
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith("RA_KEY="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("no RA_KEY in .env")


def api(path, key):
    body = subprocess.run(
        ["curl", "-s", "-m", "40", "-A", UA,
         f"https://retroachievements.org/API/{path}{'&' if '?' in path else '?'}y={key}"],
        capture_output=True, text=True).stdout.strip()
    return json.loads(body) if body[:1] in "{[" else None


def download(url, dest):
    subprocess.run(["curl", "-sL", "-m", "60", "-A", UA, "-o", str(dest), url], check=True)
    return dest.exists() and dest.stat().st_size > 2000


# --- libretro filename preference: retail USA/Europe > Japan > anything odd -----------
def file_score(name):
    s = 0
    for tag, val in (("(USA)", 100), ("(World)", 90), ("(Europe)", 80), ("(Australia)", 40), ("(Japan)", 35)):
        if tag in name:
            s += val
    for bad, pen in (("(Beta)", 60), ("(Proto)", 60), ("(Sample)", 60), ("(Virtual Console)", 25),
                     ("(Rev ", 4), ("[b", 60)):
        if bad in name:
            s -= pen
    return s - len(name) / 1000.0


def load_index():
    tree = json.loads((CACHE / "libretro-snes-tree.json").read_text())["tree"]
    boxes, snaps = {}, {}
    for t in tree:
        p = t["path"]
        if p.startswith("Named_Boxarts/"):
            boxes.setdefault(norm(p.split("/", 1)[1][:-4]), []).append(p.split("/", 1)[1])
        elif p.startswith("Named_Snaps/"):
            snaps.setdefault(norm(p.split("/", 1)[1][:-4]), []).append(p.split("/", 1)[1])
    return boxes, snaps


def pick_file(cands):
    return sorted(cands, key=file_score, reverse=True)[0] if cands else None


def ra_index():
    games = json.loads((CACHE / "api" / "gamelist-snes.json").read_text())
    out = {}
    for g in games:
        if g["Title"].startswith("~"):
            continue
        out.setdefault(norm(g["Title"]), []).append(g)
    return out


NUMERAL = re.compile(r"^(\d+|[ivx]+)(\b|$)")


def prefix_ok(k, kk):
    """May kk stand in for k? Only when the extra wording is not a sequel number.

    Prefix matching alone let 'lost vikings' answer for 'lost vikings 2', so the
    sequel silently inherited the original's achievements and box art. A suffix
    that begins with a digit or a roman numeral is a different game.
    """
    if not (kk.startswith(k) or k.startswith(kk)):
        return False
    longer, shorter = (k, kk) if len(k) > len(kk) else (kk, k)
    return not NUMERAL.match(longer[len(shorter):].strip())


def resolve(title, ra, boxes):
    """Exact, then prefix, then a near-spelling match (No-Intro writes
    'Monshou no Nazo' where RetroAchievements writes 'Monsho')."""
    import difflib
    k = norm(title)
    hits = ra.get(k)
    if not hits:
        near = [g for kk, v in ra.items() if prefix_ok(k, kk) for g in v]
        hits = near if len(near) == 1 else None
    cand = boxes.get(k) or [f for kk, v in boxes.items() if prefix_ok(k, kk) for f in v]
    if not cand:
        close = difflib.get_close_matches(k, list(boxes), n=1, cutoff=0.88)
        cand = boxes[close[0]] if close else []
    return (hits[0] if hits else None), pick_file(cand)


# --- tier selection, identical in spirit to harvest-ra-api.py -------------------------
def tier(rows):
    rows = [r for r in rows if r["points"] > 0 and r["ratio"] > 0]
    rows.sort(key=lambda r: (r["ratio"], r["points"], r["id"]))
    if not rows:
        return []
    if len(rows) <= 3:
        return [dict(r, tier=t) for r, t in zip(rows, ["easy", "intermediate", "advanced"])]
    easy, hard = rows[0], rows[-1]
    mid = math.sqrt(max(easy["ratio"], 1) * max(hard["ratio"], 1))
    middle = min(rows[1:-1], key=lambda r: abs(math.log(max(r["ratio"], 1)) - math.log(mid)))
    return [dict(easy, tier="easy"), dict(middle, tier="intermediate"), dict(hard, tier="advanced")]


def build(title, ra, boxes, snaps, key):
    s = slug(title)
    meta_f = OUT / f"{s}.json"
    if meta_f.exists():
        return json.loads(meta_f.read_text())
    g, box = resolve(title, ra, boxes)
    # A handful of authentic SNES adventures have no achievement set. They still earn a
    # point on the map — box art and a real title, honestly blank picks — rather than being
    # dropped or replaced by something from another genre.
    if not g and not box:
        return {"title": title, "error": "no achievement set and no box art"}
    if not g:
        meta = {"title": title, "raId": None, "raTitle": None, "achievements": 0, "picks": []}
        base = "https://raw.githubusercontent.com/libretro-thumbnails/Nintendo_-_Super_Nintendo_Entertainment_System/master"
        raw = OUT / f"{s}-box.raw"
        if download(f"{base}/Named_Boxarts/{box.replace(' ', '%20')}", raw):
            Image.open(raw).convert("RGB").save(OUT / f"{s}-box.webp", "WEBP", quality=86, method=5)
            raw.unlink(); meta["box"] = box
        meta_f.write_text(json.dumps(meta, indent=1))
        return meta
    snap = pick_file(snaps.get(norm(g["Title"])) or [])
    if not snap and box:
        # Fall back to the artwork set the box came from, so a game whose RA title
        # differs from the No-Intro name still gets its own snapshot, not a parent's.
        snap = pick_file(snaps.get(norm(box[:-4])) or [])
    ext = api(f"API_GetGameExtended.php?i={g['ID']}", key) or {}
    ach = [{"id": a["ID"], "title": a["Title"], "desc": a.get("Description", ""),
            "points": a.get("Points", 0), "ratio": a.get("TrueRatio", 0)}
           for a in (ext.get("Achievements") or {}).values()]
    meta = {"title": title, "raId": g["ID"], "raTitle": g["Title"],
            "achievements": g["NumAchievements"], "picks": tier(ach)}
    base = "https://raw.githubusercontent.com/libretro-thumbnails/Nintendo_-_Super_Nintendo_Entertainment_System/master"
    if box:
        raw = OUT / f"{s}-box.raw"
        if download(f"{base}/Named_Boxarts/{box.replace(' ', '%20')}", raw):
            Image.open(raw).convert("RGB").save(OUT / f"{s}-box.webp", "WEBP", quality=86, method=5)
            raw.unlink(); meta["box"] = box
    if snap:
        raw = OUT / f"{s}-snap.raw"
        if download(f"{base}/Named_Snaps/{snap.replace(' ', '%20')}", raw):
            Image.open(raw).convert("RGB").save(OUT / f"{s}-snap.webp", "WEBP", quality=82, method=5)
            raw.unlink(); meta["snap"] = snap
    meta_f.write_text(json.dumps(meta, indent=1))
    return meta


def main(argv):
    OUT.mkdir(parents=True, exist_ok=True)
    casts = json.loads((ROOT / "tools" / "snes-casts.json").read_text())
    genres = argv[1:] or list(casts)
    key = api_key()
    ra, boxes, snaps = ra_index(), *load_index()
    for genre in genres:
        for title in casts[genre]:
            m = build(title, ra, boxes, snaps, key)
            if "error" in m:
                flag = "FAIL"
            elif m.get("picks"):
                flag = "ok  "
            else:
                # Real game, real box art, no achievement set: a legitimate point.
                flag = "art "
            print(f"{flag} {genre:16} {title[:44]:44} {(m.get('raTitle') or '')[:32]:32} "
                  f"box={'Y' if m.get('box') else '-'} snap={'Y' if m.get('snap') else '-'} "
                  f"picks={len(m.get('picks', []))} {m.get('error', '')}")


if __name__ == "__main__":
    main(sys.argv)
