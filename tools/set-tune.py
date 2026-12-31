#!/usr/bin/env python3
"""Add or replace one TUNES entry in a Journey map (HTML + tools/tune-picks json).

    python3 tools/set-tune.py <map-id> "<game name>" "<file.mp3>" "<track title>"

The key is normT(game name), exactly as the map's JS computes it from the
DATA games list. The clip itself must already sit in assets/audio/<map-id>/.
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

def normT(s):
    s = str(s or "").lower()
    s = re.sub(r'\([^)]*\)|\[[^\]]*\]', " ", s).replace("&", " and ")
    s = re.sub(r'[^a-z0-9]+', " ", s)
    s = re.sub(r'\b(the|a|an)\b', " ", s)
    return re.sub(r'\s+', " ", s).strip()

def main():
    map_id, game, file, title = sys.argv[1:5]
    key = normT(game)
    page = ROOT / f"journey-map-{map_id}.html"
    html = page.read_text(encoding="utf-8")
    row = "  " + json.dumps(key) + ": {file:" + json.dumps(file) + ", title:" + json.dumps(title, ensure_ascii=False) + "}"
    m = re.search(r'(const TUNES = \{\n)(.*?)(\n\};)', html, re.S)
    rows = [r for r in m.group(2).split(",\n") if r.strip()]
    rows = [r for r in rows if not r.strip().startswith(json.dumps(key) + ":")]
    # keep the alphabetical-ish order things were added in: append at the end
    rows.append(row)
    html = html[:m.start(2)] + ",\n".join(rows) + html[m.end(2):]
    page.write_text(html, encoding="utf-8")
    picks_path = ROOT / "tools" / "tune-picks" / f"{map_id}.json"
    picks = json.loads(picks_path.read_text())
    picks.setdefault("tunes", {})[key] = {"file": file, "title": title}
    picks_path.write_text(json.dumps(picks, indent=1, ensure_ascii=False) + "\n")
    print(f"{page.name}: {key} -> {file} ({title})")

if __name__ == "__main__":
    main()
