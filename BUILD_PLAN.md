# BUILD PLAN — MD Viewer

_Last updated: 2026-08-26. Written so that anyone — human or a future Claude
session with no memory of this conversation — can pick this project up cold._

## 1. What this is

A personal-use, lightweight Windows desktop app that replaces the default
handler for `.md` / `.markdown` files with something that:

1. Opens directly into **rendered preview** on double-click (never shows raw
   markdown text as the default view).
2. Behaves like **Sublime Text's tab model**: exactly one app window is ever
   running; every markdown file opened — no matter what folder it lives in —
   appears as a new tab in that same window, instead of spawning a new
   window per file.
3. Looks as close as possible to **VS Code's Markdown preview pane**:
   specifically called out was that VS Code's preview has good text contrast
   (nothing washed-out/grayed-out — even red text stays clearly legible),
   and other lightweight markdown viewers tend to get this wrong.

This is explicitly a **personal tool**, not a product — optimize for small
install size and simplicity over feature completeness.

## 2. Why these technical choices

| Decision | Reasoning |
|---|---|
| **Tauri**, not Electron | User asked for "as light as possible." Tauri uses the OS's native WebView2 on Windows instead of bundling Chromium, so installers land around single-digit MB instead of Electron's 100MB+. WebView2 is itself Chromium-based, so rendering fidelity vs. VS Code (also Chromium/Electron-based) is not compromised — we get VS Code-quality rendering with an Electron-free footprint. |
| **markdown-it** for rendering | Same general parser family/approach VS Code's own preview uses (GFM: tables, task lists, fenced code). Gets us close visual/behavioral parity without needing to vendor VS Code's actual preview extension code. |
| **highlight.js** for code blocks | Standard, works offline once bundled, easy to theme to match VS Code's Dark+ syntax colors. |
| **CSS custom properties for theming** | All VS Code-style colors are defined once at the top of `src/style.css` as `--variables`, so contrast/readability issues (the user's core complaint about other apps) can be tuned in one place. |
| **`tauri-plugin-single-instance`** | This is what makes the "all files open as tabs in one window" behavior possible — when a second `.md` file is double-clicked, Windows launches a second process of the exe, this plugin intercepts that in the *first* (already running) process, hands us the file path via `argv`, and the second process exits immediately. |
| **Vite as bundler** | Needed to bundle npm packages (markdown-it, highlight.js) into plain JS/CSS that the WebView can load without needing internet access at runtime — this must work fully offline as a desktop app. |
| **NSIS installer target, `installMode: currentUser`** | Avoids requiring admin/UAC prompts for a personal single-user install. NSIS is the lighter of Tauri's two Windows installer options (vs WiX/MSI). |

## 3. Architecture

```
Windows Explorer double-click on foo.md
        │
        ▼
Is MD Viewer.exe already running?
        │
   ┌────┴─────┐
   NO          YES
   │            │
   ▼            ▼
Normal launch   OS starts a 2nd process → tauri-plugin-single-instance
w/ argv[1]=path   in the ALREADY-RUNNING process receives argv via its
   │              callback → emits "open-file" Tauri event to frontend
   │              → 2nd process exits
   ▼                    │
Rust setup() hook        │
reads env::args(),        │
emits "open-file"          │
event (after a short        │
delay so JS listener        │
is attached)                 │
   │                          │
   └──────────┬───────────────┘
              ▼
   Frontend (src/main.js) "open-file" listener
              │
              ▼
   invoke("read_markdown_file", {path})  → Rust reads file from disk,
              │                             returns raw text
              ▼
   markdown-it renders raw text → HTML
              │
              ▼
   New .tab element in #tabbar + new .pane element in #panes,
   both keyed by file path in the `openFiles` Map, new tab set active
```

Two other input paths feed into the same `openMarkdownFile(path)` function:
- **Drag-and-drop** onto the window (`getCurrentWebview().onDragDropEvent`)
- **Ctrl+O / "+" button** → native file picker (`@tauri-apps/plugin-dialog`)

There is no file-editing capability and no persistence of open tabs between
launches — by design, per the "preview only" nature of the request. (See
"Possible future work" below if that should change.)

## 4. File-by-file map

```
md-viewer/
├── src/
│   ├── index.html        Shell: titlebar+tabbar div, panes container
│   ├── style.css          All visual styling incl. VS Code color variables
│   └── main.js             Tab state (Map<path, {tabEl, paneEl}>),
│                             markdown-it setup, event listeners
├── src-tauri/
│   ├── src/main.rs         Single-instance handling, initial-launch arg
│   │                        parsing, read_markdown_file command
│   ├── tauri.conf.json     Window size, bundle target (nsis), file
│   │                        associations (.md/.markdown), currentUser install
│   ├── capabilities/
│   │   └── default.json    Tauri v2 permission grants (fs read, dialog open)
│   ├── Cargo.toml          Rust deps: tauri, single-instance plugin, fs
│   │                        plugin, dialog plugin
│   ├── build.rs             Required Tauri boilerplate
│   └── icons/                Placeholder app icons (generated via Pillow,
│                               a blue "M" mark — swap for real icons anytime)
├── package.json             npm deps + scripts (dev/build via vite & tauri)
├── vite.config.js            root: src/, outDir: ../dist, port 1420
├── README.md                  Human-facing setup/build/customize instructions
├── USER_GUIDE.md               Standalone end-user usage guide (no dev content)
└── BUILD_PLAN.md               This file
```

## 5. Status as of last session

**Done:**
- Full project scaffolded, all source files written.
- Rendering pipeline (markdown-it + highlight.js + task-lists plugin for
  checkboxes) unit-tested in isolation via plain Node — confirmed it
  produces correct HTML for headings, bold/italic, code fences with syntax
  highlighting, task-list checkboxes, blockquotes, and tables.
- Rust code manually reviewed against the Tauri v2 API for correctness
  (single-instance plugin callback signature, event emission, command
  registration). **Not** compiled successfully in the dev sandbox — the
  sandbox's apt-installed `rustc` is 1.75, too old for current Tauri
  dependency versions (they require the `edition2024` cargo feature). This
  is a toolchain-age issue, not a code issue, and resolves itself on a
  normal machine using `rustup`'s current stable Rust.
- Placeholder app icons generated (128/32/ico sizes).
- **UI polish pass** (second session): reworked typography (Segoe UI
  Variable stack), added hover/focus states and keyboard navigation for
  tabs (`role="tab"`, arrow-free but Enter/Space activation, visible focus
  ring), a proper empty state (icon + heading + CTA button + keyboard hint)
  replacing the old one-line placeholder text, fenced code blocks now get a
  header bar showing the language plus a working **copy-to-clipboard**
  button, subtle fade-in transition when switching tabs
  (`prefers-reduced-motion` respected), and refined spacing/line-height
  throughout `.md-body`.
- **Bundle size fix**: switched from importing all of `highlight.js` (~190
  languages, ~1MB minified) to `highlight.js/lib/core` with ~17 hand-picked
  common languages registered explicitly. Cut the JS bundle from ~1.07MB to
  ~208KB (81KB gzipped) — meaningful given "as light as possible" was an
  explicit requirement. Add more `import`/`registerLanguage` pairs in
  `src/main.js` if a language you use often isn't highlighting.
- **Contrast verified objectively**: computed WCAG contrast ratios in
  Python for every text/background color pair in `style.css` (body text,
  headings, links, blockquote text, inline code, the red accent color
  specifically called out by the user, tab text, and every hljs syntax
  token color). All pairs clear at least AA (4.5:1), most clear AAA — this
  was done because the sandbox has no real modern browser engine available
  to screenshot (only `wkhtmltoimage`, which uses an ancient pre-2013
  WebKit that silently ignores CSS custom properties and ES module
  scripts — its screenshots are NOT representative of real output and were
  discarded once this was discovered).
- Added `USER_GUIDE.md`: a standalone, non-technical usage doc (opening
  files, tabs, copy button, "always use this app" setup, troubleshooting),
  separate from `README.md` which stays focused on build/setup for whoever
  is compiling the app.

**Not yet done / not verified:**
- Never actually built or run on real Windows, and never actually
  rendered in a real browser/WebView engine — the dev sandbox has no
  modern browser available (see contrast-verification note above for why
  that check was done numerically instead of visually). This means the
  layout/spacing has been reviewed by careful reading of the CSS, cross-
  checked structurally (every DOM id/class referenced in JS confirmed to
  exist in HTML/CSS — see `grep` cross-check performed this session), and
  contrast-verified numerically — but not yet seen rendered pixel-for-pixel
  by human or Claude eyes. **First thing to visually sanity-check on
  Windows: does the empty state, tab bar, and a real rendered .md file
  actually look right, especially the code-block header/copy-button
  layout.**
- File-association double-click behavior, and the single-instance tab
  handoff specifically, can only be verified once installed on Windows —
  this is the part most likely to need a debugging pass (e.g. if argv
  parsing needs tweaking for how Windows quotes paths with spaces).
- No light theme (dark-only right now, matching VS Code's Dark+ preview,
  since that's what was asked about specifically).

## 6. Next steps (what to do first in a fresh session)

1. On the actual Windows machine: install Rust via rustup + Node LTS (see
   README "One-time setup"), then `npm install && npm run tauri:build`.
2. Install the generated NSIS installer, double-click a `.md` file, confirm:
   - it opens rendered (not raw)
   - opening a second `.md` file while the app is running adds a tab
     instead of a new window
   - text contrast/readability looks right, especially colored text in code
     blocks and any red/error-styled text
3. If argv-with-spaces breaks path parsing on Windows (quoted paths can come
   through differently than on Unix), that's the most likely first bug —
   check `find_md_arg` in `src-tauri/src/main.rs`.
4. Only after the above works: consider polish items below.

## 7. Possible future work (not requested yet, don't build unprompted)

- Light theme toggle.
- Remembering open tabs across app restarts (would need a small JSON state
  file, e.g. via `tauri-plugin-store`).
- An actual edit mode (raw text + live preview split), which would turn this
  from a viewer into a lightweight editor.
- Recent-files list.
- Custom real icon instead of the placeholder.

## 8. Original constraints, verbatim intent (for disambiguation)

User's own words, paraphrased close to original phrasing, in case future
requirements seem to contradict this document:

- Windows-only target, personal PC, single user.
- "As light as possible" was an explicit priority — this is why Tauri was
  chosen over Electron even though Electron would have been the more
  copy-paste-from-tutorials option.
- The VS Code preview comparison was specifically about **color contrast/
  readability** — the user called out that other lightweight editors render
  text in low-contrast gray that's hard to read, and explicitly mentioned
  that even red text should stay clearly visible in VS Code's preview. This
  is why `style.css` centralizes colors as variables and why the syntax
  highlight palette was picked for contrast against `--bg` rather than
  copied from a random hljs theme.
- The Sublime Text tab reference was specifically about **cross-directory
  tabs in one window**, not about Sublime's other features (multi-cursor,
  Goto Anything, etc.) — those are irrelevant to this project.

---

## Addendum — version 0.2.0

Written after an audit of the 0.1.0 code. `AUDIT.md` has the full findings;
this section records only the decisions that change how you'd extend the
project.

### Architectural changes

| Change | Reasoning |
|---|---|
| Frontend split into `src/lib/*` modules | `main.js` had grown past the point where the rendering logic could be reasoned about (or tested) separately from the UI wiring. `markdown.js`, `sanitize.js`, `find.js`, and `paths.js` are pure enough to test in Node under jsdom — see `tests/`. |
| Launch file delivered by handshake, not a timed emit | The original slept 400ms in Rust then emitted `open-file`. That's a race: on a cold start the WebView isn't listening yet and the file is silently dropped. Rust now parks the path and the frontend pulls it via `take_launch_file` when ready. |
| `tauri-plugin-fs` removed | The frontend never used it, but it had been granted `{"path": "**"}` — read access to the entire disk, reachable by anything running in the WebView. |
| `tauri-plugin-opener` added | Needed to route web links to the system browser. Without it, clicking a link navigated the app's own WebView away, with no way back. |
| Real CSP + a DOM sanitizer | `html: true` plus `"csp": null` meant a markdown file could execute script inside the app. Both layers now assume document content is untrusted. |
| Fenced code via a `fence` renderer rule, not the `highlight` option | markdown-it only skips its own `<pre><code>` wrapper when the returned string starts with `<pre`. Returning a `<div>` got every code block double-wrapped in invalid markup. |
| Two themes driven by `[data-theme]` tokens | The original brief's real requirement was *contrast*, not *darkness*. Tokens defined once per theme keep that tunable in one place, and let the app follow the OS setting. |

### If you extend this

- **Adding a Rust command:** add it to `invoke_handler!`, and remember the
  frontend can only reach plugin APIs listed in
  `src-tauri/capabilities/default.json`.
- **Adding a markdown feature:** prefer a renderer rule or a core rule in
  `src/lib/markdown.js` over post-processing the HTML string. The single DOM
  pass at the bottom of `renderMarkdown()` is where anything needing a real
  DOM belongs — it already runs, so use it rather than adding a second pass.
- **Anything that touches document content is untrusted input.** New HTML
  reaching the page must go through `sanitizeDom`, and new Rust commands must
  assume a hostile caller.
- **Run `npm test` before `npm run tauri:build`.** It takes a second, versus
  minutes for a full Rust build.
