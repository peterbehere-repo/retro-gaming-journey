#!/usr/bin/env python3
"""Slice every sheet in Dioramas/sheets and bake each console once.

The generating side is a hand-run of nine titles at a time; this is the mechanical half:
`grp<N>.png` holds group N of tools/sheets.json, in reading order, and each entry names its
console (a sheet can straddle two). Groups already sliced are still re-sliced — it is cheap
and idempotent — and `--only N` limits the run to one sheet.

    python3 tools/bake-sheets.py            # every sheet present
    python3 tools/bake-sheets.py --only 12  # just grp12.png
"""
import json, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHEETS = "/rool-drive/Retro Journey/Dioramas/sheets"
GROUPS = os.path.join(ROOT, "tools", "sheets.json")

ARCHIVE = ("sources are archived on the diorama-sources branch:\n"
           "  git fetch origin diorama-sources\n"
           "  git worktree add /tmp/diorama-src origin/diorama-sources\n"
           "then point SHEETS at /tmp/diorama-src/sheets, or copy that tree back.")


def main():
    if not os.path.isdir(SHEETS):
        print(f"{SHEETS} is not here — {ARCHIVE}")
        sys.exit(1)
    only = None
    if "--only" in sys.argv:
        only = int(sys.argv[sys.argv.index("--only") + 1])
    groups = json.load(open(GROUPS))
    done = []
    for i, g in enumerate(groups):
        if only is not None and i != only:
            continue
        path = os.path.join(SHEETS, f"grp{i:02d}.png")
        if not os.path.exists(path):
            continue
        names = [f"{plat}::{title}" for plat, _world, title in g]
        grid = "3x3" if len(names) > 4 else "2x2"
        cmd = [sys.executable, os.path.join(ROOT, "tools", "slice-diorama-sheet.py"),
               path, names[0].split("::")[0], "--grid", grid, *names]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode:
            print(f"grp{i:02d} FAILED: {r.stderr.strip()[:300]}")
            continue
        done.append(i)
        print(f"grp{i:02d} sliced  {len(names)} cells  {g[0][0]}")
    for plat in ["nes", "sms", "genesis", "tg16", "snes"]:
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "build-diorama-cards.py"), plat],
                           capture_output=True, text=True)
        tail = [l for l in r.stdout.splitlines() if "cases in the wing" in l]
        print(plat, tail[-1] if tail else "(no output)")
    print("sliced", len(done), "sheets")

if __name__ == "__main__":
    main()
