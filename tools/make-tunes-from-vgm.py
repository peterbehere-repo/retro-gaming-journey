#!/usr/bin/env python3
"""Build Journey-map music clips from local rip files (VGM/VGZ/GYM/SPC/HES/NSF).

Same recipe as tools/make-tunes.py: 40 s from the top of the track, -16 LUFS,
1.4 s fade out, mono 44.1 kHz MP3 at 64 kbps (~320 KB). Tracks shorter than
30 s are looped up to 40 s. Sources are read through ffmpeg's libgme demuxer.

Usage:
  python3 tools/make-tunes-from-vgm.py picks.json out_dir
picks.json: {"<slug>": {"src": "<local .vgm or .vgz>", "title": "...",
                        "album": "...", "artist": "...", "trim": <s, optional>}}
"""
import json, os, subprocess, sys, tempfile

TARGET = 40.0

def dur_of(path, cap=240):
    wav = tempfile.mktemp(suffix=".wav")
    subprocess.check_call(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                           "-i", path, "-t", str(cap), "-ac", "1", "-ar", "44100", wav])
    d = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                                       "format=duration", "-of", "csv=p=0", wav]))
    os.remove(wav)
    return d

def clip(slug, spec, out_dir, tmp):
    src = spec["src"]
    out = os.path.join(out_dir, slug + ".mp3")
    loop_from = spec.get("trim")
    if loop_from is None and dur_of(src) < 30:          # one loop pass: repeat it
        loop_from = dur_of(src) * 0.94
    if loop_from is not None:
        wav = os.path.join(tmp, slug + "_one.wav")
        subprocess.check_call(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                               "-i", src, "-t", str(loop_from), wav])
        pre, src = ["-stream_loop", "3"], wav
    else:
        pre = []
    af = "loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.04,afade=t=out:st=38.6:d=1.4"
    subprocess.check_call(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"] + pre +
        ["-i", src, "-t", str(TARGET), "-af", af, "-ac", "1", "-ar", "44100",
         "-codec:a", "libmp3lame", "-b:a", "64k",
         "-metadata", "title=" + spec["title"], "-metadata", "album=" + spec["album"],
         "-metadata", "artist=" + spec["artist"],
         "-metadata", "comment=" + spec.get("comment", "VGM rip, trimmed"), out])
    print(slug, os.path.getsize(out))

def main():
    picks = json.load(open(sys.argv[1]))
    out_dir = sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="tunes-")
    for slug, spec in picks.items():
        clip(slug, spec, out_dir, tmp)

if __name__ == "__main__":
    main()
