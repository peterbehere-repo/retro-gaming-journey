#!/usr/bin/env python3
"""Rebuild the Journey-map music clips (assets/audio/<map>/<slug>.mp3).

Each clip is 40 s cut from the start of one track on Zophar's Domain
(https://www.zophar.net/music), normalised to -16 LUFS with a 1.4 s fade out,
mono 44.1 kHz MP3 at 64 kbps (~320 KB). Tracks shorter than 30 s are one loop
pass, so they are looped up to 40 s (trailing silence trimmed first).

The map then needs a TUNES entry (key: normT(game name)) in its HTML:
journey-map.html holds the NES Action table and the playTune/stopTune code.

Usage:
  python3 tools/make-tunes.py                 # rebuild the NES Action clips
  python3 tools/make-tunes.py path/to/picks.json out_dir
picks.json: {"<slug>": {"url": "<mp3 url>", "title": "...", "album": "...",
                        "artist": "...", "trim": <seconds, optional>}}
"""
import json, os, subprocess, sys, tempfile, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# Zophar's Domain MP3 url per game — the track played when the point opens.
NES_ACTION = {
  "contra":            {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/contra/2%20-%20Jungle%20%20Hangar%20%28Stages%201%20%207%29.mp3", "title": "Jungle & Hangar (Stages 1 & 7)", "album": "Contra", "artist": "Konami"},
  "ikari-warriors":    {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/ikari-warriors/1%20-%20Track%201.mp3", "title": "Theme of Ikari (area theme)", "album": "Ikari Warriors", "artist": "SNK"},
  "super-mario-bros-3":{"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/super-mario-bros-3/9%20-%20Track%209.mp3", "title": "Overworld 1", "album": "Super Mario Bros. 3", "artist": "Koji Kondo"},
  "strider":           {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/strider/1%20-%20Strider%20Hiryu%20Opening%20Theme.mp3", "title": "Strider Hiryu Opening Theme", "album": "Strider", "artist": "Capcom"},
  "mega-man-2":        {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/mega-man-2/18%20-%20Dr.%20Wily%27s%20Castle.mp3", "title": "Dr. Wily's Castle", "album": "Mega Man 2", "artist": "Takashi Tateishi"},
  "ninja-gaiden":      {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/ninja-gaiden-[shadow-warriors]/4%20-%20Pushing%20Onward%20%5B1-1%20%205-2%20%206-3%5D.mp3", "title": "Pushing Onward (Stage 1-1)", "album": "Ninja Gaiden", "artist": "Ryuichi Nitta"},
  "castlevania-iii":   {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/castlevania-3-draculas-curse/3%20-%20Beginning%20%28Block-1%29.mp3", "title": "Beginning (Block 1)", "album": "Castlevania III: Dracula's Curse", "artist": "Jun Funahashi"},
  "section-z":         {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/section-z/3%20-%20Area%201.mp3", "title": "Area 1", "album": "Section Z", "artist": "Capcom"},
  "double-dragon-ii":  {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/double-dragon-ii-the-revenge/3%20-%20Mission%201%20-%20Into%20the%20Turf..mp3", "title": "Mission 1 — Into the Turf", "album": "Double Dragon II: The Revenge", "artist": "Kazuo Sawa"},
  "life-force":        {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/life-force/1%20-%20Stage%201%20-%20Life%20Force.mp3", "title": "Stage 1 — Life Force", "album": "Life Force", "artist": "Konami"},
  "gradius":           {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/gradius/3%20-%20Stage%201%20-%20Mountains.mp3", "title": "Stage 1 — Mountains", "album": "Gradius", "artist": "Miki Higashino"},
  "duck-tales":        {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/duck-tales/7%20-%20Moon%20Surface%20%28The%20Moon%29.mp3", "title": "Moon Surface (The Moon)", "album": "DuckTales", "artist": "Hiroshige Takeda"},
  "river-city-ransom": {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/river-city-ransom-[street-gangs]/4%20-%20Running%20Around.mp3", "title": "Running Around", "album": "River City Ransom", "artist": "Kazuo Sawa"},
  "blaster-master":    {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/blaster-master/2%20-%20Area%201.mp3", "title": "Area 1", "album": "Blaster Master", "artist": "Naoki Kodaka"},
  "bubble-bobble":     {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/bubble-bobble/2%20-%20The%20Quest%20Begins....mp3", "title": "The Quest Begins…", "album": "Bubble Bobble", "artist": "Kenichi Furuya"},
  "rygar":             {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/rygar/2%20-%20Mountain.mp3", "title": "Gran Mountain", "album": "Rygar", "artist": "Michiharu Hasuya"},
  "bionic-commando":   {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/bionic-commando/5%20-%20Enemy%20Base%20Theme.mp3", "title": "Enemy Base Theme", "album": "Bionic Commando", "artist": "Harumi Fujita"},
  "jackal":            {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/jackal/2%20-%20Stage%201.mp3", "title": "Stage 1", "album": "Jackal", "artist": "Konami", "trim": 18.42},
  "skate-or-die":      {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/skate-or-die/1%20-%20Title%20Screen.mp3", "title": "Title Screen", "album": "Skate or Die!", "artist": "Rob Hubbard"},
  "punch-out":         {"url": "https://fi.zophar.net/soundfiles/nintendo-nes-nsf/punch-out/1%20-%20Main%20Theme.mp3", "title": "Main Theme", "album": "Punch-Out!!", "artist": "Yukito Kouno", "trim": 22.36},
}

def duration(path):
    return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]))

def clip(slug, spec, out_dir, tmp):
    src = os.path.join(tmp, slug + ".mp3")
    if not os.path.exists(src):
        req = urllib.request.Request(spec["url"], headers={"User-Agent": "Mozilla/5.0"})
        open(src, "wb").write(urllib.request.urlopen(req, timeout=120).read())
    out = os.path.join(out_dir, slug + ".mp3")
    target = 40.0
    loop_from = spec.get("trim")
    if loop_from is None and duration(src) < 30:        # one loop pass: trim trailing silence, repeat
        loop_from = duration(src) * 0.94
    if loop_from is not None:
        wav = os.path.join(tmp, slug + "_loop.wav")
        subprocess.check_call(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                               "-i", src, "-t", str(loop_from), wav])
        pre, src = ["-stream_loop", "3"], wav
    else:
        pre = []
    af = "loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.04,afade=t=out:st=38.6:d=1.4"
    subprocess.check_call(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"] + pre +
        ["-i", src, "-t", str(target), "-af", af, "-ac", "1", "-ar", "44100",
         "-codec:a", "libmp3lame", "-b:a", "64k",
         "-metadata", "title=" + spec["title"], "-metadata", "album=" + spec["album"],
         "-metadata", "artist=" + spec["artist"],
         "-metadata", "comment=Zophar's Domain NSF rip, trimmed", out])
    print(slug, os.path.getsize(out))

def main():
    if len(sys.argv) >= 3:
        picks = json.load(open(sys.argv[1]))
        out_dir = sys.argv[2]
    else:
        picks = NES_ACTION
        out_dir = os.path.join(ROOT, "assets", "audio", "nes-action")
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="tunes-")
    for slug, spec in picks.items():
        clip(slug, spec, out_dir, tmp)

if __name__ == "__main__":
    main()
