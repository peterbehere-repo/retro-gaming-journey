// Retro Gaming Journey — the Diorama Wing.
//
// The Achievements tab used to be a wall of text. This puts the twenty NES Action
// dioramas in front of it as a grid of objects under glass, and each one opens
// onto its own stage: the world large, its three achievement picks beside it, the
// ones this account has earned lit gold.
//
// Everything is driven by the same data as the rest of the page:
//   ACH.get("nes", title)      → { raId, picks: [easy, intermediate, advanced] }
//   ACH.earnedOf("nes", title) → { <achievementId>: "<date>" }
// so a star lit here is lit on the Journey map, and vice versa.
//
// No framework, one small request: img/dioramas/manifest.json says which cases exist. The art
// is img/dioramas/<platform>/<slug>-420.webp (grid) and -900.webp (stage), baked from
// /rool-drive/Retro Journey/Dioramas by tools/build-diorama-cards.py.
"use strict";

const DIORAMA = (() => {
  // Every case in the wing, filed by console. The list of what exists is baked with the art
  // (img/dioramas/manifest.json) so this file never has to be told about a new diorama: drop
  // the source art in /rool-drive/Retro Journey/Dioramas/<console>/ and bake it.
  //
  // The wing used to be a fixed list of twenty NES Action titles. Which worlds it covers now
  // comes from the same library the Journey tab and the Library tab draw — libScopes() and
  // libWorldStats() in js/app.js — so a world cannot be missing here while it has a map there.
  const ART = "img/dioramas";
  const SOUND_KEY = "rgj-dw-sound";

  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function slug(title) {
    return String(title).toLowerCase().replace(/!!/g, "").replace(/[!.]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  // Stars for one case: the three picks, each carrying its unlock date if this account has it.
  // `loaded` is false until RA's catalogue for the title is cached. The platform comes off the
  // case, so a Genesis Starflight and an NES Starflight keep their own picks.
  function stars(entry) {
    const g = (typeof ACH !== "undefined") ? ACH.get(entry.platform, entry.title) : null;
    if (!g || !g.picks || !g.picks.length) return { picks: [], earned: 0, loaded: false, raId: g && g.raId };
    const have = ACH.earnedOf(entry.platform, entry.title) || {};
    const picks = g.picks.map(p => ({ ...p, earnedDate: have[p.id] || null }));
    return { picks, earned: picks.filter(p => p.earnedDate).length, loaded: true, raId: g.raId };
  }

  /* ---------------- sound: three blips of square wave ---------------- */
  let actx = null;
  let soundOn = localStorage.getItem(SOUND_KEY) !== "0";
  function tone(freq, at, dur, gain) {
    if (!actx) return;
    const t0 = actx.currentTime + at;
    const osc = actx.createOscillator();
    const amp = actx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(freq, t0);
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(amp).connect(actx.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }
  function play(kind) {
    if (!soundOn) return;
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume();
    } catch (e) { return; }
    if (kind === "open") { tone(523, 0, .07, .05); tone(784, .06, .09, .045); }
    else if (kind === "win") { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .07, .11, .05)); }
    else if (kind === "nav") { tone(392, 0, .05, .035); }
    else if (kind === "close") { tone(330, 0, .06, .035); tone(247, .05, .08, .03); }
  }

  /* ---------------- the wing ---------------- */
  // The wall is a shelf: consoles down the middle, worlds inside each console, one case per
  // game. `wall` is every case currently hangable, in library order — the same order the
  // Journey map walks — and it is what the filters, the tour, the strip and the arrows follow.
  let host = null, shelf = null, grid = null;
  let manifest = {};                 // { platform: Set(slug) }
  let consoles = [];                 // [{ key, name, worlds: [{ genre, label, titles }] }]
  let wall = [];                     // [{ platform, platformName, genre, label, title, slug, el }]
  let current = -1, mounted = false, lastFocus = null;
  let stage = null, bigImg = null, info = null;
  let plat = null;                   // console on show
  const PLAT_KEY = "rgj-dw-platform";

  const has = (platform, title) => !!(manifest[platform] && manifest[platform].has(slug(title)));
  const art420 = e => `${ART}/${e.platform}/${e.slug}-420.webp`;
  const art900 = e => `${ART}/${e.platform}/${e.slug}-900.webp`;

  function caseHTML(entry, i) {
    const s = stars(entry);
    const pips = [0, 1, 2].map(k => `<i class="dw-pip${s.picks[k] && s.picks[k].earnedDate ? " on" : ""}"></i>`).join("");
    const done = s.loaded && s.earned === 3;
    const state = !s.loaded || s.earned === 0 ? "new" : done ? "done" : "part";
    return `<button class="dw-case${done ? " done" : ""}" role="listitem" data-i="${i}" data-state="${state}"
        style="--i:${i}" title="${esc(entry.title)} — ${s.earned} of 3 stars">
      <span class="dw-tilt">
        <span class="dw-frame">
          <img src="${art420(entry)}" alt="${esc(entry.title)} diorama" loading="lazy" decoding="async">
          <span class="dw-sheen" aria-hidden="true"></span>
          <span class="dw-badge" aria-hidden="true">★</span>
          <span class="dw-pips" aria-hidden="true">${pips}</span>
        </span>
        <span class="dw-plaque"><span class="dw-name">${esc(entry.title)}</span></span>
      </span>
    </button>`;
  }

  // Everything the wing knows about the shelf, in one pass. Consoles come from libScopes(),
  // so the order is the Library's: 8-bit (NES, Master System) then 16-bit (Genesis, TG16, SNES).
  function readShelf() {
    const scopes = (typeof libScopes === "function") ? libScopes() : [];
    consoles = [];
    for (const era of scopes) {
      for (const c of era.consoles) {
        const worlds = c.worlds.map(w => {
          const titles = (libWorldStats(w.genre, c.key) || {}).titles || [];
          return { genre: w.genre, label: w.label, titles, built: titles.filter(t => has(c.key, t)).length };
        });
        const titles = worlds.reduce((n, w) => n + w.titles.length, 0);
        const built = worlds.reduce((n, w) => n + w.built, 0);
        consoles.push({ key: c.key, name: c.name, worlds, titles, built });
      }
    }
  }

  const totalBuilt = () => consoles.reduce((n, c) => n + c.built, 0);
  const totalTitles = () => consoles.reduce((n, c) => n + c.titles, 0);

  // One console at a time, like the Library: 459 cases at once is a scroll, not a wall.
  function renderShelf() {
    if (!shelf) return;
    readShelf();
    if (!plat || !consoles.some(c => c.key === plat)) {
      const remembered = localStorage.getItem(PLAT_KEY);
      const first = consoles.find(c => c.key === remembered && c.built) || consoles.find(c => c.built) || consoles[0];
      plat = first ? first.key : null;
    }
    const con = consoles.find(c => c.key === plat);
    wall = [];
    let html = "";

    // The console rail: what is on the wall and how much of it is built.
    html += `<div class="dw-plats" role="tablist" aria-label="Consoles">`;
    for (const c of consoles) {
      const on = c.key === plat;
      html += `<button type="button" class="dw-chip${on ? " on" : ""}" role="tab" aria-selected="${on}"
        data-plat="${esc(c.key)}"${on ? ' tabindex="0"' : ' tabindex="-1"'}>${esc(c.name)}
        <b>${c.built}<span>/${c.titles}</span></b></button>`;
    }
    html += `</div>`;

    // The worlds of that console, each a room standing open on the floor.
    if (con) {
      for (const w of con.worlds) {
        const cases = w.titles.filter(t => has(con.key, t));
        if (!cases.length) {
          html += `<section class="dw-room empty">
            <h4 class="dw-room-head"><span class="dw-room-name">${esc(w.label)}</span>
              <span class="dw-room-count">0 of ${w.titles.length} built</span></h4>
            <p class="dw-room-note">No dioramas for this world yet — ${w.titles.length} titles are waiting
              for their cases.</p>
          </section>`;
          continue;
        }
        const items = cases.map(t => {
          const entry = { platform: con.key, platformName: con.name, genre: w.genre, label: w.label, title: t, slug: slug(t) };
          wall.push(entry);
          return caseHTML(entry, wall.length - 1);
        }).join("");
        html += `<section class="dw-room" data-room="${esc(w.genre)}">
          <h4 class="dw-room-head"><span class="dw-room-name">${esc(w.label)}</span>
            <span class="dw-room-count">${cases.length} of ${w.titles.length} built</span></h4>
          <div class="dw-grid" role="list" aria-label="${esc(con.name)} ${esc(w.label)} dioramas">${items}</div>
        </section>`;
      }
    }
    shelf.innerHTML = html;

    // Cases are indexed into `wall`, so every handler is a single lookup: no title matching.
    shelf.querySelectorAll(".dw-case").forEach(el => {
      const entry = wall[Number(el.dataset.i)];
      if (entry) entry.el = el;
    });
    shelf.querySelectorAll(".dw-plats .dw-chip").forEach(b => b.addEventListener("click", () => {
      if (b.dataset.plat === plat) return;
      plat = b.dataset.plat;
      localStorage.setItem(PLAT_KEY, plat);
      renderShelf();
      buildThumbs();
      applyFilter();
      play("nav");
    }));
    fitHead();
  }

  // The head: how much of the wing exists at all, and how many stars are lit on what is hung.
  function fitHead() {
    const built = totalBuilt(), titles = totalTitles();
    const cases = wall.length;
    let lit = 0;
    for (const e of wall) lit += stars(e).earned;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set("dw-built", built);
    set("dw-titles", titles);
    set("dw-lit", lit);
    set("dw-total", cases * 3);
    const fill = document.getElementById("dw-fill");
    if (fill) fill.style.width = (cases ? Math.round((lit / (cases * 3)) * 100) : 0) + "%";
    const note = document.getElementById("dw-wallnote");
    if (note) note.textContent = built === titles
      ? "Every game on the shelf has its case."
      : `${titles - built} cases still to build — the rooms below say which worlds are waiting.`;
  }

  function mount(el) {
    if (!el || mounted) return;
    mounted = true;
    host = el;
    host.innerHTML = `
      <section class="dw" aria-label="Diorama wing">
        <div class="dw-floor" aria-hidden="true"></div>
        <div class="dw-head">
          <div>
            <span class="dw-kicker">The diorama wing</span>
            <h3 class="dw-title">Every world on the shelf, lifted off its map</h3>
            <p class="dw-blurb"><b id="dw-built">0</b> of <span id="dw-titles">0</span> cases built — one per title,
            in every world it appears in, console by console. Open a case and its three picks wait
            beside the world they belong to.</p>
            <p class="dw-wallnote" id="dw-wallnote"></p>
          </div>
          <div class="dw-meter">
            <div class="dw-stars"><b id="dw-lit">0</b> / <span id="dw-total">0</span> stars lit</div>
            <div class="dw-meter-track" role="presentation"><i id="dw-fill"></i></div>
            <button class="dw-snd" id="dw-snd" aria-pressed="${soundOn}" title="${soundOn ? "Sound on" : "Sound off"}">♪</button>
          </div>
        </div>
        <div class="dw-tools">
          <div class="dw-filters" role="group" aria-label="Which cases to show">
            <button class="dw-chip on" data-filter="all">All</button>
            <button class="dw-chip" data-filter="new">Unstarted</button>
            <button class="dw-chip" data-filter="part">In progress</button>
            <button class="dw-chip" data-filter="done">Mastered</button>
          </div>
          <div class="dw-tools-right">
            <button class="dw-tour" id="dw-tour" aria-pressed="false" title="Walk this console, case by case">&#9654; take the tour</button>
            <button class="dw-shuffle" id="dw-shuffle" title="Open a case at random">&#8646; surprise me</button>
          </div>
        </div>
        <div class="dw-gridwrap">
          <div id="dw-shelf"></div>
        </div>
        <p class="dw-hint" id="dw-hint"></p>
      </section>`;
    shelf = host.querySelector("#dw-shelf");
    grid = shelf;

    const snd = host.querySelector("#dw-snd");
    snd.addEventListener("click", () => {
      soundOn = !soundOn;
      localStorage.setItem(SOUND_KEY, soundOn ? "1" : "0");
      snd.setAttribute("aria-pressed", String(soundOn));
      snd.title = soundOn ? "Sound on" : "Sound off";
      if (soundOn) play("nav");
    });

    // One listener for the whole wall, however many cases it holds.
    shelf.addEventListener("click", e => {
      const c = e.target.closest(".dw-case");
      if (c) { open(Number(c.dataset.i)); return; }
    });

    host.querySelectorAll(".dw-tools .dw-chip").forEach(b => b.addEventListener("click", () => {
      host.querySelectorAll(".dw-tools .dw-chip").forEach(o => o.classList.toggle("on", o === b));
      host.dataset.filter = b.dataset.filter;
      applyFilter();
      play("nav");
    }));

    const sh = host.querySelector("#dw-shuffle");
    if (sh) sh.addEventListener("click", () => {
      const open_ = wall.map((e, i) => ({ e, i, s: stars(e) })).filter(x => x.s.loaded && x.s.earned < 3);
      const pool = open_.length ? open_ : wall.map((e, i) => ({ e, i }));
      if (!pool.length) return;
      open(pool[Math.floor(Math.random() * pool.length)].i);
    });

    const tourBtn = host.querySelector("#dw-tour");
    if (tourBtn) tourBtn.addEventListener("click", () => tour.on ? stopTour() : startTour());

    buildStage();
    host.dataset.filter = "all";

    // The manifest is one tiny file, and it is the only way a page can know which cases exist.
    fetch(`${ART}/manifest.json`, { cache: "no-cache" })
      .then(r => r.ok ? r.json() : {})
      .catch(() => ({}))
      .then(m => {
        manifest = {};
        for (const [p, list] of Object.entries(m || {})) manifest[p] = new Set(list);
        renderShelf();
        buildThumbs();
        fitHead();
        applyFilter();
        tilt(shelf);
        if (pending) { const p = pending; pending = null; openByTitle(p.platform, p.title); }
      });
  }

  // Follow the pointer with a shallow 3D rotation, so a case reads as an object
  // rather than a picture. Touch and reduced-motion users keep the flat version.
  function tilt(el) {
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches || matchMedia("(pointer: coarse)").matches;
    if (calm) return;
    el.addEventListener("pointermove", e => {
      const c = e.target.closest(".dw-case");
      if (!c) return;
      const r = c.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      const t = c.querySelector(".dw-tilt");
      t.style.setProperty("--ry", (nx * 13).toFixed(2) + "deg");
      t.style.setProperty("--rx", (-ny * 11).toFixed(2) + "deg");
      t.style.setProperty("--lift", "-8px");
      c.querySelector(".dw-sheen").style.setProperty("--mx", (nx * 14).toFixed(1));
    });
    el.addEventListener("pointerout", e => {
      const c = e.target.closest(".dw-case");
      if (!c || c.contains(e.relatedTarget)) return;
      const t = c.querySelector(".dw-tilt");
      ["--ry", "--rx", "--lift"].forEach(v => t.style.removeProperty(v));
      c.querySelector(".dw-sheen").style.removeProperty("--mx");
    });
  }

  // A case is "new" until a star is lit, "part" with one or two, "done" with all three.
  function applyFilter() {
    if (!shelf) return;
    const want = (host && host.dataset.filter) || "all";
    let shown = 0;
    shelf.querySelectorAll(".dw-case").forEach(c => {
      const keep = want === "all" || c.dataset.state === want;
      c.hidden = !keep;
      if (keep) shown++;
    });
    // A room whose every case is filtered out should not keep a heading and an empty floor.
    shelf.querySelectorAll(".dw-room:not(.empty)").forEach(room => {
      room.hidden = !room.querySelector(".dw-case:not([hidden])");
    });
    const hint = document.getElementById("dw-hint");
    if (hint) hint.textContent = shown
      ? `${shown} of ${wall.length} cases showing on this console · click a case to step onto its stage`
      : "Nothing in this state on this console — clear the filter to see the whole floor.";
    // Chips carry their counts: "Mastered 3" says more than "Mastered" ever will.
    const tally = { all: wall.length, new: 0, part: 0, done: 0 };
    shelf.querySelectorAll(".dw-case").forEach(c => { tally[c.dataset.state]++; });
    host.querySelectorAll(".dw-tools .dw-chip").forEach(b => {
      const k = b.dataset.filter;
      const label = { all: "All", new: "Unstarted", part: "In progress", done: "Mastered" }[k];
      b.textContent = `${label} ${tally[k]}`;
    });
    fitHead();
  }

  function refresh() {
    if (!mounted) return;
    // Star state can change while the wing is shut: repaint each case from the store.
    for (const e of wall) {
      const s = stars(e);
      if (!e.el) continue;
      e.el.classList.toggle("done", s.loaded && s.earned === 3);
      e.el.dataset.state = !s.loaded || s.earned === 0 ? "new" : s.earned === 3 ? "done" : "part";
      e.el.querySelectorAll(".dw-pip").forEach((p, i) => p.classList.toggle("on", !!(s.picks[i] && s.picks[i].earnedDate)));
      e.el.title = `${e.title} — ${s.earned} of 3 stars`;
    }
    applyFilter();
    if (current >= 0 && stage && !stage.hidden) paint(current);
  }

  // Open one game's case by name, from wherever it is on the shelf: used by a card's
  // "diorama" chip in the Achievements list, which knows the platform and the title.
  let pending = null;                // an open asked for before the manifest arrived

  function openByTitle(platform, title) {
    if (!mounted) return false;
    if (!console_exist(platform)) {
      // The shelf is still being read: honour the request as soon as it is there.
      if (!consoles.length) { pending = { platform, title }; return true; }
      return false;
    }
    if (plat !== platform) { plat = platform; localStorage.setItem(PLAT_KEY, plat); renderShelf(); buildThumbs(); fitHead(); }
    const i = wall.findIndex(e => e.platform === platform && e.title === title);
    if (i < 0) return false;
    open(i);
    return true;
  }
  const console_exist = k => consoles.some(c => c.key === k);

  /* ---------------- the guided tour ---------------- */
  // "Take the tour" walks the wing on its own: one case every few seconds, unmastered
  // first, because those are the ones worth looking at. Any move of your own ends it.
  const TOUR_MS = 5200;
  const tour = { on: false, queue: [], at: 0, timer: null, bar: null, btn: null };

  function startTour() {
    if (!wall.length) return;
    const all = wall.map((e, i) => ({ i, s: stars(e) }));
    const dark = all.filter(x => !(x.s.loaded && x.s.earned === 3));
    tour.queue = (dark.length ? dark : all).map(x => x.i);
    tour.at = 0;
    tour.on = true;
    if (tour.btn) { tour.btn.setAttribute("aria-pressed", "true"); tour.btn.innerHTML = "&#9632; stop the tour"; }
    open(tour.queue[0]);
    stepTour();
    play("open");
  }

  function stepTour() {
    clearTimeout(tour.timer);
    if (!tour.on) return;
    if (tour.bar) {
      tour.bar.style.transition = "none";
      tour.bar.style.width = "0%";
      void tour.bar.offsetWidth;
      tour.bar.style.transition = `width ${TOUR_MS}ms linear`;
      tour.bar.style.width = "100%";
    }
    tour.timer = setTimeout(() => {
      if (!tour.on) return;
      tour.at++;
      if (tour.at >= tour.queue.length) { stopTour(); close(); return; }
      open(tour.queue[tour.at]);
      stepTour();
    }, TOUR_MS);
  }

  function stopTour() {
    tour.on = false;
    clearTimeout(tour.timer);
    if (tour.btn) { tour.btn.setAttribute("aria-pressed", "false"); tour.btn.innerHTML = "&#9654; take the tour"; }
    if (tour.bar) { tour.bar.style.transition = "none"; tour.bar.style.width = "0%"; }
    if (stage) stage.classList.remove("touring");
  }

  // A mastered case opens with a burst of gold — the only reward the wing can give
  // that a gold star has not already given.
  function spark() {
    if (!stage || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const box = stage.querySelector(".dw-stage-art");
    if (!box) return;
    for (let k = 0; k < 22; k++) {
      const s = document.createElement("i");
      s.className = "dw-spark";
      const a = Math.random() * Math.PI * 2, r = 90 + Math.random() * 190;
      s.style.setProperty("--dx", (Math.cos(a) * r).toFixed(0) + "px");
      s.style.setProperty("--dy", (Math.sin(a) * r * .7).toFixed(0) + "px");
      s.style.animationDelay = (Math.random() * .25).toFixed(2) + "s";
      box.appendChild(s);
      setTimeout(() => s.remove(), 2200);
    }
  }

  /* ---------------- the stage ---------------- */
  function buildStage() {
    stage = document.createElement("div");
    stage.className = "dw-stage";
    stage.hidden = true;
    stage.setAttribute("role", "dialog");
    stage.setAttribute("aria-modal", "true");
    stage.setAttribute("aria-labelledby", "dw-stage-name");
    stage.innerHTML = `
      <div class="dw-scrim" data-close></div>
      <div class="dw-stage-body">
        <button class="dw-x" data-close aria-label="Close">✕</button>
        <button class="dw-navb prev" data-step="-1" aria-label="Previous diorama">‹</button>
        <button class="dw-navb next" data-step="1" aria-label="Next diorama">›</button>
        <div class="dw-stage-art">
          <div class="rays" aria-hidden="true"></div>
          <div class="dw-bigart">
            <img id="dw-bigimg" alt="">
            <span class="sweep" aria-hidden="true"></span>
          </div>
          <div class="dw-motes" aria-hidden="true"></div>
        </div>
        <div class="dw-stage-info">
          <p class="dw-kicker" id="dw-stage-kicker"></p>
          <h3 id="dw-stage-name"></h3>
          <div class="dw-stage-stars" id="dw-stage-stars"></div>
          <ul class="dw-ach" id="dw-stage-ach"></ul>
          <p class="dw-stage-note" id="dw-stage-note"></p>
        </div>
        <div class="dw-thumbs" id="dw-thumbs" aria-label="Jump to another diorama"></div>
        <button class="dw-stoptour" type="button">&#9632; stop the tour</button>

      </div>
      <div class="dw-tourbar" aria-hidden="true"><i></i></div>`;
    document.body.appendChild(stage);
    bigImg = stage.querySelector("#dw-bigimg");
    info = stage;
    tour.bar = stage.querySelector(".dw-tourbar i");
    stage.querySelector(".dw-stoptour").addEventListener("click", stopTour);
    tour.btn = document.querySelector("#dw-tour");

    // The strip of this console's cases: the fastest way between them, and the only way to
    // see at a glance which ones are still dark. Rebuilt whenever the console changes.
    const thumbs = stage.querySelector("#dw-thumbs");
    thumbs.addEventListener("click", e => {
      const b = e.target.closest(".dw-thumb");
      if (b) { stopTour(); open(Number(b.dataset.i)); }
    });

    // Swipe the world to walk the shelf — the natural gesture on a phone.
    const artBox = stage.querySelector(".dw-stage-art");
    let sx = 0, sy = 0, swiping = false;
    artBox.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse") return;
      sx = e.clientX; sy = e.clientY; swiping = true;
    });
    artBox.addEventListener("pointerup", e => {
      if (!swiping) return;
      swiping = false;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy)) { stopTour(); open(current + (dx < 0 ? 1 : -1)); }
    });
    artBox.addEventListener("pointercancel", () => { swiping = false; });

    stage.querySelectorAll("[data-close]").forEach(el => el.addEventListener("click", close));
    stage.querySelectorAll("[data-step]").forEach(el =>
      el.addEventListener("click", () => { stopTour(); open(current + Number(el.dataset.step)); }));

    document.addEventListener("keydown", e => {
      if (stage.hidden) return;
      if (e.key === "Escape") { e.preventDefault(); close(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stopTour(); open(current + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); stopTour(); open(current - 1); }
    });

    // pointer parallax on the big art
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches && !matchMedia("(pointer: coarse)").matches) {
      const art = stage.querySelector(".dw-bigart");
      stage.addEventListener("pointermove", e => {
        const r = art.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        art.style.setProperty("--px", (nx * -16).toFixed(1));
        art.style.setProperty("--py", (ny * -12).toFixed(1));
        art.style.setProperty("--pry", (nx * 4).toFixed(2) + "deg");
        art.style.setProperty("--prx", (-ny * 3).toFixed(2) + "deg");
      });
      stage.addEventListener("pointerleave", () => {
        ["--px", "--py", "--pry", "--prx"].forEach(v => art.style.removeProperty(v));
      });
    }
  }

  function fmtDate(s) {
    const d = new Date(String(s).replace(" ", "T"));
    if (isNaN(d)) return String(s);
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  // The strip under the stage: this console's cases, in library order.
  function buildThumbs() {
    if (!stage) return;
    const strip = stage.querySelector("#dw-thumbs");
    if (!strip) return;
    strip.innerHTML = wall.map((e, i) => `
      <button class="dw-thumb" data-i="${i}" title="${esc(e.title)}">
        <img src="${art420(e)}" alt="" loading="lazy"><i></i>
      </button>`).join("");
  }

  function paint(i) {
    if (!wall.length) return;
    current = (i + wall.length) % wall.length;
    const entry = wall[current];
    const s = stars(entry);
    const done = s.loaded && s.earned === 3;

    stage.classList.toggle("done", done);
    stage.classList.toggle("touring", tour.on);
    if (done) spark();
    // Re-shoot the case: the new world fades up through a small push, so switching
    // cases feels like a cut between scenes rather than a silent image swap.
    const art = stage.querySelector(".dw-bigart");
    art.classList.remove("swap");
    void art.offsetWidth;
    art.classList.add("swap");
    bigImg.src = art900(entry);
    bigImg.alt = entry.title + " diorama";
    info.querySelector("#dw-stage-kicker").textContent =
      `No. ${String(current + 1).padStart(2, "0")} · ${entry.platformName} · ${entry.label}`;
    info.querySelector("#dw-stage-name").textContent = entry.title;

    const starsEl = info.querySelector("#dw-stage-stars");
    starsEl.innerHTML = [0, 1, 2].map(k =>
      `<span class="dw-star${s.picks[k] && s.picks[k].earnedDate ? " on" : ""}">★</span>`).join("") +
      `<span class="dw-starcount">${s.earned} of 3 earned${done ? " · mastered" : ""}</span>`;

    const list = info.querySelector("#dw-stage-ach");
    if (!s.loaded) {
      list.innerHTML = `<li class="dw-row" style="--delay:0s"><span class="tag">—</span>
        <div><div class="r-title">No picks cached for this title yet</div>
        <div class="r-desc">Press “Load from RetroAchievements” above and the three pulls will appear here.</div></div></li>`;
    } else {
      list.innerHTML = s.picks.map((p, k) => `
        <li class="dw-row ${p.tier}${p.earnedDate ? " on" : ""}" style="--delay:${0.05 + k * 0.07}s">
          <span class="tag">${p.tier === "intermediate" ? "mid" : esc(p.tier)}</span>
          <div>
            <div class="r-title">${p.earnedDate ? "★ " : ""}${esc(p.title)}</div>
            <div class="r-desc">${esc(p.desc)}</div>
            <div class="r-meta">${p.points} pts · ratio ${p.ratio}${p.earnedDate ? ` · unlocked ${esc(fmtDate(p.earnedDate))}` : " · not yet"}</div>
          </div>
        </li>`).join("");
    }
    info.querySelector("#dw-stage-note").textContent = done
      ? "All three lit — this one is finished. The same stars are gold on its Journey map path point."
      : "Stars lit here are the same ones that light the path point on the Journey map.";

    // dust motes: randomised once per paint, they read as a lit, breathing case
    const motes = info.querySelector(".dw-motes");
    motes.innerHTML = Array.from({ length: 9 }, () => {
      const left = 6 + Math.random() * 88;
      const dur = (5 + Math.random() * 5).toFixed(1);
      const delay = (-Math.random() * 8).toFixed(1);
      return `<i class="dw-mote" style="left:${left}%;bottom:${(Math.random() * 30).toFixed(0)}%;--d:${dur}s;--delay:${delay}s"></i>`;
    }).join("");

    stage.querySelectorAll(".dw-thumb").forEach(b => {
      const e = wall[Number(b.dataset.i)];
      const ts = e ? stars(e) : null;
      b.classList.toggle("on", Number(b.dataset.i) === current);
      b.classList.toggle("lit", !!ts && ts.loaded && ts.earned === 3);
    });

    // On a phone the strip is a single scrolling row, so the case you opened can
    // sit off the end of it. Scroll the strip itself — never the page — to centre it.
    const onThumb = stage.querySelector(".dw-thumb.on");
    const strip = stage.querySelector("#dw-thumbs");
    if (onThumb && strip && strip.scrollWidth > strip.clientWidth + 2) {
      strip.scrollTo({
        left: onThumb.offsetLeft - (strip.clientWidth - onThumb.offsetWidth) / 2,
        behavior: "smooth",
      });
    }

    // The stage covers the shelf, so marking the case is enough: on close you are
    // standing in front of the case you last opened, no scroll jump.
    shelf.querySelectorAll(".dw-case").forEach(c => c.classList.toggle("current", Number(c.dataset.i) === current));
  }

  function open(i) {
    if (!mounted || !wall.length || i == null) return;
    if (stage.hidden) {
      lastFocus = document.activeElement;
      stage.hidden = false;
      document.body.style.overflow = "hidden";
      paint(i);
      const s = stars(wall[current]);
      play(s.loaded && s.earned === 3 ? "win" : "open");
      stage.querySelector(".dw-x").focus({ preventScroll: true });
    } else {
      paint(i);
      const s = stars(wall[current]);
      play(s.loaded && s.earned === 3 ? "win" : "nav");
    }
  }

  function close() {
    if (!stage || stage.hidden) return;
    stopTour();
    stage.hidden = true;
    document.body.style.overflow = "";
    play("close");
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  // GAMES is kept as the flat list of hangable cases (title strings) for older callers;
  // `has` answers "is there a case for this game on this console".
  return { mount, refresh, open, close, stars, openByTitle,
           has, get GAMES() { return wall.map(e => e.title); }, get cases() { return wall.slice(); },
           _slug: slug };
})();
window.DIORAMA = DIORAMA;
