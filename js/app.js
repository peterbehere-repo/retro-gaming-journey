// Retro Gaming Journey — dashboard, library, achievements, on-demand sync.
"use strict";

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

// Progress is per account, so the storage key follows the session (IDENT.stateKey()).
// There is no guest view: signed out means no dashboard at all (see locked() / applyGate()).
const STORE_KEY = "rgj-state-v1";
const stateStore = () => (typeof IDENT !== "undefined" ? IDENT.stateKey() : STORE_KEY);

const DEFAULT_STATE = {
  statuses: {},      // gameId -> "playing" | "completed"
  unlocks: {},       // gameId -> { count, last, hardcore }
  lastSync: null,    // ISO timestamp
  queued: []         // rows staged locally awaiting sync (offline mirror)
};

let state = loadState();
let user = null;                 // supabase user or null (offline demo profile)
let profile = null;              // verified RetroAchievements profile of the signed-in user
let sb = null;                   // supabase client or null
let searchQuery = "";


function loadState(key) {
  try {
    const raw = localStorage.getItem(key || stateStore());
    if (raw) return { ...structuredClone(DEFAULT_STATE), ...JSON.parse(raw) };
  } catch (e) { /* corrupted store -> start fresh */ }
  return structuredClone(DEFAULT_STATE);
}
function saveState() { localStorage.setItem(stateStore(), JSON.stringify(state)); }

/* Before caches were per account, this browser kept one shared copy of "what is earned".
   The first account to sign in here after that change inherits it (a copy — the originals
   stay on disk, never merged back), and a marker records who inherited it so a later
   account on the same browser cannot pick up the same data a second time. */
const LEGACY_CLAIM = "rgj-legacy-claim-v1";
function adoptLegacyCaches(who) {
  const u = String(who).toLowerCase();
  let claimed = null;
  try { claimed = localStorage.getItem(LEGACY_CLAIM); } catch (e) { return []; }
  if (claimed && claimed !== u) return [];
  const copied = [];
  for (const base of ["rgj-state-v1", "rgj-ach-earned-v1", "rgj-ach-fetched-v1"]) {
    const target = `${base}:u:${u}`;
    if (localStorage.getItem(target)) continue;             // already has its own history
    const legacy = localStorage.getItem(base);
    if (!legacy) continue;
    localStorage.setItem(target, legacy);                    // copy, never move
    copied.push(base);
  }
  if (!claimed) localStorage.setItem(LEGACY_CLAIM, u);
  return copied;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const $ = (sel) => document.querySelector(sel);
const gameById = (id) => ALL_GAMES.find(g => g.id === id);
const gameCount = (genre, platform) => GAME_LIBRARY[genre][platform].length;
const TOTAL_GAMES = ACTIVE_GAMES.length; // active iteration scope (120 in iteration 1)

function genreProgress(genre) {
  let done = 0;
  for (const p of ACTIVE_PLATFORMS)
    for (const t of GAME_LIBRARY[genre][p])
      if (state.statuses[gameId(genre, p, t)] === "completed") done++;
  return { done, total: TOTAL_GAMES / GENRES.length };
}
function platformProgress(platform) {
  let done = 0;
  for (const g of GENRES)
    for (const t of GAME_LIBRARY[g][platform])
      if (state.statuses[gameId(g, platform, t)] === "completed") done++;
  return { done, total: TOTAL_GAMES }; // each active platform carries the full active library
}
function overallProgress() {
  // Counted over the dashboard's own scope: Genesis is tracked for the Journey maps only, so
  // its completions must not push this past the NES denominator.
  let done = 0;
  for (const g of ACTIVE_GAMES) if (state.statuses[g.id] === "completed") done++;
  return { done, total: TOTAL_GAMES };
}
function totalUnlocks() {
  let n = 0;
  for (const g of ACTIVE_GAMES) n += ((state.unlocks[g.id] || {}).count || 0);
  return n;
}


/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function render() {
  renderAuth();
  applyGate();
  if (locked()) return;           // nothing to draw: the gate is the whole page
  renderWho();
  renderDashboard();
  renderLibrary();
  renderAchievements();
  renderSync();
}

function barRow(label, done, total) {
  const pct = total ? Math.round(done / total * 100) : 0;
  return `<div class="bar-row"><span class="name">${esc(label)}</span>
    <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
    <span class="pct">${pct}% · ${done}/${total}</span></div>`;
}

function fmtPct(done, total) {
  if (!total) return "0%";
  const pct = done / total * 100;
  return `${pct >= 1 ? Math.round(pct) : Math.round(pct * 10) / 10}%`;
}

// A one-line statement of whose dashboard this is, so a shared browser never
// misleads anyone into thinking the numbers are theirs.
function renderWho() {
  const el = $("#who-line");
  if (!el) return;
  const id = (typeof IDENT !== "undefined") ? IDENT : null;
  if (!id || !id.signedIn()) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.innerHTML = `Showing <strong>${esc(id.name())}</strong>'s journey` +
    outOfScopeNote() +
    ` <span class="who-note">· <a href="#" id="who-switch">switch account</a></span>`;
  const sw = $("#who-switch");
  if (sw) sw.addEventListener("click", (e) => {
    e.preventDefault();
    doSignOut();
    paintAccounts();
    $("#auth-dialog").showModal();
  });
}

// Platforms are revealed one iteration at a time, so an account can have plenty of
// progress that this page does not display yet. Say so; silence looks like a bug.
function outOfScopeNote() {
  const counts = (state.ra && state.ra.consoles) || {};
  const names = { nes: "NES", snes: "SNES", genesis: "Genesis", tg16: "TurboGrafx-16", gba: "GBA", nds: "DS" };
  const outside = Object.entries(counts)
    .filter(([k, n]) => n > 0 && !TRACKED_PLATFORMS.includes(k))
    .sort((a, b) => b[1] - a[1]);
  if (!outside.length) return "";
  const total = outside.reduce((n, [, c]) => n + c, 0);
  const list = outside.slice(0, 3).map(([k, c]) => `${names[k] || k} ${c}`).join(" · ");
  return ` <span class="who-note">· ${total} game${total === 1 ? "" : "s"} on consoles this ` +
    `iteration does not show yet (${esc(list)})</span>`;
}

function renderDashboard() {
  if (locked()) return;          // signed out: the gate is the whole page
  const o = overallProgress();
  $("#stat-overall").textContent = fmtPct(o.done, o.total);
  $("#stat-completed").textContent = o.done;
  $("#stat-playing").textContent = Object.values(state.statuses).filter(s => s === "playing").length;
  $("#stat-unlocks").textContent = totalUnlocks();

  $("#genre-bars").innerHTML = GENRES.map(g => {
    const p = genreProgress(g); return barRow(genreLabel(g), p.done, p.total);
  }).join("");
  $("#platform-bars").innerHTML = ACTIVE_PLATFORMS.map(key => {
    const p = PLATFORMS[key]; const prog = platformProgress(key); return barRow(p.name, prog.done, prog.total);
  }).join("");

  const recent = Object.entries(state.unlocks)
    .sort((a, b) => (b[1].last || 0) - (a[1].last || 0)).slice(0, 8);
  $("#recent-unlocks").innerHTML = recent.length
    ? recent.map(([id, u]) => {
        const g = gameById(id);
        return `<li><span>${esc(g ? g.title : id)}${u.hardcore ? " ⛔" : ""} ×${u.count}</span>
          <span class="when">${new Date(u.last).toLocaleString()}</span></li>`;
      }).join("")
    : '<li class="empty">No unlocks synced yet. Play something on the RGB10X and run a sync.</li>';
}

/* ------------------------------------------------------------------ */
/* Library — the Journey tab's map, title by title                      */
/* ------------------------------------------------------------------ */

// The Journey tab is the shape of this collection: era, console, world. The library copies it
// exactly — the same consoles from JOURNEY_MAPS (not a hand-kept list that can drift), the same
// worlds under them, in the picker's own order — so a title cannot sit in one tab and be missing
// from the other. One console is open at a time and it is the one the picker has open
// (WORLD_OPEN_KEY), so moving between the tabs never loses your place.

// The picker speaks in display names ("Sega Master System", "Genesis"); the library's data is
// keyed ("sms", "genesis"). Bridge once here rather than comparing strings at every use — and
// compare loosely, because SEGA's own prefix appears in one list and not the other.
const normPlatform = s => String(s).toLowerCase().replace(/^sega\s+/, "").replace(/[^a-z0-9]/g, "");
function libPlatformKey(name) {
  const n = normPlatform(name);
  for (const [key, p] of Object.entries(PLATFORMS))
    if (normPlatform(p.name) === n || normPlatform(p.short) === n) return key;
  return null;
}

// JOURNEY_MAPS say "Adventure Games"; GAME_LIBRARY stores "Visual Novels/Point & Click".
function libGenreKey(label) { return GENRES.find(g => genreLabel(g) === label) || label; }

function libScopes() {
  const consoles = [];
  for (const m of JOURNEY_MAPS) {
    const key = libPlatformKey(m.platform);
    if (!key) continue;                        // a world with no library behind it
    let c = consoles.find(x => x.key === key);
    if (!c) consoles.push(c = { key, name: m.platform, worlds: [] });
    const genre = libGenreKey(m.genre);
    if (!c.worlds.some(w => w.genre === genre))
      c.worlds.push({ genre, label: genreLabel(genre), map: m });
  }
  const order = PLATFORM_ERAS.flatMap(e => e.platforms);
  const rank = c => { const i = order.indexOf(c.name); return i < 0 ? order.length : i; };
  consoles.sort((a, b) => rank(a) - rank(b));
  const eras = [];
  for (const c of consoles) {
    const e = platformEra(c.name);
    let bucket = eras.find(x => x.id === e.id);
    if (!bucket) eras.push(bucket = { id: e.id, label: e.label, consoles: [] });
    bucket.consoles.push(c);
  }
  return eras;
}

function libWorldStats(genre, platform) {
  const titles = (GAME_LIBRARY[genre] && GAME_LIBRARY[genre][platform]) || [];
  let done = 0, playing = 0, unlocks = 0;
  for (const t of titles) {
    const id = gameId(genre, platform, t);
    const st = state.statuses[id];
    if (st === "completed") done++; else if (st === "playing") playing++;
    unlocks += ((state.unlocks[id] || {}).count || 0);
  }
  return { titles, done, playing, unlocks, total: titles.length };
}

function libCard(genre, platform, title) {
  const id = gameId(genre, platform, title);
  const st = state.statuses[id] || "locked";
  const unl = state.unlocks[id];
  return `<button type="button" class="game-card" data-id="${esc(id)}"
    title="Tap to cycle: not started, playing, completed">
    <span class="title">${esc(title)}</span>
    <span class="status ${st}">${st === "locked" ? "not started" : st}` +
    `${unl ? ` · ${unl.count} unlock${unl.count === 1 ? "" : "s"}` : ""}</span>
  </button>`;
}

function renderLibrary() {
  if (locked()) return;          // signed out: the gate is the whole page
  const host = $("#library-worlds");
  if (!host) return;

  const q = searchQuery.trim().toLowerCase();
  $("#search").placeholder = "Search every Journey title...";

  // Folds come from storage only — never from the DOM. A search forces consoles and worlds
  // open, and harvesting that would leave the matches expanded when the box is cleared again.
  // Storage is written by the toggles themselves, so it is also what survives a status tap.
  // The picker's own console (WORLD_OPEN_KEY) is deliberately not consulted: it defaults to
  // NES, and reading it made the library arrive with NES flung open every time — a fold nobody
  // made on this tab. With neither key set, the library is collapsed: consoles and genres.
  const lastConsole = localStorage.getItem(LIB_CONSOLE_KEY) || null;
  const worldState = libWorldState();

  let allTitles = 0, allDone = 0, allWorlds = 0, shownTitles = 0;
  const sections = [];

  for (const era of libScopes()) {
    const consoles = [];
    let eraWorlds = 0, eraTitles = 0, eraDone = 0, eraShown = 0;

    for (const c of era.consoles) {
      // Open on a search (you are looking at what is inside) or the console you were last in.
      const consoleOpen = q ? true : c.name === lastConsole;
      const entries = [];
      let cWorlds = 0, cTitles = 0, cDone = 0, wi = 0;

      for (const w of c.worlds) {
        const s = libWorldStats(w.genre, c.key);
        cWorlds++; cTitles += s.total; cDone += s.done;
        allWorlds++; allTitles += s.total; allDone += s.done;

        const titles = q ? s.titles.filter(t => t.toLowerCase().includes(q)) : s.titles;
        if (!titles.length) continue;          // searching: a world with no match is not a wall
        shownTitles += titles.length; eraShown += titles.length;

        const key = `${c.key}|${w.genre}`;
        entries.push({
          w, s, titles, key, id: `lib-${c.key}-${wi++}`,
          // A search is a question about what is inside, so it opens what it finds. Otherwise
          // every genre starts folded: the library is a shelf of five rows per console and you
          // open the one you want. Only a fold you made yourself is remembered.
          open: q ? true : !!worldState[key],
        });
      }

      if (!entries.length) continue;             // this console has nothing matching

      eraWorlds += cWorlds; eraTitles += cTitles; eraDone += cDone;

      const worlds = entries.map(e => {
        const s = e.s;
        const pct = s.total ? Math.round(s.done / s.total * 100) : 0;
        return `<section class="lib-world" data-world="${esc(e.w.genre)}" data-key="${esc(e.key)}"
            data-open="${e.open ? 1 : 0}">
          <div class="lib-world-head">
            <button type="button" class="lib-world-toggle" aria-expanded="${e.open}"
              aria-controls="${esc(e.id)}" title="Show or hide the ${esc(e.w.label)} titles">
              <span class="lib-world-name">${esc(e.w.label)}</span>
              <span class="lib-world-meta">${s.done} of ${s.total} completed` +
              `${s.playing ? ` · ${s.playing} playing` : ""}` +
              `${s.unlocks ? ` · ${s.unlocks} unlock${s.unlocks === 1 ? "" : "s"}` : ""}` +
              `</span>
              <span class="lib-world-caret" aria-hidden="true"></span>
            </button>
            <button type="button" class="lib-world-go" data-map="${esc(e.w.map.id)}"
              title="Open the ${esc(c.name)} ${esc(e.w.label)} map">Journey world &rsaquo;</button>
          </div>
          <div class="bar-track lib-world-bar" role="img"
            aria-label="${pct}% of ${esc(e.w.label)} on ${esc(c.name)} completed">
            <div class="bar-fill" style="width:${pct}%"></div>
          </div>
          <div class="game-grid" id="${esc(e.id)}"${e.open ? "" : " hidden"}>
            ${e.titles.map(t => libCard(e.w.genre, c.key, t)).join("")}
          </div>
        </section>`;
      }).join("");

      const pct = cTitles ? Math.round(cDone / cTitles * 100) : 0;
      consoles.push(`<div class="lib-console" data-platform="${esc(c.name)}"
          data-open="${consoleOpen ? 1 : 0}">
        <button type="button" class="lib-console-head" aria-expanded="${consoleOpen}"
          aria-controls="lib-worlds-${esc(c.key)}">
          <span class="lib-console-name">${esc(c.name)}</span>
          <span class="lib-console-meta">
            <span class="lib-console-worlds">${cWorlds} world${cWorlds === 1 ? "" : "s"} · </span>` +
          `<span>${cDone} of ${cTitles} completed</span>
          </span>
          <span class="lib-console-pct">${pct}%</span>
          <span class="lib-console-caret" aria-hidden="true"></span>
        </button>
        <div class="lib-worlds" id="lib-worlds-${esc(c.key)}"${consoleOpen ? "" : " hidden"}>
          ${worlds}
        </div>
      </div>`);
    }

    if (!consoles.length) continue;
    sections.push(`<section class="lib-era" aria-labelledby="lib-era-${era.id}">
      <div class="lib-era-head" id="lib-era-${era.id}">
        <span class="lib-era-name">${esc(era.label)}</span>
        <span class="lib-era-meta">${consoles.length} console${consoles.length === 1 ? "" : "s"} · ` +
        `${eraWorlds} worlds · ${eraShown} title${eraShown === 1 ? "" : "s"}` +
        `${q ? " matching" : ` <span class="lib-era-done">· ${eraDone} completed</span>`}</span>
      </div>
      ${consoles.join("")}
    </section>`);
  }

  host.innerHTML = sections.join("") ||
    `<p class="library-count">No titles match “${esc(searchQuery.trim())}”.</p>`;

  $("#library-count").textContent = q
    ? `${shownTitles} title${shownTitles === 1 ? "" : "s"} matching “${searchQuery.trim()}” of ${allTitles}`
    : `${allTitles} titles across ${allWorlds} worlds · ${allDone} completed`;

  // One console open at a time, the picker's own behaviour: opening one is how you pick the
  // console you are reading, and the shared WORLD_OPEN_KEY carries that over to the Journey tab.
  host.querySelectorAll(".lib-console-head").forEach(btn =>
    btn.addEventListener("click", () => {
      const box = btn.closest(".lib-console");
      const list = box.querySelector(".lib-worlds");
      const open = list.hidden;
      list.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      box.dataset.open = open ? "1" : "0";
      // Remember only a console you opened on this tab; shutting the last one clears the
      // memory, so a library nobody has touched really is all shut.
      if (open) localStorage.setItem(LIB_CONSOLE_KEY, box.dataset.platform);
      else if (localStorage.getItem(LIB_CONSOLE_KEY) === box.dataset.platform)
        localStorage.removeItem(LIB_CONSOLE_KEY);
      if (!open) return;
      // No genre opens with the console: a console's five rows are the point, and you tap the
      // one you came for. (A genre you left open last time is already open, from the stored fold.)
      localStorage.setItem(WORLD_OPEN_KEY, box.dataset.platform);
      host.querySelectorAll(".lib-console").forEach(other => {
        if (other === box) return;
        other.dataset.open = "0";
        const l = other.querySelector(".lib-worlds"); if (l) l.hidden = true;
        const h = other.querySelector(".lib-console-head"); if (h) h.setAttribute("aria-expanded", "false");
      });
      renderMapPicker();                    // the two tabs must never disagree about the console
    }));

  // Worlds fold shut inside their console, one at a time — the console row already works that
  // way, so the whole library reads as one menu instead of a page you scroll past.
  host.querySelectorAll(".lib-world-toggle").forEach(btn =>
    btn.addEventListener("click", () => {
      const sec = btn.closest(".lib-world");
      const box = btn.closest(".lib-console");
      const grid = sec.querySelector(".game-grid");
      const open = grid.hidden;
      const state = libWorldState();
      if (open) box.querySelectorAll(".lib-world").forEach(other => {
        if (other === sec) return;
        other.dataset.open = "0";
        const g = other.querySelector(".game-grid"); if (g) g.hidden = true;
        const b = other.querySelector(".lib-world-toggle"); if (b) b.setAttribute("aria-expanded", "false");
        state[other.dataset.key] = 0;
      });
      grid.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      sec.dataset.open = open ? "1" : "0";
      state[sec.dataset.key] = open ? 1 : 0;
      localStorage.setItem(LIB_WORLD_KEY, JSON.stringify(state));
    }));

  host.querySelectorAll(".game-card").forEach(card =>
    card.addEventListener("click", () => cycleStatus(card.dataset.id)));

  // A world can hand you to its map, so the library is a way into the Journey tab and not just
  // a list that shadows it.
  host.querySelectorAll(".lib-world-go").forEach(btn =>
    btn.addEventListener("click", () => {
      // The console you are handing over from is the console the picker should open on, so the
      // world you land on is the one on screen rather than one folded away a console up.
      const consoleName = btn.closest(".lib-console")?.dataset.platform;
      if (consoleName) localStorage.setItem(WORLD_OPEN_KEY, consoleName);
      selectJourneyMap(btn.dataset.map);
      const tab = document.querySelector('.tab[data-tab="journey"]');
      if (tab && !tab.classList.contains("active")) tab.click();
      else { loadJourney(btn.dataset.map); requestAnimationFrame(sizeJourneyFrame); }
      closeMapMenu();                       // arriving from the library is already a choice
    }));
}

/* ------------------------------------------------------------------ */
/* Achievements                                                        */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Achievements — the Library's own shelf, one level deeper             */
/* ------------------------------------------------------------------ */

// The Achievements tab is the same shelf as the Library, not a NES-only list: eras, consoles
// and worlds come from libScopes(), so a world on a Journey map cannot be missing its picks
// here, and a console that gains a world gains it in both tabs at once.
//
// Same fold rules as the Library — one console open, one world per console, everything shut
// until you open it — but the folds are this tab's own (rgj.achConsole / rgj.achWorlds).
// Reading Genesis in the Library must not rearrange this tab the next time you arrive.

const ACH_CONSOLE_KEY = "rgj.achConsole";
const ACH_WORLD_KEY = "rgj.achWorlds";
function achWorldState() {
  try { return JSON.parse(localStorage.getItem(ACH_WORLD_KEY) || "{}"); } catch (e) { return {}; }
}

// One title's three picks, and which of them this account has lit.
function achPicks(platform, title) {
  const g = ACH.get(platform, title);
  if (!g) return { state: "unloaded", picks: [], lit: 0 };
  if (!g.raId) return { state: "unmatched", picks: [], lit: 0 };
  if (!g.picks || !g.picks.length)
    return { state: "empty", picks: [], lit: 0, raId: g.raId, raTitle: g.raTitle };
  const have = ACH.earnedOf(platform, title);
  const picks = g.picks.map(p => ({ ...p, earned: !!have[p.id] }));
  return { state: "ready", picks, lit: picks.filter(p => p.earned).length, raId: g.raId, raTitle: g.raTitle };
}

// A world's totals. An unloaded title still counts towards the maximum: its three stars exist
// whether or not this browser has asked RetroAchievements about it yet, so the denominator does
// not jump around as you load.
function achWorldStats(genre, platform) {
  const titles = (GAME_LIBRARY[genre] && GAME_LIBRARY[genre][platform]) || [];
  const rows = titles.map(t => [t, achPicks(platform, t)]);
  return {
    titles, rows,
    lit: rows.reduce((n, [, r]) => n + r.lit, 0),
    filled: rows.filter(([, r]) => r.state === "ready").length,
    unmatched: rows.filter(([, r]) => r.state === "unmatched").length,
    total: titles.length,
    max: titles.length * ACH.TIERS.length,
  };
}

// The titles inside one world — the same lookup libWorldStats uses, so a card and a Journey
// map point are always the same game.
function achTitles(genre, platform) {
  return (GAME_LIBRARY[genre] && GAME_LIBRARY[genre][platform]) || [];
}

const starDots = lit => ACH.TIERS.map((_, i) => `<i class="${i < lit ? "on" : ""}"></i>`).join("");

function achCard(platform, title, r) {
  // A case exists on the wing for this game on this console, or there is no chip to press.
  const diBtn = (window.DIORAMA && DIORAMA.has && DIORAMA.has(platform, title))
    ? `<button type="button" class="ach-di" data-di="${esc(title)}" data-plat="${esc(platform)}"
         title="Open the ${esc(title)} diorama">&#9672; diorama</button>`
    : "";
  const head = `<div class="gname"><span>${esc(title)}</span>${diBtn}
      <span class="ach-stars" title="${r.state === "ready" ? `${r.lit} of 3 picks lit` : "no picks loaded"}">` +
    `${r.state === "ready" ? starDots(r.lit) : ""}</span></div>`;
  if (r.state === "unloaded") return `<article class="ach-game">${head}
      <div class="ach-missing">Not loaded. Press “Load from RetroAchievements”.</div></article>`;
  if (r.state === "unmatched") return `<article class="ach-game">${head}
      <div class="ach-missing">No match on RetroAchievements for this title.</div></article>`;
  return `<article class="ach-game">${head}
      <div class="gra">RA #${r.raId}${r.raTitle && RA.normTitle(r.raTitle) !== RA.normTitle(title) ? ` · ${esc(r.raTitle)}` : ""}</div>
      <div class="ach-tiers">
        ${r.picks.length ? r.picks.map(p => `
          <div class="ach-tier ${p.tier} ${p.earned ? "earned" : ""}">
            <span class="tag">${p.tier === "intermediate" ? "mid" : p.tier}</span>
            <div>
              <div class="atitle">${p.earned ? "★ " : ""}${esc(p.title)}</div>
              <div class="adesc">${esc(p.desc)}</div>
              <div class="apoints">${p.points} pts · ratio ${p.ratio}${p.type ? ` · ${esc(p.type)}` : ""}</div>
            </div>
          </div>`).join("") : '<div class="ach-missing">RA lists no achievements for this game.</div>'}
      </div></article>`;
}

// Cards are built when a world is opened, not up front: 458 titles × three tiers is a lot of
// markup to throw away every time a status tap re-renders the page, and a shut world shows none
// of it anyway.
function fillAchWorld(grid) {
  if (!grid || grid.dataset.filled === "1") return;
  const sec = grid.closest(".lib-world");
  const s = achWorldStats(sec.dataset.world, sec.dataset.plat);
  grid.innerHTML = s.rows.map(([t, r]) => achCard(sec.dataset.plat, t, r)).join("");
  grid.dataset.filled = "1";
  wireAchDioramaButtons(grid);
}

function wireAchDioramaButtons(host) {
  host.querySelectorAll(".ach-di").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    openDioramaCase(b.dataset.plat, b.dataset.di);
  }));
}

// The wing lives folded now that the tab covers five consoles, so a card's diorama button has
// to be able to open the wing before it can open a case in it.
function openDioramaCase(platform, title) {
  if (!window.DIORAMA) return;
  const wing = $("#ach-wing");
  if (wing && !wing.open) wing.open = true;
  mountDioramaWing();
  // The wing may still be waiting on its manifest; its mount resolves that before any case
  // can be opened, and openByTitle reports whether the case was found.
  DIORAMA.openByTitle(platform, title);
}

function mountDioramaWing() {
  const host = $("#diorama-wing");
  if (!host || !window.DIORAMA) return false;
  DIORAMA.mount(host);              // idempotent: builds once, then a no-op
  DIORAMA.refresh();                // the stars may have moved since it was built
  return true;
}

function renderAchievements() {
  if (locked()) return;          // signed out: the gate is the whole page
  const host = $("#ach-groups");
  if (!host) return;
  const status = $("#ach-status");

  const folds = achWorldState();
  const lastConsole = localStorage.getItem(ACH_CONSOLE_KEY) || null;
  let allTitles = 0, allFilled = 0, allUnmatched = 0, allLit = 0, allMax = 0;
  const sections = [];

  for (const era of libScopes()) {
    const consoles = [];
    let eraWorlds = 0, eraTitles = 0, eraLit = 0, eraMax = 0;

    for (const c of era.consoles) {
      // The picker's own console name ("Sega Master System", not "SMS"), so this row and the
      // Library row above it read the same.
      const name = c.name;
      const consoleOpen = c.key === lastConsole;
      const worlds = [];
      let cWorlds = 0, cLit = 0, cMax = 0, wi = 0;

      for (const w of c.worlds) {
        const s = achWorldStats(w.genre, c.key);
        cWorlds++; cLit += s.lit; cMax += s.max;
        eraWorlds++; eraTitles += s.total; eraLit += s.lit; eraMax += s.max;
        allTitles += s.total; allFilled += s.filled; allUnmatched += s.unmatched;
        allLit += s.lit; allMax += s.max;

        const open = !!folds[`${c.key}|${w.genre}`];
        const pct = s.max ? Math.round(s.lit / s.max * 100) : 0;
        const bodyId = `ach-${c.key}-${wi++}`;
        worlds.push(`<section class="lib-world" data-world="${esc(w.genre)}" data-plat="${esc(c.key)}"
            data-key="${esc(c.key)}|${esc(w.genre)}" data-open="${open ? 1 : 0}">
          <div class="lib-world-head">
            <button type="button" class="lib-world-toggle" aria-expanded="${open}"
              aria-controls="${esc(bodyId)}" title="Show or hide the ${esc(w.label)} picks">
              <span class="lib-world-name">${esc(w.label)}</span>
              <span class="lib-world-meta">${s.lit} of ${s.max} stars · ${s.total} title${s.total === 1 ? "" : "s"}</span>
              <span class="lib-world-caret" aria-hidden="true"></span>
            </button>
          </div>
          <div class="bar-track lib-world-bar" role="img"
            aria-label="${pct}% of the ${esc(w.label)} stars on ${esc(name)} lit">
            <div class="bar-fill" style="width:${pct}%"></div>
          </div>
          <div class="ach-grid" id="${esc(bodyId)}"${open ? "" : " hidden"}></div>
        </section>`);
      }

      const pct = cMax ? Math.round(cLit / cMax * 100) : 0;
      consoles.push(`<div class="lib-console" data-platform="${esc(name)}" data-key="${esc(c.key)}"
          data-open="${consoleOpen ? 1 : 0}">
        <button type="button" class="lib-console-head" aria-expanded="${consoleOpen}"
          aria-controls="ach-worlds-${esc(c.key)}">
          <span class="lib-console-name">${esc(name)}</span>
          <span class="lib-console-meta">
            <span class="lib-console-worlds">${cWorlds} world${cWorlds === 1 ? "" : "s"} · </span>` +
          `<span>${cLit} of ${cMax} stars</span>
          </span>
          <span class="lib-console-pct">${pct}%</span>
          <span class="lib-console-caret" aria-hidden="true"></span>
        </button>
        <div class="lib-worlds" id="ach-worlds-${esc(c.key)}"${consoleOpen ? "" : " hidden"}>
          ${worlds.join("")}
        </div>
      </div>`);
    }

    if (!consoles.length) continue;
    sections.push(`<section class="lib-era" aria-labelledby="ach-era-${esc(era.id)}">
      <div class="lib-era-head" id="ach-era-${esc(era.id)}">
        <span class="lib-era-name">${esc(era.label)}</span>
        <span class="lib-era-meta">${consoles.length} console${consoles.length === 1 ? "" : "s"} · ` +
        `${eraWorlds} worlds · ${eraTitles} titles
          <span class="lib-era-done">· ${eraLit} of ${eraMax} stars</span></span>
      </div>
      ${consoles.join("")}
    </section>`);
  }

  host.innerHTML = sections.join("") ||
    '<p class="ach-missing">No titles in scope.</p>';

  // A world that was left open gets its cards back immediately, so a re-render never empties
  // the shelf you are reading.
  host.querySelectorAll('.lib-world[data-open="1"] .ach-grid').forEach(fillAchWorld);

  host.querySelectorAll(".lib-console-head").forEach(btn =>
    btn.addEventListener("click", () => {
      const box = btn.closest(".lib-console");
      const list = box.querySelector(".lib-worlds");
      const open = list.hidden;
      list.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      box.dataset.open = open ? "1" : "0";
      // Only a console you opened on this tab is remembered; shutting the last one clears it,
      // so a tab nobody has touched arrives with all five shut.
      if (open) localStorage.setItem(ACH_CONSOLE_KEY, box.dataset.key);
      else if (localStorage.getItem(ACH_CONSOLE_KEY) === box.dataset.key)
        localStorage.removeItem(ACH_CONSOLE_KEY);
      if (!open) return;
      host.querySelectorAll(".lib-console").forEach(other => {
        if (other === box) return;
        other.dataset.open = "0";
        const l = other.querySelector(".lib-worlds"); if (l) l.hidden = true;
        const h = other.querySelector(".lib-console-head"); if (h) h.setAttribute("aria-expanded", "false");
      });
    }));

  host.querySelectorAll(".lib-world-toggle").forEach(btn =>
    btn.addEventListener("click", () => {
      const sec = btn.closest(".lib-world");
      const box = btn.closest(".lib-console");
      const grid = sec.querySelector(".ach-grid");
      const open = grid.hidden;
      const state = achWorldState();
      if (open) box.querySelectorAll(".lib-world").forEach(other => {
        if (other === sec) return;
        other.dataset.open = "0";
        const g = other.querySelector(".ach-grid"); if (g) g.hidden = true;
        const b = other.querySelector(".lib-world-toggle"); if (b) b.setAttribute("aria-expanded", "false");
        state[other.dataset.key] = 0;
      });
      if (open) fillAchWorld(grid);
      grid.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      sec.dataset.open = open ? "1" : "0";
      state[sec.dataset.key] = open ? 1 : 0;
      localStorage.setItem(ACH_WORLD_KEY, JSON.stringify(state));
    }));

  wireAchDioramaButtons(host);

  // The wing reads the same three picks; if it has been opened once, tell it the stars moved.
  const wing = $("#ach-wing");
  if (wing && wing.open) mountDioramaWing();

  if (status) {
    const parts = [`${allFilled} of ${allTitles} titles carry three picks`];
    if (allUnmatched) parts.push(`${allUnmatched} unmatched on RA`);
    parts.push(`${allLit} of ${allMax} stars lit`);
    status.textContent = parts.join(" · ");
    status.className = "ach-status" + (allFilled === allTitles ? " ok" : "");
  }
  // Tell the Journey map its stars may have changed.
  const f = document.getElementById("journey-frame");
  if (f && f.contentWindow) f.contentWindow.postMessage({ type: "rgj-ach" }, "*");
}

function renderSync() {
  if (locked()) return;          // signed out: the gate is the whole page
  $("#sync-last").textContent = state.lastSync ? new Date(state.lastSync).toLocaleString() : "never";
  $("#sync-queued").textContent = state.queued.length;
  // The linked volume owns the identity; the config value is only a fallback for the
  // cloud-push label when no card is linked (sdcard.js overwrites this once a marker loads).
  $("#sync-device").textContent = linkedDeviceId() || "none linked yet";
  renderAuth();
  renderRA();
}

/* Header identity. There are two kinds of session — a RetroAchievements account
   (the real one, which knows the player) and a Supabase account (optional backend) —
   and the header should say which, and whose progress is on screen.
   The header itself is one avatar circle: everything else (the name, the profile link,
   switching account, signing out) lives in the menu behind it, so a phone spends one
   small control on identity instead of a name pill and a full-size button. */
function renderAuth() {
  const box = $("#auth-box");
  if (!box) return;
  const id = (typeof IDENT !== "undefined") ? IDENT : null;
  const raOn = !!(id && id.signedIn());
  const who = raOn ? id.name() : "";
  const picUrl = raOn ? id.pic() : "";

  const toggle = $("#auth-toggle");
  const img = $("#auth-pic");
  const initial = $("#auth-initial");
  if (toggle) {
    toggle.classList.toggle("signed-in", raOn);
    toggle.classList.toggle("has-pic", !!(raOn && picUrl));
    toggle.title = raOn ? `${who} — RetroAchievements account` : "Not signed in";
    toggle.setAttribute("aria-label", raOn
      ? `Account menu — signed in as ${who}`
      : "Account menu — not signed in, tap to sign in");
  }
  if (img) {
    img.hidden = !(raOn && picUrl);      // no avatar on the account: fall back to the initial
    if (raOn && picUrl) img.src = picUrl;
    // A picture that will not load is worse than a letter: fall back to the initial.
    img.onerror = () => { img.hidden = true; toggle?.classList.remove("has-pic"); };
  }
  if (initial) initial.textContent = raOn ? (who.trim().charAt(0) || "?").toUpperCase() : "";

  const name = $("#auth-menu-name");
  const sub = $("#auth-menu-sub");
  if (name) name.textContent = raOn ? who : "Not signed in";
  if (sub) sub.textContent = raOn
    ? "RetroAchievements account"
    : "Sign in to load your journey";

  const profile = $("#auth-profile");
  if (profile) {
    profile.hidden = !raOn;
    if (raOn) profile.href = `https://retroachievements.org/user/${encodeURIComponent(who)}`;
  }
  const sw = $("#auth-switch");
  if (sw) sw.hidden = !raOn;
  const btn = $("#btn-signin");
  if (btn) {
    btn.textContent = raOn ? "Sign out" : "Sign in";
    btn.classList.toggle("auth-menu-primary", !raOn);   // only "Sign in" is the loud one
  }
}

/* The account menu: open on the avatar, close on Escape, on a click outside, or on
   choosing something. Kept tiny and local — no dialog, no page height. */
function setAuthMenu(open) {
  const menu = $("#auth-menu");
  const toggle = $("#auth-toggle");
  if (!menu || !toggle) return;
  const wasOpen = !menu.hidden;
  menu.hidden = !open;
  toggle.setAttribute("aria-expanded", String(!!open));
  if (open) {
    const first = menu.querySelector(".auth-menu-item:not([hidden])");
    if (first) first.focus({ preventScroll: true });
  } else if (wasOpen && menu.contains(document.activeElement)) {
    // Closing with Escape must not leave focus on a control nobody can see.
    toggle.focus({ preventScroll: true });
  }
}
function closeAuthMenu() { setAuthMenu(false); }

$("#auth-toggle")?.addEventListener("click", (e) => {
  e.stopPropagation();
  setAuthMenu($("#auth-menu").hidden);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest || !e.target.closest("#auth-box")) closeAuthMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#auth-menu")?.hidden) closeAuthMenu();
  if (!$("#map-menu")?.hidden) closeMapMenu();
});


/* ------------------------------------------------------------------ */
/* The gate: signed out means no progress on screen at all             */
/* ------------------------------------------------------------------ */

// True when there is no verified RetroAchievements session. A Supabase session alone
// is not an identity — it cannot read RA progress, so it does not unlock the page.
function locked() {
  return !(typeof IDENT !== "undefined" && IDENT.signedIn());
}

// Locking hides the tabs and panels and raises the sign-in card. It also drops the
// Journey map's document, so a signed-out page holds no progress anywhere — not in the
// DOM, not in a cached iframe.
let gated = false;
function applyGate() {
  const lock = locked();
  document.body.classList.toggle("locked", lock);
  const gate = $("#auth-gate");
  if (gate) gate.hidden = !lock;
  if (!lock) { gated = false; return; }
  paintAccounts();
  if (gated) return;            // already blanked; nothing to do on re-render
  gated = true;

  // Wipe what a previous session left on screen. Belt and braces: the panels are hidden
  // by CSS as well, so this is not what keeps progress private — it keeps it out of the
  // page source too.
  const f = $("#journey-frame");
  if (f) {
    if (f.dataset.loaded) { f.dataset.loaded = ""; navigateFrame(f, "about:blank"); }
    setMapLoading(false);
  }
  const set = (sel, txt) => { const el = $(sel); if (el) el.textContent = txt; };
  set("#stat-overall", "—"); set("#stat-completed", "—");
  set("#stat-playing", "—"); set("#stat-unlocks", "—");
  const clear = (sel) => { const el = $(sel); if (el) el.innerHTML = ""; };
  clear("#genre-bars"); clear("#platform-bars"); clear("#recent-unlocks");
  clear("#library-worlds"); clear("#ach-groups"); clear("#sync-log");
  set("#library-count", "Sign in to see the library.");
  set("#who-line", "");
  const who = $("#who-line"); if (who) who.hidden = true;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ------------------------------------------------------------------ */
/* Interactions                                                        */
/* ------------------------------------------------------------------ */

function cycleStatus(id) {
  const order = ["locked", "playing", "completed"];
  const cur = state.statuses[id] || "locked";
  const next = order[(order.indexOf(cur) + 1) % order.length];
  if (next === "locked") delete state.statuses[id]; else state.statuses[id] = next;
  // Manual progress changes are queued locally like unlock events (offline-first).
  if (next === "completed") {
    const g = gameById(id);
    state.queued.push({
      game_hash: hashGame(g), achievement_id: "manual_complete",
      timestamp: Math.floor(Date.now() / 1000), hardcore: true
    });
  }
  saveState(); render();
}

// Deterministic game hash (spec: "serialize execution records locally using secure hashes").
function hashGame(g) {
  let h = 5381;
  for (const c of `${g.genre}|${g.platform}|${g.title}`) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return h.toString(16).padStart(8, "0").repeat(4).slice(0, 32);
}

document.querySelectorAll(".tab").forEach(t =>
  t.addEventListener("click", () => {
    const wasActive = t.classList.contains("active");
    document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x === t));
    document.querySelectorAll(".panel").forEach(p =>
      p.classList.toggle("active", p.id === `panel-${t.dataset.tab}`));
    // The journey map is the one panel that wants the full width of the window.
    document.querySelector("main").classList.toggle("wide", t.dataset.tab === "journey");
    // Journey stops the page scrolling, so a scroll position left behind by the last tab (a long
    // Library, say) would be stuck there for good: the header sits above the viewport and
    // overflow:hidden leaves nothing to scroll back with, so the Journey tab — the picker's
    // handle — is gone. Come up to the top before the map takes the window.
    if (t.dataset.tab === "journey" && (window.scrollX || window.scrollY)) window.scrollTo(0, 0);
    document.body.classList.toggle("journey-view", t.dataset.tab === "journey");
    if (t.dataset.tab === "journey") {
      loadJourney(); requestAnimationFrame(sizeJourneyFrame); requestAnimationFrame(settleJourneyMap);
      // Tapping Journey is how you choose a world: arriving on the tab opens the picker, and
      // tapping the tab you are already on puts it away again.
      if (wasActive) toggleMapMenu(); else setMapMenu(true);
    } else {
      closeMapMenu();
    }
  }));

// Journey maps: one per genre per platform. Each is a self-contained document with the
// world map and every game's artwork inlined as data URIs (13 MB for Action, 2 MB for
// Adventure), so none of them join the page payload until the tab is used.
const JOURNEY_MAPS = [
  {
    id: "nes-action",
    label: "NES · Action",
    platform: "NES",
    genre: "Action",
    file: "journey-map.html",
    marker: "Retro Gaming Journey",
    sea: "#059299",
    blurb: "The NES action route as one continuous trail — twenty path points from the Contra " +
           "jungle to the final fortress, each with its own artwork and three achievement tiers.",
  },
  {
    id: "nes-adventure",
    label: "NES · Adventure",
    platform: "NES",
    genre: "Adventure",
    file: "journey-map-adventure.html",
    marker: "Journey Map 4",
    sea: "#2ea7af",
    blurb: "The NES adventure route — Zelda to Kid Icarus across one continuous overworld, every " +
           "point standing on its own themed corner of the island, in a single clean serpentine.",
  },
  {
    id: "nes-rpg",
    label: "NES · RPG",
    platform: "NES",
    genre: "RPG",
    file: "journey-map-rpg.html",
    marker: "Journey Map 5",
    sea: "#388f99",
    blurb: "The NES role-playing route — Final Fantasy to Tombs & Treasure over a fantasy overworld " +
           "of castles, dragon keeps, desert palaces and dungeon mazes, one region per game.",
  },
  {
    id: "nes-puzzle",
    label: "NES · Puzzle",
    platform: "NES",
    genre: "Puzzle",
    file: "journey-map-puzzle.html",
    marker: "Journey Map 6",
    sea: "#299ba5",
    blurb: "The NES puzzle route — Tetris to Bomberman II through a world of block towers, capsule " +
           "labs, cookie factories and bomb yards, each puzzle palace its own region.",
  },
  {
    id: "nes-vn",
    label: "NES · Adventure Games",
    platform: "NES",
    genre: "Adventure Games",
    file: "journey-map-vn.html",
    marker: "Journey Map 7",
    sea: "#179baa",
    blurb: "The NES point-and-click route — Shadowgate to Home Alone across a mystery island of " +
           "haunted mansions, neon crime cities, jungle temples and time-travel clock towers.",
  },

  // SEGA Genesis: the same five-genre structure, twenty points each, built from the same
  // template as the NES worlds. Every point is a Genesis *cartridge*: Mega CD discs are a
  // different console (RA 9, not 1) and no longer appear on these maps.
  {
    id: "genesis-action",
    label: "Genesis · Action",
    platform: "Genesis",
    genre: "Action",
    file: "journey-map-genesis-action.html",
    marker: "SEGA Genesis Action",
    sea: "#0a6f7d",
    blurb: "The Genesis action route — Sonic to Dynamite Headdy across one coastline of casino " +
           "night, rocket gantries, bone deserts and a castle on the ridge, twenty points in a " +
           "single unbroken trail.",
  },
  {
    id: "genesis-adventure",
    label: "Genesis · Adventure",
    platform: "Genesis",
    genre: "Adventure",
    file: "journey-map-genesis-adventure.html",
    marker: "SEGA Genesis Adventure",
    sea: "#1f8fa8",
    blurb: "The Genesis adventure route — Pirates! Gold to Crusader of Centy over an island of " +
           "jungle temples, neon piers, pirate coves and a mountainside castle.",
  },
  {
    id: "genesis-rpg",
    label: "Genesis · RPG",
    platform: "Genesis",
    genre: "RPG",
    file: "journey-map-genesis-rpg.html",
    marker: "SEGA Genesis RPG",
    sea: "#2a6f89",
    blurb: "The Genesis role-playing route — Phantasy Star II to Rings of Power across towers, " +
           "desert shrines, drowned ruins and dungeon keeps, one region per game.",
  },
  {
    id: "genesis-puzzle",
    label: "Genesis · Puzzle",
    platform: "Genesis",
    genre: "Puzzle",
    file: "journey-map-genesis-puzzle.html",
    marker: "SEGA Genesis Puzzle",
    sea: "#176d7a",
    blurb: "The Genesis puzzle route — Columns III to Shanghai II through a world of bean labs, " +
           "marble runs, cargo yards and block temples.",
  },
  {
    id: "genesis-vn",
    label: "Genesis · Adventure Games",
    platform: "Genesis",
    genre: "Adventure Games",
    file: "journey-map-genesis-vn.html",
    marker: "SEGA Genesis Adventure Games",
    sea: "#1b2a5e",
    blurb: "The Genesis point-and-click route — ToeJam & Earl to Gargoyles down a rainy neon " +
           "boulevard of haunted houses, arcades and sandworm deserts, twenty cartridge " +
           "releases in a single unbroken trail.",
  },

  // TurboGrafx-16: HuCards only (2026-12-18: the CD releases left the library, so every
  // point here carries a real card scan; five worlds, thirteen points each).
  {
    id: "tg16-action",
    label: "TurboGrafx-16 · Action",
    platform: "TurboGrafx-16",
    genre: "Action",
    file: "journey-map-tg16-action.html",
    marker: "TurboGrafx-16 Action",
    sea: "#0f6b74",
    blurb: "The TurboGrafx-16 action route — Bloody Wolf to Legendary Axe across one island of " +
           "caveman cliffs, neon sky-cities, orbital cannon emplacements and alien hives, thirteen " +
           "points in a single unbroken trail.",
  },
  {
    id: "tg16-adventure",
    label: "TurboGrafx-16 · Adventure",
    platform: "TurboGrafx-16",
    genre: "Adventure",
    file: "journey-map-tg16-adventure.html",
    marker: "TurboGrafx-16 Adventure",
    sea: "#1b8ea8",
    blurb: "The TurboGrafx-16 adventure route — Neutopia II to Dragon's Curse over an island of " +
           "shrine gateways, dungeon mouths, a harbour lighthouse and a snowy rope bridge.",
  },
  {
    id: "tg16-rpg",
    label: "TurboGrafx-16 · RPG",
    platform: "TurboGrafx-16",
    genre: "RPG",
    file: "journey-map-tg16-rpg.html",
    marker: "TurboGrafx-16 RPG",
    sea: "#266f8b",
    blurb: "The TurboGrafx-16 role-playing route — Dungeon Explorer to Shockman across " +
           "standing stones, a glowing world tree, dungeons, keeps and a dragon's roost.",
  },
  {
    id: "tg16-puzzle",
    label: "TurboGrafx-16 · Puzzle",
    platform: "TurboGrafx-16",
    genre: "Puzzle",
    file: "journey-map-tg16-puzzle.html",
    marker: "TurboGrafx-16 Puzzle",
    sea: "#15707c",
    blurb: "The TurboGrafx-16 puzzle route — Tricky Kick to Time Cruise past two pinball caverns, " +
           "bomb yards, a bean tower and a field of rotating rods.",
  },
  {
    id: "tg16-vn",
    label: "TurboGrafx-16 · Adventure Games",
    platform: "TurboGrafx-16",
    genre: "Adventure Games",
    file: "journey-map-tg16-vn.html",
    marker: "TurboGrafx-16 Adventure Games",
    sea: "#161c46",
    blurb: "The TurboGrafx-16 point-and-click route — J.J. & Jeff to Keith Courage down a neon " +
           "night island of detective offices, portcullis gates, a circus and a sunken submarine.",
  },

  // Sega Master System: no cartridge scan set exists for the Mark III anywhere we can verify,
  // so each card has two sides — the retail box and the game's own title screen.
  {
    id: "sms-action",
    label: "Master System · Action",
    platform: "Sega Master System",
    genre: "Action",
    file: "journey-map-sms-action.html",
    marker: "Sega Master System Action",
    sea: "#0d7ba8",
    blurb: "The Master System action route — Psychic World to R-Type across a green island of " +
           "jungle shrines, a rocket pad, a castle keep, a carnival, a haunted graveyard, an oil " +
           "works and a live volcano, twenty points in one unbroken trail.",
  },
  {
    id: "sms-adventure",
    label: "Master System · Adventure",
    platform: "Sega Master System",
    genre: "Adventure",
    file: "journey-map-sms-adventure.html",
    marker: "Sega Master System Adventure",
    sea: "#17788a",
    blurb: "The Master System adventure route — The Addams Family to Rastan over a forest island " +
           "of a crypt gate, a dragon's skull, waterfalls, a hedge maze, a snowbound pass and a " +
           "rope bridge.",
  },
  {
    id: "sms-rpg",
    label: "Master System · RPG",
    platform: "Sega Master System",
    genre: "RPG",
    file: "journey-map-sms-rpg.html",
    marker: "Sega Master System RPG",
    sea: "#2a6a86",
    blurb: "The Master System role-playing route — Heroes of the Lance to Gain Ground across a " +
           "violet desert of standing stones, a crashed ship, a pyramid, a floating castle, a " +
           "wizard's tower, an ice palace and a colosseum.",
  },
  {
    id: "sms-puzzle",
    label: "Master System · Puzzle",
    platform: "Sega Master System",
    genre: "Puzzle",
    file: "journey-map-sms-puzzle.html",
    marker: "Sega Master System Puzzle",
    sea: "#137a86",
    blurb: "The Master System puzzle route — Fire & Ice to Fantasy Zone: The Maze through a " +
           "turquoise archipelago of crystal caves, a stacked gem column, a bean tower, a " +
           "pinball ramp, a hedge maze and a mahjong quarry.",
  },
  {
    id: "sms-vn",
    label: "Master System · Adventure Games",
    platform: "Sega Master System",
    genre: "Adventure Games",
    file: "journey-map-sms-vn.html",
    marker: "Sega Master System Adventure Games",
    sea: "#141a3c",
    blurb: "The Master System point-and-click route — Back to the Future Part II to Chapolim x " +
           "Dracula down a moonlit island of a detective office, a clock tower, a haunted mansion, " +
           "a theatre, a windmill and a stone circle.",
  },

  // Super Nintendo: the platform is being built genre by genre. Each world is one continuous
  // SNES-flavoured landmass; every point is a genuine SNES cartridge release (RA console 3).
  {
    id: "snes-action",
    label: "SNES · Action",
    platform: "SNES",
    genre: "Action",
    file: "journey-map-snes-action.html",
    marker: "SNES Action",
    sea: "#0f2340",
    blurb: "The SNES action route — Hagane to Wild Guns across one island that runs from a Wild " +
           "West railhead and a Japanese temple, through snowy sawmill country and a boxing " +
           "arena, out to a starfield spaceport, then back through lava, neon and ironworks.",
  },
  {
    id: "snes-adventure",
    label: "SNES · Adventure",
    platform: "SNES",
    genre: "Adventure",
    file: "journey-map-snes-adventure.html",
    marker: "SNES Adventure",
    sea: "#101f3a",
    blurb: "The SNES adventure route — ActRaiser to Zombies Ate My Neighbors across a single " +
           "land where a sky citadel gives way to a jungle temple, a sunken ship and a frozen " +
           "peak, then down through ghost towns and caverns to a haunted suburb at dusk.",
  },
  {
    id: "snes-rpg",
    label: "SNES · RPG",
    platform: "SNES",
    genre: "RPG",
    file: "journey-map-snes-rpg.html",
    marker: "SNES RPG",
    sea: "#101a3c",
    blurb: "The SNES RPG route — Bahamut Lagoon to Chrono Trigger across one continent: " +
           "floating islands and a siege, a neon city and an inventor's yard, a black queen's " +
           "camp, a cloud-borne castle, a village that doubles itself, a tree of mana and a " +
           "clock hanging inside a gate of time.",
  },
  {
    id: "snes-puzzle",
    label: "SNES · Puzzle",
    platform: "SNES",
    genre: "Puzzle",
    file: "journey-map-snes-puzzle.html",
    marker: "SNES Puzzle",
    sea: "#0d2b46",
    blurb: "The SNES puzzle route — Tetris Attack to Pieces across a single bright island: " +
           "a tower of rainbow blocks, a well of jelly blobs and a capsule clinic, then frozen " +
           "ghosts and a Viking coast, a lemming meadow and a bomb arena, a dot maze, a cookie " +
           "shrine and a jigsaw shore.",
  },
  {
    id: "snes-adventure-games",
    label: "SNES · Adventure Games",
    platform: "SNES",
    genre: "Adventure Games",
    file: "journey-map-snes-adventure-games.html",
    marker: "SNES Adventure Games",
    sea: "#0b1226",
    blurb: "The SNES point-and-click route — Clock Tower to Metal Max 2 across one moonlit " +
           "island: a raven-topped clock tower, a pumpkin-lit street, a windmill and a rose " +
           "garden, a ruined school, a painted wonderland, a burning office block, a troll's " +
           "bridge and a desert of wrecked tanks. Thirteen points, because that is how many " +
           "authentic SNES adventures exist.",
  },
];
const JOURNEY_MAP_VERSION = "iter29";
/* Per-map cache buster. tools/stamp-maps.py writes a hash of each map's own bytes
   to js/map-versions.js, so editing a world changes its URL and the browser cannot
   keep serving the old one from GitHub Pages' 10-minute HTML cache. Falls back to
   the constant when that file is absent (e.g. opened locally over file://). */
function mapVersion(file) {
  const stamped = window.MAP_VERSIONS && window.MAP_VERSIONS[file];
  return stamped || JOURNEY_MAP_VERSION;
}
/* The version file is the one thing a browser must never hold on to: it is what says every
   map has changed. js/map-versions.js is a plain script tag, and GitHub Pages caches JS for
   ten minutes, so the browser could keep the old hashes — and with them the old map URLs —
   exactly when a new map has just shipped, and a tab left open for hours never asks again.
   So the JSON twin is re-read from the network (cache:"no-store" bypasses the HTTP cache)
   whenever a map is loaded, at most once every 45 s, and the iframe waits for the answer. */
let mapVersionsFresh = Promise.resolve();
let mapVersionsAt = 0;
function refreshMapVersions() {
  const now = Date.now();
  if (now - mapVersionsAt < 45000) return mapVersionsFresh;
  mapVersionsAt = now;
  try {
    mapVersionsFresh = fetch("js/map-versions.json", { cache: "no-store" })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (j && typeof j === "object") {
          window.MAP_VERSIONS = Object.assign({}, window.MAP_VERSIONS, j);
        }
      })
      .catch(() => {});   // offline, file://, or no JSON twin: keep the stamped copy
  } catch (e) { /* no fetch here: keep the stamped copy */ }
  return mapVersionsFresh;
}
const JOURNEY_MAP_KEY = "rgj.journeyMap";

function currentJourneyMap() {
  const saved = localStorage.getItem(JOURNEY_MAP_KEY);
  return JOURNEY_MAPS.find(m => m.id === saved) || JOURNEY_MAPS[0];
}

// Which platform group sits open in the picker. Kept per browser so a returning player sees the
// console they were last in rather than always NES.
const WORLD_OPEN_KEY = "rgj.worldOpen";

// Which worlds (genres) sit open inside the library, keyed "<platform>|<genre>" so a folding is
// remembered only where it was made. Only worlds the reader actually opened or shut are stored;
// everything absent is shut, so the library always arrives as collapsed genres — progress does
// not fling a drawer open at you, and what you opened last time is where you resume.
const LIB_WORLD_KEY = "rgj.libWorlds";

// Which console is open in the library. Set only when a console row is clicked on this tab, and
// cleared when the last one is shut; absent means every console (and so every genre) is collapsed.
const LIB_CONSOLE_KEY = "rgj.libConsole";
function libWorldState() {
  try {
    const raw = JSON.parse(localStorage.getItem(LIB_WORLD_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}

// The picker's top level is the hardware era, because that is how these consoles are talked
// about: an 8-bit world and a 16-bit world are different things to sit down with. The
// TurboGrafx-16 has an 8-bit CPU under a 16-bit video chip and was sold against the Genesis and
// SNES, so it sits with its competition rather than with the NES.
const PLATFORM_ERAS = [
  { id: "8bit", label: "8-bit", platforms: ["NES", "Sega Master System"] },
  { id: "16bit", label: "16-bit", platforms: ["Genesis", "TurboGrafx-16", "SNES"] },
];
function platformEra(platform) {
  return PLATFORM_ERAS.find(e => e.platforms.includes(platform)) ||
         { id: "other", label: "Other", platforms: [] };
}

// Eras, then the platforms inside them, then the genres inside those. A platform with no era
// listed still appears, under "Other", rather than quietly vanishing from the picker.
function mapGroups() {
  const order = PLATFORM_ERAS.flatMap(e => e.platforms);
  const rank = p => { const i = order.indexOf(p); return i < 0 ? order.length : i; };
  const platforms = [];
  for (const m of JOURNEY_MAPS) {
    let g = platforms.find(x => x.platform === m.platform);
    if (!g) platforms.push(g = { platform: m.platform, maps: [] });
    g.maps.push(m);
  }
  platforms.sort((a, b) => rank(a.platform) - rank(b.platform));
  const eras = [];
  for (const g of platforms) {
    const e = platformEra(g.platform);
    let bucket = eras.find(x => x.id === e.id);
    if (!bucket) eras.push(bucket = { id: e.id, label: e.label, groups: [] });
    bucket.groups.push(g);
  }
  return eras;
}

function renderMapPicker() {
  const bodyEl = document.getElementById("wm-body");
  if (!bodyEl) return;
  const active = currentJourneyMap();
  const cur = document.getElementById("wm-current");
  if (cur) cur.textContent = active.label;
  setBlurb(active);

  const eras = mapGroups();
  const everyPlatform = eras.flatMap(e => e.groups);
  // The console holding the current world is ALWAYS open. Without that the picker contradicted
  // its own header: it read "Genesis · Adventure Games" above a list with NES flung open and no
  // tick anywhere, because the last console *opened* (in the library, say) was not the console
  // the map was in. The console you last opened stays open beside it — the library hands one
  // over — so remembering where you were browsing still works, but the tick is never hidden.
  const savedOpen = localStorage.getItem(WORLD_OPEN_KEY);
  const openers = new Set([active.platform]);
  if (everyPlatform.some(g => g.platform === savedOpen)) openers.add(savedOpen);

  // Three levels: the era is the heading, the console under it is the row you open, and the
  // worlds inside that are the genres. One genre list per console keeps a second console from
  // turning the menu into a long flat wall.
  bodyEl.innerHTML = eras.map(e => {
    const eid = `wm-era-${e.id}`;
    return `<div class="wm-era" role="group" aria-labelledby="${eid}">
      <div class="wm-era-head" id="${eid}">
        <span class="wm-era-name">${esc(e.label)}</span>
        <span class="wm-era-meta">${e.groups.length} console${e.groups.length === 1 ? "" : "s"}</span>
      </div>
      ${e.groups.map(g => {
        const isOpen = openers.has(g.platform);
        const id = `wm-genres-${g.platform.replace(/\W+/g, "-")}`;
        return `<div class="wm-group" data-platform="${esc(g.platform)}">
          <button type="button" class="wm-platform" aria-expanded="${isOpen}" aria-controls="${id}">
            <span class="wm-platform-name">${esc(g.platform)}</span>
            <span class="wm-platform-meta">${g.maps.length} world${g.maps.length === 1 ? "" : "s"}</span>
            <span class="wm-platform-caret" aria-hidden="true"></span>
          </button>
          <div class="wm-genres" id="${id}"${isOpen ? "" : " hidden"}>
            ${g.maps.map(m => {
              const short = m.label.split("·").pop().trim();
              const on = m.id === active.id;
              return `<button type="button" class="wm-genre${on ? " active" : ""}" data-map="${esc(m.id)}"
                        ${on ? 'aria-current="true"' : ""}>
                        <span class="wm-genre-name">${esc(short)}</span>
                        <span class="wm-tick" aria-hidden="true">${on ? "✓" : ""}</span>
                      </button>`;
            }).join("")}
          </div>
        </div>`;
      }).join("")}
    </div>`;
  }).join("");

  // Pointing at a world tells you what is in it, without opening it. Leaving the list puts the
  // current world's own blurb back, so the note under the picker never disagrees with its header.
  bodyEl.onmouseleave = () => setBlurb(active);

  bodyEl.querySelectorAll(".wm-platform").forEach(btn =>
    btn.addEventListener("click", () => toggleWorldGroup(btn.closest(".wm-group"))));
  bodyEl.querySelectorAll(".wm-genre").forEach(item => {
    item.addEventListener("click", () => { closeMapMenu(); selectJourneyMap(item.dataset.map); });
    const m = JOURNEY_MAPS.find(x => x.id === item.dataset.map);
    if (m) ["mouseenter", "focus"].forEach(ev =>
      item.addEventListener(ev, () => setBlurb(m)));
  });
}

function setBlurb(map) {
  const blurb = document.getElementById("map-blurb");
  if (blurb) blurb.textContent = map.blurb || "";
}

function toggleWorldGroup(group) {
  if (!group) return;
  const btn = group.querySelector(".wm-platform");
  const genres = group.querySelector(".wm-genres");
  if (!btn || !genres) return;
  const open = genres.hidden;
  genres.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  if (open) localStorage.setItem(WORLD_OPEN_KEY, group.dataset.platform);
}

// The menu is fixed-position under the Journey tab, measured on open. Fixed rather than absolute
// because the tab row scrolls sideways on a phone, and an absolutely positioned child of a
// scrolling row gets clipped.
function positionMapMenu() {
  const menu = document.getElementById("map-menu");
  const tab = document.querySelector('.tab[data-tab="journey"]');
  if (!menu || !tab) return;
  const r = tab.getBoundingClientRect();
  const vw = window.innerWidth;
  const margin = 8;
  const full = vw <= 640;
  const width = full ? vw - margin * 2 : Math.min(280, vw - margin * 2);
  menu.style.width = width + "px";
  const left = full
    ? margin
    : Math.max(margin, Math.min(Math.round(r.left), vw - width - margin));
  menu.style.left = left + "px";
  // Never above the top of the window, whatever the anchor says — a menu that opens off-screen
  // looks exactly like a menu that did not open.
  const top = Math.max(margin, Math.round(r.bottom + 6));
  menu.style.top = top + "px";
  menu.style.maxHeight = Math.max(220, window.innerHeight - top - 18) + "px";
}

function setMapMenu(open) {
  const menu = document.getElementById("map-menu");
  const scrim = document.getElementById("map-scrim");
  const tab = document.querySelector('.tab[data-tab="journey"]');
  if (!menu || !tab) return;
  const wasOpen = !menu.hidden;
  menu.hidden = !open;
  if (scrim) scrim.hidden = !open;
  tab.setAttribute("aria-expanded", String(!!open));
  if (open) {
    // The picker hangs off the Journey tab, so it can only hang where the tab is. If the page is
    // scrolled the tab is above the viewport and the menu opens off-screen with it: put the header
    // back on screen first, then measure it.
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    renderMapPicker();
    // The head sticks to the top of a scrolling menu, so the world you are in stays named while you
    // read down a long console list. The era headings stick underneath it, which needs its height.
    const head = menu.querySelector(".wm-head");
    if (head) menu.style.setProperty("--wm-head-h", head.offsetHeight + "px");
    positionMapMenu();
    const on = menu.querySelector(".wm-genre.active") || menu.querySelector(".wm-genre");
    if (on) {
      on.focus({ preventScroll: true });
      // On a phone the menu scrolls, and the current world can sit below the fold. Bring its row
      // into view without moving the page behind it.
      const r = on.getBoundingClientRect(), mr = menu.getBoundingClientRect();
      if (r.top < mr.top + 8) menu.scrollTop += r.top - mr.top - 40;
      else if (r.bottom > mr.bottom - 8) menu.scrollTop += r.bottom - mr.bottom + 40;
    }
  } else if (wasOpen && menu.contains(document.activeElement)) {
    tab.focus({ preventScroll: true });
  }
}
function closeMapMenu() { setMapMenu(false); }
function toggleMapMenu() { setMapMenu(document.getElementById("map-menu").hidden); }

document.getElementById("map-scrim")?.addEventListener("click", closeMapMenu);

// A resize or a turn of the phone moves the tab the menu hangs from, and the measurement would
// be stale — so put it away rather than leave it floating in the wrong place.
window.addEventListener("resize", () => { if (!document.getElementById("map-menu")?.hidden) closeMapMenu(); });

document.addEventListener("click", (e) => {
  if (!e.target.closest) return;
  if (e.target.closest(".tab-world") || e.target.closest("#map-menu")) return;
  closeMapMenu();
});


// A map loads the first time the Journey tab is shown, then again whenever a different one is
// picked. Nothing downloads on page load.
//
// Switching worlds must never become a Back stop. Assigning an iframe's src adds an entry to the
// joint session history, so the phone's Back button walked through previously viewed maps instead
// of closing the card that was open on top of the current one. location.replace() swaps the entry
// in place, so Back belongs to the page and to the map card, never to the world you left.
function navigateFrame(f, url) {
  try {
    if (f.contentWindow && f.contentWindow.location) { f.contentWindow.location.replace(url); return; }
  } catch (e) { /* cross-origin or not navigable yet — fall back to the attribute */ }
  f.src = url;
}

let journeyLoaded = false;
function loadJourney(id) {
  const map = JOURNEY_MAPS.find(m => m.id === (id || currentJourneyMap().id)) || JOURNEY_MAPS[0];
  const f = document.getElementById("journey-frame");
  if (!f || f.dataset.loaded === map.id) return;
  setMapLoading(true);
  f.dataset.loaded = map.id;
  f.dataset.retried = "";
  // Wait for the fresh hashes so the frame asks for the map's current URL rather than the
  // one the browser had cached at the last page load.
  refreshMapVersions().then(() => {
    if (f.dataset.loaded !== map.id) return;   // another world was picked while we waited
    navigateFrame(f, `${map.file}?v=${mapVersion(map.file)}`);
  });
  f.title = `Journey map — ${map.platform} ${map.genre}`;
  // Never leave the spinner up forever if a load event never lands.
  clearTimeout(loadJourney.timer);
  loadJourney.timer = setTimeout(() => {
    if (f.dataset.loaded === map.id) setMapLoading(false);
  }, 30000);
  const wrap = f.parentElement;
  if (wrap && map.sea) wrap.style.setProperty("--sea", map.sea);
  journeyLoaded = true;
}

// The Action map is 13 MB of inlined artwork and the rest are ~2 MB, so a switch can take a while.
// Show the loader the instant the pill is clicked, and only clear it once the frame really holds the
// chosen world — comparing the document's own title catches a frame that still shows the old map.
function setMapLoading(on) {
  const wrap = document.querySelector("#panel-journey .journey-frame-wrap");
  if (wrap) wrap.classList.toggle("is-loading", !!on);
}

function journeyFrameLoaded() {
  const f = document.getElementById("journey-frame");
  if (!f) return;
  const want = JOURNEY_MAPS.find(m => m.id === f.dataset.loaded);
  if (!want) { setMapLoading(false); return; }
  // While the frame is navigating it fires load events for the old document, whose title is still
  // the previous world's. Only judge it once the frame actually sits on the requested file.
  let path = "";
  let title = "";
  try {
    path = (f.contentWindow && f.contentWindow.location.pathname) || "";
    title = (f.contentDocument && f.contentDocument.title) || "";
  } catch (e) { return; }
  if (path.indexOf(want.file) === -1) return;
  if (title && want.marker && title.indexOf(want.marker) === -1) {
    // Right world chosen, wrong document in the frame — force one cache-busted reload, then accept.
    if (f.dataset.retried !== want.id) {
      f.dataset.retried = want.id;
      setMapLoading(true);
      navigateFrame(f, `${want.file}?v=${mapVersion(want.file)}&r=${Date.now()}`);
      return;
    }
  }
  f.dataset.retried = "";
  setMapLoading(false);
  prefetchOtherMaps(f.dataset.loaded);
}

// Pull the other worlds into the HTTP cache in idle time so the next switch is instant rather than
// a second wait. Skipped on save-data connections, where bandwidth matters more than snappiness.
let prefetched = false;
function prefetchOtherMaps(activeId) {
  if (prefetched) return;
  prefetched = true;
  const conn = navigator.connection;
  if (conn && conn.saveData) return;
  const queue = JOURNEY_MAPS.filter(m => m.id !== activeId).map(m => m.file);
  const next = () => {
    const file = queue.shift();
    if (!file) return;
    fetch(`${file}?v=${mapVersion(file)}`, { cache: "force-cache", priority: "low" })
      .catch(() => {})
      .finally(() => setTimeout(next, 1500));
  };
  setTimeout(next, 2500);
}

// The map wants all the width it can get, but never more than the height on offer — a 16:9 frame
// taller than the window would cut the bottom row of path points off.
// The map runs the full width of the window, which on a 16:9 screen makes it a shade taller than a
// 1080px window. Rather than shrink it back into side padding, let the page scroll just enough that
// the frame starts at the top of the window — then the whole map sits on screen with nothing wasted.
function settleJourneyMap() {
  // The frame now fits the window, so there is nothing to scroll into place.
}


function sizeJourneyFrame() {
  const wrap = document.querySelector("#panel-journey .journey-frame-wrap");
  if (!wrap || !wrap.offsetParent) return;
  // Fit the window rather than overflow it: take whatever height is left under the header and
  // hand it to the frame. On a desktop screen that works out at 16:9; on a phone a 16:9 strip
  // would be barely 200px tall, so portrait gets the whole height at full width instead — the
  // map pans and pinch-zooms, and a tall frame is what makes it readable.
  const top = wrap.getBoundingClientRect().top + window.scrollY;
  const avail = Math.max(320, window.innerHeight - top - 10);
  const narrow = window.innerWidth <= 820;
  // Measure the panel, not the window: the window includes the padding `main` already spent, and
  // sizing to it pushed the frame 22px past the content edge at 1280, which scrolled the page.
  const maxW = Math.max(240, Math.floor(wrap.parentElement.clientWidth));
  const h = narrow ? avail : Math.min(avail, maxW * 9 / 16);
  wrap.style.height = Math.round(h) + "px";
  wrap.style.width = Math.round(narrow ? maxW : Math.min(h * 16 / 9, maxW)) + "px";
}

window.addEventListener("resize", sizeJourneyFrame);
window.addEventListener("orientationchange", () => setTimeout(sizeJourneyFrame, 200));

function selectJourneyMap(id) {
  const map = JOURNEY_MAPS.find(m => m.id === id);
  if (!map) return;
  localStorage.setItem(JOURNEY_MAP_KEY, id);
  // Picking a world is also picking its console: the picker reopens on the list you last chose
  // from, not on whatever console happened to be open before the choice was made.
  localStorage.setItem(WORLD_OPEN_KEY, map.platform);
  renderMapPicker();
  const panel = document.getElementById("panel-journey");
  if (panel && panel.classList.contains("active")) {
    loadJourney(id);
    // Swapping the iframe's src pulls the page back to the top; settle it again on the new map.
    requestAnimationFrame(sizeJourneyFrame);
  }
}

document.getElementById("journey-frame")
  .addEventListener("load", journeyFrameLoaded);

renderMapPicker();

$("#search").addEventListener("input", (e) => { searchQuery = e.target.value; renderLibrary(); });

/* ------------------------------------------------------------------ */
/* Auth + sync (Supabase)                                              */
/* ------------------------------------------------------------------ */

function logSync(msg, cls = "") {
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString()} — ${msg}`;
  if (cls) li.className = cls;
  $("#sync-log").prepend(li);
}

function initBackend() {
  if (!SUPABASE_CONFIGURED) return;
  if (typeof supabase === "undefined" || !supabase.createClient) {
    logSync("Supabase JS failed to load (offline?) — staying in local mode.", "err");
    return;
  }
  sb = supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);
  sb.auth.getSession().then(({ data }) => {
    if (data?.session) { user = data.session.user; sb.auth.onAuthStateChange((_e, s) => { user = s?.user || null; render(); }); render(); }
  });
}

/* ------------------------------------------------------------------ */
/* Sign-in: the RetroAchievements account is the identity              */
/* ------------------------------------------------------------------ */

function authError(msg) {
  const el = $("#auth-error");
  if (el) el.textContent = msg || "";
}

// After any successful sign-in: load that profile's progress, point the RA layer at
// it, and pull. Everything downstream keys off the session, so this is the only place
// switching accounts has to be handled.
/* Bind the page to an account's stored caches: first claim the pre-account history if
   that is still unowned, then read the profile's own state. Used by both the live
   (verified) and offline (unverified) boot paths, so a laptop with no network still
   shows the right player's progress — and never somebody else's. */
function bindProfile(who) {
  const adopted = adoptLegacyCaches(who);
  state = loadState();
  render();
  const active = document.querySelector(".tab.active");
  if (active && active.dataset.tab === "journey") { loadJourney(); }
  if (adopted.length) logSync("Progress this browser held before accounts were separated was copied " +
    `into this profile (${adopted.length} cache${adopted.length === 1 ? "" : "s"}).`, "ok");
  return adopted;
}

async function enterProfile(quiet, opts) {
  const id = IDENT.current();
  if (!id) return;
  const o = opts || {};
  bindProfile(id.user);
  RA.configure(id.user, id.key);
  render();
  if (!quiet) logSync(`Signed in as ${id.user}. Showing this account's progress.`, "ok");
  if (o.pull === false) return;
  await pullProfile({ quiet: true });
}

// One pull path, used by sign-in, by page load, and by the button in the Sync tab.
async function pullProfile(opts) {
  const o = opts || {};
  if (!RA.configured()) {
    if (!o.quiet) logSync("No RetroAchievements account on this session.", "err");
    return null;
  }
  try {
    const res = await RA.pullIntoState(TRACKED_GAMES, state);
    saveState();
    render();
    // Which of the three picks are earned can only come from RA's per-game detail, so
    // it is fetched here for the games this account has actually played (and cached).
    await markEarnedForPlayed({ force: !!o.force });
    logSync(`RetroAchievements: ${res.applied} game${res.applied === 1 ? "" : "s"} updated ` +
      `(${res.matched} of ${TRACKED_GAMES.length} titles found on RA).`,
      res.applied ? "ok" : undefined);
    return res;
  } catch (err) {
    logSync(`Could not read RetroAchievements: ${err.message}`, "err");
    return null;
  }
}

async function markEarnedForPlayed(opts) {
  if (typeof ACH === "undefined" || !RA.configured()) return 0;
  const o = opts || {};
  // Every title this account has played. Their earned marks come from RA's per-game detail;
  // the fresh window in ACH.ensureEarned (2 min) means a reload is enough to see a new unlock,
  // and the Sync tab's Pull button forces the read.
  const played = TRACKED_GAMES.filter(g => ((state.unlocks || {})[g.id] || {}).count > 0);
  let marked = 0;
  for (const g of played) {
    try {
      const e = await ACH.ensureEarned(g.platform, g.title, { force: !!o.force });
      marked += Object.keys(e || {}).length;
    }
    catch (err) { /* one game's detail must not stop the pull */ }
  }
  if (played.length) renderAchievements();
  return marked;
}

let signingIn = false;

async function doSignIn(user, key, keep) {
  if (signingIn) return false;              // double-click must not fire two verifications
  signingIn = true;
  authError("Checking the account…");
  const btn = $("#auth-submit");
  if (btn) btn.disabled = true;
  try {
    const res = await IDENT.verify(user, key);
    if (!res.ok) { authError(res.error); return false; }
    IDENT.signIn(res.profile.User, String(key).trim(), res.profile.UserPic || "");
    profile = res.profile;
    const dlg = $("#auth-dialog");
    if (dlg && dlg.open) dlg.close();
    authError("");
    $("#auth-ra-key").value = "";
    logSync(`${res.profile.User} · member since ${String(res.profile.MemberSince).slice(0, 10)} · ` +
      `${res.profile.TotalSoftcorePoints || 0} softcore points.`, "ok");
    await enterProfile(false);
    return true;
  } catch (err) {
    authError(`Sign-in failed: ${err && err.message ? err.message : err}`);
    return false;
  } finally {
    signingIn = false;
    if (btn) btn.disabled = false;
  }
}

function doSignOut() {
  const who = IDENT.signedIn() ? IDENT.name() : "";
  IDENT.signOut();
  RA.forget();
  profile = null;
  state = loadState();          // no session: an empty shell, nothing to show
  render();                     // re-locks the page (see applyGate)
  logSync(who ? `Signed out ${who}. That account's progress stays saved on this device.`
              : "Signed out.", "ok");
  paintAccounts();
}

// Device profiles: anyone who has signed in here before, one click back.
// Rendered into the dialog and into the gate card — same list, one source.
function paintAccounts() {
  const hosts = document.querySelectorAll("#auth-accounts, #gate-accounts");
  if (!hosts.length) return;
  const list = (typeof IDENT !== "undefined" ? IDENT.accounts() : [])
    .filter(a => !IDENT.current() || a.user !== IDENT.current().user);
  for (const host of hosts) {
    if (!list.length) { host.innerHTML = ""; host.hidden = true; continue; }
    host.hidden = false;
    host.innerHTML = '<p class="modal-note">On this device before</p>' + list.map(a => `
      <button type="button" class="btn btn-ghost btn-small account-chip" data-account="${esc(a.user)}">
        ${a.pic && typeof IDENT !== "undefined" ? `<img src="${esc(IDENT.picFor(a.pic))}" alt="" onerror="this.remove()">` : ""}
        <span>${esc(a.user)}</span>
      </button>`).join("");
    host.querySelectorAll("[data-account]").forEach(b => b.addEventListener("click", async () => {
      const who = b.dataset.account;
      const acct = IDENT.accounts().find(a => a.user === who);
      if (!acct) return;
      await doSignIn(acct.user, acct.key);
    }));
  }
}

function openSignIn() {
  authError("");
  paintAccounts();
  const dlg = $("#auth-dialog");
  if (dlg && !dlg.open) dlg.showModal();
}

$("#btn-signin").addEventListener("click", async () => {
  closeAuthMenu();
  if (IDENT.signedIn()) { doSignOut(); return; }
  openSignIn();
});

$("#auth-switch")?.addEventListener("click", () => { closeAuthMenu(); openSignIn(); });
$("#auth-profile")?.addEventListener("click", () => closeAuthMenu());

$("#gate-signin").addEventListener("click", openSignIn);

$("#auth-cancel").addEventListener("click", () => $("#auth-dialog").close());

$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if ((e.submitter && e.submitter.value) === "email") {
    const email = e.target.email.value, password = e.target.password.value;
    authError("");
    if (!sb) { authError("Email sign-in needs a Supabase backend — none is configured, so use the RetroAchievements account above."); return; }
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) { authError(error.message); return; }
    user = data.user;
    $("#auth-dialog").close();
    logSync(`Signed in as ${email}.`, "ok");
    render();
    return;
  }
  await doSignIn(e.target.rauser.value, e.target.rakey.value);
});

async function pushQueue() {
  if (!state.queued.length) { logSync("Nothing waiting to upload."); return; }
  if (!sb || !user) {
    logSync(`No online account: ${state.queued.length} achievement(s) stay saved in this browser.`, "err");
    return;
  }
  const rows = state.queued.map(r => ({
    user_id: user.id,
    device_id: linkedDeviceId() || SUPABASE_CONFIG.deviceId,
    game_hash: r.game_hash,
    achievement_id: r.achievement_id,
    timestamp: r.timestamp,
    hardcore: r.hardcore
  }));
  const { error } = await sb.from("achievement_queue").insert(rows);
  if (error) { logSync(`Push failed: ${error.message}`, "err"); return; }
  logSync(`Uploaded ${rows.length} achievement(s).`, "ok");
  state.queued = [];
  state.lastSync = new Date().toISOString();
  saveState(); render();
}

async function pullRemote() {
  if (!sb || !user) { logSync("Downloading from the cloud needs an online account.", "err"); return; }
  const { data, error } = await sb.from("achievement_queue")
    .select("game_hash, achievement_id, timestamp, hardcore").eq("user_id", user.id);
  if (error) { logSync(`Download failed: ${error.message}`, "err"); return; }
  for (const r of data || []) {
    const key = r.game_hash;
    const u = state.unlocks[key] || { count: 0, last: 0, hardcore: false };
    u.count += 1; u.last = Math.max(u.last, (r.timestamp || 0) * 1000);
    u.hardcore = u.hardcore || !!r.hardcore;
    state.unlocks[key] = u;
  }
  state.lastSync = new Date().toISOString();
  saveState(); render();
  logSync(`Downloaded ${data?.length || 0} achievement(s) from the cloud.`, "ok");
}

$("#btn-sync").addEventListener("click", pushQueue);
$("#btn-pull").addEventListener("click", pullRemote);

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

/* Parse queue rows from any device payload: JSONL, JSON array, or one typed envelope. */
function importRows(raw, source) {
  let rows = [];
  const text = String(raw).trim().replace(/^\uFEFF/, "");
  if (!text) return 0;
  if (text.startsWith("[") || (text.startsWith("{") && text.endsWith("}") && !text.includes("\n"))) {
    try {
      const parsed = JSON.parse(text);
      rows = Array.isArray(parsed) ? parsed
        : Array.isArray(parsed.rows) ? parsed.rows
        : [parsed];
    } catch (e) { /* fall through to JSONL */ }
  }
  if (!rows.length) {
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      try {
        const ev = JSON.parse(t);
        if (Array.isArray(ev.rows)) rows.push(...ev.rows);
        else if (ev.type !== "sync-ready" && ev.type !== "hello") rows.push(ev);
      } catch (e) { /* skip malformed line */ }
    }
  }

  const seen = new Set(state.queued.map(r => `${r.game_hash}|${r.achievement_id}|${r.timestamp}`));
  let added = 0;
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const game_hash = String(r.game_hash ?? r.gameHash ?? "").trim();
    const achievement_id = String(r.achievement_id ?? r.achievementId ?? "").trim();
    if (!game_hash || !achievement_id) continue;
    let timestamp = Number(r.timestamp);
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      const parsed = Date.parse(r.unlocked_at || "");
      timestamp = Number.isFinite(parsed) ? Math.floor(parsed / 1000) : Math.floor(Date.now() / 1000);
    }
    const hardcore = r.hardcore !== undefined ? !!r.hardcore : r.hardcore_mode !== 0;
    const key = `${game_hash}|${achievement_id}|${timestamp}`;
    if (seen.has(key)) continue;
    seen.add(key);
    state.queued.push({ game_hash, achievement_id, timestamp, hardcore });
    added++;
  }
  if (added) {
    saveState(); render();
    logSync(`${added} achievement${added === 1 ? "" : "s"} read from ${source}.`, "ok");
  } else {
    logSync(`No new achievements in ${source} (already read, or the file could not be read).`);
  }
  return added;
}

/* --- Fallback: import a queue file by hand -----------------------------------
   The folder adapter is the normal route. This covers browsers without the File
   System Access API, and any card the user would rather not grant folder access to. */
$("#btn-import-queue").addEventListener("click", () => $("#usb-file-input").click());
$("#usb-file-input").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    importRows(await file.text(), file.name);
  } catch (err) {
    logSync(`Could not read ${file.name}: ${err.message}`, "err");
  }
  e.target.value = "";
});


function linkedDeviceId() {
  const vols = (typeof FSA !== "undefined" && FSA.volumes) ? FSA.volumes : [];
  const ids = [...new Set(vols.map(v => v.device && v.device.device_id).filter(Boolean))];
  return ids.join(", ");
}


/* ------------------------------------------------------------------ */
/* RetroAchievements progress                                          */
/* ------------------------------------------------------------------ */

function raHint(msg, cls) {
  const el = $("#ra-hint");
  if (!el) return;
  el.textContent = msg || "";
  el.className = "usb-hint" + (cls ? " " + cls : "");
}

function renderRA() {
  if (typeof RA === "undefined" || !$("#ra-card")) return;
  const s = RA.summary();
  const on = IDENT.signedIn();
  // When the session owns the account, these fields are not the source of truth —
  // say so by disabling them rather than letting an edit sit there doing nothing.
  $("#ra-user").disabled = on;
  $("#ra-key").disabled = on;
  $("#btn-ra-save").disabled = on;
  $("#btn-ra-forget").disabled = on;

  if (s.configured) {
    $("#ra-user").value = s.user;
    $("#ra-key").value = "";
    $("#ra-key").placeholder = on ? "managed by your session" : "saved — leave blank to keep";
    const when = s.lastPull ? new Date(s.lastPull).toLocaleString() : "never";
    const scope = on ? `${s.user} · signed in on this device` : `${s.user} · saved for this browser`;
    raHint(`${scope} · ${s.tracked} game${s.tracked === 1 ? "" : "s"} tracked · refreshed ${when}`);
    const box = $("#ra-unmatched");
    const list = (RA._state().unmatched || []);
    box.innerHTML = list.length
      ? `<li class="warn">${list.length} library title${list.length === 1 ? "" : "s"} not found on RetroAchievements:</li>` +
        list.slice(0, 12).map(t => `<li>${esc(t)}</li>`).join("") +
        (list.length > 12 ? `<li>…and ${list.length - 12} more</li>` : "")
      : "";
  } else {
    $("#ra-key").placeholder = "32-character key";
    raHint("Not signed in. Progress stays in this browser until you sign in with your RetroAchievements account.");
    $("#ra-unmatched").innerHTML = "";
  }
}

$("#btn-ra-save").addEventListener("click", async () => {
  const u = $("#ra-user").value.trim();
  const saved = RA.summary().configured ? RA._state().key : "";
  const k = $("#ra-key").value.trim() || saved;
  if (!u) return raHint("Enter your RetroAchievements username.", "err");
  if (!k) return raHint("Enter your API key.", "err");
  // Saving manually is the same act as signing in: verify, then adopt the identity.
  const ok = await doSignIn(u, k);
  if (!ok) raHint($("#auth-error").textContent || "Could not sign in with that account.", "err");
});

$("#btn-ra-forget").addEventListener("click", () => {
  const who = IDENT.signedIn() ? IDENT.name() : RA.user();
  IDENT.forgetAccount(who);
  IDENT.signOut();
  RA.forget();
  $("#ra-user").value = "";
  $("#ra-key").value = "";
  state = loadState();
  render();
  logSync("RetroAchievements account removed from this device.", "ok");
});

$("#btn-ra-pull").addEventListener("click", async () => {
  if (typeof RA === "undefined") return;
  if (!RA.configured()) return raHint("Sign in with your RetroAchievements account first.", "err");
  const btn = $("#btn-ra-pull");
  btn.disabled = true;
  raHint("Contacting RetroAchievements…");
  try {
    const res = await pullProfile({ quiet: true });
    if (!res) return raHint("Could not refresh — see the activity log.", "err");
    if (res.applied === 0 && res.matched === 0)
      raHint("Nothing matched. Check the username — that account may have no progress.", "warn");
    else renderRA();
  } finally {
    btn.disabled = false;
  }
});


/* ------------------------------------------------------------------ */
/* Achievements tab                                                    */
/* ------------------------------------------------------------------ */

// The wing is folded now that this tab covers five consoles, so it is built the first time it is
// opened — a closed details would otherwise carry twenty cases of markup and images for nothing.
document.addEventListener("DOMContentLoaded", () => {
  const wing = $("#ach-wing");
  if (wing) wing.addEventListener("toggle", () => { if (wing.open) mountDioramaWing(); });
});

function achHint(msg, cls) {
  const el = $("#ach-status");
  if (!el) return;
  el.textContent = msg;
  el.className = `ach-status ${cls || ""}`.trim();
}

$("#ach-load").addEventListener("click", async () => {
  if (!RA.configured()) return achHint("Sign in with your RetroAchievements account first — the button in the top right.", "err");
  const btn = $("#ach-load");
  btn.disabled = true;
  // Every console on the shelf, driven by libScopes() rather than a platform list kept by hand:
  // adding a console to the Journey picker must not mean remembering to add it here as well.
  // (Before the Library/achievements rework this only filled NES plus the four map consoles,
  // which left nothing to show on a console whose worlds had never been asked about.)
  const scope = libScopes().flatMap(era => era.consoles.flatMap(c =>
    c.worlds.map(w => ({ key: c.key, label: w.label, genre: w.genre }))));
  try {
    for (const w of scope) {
      const name = (PLATFORMS[w.key] && PLATFORMS[w.key].short) || w.key;
      const titles = achTitles(w.genre, w.key);
      achHint(`Fetching ${name} ${w.label}…`);
      await ACH.ensure(w.key, titles, {
        onProgress: (done, total) => total && achHint(`${name} ${w.label}: ${done}/${total}…`)
      });
      renderAchievements();
    }
    // Only games the player has actually touched can have earned picks; skip the rest.
    const played = TRACKED_GAMES.filter(g => ((state.unlocks || {})[g.id] || {}).count > 0);
    if (played.length) {
      achHint(`Reading your earned achievements (${played.length} played title${played.length === 1 ? "" : "s"})…`);
      for (const g of played) {
        try { await ACH.ensureEarned(g.platform, g.title); } catch (e) { /* leave unmarked */ }
      }
    }
    const filled = [];
    for (const era of libScopes()) for (const c of era.consoles) {
      const titles = c.worlds.flatMap(w => achTitles(w.genre, c.key));
      const s = ACH.summary(c.key, titles);
      filled.push(`${s.filled} ${(PLATFORMS[c.key] && PLATFORMS[c.key].short) || c.key}`);
    }
    renderAchievements();
    logSync(`Achievements loaded: ${filled.join(" · ")} titles now carry three picks ` +
      `(of ${TRACKED_GAMES.length} in scope).`, "ok");
  } catch (err) {
    achHint(`Load failed: ${err.message}`, "err");
  } finally {
    btn.disabled = false; renderAchievements();
  }
});

$("#ach-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(ACH.dump(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "ra-achievements.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

// A fully-fetched cache can be committed as data/ra-achievements.json, so a first-time
// visitor sees all three picks with no API key and no requests.
(async function hydrateBundled() {
  try {
    const r = await fetch("data/ra-achievements.json", { cache: "no-cache" });
    if (r.ok) { const added = await ACH.hydrate(await r.json()); if (added) renderAchievements(); }
  } catch (e) { /* file:// or not committed yet — nothing to do */ }
})();

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

initBackend();
render();
renderRA();

/* Resume the session, if there is one. A stored key can be revoked, and a page that
   silently shows an empty dashboard is indistinguishable from lost progress — so the
   key is revalidated before it is trusted, and says so when it is not. */
(async function bootIdentity() {
  if (typeof IDENT === "undefined" || !IDENT.signedIn()) return;
  const who = IDENT.name();
  const status = await IDENT.revalidate();
  if (status === "invalid") {
    RA.forget();
    state = loadState();
    render();
    logSync(`The saved key for ${who} is no longer valid — sign in again.`, "err");
    return;
  }
  if (status === "offline") {
    RA.configure(IDENT.name(), IDENT.current().key);
    bindProfile(IDENT.name());
    logSync(`Offline — showing saved progress for ${who}. Achievements will refresh when the connection returns.`, "err");
    return;
  }
  await enterProfile(true);
})();

/* Coming back to the tab is the moment a player expects to see what they just earned on the
   handheld. Progress is fetched again on return (rate-limited, and ACH keeps its own 2-minute
   window), so the stars, the sprites and the achievement count catch up without a reload. */
let lastReturnPull = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (typeof IDENT === "undefined" || !IDENT.signedIn()) return;
  if (typeof RA === "undefined" || !RA.configured()) return;
  if (Date.now() - lastReturnPull < 60 * 1000) return;
  lastReturnPull = Date.now();
  pullProfile({ quiet: true });
});
