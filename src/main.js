import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";

/* style.css is linked from index.html, not imported here — see the comment
   there. */

/**
 * True only inside a real Tauri WebView. Every Tauri API in this file is
 * behind this flag: `getCurrentWebview()` and friends dereference
 * `window.__TAURI_INTERNALS__`, so calling one in a plain browser throws a
 * TypeError at module scope and kills everything below it — including the
 * startup code that reveals the empty state. That failure mode looks exactly
 * like "the CSS didn't load".
 */
const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

import { enhance, highlightPending, parseDocument, renderChunk } from "./lib/markdown.js";
import { Finder } from "./lib/find.js";
import { fileName, isMarkdownPath, normalizeKey, resolveRelative } from "./lib/paths.js";
import { blockAtTop, clamp, readAnchors } from "./lib/anchor.js";

/* ------------------------------------------------------------------- state */

/**
 * @typedef {{
 *   path: string, tabEl: HTMLElement, paneEl: HTMLElement, bodyEl: HTMLElement,
 *   headings: Array<{level:number,text:string,slug:string}>, words: number,
 *   mtime: number, error: boolean, virtual: boolean, loaded: boolean,
 *   raw: string|null, rendered: boolean, job: {cancelled:boolean}|null,
 *   scrollTop: number, watching: boolean, observer: IntersectionObserver|null,
 *   anchor: Anchor|null, restoreAnchor: Anchor|null, anchorLocked: boolean
 * }} OpenFile
 */

/**
 * A reading position, expressed as content rather than as a measurement.
 *
 * `b` is the `data-block` index of the block at the top of the pane and `f` how
 * far into it, which is exact for an unchanged file at any width or zoom. `s`
 * (nearest heading slug) and `r` (document-wide ratio) are the fallbacks for
 * when the file has been edited underneath us and that block no longer means
 * what it did. `m` is the mtime the position was taken against, which is how we
 * know which of the three to trust.
 *
 * @typedef {{ b: number|null, f: number, s: string|null, r: number, m: number }} Anchor
 */

/** @type {Map<string, OpenFile>} */
const files = new Map();
let activeKey = null;

/** Paths with a read in flight, so two rapid opens can't build two tabs for
 *  the same file. v0.2.6 checked `files.has()` before its await, which left a
 *  window wide enough for a double drop to slip through. */
const opening = new Set();

const finder = new Finder();
const PREFS_KEY = "mdviewer.prefs.v1";
const SESSION_KEY = "mdviewer.session.v1";
const prefs = loadPrefs();

/**
 * How many tabs keep their rendered DOM. Everything beyond this is evicted
 * back to its source text and re-rendered on activation.
 *
 * A 10,000-line document is roughly 32,000 DOM nodes; the WebView keeps a full
 * box tree for every pane in the document, `display: none` or not. Six such
 * tabs was the bulk of the app's memory. Holding the source text instead costs
 * a couple of hundred KB and re-renders in well under a frame budget.
 */
const LIVE_TABS = 3;

/** Keys ordered least- to most-recently activated. */
const recent = [];

const el = {
  tabbar: document.getElementById("tabbar"),
  panes: document.getElementById("panes"),
  empty: document.getElementById("empty-state"),
  outline: document.getElementById("outline"),
  outlineList: document.getElementById("outline-list"),
  outlineToggle: document.getElementById("outline-toggle"),
  progress: document.getElementById("progress-bar"),
  openBtn: document.getElementById("open-btn"),
  openBtnEmpty: document.getElementById("open-btn-empty"),
  themeBtn: document.getElementById("theme-btn"),
  statusPath: document.getElementById("status-path"),
  statusMeta: document.getElementById("status-meta"),
  findBar: document.getElementById("find-bar"),
  findInput: document.getElementById("find-input"),
  findCount: document.getElementById("find-count"),
  findBtn: document.getElementById("find-btn"),
  findCase: document.getElementById("find-case"),
  findWord: document.getElementById("find-word"),
  widthBtn: document.getElementById("width-btn"),
  dropOverlay: document.getElementById("drop-overlay"),
  toast: document.getElementById("toast"),
  filePicker: document.getElementById("file-fallback"),
};

/* ------------------------------------------------------------ preferences */

function loadPrefs() {
  const fallback = {
    theme: "system",
    zoom: 1,
    outline: true,
    width: "full",
    findCase: false,
    findWord: false,
    restoreSession: true,
  };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return fallback;
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage disabled — preferences just won't persist */
  }
}

const THEMES = ["system", "dark", "light"];

function applyTheme() {
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = prefs.theme === "system" ? (systemDark ? "dark" : "light") : prefs.theme;
  document.documentElement.dataset.theme = resolved;
  el.themeBtn.dataset.mode = prefs.theme;
  el.themeBtn.title = `Theme: ${prefs.theme} (click to change)`;
  el.themeBtn.setAttribute("aria-label", `Theme: ${prefs.theme}`);
}

function applyZoom() {
  document.documentElement.style.setProperty("--zoom", String(prefs.zoom));
}

/* Content width. "full" lets the text track the window like a code editor,
   which is what wide ASCII diagrams and tables need; the other two cap the
   line length so long prose stays readable. */
const WIDTHS = ["full", "wide", "reading"];
const WIDTH_LABELS = { full: "Full width", wide: "Wide", reading: "Reading" };

function applyWidth() {
  if (!WIDTHS.includes(prefs.width)) prefs.width = "full";
  document.documentElement.dataset.width = prefs.width;
  el.widthBtn.dataset.mode = prefs.width;
  el.widthBtn.title = `Width: ${WIDTH_LABELS[prefs.width]} (Ctrl+Shift+W to change)`;
  el.widthBtn.setAttribute("aria-label", `Content width: ${WIDTH_LABELS[prefs.width]}`);
}

function cycleWidth() {
  prefs.width = WIDTHS[(WIDTHS.indexOf(prefs.width) + 1) % WIDTHS.length];
  savePrefs();
  applyWidth();
  // Changing the measure is the largest reflow the app can cause.
  reapplyAfterReflow();
  toast(WIDTH_LABELS[prefs.width]);
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

/* -------------------------------------------------------- shell scroll lock

   The window shell is not supposed to scroll — html/body are overflow:clip and
   the layout is now fully contained. But focusing an element the browser thinks
   is off-screen will still scroll an ancestor to reveal it, and if anything
   ever slips past the CSS containment, that scroll is what the user sees: the
   whole app lurching sideways, tabs and text sliced off at the edges. This
   snaps it back. Nothing legitimate ever scrolls the root here, so this fires
   only when something has already gone wrong. */
addEventListener(
  "scroll",
  () => {
    if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
  },
  { passive: true, capture: true },
);

/* ----------------------------------------------------------------- session */

/* Which files were open, in what order, which one was in front, and where you
   were reading in each — the Sublime Text behaviour. File contents are still
   deliberately *not* stored: they're always re-read from disk, so nothing goes
   stale.

   Reading positions were left out until v0.4.0 for a good reason: the thing
   being stored was a pixel offset, and a pixel offset is meaningless once the
   layout it was measured under changes. Zoom, width mode and images reflowing
   after load all invalidate it. What's stored now is an Anchor — a block index
   plus fallbacks — so restoring means finding an element and scrolling to it,
   which is computed against the *current* layout and can't drift. */

const SESSION_LIMIT = 30;

/* Version 2 adds `anchors`. A v1 payload from an older install still loads —
   it just has no positions in it. */
const SESSION_VERSION = 2;

/** Set while restore is mounting tabs, so the mount path doesn't write the
 *  session back out once per file while it's still half-built. */
let restoring = false;
let sessionTimer;

function queueSessionSave() {
  if (restoring || !IS_TAURI) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSession, 400);
}

function saveSession() {
  if (!IS_TAURI) return;
  try {
    if (!prefs.restoreSession) {
      localStorage.removeItem(SESSION_KEY);
      return;
    }
    /* Virtual tabs (browser-preview drops) have no path behind them; persisting
       them would bring them back permanently broken. */
    const open = [...files.values()].filter((f) => !f.virtual).slice(-SESSION_LIMIT);
    const active = activeKey ? files.get(activeKey) : null;

    /* `restoreAnchor` is included, not just `anchor`: a tab that was restored
       and never activated has no live position of its own, and dropping the one
       it came back with would lose your place in it after a second restart. */
    const anchors = {};
    for (const file of open) {
      const anchor = file.anchor ?? file.restoreAnchor;
      if (anchor) anchors[normalizeKey(file.path)] = anchor;
    }

    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        v: SESSION_VERSION,
        files: open.map((f) => f.path),
        active: active && !active.virtual ? active.path : null,
        anchors,
      }),
    );
  } catch {
    /* storage disabled or full — the session just won't persist */
  }
}

/** Anything stored is treated as untrusted input: shape-checked here, and
 *  extension-checked again by the Rust side on every read. */
function loadSession() {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    if (!raw || !Array.isArray(raw.files)) return null;
    const paths = raw.files.filter((p) => typeof p === "string" && isMarkdownPath(p));
    if (!paths.length) return null;
    return {
      files: paths.slice(-SESSION_LIMIT),
      active: raw.active ?? null,
      anchors: readAnchors(raw.anchors),
    };
  } catch {
    return null;
  }
}

/* Deleted in the 0.4.0 pass while the session payload was being reworked, but
   both call sites survived — the Ctrl+Shift+R toggle and the startup fallback
   for a session that fails to load. Each threw a ReferenceError instead of
   doing its job, which meant the documented way to turn the feature off was
   broken and a corrupt session could not clear itself. */
function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nothing to clear */
  }
}

/**
 * Rebuild last run's tabs. Only the front tab is read from disk here; the rest
 * are empty shells that hydrate the first time they're activated, so cold
 * start costs the same one file read it does today no matter how many tabs
 * were open.
 */
async function restoreSession() {
  if (!IS_TAURI || !prefs.restoreSession) return;
  const saved = loadSession();
  if (!saved) return;

  restoring = true;
  const keys = [];
  for (const path of saved.files) {
    const key = normalizeKey(path);
    if (files.has(key)) continue;
    const file = createFileEntry(path, key);
    /* Consumed once, by hydrate(), whenever this tab is first looked at —
       which for every tab but the front one is not until it's clicked. */
    file.restoreAnchor = saved.anchors?.[key] ?? null;
    markPending(file, "Loading…");
    mountFile(file, key, { activate: false });
    keys.push(key);
  }
  restoring = false;
  if (!keys.length) return;

  const preferred = saved.active ? normalizeKey(saved.active) : null;
  const target = preferred && files.has(preferred) ? preferred : keys[keys.length - 1];
  setActive(target);
}

/* --------------------------------------------------------- reading position

   Capturing and re-applying a position, without ever storing a measurement.

   Capture walks the stamped blocks to find which one is at the top of the pane;
   restore finds that block again and scrolls to it. The asymmetry that matters
   is that both halves read the *current* layout, so nothing carried across a
   restart has to stay true — the window can be resized, the zoom changed, the
   machine rebooted, and the block is still the block. */

/** Long enough that a flick of the wheel writes once, short enough that a
 *  power cut costs you a second of reading at most. */
const ANCHOR_DEBOUNCE_MS = 250;

/** Re-applies after the first paint, to absorb late layout: fonts finishing,
 *  lazy images sizing, a grammar landing. All cancelled the moment the reader
 *  touches anything. */
const SETTLE_DELAYS_MS = [0, 120, 400, 900];

let anchorTimer;

/** Offset of `node` within the pane's scrollable content. Deliberately not
 *  `offsetTop`, which is relative to the nearest positioned ancestor and so
 *  reports nonsense for anything inside a scrolling table wrapper. */
function contentTop(pane, node) {
  return node.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
}

/**
 * Whether `pane` can be measured at all.
 *
 * An inactive pane is `display: none`, and an element with no layout box has no
 * scroll state to report: `scrollTop`, `scrollHeight`, `clientHeight` and every
 * `getBoundingClientRect()` read back as 0. Those zeros are indistinguishable
 * from a real "scrolled to the top of a short document", so a measurement taken
 * here has to be refused rather than believed — believing it is what silently
 * deleted the reading position of every backgrounded tab.
 */
function isMeasurable(pane) {
  return Boolean(pane) && pane.clientHeight > 0;
}

/**
 * Record where `file` is being read, in memory. Callers persist it separately.
 *
 * @param {OpenFile|null|undefined} file
 */
function captureAnchor(file) {
  if (!file || file.virtual || file.error || !file.rendered || restoring) return;
  const pane = file.paneEl;

  /* Nothing to learn from a hidden pane, and a wrong answer available: keep
     whatever was captured while it was on screen. */
  if (!isMeasurable(pane)) return;

  // Scrolled back to the top: forget the position rather than storing one, so
  // reopening the file opens it at the top like it would the first time.
  if (pane.scrollTop <= 2) {
    file.anchor = null;
    return;
  }

  const scrollable = pane.scrollHeight - pane.clientHeight;
  const ratio = scrollable > 8 ? clamp(pane.scrollTop / scrollable, 0, 1) : 0;
  const blocks = file.bodyEl.querySelectorAll("[data-block]");

  /* Every block reporting the same top means the pane's boxes are not being
     laid out at all — a minimised window, or a WebView the compositor has
     stopped measuring. getBoundingClientRect() returns zeros there, so every
     block measures identically and blockAtTop() answers with the *last* one.
     Storing that anchor is how a capture taken while minimised sends the reader
     to the end of the document on the next restore. Two rect reads to rule it
     out. */
  if (blocks.length > 1 && contentTop(pane, blocks[blocks.length - 1]) <= contentTop(pane, blocks[0])) {
    return;
  }

  const at = blockAtTop((i) => contentTop(pane, blocks[i]), blocks.length, pane.scrollTop);

  if (at === -1) {
    // No blocks (an empty or unreadable document): the ratio is all there is.
    file.anchor = { b: null, f: 0, s: null, r: ratio, m: file.mtime };
    return;
  }

  const block = blocks[at];
  const top = contentTop(pane, block);
  const height = block.getBoundingClientRect().height || 1;
  const fraction = clamp((pane.scrollTop - top) / height, 0, 1);

  /* Nearest heading at or above the block, for the edited-file fallback. Walked
     backwards through the block list, which is DOM order and costs no layout —
     the outline observer can't help here because it only tracks the *active*
     tab and only while it's on screen. */
  let slug = null;
  for (let i = at; i >= 0 && at - i < 500; i--) {
    const candidate = blocks[i].dataset.slug;
    if (candidate) {
      slug = candidate;
      break;
    }
  }

  file.anchor = {
    b: Number(block.dataset.block),
    f: fraction,
    s: slug,
    r: ratio,
    m: file.mtime,
  };
}

/** Debounced capture-and-persist, driven by the pane's scroll listener. */
function queueAnchorCapture(key) {
  if (restoring) return;
  clearTimeout(anchorTimer);
  anchorTimer = setTimeout(() => {
    captureAnchor(files.get(key));
    queueSessionSave();
  }, ANCHOR_DEBOUNCE_MS);
}

/**
 * Scroll `file` to `anchor`, walking down the fallback ladder until something
 * matches. Returns the rung that was used, or null when nothing could be.
 *
 * @param {OpenFile} file
 * @param {Anchor} anchor
 * @param {{trustBlock?: boolean, allowRatio?: boolean}} [options]
 * @returns {"block"|"heading"|"ratio"|null}
 */
function applyAnchor(file, anchor, { trustBlock = true, allowRatio = true } = {}) {
  const pane = file.paneEl;
  const limit = Math.max(0, pane.scrollHeight - pane.clientHeight);
  if (limit <= 0) return null;

  /* Rung one: the exact block. Only trusted when the file on disk is the file
     the position was taken against — otherwise block 14 may be something else
     entirely now. */
  if (trustBlock && anchor.b !== null) {
    const block = file.bodyEl.querySelector(`[data-block="${anchor.b}"]`);
    if (block) {
      const height = block.getBoundingClientRect().height || 0;
      pane.scrollTop = clamp(contentTop(pane, block) + (anchor.f || 0) * height, 0, limit);
      return "block";
    }
  }

  /* Rung two: the heading it was under. Survives edits that shift block
     numbering, which is most of them. */
  if (anchor.s) {
    const heading = headingNode(pane, anchor.s);
    if (heading) {
      pane.scrollTop = clamp(contentTop(pane, heading), 0, limit);
      return "heading";
    }
  }

  /* Rung three: proportional. Crude, but it lands you in the right half of a
     document that has been rewritten. */
  if (allowRatio && anchor.r > 0) {
    pane.scrollTop = clamp(anchor.r * limit, 0, limit);
    return "ratio";
  }

  return null;
}

/**
 * Re-apply an anchor a few times after the render finishes.
 *
 * Scrolling to an element is computed against current layout, so it's immune to
 * zoom and width — but not to layout that arrives *after* the scroll. A lazy
 * image above the target sizing itself pushes the target down. Each re-apply is
 * abandoned as soon as the reader does anything, so this can never fight a
 * deliberate scroll.
 */
function settleAnchor(file, anchor, trustBlock) {
  const stop = () => file.anchorLocked || files.get(activeKey) !== file;
  const again = () => {
    if (stop()) return;
    applyAnchor(file, anchor, { trustBlock, allowRatio: false });
    syncProgress();
  };

  for (const delay of SETTLE_DELAYS_MS) {
    if (delay === 0) requestAnimationFrame(again);
    else setTimeout(again, delay);
  }

  /* Images are the main source of late reflow and they don't all report through
     one event, so listen for the window rather than guessing a delay. */
  const onLoad = (event) => {
    if (event.target?.tagName === "IMG") again();
  };
  file.bodyEl.addEventListener("load", onLoad, { capture: true });
  setTimeout(() => file.bodyEl.removeEventListener("load", onLoad, { capture: true }), 2000);
}

/**
 * Put an already-rendered pane back where the reader left it.
 *
 * This used to be left to the WebView. Chromium stashes the scroll offset of an
 * element it is about to hide and reapplies it when the layout box comes back,
 * so switching between tabs whose DOM is still intact appeared to work with no
 * code at all. That is one engine's implementation detail, it is silently
 * untrue the moment anything replaces the pane's contents, and it left the app
 * with two different restore mechanisms depending on whether a tab happened to
 * be inside the LIVE_TABS window. `file.anchor` is the value this app owns, so
 * every path now goes through it.
 *
 * A null anchor means the reader was at the top when they left, which is where
 * a freshly shown pane already is.
 */
function restorePosition(file) {
  if (!file || file.virtual || file.error || !file.rendered || !file.anchor) return;
  if (!isMeasurable(file.paneEl)) return;
  /* The lock belongs to the previous visit. Coming back is a fresh restore. */
  file.anchorLocked = false;
  if (applyAnchor(file, file.anchor, { trustBlock: true })) syncProgress();
}

/* ------------------------------------------------- layout changes underneath

   A scroll offset is an absolute pixel value, and every claim this app makes
   about being immune to zoom and width assumed the anchor would be re-applied
   when the layout moved. Nothing was doing that: the anchor was consulted only
   when a pane was built. So maximising the window reflowed a long document
   shorter, the engine clamped the now-too-large offset to the new maximum, and
   the reader was dumped at the end of the file. */

let reflowTimer;

/**
 * Put the reader back on the same paragraph after the layout changes under
 * them — resizing or maximising the window, zooming, or switching width mode.
 */
function reapplyAfterReflow() {
  const file = activeKey ? files.get(activeKey) : null;
  if (!file || !file.rendered || file.error || file.virtual || !file.anchor) return;

  /* The reflow has already happened by the time we hear about it, so anything
     measured now describes the clamped position rather than the reading
     position. Cancel the capture the clamp's own scroll event just queued — it
     would overwrite a good anchor with the damage. */
  clearTimeout(anchorTimer);

  clearTimeout(reflowTimer);
  reflowTimer = setTimeout(() => {
    // Dragging a window edge fires this continuously; only the last one counts,
    // and only if the same tab is still in front.
    const current = activeKey ? files.get(activeKey) : null;
    if (current !== file || !file.anchor) return;
    if (applyAnchor(file, file.anchor, { trustBlock: true })) {
      syncProgress();
      markOutlineActive(currentHeadingSlug(file));
    }
  }, 120);
}

window.addEventListener("resize", reapplyAfterReflow);

/* ------------------------------------------------------------------ toasts */

let toastTimer;
function toast(message) {
  el.toast.textContent = message;
  el.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove("visible"), 2600);
}

/* --------------------------------------------------------------- rendering */

function updateChrome() {
  const isEmpty = files.size === 0;
  el.empty.classList.toggle("visible", isEmpty);
  el.panes.hidden = isEmpty;
  el.outline.hidden = isEmpty || !prefs.outline;
  el.outlineToggle.setAttribute("aria-pressed", String(prefs.outline && !isEmpty));

  const file = activeKey ? files.get(activeKey) : null;
  if (file) {
    el.statusPath.textContent = shortenPath(file.path);
    el.statusPath.title = `${file.path}\nClick to show in File Explorer`;
    const minutes = Math.max(1, Math.round(file.words / 220));
    if (file.error) el.statusMeta.textContent = "unreadable";
    else if (!file.loaded) el.statusMeta.textContent = "loading…";
    else el.statusMeta.textContent = `${file.words.toLocaleString()} words · ${minutes} min read`;
  } else {
    el.statusPath.textContent = "";
    el.statusPath.title = "";
    el.statusMeta.textContent = "";
  }
}

/** Last couple of path segments — enough to tell two same-named files apart
 *  without letting a deep path eat the whole status bar. */
function shortenPath(path, segments = 2) {
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  if (parts.length <= segments) return path;
  return `…\\${parts.slice(-segments).join("\\")}`;
}

function buildOutline(file) {
  el.outlineList.replaceChildren();
  if (!file || file.headings.length === 0) {
    const none = document.createElement("p");
    none.className = "outline-empty";
    none.textContent = "This document has no headings.";
    el.outlineList.appendChild(none);
    return;
  }

  const minLevel = Math.min(...file.headings.map((h) => h.level));
  const frag = document.createDocumentFragment();
  for (const heading of file.headings) {
    const link = document.createElement("a");
    link.className = "outline-item";
    link.href = `#${heading.slug}`;
    link.dataset.slug = heading.slug;
    link.style.setProperty("--depth", String(Math.min(heading.level - minLevel, 3)));
    link.textContent = heading.text;
    link.title = heading.text;
    frag.appendChild(link);
  }
  el.outlineList.appendChild(frag);
}

/** Find a heading element inside a pane. Headings carry `data-slug` rather
 *  than `id`: every pane lives in the same document, so N tabs each containing
 *  "## Overview" would otherwise produce N elements sharing id="overview". */
function headingNode(pane, slug) {
  if (!pane || !slug) return null;
  return pane.querySelector(`[data-slug="${CSS.escape(slug)}"]`);
}

/** Cheap enough to run every frame: two numbers off the scroll container, no
 *  selectors and no forced layout. The heading-tracking half of this used to
 *  live here and ran a querySelector plus a getBoundingClientRect per heading
 *  per frame; it's an IntersectionObserver now. */
function syncProgress() {
  const file = activeKey ? files.get(activeKey) : null;
  if (!file) {
    el.progress.style.transform = "scaleX(0)";
    return;
  }
  const pane = file.paneEl;
  const scrollable = pane.scrollHeight - pane.clientHeight;
  const ratio = scrollable > 8 ? Math.min(1, pane.scrollTop / scrollable) : 0;
  el.progress.style.transform = `scaleX(${ratio})`;
}

function markOutlineActive(slug) {
  for (const item of el.outlineList.children) {
    const isActive = Boolean(slug) && item.dataset?.slug === slug;
    item.classList?.toggle("active", isActive);
    /* An outline long enough to scroll would otherwise mark an entry that is
       nowhere on screen, which reads as "no entry is marked". `nearest` moves
       the list only when the entry is actually out of view, and only the list —
       the shell has no scroll container of its own to drag sideways. */
    if (isActive) item.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
}

/**
 * Track which heading the reader is under, without touching layout on scroll.
 *
 * The observer's root is the pane and its bottom margin is pulled up to just
 * under the header line, so a heading "enters" when it crosses that line. We
 * keep the set of headings currently above the line and take the last one in
 * document order.
 */
/**
 * The heading the reader is currently under, measured rather than assumed.
 *
 * The observer below only fires when a heading crosses its band. Sitting in the
 * middle of a long section — or at the end of the document, past the last
 * heading — no heading is in the band, so the observer has nothing to say and
 * whatever was marked last stays marked. Seeding that with `headings[0]` was
 * only correct for a document opened at the top, which stopped being the normal
 * case the moment reading positions were restored.
 */
function currentHeadingSlug(file) {
  const pane = file.paneEl;
  const nodes = file.bodyEl.querySelectorAll("[data-slug]");
  if (!nodes.length) return null;
  if (!isMeasurable(pane)) return file.headings[0]?.slug ?? null;
  // +72 matches the observer's top rootMargin, so both halves agree on where
  // "the heading you are under" begins.
  const at = blockAtTop((i) => contentTop(pane, nodes[i]), nodes.length, pane.scrollTop + 72);
  return nodes[at === -1 ? 0 : at].dataset.slug ?? null;
}

function attachOutlineObserver(file) {
  detachOutlineObserver(file);
  if (typeof IntersectionObserver !== "function" || !file.headings.length) return;

  const order = new Map(file.headings.map((h, i) => [h.slug, i]));
  const inBand = new Set();

  /* The root margin carves a thin band across the top of the pane. A heading
     counts as "current" while it sits in that band; when the reader is in the
     middle of a long section no heading is in it, and we simply keep the last
     one — which is the behaviour you want. */
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const slug = entry.target.dataset.slug;
        if (!slug) continue;
        if (entry.isIntersecting) inBand.add(slug);
        else inBand.delete(slug);
      }
      if (!inBand.size) return;

      let best = null;
      let bestIndex = -1;
      for (const slug of inBand) {
        const index = order.get(slug) ?? -1;
        if (index > bestIndex) {
          bestIndex = index;
          best = slug;
        }
      }
      if (best) markOutlineActive(best);
    },
    { root: file.paneEl, rootMargin: "-72px 0px -70% 0px", threshold: 0 },
  );

  for (const heading of file.bodyEl.querySelectorAll("[data-slug]")) observer.observe(heading);
  file.observer = observer;
  /* Seed from where the pane actually is. The observer corrects this only when
     a heading crosses its band, so a wrong seed can survive indefinitely. */
  markOutlineActive(currentHeadingSlug(file));
}

function detachOutlineObserver(file) {
  file.observer?.disconnect();
  file.observer = null;
}

/* ------------------------------------------------------------ tab handling */

function touchRecent(key) {
  const at = recent.indexOf(key);
  if (at !== -1) recent.splice(at, 1);
  recent.push(key);
}

/**
 * Drop the rendered DOM of tabs that haven't been looked at recently, keeping
 * their source text so bringing them back needs no disk read. Scroll position
 * is preserved; find state is not, because the marks belong to DOM that's
 * about to stop existing.
 */
function evictStaleTabs() {
  const live = recent.filter((key) => files.get(key)?.rendered);
  while (live.length > LIVE_TABS) {
    const key = live.shift();
    if (key === activeKey) continue;
    const file = files.get(key);
    if (!file || file.virtual || !file.raw) continue;
    cancelRender(file);
    detachOutlineObserver(file);
    /* Nothing is measured here, deliberately. Eviction only ever targets a tab
       that is not active, so by this point the pane is `display: none` and
       every measurement on it reads 0. setActive() already recorded both the
       offset and the anchor while the pane was still on screen; re-reading them
       here overwrote good values with zeros — `file.scrollTop` became 0, and
       captureAnchor() read the 0 scrollTop as "reader is at the top" and set
       `file.anchor = null`. That is what sent every evicted tab back to the top
       of the document, in this session and in the next one. */
    file.bodyEl.replaceChildren();
    file.rendered = false;
  }
}

function setActive(key, { focusTab = false } = {}) {
  if (!files.has(key)) return;
  const previous = activeKey ? files.get(activeKey) : null;
  /* setActive() is also called on the tab that is already in front — clicking
     its own tab, or re-opening a file that is already open. Neither capture nor
     restore may run in that case: there is nothing to save, and re-applying the
     anchor would drag the reader away from where they are right now. */
  const switching = previous !== files.get(key);
  if (previous && switching) {
    previous.scrollTop = previous.paneEl.scrollTop;
    // The debounce may not have fired yet; don't lose the last flick of scroll.
    clearTimeout(anchorTimer);
    captureAnchor(previous);
  }

  activeKey = key;

  for (const [k, file] of files) {
    const isActive = k === key;
    file.tabEl.classList.toggle("active", isActive);
    file.tabEl.setAttribute("aria-selected", String(isActive));
    file.tabEl.tabIndex = isActive ? 0 : -1;
    file.paneEl.classList.toggle("active", isActive);
  }

  const file = files.get(key);
  // Only take focus when the user got here via the keyboard. Focusing the tab
  // unconditionally (as the first version did) meant PgDn/Space/arrow keys
  // stopped scrolling the document right after opening a file.
  if (focusTab) file.tabEl.focus({ preventScroll: true });
  file.tabEl.scrollIntoView({ block: "nearest", inline: "nearest" });

  touchRecent(key);
  buildOutline(file);
  updateChrome();
  syncProgress();

  // Restored tabs are mounted empty and evicted tabs have had their DOM
  // dropped; both are repaired here, the first time you actually look at one.
  // Kept off the await path so tab switching stays instant.
  if (!file.loaded) hydrate(key);
  else if (!file.rendered && file.raw !== null) rehydrate(file);
  else {
    // DOM intact — nothing to rebuild, but the reading position still has to be
    // put back explicitly rather than left to the engine. See restorePosition().
    if (switching) restorePosition(file);
    attachOutlineObserver(file);
    if (finder.query) runFind(el.findInput.value);
  }

  evictStaleTabs();
  queueSessionSave();
}

function closeTab(key) {
  const file = files.get(key);
  if (!file) return;

  const order = [...files.keys()];
  const position = order.indexOf(key);

  // Drop find state before the DOM goes away, or finder.marks pins the whole
  // detached pane in memory until the next search.
  if (finder.root === file.bodyEl) finder.clear();

  cancelRender(file);
  detachOutlineObserver(file);
  stopWatching(file);
  file.tabEl.remove();
  file.paneEl.remove();
  files.delete(key);
  const at = recent.indexOf(key);
  if (at !== -1) recent.splice(at, 1);

  if (activeKey === key) {
    activeKey = null;
    const remaining = [...files.keys()];
    if (remaining.length) setActive(remaining[Math.min(position, remaining.length - 1)]);
    else if (!el.findBar.hidden) closeFind();
  }
  updateChrome();
  syncProgress();
  queueSessionSave();
}

function cycleTab(delta) {
  const order = [...files.keys()];
  if (order.length < 2) return;
  const next = (order.indexOf(activeKey) + delta + order.length) % order.length;
  setActive(order[next], { focusTab: true });
}

function createTab(path, key) {
  const tab = document.createElement("div");
  tab.className = "tab";
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-selected", "false");
  tab.tabIndex = -1;

  const name = document.createElement("span");
  name.className = "tab-name";
  name.textContent = fileName(path);
  name.title = path;

  const close = document.createElement("button");
  close.className = "tab-close";
  close.type = "button";
  close.setAttribute("aria-label", `Close ${fileName(path)}`);
  close.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">' +
    '<path d="M1.5 1.5l9 9M10.5 1.5l-9 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

  tab.append(name, close);

  tab.addEventListener("click", (event) => {
    if (event.target.closest(".tab-close")) return;
    setActive(key);
  });
  tab.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      event.preventDefault();
      closeTab(key);
    }
  });
  tab.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setActive(key, { focusTab: true });
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      cycleTab(event.key === "ArrowRight" ? 1 : -1);
    } else if (event.key === "Delete") {
      event.preventDefault();
      closeTab(key);
    }
  });
  close.addEventListener("click", (event) => {
    event.stopPropagation();
    closeTab(key);
  });

  return tab;
}

/* --------------------------------------------------- the rendering pipeline */

const nextFrame = () =>
  new Promise((resolve) =>
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => resolve())
      : setTimeout(resolve, 0),
  );

/** How long we're willing to hold the main thread before yielding a frame. */
const FRAME_BUDGET_MS = 10;

function cancelRender(file) {
  if (file.job) file.job.cancelled = true;
  file.job = null;
}

/**
 * Build a document's DOM incrementally.
 *
 * v0.2.6 did `host.innerHTML = md.render(raw)` in one shot. For a 10,000-line
 * file that's about a megabyte of HTML resolving into 32,000 nodes with no
 * chance to paint in between, and the window is frozen for the duration.
 *
 * Here the document is parsed once (fast — it's the DOM construction that
 * costs), then rendered chunk by chunk with a time budget, so the first screen
 * appears almost immediately and the rest streams in underneath. The job is
 * cancellable, because a reload or a tab close can land mid-stream.
 */
async function renderInto(file, raw, { restoreScroll = null, anchor = null, trustBlock = true } = {}) {
  cancelRender(file);
  const job = { cancelled: false };
  file.job = job;
  /* A fresh restore gets a fresh lock: whatever the reader did in the previous
     document has no bearing on this one. */
  if (anchor) file.anchorLocked = false;
  let anchored = false;

  let doc;
  try {
    doc = parseDocument(raw, file.path);
  } catch (error) {
    file.job = null;
    fillPaneWithError(file, `This file couldn't be parsed: ${error}`);
    return;
  }

  file.raw = raw;
  file.headings = doc.headings;
  file.words = doc.words;
  file.error = false;

  const isActive = files.get(activeKey) === file;
  file.bodyEl.replaceChildren();

  // A tail marker, so a long document reads as "still arriving" rather than
  // "finished and oddly short".
  let pending = null;
  if (doc.chunks.length > 1) {
    pending = document.createElement("p");
    pending.className = "pane-pending";
    pending.textContent = "Rendering the rest of this document…";
    file.bodyEl.appendChild(pending);
  }

  const cursor = { headingCursor: 0 };
  let budgetStart = performance.now();

  for (let i = 0; i < doc.chunks.length; i++) {
    if (job.cancelled) return;

    const holder = document.createElement("div");
    holder.innerHTML = renderChunk(doc, i);
    enhance(holder, doc, cursor);

    const frag = document.createDocumentFragment();
    while (holder.firstChild) frag.appendChild(holder.firstChild);
    if (pending) file.bodyEl.insertBefore(frag, pending);
    else file.bodyEl.appendChild(frag);

    if (i === 0) {
      // The outline, word count and scroll position are all known from the
      // parse, so the chrome can be correct before the body finishes.
      if (isActive) {
        buildOutline(file);
        updateChrome();
      }
      if (restoreScroll) file.paneEl.scrollTop = restoreScroll;
    }

    /* The target block may be in any chunk, so try after each one — but only
       the element rungs. Falling back to a ratio here would measure a document
       that is still growing and scroll somewhere visibly wrong before the real
       target arrived. */
    if (anchor && !file.anchorLocked) {
      const used = applyAnchor(file, anchor, { trustBlock, allowRatio: false });
      if (used) anchored = true;
    }

    if (performance.now() - budgetStart >= FRAME_BUDGET_MS && i < doc.chunks.length - 1) {
      await nextFrame();
      budgetStart = performance.now();
    }
  }

  if (job.cancelled) return;
  pending?.remove();
  file.rendered = true;
  file.loaded = true;
  file.job = null;
  if (restoreScroll) file.paneEl.scrollTop = restoreScroll;

  /* Now the whole document exists, so the ratio rung is meaningful and the
     element rungs can be corrected against final layout. */
  if (anchor && !file.anchorLocked) {
    if (applyAnchor(file, anchor, { trustBlock, allowRatio: !anchored })) anchored = true;
    if (anchored) settleAnchor(file, anchor, trustBlock);
  }

  if (files.get(activeKey) === file) {
    buildOutline(file);
    attachOutlineObserver(file);
    updateChrome();
    syncProgress();
    if (finder.query) runFind(el.findInput.value);
  }

  // Colour arrives last and never blocks reading. `shouldStop` lets a reload
  // or close abandon it mid-flight.
  highlightPending(file.bodyEl, { shouldStop: () => job.cancelled })
    .catch(() => {})
    .then(() => {
      /* Highlighting replaces the innerHTML of every code block it colours,
         which detaches any <mark> inside one: the counter kept its total while
         the highlights silently vanished and Enter stopped moving. Re-run the
         search over the finished DOM, holding the reader on the match they were
         already on. */
      if (job.cancelled || finder.root !== file.bodyEl || !finder.query) return;
      if (files.get(activeKey) !== file) return;
      runFind(el.findInput.value, { keepPosition: true });
    });
}

/** Re-render a tab whose DOM was evicted. No disk read: we kept the source. */
function rehydrate(file) {
  file.paneEl.classList.add("rehydrated");
  /* The anchor is better than the pixel offset even within one session: the
     window may have been resized or the zoom changed while this tab sat
     evicted. The offset stays as the fallback for a tab that was never
     scrolled. */
  const options = file.anchor
    ? { anchor: file.anchor, trustBlock: true }
    : { restoreScroll: file.scrollTop };
  renderInto(file, file.raw, options).finally(() => {
    requestAnimationFrame(() => file.paneEl.classList.remove("rehydrated"));
  });
}

function fillPaneWithError(file, message) {
  cancelRender(file);
  const box = document.createElement("div");
  box.className = "load-error";
  const title = document.createElement("h2");
  title.textContent = "Can’t open this file";
  const detail = document.createElement("p");
  detail.textContent = message;
  const hint = document.createElement("p");
  hint.className = "load-error-hint";
  hint.textContent = "It may have been moved, renamed, or deleted since it was opened.";
  box.append(title, detail, hint);
  file.bodyEl.replaceChildren(box);
  file.headings = [];
  file.words = 0;
  file.error = true;
  file.rendered = true;
  file.raw = null;
}

/** Build the tab + pane shell for a new file. Shared by disk-backed and
 *  in-memory (browser preview) opens. */
function createFileEntry(path, key) {
  const tabEl = createTab(path, key);
  const paneEl = document.createElement("div");
  paneEl.className = "pane";
  paneEl.tabIndex = -1;
  const bodyEl = document.createElement("article");
  bodyEl.className = "md-body";
  paneEl.appendChild(bodyEl);
  paneEl.addEventListener(
    "scroll",
    () => {
      if (activeKey !== key) return;
      requestAnimationFrame(syncProgress);
      queueAnchorCapture(key);
    },
    { passive: true },
  );

  /* Real input, not scroll events: a restore sets scrollTop itself, so using
     "did the pane scroll" to mean "the reader moved" would have every restore
     cancel its own follow-up corrections. */
  for (const type of ["wheel", "keydown", "mousedown", "touchstart"]) {
    paneEl.addEventListener(
      type,
      () => {
        const file = files.get(key);
        if (file) file.anchorLocked = true;
      },
      { passive: true },
    );
  }

  /** @type {OpenFile} */
  return {
    path, tabEl, paneEl, bodyEl,
    headings: [], words: 0, mtime: 0, error: false, virtual: false, loaded: false,
    raw: null, rendered: false, job: null, scrollTop: 0, watching: false, observer: null,
    anchor: null, restoreAnchor: null, anchorLocked: false,
  };
}

function mountFile(file, key, { activate = true } = {}) {
  el.tabbar.appendChild(file.tabEl);
  el.panes.appendChild(file.paneEl);
  files.set(key, file);
  startWatching(file);
  updateChrome();
  if (activate) setActive(key);
  else touchRecent(key);
  queueSessionSave();
}

/* ------------------------------------------------------- lazy hydration */

/** Placeholder for a restored tab that hasn't been read from disk yet. */
function markPending(file, label) {
  const note = document.createElement("p");
  note.className = "pane-pending";
  note.textContent = label;
  file.bodyEl.replaceChildren(note);
}

/**
 * Read and render a tab that was restored as an empty shell. No-op for tabs
 * that already hold content, so it's safe to call on every activation.
 */
async function hydrate(key) {
  const file = files.get(key);
  if (!file || file.loaded || file.virtual || !IS_TAURI) return;
  file.loaded = true; // claim it now so a fast double-activate can't double-read
  /* Taken once. If this tab is later evicted and rebuilt, it restores from the
     live `anchor` instead — re-applying the startup one would drag the reader
     back to where they were yesterday. */
  const anchor = file.restoreAnchor;
  file.restoreAnchor = null;
  try {
    const result = await invoke("read_markdown_file", { path: file.path });
    file.mtime = result.mtime;
    /* The whole basis for trusting the exact block: same mtime means the token
       stream is byte-identical, so block 14 is still block 14. A changed file
       drops straight to the heading and ratio rungs. */
    await renderInto(file, result.content, {
      anchor,
      trustBlock: Boolean(anchor) && anchor.m > 0 && anchor.m === result.mtime,
    });
  } catch (error) {
    fillPaneWithError(file, String(error));
    if (key === activeKey) {
      buildOutline(file);
      updateChrome();
    }
  }
}

async function openMarkdownFile(path) {
  const key = normalizeKey(path);
  if (files.has(key)) {
    setActive(key);
    return;
  }
  // Second guard, for the gap between this check and the read completing.
  if (opening.has(key)) return;
  opening.add(key);

  try {
    const file = createFileEntry(path, key);

    if (!IS_TAURI) {
      fillPaneWithError(file, "Reading files from disk needs the desktop build.");
      file.loaded = true;
      mountFile(file, key);
      return;
    }

    try {
      const result = await invoke("read_markdown_file", { path });
      if (files.has(key)) return; // opened by another path while we waited
      file.mtime = result.mtime;
      file.loaded = true;
      mountFile(file, key);
      await renderInto(file, result.content);
    } catch (error) {
      fillPaneWithError(file, String(error));
      file.loaded = true;
      if (!files.has(key)) mountFile(file, key);
    }
  } finally {
    opening.delete(key);
  }
}

/** Open text we already hold, with no path behind it. Browser preview only:
 *  the File API hands us contents but never a real filesystem path. */
function openInMemoryFile(name, text) {
  const key = `preview::${normalizeKey(name)}`;
  const existing = files.get(key);
  if (existing) {
    setActive(key);
    renderInto(existing, text);
    return;
  }
  const file = createFileEntry(name, key);
  file.virtual = true;
  file.loaded = true;
  mountFile(file, key);
  renderInto(file, text);
}

/** Accept a `File` from a drop or the fallback picker. */
async function acceptBrowserFile(handle) {
  if (!isMarkdownPath(handle.name)) {
    toast("Only .md and .markdown files can be opened");
    return;
  }
  try {
    openInMemoryFile(handle.name, await handle.text());
  } catch {
    toast(`Couldn’t read ${handle.name}`);
  }
}

async function reloadFile(key, { announce = false } = {}) {
  const file = files.get(key);
  if (!file) return;
  if (!IS_TAURI || file.virtual) {
    if (announce) toast("Nothing to reload — this file isn’t backed by disk");
    return;
  }

  const offset = file.rendered ? file.paneEl.scrollTop : file.scrollTop;
  const wasSearching = finder.root === file.bodyEl && finder.query;
  if (wasSearching) finder.clear();

  try {
    const result = await invoke("read_markdown_file", { path: file.path });
    file.mtime = result.mtime;

    // A tab whose DOM is currently evicted doesn't need re-rendering now — just
    // update the source it will be rebuilt from when it's next activated. We
    // deliberately don't re-parse for a fresh outline and word count either:
    // nothing is displaying them, and a full parse of a large document on the
    // main thread is exactly the kind of invisible stall this release removes.
    if (!file.rendered && key !== activeKey) {
      file.raw = result.content;
      file.scrollTop = offset;
    } else {
      await renderInto(file, result.content, { restoreScroll: offset });
    }
  } catch (error) {
    fillPaneWithError(file, String(error));
  }

  file.loaded = true;
  if (key === activeKey) {
    buildOutline(file);
    updateChrome();
    syncProgress();
    // v0.2.6 left the match counter showing a stale total over a document that
    // no longer had any highlights in it.
    if (wasSearching) runFind(el.findInput.value);
  }
  if (announce) toast(`Reloaded ${fileName(file.path)}`);
}

/* --------------------------------------------------- watch for disk changes */

/* Rust owns this now. v0.2.6 ran `setInterval(…, 1800)` in the WebView, which
   woke the renderer and crossed the IPC boundary about fifty times a minute
   whether or not anything had changed — and only ever stat'd the active tab,
   so a background tab could sit stale indefinitely. The backend watches every
   open file's directory and pushes an event only when something really moves. */

function startWatching(file) {
  if (!IS_TAURI || file.virtual || file.watching) return;
  file.watching = true;
  invoke("watch_file", { path: file.path }).catch(() => {
    file.watching = false;
  });
}

function stopWatching(file) {
  if (!IS_TAURI || !file.watching) return;
  file.watching = false;
  invoke("unwatch_file", { path: file.path }).catch(() => {});
}

/* One belt-and-braces check on focus. OS change notifications are not
   universal — network shares, some cloud-sync folders and virtualised drives
   either don't emit them or emit them unreliably. Coming back to the window is
   the moment you'd notice stale content, so verify the tab you're looking at
   then. One stat call, only for the visible tab, only when focus returns. */
if (IS_TAURI) {
  window.addEventListener("focus", async () => {
    if (!activeKey) return;
    const file = files.get(activeKey);
    if (!file || file.virtual || file.error || !file.loaded) return;
    try {
      const mtime = await invoke("file_mtime", { path: file.path });
      if (mtime && mtime !== file.mtime) await reloadFile(activeKey, { announce: true });
    } catch {
      /* file vanished; leave the current render in place */
    }
  });
}

/* A power cut can't be hooked, which is why capture runs on a debounce while
   you read rather than at exit. These two just narrow the window further for
   the ordinary cases: alt-tabbing away, minimising, or closing the window. */
for (const [target, event] of [
  [window, "blur"],
  [window, "pagehide"],
  [document, "visibilitychange"],
]) {
  target.addEventListener(event, () => {
    if (event === "visibilitychange" && document.visibilityState !== "hidden") return;
    clearTimeout(anchorTimer);
    captureAnchor(activeKey ? files.get(activeKey) : null);
    clearTimeout(sessionTimer);
    saveSession();
  });
}

/* ------------------------------------------------------------ interactions */

el.panes.addEventListener("click", async (event) => {
  const copyBtn = event.target.closest(".copy-btn");
  if (copyBtn) {
    const source = copyBtn.closest(".code-block")?.dataset.source ?? "";
    try {
      await navigator.clipboard.writeText(source);
      copyBtn.classList.add("copied");
      copyBtn.querySelector("span").textContent = "Copied";
      setTimeout(() => {
        copyBtn.classList.remove("copied");
        copyBtn.querySelector("span").textContent = "Copy";
      }, 1500);
    } catch {
      toast("Couldn’t reach the clipboard");
    }
    return;
  }

  const link = event.target.closest("a[href]");
  if (!link) return;
  event.preventDefault();
  await followLink(link);
});

/**
 * Route a link by kind. Without this, clicking any http link navigated the
 * whole WebView away from the app — with no back button, that left the window
 * showing a website until it was restarted.
 */
async function followLink(link) {
  const href = link.getAttribute("href") || "";
  const type = link.dataset.linkType;
  const file = activeKey ? files.get(activeKey) : null;

  if (type === "anchor") {
    const target = headingNode(file?.paneEl, href.slice(1));
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
    else toast("No heading matches that link");
    return;
  }

  if (type === "external") {
    try {
      if (IS_TAURI) await openUrl(href);
      else window.open(href, "_blank", "noopener,noreferrer");
    } catch {
      toast("Couldn’t open that link");
    }
    return;
  }

  if (!file) return;
  if (!IS_TAURI || file.virtual) {
    toast("Local file links need the desktop build");
    return;
  }
  const resolved = resolveRelative(file.path, href);
  if (!resolved) return;

  if (type === "markdown" || isMarkdownPath(resolved)) {
    await openMarkdownFile(resolved);
    const hash = href.split("#")[1];
    if (hash) {
      // The target document may still be streaming; give it a couple of frames
      // and try again before giving up.
      const target = files.get(normalizeKey(resolved));
      for (let attempt = 0; attempt < 4 && target; attempt++) {
        await nextFrame();
        const node = headingNode(target.paneEl, hash);
        if (node) {
          node.scrollIntoView({ block: "start", inline: "nearest" });
          break;
        }
      }
    }
    return;
  }

  // Non-markdown local targets get shown in Explorer rather than launched:
  // handing an arbitrary path to the shell from inside a rendered document is
  // a bigger blast radius than this app needs.
  try {
    await revealItemInDir(resolved);
  } catch {
    toast("Couldn’t show that file in Explorer");
  }
}

el.outlineList.addEventListener("click", (event) => {
  const item = event.target.closest(".outline-item");
  if (!item) return;
  event.preventDefault();
  const file = activeKey ? files.get(activeKey) : null;
  headingNode(file?.paneEl, item.dataset.slug)?.scrollIntoView({
    behavior: "smooth",
    block: "start",
    inline: "nearest",
  });
});

el.statusPath.addEventListener("click", async () => {
  const file = activeKey ? files.get(activeKey) : null;
  if (!file) return;
  if (!IS_TAURI || file.virtual) return;
  try {
    await revealItemInDir(file.path);
  } catch {
    toast("Couldn’t open File Explorer");
  }
});

el.outlineToggle.addEventListener("click", () => {
  prefs.outline = !prefs.outline;
  savePrefs();
  updateChrome();
  syncProgress();
});

el.themeBtn.addEventListener("click", () => {
  prefs.theme = THEMES[(THEMES.indexOf(prefs.theme) + 1) % THEMES.length];
  savePrefs();
  applyTheme();
  toast(`Theme: ${prefs.theme}`);
});

async function pickFiles() {
  // Outside Tauri the dialog plugin has no backend to talk to, so the native
  // picker is swapped for a plain <input type="file">.
  if (!IS_TAURI) {
    el.filePicker.value = "";
    el.filePicker.click();
    return;
  }

  try {
    const selected = await openDialog({
      multiple: true,
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd"] }],
    });
    if (!selected) return;
    for (const path of Array.isArray(selected) ? selected : [selected]) {
      await openMarkdownFile(path);
    }
  } catch (error) {
    toast(`Couldn’t open the file picker: ${error}`);
  }
}

el.openBtn.addEventListener("click", pickFiles);
el.openBtnEmpty.addEventListener("click", pickFiles);

el.filePicker.addEventListener("change", async () => {
  for (const handle of el.filePicker.files) await acceptBrowserFile(handle);
});

/* ------------------------------------------------------------------- find */

/** The query the finder last actually ran, which is not always the one in the
 *  box: the input is debounced, and a re-run can be triggered by a re-render. */
let lastQuery = null;

/**
 * @param {string} query
 * @param {{keepPosition?: boolean}} [options]  hold the reader on the match
 *        they were on, for a re-run they didn't ask for
 */
function runFind(query, { keepPosition = false } = {}) {
  const file = activeKey ? files.get(activeKey) : null;
  const previous = keepPosition ? finder.index : 0;
  const { total, shown, current, truncated } = finder.search(file?.bodyEl ?? null, query, {
    caseSensitive: prefs.findCase,
    wholeWord: prefs.findWord,
    select: previous < 0 ? 0 : previous,
    scroll: !keepPosition,
  });

  /* The input handler's "same query, skip it" check compares against what the
     finder actually ran, and this is the only place that runs it. Tracking it
     at the keystroke instead meant closing the bar and retyping the same word
     left highlights that didn't match the box. */
  lastQuery = query;

  if (!query) el.findCount.textContent = "";
  else if (!total) el.findCount.textContent = "No results";
  else el.findCount.textContent = countLabel(current || 1, shown, total, truncated);

  el.findBar.classList.toggle("no-results", Boolean(query) && total === 0);
  el.findBar.classList.toggle("truncated", Boolean(truncated));
  el.findCount.title = truncated
    ? `${total} matches found; the first ${shown} are highlighted. Narrow the search to see the rest.`
    : "";
}

/* `shown` counts matches, not <mark> elements. A match that crosses inline
   markup is several marks, so reporting mark count here would inflate the
   total the moment a phrase spanned a bold word. */
function countLabel(position, shown, total, truncated) {
  return truncated ? `${position} of ${shown}+ (${total} total)` : `${position} of ${shown}`;
}

function stepFind(delta) {
  const position = finder.step(delta);
  if (!position) return;
  el.findCount.textContent = countLabel(position, finder.shown, finder.total, finder.truncated);
}

function applyFindToggles() {
  el.findCase.setAttribute("aria-pressed", String(Boolean(prefs.findCase)));
  el.findWord.setAttribute("aria-pressed", String(Boolean(prefs.findWord)));
}

function toggleFindOption(key) {
  prefs[key] = !prefs[key];
  savePrefs();
  applyFindToggles();
  runFind(el.findInput.value);
  el.findInput.focus({ preventScroll: true });
}

function openFind() {
  if (!activeKey) return;
  el.findBar.hidden = false;
  // `preventScroll` is the fix for the third screenshot. Focusing an element
  // the browser considers off-screen scrolls every scrollable ancestor to
  // reveal it — which, when the shell was wider than the window, dragged the
  // entire app sideways the instant Ctrl+F was pressed.
  el.findInput.focus({ preventScroll: true });
  el.findInput.select();
  // Re-running on open means the highlights match whatever tab is now active,
  // not the one the query was last typed against.
  if (el.findInput.value) runFind(el.findInput.value);
}

function closeFind() {
  el.findBar.hidden = true;
  finder.clear();
  el.findCount.textContent = "";
  el.findCount.title = "";
  el.findBar.classList.remove("no-results", "truncated");
  if (activeKey) files.get(activeKey)?.paneEl.focus({ preventScroll: true });
}

/* 120ms was short enough that typing a three-letter word ran three full
   searches, each of which had to tear down the previous one first. */
const FIND_DEBOUNCE_MS = 200;
let findDebounce;

el.findInput.addEventListener("input", () => {
  clearTimeout(findDebounce);
  findDebounce = setTimeout(() => {
    const query = el.findInput.value;
    if (query === lastQuery) return;
    runFind(query);
  }, FIND_DEBOUNCE_MS);
});

el.findInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    // Enter shouldn't have to wait out the debounce.
    if (el.findInput.value !== lastQuery) {
      clearTimeout(findDebounce);
      runFind(el.findInput.value);
      return;
    }
    stepFind(event.shiftKey ? -1 : 1);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeFind();
  } else if (event.altKey && event.key.toLowerCase() === "c") {
    event.preventDefault();
    toggleFindOption("findCase");
  } else if (event.altKey && event.key.toLowerCase() === "w") {
    event.preventDefault();
    toggleFindOption("findWord");
  }
});

el.findCase.addEventListener("click", () => toggleFindOption("findCase"));
el.findWord.addEventListener("click", () => toggleFindOption("findWord"));
el.findBtn.addEventListener("click", openFind);
el.widthBtn.addEventListener("click", cycleWidth);

document.getElementById("find-prev").addEventListener("click", () => stepFind(-1));
document.getElementById("find-next").addEventListener("click", () => stepFind(1));
document.getElementById("find-close").addEventListener("click", closeFind);

/* -------------------------------------------------------------- shortcuts */

function setZoom(value) {
  prefs.zoom = Math.min(2, Math.max(0.7, Math.round(value * 100) / 100));
  savePrefs();
  applyZoom();
  // Zoom reflows the document; hold the reader's paragraph across it.
  reapplyAfterReflow();
  toast(`Zoom ${Math.round(prefs.zoom * 100)}%`);
}

window.addEventListener("keydown", (event) => {
  const mod = event.ctrlKey || event.metaKey;

  if (event.key === "Escape" && !el.findBar.hidden) {
    closeFind();
    return;
  }
  if (event.key === "F5") {
    event.preventDefault();
    if (activeKey) reloadFile(activeKey, { announce: true });
    return;
  }
  if (event.key === "F3") {
    event.preventDefault();
    if (el.findBar.hidden) openFind();
    stepFind(event.shiftKey ? -1 : 1);
    return;
  }
  if (!mod) return;

  const key = event.key.toLowerCase();

  // Ctrl+Shift+W must be checked before plain Ctrl+W, or the width cycle would
  // close the tab instead.
  if (event.shiftKey && key === "w") {
    event.preventDefault();
    cycleWidth();
    return;
  }

  // Ctrl+Shift+R, before plain Ctrl+R for the same reason. Doubles as the
  // escape hatch: turning it off wipes the stored session too.
  if (event.shiftKey && key === "r") {
    event.preventDefault();
    prefs.restoreSession = !prefs.restoreSession;
    savePrefs();
    if (prefs.restoreSession) saveSession();
    else clearSession();
    toast(prefs.restoreSession ? "Reopen tabs on startup: on" : "Reopen tabs on startup: off");
    return;
  }

  if (event.key === "Tab") {
    event.preventDefault();
    cycleTab(event.shiftKey ? -1 : 1);
  } else if (key === "o") {
    event.preventDefault();
    pickFiles();
  } else if (key === "w") {
    event.preventDefault();
    if (activeKey) closeTab(activeKey);
  } else if (key === "f") {
    event.preventDefault();
    openFind();
  } else if (key === "b" || key === "\\") {
    event.preventDefault();
    el.outlineToggle.click();
  } else if (key === "r") {
    event.preventDefault();
    if (activeKey) reloadFile(activeKey, { announce: true });
  } else if (key === "=" || key === "+" || event.code === "NumpadAdd") {
    event.preventDefault();
    setZoom(prefs.zoom + 0.1);
  } else if (key === "-" || key === "_" || event.code === "NumpadSubtract") {
    event.preventDefault();
    setZoom(prefs.zoom - 0.1);
  } else if (key === "0" || event.code === "Digit0" || event.code === "Numpad0") {
    // `event.key` is not "0" on every layout, and never is on the numpad when
    // NumLock is off — so check the physical key too.
    event.preventDefault();
    setZoom(1);
  } else if (/^[1-9]$/.test(key)) {
    event.preventDefault();
    const order = [...files.keys()];
    const target = key === "9" ? order[order.length - 1] : order[Number(key) - 1];
    if (target) setActive(target, { focusTab: true });
  }
});

/* -------------------------------------------------------------- drag & drop */

if (IS_TAURI) {
  // Tauri swallows the DOM drag events when `dragDropEnabled` is on and hands
  // us real filesystem paths through this channel instead.
  getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (payload.type === "over" || payload.type === "enter") {
        el.dropOverlay.classList.add("visible");
        return;
      }
      el.dropOverlay.classList.remove("visible");
      if (payload.type !== "drop") return;

      const accepted = payload.paths.filter(isMarkdownPath);
      if (accepted.length === 0) {
        toast("Only .md and .markdown files can be opened");
        return;
      }
      (async () => {
        for (const path of accepted) await openMarkdownFile(path);
      })();
    })
    .catch(() => toast("Drag and drop is unavailable"));
} else {
  let dragDepth = 0;
  window.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    el.dropOverlay.classList.add("visible");
  });
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dropOverlay.classList.remove("visible");
  });
  window.addEventListener("drop", async (event) => {
    event.preventDefault();
    dragDepth = 0;
    el.dropOverlay.classList.remove("visible");
    for (const handle of event.dataTransfer?.files ?? []) await acceptBrowserFile(handle);
  });
}

/* ------------------------------------------------------------------ startup */

// Chrome first, and never behind a Tauri call: the window has to be usable
// even if every backend hookup below fails.
applyTheme();
applyZoom();
applyWidth();
applyFindToggles();
updateChrome();

if (IS_TAURI) {
  // Files handed over by Rust while the app is already running.
  listen("open-file", (event) => openMarkdownFile(event.payload)).catch(() => {});

  // Disk changes, pushed by the Rust watcher.
  listen("file-changed", (event) => {
    const { path, mtime } = event.payload ?? {};
    if (!path) return;
    const key = normalizeKey(path);
    const file = files.get(key);
    if (!file || file.virtual || !file.loaded || file.error) return;
    if (mtime && mtime === file.mtime) return;
    reloadFile(key, { announce: key === activeKey });
  }).catch(() => {});

  // Order matters here. Last run's tabs go back first, then the launch files
  // are opened on top — so a file double-clicked in Explorer ends up in front
  // rather than buried behind whatever restore mounted after it. If a launch
  // file is already part of the session, openMarkdownFile's de-dupe just
  // activates the existing tab.
  (async () => {
    try {
      await restoreSession();
    } catch {
      // A bad session must never cost you a usable window; drop it and move on.
      clearSession();
    }
    try {
      const paths = await invoke("take_launch_files");
      for (const path of paths ?? []) await openMarkdownFile(path);
    } catch {
      /* no files on the command line */
    }
  })();
} else {
  console.info(
    "MD Viewer: running outside Tauri. Rendering, theming, outline, find and " +
      "zoom all work; file watching and Explorer integration do not.",
  );
  setTimeout(() => toast("Browser preview — drop a file or use Ctrl+O"), 400);
}