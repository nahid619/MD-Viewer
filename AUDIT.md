# Audit — MD Viewer 0.1.0 → 0.2.0

A review of the shipped code, the bugs it turned up, and what changed.
Everything below is a real defect found by reading or testing the code, not a
style preference. Where I chose *not* to do something, that's listed too.

**Verification status:** the frontend is covered by 23 tests (`npm test`) and
`npm run build` passes. The Rust side was reviewed but **not compiled here** —
this container has no Windows/MSVC toolchain, so `npm run tauri:build` is
still the first thing you should run.

---

## Bugs

### 1. Clicking any web link broke the app  — *critical*

Rendered links went nowhere useful: a click on `[docs](https://example.com)`
navigated the entire WebView to that site. There's no address bar, no back
button, and no reload — the window just became a browser stuck on one page
until you killed and relaunched the app.

**Fixed:** every link click is intercepted and routed by kind. Web links open
in your normal browser (`tauri-plugin-opener`), `#anchors` scroll within the
document, links to other `.md` files open as a new tab, and other local paths
get revealed in File Explorer.

### 2. Every fenced code block produced invalid nested markup

`markdown-it`'s `highlight` option only skips wrapping its output in
`<pre><code>` when the returned string *starts with* `<pre`. The code returned
`<div class="code-block">…`, so markdown-it wrapped the whole thing — header,
Copy button, and inner `<pre>` — inside a second `<pre><code>`. That's invalid
HTML, and it meant `.md-body pre { padding }` applied twice.

**Fixed:** replaced the `highlight` option with a proper `fence` renderer rule,
whose output is used verbatim. Covered by a regression test.

### 3. Heading anchors never worked

`markdown-it` doesn't emit heading `id`s by default and none were added, so
every table of contents in every document was a list of dead links.

**Fixed:** GitHub-style slugs with de-duplication (`notes`, `notes-1`), plus a
hover `#` affordance on each heading.

### 4. Local images never rendered

`![](./diagram.png)` resolved against the app bundle, not the markdown file's
folder — and even with the right path, the asset protocol was disabled, so it
would have been blocked anyway.

**Fixed:** relative paths resolve against the file's directory and go through
`convertFileSrc`; `assetProtocol` is enabled with a scope limited to image
extensions.

### 5. The launch file could be silently dropped

Rust slept 400ms, then emitted `open-file` and hoped the frontend was
listening. On a cold start — first launch after boot, slow disk — the WebView
isn't ready in 400ms, the event goes nowhere, and you get an empty window
after double-clicking a file.

**Fixed:** the path is parked in Rust state and the frontend pulls it via a
`take_launch_file` command once its listeners are attached. No timing guess.

### 6. Keyboard scrolling stopped working after opening a file

`setActive()` called `tabEl.focus()` unconditionally, so focus sat on the tab
bar and Space / PageDown / arrow keys did nothing to the document.

**Fixed:** the tab only takes focus when you got there via the keyboard.

### 7. The same file could open twice

Tabs were keyed on the raw path string, so `C:\Docs\A.md` (from Explorer) and
`c:/docs/a.md` (from a relative link) were treated as two different files.

**Fixed:** keys are normalised for case and separator.

### 8. Copy button copied the *rendered* text

It read `innerText`, which collapses blank lines and drops trailing
whitespace — so pasting a code block didn't give you back what was in the file.

**Fixed:** the exact fence source is stored on the block and copied verbatim.

### 9. Checkboxes claimed to be interactive but weren't

`markdown-it-task-lists` was configured with `enabled: true`, which renders
clickable checkboxes. Clicking them changed nothing and saved nothing — and
the user guide says they're non-interactive. The config contradicted the docs.

**Fixed:** rendered disabled, matching the documented behaviour.

### 10. `tauri-plugin-single-instance` was registered third

The plugin's own guidance is to register it first, before anything else can
start creating resources in the second process.

**Fixed.**

### 11. Read failures were disguised as documents

A failed read produced synthetic markdown (`# Could not open file`), so an
error looked like file content.

**Fixed:** a distinct error state, and the tab is marked unreadable in the
status bar.

---

## Security

The original combination was genuinely unsafe: `html: true` in markdown-it,
`"csp": null`, an `fs:scope` of `{"path": "**"}`, and a `read_markdown_file`
command that would read *any* path. Put together, a markdown file could run
`<script>`, read arbitrary files off your disk through the Tauri bridge, and
POST them somewhere — just from you double-clicking it.

That's a low-likelihood scenario for a personal tool you point at your own
notes, but it's a bad property for a program registered as the system handler
for a file type people routinely download.

| Issue | Fix |
|---|---|
| Script execution from document content | DOM sanitizer strips `<script>`, `<iframe>`, `<object>`, `<form>`, inline `on*` handlers, and `javascript:` URLs, while keeping useful HTML like `<details>` and `<kbd>` |
| `"csp": null` | A real CSP: `script-src 'self'`, `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'` |
| Whole-disk read permission | `tauri-plugin-fs` removed entirely — the frontend never used it |
| `read_markdown_file` would read anything | Extension check in Rust; it's not a general file-read primitive |
| HTML injection via fence info string — ```` ```<img onerror=…> ```` | Escaped |
| HTML injection via filename — `title="${path}"` built with `innerHTML` | Tabs are built with DOM APIs, no string interpolation |

All six have regression tests.

---

## New in this version

Things a markdown viewer is expected to have that weren't there:

- **Find in document** (`Ctrl+F`) — WebView2 has no built-in find, so without
  this a long document is unsearchable.
- **Outline panel** (`Ctrl+B`) with scroll-spy, built from the document's
  headings.
- **Live reload** — the open file is polled for changes and re-rendered in
  place, scroll position preserved. Keep it open next to your editor.
- **Light theme + follows the OS**, cycling through system / dark / light.
- **Zoom** (`Ctrl` `+` / `-` / `0`), persisted.
- **`Ctrl+Tab`, `Ctrl+1`–`9`, middle-click to close**, arrow-key navigation
  within the tab bar (`role="tablist"` was there without the keyboard
  behaviour ARIA implies).
- **GitHub callouts** — `> [!NOTE]`, `> [!WARNING]`, etc.
- **Word count and reading time**; click the path to reveal the file in
  Explorer.
- **Drop feedback** — an overlay while dragging, and a message when the file
  isn't markdown, instead of silently ignoring it.
- Wide tables scroll inside their own box instead of stretching the layout.

## Interface

Kept the high-contrast, editor-like character the original was going for —
that was the whole point of the project — but rebuilt the visual system:

- Every colour is a token, defined twice (dark and light) in one block.
- Reading column set in `ch` rather than pixels, so the measure holds at any
  zoom level.
- Chrome is quieter: rounded tabs that sit *inside* the bar rather than
  filling it, a hairline outline rail, a 2px reading-progress line, and a
  status bar that stays out of the way.
- Code blocks, callouts, and tables share one border/radius language.

## What I deliberately didn't do

- **Drag to reorder tabs.** `dragDropEnabled: true` (needed for dropping files
  onto the window) interferes with HTML5 drag events on Windows. I'm not
  willing to ship an interaction I can't test on the target platform.
  `Ctrl+Tab` and `Ctrl+1`–`9` cover most of what reordering is for.
- **Session restore.** Reopening yesterday's tabs sounds nice until three of
  them have been deleted. Easy to add if you want it.
- **Mermaid diagrams.** Roughly 2MB of JavaScript, against a project whose
  stated goal is a single-digit-MB install.
- **Editing.** Still out of scope by design.

## Notes

- `color-mix()` and `:focus-visible` need a reasonably current WebView2. Any
  evergreen install from the last couple of years is fine; a very stale one
  will lose the callout tinting, not the functionality.
- Heading `id`s can repeat across tabs, since all open documents live in the
  same DOM. Every lookup is scoped to its own pane, so this is inert, but it's
  worth knowing before you add anything that uses `getElementById`.

---

# Addendum — 0.3.0 → 0.4.0

The review above is the 0.1.0 → 0.2.0 pass and is kept as written. Two of its
conclusions have since been overtaken by the code, which is worth flagging
before anyone reads it as current:

- **"Session restore — deliberately didn't do."** It exists. Tabs have been
  restored since 0.3.0, and as of 0.4.0 so is the reading position in each.
- **`take_launch_file`** is `take_launch_files` (plural) now; multiple paths on
  the command line are handled.

## Bugs found in the 0.4.0 pass

Everything here was found by reading the shipped 0.3.0 code, and each has a
regression test.

### Find searched the DOM rather than the rendered text — *four bugs, one cause*

`Finder.search()` matched within one text node at a time, so the string being
searched was never the string on screen:

1. Any phrase crossing inline markup (`**bold**`, `` `code` ``, a link) could
   not match. Inside a highlighted fence, where every token is its own `<span>`,
   nearly all multi-token queries failed.
2. A phrase crossing a wrapped source line could not match: the rendered line
   reads as one line but the text node still holds the newline.
3. Chrome was searchable — the fence language label, the Copy button, the `#`
   heading anchor — so `text` and `copy` matched every code block.
4. `highlightPending()` rewrites each code block's `innerHTML` after the render,
   detaching any `<mark>` inside it. Searching during that window left a live
   match count over vanished highlights and a dead <kbd>Enter</kbd>.

**Fixed:** a flattened, whitespace-normalised projection of the pane with a
per-character map back into the DOM; matches wrapped through the map, one
`<mark>` per text node crossed; block elements as boundaries; chrome subtrees
pruned; and a position-preserving re-run once highlighting completes.

### Matches inside a collapsed `<details>` were unreachable

Counted and marked, but `scrollIntoView` on a hidden element is a no-op, so
stepping through hits appeared to stall. **Fixed:** ancestors are opened first.

### The match counter counted marks, not matches

Harmless until a match could span several nodes, which it now can. **Fixed:**
matches are grouped; `shown` counts groups.

### A closed-and-reopened find bar could show stale highlights

The "same query, skip it" guard was tracked at the keystroke rather than at the
search, so after `closeFind()` cleared the marks the guard could suppress the
re-run and leave the highlights disagreeing with the box. **Fixed:** the guard
tracks what the finder actually last ran.

### Reading position was not persisted — *by design, and the design was right*

Not a defect in itself: the code stored a pixel offset, correctly identified it
as fragile against zoom, width mode and post-load reflow, and dropped it. The
gap was that no content-addressed replacement was built. **Fixed:** a
`data-block` index (deterministic, since the token stream is) with heading-slug
and ratio fallbacks, gated on mtime, retried across the chunked render, consumed
per tab at hydration, and re-applied after late reflow until the reader touches
something.

Note that nothing persisted on scroll before this: session writes were triggered
by tab mount, close and activate only, and there is no exit hook — so the
power-off case needed a debounced write that did not previously exist.

## Deliberately not done

- **Character-offset (EPUB CFI-style) precision within a block.** Lands you at
  the top of the right paragraph instead of the exact word. A paragraph is
  rarely taller than a screen; the complexity isn't earned yet.
- **Regex or fuzzy find.** Still a literal substring match — now over the right
  string.
- **Cross-tab search.** Find remains scoped to the active pane.

## Verification status

Frontend: 75 checks (`npm test`), a clean `npm run build`, and the no-Tauri
`npm run test:boot`. The Rust side is unchanged in 0.4.0 and was again **not
compiled** during this pass — no MSVC toolchain in the review environment — so
`npm run tauri:build` on Windows is still the first thing to run.
