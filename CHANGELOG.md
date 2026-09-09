# Changelog

> **Note on version numbers:** Windows and Linux are currently packaged and
> versioned independently. Entries below are numbered against the Windows
> release line unless a section says otherwise; the Linux `.deb` has its own
> line starting at 0.2.6 and hasn't picked up the fixes below yet.

## 0.4.0

Two things a reader notices, both fixed. Find now searches the document you can
see instead of the DOM it happens to be built from, and closing the app no
longer forgets where you were reading.

No visual changes, no new keys, no new dependencies.

---

### Find searched the DOM, not the document

Every version up to 0.3.0 matched inside one text node at a time. That sounds
like an implementation detail and isn't: it means the string being searched was
never the string on screen. Four separate complaints turned out to be the same
bug wearing different hats.

**Phrases broke on inline markup.** `the **bold** word` renders as one line of
prose but is three text nodes. Searching `the bold word` matched nothing —
neither did any phrase crossing a link, an emphasis, or inline code. Inside a
syntax-highlighted code block it was worse: highlight.js wraps every token in
its own `<span>`, so a fence is shredded into dozens of nodes and almost any
multi-token query silently failed against text plainly visible in the pane.

**Phrases broke on source line wrapping.** Markdown joins wrapped lines when it
renders, but the newline stays in the text node. A paragraph written as

```md
left side
right side
```

reads as one line and searching `side right` found nothing, because the
document held `side\nright` and the query held `side right`.

**Interface chrome was searchable.** Every fence carries a Copy button and a
language label — `text` when the fence has none — and every heading a `#`
anchor. All three are text in the DOM, so `copy` hit every code block in the
file, `text` hit every unlabelled one, and `#` hit every heading. Real matches
were buried in furniture.

**Highlighting destroyed live highlights.** `highlightPending()` runs after the
render and replaces the `innerHTML` of each code block it colours. Any `<mark>`
inside one was detached along with it. If you searched while colour was still
arriving — normal on a large document — the counter kept reporting its total
while the highlights vanished from code blocks and <kbd>Enter</kbd> stopped
moving, because it was stepping through nodes no longer in the document.

**Fixed by** rewriting the search to work on a flattened, whitespace-normalised
projection of the pane, with a per-character map back into the DOM.

- Runs of whitespace — including newlines and NBSP — collapse to one space, on
  both sides, so a typed space matches a wrapped source line.
- A match is wrapped through the map: one `<mark>` per text node it crosses.
  Splitting is applied back to front within each node, so an earlier offset is
  never invalidated by a later edit.
- Block elements contribute a newline to the projection, so a phrase still
  cannot match across two paragraphs or two table cells.
- Chrome subtrees (`.code-block-header`, `.copy-btn`, `.code-lang`,
  `.heading-anchor`, `.callout-glyph`, and our own placeholder and error notes)
  are pruned by the tree walker, taking their labels with them.
- The search re-runs once highlighting finishes, holding the reader on the match
  they were already on rather than snapping back to the first.

Also in find:

- A match inside a collapsed `<details>` opens it before scrolling. Previously
  it was counted and marked, but `scrollIntoView` on a hidden element does
  nothing, so stepping appeared to stall.
- Counts report matches, not `<mark>` elements. A phrase spanning a bold word is
  one match, not three.
- Closing the bar and retyping the same query re-runs it. The "same query, skip
  it" check was tracked at the keystroke rather than at the search, so after a
  round trip the highlights could disagree with the box.

`clear()` still restores the DOM byte-identically, split matches included, and
the 2,000-mark ceiling and single-`normalize()`-per-parent batching from 0.3.0
are unchanged.

---

### Reading position is restored

Reopening the app put every tab back and every tab at the top. The tab list was
being persisted; the scroll position wasn't, and the comment in the code said
why — a pixel offset is meaningless once the layout it was measured under
changes. Zoom, width mode, and images reflowing after load all invalidate it, so
it had been deliberately dropped rather than shipped broken.

The answer is to stop storing a measurement. `enhance()` now stamps a
`data-block` index on every block element as it walks, nested ones included. The
token stream is deterministic — the same file text always produces the same
blocks in the same order — so "the 14th block" survives everything a pixel
offset didn't, and restoring means finding that element and scrolling to it,
computed against whatever the layout happens to be *now*.

What gets stored per tab is a block index, how far into that block you were, the
nearest heading's slug, a document-wide ratio, and the file's mtime. On reopen:

| Rung | When it's used | Precision |
|---|---|---|
| Block index | mtime matches — the file is byte-identical | The paragraph you were on, at any width, zoom, DPI, or after a reboot |
| Heading slug | File was edited; that block may mean something else now | The section you were in |
| Ratio | No surviving heading either | The right part of the document |
| Top | Nothing recognisable | Exactly what 0.3.0 did |

Details that had to be right:

- **Streaming.** The render appends chunk by chunk under a frame budget, so the
  target block may not exist at first paint. The anchor is retried after each
  chunk, using the element rungs only — falling back to a ratio mid-stream would
  measure a document that is still growing and scroll somewhere visibly wrong.
  The ratio rung is only reachable once the whole document is in.
- **Lazy tabs.** Restored tabs are empty shells that read from disk when first
  activated, so the anchor is consumed in `hydrate()` per tab, not once at
  startup. Background tabs restore when you click them. It's taken once: a tab
  that is later evicted and rebuilt restores from its live position instead.
- **Live reload.** The in-memory scroll path used when a file changes on disk is
  untouched, and the persisted anchor never applies to it. Nothing gets yanked
  backwards after a reload.
- **Late reflow.** A lazy image above the target sizing itself pushes the target
  down, so the anchor re-applies a few times after first paint. Each re-apply is
  abandoned the moment the reader does anything — keyed on real input (wheel,
  key, mouse, touch), not on scroll events, which a restore fires itself.
- **Power loss.** There is no exit hook to rely on, so capture runs on a 250ms
  debounce while you read, plus on blur, `pagehide` and visibility change. A
  hard power-off or a killed process costs about a second of reading.
- **Storage is untrusted.** The session payload moves to `v: 2`, adding an
  `anchors` map; a v1 payload from an older install still loads, just without
  positions. Every field is validated independently, so a partially corrupt
  anchor degrades down the ladder instead of being believed, and one with
  nothing left to aim at is dropped rather than kept as a position of "top".

Scrolling back to the top of a file clears its anchor, so a document you
finished with opens at the top next time rather than at the end.

Turning off reopen-on-startup (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>)
still wipes the stored session, positions included.

---

### Internals

- New `src/lib/anchor.js` holds the two pieces worth testing in isolation: the
  binary search that decides which block you were on, and the validator for
  stored anchors. Both are pure — the search takes a measure function rather
  than reading the DOM — so they're covered without a layout engine, which jsdom
  doesn't have.
- The block search is a binary search on purpose. Each probe is a forced layout,
  and a scan would cost one per block every time the reader stops scrolling. A
  test asserts it stays under 16 probes on a 4,096-block document.
- Test suite is 75 checks, up from 52. The 23 new ones cover each find bug
  above, block-index stability between the streamed and one-shot render paths,
  and the anchor validator against corrupt input.

### Not done

- **Sub-paragraph precision.** You land at the top of the paragraph you were in,
  not the exact word. Closing that gap needs character-offset anchoring
  (EPUB-style); a paragraph is rarely taller than a screen, so it isn't worth
  the complexity yet.
- **Restoring into a file that changed.** Unfixable in principle rather than
  unfixed: a bookmark into a rewritten page has no correct answer. It degrades
  down the ladder above.
- **Regex or fuzzy search.** Still a literal substring match, now over the right
  string.

### Verification

`npm test` (75 checks) and `npm run test:boot` pass against `npm run build`. The
Rust side is unchanged in this release and was **not compiled** during
development — run `npm run tauri:build` on Windows first. The Linux `.deb` line
is still at 0.2.6 and does not include anything above.

---

## 0.3.0

A correctness and performance release. Nothing about how the app looks or which
keys do what has changed; almost everything about how it behaves under load has.

---

### The layout bug

Three symptoms turned out to share one cause.

Text was being sliced mid-word flush against the right edge of the window with
no margin. Pressing <kbd>Ctrl</kbd>+<kbd>F</kbd> dragged the entire shell
sideways, cutting off tabs on the left and pushing the find bar's buttons off
the right. Both only happened here, never in VS Code's preview.

`body` declared `grid-template-rows` but no `grid-template-columns`, so it got
an implicit `auto` column sized from its items' intrinsic widths. Grid items
also default to `min-width: auto`, so nothing in the shell could shrink below
its own min-content size. One long line inside a `<pre>`, or a
`white-space: nowrap` table header, was enough to widen the whole window's
layout — invisibly, because the root clipped its overflow.

Everything followed from that:

- `.md-body` inherited the over-wide box, so prose laid out past the window.
  `overflow: hidden` clips at the **padding** box, not the content box, which is
  why the text ran right to the window edge with no gap instead of wrapping.
- `#find-bar` is positioned `right: 22px` against `#content`. With `#content`
  wider than the window, that lands off-screen.
- `openFind()` called `focus()` with no options, and focus scrolls every
  scrollable ancestor to reveal its target. `overflow: hidden` boxes are still
  scroll containers. So the shell scrolled sideways to chase the find bar.

Measured from the screenshots: ~264 CSS px of shell shift against ~257 px of
find-bar overhang.

**Fixed by**

- `grid-template-columns: minmax(0, 1fr)` on `body`, pinning the column to the
  viewport.
- `min-width: 0` on `#titlebar`, `#progress-track`, `#workspace`, `#statusbar`.
- `overflow: hidden` on `#workspace` and `#content`.
- `contain: inline-size` on `.pane` — the hard stop. The pane's width is decided
  by its parent and cannot be pushed out by anything inside it.
- `overflow: clip` instead of `hidden` on the root, so the shell has no scroll
  container at all and physically cannot move.
- `--measure` is `100%` rather than `none` in full-width mode, and
  `min(78ch, 100%)` / `min(118ch, 100%)` in the other two, so the text column's
  ceiling is a property of the text column.
- `scrollbar-gutter: stable` on `.pane`, for a constant right margin whether or
  not the scrollbar is showing.
- `focus({ preventScroll: true })` everywhere, and explicit `inline: "nearest"`
  on every `scrollIntoView`.
- A shell scroll-lock listener that snaps the root back if anything ever gets
  past all of the above.

Note on `overflow-wrap`: `break-word` breaks a long word visually but, per spec,
does **not** reduce the element's min-content width, so it could never have
fixed this. `anywhere` does both, and is now applied to links, inline code,
table cells, list items and paragraphs — the places unbreakable API names
actually appear — while prose keeps normal word-level wrapping.

---

### Large documents no longer freeze the window

`renderMarkdown()` did `innerHTML = md.render(raw)` in one shot: for a
10,000-line file that's about a megabyte of HTML resolving into ~32,000 nodes
with no chance to paint.

Documents are now parsed once into tokens (cheap), then their DOM is built chunk
by chunk against a 10 ms frame budget. Chunk boundaries only fall where block
nesting returns to zero, so a list or table is never sliced in half. The outline
and word count come from the token pass, so they are complete and correct before
the body finishes streaming.

| lines | 0.2.6 one-shot | 0.3.0 first paint | 0.3.0 complete | outline ready |
| ---: | ---: | ---: | ---: | ---: |
| 2,000 | 485 ms | 56 ms | 281 ms | 20 ms |
| 10,000 | 3,438 ms | 16 ms | 2,299 ms | 57 ms |
| 30,000 | 17,483 ms | 19 ms | 4,429 ms | 291 ms |

(jsdom; Chromium is far faster in absolute terms. Reproduce with `npm run bench`.)

Chunking turned out to be faster in total as well as to first paint — many small
`innerHTML` parses beat one enormous one.

---

### Find no longer stalls while you type

Two problems, both of which showed up as multi-second freezes in a 7,000-word
document.

`clear()` called `parentNode.normalize()` once per mark. `normalize()` walks
every child of that parent, so N marks under one paragraph cost O(N²) — and
`search()` calls `clear()` first, so every keystroke paid it. Marks are now
unwrapped in one pass and each touched parent is normalised exactly once:
**2,894 ms → 501 ms** at 2,000 marks.

There was also no ceiling on match count, so a one- or two-character query built
tens of thousands of elements synchronously. Matches are now capped at 2,000
highlighted hits while still being counted in full; the counter reads
`1 of 2000+ (6000 total)` so the real number is never hidden.

Also: the debounce went from 120 ms to 200 ms (three full searches per
three-letter word was overkill), <kbd>Enter</kbd> no longer waits out the
debounce, and re-typing the same query is a no-op.

---

### Syntax highlighting

19 grammars were bundled eagerly, and anything outside that list rendered as
plain text with no signal. Apex and SOQL — the two languages this viewer is
mostly used to read — were among the misses, because highlight.js has no Apex
grammar at all.

Now ~65 grammars and ~180 aliases, each a separate lazily loaded chunk fetched
the first time a document actually contains that fence. Apex comes from
`highlightjs-apex`; `soql`, `sosl`, `trigger` and `cls` route to it.
`vf`/`visualforce`/`aura` route to XML.

Highlighting also moved off the render path entirely. Code blocks are emitted as
escaped plain text and upgraded in batches once their grammar arrives, so a
document is readable before its colour lands, and a grammar that fails to load
costs colour but never content.

Entry bundle: 234 KB → 180 KB (88 → 72 KB gzipped), plus 69 grammar chunks.
The saving is smaller than the 80% first estimated — markdown-it dominates this
bundle, not highlight.js. The real win here is coverage.

---

### Memory

Every pane stayed in the document as `display: none`, so the renderer kept a
full box tree for every open tab. One 10,000-line document is ~32,000 nodes; six
open Epic documents was where the memory actually went.

Three tabs now keep their rendered DOM. Beyond that, the least recently used
tabs are evicted back to their source text and re-rendered on activation — no
disk read, scroll position preserved, and the chunked renderer means the rebuild
streams rather than blocks.

---

### File watching

`setInterval(…, 1800)` in the WebView woke the renderer and crossed the IPC
boundary roughly fifty times a minute whether or not anything had changed, and
only ever stat'd the active tab — background tabs could sit stale indefinitely.

Replaced with an OS watcher in Rust (`notify`). It watches each open file's
**directory** rather than the file itself, because a file watch dies the moment
an editor replaces the inode during an atomic save. Events are debounced 180 ms
to coalesce a save's create/rename/modify burst into one reload, and the
watcher thread blocks on `recv()` when idle, so a document just sitting there
being read costs zero wakeups. Every open tab is covered, not just the front one.

---

### Security

Two holes in the sanitizer, both reachable from any untrusted `.md` file.

- **Namespace bypass.** Tag names were compared against an uppercase set. HTML
  elements report `tagName` uppercased, but SVG and MathML elements report it in
  their original case, so `<svg><script>` and `<svg><style>` walked straight
  through. The CSP stopped the script from executing, but `style-src` allows
  `'unsafe-inline'` — which made `<svg><style>` a working CSS-injection
  primitive. Comparisons now use the lowercased local name, and
  `<foreignObject>` is dropped outright.
- **`style` attributes were never stripped.** Under a CSP that permits remote
  images, `style="background:url(https://…)"` is a working beacon, and
  `position:fixed;inset:0` can cover the entire UI. `style` is now stripped,
  along with `srcset`, `ping`, `background`, `dynsrc` and `lowsrc`.

---

### Correctness

- **Typographer disabled.** It was silently rewriting technical prose:
  `(c)`/`(r)`/`(tm)` into symbols, `...` into an ellipsis, `1--5` into an en
  dash, and straight quotes into curly ones. For documents about exact-match
  picklist comparisons, `'Electronic - Clearinghouse'` copied out of the viewer
  produced Apex that fails. A viewer's job is to show the file, not improve it.
- **Duplicate element IDs.** Every pane shares one document, so five tabs each
  containing `## Overview` produced five elements with `id="overview"`. Headings
  carry `data-slug` now and all lookups are pane-scoped.
- **`openMarkdownFile()` race.** The `files.has()` check happened before the
  `await`, so two rapid opens of the same path built two tabs. Guarded on both
  sides of the read.
- **Stale find state after a reload.** The counter kept showing a match total
  over a document that no longer had any highlights in it. Find is re-run after
  a reload, and cleared when its tab closes — which also fixes a leak where
  `finder.marks` pinned the whole detached pane in memory.
- **Multi-file launch.** `find_markdown_arg` returned only the first markdown
  file in argv, so selecting several files in Explorer opened one. Now returns
  all of them.
- **`isMarkdownPath("notes.md?v=2")`** returned false — the function stripped
  the hash but not the query — so query-suffixed links were revealed in Explorer
  instead of opened. Found by a test written for this release.
- **Scroll tracking.** The outline's active-heading logic ran a `querySelector`
  plus a `getBoundingClientRect` per heading on every scroll frame — ~50 forced
  layouts per frame on a typical document. Replaced with an
  `IntersectionObserver`. The progress bar still updates per frame but now reads
  two numbers off the scroll container and touches no selectors.

---

### Tests

26 → 52 unit tests, with a regression test for each issue above, plus a
`chunked and one-shot rendering agree` test asserting the streaming path
produces byte-identical HTML to the single-pass path.

The boot test now selects the entry bundle explicitly (the build is code-split,
so "first `.js` in `assets/`" picked an arbitrary grammar) and shims
`import.meta` so jsdom can evaluate it.

`npm run bench` reproduces the render and find numbers above.

---

### Note on the WebKit analysis

The earlier optimisation notes were written against WebKitGTK on Linux. The
compositing flags, process pooling and `WEBKIT_*` environment variables in that
analysis have no equivalent on Windows — this app runs on WebView2, which is
Chromium, and its ~200 MB is a process group (browser, GPU, network, renderer,
crashpad). The 80–120 MB target from those notes is not reachable on Windows by
tuning the engine. The background-tab work above is where the memory actually
was, and it is the change that matters.

Opening five files already produced one process group, not five —
`tauri-plugin-single-instance` was wired up correctly in 0.2.6.

---

## Linux 0.2.6 (`.deb`)

First packaged release for Debian/Ubuntu (`amd64`), built from the 0.2.6
codebase referenced above — predates the Windows-focused layout and
background-tab memory fixes in 0.3.0 further up this file. Runs on
WebKitGTK rather than WebView2; the WebKit-specific compositing notes
referenced above apply to this build, not the Windows one.

Package: `md-viewer_0.2.6_amd64.deb` · depends on `libwebkit2gtk-4.1-0`,
`libgtk-3-0` · installs to `/usr/bin/md-viewer` with a desktop entry and
hicolor icons at 32/128/256px.
