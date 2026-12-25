#!/usr/bin/env python3
"""Wire the Journey-map music into a map page (one tune per path point).

Adds the tune pill to the card, the music switch to the zoom bar, and the
playTune/stopTune code that plays a clip when a point opens and stops it when
the card closes. Idempotent: a map that already has the block is left alone.

    python3 tools/add-map-music.py snes-action            # uses tools/tune-picks/snes-action.json
    python3 tools/add-map-music.py snes-action path.html  # explicit page

The pick file holds {"clips": {slug: <make-tunes.py spec>}, "tunes": {normT(game): {file, title}}}.
Audio lives at assets/audio/<map-id>/ — the same <map-id> as the pick file.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

CSS = """
/* the tune pill on the card: names the track, tap to mute / unmute */
.pop-card .tune { display:inline-flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:.3rem;
                  max-width:100%; font:inherit; font-size:.7rem; line-height:1.3; padding:.28rem .7rem; margin:0 0 .5rem;
                  color:var(--gold); background:#0d1126; border:1px solid var(--gold); border-radius:999px; cursor:pointer; }
.pop-card .tune:hover { background:#1c2250; }
.pop-card .tune.off { color:var(--muted); border-color:#2a3057; }
.pop-card .tune .tunemuted { font-size:.62rem; letter-spacing:.04em; }
/* the note in the zoom bar: mutes the music without opening a card */
.zoombar button#sndbtn { min-width:0; padding:.3rem .55rem; }
.zoombar button#sndbtn[aria-pressed="false"] { color:var(--muted); border-color:#2a3057; text-decoration:line-through; }
"""

JS = """
/* ---- music: one notable tune per game, played when its path point is opened ----
   Each clip is 40 s cut from the start of the game's {rip} rip on Zophar's Domain
   (faded out); the files sit in {dir}. One Audio element is reused.
   Nothing plays on load — opening a card is the gesture the browser needs — and
   closing the card stops the tune. The sound switch (the pill on the card, or the
   ♪ in the zoom bar) is remembered per browser. */
const TUNE_DIR = "{dir}";
const TUNES = {{
{tunes}
}};
const SOUND_KEY = "rgj-map-sound";
let soundMem = null;
function soundOn(){{
  if(soundMem !== null) return soundMem;
  try{{ soundMem = localStorage.getItem(SOUND_KEY) !== "off"; }}catch(e){{ soundMem = true; }}
  return soundMem;
}}
const tuneEl = new Audio();
tuneEl.preload = "none";
let tuneFile = "", tuneGame = null;
function tuneFor(g){{ return g ? (TUNES[normT(g.name)] || null) : null; }}
function stopTune(){{
  if(!tuneEl.paused){{ try{{ tuneEl.pause(); }}catch(e){{}} }}
  try{{ tuneEl.currentTime = 0; }}catch(e){{}}
}}
function playTune(g){{
  tuneGame = g;
  const t = tuneFor(g);
  if(!t){{ stopTune(); return; }}                  // this point has no tune: leave no other one playing
  if(!soundOn()) return;
  if(tuneFile !== t.file){{ tuneFile = t.file; tuneEl.src = TUNE_DIR + t.file; }}
  else if(!tuneEl.paused) return;                // that tune is already playing
  try{{ const p = tuneEl.play(); if(p && p.catch) p.catch(()=>{{}}); }}catch(e){{}}
}}
function tuneHTML(g){{
  const t = tuneFor(g);
  if(!t) return "";
  const on = soundOn();
  return `<button type="button" class="tune${{on ? "" : " off"}}" id="tuneBtn" aria-pressed="${{on}}"`
    + ` title="${{on ? "Mute the music" : "Play the music"}}">&#9834; ${{esc(t.title)}}`
    + (on ? "" : ` <span class="tunemuted">muted</span>`) + `</button>`;
}}
function paintSound(){{
  const on = soundOn();
  const b = document.getElementById("tuneBtn");
  const t = tuneGame ? tuneFor(tuneGame) : null;
  if(b && t){{
    b.classList.toggle("off", !on);
    b.setAttribute("aria-pressed", String(on));
    b.title = on ? "Mute the music" : "Play the music";
    b.innerHTML = `&#9834; ${{esc(t.title)}}` + (on ? "" : ` <span class="tunemuted">muted</span>`);
  }}
  const s = document.getElementById("sndbtn");
  if(s){{ s.setAttribute("aria-pressed", String(on)); s.title = on ? "Mute the music" : "Play the music"; }}
}}
function setSound(on){{
  soundMem = on;
  try{{ localStorage.setItem(SOUND_KEY, on ? "on" : "off"); }}catch(e){{}}
  paintSound();
  if(on) playTune(tuneGame); else stopTune();
}}
"""


def js_block(tunes, tune_dir, rip="SPC"):
    rows = []
    for key, t in tunes.items():
        rows.append("  " + json.dumps(key) + ": {file:" + json.dumps(t["file"])
                    + ", title:" + json.dumps(t["title"], ensure_ascii=False) + "}")
    return JS.format(dir=tune_dir, rip=rip, tunes=",\n".join(rows))


def inject(path, tunes, tune_dir, rip="SPC"):
    html = path.read_text(encoding="utf-8")
    if "const TUNE_DIR" in html:
        print(path.name, "already has the music block — skipped")
        return False
    assert html.count("</style>") == 1, "style end"
    html = html.replace("</style>", CSS + "</style>", 1)
    zout = '<button id="zout" title="zoom out">&minus;</button>'
    assert html.count(zout) == 1, "zout"
    html = html.replace(zout, zout
                        + '<button id="sndbtn" title="Mute the music" aria-pressed="true">&#9834;</button>', 1)
    # tune pill under the "Path point N of M" line
    marker = '\n      <div class="pnum">'
    i = html.index(marker)
    j = html.index("</div>", i) + len("</div>")
    html = html[:j] + "\n      ${tuneHTML(g)}" + html[j:]
    # play on open
    assert html.count("\n    showPop();\n") == 1, "showPop call"
    html = html.replace("\n    showPop();\n", "\n    showPop();\n    playTune(g);\n", 1)
    # stop on close (every route through hidePop)
    old = 'if(was) pop.classList.remove("open");'
    assert html.count(old) == 1, "hidePop"
    html = html.replace(old, 'if(was){ pop.classList.remove("open"); stopTune(); }', 1)
    # the tune pill click, before the art toggle
    old = 'card.addEventListener("click", e=>{\n  const b = e.target.closest(".arttog button");'
    assert html.count(old) == 1, "card click"
    html = html.replace(old, 'card.addEventListener("click", e=>{\n'
                             '  const tb = e.target.closest(".tune");\n'
                             '  if(tb){ e.stopPropagation(); setSound(!soundOn()); return; }\n'
                             '  const b = e.target.closest(".arttog button");', 1)
    # sound button + initial paint, before the Escape handler
    old = 'document.addEventListener("keydown", e=>{ if(e.key==="Escape") hidePop(false); });'
    assert html.count(old) == 1, "keydown"
    html = html.replace(old, 'const sndBtn = document.getElementById("sndbtn");\n'
                             'if(sndBtn) sndBtn.addEventListener("click", e=>{ e.stopPropagation(); setSound(!soundOn()); });\n'
                             'paintSound();\n' + old, 1)
    # the block goes right before the pop click handler
    old = 'pop.addEventListener("click", ()=>hidePop(false));'
    assert html.count(old) == 1, "pop click"
    html = html.replace(old, js_block(tunes, tune_dir, rip) + "\n" + old, 1)
    path.write_text(html, encoding="utf-8")
    print(path.name, "music wired:", len(tunes), "tunes in", tune_dir)
    return True


def main():
    map_id = sys.argv[1]
    if len(sys.argv) > 2:
        path = Path(sys.argv[2])
    else:
        path = ROOT / f"journey-map-{map_id}.html"
    picks = json.loads((ROOT / "tools" / "tune-picks" / f"{map_id}.json").read_text())
    rip = {"nes": "NSF", "snes": "SPC", "genesis": "VGM", "sms": "VGM", "tg16": "HES"}[map_id.split("-")[0]]
    inject(path, picks["tunes"], f"assets/audio/{map_id}/", rip)


if __name__ == "__main__":
    main()
