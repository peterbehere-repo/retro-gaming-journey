# 🎮 Retro Gaming Journey

An **offline-first, on-demand progress sync system** for Linux handhelds — Anbernic,
PowKiddy, Miyoo, Batlexp — with a browser dashboard hosted on **GitHub Pages** and a free
**Supabase** backend.

The handheld plays fully offline. Achievement triggers are captured by a RetroArch Lua
script and queued as rows on the card. Nothing touches a network during play. When the
player wants to sync, they either **plug the device in as MTP** or **put the card in a
reader**; the dashboard reads the queue, and writes an ack back so the device prunes what
was taken. No dongle, no background service, no daemon.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│ Handheld (offline)                                                  │
│   capture_achievements.lua  ──▶  capture.spool.jsonl                │
│            (RetroArch RAM watch, zero network)                      │
│                                   │  rgj-sync add                  │
│                                   ▼                                 │
│   rgj/rgj-queue.jsonl  (NDJSON rows, deduped, never deleted)        │
└───────────────────────────────────┬─────────────────────────────────┘
                                    │  MTP cable  ·or·  card in a reader
                                    ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Dashboard (static page, File System Access / WebUSB)                │
│   reads rgj-queue.jsonl  → writes rgj-ack.json + rgj-ack.keys       │
└───────────────────────────────────┬─────────────────────────────────┘
                                    │  manual push, signed in
                                    ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Supabase (BaaS)                                                     │
│   auth.users ▸ profiles ▸ achievement_queue ▸ game_progress (RLS)   │
└─────────────────────────────────────────────────────────────────────┘
```

| Component | Technical target | Responsibility |
|---|---|---|
| Capture layer | RetroArch event script (`sync/retroarch/`) | Watches emulated core RAM, appends triggers to a spool file without frame stutter |
| Device tool | `sync/device/rgj-sync`, POSIX `sh` | Owns the queue on the card: `init`, `add`, `prune`, `status`, `doctor`. No Python, no `jq`, no network |
| Transport | MTP over WebUSB (`js/mtp.js`), card via File System Access (`js/sdcard.js`) | The only two channels that read a device from a browser. Each storage a device exposes becomes its own volume |
| Frontend app | Static site on GitHub Pages | Player dashboard, library, three-achievement cards, sync console |
| BaaS layer | Supabase (`supabase/schema.sql`) | Auth profiles, synced structural tables, RLS |

### Transports, and what each costs

| Channel | Devices | Setup |
|---|---|---|
| **MTP over USB** | Any Android-based unit (RG405M on GammaOS), Linux builds with a PTP gadget | Cable, one permission prompt |
| **Card in a reader** | Every device in the fleet | Card out, folder granted once |
| ~~Wi-Fi (FileBrowser)~~ | ArkOS ships it, but it is not usable from a page | Dropped — see `docs/Device Sync Matrix.md` |

ArkOS has **no USB device mode at all** — no MTP, no PTP, no mass-storage gadget, no ADB.
Its only USB features are *host* side (USB drive mount, USB DAC). So an ArkOS unit syncs by
pulling the card, and that is not a limitation of this dashboard.

## Iteration plan

The full 658-title directory ships from day one; the **dashboard reveals one console per
iteration** (the Journey, Library and Achievements tabs follow `TRACKED_PLATFORMS` instead). Visibility and all stats (completion %, bars, achievements, asset counts) are
gated by a single switch in [`js/data.js`](js/data.js):

```js
const ACTIVE_PLATFORMS = ["nes"];   // iteration 1 — add "tg16", "genesis", "sms", "snes" later (gba, nds dormant)
```

| Iteration | Console | Active library |
|---|---|---|
| 1 (live) | NES | 5 × 20 = 100 titles |
| 2+ | TG16, Genesis, SMS, SNES | +100 each, up to the 458 tracked titles (GBA/NDS stay dormant) |

## The library grid

`js/data.js` ships the **System Directory Data Grid**: 5 genres × 7 platforms
(NES, TurboGrafx-16, SEGA Genesis, Sega Master System, SNES, GBA, NDS), 20 curated
titles each except the TurboGrafx-16 column (13) and the SNES Visual Novels /
Point & Click bucket (13) = **658 games**.

| Genre | NES | TG16 | Genesis | SMS | SNES | GBA | NDS |
|---|---|---|---|---|---|---|---|
| Action | 20 | 13 | 20 | 20 | 20 | 20 | 20 |
| Adventure | 20 | 13 | 20 | 20 | 20 | 20 | 20 |
| RPG | 20 | 13 | 20 | 20 | 20 | 20 | 20 |
| Puzzle | 20 | 13 | 20 | 20 | 20 | 20 | 20 |
| Visual Novels / Point & Click | 20 | 13 | 20 | 20 | 13 | 20 | 20 |

NES, SNES, Genesis, SMS and TG16 are the tracked platforms (the Journey maps, Library and
Achievements tabs); GBA and NDS are dormant rows kept from the original grid. Titles are
edited over time by game swaps — the procedure and ledger live in `/space/memory`
(`game-swap-procedure`, `game-swaps-applied`). The TG16 list was trimmed to 13 per genre and
all 23 TurboGrafx-CD entries removed (2026-12-18) so the platform downloads as HuCards only —
no CD images, no separate platform.

The dashboard uses the grid as the progression canvas: cycle any card between
*not started → playing → completed* and watch genre/platform completion fill in. The
**Library tab** follows the Journey tab rather than the iteration switch — the same eras,
consoles and worlds the picker offers (five consoles, 25 worlds, 458 titles, the SNES
Adventure Games world's thirteen included), in the picker's own order — because a world you
can walk is a world whose titles you should be able to see. Everything folds: tap a console to
open it, then a world inside it (one open per console, the way consoles themselves work).
**A library nobody has touched arrives fully collapsed** — all five consoles and all 25 genres
shut, one screen's worth — on a first visit and after the last console is closed again. Progress
does not fling a drawer open, and the Journey picker's console is not read either: only a fold you
made on this tab opens anything. That fold is remembered in `localStorage`, the console under
`rgj.libConsole` and each world under `rgj.libWorlds`; a search opens every console and world it
finds, and clearing it returns you to your own folds, not to the matches. The dashboard and
its bars stay gated by `ACTIVE_PLATFORMS` (NES) — the library and the achievements tab do not.

The **Achievements tab** is the same shelf one level deeper: the same eras, consoles and worlds
from the same `libScopes()` call, so a world on a Journey map cannot be missing its picks here.
Each world folds to its own twenty titles and their three picks, and every title carries the
three dots of its stars on the card's title line. It has the same fold rules as the Library but
its own memory (`rgj.achConsole`, `rgj.achWorlds`): reading Genesis in the Library must not
rearrange this tab. A folded world's cards are built when it opens, not on every render — with
458 titles on the shelf that is the difference between a redraw and a stutter. "Load from
RetroAchievements" walks every world of every console (not NES plus a hand-kept list), and the
status line counts the whole shelf: how many titles carry three picks, how many RA could not
match, and how many of the 1,374 stars are lit.

The **Diorama Wing** is folded below that shelf and mounts the first time it is opened. It is one
case per game, console by console, with a room per world — the head of the wing counts how many of
the 458 title slots are built (a game in two worlds hangs a case in both) and a rail of console
chips swaps the floor. 452 of 458 are built: NES at 100 of 100, Genesis 99, Master System 99,
SNES 89 of 93, TG16 65 of 65 (the six still waiting are Shanghai II: Dragon's Eye, Dr. Robotnik's Mean Bean Machine, Dragon's Lair, SOS, Uncharted Waters: New Horizons and Harvest Moon). A room with no art still keeps its heading and says how many titles are
waiting, so a new world on the shelf never shows a hole. Clicking a case's ◈ chip on an Achievements card
opens the wing and that case's stage. Art is filed by console under `img/dioramas/<platform>/`
as `<slug>-420.webp` and `<slug>-900.webp`, and `img/dioramas/manifest.json` lists what actually
exists — that manifest, not a hand-kept list, is what decides whether a card grows a chip.
Bake from source art with `python3 tools/build-diorama-cards.py <platform>`. The sources are
**archived on the `diorama-sources` branch**, not on this one: 523 images, 234 MB, which did not
belong on the machine's 10 GB disk once every case was built. The site needs none of them —
every case it shows is already baked into `img/dioramas`. To bake again, put them back first:

```bash
git fetch origin diorama-sources
git worktree add /tmp/diorama-src origin/diorama-sources
# then either point SRC at /tmp/diorama-src, or copy it back to
# /rool-drive/Retro Journey/Dioramas/ and run tools/bake-sheets.py as before
```

**Nine to a sheet.** A bespoke generation costs the same whether it draws one diorama or nine, so
the floor is filled nine at a time: one 3x3 image with the nine blocks on a single flat background, cut
into ordinary sources by `tools/slice-diorama-sheet.py`, then baked as usual. That is
about 6 credits a case. `tools/sheets.json` lists every group of nine in reading order (a group may
straddle two consoles), `tools/bake-sheets.py` slices what is present and bakes each console once,
and a new sheet is saved as `sheets/grp<NN>.png` in that same archive.

Two things learned from the first two hundred cases. A 3x3 sheet needs a much tighter crop margin
than a 2x2 one — at 40px the slice reaches into the neighbouring block and the baker keeps the
fragment as a stray shard at the top of the card, so the margin now scales with the cell size. And
the newer sheets are drawn on one flat navy colour rather than a checkerboard: the model used to
sometimes paint a second checkerboard *inside* the frame as a backdrop, which the baker can only
tell from artwork by colour, leaving a texture panel behind the scene on about a fifth of the NES
cases. Asking for a plain solid background removes that at the source.

Where the coverage stands: **452 of 458 slots built** — NES at 100 of 100, Genesis 99, Master
System 99, SNES at 89 of 93, TurboGrafx-16 at 65 of 65 — from 40 sheets. A game that sits
in two worlds hangs a case in both, so the wing's cases are slots rather than distinct games.

Progress itself comes from RetroAchievements: every title carries three picks — easy,
intermediate, advanced — ordered by RA's own TrueRatio, and those same three are the stars
on each Journey map path point (see [`js/achievements.js`](js/achievements.js)).
The character sprites beside a path point stay hidden until you earn them: the first star
paints the first sprite, the second star adds the second, the third completes the row — so
the map fills in as you beat each game's three achievements.

## Quick start — dashboard

1. **Deploy**: push to GitHub and enable Pages (Settings → Pages → Source: GitHub
   Actions — the included workflow deploys the repo root automatically), or serve locally:
   `python3 -m http.server 8080`.
2. **Offline demo mode works with zero config** — progress is stored in `localStorage`.
3. **Optional Supabase**: create a free project, run [`supabase/schema.sql`](supabase/schema.sql)
   in the SQL editor, then paste your project URL + anon key into
   [`js/supabase-config.js`](js/supabase-config.js). Sign in from the app to sync
   progress across browsers.

## Quick start — handheld side

```bash
# copy sync/device/rgj-sync to the card root, then:
cd /media/$USER/EASYROMS            # Windows: /g, or wherever the card mounts
sh rgj-sync init --id rgb30_hw01 --model "PowKiddy RGB30" --os "ArkOS"
sh rgj-sync doctor                  # tools, marker, writability
sh rgj-sync status                  # queue, acked keys, spool depth
```

Full walkthrough: [`docs/Sync Device Install.md`](docs/Sync%20Device%20Install.md).

### Three ways in, one queue

The page reads `rgj/rgj-queue.jsonl` and writes `rgj/rgj-ack.json` over any of three transports:

| Transport | Card | Code |
|---|---|---|
| MTP over USB (WebUSB) | Android-based units | `js/mtp.js` |
| Card in a reader (File System Access) | every unit | `js/sdcard.js` |
| **LAN HTTP** — the device's own file server | Miyoo A30 on SpruceOS (SFTPGo 2.6.2, verified) | `js/httpsync.js` |

The LAN route needs the `Rool Web Bridge` extension (v1.5.2) in the browser: the page is served
over https and the handheld over plain http, so the request is relayed through the extension's
service worker, which is neither mixed-content nor CORS bound. Nothing gets installed on the
device. Rows pulled this way fill Journey stars directly — `achievement_id` is matched against the
game's three RetroAchievements picks — and are acked back so `rgj-sync prune` can retire them.

Bring-up test with a real title: [`docs/Contra LAN Test.md`](docs/Contra%20LAN%20Test.md).

### Data integrity (spec 2.2)

Rows are signed at capture time with `HMAC-SHA256(game_hash | achievement_id | unlocked_at |
hardcore)` under a per-device secret generated once at `~/.config/rgj/device.secret`. The
nonce must equal `sha256(unlocked_at | secret)`, which blocks replaying captured rows. On
push, every row is re-verified; failures are marked `REJECTED` and never leave the device.

### Local queue schema (spec 3.1)

```sql
CREATE TABLE achievement_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_hash TEXT NOT NULL,
    achievement_id TEXT NOT NULL,
    unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    sync_status TEXT DEFAULT 'PENDING',
    hardcore_mode INTEGER DEFAULT 1,
    security_nonce TEXT NOT NULL
);
```

## Repo layout

```
index.html                 dashboard app (GitHub Pages root)
css/styles.css             CRT-flavoured retro theme
js/data.js                 658-title System Directory Data Grid
js/retroachievements.js    RA API client (CORS-open, credentials in localStorage)
js/achievements.js         three picks per game (easy/mid/advanced) + earned-state merge
js/app.js                  dashboard / library / achievements / sync console
js/savesync.js             save archive: pull .srm/.state into the `saves` branch
js/supabase-config.js      backend config (empty = offline demo mode)
supabase/schema.sql        BaaS tables + row level security
tools/build_library.py     asset ingestion pipeline (1,974 badge routes + index)
sync/device/rgj-sync      on-card queue tool (POSIX sh, five firmwares)
sync/retroarch/...lua      capture layer (RAM watch → spool file)
docs/architecture.md       spec mapping + design notes
.github/workflows/...yml   Pages deployment
```

## Save archive — `.srm` and `.state` files

Saves go to a **separate orphan branch, `saves`**, not to `main` and not to Supabase:

```
saves/<user>/devices/<device_id>/<system>/<rom>/<file>
```

A pull reads a linked volume (card in a reader, or MTP storage), hashes each file with git's own
blob algorithm, and uploads only what the branch does not already hold — **one commit per pull**.
Nothing is ever deleted, and a pull never writes to the card. Two devices cannot collide because
each device owns its subtree; save states stay with the device that made them, because a state is
tied to a core build. Restore goes the other way, one game at a time, and copies the file it
replaces to `<name>.before-<timestamp>` first.

The archive is plain files on GitHub — browse it at
`github.com/<owner>/<repo>/tree/saves/saves/<user>/devices`. Full rationale and edge cases in
[`docs/Save Sync Design.md`](docs/Save%20Sync%20Design.md).

## Design notes

- **No real-time requirement** — nothing on the device touches the network during play.
- **Hardware constraint** — sync needs a cable (MTP) or a card reader. Never Wi-Fi alone.
- **Decoupled auth** — GitHub Pages is static; session state and the data layer live in
  Supabase Auth + Postgres, reachable from any browser after a sync.

## Asset ingestion pipeline (tools/build_library.py)

The enhancement spec offloads badge art to an external fetch at runtime instead of
inlining payloads. `tools/build_library.py` structures **1,974 asset locations**
(658 games × 3 difficulty tiers) into `Retro_Achievements_Asset_Library.zip` and emits
`master_library_index.json` for serverless frontend mapping:

| Tier | Validation target | Asset |
|---|---|---|
| Beginner | Softcore validation states; standard memory hooks | `[slug]_beginner.png` |
| Intermediate | Frame timing envelope check parameters active | `[slug]_intermediate.png` |
| Advanced | Strict Hardcore environment tracking required | `[slug]_advanced.png` |

```bash
python3 tools/build_library.py                    # builds from js/data.js (default source)
python3 tools/build_library.py --url <master-matrix-json-url>   # fetch the master matrix instead
python3 tools/build_library.py --unzip assets/    # also explode the tree locally
```

`master_library_index.json` is a build artifact — the dashboard does not load it at
runtime, so the 1,974-tile payload never touches the page load. Tiles ship as
transparent 1×1 placeholders; drop real badge PNGs in via `--art-dir`.

---

Built from the Rool Agent Build Pack (on-demand emulation sync spec + asset ingestion enhancement).
