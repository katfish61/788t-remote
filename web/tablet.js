/* Android's address bar eats into the 100vh the layout relies on, so on touch
   devices go fullscreen on the first tap. Leave and re-enter with the browser's
   own controls. */
(function () {
  if (!matchMedia("(pointer: coarse)").matches) return;
  const goFull = () => {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      el.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
    }
    try { screen.orientation && screen.orientation.lock && screen.orientation.lock("landscape").catch(() => {}); } catch (_) {}
  };
  document.addEventListener("pointerdown", goFull, { once: true, capture: true });
  // Keep the screen awake while the controller is open (needs https or the Pi page on localhost; ignored otherwise).
  async function wake() { try { await navigator.wakeLock.request("screen"); } catch (_) {} }
  if ("wakeLock" in navigator) { wake(); document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && wake()); }
})();

/* Fit to the screen. The layout is sized in vh (percent of the full screen
   height), but on Android the real visible area can be shorter: taskbar, nav
   bar, Chrome's address bar. Then the bottom status bar covers the track names.
   Scale the whole page so 100vh fits the visible height exactly.
   Testing: ?fit=0.85 forces a scale. */
(function () {
  const forced = parseFloat(new URLSearchParams(location.search).get("fit"));
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:100vh;visibility:hidden;pointer-events:none";

  // The on-screen keyboard also makes the visible area shorter. Don't shrink the page for it (the boxes being typed
  // in became tiny on an iPhone): keep the size while a text field has the focus and until the keyboard is away.
  let editEndedAt = 0, fitW = 0;
  const typing = () => {
    const a = document.activeElement;
    return !!a && (a.tagName === "TEXTAREA" || a.isContentEditable ||
      (a.tagName === "INPUT" && !/^(button|checkbox|radio|range|file|submit|color)$/.test(a.type)));
  };
  document.addEventListener("focusout", () => { editEndedAt = Date.now(); setTimeout(() => {
    if (typing()) return;
    if (window.visualViewport && visualViewport.offsetTop > 1) window.scrollTo(0, 0);  // iOS can leave the page pushed up
    fit();
  }, 700); });

  function fit() {
    if (!document.body) return;
    const keyboard = typing() || Date.now() - editEndedAt < 600;
    const w = window.visualViewport ? visualViewport.width : innerWidth;
    if (keyboard && Math.abs(w - fitW) < 2) return;
    fitW = w;
    if (!probe.isConnected) document.documentElement.appendChild(probe);
    const vhPx = probe.getBoundingClientRect().height;          // what the layout thinks 100vh is
    const visH = window.visualViewport && !keyboard ? visualViewport.height : innerHeight;  // turned while typing: ignore the keyboard
    const visW = window.visualViewport ? visualViewport.width : innerWidth;
    let scale = forced || visH / vhPx;
    const b = document.body.style;
    if (!forced && Math.abs(1 - scale) < 0.01) {
      b.transform = b.transformOrigin = b.width = b.height = "";
      document.documentElement.style.overflow = "";
      return;
    }
    // body becomes the containing block for the fixed status bar, so it scales too.
    b.transformOrigin = "0 0";
    b.transform = `scale(${scale})`;
    b.width = visW / scale + "px";
    b.height = vhPx + "px";
    document.documentElement.style.overflow = "hidden";
  }

  const refit = () => requestAnimationFrame(fit);
  window.addEventListener("resize", refit);
  window.addEventListener("orientationchange", () => setTimeout(fit, 300));
  document.addEventListener("fullscreenchange", () => setTimeout(fit, 300));
  if (window.visualViewport) visualViewport.addEventListener("resize", refit);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fit);
  else fit();
  setTimeout(fit, 1000);
})();

/* SD Remote-style home page. Many people use both the 788T and Sound Devices'
   newer recorders, so the layout follows SD Remote's meter view:
     [Current take] [S.Rate Bits fps / big timecode / A. Time] [Next take]
     [L / R meters, horizontal]
     [track meters]                                     + transport column
   Only existing elements are moved (ids, handlers and live updates unchanged);
   Previous Take and RXTC (same as the big timecode) are hidden. */
(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, id, cls) => { const e = document.createElement(tag); if (id) e.id = id; if (cls) e.className = cls; return e; };

  // The original Letter Up button becomes "slate up" with a clapperboard icon.
  // It still follows the 788T's Scene Increment Mode (letters or numbers).
  const CLAPPER = `<svg viewBox="0 0 48 48" width="74%" height="74%" aria-hidden="true">
  <defs>
    <clipPath id="cbBar"><rect x="6" y="17" width="36" height="6"/></clipPath>
    <clipPath id="cbStick"><rect x="6" y="9" width="36" height="6"/></clipPath>
  </defs>
  <rect x="6" y="23" width="36" height="19" rx="1.5" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="2.2"/>
  <g clip-path="url(#cbBar)">
    <rect x="6" y="17" width="36" height="6" fill="#000"/>
    <path fill="currentColor" d="M6 17h5l-4 6H2z M17 17h5l-4 6h-5z M28 17h5l-4 6h-5z M39 17h5l-4 6h-5z"/>
  </g>
  <rect x="6" y="17" width="36" height="6" fill="none" stroke="currentColor" stroke-width="1.6"/>
  <g transform="rotate(-16 7 16)">
    <g clip-path="url(#cbStick)">
      <rect x="6" y="9" width="36" height="6" fill="#000"/>
      <path fill="currentColor" d="M10 9h5l-4 6H6z M21 9h5l-4 6h-5z M32 9h5l-4 6h-5z M43 9h5l-4 6h-5z"/>
    </g>
    <rect x="6" y="9" width="36" height="6" fill="none" stroke="currentColor" stroke-width="1.6"/>
  </g>
  <circle cx="7.5" cy="16.2" r="1.6" fill="currentColor"/>
  <path d="M24 38.5V27.5 M19 32 L24 27 L29 32" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
  // Transport icons drawn the same way (one solid shape, same size, in the button's colour), so they match;
  // the app's lit states (button filled, icon black) still work because the shapes use currentColor.
  const ICON = (body) => `<svg viewBox="0 0 48 48" width="46%" height="46%" aria-hidden="true">${body}</svg>`;
  const T_ICONS = {
    recordButton: ICON('<circle cx="24" cy="24" r="12" fill="currentColor"/>'),
    stopButton: ICON('<rect x="13.5" y="13.5" width="21" height="21" rx="2.5" fill="currentColor"/>'),
    playButton: ICON('<path d="M17 12.5 L36 24 L17 35.5 Z" fill="currentColor" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>'),
  };
  // False take: the slate-up clapper with a cross through the take instead of the arrow, in amber.
  const FALSE_ICON = () => CLAPPER.replace(/cbBar/g, "ftBar").replace(/cbStick/g, "ftStick")
    .replace(/<path d="M24 38\.5V27\.5[^>]*\/>/, '<path d="M18.5 27.5 L29.5 38.5 M29.5 27.5 L18.5 38.5" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>')
    + '<span class="ftLabel">FALSE</span>';
  function styleTransport() {
    for (const [id, svg] of Object.entries(T_ICONS)) { const b = $(id); if (b && !b.dataset.icon) { b.dataset.icon = "1"; b.innerHTML = svg; } }
    const f = $("falseStartButton");
    if (f && !f.dataset.icon) { f.dataset.icon = "1"; f.innerHTML = FALSE_ICON(); f.title = "False take (asks first)"; }
  }

  function styleSlateUp() {
    const b = $("letterUpButton");
    if (!b || b.dataset.clapper) return;
    b.dataset.clapper = "1";
    b.innerHTML = CLAPPER;
    b.title = "Slate up (follows the 788T's Scene Increment Mode: letters or numbers)";
  }

  function build() {
    styleSlateUp();
    // ?classic in the address shows the original home layout (for comparing).
    if (new URLSearchParams(location.search).has("classic")) return;
    const home = $("home"), buttons = $("transportButtons");
    if (!home || !buttons || home.classList.contains("sdLayout")) return;

    const top = el("div", "sdTop");
    const centre = el("div", "sdCentre");
    const info = el("div", "sdInfo");
    for (const id of ["liveSRate", "liveBitDepth", "liveFPS"]) if ($(id)) info.appendChild($(id));
    // Timecode row: record media (INT / CF / EXT, from the bottom bar) stacked on the left, the timecode,
    // then sample rate / bit depth / frame rate stacked on the right.
    const tcRow = el("div", "sdTcRow");
    if ($("mediaStatusGroup")) tcRow.appendChild($("mediaStatusGroup"));
    if ($("tc")) tcRow.appendChild($("tc"));
    tcRow.appendChild(info);
    centre.appendChild(tcRow);
    if ($("liveATime")) centre.appendChild($("liveATime"));
    // Current / Next take cards with fields edited in place (SD Remote, CL-WIFI).
    // The original buttons stay in the page, hidden, so the app keeps updating them.
    const hidden = el("div", "sdHiddenTakeButtons");
    for (const id of ["currentTakeButton", "nextTakeButton"]) if ($(id)) hidden.appendChild($(id));
    top.appendChild(makeTakeCard(0));
    top.appendChild(centre);
    top.appendChild(makeTakeCard(1));
    top.appendChild(hidden);

    const mix = el("div", "sdMix");
    mix.title = "Tracks L and R (tracks 1 and 2). Tap L or R to arm.";
    for (const side of ["L", "R"]) {
      const row = el("div", null, "sdMixRow");
      row.innerHTML = `<button type="button" class="sdMixLabel" id="sdArm${side}" title="Arm track ${side}">${side}</button><div class="sdMixBar"><div class="sdMixFill" id="sdMix${side}"></div><div class="sdMixPeak" id="sdMixPeak${side}"></div></div>`;
      mix.appendChild(row);
    }
    // The L and R labels arm tracks 1 and 2 (their vertical meters are hidden).
    [["L", 1], ["R", 2]].forEach(([side, track]) => {
      mix.querySelector("#sdArm" + side).onclick = async () => {
        const api = window.__788;
        if (api && api.toggleTrackArmFromPeakForUnit) await api.toggleTrackArmFromPeakForUnit(0, track);
        syncMixArm();
      };
    });
    const scale = el("div", null, "sdMixScale");
    scale.innerHTML = [-50, -40, -30, -20, -12, -6, 0].map((db) => `<span style="left:${pct(-db)}%">${db}</span>`).join("");
    mix.appendChild(scale);

    // Transport column, top to bottom: Record, Play, Stop; then Slate up and False take at the bottom.
    // (The cog under them did nothing and is gone.)
    styleTransport();
    const col = buttons;
    for (const id of ["recordButton", "playButton", "stopButton"]) if ($(id)) col.appendChild($(id));
    col.appendChild(el("div", null, "sdSpacer"));
    for (const id of ["letterUpButton", "falseStartButton"]) if ($(id)) col.appendChild($(id));
    if ($("toneButton")) $("toneButton").remove();
    for (const b of col.querySelectorAll("button")) b.classList.add("sdRound");

    // Top info bar and transport stay on screen on every tab (like SD Remote).
    const header = el("div", "sdHeader");
    header.appendChild(top);
    header.appendChild(mix); // L / R bus stays with the top bar on every tab
    const tabs = document.querySelector(".tabs");
    if (tabs && tabs.parentNode) tabs.parentNode.insertBefore(header, tabs.nextSibling);
    else document.body.insertBefore(header, document.body.firstChild);
    document.body.appendChild(col);

    home.classList.add("sdLayout");
    document.body.classList.add("sdPersistent");
    measureBars();
    window.addEventListener("resize", () => requestAnimationFrame(measureBars));
    setTimeout(measureBars, 1200);
  }

  // Heights of the tab bar and bottom status bar, in vh (the page is laid out
  // in vh and may be scaled to fit), for the fixed transport column and the
  // tab content height.
  function measureBars() {
    // CSS vh in px (measured outside <body>, which may be scaled to fit).
    let probe = document.getElementById("sdVhProbe");
    if (!probe) {
      probe = document.createElement("div");
      probe.id = "sdVhProbe";
      probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:100vh;visibility:hidden;pointer-events:none";
      document.documentElement.appendChild(probe);
    }
    const vh = probe.getBoundingClientRect().height / 100 || 1;
    const scale = (() => { const m = /scale\(([\d.]+)\)/.exec(document.body.style.transform || ""); return m ? Number(m[1]) : 1; })();
    const tabs = document.querySelector(".tabs"), bar = $("status");
    const root = document.documentElement.style;
    if (tabs) root.setProperty("--navH", (tabs.getBoundingClientRect().height / scale / vh).toFixed(2) + "vh");
    if (bar) root.setProperty("--barH", (bar.getBoundingClientRect().height / scale / vh).toFixed(2) + "vh");
  }

  // ---- Inline take cards -------------------------------------------------
  const cardState = { 0: { scene: "", take: "", notes: "" }, 1: { scene: "", take: "", notes: "" } };
  window.__788nextTake = () => ({ ...cardState[1] });  // for the Take List's Next take page
  const stripScene = (v) => String(v || "").trim().replace(/^\d{2}_/, "");
  const stripTake = (v) => String(v || "").trim().replace(/_\d{2}$/, "");

  function makeTakeCard(idx) {
    const card = el("div", "sdCard" + idx, "sdTakeCard");
    card.innerHTML = `<div class="sdCardTitle">${idx ? "NEXT" : "CURRENT"}</div>` +
      ["scene", "take", "notes"].map((f) =>
        `<label class="sdCardRow"><span>${f === "scene" ? "Scene" : f === "take" ? "Take" : "Notes"}</span>` +
        `<input id="sdCard${idx}_${f}" data-field="${f}" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="done"></label>`).join("");
    for (const input of card.querySelectorAll("input")) {
      input.addEventListener("focus", () => { input.dataset.editing = "1"; setTimeout(() => input.select(), 0); });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); input.blur(); }
        if (e.key === "Escape") { input.value = cardState[idx][input.dataset.field]; input.dataset.cancel = "1"; input.blur(); }
      });
      input.addEventListener("input", () => {
        // Next take: a new scene starts at take 1 only if the 788T's Take Reset Mode says so. This is a preview from
        // the last reading; sdWriteTakeFields reads the setting again when it saves.
        if (idx === 1 && input.dataset.field === "scene") {
          const takeInput = $("sdCard1_take");
          if (input.value.trim() !== cardState[1].scene) { if (!takeInput.dataset.userSet && window.__788takeResets === true) takeInput.value = "1"; }
          else if (!takeInput.dataset.userSet) takeInput.value = cardState[1].take;
        }
        if (input.dataset.field === "take") input.dataset.userSet = "1";
      });
      input.addEventListener("blur", () => setTimeout(() => commitCard(idx, input), 0));
    }
    return card;
  }

  async function commitCard(idx, input) {
    const card = $("sdCard" + idx);
    if (card && card.contains(document.activeElement)) return; // moved to another field of the same card
    const inputs = ["scene", "take", "notes"].map((f) => $("sdCard" + idx + "_" + f));
    const cancelled = inputs.some((i) => i.dataset.cancel);
    const vals = Object.fromEntries(inputs.map((i) => [i.dataset.field, i.value.trim()]));
    const takeAuto = !inputs[1].dataset.userSet;  // the take wasn't typed: the 788T's Take Reset Mode decides it
    for (const i of inputs) { delete i.dataset.editing; delete i.dataset.cancel; delete i.dataset.userSet; }
    const st = cardState[idx];
    if (cancelled) { fillCard(idx); return; }
    const sceneTakeChanged = vals.scene !== st.scene || vals.take !== st.take;
    const notesChanged = vals.notes !== st.notes;
    if (!window.sdWriteTakeFields || (!sceneTakeChanged && !notesChanged)) { fillCard(idx); return; }
    card.classList.add("saving");
    if (sceneTakeChanged) await window.sdWriteTakeFields(idx, "sceneTake", { scene: vals.scene, take: vals.take, takeAuto, originalScene: st.scene, originalTake: st.take });
    if (notesChanged) await window.sdWriteTakeFields(idx, "notes", { notes: vals.notes });
    card.classList.remove("saving");
  }

  function fillCard(idx) {
    const st = cardState[idx];
    for (const f of ["scene", "take", "notes"]) {
      const i = $("sdCard" + idx + "_" + f);
      if (i && !i.dataset.editing) i.value = st[f];
    }
  }

  // Called by the app whenever it refreshes the Current / Next take buttons.
  window.sdTakeCardRender = function (buttonId, rows) {
    const idx = buttonId === "currentTakeButton" ? 0 : buttonId === "nextTakeButton" ? 1 : -1;
    if (idx < 0) return;
    const r = (Array.isArray(rows) && rows.find((x) => Number(x.unitId) === 0)) || (rows && rows[0]);
    const card = $("sdCard" + idx);
    if (!r || !card) return;
    card.classList.toggle("error", !!r.error);
    card.title = r.error ? "U" + r.unitId + " " + r.error : "";
    if (r.error) return; // keep the last good values
    cardState[idx] = { scene: stripScene(r.scene), take: stripTake(r.take), notes: String(r.notes ?? cardState[idx].notes ?? "").trim() };
    fillCard(idx);
  };

  // Meter scale: -50 dBFS (left) to 0 dBFS (right), like SD Remote.
  function pct(dbBelow) { return Math.max(0, Math.min(100, (50 - Math.min(50, Number(dbBelow) || 0)) * 2)); }
  // Light the L/R labels from the (hidden) ARM buttons of tracks 1 and 2, which
  // the app keeps up to date with the 788T.
  function syncMixArm() {
    [["L", 1], ["R", 2]].forEach(([side, track]) => {
      const src = $("armButton" + track), lab = $("sdArm" + side);
      if (lab) lab.classList.toggle("armed", !!(src && src.classList.contains("armed")));
    });
  }
  window.drawMixMeters = function (meters) {
    window.__sdTrackMeters = meters;
    const outTab = document.getElementById("outputs");
    if (window.sdDrawOutputMeters && outTab && outTab.classList.contains("active")) window.sdDrawOutputMeters();
    syncMixArm();
    if (!Array.isArray(meters)) return;
    ["L", "R"].forEach((side, i) => {
      const m = meters[i], fill = $("sdMix" + side), peak = $("sdMixPeak" + side);
      if (!m || !fill) return;
      fill.style.clipPath = `inset(0 ${100 - pct(m.vuDbBelowFs)}% 0 0)`;
      if (peak) peak.style.left = `calc(${pct(m.peakDbBelowFs)}% - 2px)`;
    });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();

/* Bridge mode: send the page's console messages and errors to the Pi, which
   writes them to its journal. Lets problems on an iPad or tablet be read
   afterwards. Batched every 2 s, at most 60 lines per batch. */
(function () {
  if (!window.CL788_BRIDGE || !window.fetch) return;
  const queue = [];
  const TRACE = new URLSearchParams(location.search).has("trace");
  const fmt = (a) => { try { return typeof a === "string" ? a : a instanceof Error ? a.message : JSON.stringify(a); } catch (_) { return String(a); } };
  const add = (level, args) => {
    if (queue.length < (TRACE ? 4000 : 600)) queue.push(`${new Date().toISOString().slice(11, 23)} ${level} ${Array.from(args).map(fmt).join(" ").slice(0, 380)}`);
  };
  for (const level of ["log", "warn", "error"]) {
    const orig = console[level].bind(console);
    console[level] = function () { add(level, arguments); return orig.apply(null, arguments); };
  }
  window.addEventListener("error", (e) => add("ERROR", [e.message + " @" + (e.lineno || "?")]));
  window.addEventListener("unhandledrejection", (e) => add("REJECT", [e.reason && e.reason.message ? e.reason.message : String(e.reason)]));
  add("info", ["page loaded: " + navigator.userAgent + " " + innerWidth + "x" + innerHeight]);
  setInterval(() => {
    if (!queue.length) return;
    const max = TRACE ? 400 : 60;  // ?trace sends far more lines
    const dropped = queue.length > max ? queue.length - max : 0;
    const batch = queue.splice(0, max);
    if (dropped) { queue.length = 0; batch.push(`(${dropped} more lines dropped)`); }
    fetch("/clientlog", { method: "POST", body: batch.join("\n"), keepalive: true }).catch(() => {});
  }, 2000);
})();

/* USB | Wi-Fi switch next to Connect (one app, two links, like SD Remote).
   Shown only when both links are possible (Android Chrome on the Pi's page).
   Changing it is only allowed while disconnected. */
(function () {
  function build() {
    const links = window.CL788_LINKS || [];
    if (links.length < 2 || !window.CL788_setLink || document.getElementById("linkSwitch")) return;
    const anchor = document.getElementById("connectButtons");
    if (!anchor || !anchor.parentNode) return;
    const wrap = document.createElement("div");
    wrap.id = "linkSwitch";
    const names = { usb: "USB", ws: "Wi-Fi" };
    for (const link of ["usb", "ws"]) {
      if (!links.includes(link)) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.link = link;
      b.textContent = names[link];
      b.onclick = () => {
        if (window.recorder && window.recorder.isConnected && window.recorder.isConnected()) {
          const st = document.getElementById("statusText");
          if (st) st.textContent = "Disconnect first, then switch between USB and Wi-Fi.";
          return;
        }
        if (window.CL788_setLink(link)) refresh();
      };
      wrap.appendChild(b);
    }
    anchor.parentNode.insertBefore(wrap, anchor);
    refresh();
  }
  function refresh() {
    for (const b of document.querySelectorAll("#linkSwitch button")) b.classList.toggle("active", b.dataset.link === window.CL788_TRANSPORT);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();

/* ROUTING tab (SD Remote / CL-WIFI style): one grid, inputs down the side and
   tracks across the top. Tap a cell to route or unroute that input to that
   track. In PRE/POST mode, tapping a routed cell switches it between pre- and
   post-fader. Uses the app's own routing functions (C.Link 81/82/83/84). */
(function () {
  const TRACKS = ["L", "R", "A", "B", "C", "D", "E", "F", "G", "H", "X1", "X2"];
  let mode = "route";
  const $ = (id) => document.getElementById(id);

  function build() {
    const inputsBtn = document.querySelector(`.tabs button[onclick="showTab('inputs')"]`);
    const inputsTab = $("inputs");
    if (!inputsBtn || !inputsTab || $("routing")) return;
    const btn = document.createElement("button");
    btn.textContent = "ROUTING";
    btn.style.fontSize = "4vh";
    btn.setAttribute("onclick", "showTab('routing')");
    inputsBtn.parentNode.insertBefore(btn, inputsBtn.nextSibling);
    btn.addEventListener("click", () => setTimeout(load, 0));

    const tab = document.createElement("div");
    tab.id = "routing";
    tab.className = "tab";
    tab.innerHTML = `
      <div id="rtBar">
        <span class="rtTitle">Input → track routing</span>
        <div id="rtMode"><button data-mode="route" class="active">ROUTE</button><button data-mode="prepost">PRE / POST</button></div>
        <button id="rtReload" type="button">REFRESH</button>
        <span id="rtHint">Tap a cell to route an input to a track.</span>
      </div>
      <div id="rtGrid"></div>`;
    inputsTab.parentNode.insertBefore(tab, inputsTab.nextSibling);
    for (const b of tab.querySelectorAll("#rtMode button")) b.onclick = () => {
      mode = b.dataset.mode;
      for (const x of tab.querySelectorAll("#rtMode button")) x.classList.toggle("active", x === b);
      $("rtHint").textContent = mode === "route" ? "Tap a cell to route an input to a track." : "Tap a routed cell to switch it between PRE and POST fader.";
      render();
    };
    $("rtReload").onclick = load;
    render();
  }

  function state() {
    try { return window.__788routingState ? window.__788routingState() : null; } catch (_) { return null; }
  }

  function render() {
    const grid = $("rtGrid");
    if (!grid) return;
    const st = state();
    const has = st && Object.keys(st.routes || {}).length;
    let html = `<div class="rtCorner"></div>` + TRACKS.map((t) => `<div class="rtHead">${t}</div>`).join("");
    for (let input = 1; input <= 8; input++) {
      html += `<div class="rtRowHead">IN ${input}</div>`;
      for (let track = 1; track <= TRACKS.length; track++) {
        const on = has && st.routes[input] && !!st.routes[input][track - 1];
        const post = has && st.prePost[input] && !!st.prePost[input][track - 1];
        const cls = !has ? "unknown" : !on ? "off" : post ? "post" : "pre";
        const label = !has ? "" : !on ? "" : post ? "POST" : "PRE";
        html += `<button type="button" class="rtCell ${cls}" data-input="${input}" data-track="${track}">${label}</button>`;
      }
    }
    grid.innerHTML = html;
    if (!has) grid.insertAdjacentHTML("beforeend", `<div class="rtEmpty">Connect, then tap REFRESH to load the routing.</div>`);
    for (const cell of grid.querySelectorAll(".rtCell")) cell.onclick = () => tap(cell);
    if (has && window.sdRefreshStripInputs) window.sdRefreshStripInputs();
  }
  window.sdRenderRouting = render;

  async function tap(cell) {
    const input = Number(cell.dataset.input), track = Number(cell.dataset.track);
    if (!window.recorder || !window.recorder.isConnected()) return;
    if (mode === "prepost" && !cell.classList.contains("pre") && !cell.classList.contains("post")) return;
    cell.classList.add("busy");
    try {
      if (mode === "route") await window.toggleInputRoute(input, track);
      else await window.toggleInputPrePostRoute(input, track);
    } finally {
      render();
    }
  }

  async function load() {
    const api = window.__788;
    if (!api || !window.recorder || !window.recorder.isConnected() || !$("routing").classList.contains("active")) { render(); return; }
    try { await api.runExclusiveOperation("Loading routing...", () => api.refreshInputRoutingMatrix()); }
    catch (e) { console.log("Routing load failed:", e && e.message ? e.message : e); }
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();

/* Home page channel strips (SD Remote style): editable track name at the top,
   meter, ARM, MUTE (tracks A-H = inputs 1-8), channel letter at the bottom.
   Strips are rebuilt by the app on connect, so they're augmented whenever
   #meterView changes. */
(function () {
  const $ = (id) => document.getElementById(id);
  const LABELS = ["L", "R", "A", "B", "C", "D", "E", "F", "G", "H", "X1", "X2"];
  const mutes = {};

  function stripInfo(channel) {
    const m = /^(?:unit(\d+)_)?meter(\d+)$/.exec(channel.id || "");
    return m ? { unit: Number(m[1] || 0), track: Number(m[2]) } : null;
  }

  function augment() {
    const view = $("meterView");
    if (!view || !document.body.classList.contains("sdPersistent")) return;
    for (const ch of view.querySelectorAll(".channel")) {
      const info = stripInfo(ch);
      if (!info || ch.dataset.sdStrip) continue;
      ch.dataset.sdStrip = "1";
      // Name box at the top
      const name = document.createElement("input");
      name.className = "sdTrackName";
      name.type = "text";
      name.maxLength = 16;
      name.placeholder = LABELS[info.track - 1] || "";
      name.autocomplete = "off";
      name.spellcheck = false;
      name.setAttribute("enterkeyhint", "done");
      const btn = ch.querySelector(".trackButton");
      const current = btn ? (btn.querySelector(".trackButtonLine2") || {}).textContent || "" : "";
      name.value = current.trim();
      name.dataset.orig = name.value;
      name.addEventListener("focus", () => { name.dataset.editing = "1"; setTimeout(() => name.select(), 0); });
      name.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); name.blur(); }
        if (e.key === "Escape") { name.value = name.dataset.orig || ""; name.blur(); }
      });
      name.addEventListener("blur", async () => {
        delete name.dataset.editing;
        const v = name.value.trim();
        if (v === (name.dataset.orig || "") || !window.sdWriteTrackName) { name.value = name.dataset.orig || ""; return; }
        name.classList.add("saving");
        const ok = await window.sdWriteTrackName(info.unit, info.track, v);
        name.classList.remove("saving");
        if (!ok) name.value = name.dataset.orig || "";
      });
      ch.insertBefore(name, ch.firstChild);
      // MUTE under ARM, for tracks A-H (inputs 1-8), unit 0 only
      const input = info.track - 2;
      const arm = ch.querySelector(".armButton");
      const mute = document.createElement("button");
      mute.type = "button";
      mute.className = "muteButton";
      mute.textContent = "MUTE";
      if (info.unit === 0 && info.track >= 3) {
        const fed = feederFor(info.track);
        if (fed) { mute.dataset.input = String(fed); mute.title = "Mute input " + fed; } else { mute.classList.add("blank"); mute.disabled = true; }
        mute.classList.toggle("muted", !!mutes[fed]);
        mute.onclick = () => { const n = Number(mute.dataset.input); if (n && window.sdToggleMute) window.sdToggleMute(n, !mute.classList.contains("muted")); };
      } else {
        mute.classList.add("blank");
        mute.disabled = true;
      }
      if (arm && arm.nextSibling) ch.insertBefore(mute, arm.nextSibling);
      else ch.appendChild(mute);
    }
  }

  // Track names from the app (called whenever it relabels a strip).
  window.sdTrackNameRender = function (button, label, name) {
    const ch = button && button.closest ? button.closest(".channel") : null;
    const box = ch && ch.querySelector(".sdTrackName");
    if (!box) return;
    box.dataset.orig = String(name || "").trim() === "OFFLINE" ? "" : String(name || "").trim();
    if (!box.dataset.editing) box.value = box.dataset.orig;
  };
  // Which input feeds each track, from the 788T's routing (falls back to the
  // factory layout, track A = input 1, until the routing has been read).
  function feederFor(track) {
    const st = window.__788routingState ? window.__788routingState() : null;
    const has = st && st.routes && Object.keys(st.routes).length;
    if (!has) return track >= 3 && track <= 10 ? track - 2 : 0;
    const feeders = [];
    for (let n = 1; n <= 8; n++) if (st.routes[n] && st.routes[n][track - 1]) feeders.push(n);
    return feeders.includes(track - 2) ? track - 2 : (feeders[0] || 0);
  }
  window.sdRefreshStripInputs = function () {
    for (const ch of document.querySelectorAll("#meterView .channel")) {
      const info = stripInfo(ch), mute = ch.querySelector(".muteButton");
      if (!info || !mute || info.unit !== 0 || info.track <= 2) continue;
      const input = feederFor(info.track);
      if (input) { mute.dataset.input = String(input); mute.title = "Mute input " + input; mute.classList.remove("blank"); mute.disabled = false; }
      else { delete mute.dataset.input; mute.classList.add("blank"); mute.disabled = true; }
      mute.classList.toggle("muted", !!(input && mutes[input]));
    }
  };
  window.sdMuteRender = function (state) {
    Object.assign(mutes, state || {});
    for (const b of document.querySelectorAll(".muteButton[data-input]")) b.classList.toggle("muted", !!mutes[b.dataset.input]);
  };

  function start() {
    const view = $("meterView");
    if (!view) return;
    augment();
    new MutationObserver(() => augment()).observe(view, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(start, 0));
  else setTimeout(start, 0);
})();


/* Fat channel (SD Remote style). Tap a strip's letter box (L, R, A-H, X1, X2).
   Tracks A-H show input 1-8's settings with sliders and switches: name, source,
   48V, iso pre/post, mute, pan, delay | phase, limiter (+ the 788T's global
   threshold, recovery, knee), low cut (on, frequency, slope) | parametric EQ
   with a live curve. L, R, X1, X2 show the track name, which inputs feed it,
   and the L/R or X1/X2 mix limiter and link. "All inputs" holds the global input
   settings that used to be at the top of the Inputs tab. Values are sent a
   few times a second while sliding and once on release, then read back. */
(function () {
  const $ = (id) => document.getElementById(id);
  const TR = ["L", "R", "A", "B", "C", "D", "E", "F", "G", "H", "X1", "X2"];
  const api = () => window.__788, rec = () => window.recorder;
  const S = { track: 3, input: 1, name: "", mute: false, pan: 0, delay: 0, src: "Mic", p48: false, lcOn: false, lcHz: 80, slope12: true,
              pol: false, lim: false, eqOn: false, f: 1000, g: 0, q: 1.0, iso: null, feeds: {},
              limThr: 40, limRec: 120, knee: 0, tLim: false, tLink: false };
  const KNEES = ["Hard", "Soft", "Hard 20:1", "Soft 20:1"];  // 788T menu order = stored value 0-3
  const send = {};
  const qF = (v) => { v = Math.max(30, Math.min(20000, v)); return v <= 10000 ? Math.round(v / 10) * 10 : Math.round(v / 100) * 100; };
  const qQ = (v) => Math.round(Math.max(0.1, Math.min(10, v)) * 10) / 10;
  const fmtF = (f) => (f >= 1000 ? (f / 1000).toFixed(2).replace(/\.?0+$/, "") + " kHz" : f + " Hz");
  const panLab = (p) => (p === 0 ? "C" : p < 0 ? "L" + -p : "R" + p);

  // slider defs: key -> [min, max, step(on slider scale), toSlider, fromSlider, fmt, default]
  const SL = {
    pan: [-100, 100, 1, (v) => v, (x) => Math.round(x), panLab, 0],
    delay: [0, 300, 1, (v) => v, (x) => Math.round(x), (v) => (v / 10).toFixed(1) + " ms", 0],
    lcHz: [40, 320, 10, (v) => v, (x) => Math.round(x / 10) * 10, (v) => v + " Hz", 80],
    f: [0, 1000, 1, (v) => Math.round(1000 * Math.log(v / 30) / Math.log(20000 / 30)), (x) => qF(30 * Math.pow(20000 / 30, x / 1000)), fmtF, 1000],
    g: [-12, 12, 1, (v) => v, (x) => Math.round(x), (v) => (v > 0 ? "+" : "") + v + " dB", 0],
    q: [0, 1000, 1, (v) => Math.round(1000 * Math.log(v / 0.1) / Math.log(100)), (x) => qQ(0.1 * Math.pow(100, x / 1000)), (v) => v.toFixed(1), 1.0],
    // Limiter (all inputs): threshold stored as tenths of a dB below 0 dBFS, -2.0 to -12.0; recovery 50-2000 ms.
    limThr: [-120, -20, 1, (v) => -v, (x) => -Math.round(x), (v) => "−" + (v / 10).toFixed(1) + " dBFS", 40],
    limRec: [50, 2000, 10, (v) => v, (x) => Math.round(x / 10) * 10, (v) => v + " ms", 120],
  };

  function row(label, ctl, extra) { return `<div class="fcRow"><span class="fcLab">${label}</span>${ctl}${extra || ""}</div>`; }
  const sw = (id) => `<button class="fcSw" id="fc_${id}" type="button"><span></span></button>`;
  const slider = (k) => `<input class="fcSlider" id="fc_${k}" type="range" min="${SL[k][0]}" max="${SL[k][1]}" step="${SL[k][2]}"><span class="fcVal" id="fcv_${k}"></span>`;

  function build() {
    if ($("fcWin")) return;
    const w = document.createElement("div");
    w.id = "fcWin";
    w.innerHTML = `
      <div class="fcHead">
        <div class="fcTitle" id="fcTitle">A</div>
        <input id="fc_name" class="fcText fcHeadName" type="text" maxlength="16" placeholder="track name" autocomplete="off" spellcheck="false" enterkeyhint="done">
        <span id="fcNote"></span>
        <button class="fcClose" id="fcClose" type="button">✕</button>
      </div>
      <div class="fcFeedRow">
        <span class="fcLab">Fed by</span><div id="fc_feeds" class="fcFeeds"></div>
        <span id="fc_editWrap"><span class="fcLab" style="flex:0 0 auto">Editing</span><div class="fcSeg" id="fc_edit"></div></span>
      </div>
      <div class="fcMixLim" id="fcMixLim">${row(`<span id="fcMixLimLab">L/R limiter</span>`, sw("tLim"), sw("tLink") + `<span class="fcHint">link</span>`)}</div>
      <div class="fcEmpty" id="fcEmpty">No input is routed to this track. Tap an input above to route it.</div>
      <div class="fcMain" id="fcInputView">
        <div class="fcCol">
          ${row("Source", `<div class="fcSeg" id="fc_src"><button data-v="Mic">Mic</button><button data-v="Line">Line</button><button data-v="Digital">AES</button></div>`, sw("p48").replace('class="fcSw"', 'class="fcSw fcP48"') + `<span class="fcHint">48V</span>`)}
          ${row("Iso", `<button class="fcBtn" id="fc_iso" type="button">–</button>`, `<span class="fcHint" id="fc_isoHint"></span>`)}
          ${row("Mute", sw("mute"))}
          ${row("Pan <i>CL-9</i>", slider("pan"))}
          ${row("Delay", slider("delay"))}
        </div>
        <div class="fcCol">
          ${row("Phase", sw("pol"))}
          ${row("Limiter", sw("lim"))}
          <div class="fcLimiter">
            ${row("Threshold", slider("limThr"), `<span class="fcHint">all inputs</span>`)}
            ${row("Recovery", slider("limRec"))}
            ${row("Knee", `<div class="fcSeg" id="fc_knee">${KNEES.map((k, i) => `<button data-v="${i}">${k}</button>`).join("")}</div>`)}
          </div>
          ${row("Low cut", slider("lcHz"), sw("lcOn"))}
          ${row("Slope", `<div class="fcSeg" id="fc_slope"><button data-v="6">6 dB</button><button data-v="12">12 dB</button></div>`, `<span class="fcHint">all inputs</span>`)}
        </div>
        <div class="fcCol fcEq">
          <div class="fcEqHead"><span>EQ <i>CL-9</i></span>${sw("eqOn")}</div>
          <canvas id="fcCurve"></canvas>
          ${row("Freq", slider("f"))}
          ${row("Gain", slider("g"))}
          ${row("Q", slider("q"))}
        </div>
      </div>
      <details class="fcAll" id="fcAll"><summary>All inputs</summary><div id="fcGlobals"></div></details>
      <div class="fcTabs" id="fcTabs">${TR.map((t, i) => `<button type="button" data-track="${i + 1}">${t}</button>`).join("")}</div>`;
    document.body.appendChild(w);

    $("fcClose").onclick = close;
    for (const b of w.querySelectorAll("#fcTabs button")) b.onclick = () => open(Number(b.dataset.track));
    for (const k of Object.keys(SL)) {
      const el = $("fc_" + k);
      el.addEventListener("input", () => { S[k] = SL[k][4](Number(el.value)); paint(); write(k, false); });
      el.addEventListener("change", () => write(k, true));
      el.addEventListener("dblclick", () => { S[k] = SL[k][6]; paint(); write(k, true); });
    }
    for (const k of ["mute", "p48", "lcOn", "pol", "lim", "eqOn", "tLim", "tLink"]) $("fc_" + k).onclick = () => { S[k] = !S[k]; paint(); write(k, true); };
    for (const b of w.querySelectorAll("#fc_knee button")) b.onclick = () => { S.knee = Number(b.dataset.v); paint(); write("knee", true); };
    for (const b of w.querySelectorAll("#fc_src button")) b.onclick = () => { S.src = b.dataset.v; paint(); write("src", true); };
    for (const b of w.querySelectorAll("#fc_slope button")) b.onclick = () => { S.slope12 = b.dataset.v === "12"; paint(); write("slope", true); };
    $("fc_iso").onclick = isoToggle;
    for (const id of ["fc_name"]) {
      const el = $(id);
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); el.blur(); } });
      el.addEventListener("change", async () => { const v = el.value.trim(); if (v !== S.name && window.sdWriteTrackName) { S.name = v; await window.sdWriteTrackName(0, S.track, v); } });
    }
    // Move the Inputs tab's "all inputs" settings here (their handlers come with them).
    const g = document.querySelector("#inputs .inputGlobalSettings");
    if (g) $("fcGlobals").appendChild(g);
    $("fcAll").addEventListener("toggle", loadGlobals);
    window.addEventListener("resize", () => { if (w.classList.contains("open")) drawCurve(); });
  }

  function paint() {
    const isInput = !!S.input;
    $("fcInputView").style.display = isInput ? "" : "none";
    $("fcEmpty").style.display = !isInput && S.routingKnown ? "" : "none";
    $("fcTitle").textContent = TR[S.track - 1] + (S.input ? " · input " + S.input : "");
    if (window.sdFcNrSync) window.sdFcNrSync(S.input);  // the NR section shows on the loop's return input
    const feeders = Object.keys(S.feeds).filter((n) => S.feeds[n]).map(Number);
    const ed = $("fc_edit");
    $("fc_editWrap").style.display = feeders.length > 1 ? "" : "none";
    ed.innerHTML = feeders.map((n) => `<button type="button" data-in="${n}" class="${n === S.input ? "on" : ""}">IN ${n}</button>`).join("");
    for (const b of ed.querySelectorAll("button")) b.onclick = () => { S.input = Number(b.dataset.in); readIso(); paint(); readInput(); };
    for (const k of Object.keys(SL)) {
      const el = $("fc_" + k);
      if (el && document.activeElement !== el) el.value = SL[k][3](S[k]);
      const v = $("fcv_" + k);
      if (v) v.textContent = SL[k][5](S[k]);
    }
    for (const k of ["mute", "p48", "lcOn", "pol", "lim", "eqOn", "tLim", "tLink"]) $("fc_" + k).classList.toggle("on", !!S[k]);
    for (const b of document.querySelectorAll("#fc_knee button")) b.classList.toggle("on", Number(b.dataset.v) === S.knee);
    const pair = mixPair(S.track);
    $("fcMixLim").style.display = pair ? "" : "none";
    if (pair) $("fcMixLimLab").textContent = (pair[0] === 0 ? "L/R" : "X1/X2") + " limiter";
    $("fc_mute").classList.toggle("mute", true);
    for (const b of document.querySelectorAll("#fc_src button")) b.classList.toggle("on", b.dataset.v === S.src);
    for (const b of document.querySelectorAll("#fc_slope button")) b.classList.toggle("on", (b.dataset.v === "12") === S.slope12);
    const iso = $("fc_iso");
    iso.textContent = S.iso === "pre" ? "PRE" : S.iso === "post" ? "POST" : "not routed";
    iso.className = "fcBtn " + (S.iso || "none");
    $("fc_isoHint").textContent = S.iso ? `input ${S.input} → track ${TR[S.track - 1]}` : "";
    for (const b of document.querySelectorAll("#fcTabs button")) b.classList.toggle("on", Number(b.dataset.track) === S.track);
    { const el = $("fc_name"); if (document.activeElement !== el) el.value = S.name; }
    const feeds = $("fc_feeds");
    feeds.innerHTML = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<button type="button" data-in="${n}" class="${S.feeds[n] ? "on" : ""}">IN ${n}</button>`).join("");
    for (const b of feeds.querySelectorAll("button")) b.onclick = async () => { await window.toggleInputRoute(Number(b.dataset.in), S.track); await readRouting(); if (S.input) readInput(); };
    $("fcWin").classList.toggle("eqOff", !S.eqOn);
    drawCurve();
  }

  function drawCurve() {
    const c = $("fcCurve");
    if (!c || !c.offsetParent) return;
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    c.width = Math.max(10, r.width * dpr); c.height = Math.max(10, r.height * dpr);
    const x = c.getContext("2d"), W = c.width, H = c.height, rng = 18;
    x.fillStyle = "#0b0b0b"; x.fillRect(0, 0, W, H);
    const fx = (f) => (Math.log(f / 20) / Math.log(1000)) * W, gy = (db) => H / 2 - (db / rng) * (H / 2) * 0.9;
    x.lineWidth = dpr; x.font = `${10 * dpr}px Arial`; x.fillStyle = "#555";
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { x.strokeStyle = "#222"; x.beginPath(); x.moveTo(fx(f), 0); x.lineTo(fx(f), H); x.stroke(); x.fillText(f >= 1000 ? f / 1000 + "k" : String(f), fx(f) + 2 * dpr, H - 3 * dpr); }
    for (const db of [-12, 0, 12]) { x.strokeStyle = db ? "#222" : "#444"; x.beginPath(); x.moveTo(0, gy(db)); x.lineTo(W, gy(db)); x.stroke(); }
    const fs = 48000, A = Math.pow(10, S.g / 40), w0 = 2 * Math.PI * S.f / fs, al = Math.sin(w0) / (2 * S.q), cw = Math.cos(w0);
    const b = [1 + al * A, -2 * cw, 1 - al * A], a = [1 + al / A, -2 * cw, 1 - al / A];
    const mag = (f) => {
      let db = 0;
      if (S.eqOn) {
        const w = 2 * Math.PI * f / fs, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
        const nr = b[0] + b[1] * c1 + b[2] * c2, ni = -(b[1] * s1 + b[2] * s2), dr = a[0] + a[1] * c1 + a[2] * c2, di = -(a[1] * s1 + a[2] * s2);
        db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
      }
      if (S.lcOn) { const rr = f / S.lcHz; db += S.slope12 ? 20 * Math.log10((rr * rr) / Math.sqrt(1 + rr ** 4)) : 20 * Math.log10(rr / Math.sqrt(1 + rr * rr)); }
      return Math.max(-rng, db);
    };
    x.beginPath();
    for (let i = 0; i <= W; i += dpr) { const y = gy(mag(20 * Math.pow(1000, i / W))); i ? x.lineTo(i, y) : x.moveTo(i, y); }
    x.lineWidth = 2.5 * dpr; x.strokeStyle = S.eqOn || S.lcOn ? "#3fd27a" : "#666"; x.stroke();
    if (S.eqOn) { x.fillStyle = "#ffd23f"; x.beginPath(); x.arc(fx(S.f), gy(S.g), 5 * dpr, 0, 7); x.fill(); }
  }

  // ---- reads / writes ----
  const cmd = (fn) => api().safeCommand(fn);
  function setter(key) {
    const r = rec(), n = S.input, did = 41 + n - 1;
    return {
      mute: () => window.sdToggleMute(n, S.mute),
      pan: () => cmd(() => r.Set_Input_Pan(n, S.pan === 0 ? 128 : Math.round(128 + (S.pan / 100) * 127))),
      delay: () => cmd(() => r.setUInt16Setting(did, S.delay)),
      src: () => cmd(() => r.Set_Input_Source(n, S.src)),
      p48: () => cmd(() => r.Set_Input_Phantom_Power(n, S.p48)),
      lcOn: () => cmd(() => r.Set_Input_Low_Cut_Enable(n, S.lcOn)),
      lcHz: () => cmd(() => r.Set_Input_Low_Cut_Frequency(n, S.lcHz)),
      slope: () => cmd(() => r.Set_Input_Low_Cut_Slope(S.slope12 ? "_12dB_Per_Oct" : "_6dB_Per_Oct")),
      pol: () => cmd(() => r.Set_Input_Polarity(n, S.pol)),
      lim: () => cmd(() => r.Set_Input_Limiter_Enable(n, S.lim)),
      eqOn: () => cmd(() => r.Set_Input_EQ_Enable(n, S.eqOn)),
      f: () => cmd(() => r.Set_Input_EQ_Frequency(n, S.f)),
      g: () => cmd(() => r.Set_Input_EQ_Gain(n, S.g)),
      q: () => cmd(() => r.Set_Input_EQ_Q(n, S.q)),
      limThr: () => cmd(() => r.setByteSetting(231, S.limThr)),
      limRec: () => cmd(() => r.setUInt16Setting(235, S.limRec)),
      knee: () => cmd(() => r.setByteSetting(179, S.knee)),
      tLim: () => setTrackBit(() => r.Get_Track_Limiter_Enables(), (b) => r.Set_Track_Limiter_Enables(b), S.tLim),
      tLink: () => setTrackBit(() => r.Get_Track_Limiter_Links(), (b) => r.Set_Track_Limiter_Links(b), S.tLink),
    }[key];
  }
  // Mix limiters: the 788T's Inputs screen has limiter on/off and link for the L/R and X1/X2 mixes (next to the
  // master levels). Stored one bit per track (L R A-H X1 X2, as the tabs); only L, R, X1, X2 mean anything, and
  // each pair is switched together.
  function mixPair(track) { return track === 1 || track === 2 ? [0, 1] : track === 11 || track === 12 ? [10, 11] : null; }
  async function setTrackBit(get, set, on) {
    const pair = mixPair(S.track);
    if (!pair) return;
    const bools = await cmd(() => get());
    for (const i of pair) bools[i] = on;
    await cmd(() => set(bools));
  }
  function write(key, final) {
    if (!rec() || !rec().isConnected()) { note("Not connected."); return; }
    const st = send[key] || (send[key] = { t: 0, timer: null }), track = S.track;
    const go = async () => {
      st.t = Date.now(); st.timer = null;
      try {
        await setter(key)(); note("");
        if (final && key !== "mute") setTimeout(async () => {
          if (track !== S.track) return;
          if (S.input) return readInput();
          if (key === "tLim" || key === "tLink") { const v = await readMixLimiter(track); if (track === S.track) { Object.assign(S, v); paint(); } }
        }, 400);
      }
      catch (e) { note("Write failed: " + (e.message || e)); }
    };
    if (final) { clearTimeout(st.timer); go(); return; }
    if (Date.now() - st.t > 250) go(); else if (!st.timer) st.timer = setTimeout(go, 250);
  }

  async function readInput() {
    const r = rec(), n = S.input, track = S.track;
    if (!r || !r.isConnected()) return;
    try {
      const v = {};
      v.src = String(await cmd(() => r.Get_Input_Source(n)));
      v.p48 = !!(await cmd(() => r.Get_Input_Phantom_Power(n)));
      v.lcOn = !!(await cmd(() => r.Get_Input_Low_Cut_Enable(n)));
      v.lcHz = Math.round(Math.max(40, Math.min(320, Number(await cmd(() => r.Get_Input_Low_Cut_Frequency(n))) || 80)) / 10) * 10;
      v.slope12 = String(await cmd(() => r.Get_Input_Low_Cut_Slope())) !== "_6dB_Per_Oct";
      v.pol = !!(await cmd(() => r.Get_Input_Polarity(n)));
      v.lim = !!(await cmd(() => r.Get_Input_Limiter_Enable(n)));
      v.mute = !!(await cmd(() => r.Get_Input_Mute(n)));
      const raw = Number(await cmd(() => r.Get_Input_Pan(n)));
      v.pan = Math.abs(raw - 128) <= 1 ? 0 : Math.max(-100, Math.min(100, Math.round(((raw - 128) / 127) * 100)));
      v.delay = Math.max(0, Math.min(300, Number(await cmd(() => r.getUInt16Setting(41 + n - 1))) || 0));
      v.eqOn = !!(await cmd(() => r.Get_Input_EQ_Enable(n)));
      v.f = qF(Number(await cmd(() => r.Get_Input_EQ_Frequency(n))) || 1000);
      v.g = Math.max(-12, Math.min(12, Math.round(Number(await cmd(() => r.Get_Input_EQ_Gain(n))) || 0)));
      v.q = qQ(Number(await cmd(() => r.Get_Input_EQ_Q(n))) || 1);
      Object.assign(v, await readLimiter(track));
      if (track !== S.track) return;
      Object.assign(S, v);
      note("");
      paint();
    } catch (e) { note("Read failed: " + (e.message || e)); }
  }

  async function readMixLimiter(track) {
    const r = rec();
    if (!mixPair(track)) return {};
    return {
      tLim: !!(await cmd(() => r.Get_Track_Limiter_Enables()))[track - 1],
      tLink: !!(await cmd(() => r.Get_Track_Limiter_Links()))[track - 1],
    };
  }
  async function readLimiter(track) {
    const r = rec();
    return {
      limThr: Math.max(20, Math.min(120, Number(await cmd(() => r.getByteSetting(231))) || 40)),
      limRec: Math.max(50, Math.min(2000, Number(await cmd(() => r.getUInt16Setting(235))) || 120)),
      knee: Math.max(0, Math.min(3, Number(await cmd(() => r.getByteSetting(179))) || 0)),
      ...(await readMixLimiter(track)),
    };
  }
  // Called from the app's ui tick every 3 s (build.py): limiter changes made on the 788T's menu show up here.
  window.sdFcLimiterPoll = async function () {
    const w = $("fcWin");
    if (!w || !w.classList.contains("open") || !rec() || !rec().isConnected()) return;
    if (!S.input && !mixPair(S.track)) return;
    if (Object.values(send).some((st) => st.timer || Date.now() - st.t < 1500)) return;  // just wrote: let it settle
    const track = S.track, v = S.input ? await readLimiter(track) : await readMixLimiter(track);
    if (track !== S.track) return;
    Object.assign(S, v);
    paint();
  };

  async function readRouting() {
    const a = api(), track = S.track;
    if (!a || !rec() || !rec().isConnected()) return;
    try { await a.runExclusiveOperation("Reading routing...", () => a.refreshInputRoutingMatrix()); } catch (_) {}
    const st = window.__788routingState ? window.__788routingState() : null;
    if (!st || track !== S.track) return;
    const bit = S.track - 1;
    S.feeds = {};
    for (let n = 1; n <= 8; n++) S.feeds[n] = !!(st.routes[n] && st.routes[n][bit]);
    S.routingKnown = true;
    // Show the input that actually feeds this track (keep the current pick if it still does).
    if (!S.input || !S.feeds[S.input]) {
      const feeders = Object.keys(S.feeds).filter((n) => S.feeds[n]).map(Number);
      S.input = feeders.includes(S.track - 2) ? S.track - 2 : (feeders[0] || 0);
    }
    readIso(st);
    if (window.sdRefreshStripInputs) window.sdRefreshStripInputs();
    paint();
  }

  function readIso(st) {
    st = st || (window.__788routingState ? window.__788routingState() : null);
    if (!st || !S.input) { S.iso = null; return; }
    const bit = S.track - 1, on = st.routes[S.input] && st.routes[S.input][bit];
    S.iso = !on ? null : (st.prePost[S.input] && st.prePost[S.input][bit] ? "post" : "pre");
  }

  async function isoToggle() {
    if (!S.iso || !window.toggleInputPrePostRoute) return;
    await window.toggleInputPrePostRoute(S.input, S.track);
    readRouting();
  }

  async function loadGlobals() {
    const a = api();
    if (!$("fcAll").open || !a || !rec() || !rec().isConnected()) return;
    try { a.bindInputGlobalDropdowns(); await a.runExclusiveOperation("Reading input settings...", () => a.refreshInputGlobals()); } catch (_) {}
  }

  function note(t) { const el = $("fcNote"); if (el) el.textContent = t; }

  function open(track) {
    build();
    S.track = track;
    S.input = 0; S.feeds = {}; S.routingKnown = false; S.iso = null;
    const box = document.querySelector(`#meter${track} .sdTrackName`);
    S.name = box ? box.value : "";
    $("fcWin").classList.add("open");
    note(rec() && rec().isConnected() ? "Reading..." : "Not connected.");
    paint();
    if (rec() && rec().isConnected()) (async () => {
      await readRouting();
      if (S.input && track === S.track) await readInput();
      else { note(""); if (mixPair(track)) { try { const v = await readMixLimiter(track); if (track === S.track) { Object.assign(S, v); paint(); } } catch (_) {} } }
    })();
  }
  function close() { const w = $("fcWin"); if (w) w.classList.remove("open"); if (window.sdFcNrSync) window.sdFcNrSync(0); }
  window.sdOpenFatChannel = open;
  window.sdCloseFatChannel = close;

  // Tap a strip's letter box to open it (replaces the old rename popup there).
  function hookStrips() {
    for (const btn of document.querySelectorAll("#meterView .channel > .trackButton")) {
      if (btn.dataset.fc) continue;
      const m = /^(?:unit\d+_)?trackButton(\d+)$/.exec(btn.id || "");
      if (!m || /^unit/.test(btn.id)) continue;
      btn.dataset.fc = "1";
      for (const a of ["onclick", "onpointerdown", "ontouchstart", "onmousedown"]) { btn.removeAttribute(a); btn[a] = null; }
      btn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); open(Number(m[1])); });
    }
  }
  function start() {
    const v = $("meterView");
    if (!v || !document.body.classList.contains("sdPersistent")) return;
    hookStrips();
    new MutationObserver(hookStrips).observe(v, { childList: true, subtree: true });
    // The fat channel replaces the INPUTS tab.
    const ib = document.querySelector(`.tabs button[onclick="showTab('inputs')"]`);
    if (ib) ib.style.display = "none";
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(start, 100));
  else setTimeout(start, 100);
})();

/* REPORT: moved from the bottom bar into the tab bar, between FILES and
   MONITORING (it still opens the Sound Report panel). */
(function () {
  function move() {
    const btn = document.querySelector(".srBtn");
    const files = document.querySelector(`.tabs button[onclick="showTab('files')"]`);
    if (!btn || !files) return false;
    btn.className = "srTabBtn";
    btn.style.fontSize = "4vh";
    files.parentNode.insertBefore(btn, files.nextSibling);
    // REPORT behaves like a tab: it lights up while the sheet is open, and any
    // other tab closes the sheet (and the fat channel).
    btn.addEventListener("click", () => {
      for (const b of document.querySelectorAll(".tabs button")) b.classList.toggle("active", b === btn);
      const fc = document.getElementById("fcWin");
      if (fc) fc.classList.remove("open");
    });
    for (const b of document.querySelectorAll(".tabs button")) {
      if (b === btn) continue;
      b.addEventListener("click", () => {
        const p = document.getElementById("srPanel");
        if (p) p.classList.remove("open");
        btn.classList.remove("active");
        const fc = document.getElementById("fcWin");
        if (fc) fc.classList.remove("open");
      }, true);
    }
    return true;
  }
  let tries = 0;
  const t = setInterval(() => { if (move() || ++tries > 40) clearInterval(t); }, 100);
})();

/* Failure messages pop up briefly in the middle of the screen (the bottom-bar
   status text is small and easy to miss). */
(function () {
  const BAD = /failed|did not verify|disabled|refused|can't|cannot|not connected|connect first|disconnect first|already at|connection lost/i;
  let last = "", timer = null;
  function toast(text) {
    let el = document.getElementById("sdToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "sdToast";
      el.onclick = () => el.classList.remove("show");
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.remove("show"), 5000);
  }
  function start() {
    const st = document.getElementById("statusText");
    if (!st) return;
    new MutationObserver(() => {
      const t = st.textContent.trim();
      // No red pop-ups while reconnecting by itself after the phone slept (transport-shim.js).
      if (t && t !== last && BAD.test(t) && !window.CL788_RECONNECTING) toast(t);
      last = t;
    }).observe(st, { childList: true, characterData: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* OUTPUTS tab, SD Remote style: six output strips (OUT 1-6) with a meter,
   level, source and MUTE, and a fat output opened from the strip's bottom box.
   788T facts: outputs 1-4 analog TA3, 5-6 3.5 mm, AES 1-6 carry the same
   signals. Level = setting 82+ (attenuation in dB). Source = ONE group at a
   time: inputs 1-8, or tracks L..X2, or headphone L/R (several from the same
   group are summed). Output mute (366) only works with a CL-9. */
(function () {
  const $ = (id) => document.getElementById(id);
  const TR = ["L", "R", "A", "B", "C", "D", "E", "F", "G", "H", "X1", "X2"];
  const api = () => window.__788, rec = () => window.recorder;
  const O = {}; // per output: { level, type, inputs[], tracks[], hp[] }
  let mutes = [], cur = 1, levelSend = { t: 0, timer: null };
  for (let n = 1; n <= 6; n++) O[n] = { level: 0, type: "None", inputs: [], tracks: [], hp: [] };
  const cmd = (fn) => api().safeCommand(fn);

  function srcLabel(o) {
    if (o.type === "Input") return o.inputs.map((on, i) => (on ? "In " + (i + 1) : null)).filter(Boolean).join("+");
    if (o.type === "Track") return o.tracks.map((on, i) => (on && i < 12 ? TR[i] : null)).filter(Boolean).join("+");
    if (o.type === "HP") return ["HP L", "HP R"].filter((_, i) => o.hp[i]).join("+") + (hpName ? " (" + hpName + ")" : "");
    return "—";
  }

  function build() {
    const tab = $("outputs");
    if (!tab || $("sdOutputs") || !document.body.classList.contains("sdPersistent")) return;
    for (const c of tab.children) c.style.display = "none";
    const v = document.createElement("div");
    v.id = "sdOutputs";
    v.innerHTML = `<div class="soStrips">${[1, 2, 3, 4, 5, 6].map((n) => `
      <div class="soStrip" data-out="${n}">
        <div class="soTop">OUT ${n}</div>
        <div class="soMeter"><div class="soFill" id="soFill${n}"></div><div class="soPeak" id="soPeak${n}"></div></div>
        <div class="soLevel" id="soLevel${n}">–</div>
        <div class="soSrc" id="soSrc${n}">–</div>
        <button class="soMute" id="soMute${n}" type="button">MUTE</button>
        <button class="soOpen" type="button" data-out="${n}">OUT ${n}<small>${n <= 4 ? "TA3" : "3.5 mm"}</small></button>
      </div>`).join("")}</div>`;
    tab.appendChild(v);
    for (const b of v.querySelectorAll(".soOpen")) b.onclick = () => openFat(Number(b.dataset.out));
    for (let n = 1; n <= 6; n++) $("soMute" + n).onclick = () => toggleMute(n);
    buildFat();
    const ob = document.querySelector(`.tabs button[onclick="showTab('outputs')"]`);
    if (ob) ob.addEventListener("click", () => setTimeout(loadAll, 0));
  }

  function paintStrips() {
    for (let n = 1; n <= 6; n++) {
      const o = O[n];
      $("soLevel" + n).textContent = (o.level ? "-" + o.level : "0") + " dB";
      $("soSrc" + n).textContent = $("soSrc" + n).title = srcLabel(o);
      $("soMute" + n).classList.toggle("muted", !!mutes[n - 1]);
    }
  }

  // Output meters (group 2): dB below full scale -> height on a -50..0 scale.
  // Each output's meter is worked out from what's routed to it (inputs from the
  // input meters, tracks from the track meters, summed in power), minus the
  // output's level setting. Off or headphones: no meter.
  // Output meters from the TRACK meters (the only real meters the 788T reports:
  // every GetMeters group returned the track levels). A track source uses that
  // track's meter. An input source uses the iso track it feeds (prefer A-X2, which
  // are pre-fader by default; L/R only if that's all it feeds). Summed in power,
  // minus the output's level. Off, headphones, or an input feeding no track: none.
  function isoTrackFor(input) {
    const st = window.__788routingState ? window.__788routingState() : null;
    const r = st && st.routes && st.routes[input];
    if (!r) return input + 2 <= 12 ? input + 1 : -1; // factory layout until routing is read: input n -> track A+n-1
    for (let k = 2; k < 12; k++) if (r[k]) return k;
    for (let k = 0; k < 2; k++) if (r[k]) return k;
    return -1;
  }
  // Headphone mix: what the HP selector is on (e.g. "Track L,R", "Input 1,2",
  // "Tracks LRAB,LRAB", "... (MS)"), as track indices per ear.
  let hpEars = [[], []], hpName = "";
  function parseHpMode(name) {
    hpName = String(name || "");
    const toks = (str, isInput) => {
      if (isInput) return str.split(/\D+/).filter(Boolean).map((n) => isoTrackFor(Number(n))).filter((k) => k >= 0);
      const out = [];
      const t = str.replace(/Aux1/g, "X1").replace(/Aux2/g, "X2");
      const re = /X1|X2|[LRA-H]/g; let m;
      while ((m = re.exec(t))) out.push(TR.indexOf(m[0]));
      return out.filter((k) => k >= 0);
    };
    const bf = /^(Input|Track) B-Fmt/.exec(hpName);
    if (bf) { const both = bf[1] === "Input" ? toks("1,2,3,4", true) : [2, 3, 4, 5]; hpEars = [both, both]; return; }
    const m = /^(Tracks?|Input) (.+?),(.+?)( \(MS\))?$/.exec(hpName);
    if (!m) { hpEars = [[], []]; return; }
    const isIn = m[1] === "Input";
    let l = toks(m[2], isIn), r = toks(m[3], isIn);
    if (m[4]) { const both = [...new Set([...l, ...r])]; l = both; r = both; }
    hpEars = [l, r];
  }
  async function readHp() {
    const r = rec();
    if (!r || !r.isConnected()) return;
    try {
      const raw = await cmd(() => r.Get_Current_HP_Monitor_Selection());
      const slot = Number(raw) || 1;
      const mode = await cmd(() => r.Get_HP_Monitor_Mode(slot));
      const before = hpName;
      parseHpMode(mode);
      if (hpName !== before) console.log("HP for outputs: selection=" + raw + " slot=" + slot + " mode='" + mode + "' ears=" + JSON.stringify(hpEars.map((e) => e.map((k) => TR[k]))));
    } catch (e) { console.log("HP for outputs read failed: " + (e && e.message ? e.message : e)); }
  }
  setInterval(() => { const t = $("outputs"); if (t && t.classList.contains("active")) readHp(); }, 5000);

  window.sdDrawOutputMeters = function () {
    const tracks = window.__sdTrackMeters || [];
    const pct = (db) => Math.max(0, Math.min(100, (60 - Math.min(60, db)) * 100 / 60));
    const sum = (list) => {
      const p = list.filter((x) => x != null && x < 200).reduce((a, x) => a + Math.pow(10, -x / 10), 0);
      return p > 0 ? -10 * Math.log10(p) : 255;
    };
    for (let n = 1; n <= 6; n++) {
      const o = O[n];
      const idx = [];
      if (o.type === "Track") o.tracks.forEach((on, k) => { if (on) idx.push(k); });
      if (o.type === "Input") o.inputs.forEach((on, k) => { if (on) { const t = isoTrackFor(k + 1); if (t >= 0) idx.push(t); } });
      if (o.type === "HP") { if (o.hp[0]) idx.push(...hpEars[0]); if (o.hp[1]) idx.push(...hpEars[1]); }
      const v = sum(idx.map((k) => tracks[k] && tracks[k].vuDbBelowFs)) + o.level;
      const p = sum(idx.map((k) => tracks[k] && tracks[k].peakDbBelowFs)) + o.level;
      $("soFill" + n).style.clipPath = `inset(${100 - pct(v)}% 0 0 0)`;
      $("soPeak" + n).style.bottom = pct(p) + "%";
      $("soPeak" + n).style.display = p < 200 ? "" : "none";
    }
  };

  async function readOut(n) {
    const r = rec();
    const o = O[n];
    o.level = Math.max(0, Math.min(40, Number(await cmd(() => r.Get_Output_Attenuation(n))) || 0));
    o.inputs = (await cmd(() => r.Get_Output_InputSources(n))).slice(0, 8);
    o.tracks = (await cmd(() => r.Get_Output_TrackSources(n))).slice(0, 12);
    o.hp = await cmd(() => r.Get_Output_HeadphoneSources(n));
    o.type = o.inputs.some(Boolean) ? "Input" : o.tracks.some(Boolean) ? "Track" : o.hp.some(Boolean) ? "HP" : "None";
  }

  async function loadAll() {
    const a = api();
    if (!a || !rec() || !rec().isConnected() || !$("outputs").classList.contains("active")) return;
    try {
      await a.runExclusiveOperation("Reading outputs...", async () => {
        for (let n = 1; n <= 6; n++) await readOut(n);
        try { mutes = await cmd(() => rec().Get_Output_Mutes()); } catch (_) {}
        await readHp();
      });
    } catch (e) { console.log("Outputs read failed:", e && e.message ? e.message : e); }
    paintStrips();
    if ($("foWin").classList.contains("open")) paintFat();
  }

  window.sdReloadOutputs = loadAll;

  async function toggleMute(n) {
    if (!rec() || !rec().isConnected()) return;
    try {
      await api().runExclusiveOperation("Output " + n + " mute...", async () => {
        const m = await cmd(() => rec().Get_Output_Mutes());
        m[n - 1] = !m[n - 1];
        await cmd(() => rec().Set_Output_Mutes(m));
        mutes = await cmd(() => rec().Get_Output_Mutes());
      });
      const st = $("statusText");
      if (st) st.textContent = "Output " + n + (mutes[n - 1] ? " muted" : " unmuted") + " (output mute only acts with a CL-9).";
    } catch (e) { const st = $("statusText"); if (st) st.textContent = "Output mute failed: " + (e.message || e); }
    paintStrips(); paintFat();
  }

  // ---- fat output ----
  function buildFat() {
    if ($("foWin")) return;
    const w = document.createElement("div");
    w.id = "foWin";
    w.innerHTML = `
      <div class="fcHead"><div class="fcTitle" id="foTitle">OUT 1</div><span id="foNote"></span><button class="fcClose" id="foClose" type="button">✕</button></div>
      <div class="foBody">
        <div class="fcCol">
          <div class="fcRow"><span class="fcLab">Level</span><input class="fcSlider" id="fo_level" type="range" min="-40" max="0" step="1"><span class="fcVal" id="fov_level"></span></div>
          <div class="fcRow"><span class="fcLab">Mute <i>CL-9</i></span><button class="fcSw mute" id="fo_mute" type="button"><span></span></button></div>
          <div class="fcHint" style="margin-top:1vh">Analog TA3 on outputs 1–4, 3.5 mm on 5–6; AES 1–6 carry the same signals.<br>
            Output mute needs a CL-9, and never mutes a Headphones source.<br>
            Delay (outputs 1–2 only, 0–10 frames) is set on the 788T.<br>
            Factory setting: Out 1–6 = tracks L, R, A, B, C, D, gain −4 dB.</div>
        </div>
        <div class="fcCol foSrcCol">
          <div class="fcRow"><span class="fcLab">Source</span><span class="fcHint" id="fo_srcNow"></span><button class="fcBtn" id="fo_off" type="button" style="margin-left:auto">OFF</button></div>
          <div class="foGroupLab">Inputs</div><div class="foGrid" id="fo_gIn"></div>
          <div class="foGroupLab">Tracks</div><div class="foGrid" id="fo_gTr"></div>
          <div class="foGroupLab">Headphones</div><div class="foGrid" id="fo_gHp"></div>
          <div class="fcHint">Lit = routed to this output. The 788T allows one group per output (inputs, tracks or
            headphones): tapping a source in another group switches the output to it. Within a group several are summed.
            Inputs keep playing whatever the transport does; tracks follow record / playback.</div>
        </div>
      </div>
      <div class="fcTabs" id="foTabs">${[1, 2, 3, 4, 5, 6].map((n) => `<button type="button" data-out="${n}">OUT ${n}</button>`).join("")}</div>`;
    document.body.appendChild(w);
    $("foClose").onclick = () => w.classList.remove("open");
    for (const b of w.querySelectorAll("#foTabs button")) b.onclick = () => openFat(Number(b.dataset.out));
    const lv = $("fo_level");
    lv.addEventListener("input", () => { O[cur].level = -Number(lv.value); paintFat(); paintStrips(); sendLevel(false); });
    lv.addEventListener("change", () => sendLevel(true));
    $("fo_mute").onclick = () => toggleMute(cur);
    $("fo_off").onclick = () => setType("None");
  }

  function paintFat() {
    const w = $("foWin");
    if (!w) return;
    const o = O[cur];
    $("foTitle").textContent = "OUT " + cur + " · " + srcLabel(o);
    const lv = $("fo_level");
    if (document.activeElement !== lv) lv.value = -o.level;
    $("fov_level").textContent = (o.level ? "-" + o.level : "0") + " dB";
    $("fo_mute").classList.toggle("on", !!mutes[cur - 1]);
    for (const b of w.querySelectorAll("#foTabs button")) b.classList.toggle("on", Number(b.dataset.out) === cur);
    $("fo_srcNow").textContent = o.type === "None" ? "Off (silent)" : srcLabel(o);
    $("fo_off").classList.toggle("on", o.type === "None");
    const groups = [
      ["fo_gIn", "Input", [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ["In " + n, n - 1]), o.inputs],
      ["fo_gTr", "Track", TR.map((t, k) => [t, k]), o.tracks],
      ["fo_gHp", "HP", [["HP L", 0], ["HP R", 1]], o.hp],
    ];
    for (const [id, type, items, list] of groups) {
      const g = $(id);
      g.innerHTML = items.map(([lab, k]) => `<button type="button" data-k="${k}" class="${o.type === type && list[k] ? "on" : ""}">${lab}</button>`).join("");
      for (const b of g.querySelectorAll("button")) b.onclick = () => tapSrc(type, Number(b.dataset.k));
    }
  }

  function openFat(n) {
    cur = n;
    $("foWin").classList.add("open");
    paintFat();
    (async () => {
      if (!rec() || !rec().isConnected()) { $("foNote").textContent = "Not connected."; return; }
      $("foNote").textContent = "Reading...";
      try { await readOut(n); mutes = await cmd(() => rec().Get_Output_Mutes()); $("foNote").textContent = ""; }
      catch (e) { $("foNote").textContent = "Read failed: " + (e.message || e); }
      if (n === cur) { paintFat(); paintStrips(); }
    })();
  }

  function sendLevel(final) {
    if (!rec() || !rec().isConnected()) return;
    const n = cur, go = async () => {
      levelSend.t = Date.now(); levelSend.timer = null;
      try { await cmd(() => rec().Set_Output_Attenuation(n, O[n].level)); $("foNote").textContent = ""; if (final) setTimeout(() => openFat(n), 400); }
      catch (e) { reportErr("Output " + n + " level write failed: " + (e.message || e)); }
    };
    if (final) { clearTimeout(levelSend.timer); go(); return; }
    if (Date.now() - levelSend.t > 250) go(); else if (!levelSend.timer) levelSend.timer = setTimeout(go, 250);
  }

  function reportErr(msg) {
    console.log(msg);
    $("foNote").textContent = msg;
    const st = $("statusText");
    if (st) st.textContent = msg;
  }

  async function writeRouting(n) {
    const o = O[n], r = rec();
    const pad = (arr, len) => { const a = new Array(len).fill(false); arr.forEach((v, i) => { if (i < len) a[i] = !!v; }); return a; };
    await api().runExclusiveOperation("Setting output " + n + " source...", async () => {
      if (o.type === "Input") await cmd(() => r.Set_Output_Routing(n, "Input", pad(o.inputs, 32)));
      else if (o.type === "Track") await cmd(() => r.Set_Output_Routing(n, "Track", pad(o.tracks, 32)));
      else if (o.type === "HP") await cmd(() => r.Set_Output_Routing(n, "HP", pad(o.hp, 2)));
      else await cmd(() => r.Clear_Output_Routing(n));
      await readOut(n);
    });
    if (window.sdNrFeedbackCheck) setTimeout(() => window.sdNrFeedbackCheck(), 300);
  }

  // For the noise-reduction feedback check: one output's sources, read fresh from the 788T.
  // hpTracks: the tracks (0-based) in the headphone ears the output takes.
  window.sdReadOutputSources = async (n) => {
    await readOut(n);
    try { await readHp(); } catch (_) {}
    const o = O[n];
    const hpTracks = o.type === "HP" ? [...(o.hp[0] ? hpEars[0] : []), ...(o.hp[1] ? hpEars[1] : [])] : [];
    return { type: o.type, inputs: [...o.inputs], tracks: [...o.tracks], hpTracks, label: srcLabel(o) };
  };

  async function setType(t) {
    const o = O[cur];
    if (t === o.type) return;
    o.type = t;
    // A new group starts with one obvious source selected, so the output isn't silent.
    if (t === "Input") { o.inputs = new Array(8).fill(false); o.inputs[0] = true; }
    if (t === "Track") { o.tracks = new Array(12).fill(false); o.tracks[Math.min(cur - 1, 11)] = true; }
    if (t === "HP") o.hp = [true, true];
    paintFat();
    try { await writeRouting(cur); } catch (e) { reportErr("Output " + cur + " source change failed: " + (e.message || e)); }
    paintFat(); paintStrips();
  }

  async function tapSrc(type, k) {
    const o = O[cur];
    if (o.type !== type) {
      // Switching group: the 788T clears the other group.
      o.type = type;
      o.inputs = new Array(8).fill(false); o.tracks = new Array(12).fill(false); o.hp = [false, false];
      (type === "Input" ? o.inputs : type === "Track" ? o.tracks : o.hp)[k] = true;
      const st = $("statusText");
      if (st) st.textContent = "OUT " + cur + " switched to " + (type === "Input" ? "inputs" : type === "Track" ? "tracks" : "headphones") + " (the 788T allows one group per output).";
    } else {
      const list = type === "Input" ? o.inputs : type === "Track" ? o.tracks : o.hp;
      list[k] = !list[k];
      if (!list.some(Boolean)) o.type = "None";
    }
    paintFat();
    try { await writeRouting(cur); } catch (e) { reportErr("Output " + cur + " source change failed: " + (e.message || e)); }
    paintFat(); paintStrips();
  }

  function start() { build(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(start, 120));
  else setTimeout(start, 120);
})();

/* Diagnostic trace: open the page with ?trace to log every C.Link packet sent and received, with
   millisecond timestamps. On the Wi-Fi bridge the lines go to the bridge's log (see the logger above). */
(function () {
  if (!new URLSearchParams(location.search).has("trace")) return;
  const hex = (u8) => Array.from(u8 || [], (b) => b.toString(16).padStart(2, "0")).join(" ");
  const t0 = performance.now();
  const ms = () => (performance.now() - t0).toFixed(0).padStart(7);
  const hook = setInterval(() => {
    const r = window.recorder;
    if (!r || typeof r.on !== "function") return;
    clearInterval(hook);
    for (const ev of ["tx", "rx", "rx_ignored", "rx_bad_checksum"]) r.on(ev, (p) => console.log("TRACE " + ms() + " " + ev + " " + hex(p)));
    console.log("TRACE on");
  }, 200);
})();

/* NOISE REDUCTION panel: only when the app is served by a Pi whose noise-reduction loop is running
   (788t-nr.service with a USB audio interface such as a Zoom F3 or Scarlett: 788T output -> interface in ->
   RNNoise -> interface out -> a 788T input).
   An NR button appears next to Connect; the panel sets on/off, amount and output level through the
   bridge's /nr endpoint and shows the F3's input and output levels. The delay through the loop is
   fixed (about 43 ms, one frame) whatever the settings, so the treated track can be slipped in post. */
(function () {
  if (!window.CL788_BRIDGE || !window.fetch) return;
  const $ = (id) => document.getElementById(id);
  let st = null, open = false, pollT = null, sendT = null, pending = {};

  // Max reduction slider: 3..39 dB, the top position (40) = Full (no cap, stored as 100).
  const FULL = 40;
  const attenToSlider = (a) => (a >= 99 ? FULL : Math.max(3, Math.min(FULL - 1, Math.round(a))));
  const sliderToAtten = (v) => (v >= FULL ? 100 : v);
  const dbfs = (x) => (x > 1e-6 ? 20 * Math.log10(x) : -120);
  const meterPct = (x) => Math.max(0, Math.min(100, ((dbfs(x) + 60) / 60) * 100));

  // The loop's return input on the 788T (input 8 → track H by default); the NR section shows in that
  // input's fat channel. Kept on this device.
  const NRIN_KEY = "788t-nr-input";
  const nrInput = () => Math.max(1, Math.min(8, Number(localStorage.getItem(NRIN_KEY)) || 8));
  let fcInput = 0;
  const holds = {};
  // The 788T output cabled to the interface's input ("send"). Kept on this device. Used to warn when the
  // treated return could go round again: return input -> (track) -> send output -> interface -> Pi -> return.
  const SEND_KEY = "788t-nr-send";
  const nrSend = () => Number(localStorage.getItem(SEND_KEY)) || 0;
  let fb = { state: "unknown", msg: "" }, checking = false, again = false, lastCheck = 0;
  const TRK = ["L", "R", "A", "B", "C", "D", "E", "F", "G", "H", "X1", "X2"];

  async function check() {
    const r = window.recorder, a = window.__788;
    if (checking) { again = true; return; }  // a setting changed during a check: check again when it ends
    if (!st || !st.available || !r || !r.isConnected() || !window.sdReadOutputSources) return;
    const n = nrSend(), nin = nrInput();
    if (!n) { fb = { state: "unset", msg: "" }; paint(); return; }
    checking = true;
    lastCheck = Date.now();
    try {
      let rs = window.__788routingState ? window.__788routingState() : null;
      if ((!rs || !rs.routes || !rs.routes[nin]) && a && a.refreshInputRoutingMatrix) {
        await a.runExclusiveOperation("Reading routing...", () => a.refreshInputRoutingMatrix());
        rs = window.__788routingState();
      }
      const src = await window.sdReadOutputSources(n);
      const fed = rs && rs.routes && rs.routes[nin] ? rs.routes[nin].map(Boolean) : [];
      const via = (ks) => ks.filter((k) => fed[k]).map((k) => TRK[k]);
      let msg = "";
      if (src.type === "Input" && src.inputs[nin - 1]) msg = `OUT ${n} takes input ${nin} itself.`;
      else if (src.type === "Track") {
        const t = via(src.tracks.map((on, k) => (on ? k : -1)).filter((k) => k >= 0));
        if (t.length) msg = `OUT ${n} takes track ${t.join("+")}, and input ${nin} is routed to ${t.length > 1 ? "them" : "it"}.`;
      } else if (src.type === "HP") {
        const t = via(src.hpTracks);
        if (t.length) msg = `OUT ${n} takes the headphone mix, which has track ${t.join("+")} from input ${nin} in it.`;
      }
      if (n !== nrSend() || nin !== nrInput()) again = true;  // settings changed meanwhile: this result is stale
      else fb = msg ? { state: "danger", msg } : { state: "ok", msg: `OUT ${n} (${src.label || "off"}) doesn't carry input ${nin}.` };
    } catch (e) {
      fb = { state: "unknown", msg: "" };
      console.log("NR feedback check failed:", e && e.message ? e.message : e);
    } finally {
      checking = false;
      paint();
      if (again) { again = false; setTimeout(check, 0); }
    }
  }
  window.sdNrFeedbackCheck = () => setTimeout(check, 0);
  // Re-check after any routing change (routing page or fat channel), and once a minute while connected.
  (function hookRouting() {
    if (!window.toggleInputRoute) return setTimeout(hookRouting, 1000);
    if (window.toggleInputRoute.__nrHooked) return;
    const orig = window.toggleInputRoute;
    const wrapped = async function () { const res = await orig.apply(this, arguments); setTimeout(check, 400); return res; };
    wrapped.__nrHooked = true;
    window.toggleInputRoute = wrapped;
  })();
  setInterval(() => { if (Date.now() - lastCheck > 55000) check(); }, 15000);

  // The bottom-bar NR button: green while NR is on; opens the return input's fat channel at the NR section.
  function build() {
    if ($("nrBtn")) return;
    const anchor = $("connectButtons");
    if (!anchor || !anchor.parentNode) return;
    const b = document.createElement("button");
    b.id = "nrBtn";
    b.type = "button";
    b.textContent = "NR";
    b.title = "Noise reduction: opens input " + nrInput() + "'s fat channel";
    b.onclick = openNr;
    anchor.parentNode.insertBefore(b, anchor);
  }

  function trackFor(input) {
    const rs = window.__788routingState ? window.__788routingState() : null;
    if (rs && rs.routes && rs.routes[input]) {
      const bits = rs.routes[input], pref = input + 2;  // input n normally records to track n+2 (A = 3)
      if (bits[pref - 1]) return pref;
      const i = bits.findIndex(Boolean);
      if (i >= 0) return i + 1;
    }
    return input + 2;
  }

  function openNr() {
    if (open && $("fcWin") && $("fcWin").classList.contains("open")) { window.sdCloseFatChannel && window.sdCloseFatChannel(); return; }
    if (window.sdOpenFatChannel) window.sdOpenFatChannel(trackFor(nrInput()));
    setTimeout(() => { const sec = $("fcNr"); if (sec && sec.offsetParent) sec.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, 900);
  }

  function ensureSection() {
    if ($("fcNr")) return true;
    const view = $("fcInputView");
    if (!view) return false;
    const sec = document.createElement("div");
    sec.id = "fcNr";
    sec.className = "fcNr";
    // Meter: colour zones fixed along the bar (green / yellow from -12 / red from -3 dB), the unlit part is
    // covered; a peak-hold tick (2 s) and a CLIP light that stays on 3 s after a sample reaches full scale.
    const meter = (id, lab) => `<div class="nrMeter"><span class="nrMLab">${lab}</span><div class="nrBar nrZ"><span id="${id}"></span><i class="nrHold" id="${id}h"></i></div><span class="fcVal" id="${id}v"></span><b class="nrClip" id="${id}c">CLIP</b></div>`;
    const scale = `<div class="nrScale"><span></span><div>${[-48, -36, -24, -12, -6, -3, 0].map((d) => `<b style="left:${((d + 60) / 60) * 100}%">${d}</b>`).join("")}</div><span></span><span></span></div>`;
    sec.innerHTML = `
      <div class="fcNrHead"><span class="fcNrTitle">NOISE REDUCTION <i>Pi</i></span><button class="fcSw" id="nr_on" type="button"><span></span></button><span id="nrNote"></span></div>
      <div class="nrFb" id="nrFb"></div>
      <div class="fcNrBody">
        <div class="fcCol">
          <div class="fcRow"><span class="fcLab">Max reduction</span><input class="fcSlider" id="nr_mix" type="range" min="3" max="40" step="1"><span class="fcVal nrWide" id="nrv_mix"></span></div>
          <div class="fcRow"><span class="fcLab">Output level</span><input class="fcSlider" id="nr_gain" type="range" min="-20" max="24" step="1"><span class="fcVal nrWide" id="nrv_gain"></span></div>
          <div class="fcRow"><span class="fcLab">Return input</span><select id="nr_input" class="fcSel">${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<option value="${n}">IN ${n}</option>`).join("")}</select>
            <span class="fcHint">the 788T input the interface feeds back into</span></div>
          <div class="fcRow"><span class="fcLab">Send output</span><select id="nr_send" class="fcSel"><option value="0">not set</option>${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}">OUT ${n}</option>`).join("")}</select>
            <span class="fcHint" id="nr_fbHint">the 788T output cabled to the interface's input</span></div>
          <div class="fcRow"><span class="fcLab">Test tone</span><button class="fcBtn nrToneBtn" id="nr_tone" type="button">1 kHz −18 dB</button>
            <span class="fcHint" id="nr_toneHint">replaces the sound on the interface outputs: set the return input's gain so its track reads −18</span></div>
        </div>
        <div class="fcCol">
          <div class="foGroupLab">Into the Pi (<span class="nrDev">interface</span> inputs)</div>
          ${meter("nrIn0", "1")}${meter("nrIn1", "2")}
          <div class="foGroupLab">Out to the 788T (<span class="nrDev">interface</span> outputs)</div>
          ${meter("nrOut0", "1")}${meter("nrOut1", "2")}${scale}
          <div class="fcHint" id="nrDrop"></div>
        </div>
      </div>
      <details class="fcNrAbout"><summary>About noise reduction</summary><div class="fcHint">
        Meters show peaks: CLIP means a sample reached full scale. Into the Pi: turn the interface's input
        gain (or the 788T output feeding it) down until loud moments stay out of the red. Out to the 788T:
        lower Output level.<br>
        Max reduction: the most the background is turned down in any part of the spectrum. 10–15 dB keeps
        voices natural; higher removes more but can sound thin ("radio"); Full = no limit. Double-tap a slider
        for 12 dB / 0 dB.<br>
        The trip through the Pi delays this track by a fixed amount (just under one frame at 25 fps with the
        Focusrite, measured with a clap; about 43 ms with the Zoom F3), the same at every setting and when off: slip the track by that in post.<br>
        On the interface, Direct Monitor (and a Zoom's Loop Back) must be off. Don't route this input back into
        the output feeding the interface (feedback).</div></details>`;
    view.appendChild(sec);
    $("nr_on").onclick = () => { if (!st) return; st.nr = st.nr ? 0 : 1; paint(); send({ nr: st.nr }, true); };
    const mix = $("nr_mix"), gain = $("nr_gain"), inp = $("nr_input");
    mix.addEventListener("input", () => { st.atten = sliderToAtten(Number(mix.value)); st.mix = 1; paint(); send({ atten: st.atten }); });
    mix.addEventListener("change", () => send({ atten: st.atten }, true));
    mix.addEventListener("dblclick", () => { st.atten = 12; st.mix = 1; paint(); send({ atten: 12 }, true); });
    gain.addEventListener("input", () => { st.gain = Number(gain.value); paint(); send({ gain: st.gain }); });
    gain.addEventListener("change", () => send({ gain: st.gain }, true));
    gain.addEventListener("dblclick", () => { st.gain = 0; paint(); send({ gain: 0 }, true); });
    $("nr_tone").onclick = () => { if (!st) return; st.tone = st.tone ? 0 : -18; paint(); send({ tone: st.tone }, true); };
    const snd = $("nr_send");
    snd.value = nrSend();
    snd.onchange = () => { localStorage.setItem(SEND_KEY, snd.value); fb = { state: "unknown", msg: "" }; paint(); check(); };
    inp.value = nrInput();
    inp.onchange = () => {
      localStorage.setItem(NRIN_KEY, inp.value);
      fb = { state: "unknown", msg: "" };
      setTimeout(check, 0);
      const b = $("nrBtn");
      if (b) b.title = "Noise reduction: opens input " + inp.value + "'s fat channel";
      sync(fcInput);
    };
    return true;
  }

  // Called by the fat channel whenever it paints (with the input it shows) and when it closes (0).
  function sync(input) {
    fcInput = input || 0;
    if (!ensureSection()) return;
    const show = !!fcInput && fcInput === nrInput() && !!(st && st.available);  // only with the Pi's NR loop running
    $("fcNr").style.display = show ? "" : "none";
    if (show && !open) { open = true; paint(); poll(); setTimeout(check, 1500); }
    else if (!show) {
      open = false;
      if (st && st.tone) { st.tone = 0; send({ tone: 0 }, true); }  // never leave the tone running unseen
    }
  }
  window.sdFcNrSync = sync;

  // Slider moves are sent at most 10 times a second; the last one always goes.
  function send(change, now) {
    Object.assign(pending, change);
    if (sendT && !now) return;
    clearTimeout(sendT);
    const go = async () => {
      sendT = null;
      const body = pending;
      pending = {};
      if (!Object.keys(body).length) return;
      try {
        const r = await fetch("/nr", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json();
        note(j.ok ? "" : "Not saved: " + (j.error || r.status));
      } catch (e) { note("Not saved: the Pi didn't answer."); }
    };
    if (now) go(); else sendT = setTimeout(go, 100);
  }

  function note(t) { const el = $("nrNote"); if (el) el.textContent = t; }

  function paint() {
    const b = $("nrBtn");
    if (b) {
      b.style.display = st && st.available ? "inline-block" : "none";
      b.classList.toggle("on", !!(st && st.available && st.nr));
      const danger = !!(st && st.available) && fb.state === "danger";
      b.classList.toggle("fb", danger);
      b.textContent = danger ? "NR ⚠" : "NR";
      b.title = danger ? "Feedback risk: " + fb.msg : "Noise reduction: opens input " + nrInput() + "'s fat channel";
    }
    const box = $("nrFb");
    if (box) {
      const nin = nrInput(), n = nrSend();
      box.className = "nrFb " + fb.state;
      box.innerHTML = fb.state === "danger"
        ? `<b>⚠ Feedback loop.</b> ${fb.msg} The treated sound would go round through the interface and the Pi again and
           howl. Take input ${nin} out of OUT ${n}'s sources (OP page), or out of that track's routing. OUT ${n} should
           carry only the untreated mic, e.g. its input on its own.`
        : fb.state === "unset" ? "Set <b>Send output</b> below (the 788T output cabled to the interface) and the app warns you if input " + nin + " ever gets into it."
        : "";
      const h = $("nr_fbHint");
      if (h) h.textContent = fb.state === "ok" ? "✓ " + fb.msg : "the 788T output cabled to the interface's input";
    }
    if (!open || !st) return;
    $("nr_on").classList.toggle("on", !!st.nr);
    const tb = $("nr_tone");
    tb.classList.toggle("on", !!st.tone);
    tb.textContent = st.tone ? "TONE ON · stop" : "1 kHz −18 dB";
    $("fcNr").classList.toggle("nrTone", !!st.tone);
    $("fcNr").classList.toggle("nrOff", !st.nr);
    const mix = $("nr_mix"), gain = $("nr_gain");
    const atten = st.atten == null ? 100 : st.atten;
    if (document.activeElement !== mix) mix.value = attenToSlider(atten);
    if (document.activeElement !== gain) gain.value = st.gain;
    $("nrv_mix").textContent = (atten >= 99 ? "Full" : Math.round(atten) + " dB") + (st.mix < 0.995 ? " · blend " + Math.round(st.mix * 100) + "%" : "");
    $("nrv_gain").textContent = (st.gain > 0 ? "+" : "") + st.gain + " dB";
    for (const [k, arr] of [["nrIn", st.in], ["nrOut", st.out]])
      for (let c = 0; c < 2; c++) {
        const x = arr ? arr[c] : 0, id = k + c, d = dbfs(x), now = Date.now();
        $(id).style.width = 100 - meterPct(x) + "%";  // the cover over the unlit part
        const h = holds[id] || (holds[id] = { d: -120, t: 0, clip: 0 });
        if (d >= h.d || now - h.t > 2000) { h.d = d; h.t = now; }
        if (d > -0.1) h.clip = now;
        const hold = $(id + "h");
        hold.style.left = meterPct(Math.pow(10, h.d / 20)) + "%";
        hold.style.display = h.d > -60 ? "" : "none";
        hold.className = "nrHold" + (h.d > -3 ? " hot" : h.d > -12 ? " warm" : "");
        $(id + "c").classList.toggle("on", now - h.clip < 3000);
        $(id + "v").textContent = h.d <= -90 ? "–" : h.d.toFixed(0) + " dB";  // the held peak, so it matches the tick
      }
    for (const el of document.querySelectorAll("#fcNr .nrDev")) el.textContent = st.device || "interface";
    $("nrDrop").textContent = st.dropouts ? "Dropouts since the loop started: " + st.dropouts : "";
    if (!st.available) note("Not running: is the USB audio interface plugged in and on?");
  }

  async function poll() {
    clearTimeout(pollT);
    try {
      const r = await fetch("/nr", { cache: "no-store" });
      const j = await r.json();
      // Don't let a poll undo a slider that is still being moved or a change not yet sent.
      if (st && (sendT || Object.keys(pending).length)) { j.nr = st.nr; j.atten = st.atten; j.mix = st.mix; j.gain = st.gain; j.tone = st.tone; }
      st = j;
      if (open && st.available && /isn't running|answer/.test(($("nrNote") || {}).textContent || "")) note("");
    } catch (e) {
      if (st) st.available = false;
      if (open) note("The Pi didn't answer.");
    }
    paint();
    pollT = setTimeout(poll, open ? 200 : 3000);
  }


  function start() { build(); poll(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(start, 150));
  else setTimeout(start, 150);
})();

/* OFFLOAD panel: with the 788T switched to Mass Storage and its USB on the Pi, list the day folders and
   takes, copy chosen folders to a USB drive on the Pi (every copy read back and checked against the
   original's MD5, plus an MD5 list on the drive), and download single takes over Wi-Fi. The work is done
   by offload.py on the Pi; the bridge passes /offload/... through to it. Only in bridge mode. */
(function () {
  if (!window.CL788_BRIDGE || !window.fetch) return;
  const $ = (id) => document.getElementById(id);
  let st = null, open = false, pollT = null, src = null, dest = null, path = "", listing = null, chosen = new Set(), busy = false;
  let release = null;  // null, "releasing" or "released": shown in the list area
  const sizes = new Map();  // rel -> bytes, for everything seen in a listing (choices can span folders)
  const parentOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : null);
  const isOn = (rel) => chosen.has(rel) || (parentOf(rel) != null && chosen.has(parentOf(rel)));
  const ticksUnder = (folder) => [...chosen].filter((r) => r.startsWith(folder + "/")).length;
  let dl = null;  // in-app download in progress or waiting for Save
  const STANDALONE = navigator.standalone === true || (window.matchMedia && matchMedia("(display-mode: standalone)").matches);
  const DL_MAX = 800e6;

  const gb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + " GB" : Math.max(0.1, b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + " MB");
  const mmss = (s) => (s == null ? "" : Math.floor(s / 60) + ":" + String(Math.round(s % 60)).padStart(2, "0"));
  const hhmm = (t) => { const d = new Date(t * 1000); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const q = (o) => Object.entries(o).map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&");

  async function api(p, body) {
    const r = await fetch("/offload/" + p, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
    const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
    if (!r.ok || j.ok === false) throw new Error(j.error || "HTTP " + r.status);
    return j;
  }

  // The drive browser lives in the Sound Report page (section 3, "Send the takes"); there's no OFFLOAD button.
  // It's live while the report page is open.
  function build() {
    if ($("olWin")) return true;
    const host = $("srOffload"), panel = $("srPanel");
    if (!host || !panel) return false;
    const w = document.createElement("div");
    w.id = "olWin";
    w.className = "olEmbed";
    w.innerHTML = `
      <span id="olNote"></span>
      <div class="foBody">
        <div class="fcCol olList">
          <div class="olSrcs" id="olSrcs"></div>
          <div class="olCrumb" id="olCrumb"></div>
          <div class="olQuick" id="olQuick"></div>
          <div class="olRows" id="olRows"></div>
          <div class="olDlBar" id="olDlBar" style="display:none"></div>
        </div>
        <div class="fcCol olSide">
          <div class="foGroupLab">Copy to</div>
          <div id="olDests"></div>
          <div id="olInto"></div>
          <label class="olIncl" id="olInclWrap" style="display:none"><input type="checkbox" id="olIncl" checked> Put the sound report (PDF + CSV) with the takes</label>
          <div class="olSum" id="olSum"></div>
          <button class="fcBtn olGo" id="olCopy" type="button">Copy</button>
          <button class="olDl olDlSel" id="olDlSel" type="button">⤓ Selected ${STANDALONE ? "to phone" : "download"}</button>
          <div class="olProg" id="olProg"><div class="nrBar"><span id="olBar"></span></div><div class="fcHint" id="olProgTxt"></div>
            <button class="fcBtn" id="olCancel" type="button">Cancel</button></div>
          <div class="fcHint olResult" id="olResult"></div>
          <div class="olLog" id="olLog"></div>
          <div class="olFinish" style="display:none">
            <button class="fcBtn" id="olEject" type="button">Eject drive</button>
            <button class="fcBtn" id="olRelease" type="button">Release 788T</button>
          </div>
          <div class="fcHint">Takes go into <b>Into</b> folder / day folder / take. Every copy is read back and checked
            against the original (MD5); on ordinary drives an MD5 list is saved next to them. Nothing is ever overwritten or
            deleted: takes already there are skipped. The 788T's drives are read-only except during a copy onto them that you confirmed.</div>
        </div>
      </div>`;
    host.appendChild(w);
    const sync = () => { const o = panel.classList.contains("open"); if (o && !open) show(); else if (!o && open) close(); };
    new MutationObserver(sync).observe(panel, { attributes: true, attributeFilter: ["class"] });
    sync();
    $("olCopy").onclick = copy;
    $("olInto").onclick = intoClick;
    $("olDlSel").onclick = downloadSelected;
    $("olCancel").onclick = () => api("cancel", {}).catch((e) => note(e.message));
    $("olEject").onclick = async () => {
      try { const j = await api("eject", { dest }); note(j.message || "Drive ejected"); dest = null; poll(); }
      catch (e) { note("Eject: " + e.message); }
    };
    $("olRelease").onclick = async () => {
      $("olRelease").disabled = true; note(""); release = "releasing"; renderList();
      try { await api("release", {}); release = "released"; src = null; listing = null; chosen.clear(); }
      catch (e) { release = null; note("Release: " + e.message); }
      renderList(); poll();
    };
    return true;
  }

  function note(t) { const el = $("olNote"); if (el) el.textContent = t || ""; }

  let loadSeq = 0;
  // Quick picks, like the 788T's own File: Copy Files (Last 24 hr / 48 hr): they replace the current choice.
  // "Today" is the day folder for this phone's date; the hours go by each take's time, as the 788T's clock set it.
  function renderQuick() {
    const box = $("olQuick");
    if (path || !listing || !listing.folders.some((f) => f.date && !f.special)) { box.innerHTML = ""; return; }
    box.innerHTML = `<span class="olFromLab">Quick pick</span>` +
      [["today", "Today"], ["24", "Last 24 h"], ["48", "Last 48 h"]].map(([k, t]) => `<button class="fcBtn" type="button" data-quick="${k}">${t}</button>`).join("");
    for (const b of box.querySelectorAll("button")) b.onclick = () => quickPick(b.dataset.quick);
  }

  async function quickPick(kind) {
    const days = listing.folders.filter((f) => f.date && !f.special);
    const pad = (n) => String(n).padStart(2, "0"), now = new Date();
    if (kind === "today") {
      const name = `${pad(now.getFullYear() % 100)}Y${pad(now.getMonth() + 1)}M${pad(now.getDate())}`;
      chosen.clear();
      if (days.some((f) => f.name === name)) chosen.add(name);
      note(chosen.size ? "" : `Nothing recorded today (no ${name} folder).`);
      renderList(); paintSide();
      return;
    }
    const since = now.getTime() / 1000 - Number(kind) * 3600;
    const mySrc = src;
    note("Finding takes…");
    // only day folders dated within the window (plus a day either side for midnight and clock slack) are read
    const dayStart = (n) => { const m = /^(\d\d)Y(\d\d)M(\d\d)/.exec(n); return m ? new Date(2000 + +m[1], m[2] - 1, +m[3]).getTime() / 1000 : null; };
    const recent = days.filter((f) => { const t = dayStart(f.name); return t == null || t >= since - 2 * 86400; });
    const picked = [];
    try {
      for (const f of recent) {
        const j = await api("list?" + q({ src: mySrc, path: f.name }));
        for (const t of j.files) if (t.mtime >= since) { picked.push(f.name + "/" + t.name); sizes.set(f.name + "/" + t.name, t.size); }
      }
    } catch (e) { note(e.message); return; }
    if (src !== mySrc || path) return;
    chosen.clear();
    for (const r of picked) chosen.add(r);
    for (const f of recent) {  // every take of a day picked: tick the day itself
      const n = picked.filter((r) => r.startsWith(f.name + "/")).length;
      if (n && n === f.takes) { for (const x of [...chosen]) if (x.startsWith(f.name + "/")) chosen.delete(x); chosen.add(f.name); }
    }
    note(picked.length ? "" : `No takes in the last ${kind} hours (going by the 788T's clock).`);
    renderList(); paintSide();
  }

  // For the Sound Report page: send its takes without opening this panel.
  // files: [{path, size}] on drive srcId: tick exactly those (the report's takes).
  function useTakes(srcId, files) {
    if (src !== srcId) { src = srcId; listing = null; path = ""; }
    chosen.clear();
    for (const f of files) { chosen.add(f.path); sizes.set(f.path, f.size); }
    load(path);
    renderSources(); paintSide();
  }
  window.__788offload = { api, inAppDownload, standalone: STANDALONE, maxDownload: DL_MAX, gb, busy: () => !!dl, useTakes };

  async function load(p) {
    if (!src) return;
    const my = ++loadSeq;  // only the latest request may update the list
    try {
      const j = await api("list?" + q({ src, path: p }));
      if (my !== loadSeq) return;
      listing = j;
      path = p;
      renderList();
    } catch (e) { if (my === loadSeq) note(e.message); }
  }

  const allDrives = () => [...((st && st.sources) || []), ...((st && st.dests) || [])].filter((d) => d.mounted);
  const where = (d) => (d.via === "788T" ? "on the 788T" : /reader|MassStorageClass/i.test(d.via || "") ? "card reader" : "USB drive");

  function renderSources() {
    const box = $("olSrcs"), srcs = allDrives();
    box.innerHTML = srcs.length > 1 ? `<span class="olFromLab">From</span>` + srcs.map((d) => `<button type="button" class="${d.id === src ? "on" : ""}" data-src="${esc(d.id)}">${esc(d.label)}
      <span>${where(d)}</span></button>`).join("") : "";
    for (const b of box.querySelectorAll("button")) b.onclick = () => {
      if (b.dataset.src === src) return;
      src = b.dataset.src; listing = null; path = ""; chosen.clear(); renderSources(); renderList(); paintSide(); load("");
    };
  }

  function renderList() {
    renderSources();
    const rows = $("olRows"), crumb = $("olCrumb");
    const s = allDrives().find((d) => d.id === src);
    if (release === "releasing") {
      crumb.textContent = "";
      rows.innerHTML = `<div class="olEmpty olBig">Releasing the 788T…</div>`;
      return;
    }
    if (release === "released") {  // until the 788T comes back as a drive (other drives may still be mounted)
      crumb.textContent = "";
      rows.innerHTML = `<div class="olEmpty olBig">✓ 788T released.<ol>
        <li>On the 788T: <b>Connection Mode → Connect to Wave Agent</b></li>
        <li><b>Unplug and replug</b> its USB cable</li>
        <li>Reconnect the app</li></ol></div>`;
      return;
    }
    if (!s) {
      crumb.textContent = "";
      rows.innerHTML = `<div class="olEmpty">The 788T isn't connected as a drive.<br><br>
        On the 788T (stopped, not recording): <b>Setup Menu → Connection Mode → Connect as Mass Storage</b>,
        with its USB plugged into the Pi. The app's control of the 788T pauses until you switch back.</div>`;
      return;
    }
    if (!listing) { rows.innerHTML = `<div class="olEmpty">Reading…</div>`; return; }
    // Select all: every day folder at the top level (not FALSETAKES / TRASH), every take inside a day
    const here = path
      ? listing.files.map((f) => path + "/" + f.name)
      : listing.folders.filter((f) => !f.special).map((f) => f.name);
    const allOn = here.length > 0 && here.every(isOn);
    const selBtn = here.length ? `<button class="fcBtn olSelAll" id="olSelAll" type="button">${allOn ? "Clear all" : "Select all"}</button>` : "";
    crumb.innerHTML = path
      ? `<button class="fcBtn" id="olUp" type="button">‹ All days</button> <b>${esc(path)}</b>${selBtn}`
      : `<b>${esc(s.label)}</b> <span class="fcHint">${where(s)} · ${s.used != null ? gb(s.used) + " used" : gb(s.free || 0) + " free"} · tick days to copy, tap a day to see its takes</span>${selBtn}`;
    if (path) $("olUp").onclick = () => load("");
    renderQuick();
    if (here.length) $("olSelAll").onclick = () => {
      const on = !here.every(isOn);
      if (path) chosen.delete(path);  // inside a ticked day: work take by take
      for (const r of here) {
        on ? chosen.add(r) : chosen.delete(r);
        if (!path) for (const x of [...chosen]) if (x.startsWith(r + "/")) chosen.delete(x);  // the whole day covers its takes
      }
      for (const c of rows.querySelectorAll("input[data-rel]")) { c.checked = isOn(c.dataset.rel); c.indeterminate = false; }
      $("olSelAll").textContent = on ? "Clear all" : "Select all";
      paintSide();
    };
    const out = [];
    for (const f of listing.folders) {
      const rel = (path ? path + "/" : "") + f.name;
      sizes.set(rel, f.size);
      const part = chosen.has(rel) ? 0 : ticksUnder(rel);
      out.push(`<div class="olRow${f.special ? " olSpecial" : ""}"><input type="checkbox" data-rel="${esc(rel)}" ${isOn(rel) ? "checked" : ""} ${part ? "data-part" : ""}>
        <button class="olOpen" type="button" data-open="${esc(rel)}"><span class="olName">${esc(f.date || f.name)}</span>
        <span class="olSub">${f.date ? esc(f.name) + " · " : ""}${f.takes} take${f.takes === 1 ? "" : "s"}${part ? ` · <b class="olPart">${part} ticked</b>` : ""}</span></button>
        <span class="olSize">${gb(f.size)}</span></div>`);
    }
    for (const f of listing.files) {
      const rel = (path ? path + "/" : "") + f.name;
      const url = "/offload/file?" + q({ src, path: rel });
      sizes.set(rel, f.size);
      out.push(`<div class="olRow"><input type="checkbox" data-rel="${esc(rel)}" ${isOn(rel) ? "checked" : ""}>
        <span class="olOpen"><span class="olName">${esc(f.name)}</span>
        <span class="olSub">${f.seconds != null ? mmss(f.seconds) + " · " : ""}${f.channels ? f.channels + " ch · " : ""}${hhmm(f.mtime)}</span></span>
        <span class="olSize">${gb(f.size)}</span><a class="olDl" href="${url}" download="${esc(f.name)}" data-name="${esc(f.name)}" data-size="${f.size}" title="Download this take over Wi-Fi">⤓ ${STANDALONE ? "To phone" : "Download"}</a></div>`);
    }
    if (!out.length) out.push(`<div class="olEmpty">Empty.</div>`);
    else if (listing.files.length) out.push(`<div class="fcHint olDlHint"><b>⤓ ${STANDALONE ? "To phone" : "Download"}</b> sends that take over Wi-Fi (about 5 MB/s).` +
      (STANDALONE ? ` It downloads inside the app, then tap <b>Save</b> and choose <b>Save to Files</b> (up to ${gb(DL_MAX)} per take;
      copy bigger ones to a USB drive).` : ` Files go to your Downloads.`) + `</div>`);
    rows.innerHTML = out.join("");
    for (const c of rows.querySelectorAll("input[data-part]")) c.indeterminate = true;
    for (const c of rows.querySelectorAll("input[data-rel]")) c.onchange = () => {
      const r = c.dataset.rel, par = parentOf(r);
      if (par != null && chosen.has(par)) {  // unticking one take of a ticked day: tick the others one by one
        chosen.delete(par);
        for (const x of here) if (x !== r) chosen.add(x);
      } else c.checked ? chosen.add(r) : chosen.delete(r);
      if (!par || !path) for (const x of [...chosen]) if (x.startsWith(r + "/")) chosen.delete(x);  // a day ticked or unticked as a whole
      c.indeterminate = false;
      const sa = $("olSelAll");  // update only the label: redrawing the list would lose the scroll position
      if (sa) sa.textContent = here.every(isOn) ? "Clear all" : "Select all";
      paintSide();
    };
    for (const o of rows.querySelectorAll("button[data-open]")) o.onclick = () => load(o.dataset.open);
    if (STANDALONE) for (const a of rows.querySelectorAll("a.olDl"))
      a.onclick = (e) => { e.preventDefault(); inAppDownload([{ name: a.dataset.name, size: Number(a.dataset.size) || 0, url: a.getAttribute("href") }]); };
  }

  // Home-screen app on iPhone/iPad: a normal download opens a viewer with no way back to the app, so takes
  // are fetched inside the app and handed to the share sheet (Save to Files). iOS only opens the share sheet
  // straight after a tap, hence the second tap on Save. Several takes download one after another (the Wi-Fi
  // is the limit, so in parallel wouldn't be faster) and are saved together.
  async function inAppDownload(items, opt = {}) {
    // items: [{name, size, url}] or [{name, size, file}] (a file already made here, e.g. the sound report).
    // opt.bar: where to show progress (default the OFFLOAD panel's); opt.note: where to report problems.
    const note_ = opt.note || note;
    if (dl) { note_("A download is already running or waiting for Save."); return; }
    const total = items.reduce((n, it) => n + it.size, 0);
    if (total > DL_MAX) {
      note_(`${items.length > 1 ? items.length + " takes, " : items[0].name + ": "}${gb(total)}: too much to download inside the app (up to ${gb(DL_MAX)}). ` +
        `Choose fewer, or copy to a USB drive.`);
      return;
    }
    const bar = opt.bar || $("olDlBar");
    const el = (k) => bar.querySelector(".dl-" + k);
    dl = { ctrl: new AbortController() };
    bar.innerHTML = `<span class="olDlName dl-name"></span><div class="nrBar"><span class="dl-fill"></span></div>
      <span class="fcHint dl-txt"></span><button class="fcBtn dl-cancel" type="button">Cancel</button>`;
    bar.style.display = "";
    el("cancel").onclick = () => { if (dl && dl.ctrl) dl.ctrl.abort(); };
    const files = [];
    let got = 0;
    const t0 = performance.now();
    try {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        el("name").textContent = items.length > 1 ? `${it.name} (${i + 1} of ${items.length})` : it.name;
        if (it.file) { files.push(it.file); got += it.file.size; continue; }
        const r = await fetch(it.url, { signal: dl.ctrl.signal, cache: "no-store" });
        if (!r.ok) throw new Error(it.name + ": HTTP " + r.status);
        const reader = r.body.getReader(), parts = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          got += value.length;
          const secs = (performance.now() - t0) / 1000;
          el("fill").style.width = (total ? (100 * got) / total : 0).toFixed(1) + "%";
          el("txt").textContent = `${gb(got)} of ${gb(total)}` + (secs > 0.5 ? ` · ${(got / secs / 1e6).toFixed(1)} MB/s` : "");
        }
        files.push(new File(parts, it.name, { type: "audio/wav" }));
      }
      dl.ctrl = null;
      el("name").textContent = files.length > 1 ? `${files.length} files ready` : files[0].name;
      el("txt").textContent = `${gb(got)} downloaded`;
      el("cancel").textContent = "Discard";
      el("cancel").onclick = () => { dl = null; bar.style.display = "none"; };
      const save = document.createElement("button");
      save.type = "button";
      save.className = "fcBtn olGo";
      save.textContent = files.length > 1 ? `Save ${files.length} files` : "Save";
      save.onclick = async () => {
        try {
          if (navigator.canShare && navigator.canShare({ files })) await navigator.share({ files });
          else for (const f of files) { const u = URL.createObjectURL(f); const l = document.createElement("a"); l.href = u; l.download = f.name; l.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
          dl = null; bar.style.display = "none";
        } catch (e) { if (e.name !== "AbortError") note_("Save: " + e.message); }  // AbortError = share sheet closed: keep them
      };
      bar.insertBefore(save, el("cancel"));
    } catch (e) {
      bar.style.display = "none";
      note_(e.name === "AbortError" ? "Download cancelled." : "Download failed: " + e.message);
      dl = null;
    }
  }

  // The ticked takes and days as a list of takes: [{name, size, url}], in order, no duplicates.
  async function selectedTakes() {
    const out = [], seen = new Set();
    const add = (folder, f) => {
      const rel = (folder ? folder + "/" : "") + f.name;
      if (seen.has(rel)) return;
      seen.add(rel);
      out.push({ name: f.name, size: f.size, url: "/offload/file?" + q({ src, path: rel }) });
    };
    const lists = {};
    const listOf = async (folder) => (lists[folder] = lists[folder] || (await api("list?" + q({ src, path: folder }))));
    for (const rel of [...chosen].sort()) {
      const cut = rel.lastIndexOf("/");
      const parent = cut < 0 ? "" : rel.slice(0, cut), name = rel.slice(cut + 1);
      const pl = await listOf(parent);
      if (pl.folders.some((f) => f.name === name)) { for (const f of (await listOf(rel)).files) add(rel, f); }
      else { const f = pl.files.find((x) => x.name === name); if (f) add(parent, f); }
    }
    return out;
  }

  async function downloadSelected() {
    if (!src || !chosen.size) return;
    const btn = $("olDlSel");
    btn.disabled = true;
    try {
      const items = await selectedTakes();
      if (!items.length) { note("No takes in what's ticked."); return; }
      if (withReport()) for (const f of window.__788report.files()) items.push({ name: f.name, size: f.size, file: f });
      if (STANDALONE) { await inAppDownload(items); return; }
      // ordinary browser: start each download in turn (the browser may ask once to allow several)
      for (const it of items) {
        const l = document.createElement("a");
        const u = it.file ? URL.createObjectURL(it.file) : it.url;
        if (it.file) setTimeout(() => URL.revokeObjectURL(u), 60000);
        l.href = u; l.download = it.name; document.body.appendChild(l); l.click(); l.remove();
        await new Promise((r) => setTimeout(r, 1200));
      }
      note(`Started ${items.length} download${items.length === 1 ? "" : "s"}.`);
    } catch (e) { note("Download: " + e.message); }
    finally { btn.disabled = false; paintSide(); }
  }

  function chosenBytes() {
    let n = 0;
    for (const r of chosen) n += sizes.get(r) || 0;
    return n;
  }

  function paintSide() {
    // To: any drive except the one copying from. The 788T's own drive is offered last, and asks first.
    const dests = [...((st && st.dests) || []), ...((st && st.sources) || [])].filter((d) => d.id !== src);
    if (dest && !dests.some((d) => d.id === dest && d.mounted)) dest = null;
    if (!dest) { const d = dests.find((d) => d.mounted && d.via !== "788T") || dests.find((d) => d.mounted); dest = d ? d.id : null; }
    $("olDests").innerHTML = dests.length
      ? dests.map((d) => `<label class="olDest"><input type="radio" name="olDest" value="${esc(d.id)}" ${d.id === dest ? "checked" : ""} ${d.mounted ? "" : "disabled"}>
          <b>${esc(d.label)}</b> <span class="fcHint">${where(d)} · ${d.mounted ? (d.free != null ? gb(d.free) + " free of " + gb(d.size || 0) : gb(d.size || 0)) : d.error ? esc(d.error) : "ejected: unplug it"}` +
          `${d.via === "788T" ? " · asks before writing" : ""}</span></label>`).join("")
      : `<div class="fcHint">Plug a USB drive, stick or card reader into one of the Pi's <b>blue USB 3</b> ports.</div>`;
    for (const r of document.querySelectorAll('#olDests input[name="olDest"]')) r.onchange = () => { dest = r.value; paintSide(); };
    const job = (st && st.job) || {};
    const n = chosen.size, bytes = chosenBytes(), d = dests.find((x) => x.id === dest);
    const fromDrive = allDrives().find((x) => x.id === src);
    if (intoDest !== dest) { into = null; intoDest = dest; picker = null; }
    setHtml("olInto", d ? intoHtml(fromDrive, d) : "");
    setHtml("olLog", logHtml(job));
    if (job.running) {
      const cur = document.querySelector("#olLog .on");
      if (cur && cur.dataset.name !== lastCur) { lastCur = cur.dataset.name; cur.scrollIntoView({ block: "nearest" }); }
    }
    $("olSum").textContent = n ? `${n} chosen` + (bytes ? ` · ${gb(bytes)}` : "") : "Nothing chosen yet";
    const copyBtn = $("olCopy");
    copyBtn.textContent = d ? "Copy to " + d.label : "Copy";
    copyBtn.disabled = busy || job.running || !n || !d || !src;
    $("olDlSel").disabled = !n || !src || !!dl;
    $("olInclWrap").style.display = window.__788report && window.__788report.hasTakes() ? "" : "none";
    const prog = $("olProg");
    prog.style.display = job.running ? "" : "none";
    if (job.running) {
      const pct = job.total_bytes ? (100 * job.done_bytes) / job.total_bytes : 0;
      $("olBar").style.width = pct.toFixed(1) + "%";
      const eta = job.eta != null ? (job.eta >= 90 ? Math.round(job.eta / 60) + " min" : job.eta + " s") + " left" : "";
      $("olProgTxt").textContent = job.phase === "planning" ? "Preparing…"
        : `${job.phase === "checking" ? "Checking" : "Copying"} ${job.current || ""} (${Math.min((job.done_files || 0) + 1, job.total_files || 0)} of ${job.total_files || 0})` +
          (job.speed ? ` · ${(job.speed / 1e6).toFixed(0)} MB/s` : "") + (eta ? " · " + eta : "");
    }
    const res = $("olResult");
    if (!job.running && job.phase === "done")
      res.innerHTML = `${job.cancelled ? "<b>Stopped.</b> " : "✓ "}Copied and checked <b>${job.done_files || 0}</b> file${job.done_files === 1 ? "" : "s"}` +
        (job.skipped ? `, ${job.skipped} already there` : "") + ` → ${esc(job.dest || "")}${job.dest_folder ? "/" + esc(job.dest_folder) : ""}` +
        (job.manifest ? `<br>Checksum list: ${esc(job.manifest)}` : "") +
        (job.conflict_count ? `<br><span class="olErr">${job.conflict_count} not copied: a different file with the same name is already there
          (${esc((job.conflicts || []).slice(0, 3).join(", "))}${job.conflict_count > 3 ? "…" : ""}). Nothing was overwritten.</span>` : "");
    else if (!job.running && job.phase === "failed") res.innerHTML = `<span class="olErr">Copy failed: ${esc(job.error || "")}</span>`;
    else res.textContent = "";
    $("olEject").disabled = job.running || !d || d.via === "788T";
    $("olEject").textContent = d && d.via !== "788T" ? "Eject " + d.label : "Eject drive";
    if (fromDrive && d) copyBtn.textContent = `Copy ${fromDrive.label} → ${d.label}`;
    $("olRelease").disabled = job.running || !(st && st.sources.some((s) => s.mounted));
  }

  // ---- where on the destination the copies go ----
  let into = null, intoDest = null, picker = null, lastCur = null;  // into: null = the default for this drive
  const is788tDrive = (d) => d && (d.via === "788T" || /^788T/i.test(d.label || ""));
  const safe = (n) => String(n || "").replace(/[\\/:*?"<>|]/g, "_").trim();
  const intoNow = (from, to) => (into != null ? into : is788tDrive(to) ? "" : safe(from ? from.label : ""));
  function setHtml(id, html) { const e = $(id); if (e && e._html !== html) { e._html = html; e.innerHTML = html; } }

  function intoHtml(from, to) {
    const t = intoNow(from, to);
    let h = `<div class="olInto"><span class="olIntoLab">Into</span><span class="olIntoPath"><b>${esc(to.label)}</b> / ${t ? esc(t.split("/").join(" / ")) + " / " : ""}` +
      `<i>day folder</i> / <i>take</i>${is788tDrive(to) && !t ? ' <span class="fcHint">(the 788T\'s own layout)</span>' : ""}</span>` +
      `<button class="fcBtn" type="button" data-into="toggle">${picker ? "Close" : "Change"}</button></div>`;
    if (!picker) return h;
    const crumbs = picker.path ? picker.path.split("/") : [];
    h += `<div class="olPick"><div class="olPickCrumb"><button class="fcBtn" type="button" data-into="go" data-path="">${esc(to.label)}</button>` +
      crumbs.map((c, i) => ` / <button class="fcBtn" type="button" data-into="go" data-path="${esc(crumbs.slice(0, i + 1).join("/"))}">${esc(c)}</button>`).join("") + `</div>`;
    h += picker.folders == null ? `<div class="fcHint">Reading…</div>`
      : picker.missing ? `<div class="fcHint">New folder: it's made when the copy starts.</div>`
      : picker.folders.length ? `<div class="olPickList">` + picker.folders.map((f) =>
          `<button class="fcBtn" type="button" data-into="go" data-path="${esc((picker.path ? picker.path + "/" : "") + f)}">📁 ${esc(f)}</button>`).join("") + `</div>`
      : `<div class="fcHint">No folders in here.</div>`;
    h += `<div class="olPickBtns"><button class="fcBtn" type="button" data-into="new">＋ New folder</button>` +
      `<button class="fcBtn olGo" type="button" data-into="use">Copy into ${picker.path ? "“" + esc(picker.path.split("/").pop()) + "”" : "the top of " + esc(to.label)}</button></div>`;
    return h + `</div>`;
  }

  async function openPicker(path) {
    picker = { path, folders: null };
    paintSide();
    try {
      const j = await api("list?" + q({ src: dest, path }));
      if (!picker || picker.path !== path) return;
      picker.folders = (j.folders || []).map((f) => f.name);
    } catch (e) {
      if (!picker || picker.path !== path) return;
      picker.folders = []; picker.missing = true;
    }
    paintSide();
  }

  function intoClick(ev) {
    const b = ev.target.closest("[data-into]");
    if (!b) return;
    const act = b.dataset.into;
    if (act === "toggle") {
      if (picker) { picker = null; paintSide(); return; }
      const to = allDrives().find((x) => x.id === dest), from = allDrives().find((x) => x.id === src);
      const t = intoNow(from, to);
      openPicker(t);
    } else if (act === "go") openPicker(b.dataset.path);
    else if (act === "new") {
      const n = safe(prompt("New folder name"));
      if (n && n !== "." && n !== "..") openPicker((picker.path ? picker.path + "/" : "") + n);
    } else if (act === "use") { into = picker.path; picker = null; paintSide(); }
  }

  // ---- what the copy is doing, take by take ----
  const LOGTXT = { waiting: ["·", "waiting"], copying: ["⟳", "copying…"], checking: ["⟳", "checking…"], done: ["✓", "copied and checked"],
    skipped: ["=", "already there"], conflict: ["⚠", "different file with this name already there: not copied"], failed: ["✗", "check failed"] };
  function logHtml(job) {
    const log = job.log || [];
    if (!log.length) return "";
    const c = {};
    for (const e of log) c[e.status] = (c[e.status] || 0) + 1;
    const head = [c.done && `${c.done} copied`, c.skipped && `${c.skipped} already there`, c.conflict && `${c.conflict} not copied`,
      c.failed && `${c.failed} failed`, (c.waiting || 0) + (c.copying || 0) + (c.checking || 0) ? `${(c.waiting || 0) + (c.copying || 0) + (c.checking || 0)} to go` : ""]
      .filter(Boolean).join(" · ");
    return `<div class="olLogHead">${esc(job.src || "")} → ${esc(job.dest || "")}${job.dest_folder ? " / " + esc(job.dest_folder) : ""}<span>${head}</span></div>` +
      `<div class="olLogRows">` + log.map((e) => {
        const [ic, tx] = LOGTXT[e.status] || ["", e.status];
        const on = e.status === "copying" || e.status === "checking";
        return `<div class="olLogRow s-${esc(e.status)}${on ? " on" : ""}" data-name="${esc(e.name)}"><span>${ic}</span><span>${esc(e.name)}</span><span>${gb(e.size || 0)}</span><span>${tx}</span></div>`;
      }).join("") + `</div>`;
  }

  const withReport = () => !!(window.__788report && window.__788report.hasTakes() && $("olIncl") && $("olIncl").checked);

  async function copy() {
    if (!src || !dest || !chosen.size) return;
    const to = allDrives().find((x) => x.id === dest), from = allDrives().find((x) => x.id === src);
    const onto788t = to && to.via === "788T";
    if (onto788t && !confirm(`Copy onto the 788T's own drive (${to.label})?\n\nThe takes go into its day folders, as the 788T ` +
        `records them. Nothing on it is overwritten or deleted: a take that's already there is skipped.`)) return;
    busy = true; paintSide();
    const body = { src, dest, paths: [...chosen], allow_788t: onto788t };
    if (into != null) body.into = into;
    picker = null;
    try {
      if (withReport() && !onto788t) {  // the sound report goes into the day folder with the takes (not onto the 788T)
        const days = [...new Set([...chosen].map((r) => r.split("/")[0]))];
        for (const f of window.__788report.files()) {
          const qy = { src, dest, folder: days.length === 1 ? days[0] : "", name: f.name };
          if (into != null) qy.into = into;
          const r = await fetch("/offload/put?" + q(qy), { method: "POST", body: f });
          const j = await r.json().catch(() => ({}));
          if (!r.ok || j.ok === false) throw new Error("saving the report: " + (j.error || r.status));
        }
      }
      await api("copy", body); note("");
    }
    catch (e) { note("Copy: " + e.message); }
    busy = false;
    poll();
  }

  async function poll() {
    clearTimeout(pollT);
    try {
      st = await api("state");
      const mounted = st.sources.filter((d) => d.mounted);
      if (release === "releasing" && !st.sources.length) release = "released";  // in case the reply was missed
      if (release === "released" && mounted.length) release = null;  // the 788T is back as a drive
      const b = $("olBtn");
      if (b) { b.style.display = "inline-block"; b.classList.toggle("on", mounted.length > 0 || !!(st.job && st.job.running)); }
      if (open) {
        if (!allDrives().some((d) => d.id === src)) {
          // prefer the 788T itself; otherwise any drive (e.g. a card in a reader) can be browsed and copied from
          const pick = mounted.find((d) => d.via === "788T") || allDrives()[0];
          src = pick ? pick.id : null; listing = null; path = ""; chosen.clear(); if (src) load("");
        }
        renderSources();
        if (!listing) renderList();
        paintSide();
      }
    } catch (e) {
      const b = $("olBtn");
      if (b) b.style.display = "none";
      if (open) note("The Pi's offload helper isn't answering.");
    }
    pollT = setTimeout(poll, open ? (st && st.job && st.job.running ? 700 : 2000) : 5000);
  }

  function show() { open = true; $("olWin").classList.add("open"); note(""); renderList(); paintSide(); if (src) load(path); poll(); }
  function close() { open = false; $("olWin").classList.remove("open"); }

  function start() { if (!build()) { setTimeout(start, 500); return; } poll(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(start, 200));
  else setTimeout(start, 200);
})();


/* Tab bar as icons with a short label under each (sketched by the user, like SD Remote's bottom bar), so all
   nine fit across an iPhone in portrait: 1-8 (faders, was HOME), TC, Routing, OP, REC, Take List, Reports,
   Monitoring, System. Tabs are found by the page they open; the REPORT button by its class. */
(function () {
  const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    home: ["1-8", svg('<path d="M5 21V3M12 21V3M19 21V3"/><rect x="3" y="12" width="4" height="3" rx="0.8" fill="currentColor"/><rect x="10" y="6" width="4" height="3" rx="0.8" fill="currentColor"/><rect x="17" y="14" width="4" height="3" rx="0.8" fill="currentColor"/>')],
    timecode: ["TC", svg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>')],
    routing: ["Routing", svg('<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/><circle cx="6" cy="6" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18" cy="18" r="1.4" fill="currentColor"/>')],
    outputs: ["OP", svg('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>')],
    recording: ["REC", svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4" fill="currentColor"/>')],
    files: ["Take List", svg('<rect x="3" y="10" width="18" height="11" rx="1.5"/><path d="M3 10l1.5-5 16-2.5.8 4.5z"/><path d="M8 4.3l2 4.5M13 3.5l2 4.6"/><path d="M7 15h10M7 18h6"/>')],
    report: ["Reports", svg('<path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/>')],
    monitoring: ["Monitoring", svg('<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><rect x="2.5" y="14" width="4.5" height="7" rx="1.5"/><rect x="17" y="14" width="4.5" height="7" rx="1.5"/>')],
    system: ["System", svg('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>')],
  };

  function keyOf(b) {
    if (b.classList.contains("srTabBtn") || b.classList.contains("srBtn")) return "report";
    const m = /showTab\('(\w+)'\)/.exec(b.getAttribute("onclick") || "");
    return m ? m[1] : null;
  }

  function iconize() {
    const tabs = document.querySelector(".tabs");
    if (!tabs) return;
    let changed = false;
    for (const b of tabs.querySelectorAll(":scope > button")) {
      const k = keyOf(b), ic = k && ICONS[k];
      if (!ic || b.dataset.icon === k) continue;
      b.dataset.icon = k;
      b.title = ic[0];
      const short = { monitoring: "Monitor" }[k];  // narrow phones: the full word doesn't fit
      b.innerHTML = `${ic[1]}<span class="tbLabel">${short ? `<span class="tbFull">${ic[0]}</span><span class="tbShort">${short}</span>` : ic[0]}</span>`;
      changed = true;
    }
    tabs.classList.add("tbIcons");
    if (changed) window.dispatchEvent(new Event("resize"));  // the bar's height changed: re-measure the layout
  }

  function start() {
    // after the ROUTING and REPORT buttons have been added and moved
    setTimeout(iconize, 600);
    const tabs = document.querySelector(".tabs");
    if (tabs) new MutationObserver(() => iconize()).observe(tabs, { childList: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* Display Units / Settings Unit only matter with several 788Ts linked over C.Link: moved from the bottom bar
   to the end of the System tab (same controls, so they still work). */
(function () {
  function move() {
    const sys = document.getElementById("systemSettings");
    const a = document.querySelector(".multiUnitControl"), b = document.querySelector(".settingsTargetControl");
    if (!sys || !a || !b) return false;
    if (document.getElementById("sysUnits")) return true;
    const box = document.createElement("div");
    box.id = "sysUnits";
    box.innerHTML = `<div class="sysUnitsHead">Several 788Ts linked by C.Link</div>
      <div class="sysUnitsHint">Only needed with more than one 788T: how many units show on the main page, and which unit these settings tabs change.</div>`;
    box.append(a, b);
    sys.appendChild(box);
    return true;
  }
  const start = () => { if (!move()) setTimeout(start, 500); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(start, 300));
  else setTimeout(start, 300);
})();

/* Bottom bar: CONNECT in the exact centre with NR just to its right; Temp on the left, connection status and
   USB / Wi-Fi on the right. CONNECT and NR sit in a full-width overlay grid (1fr | CONNECT | 1fr) so CONNECT
   stays centred whatever is on either side. */
(function () {
  let tries = 0;
  function place() {
    const bar = document.getElementById("status"), conn = document.getElementById("connectButtons");
    if (!bar || !conn) return setTimeout(place, 300);
    const nr = document.getElementById("nrBtn");
    if (!nr && ++tries < 20) return setTimeout(place, 300);  // NR's button is added a moment after load
    let c = document.getElementById("sbCentre");
    if (!c) { c = document.createElement("div"); c.id = "sbCentre"; c.innerHTML = "<span></span>"; bar.appendChild(c); }
    c.appendChild(conn);
    if (nr) { const r = document.createElement("div"); r.className = "sbRight"; r.appendChild(nr); c.appendChild(r); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(place, 400));
  else setTimeout(place, 400);
})();
