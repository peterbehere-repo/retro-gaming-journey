#!/usr/bin/env python3
"""Assemble a SNES journey-map page from the matching Master System page.

Every journey page is a self-contained document: the world, all per-game art and
the achievement picks are inlined, and the page runs the same pan/zoom/route code.
Rather than maintain a second copy of that logic, this clones the SMS page of the
*same genre* — which already carries the right subtitle, legend and tier copy —
and swaps only the data: title, achievement platform key, world, games, picks.

Points are supplied in route order; the trail is drawn in array order, so the
order of tools/snes-<genre>-points.json IS the route.

    python3 tools/build-snes-map.py action
"""
import base64, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / ".harvest" / "snes-art"
GENRES = {"action": "Action", "adventure": "Adventure", "rpg": "RPG",
          "puzzle": "Puzzle", "adventure-games": "Adventure Games"}
PLATFORM = "SNES"
SYS = "SNES"


def normT(s):
    """Byte-for-byte the page's normT, so PICK_TEXT keys always hit."""
    s = str(s or "").lower()
    s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
    s = s.replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", " ", s).replace(" ", " ")
    s = re.sub(r"\b(the|a|an)\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", normT(s)).strip("-")


def data_uri(path):
    mime = "image/webp" if path.suffix == ".webp" else "image/png"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def splice(src, marker, value):
    """Replace `const <marker> = {....};` with value, brace-balanced."""
    i = src.index(marker)
    j = src.index("{", i)
    depth, k = 0, j
    while True:
        if src[k] == "{":
            depth += 1
        elif src[k] == "}":
            depth -= 1
            if depth == 0:
                break
        k += 1
    return src[:j] + value + src[k + 1:]


def build(genre):
    label = GENRES[genre]
    # The SMS page for the same genre already carries the right copy, so it is the template.
    template = ROOT / f"journey-map-sms-{'vn' if genre == 'adventure-games' else genre}.html"
    if not template.exists():
        raise SystemExit(f"no template {template.name}")
    src = template.read_text(encoding="utf-8")
    points = json.loads((ROOT / "tools" / f"snes-{genre}-points.json").read_text())

    games, picks = [], {}
    for p in points:
        m = json.loads((ART / f"{slug(p['name'])}.json").read_text())
        if "error" in m:
            raise SystemExit(f"{p['name']}: {m['error']}")
        g = {"name": p["name"], "x": p["x"], "y": p["y"], "stars": 0, "sys": SYS,
             "img": None,
             "box": data_uri(ART / f"{slug(p['name'])}-box.webp") if (ART / f"{slug(p['name'])}-box.webp").exists() else None,
             "snap": data_uri(ART / f"{slug(p['name'])}-snap.webp") if (ART / f"{slug(p['name'])}-snap.webp").exists() else None}
        games.append(g)
        picks[normT(p["name"])] = [{"t": x["title"], "d": x["desc"]} for x in m["picks"]]

    world = ROOT / "assets" / "worlds" / f"snes-{genre}.png"
    data = {"world": data_uri(world), "games": games}

    out = splice(src, "const DATA", json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    out = splice(out, "const PICK_TEXT", json.dumps(picks, ensure_ascii=False, separators=(",", ":")))
    out = out.replace('["sms|"+RA_KEY', f'["{PLATFORM.lower()}|"+RA_KEY')
    out = out.replace('"rgj-ach-v1")["sms|"', f'"rgj-ach-v1")["{PLATFORM.lower()}|"')
    out = re.sub(r"<title>[^<]*</title>", f"<title>Journey Map - {PLATFORM} {label}</title>", out, count=1)

    dest = ROOT / f"journey-map-snes-{genre}.html"
    dest.write_text(out, encoding="utf-8")
    print(f"{dest.name}: {len(games)} points, {len(picks)} pick sets, "
          f"{dest.stat().st_size/1e6:.1f} MB")
    for g in games:
        if not g["box"] and not g["snap"]:
            print("  WARNING no art:", g["name"])

    # a rebuild replaces the page: put the music wiring (tools/tune-picks/snes-<genre>.json) back
    if (ROOT / "tools" / "tune-picks" / f"snes-{genre}.json").exists():
        import subprocess
        subprocess.run([sys.executable, str(ROOT / "tools" / "add-map-music.py"), f"snes-{genre}"], check=True)


if __name__ == "__main__":
    for g in (sys.argv[1:] or ["action"]):
        build(g)
