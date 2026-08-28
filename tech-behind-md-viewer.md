# The Technology Behind MD Viewer

This isn't a setup guide or a user guide — it's the "why does any of this
work" explanation. Read it whenever you're curious what's actually
happening under the hood.

_Updated for version 0.2. Sections 7 and 8 are new; a few details in the
original version were wrong and are corrected below._

## The big picture first

An app like this one is really **two programs glued together**:

1. A small, fast **backend** written in a systems language (here: **Rust**)
   that talks to your operating system — opening files, handling windows,
   deciding what happens when you double-click something.
2. A **frontend** — the part you actually see and click — written in the
   same three languages every website on Earth is built with:
   **HTML, CSS, and JavaScript**.

The bridge between those two is a framework called **Tauri**. Understanding
each piece on its own makes the whole thing click.

---

## 1. Rust — the backend language

Rust is a **compiled, systems-level programming language**. A few things
that matter about that:

- **Compiled** means the code you write gets translated, once, into raw
  machine instructions the CPU can run directly (an `.exe` on Windows).
  Contrast this with something like JavaScript in a browser, which gets
  read and interpreted line-by-line while it runs. Compiled code is
  generally faster and starts up quicker — part of why this app opens
  instantly.
- **Systems-level** means it's suited for low-level work close to the
  operating system: reading files, managing memory, handling processes —
  the kind of thing you'd historically reach for C or C++ for.
- Rust's specific claim to fame is doing that low-level work **without**
  the memory bugs (crashes, security holes) C/C++ are notorious for,
  thanks to compile-time checks called the "borrow checker." You don't
  need to understand that to use the app — it's just why Rust was picked
  over, say, C++, for a from-scratch project like this.

**What Rust actually does in MD Viewer specifically** (see
`src-tauri/src/main.rs`):

- Detects whether the app is already running, and if so, hands off a
  newly double-clicked file's path to that running instance instead of
  opening a second window.
- Holds onto the file you launched with until the frontend says it's ready
  for it (see §6 — this is a small thing that used to be a real bug).
- Reads the raw text content of a `.md` file off your disk when asked, and
  refuses to read anything that isn't markdown.
- Reports a file's last-modified timestamp, so the frontend can notice when
  you've edited the file in another program and re-render it.

That's genuinely it — the backend is deliberately tiny, about 120 lines.
Everything about *how the file looks once rendered* is the frontend's job.

## 2. HTML, CSS, and JavaScript — the frontend

These three always show up together, and each has one job:

| Language | Job | Analogy |
|---|---|---|
| **HTML** | Structure — what elements exist (a button here, a tab there) | The skeleton |
| **CSS** | Appearance — colors, spacing, fonts, layout | The skin and clothes |
| **JavaScript** | Behavior — what happens when you click, type, or drag something | The muscles/nerves |

In this project:

- `src/index.html` lays out the skeleton: a tab bar, an outline panel, an
  empty-state area, a content area, a find bar, a status bar.
- `src/style.css` is every visual decision — the color palettes, spacing,
  tab hover effects, animations.
- `src/main.js` is the logic: it listens for "a file was opened" events,
  creates tabs, wires up clicks, drag-and-drop, and keyboard shortcuts.
- `src/lib/` holds the pieces that are self-contained enough to test on
  their own: `markdown.js` (turning text into HTML), `sanitize.js`
  (removing dangerous HTML), `find.js` (Ctrl+F), `highlight.js` (code
  colors), `paths.js` (Windows path arithmetic).

None of this is unique to desktop apps, by the way — this is the exact
same trio that powers every website you've ever visited. A big part of why
Tauri (and its competitor Electron) exist is to let web developers build
desktop apps using skills they already have, instead of learning a totally
separate desktop-specific toolkit.

## 3. Tauri — the glue

Tauri is a **framework**: a pre-built set of tools and conventions that
handles the tedious, repetitive parts of gluing a Rust backend to a
web-based frontend, so you don't build that bridge from scratch.

Concretely, Tauri gives this project:

- A real, native window that can host web content (HTML/CSS/JS) inside it.
- A communication channel so JavaScript can call Rust functions (e.g. "read
  this file for me") and Rust can send events to JavaScript (e.g. "a new
  file was just opened").
- A **permission system** — Rust functions and plugin features aren't
  reachable from the frontend unless you explicitly list them in
  `src-tauri/capabilities/default.json`. More on why that matters in §7.
- The tooling to package everything into a single Windows installer.

**Why Tauri instead of its more famous cousin, Electron?** Both solve the
same problem — "let me build a desktop app with web technologies" — but
differently:

- **Electron** bundles an entire copy of the Chromium browser engine
  inside every app. Reliable and consistent, but heavy — often 100MB+
  before you've written a line of your own code.
- **Tauri** instead uses whatever web-rendering engine your operating
  system already ships with — on Windows, that's **WebView2**, which is
  pre-installed on modern Windows and is *also* Chromium-based under the
  hood. Same rendering quality, without carrying a second copy of the
  browser around. That's the entire reason this app's installer is a few
  MB instead of 100+.

The trade-off Tauri makes, and it's a real one: you're rendering in
*whatever version* of WebView2 the user happens to have, rather than a
version you shipped and tested. In practice WebView2 updates itself
constantly, so this mostly means "avoid CSS features from the last six
months," not "support ancient browsers."

## 4. The npm packages — borrowed frontend logic

`npm` (Node Package Manager) is how JavaScript projects pull in code other
people have already written, instead of reinventing it. This project uses
a handful:

- **`markdown-it`** — the actual markdown parser. It's the piece of code
  that knows how to turn text like `**bold**` into `<strong>bold</strong>`
  HTML. Writing a correct markdown parser from scratch is a genuinely
  large undertaking (there are a lot of edge cases), so borrowing a
  well-tested one is standard practice, not a shortcut.
- **`markdown-it-task-lists`** — a small add-on (a "plugin") to
  `markdown-it` specifically so that `- [x]` and `- [ ]` render as real
  checkboxes instead of literal bracket text.
- **`highlight.js`** — detects what programming language is inside a
  fenced code block and colors the keywords, strings, comments, etc.
  accordingly.
- **`@tauri-apps/api`** and friends (`plugin-dialog`, `plugin-opener`) —
  Tauri's own JavaScript-side libraries that let `main.js` talk to the
  Rust side: opening the native "choose a file" dialog, handing a web link
  to your real browser, revealing a file in Explorer.

### Plugins and renderer rules

Two extension mechanisms in `markdown-it` are worth knowing, because this
project uses both:

- A **plugin** hooks into parsing. `markdown-it-task-lists` is one, and so
  is the small callout plugin in `markdown.js` that spots
  `> [!WARNING]` and tags that blockquote as a callout.
- A **renderer rule** replaces how one kind of parsed thing becomes HTML.
  This project overrides the `fence` rule (fenced code blocks) so it can
  wrap each block in a header with the language name and a Copy button.

The original version of the app used a different hook for that last part —
`markdown-it`'s `highlight` option — which quietly wrapped every code block
in an extra, invalid layer of HTML. Renderer rules are the correct tool: what
you return is used exactly as written.

## 5. The build tools — things you run once, not things the app "is"

A few tools in this project aren't part of the running app at all — they
only matter while *building* it:

- **Node.js & npm** — Node.js lets JavaScript run outside a browser (e.g.
  in a terminal, as part of a build process). npm is its package manager,
  mentioned above.
- **Cargo** — Rust's equivalent of npm: it downloads Rust's own
  dependencies (like the Tauri Rust crate itself) and compiles everything
  into the final `.exe`.
- **Vite** — a "bundler." Your frontend code is written as many separate
  files that `import` each other, and those imports use *bare names* —
  `import MarkdownIt from "markdown-it"` — which a browser has no way to
  resolve on its own; it doesn't know that means
  `node_modules/markdown-it/dist/index.mjs`. A bundler walks the whole
  import graph ahead of time, resolves every one of those, and squashes the
  result into a single optimized file the WebView can just load.
- **NSIS** — the specific tool that packages the final compiled program
  into the familiar "installer wizard" `.exe` you double-click to install
  something on Windows, including registering the `.md` file association
  in the Windows Registry.

> [!NOTE]
> The original version of this document credited Vite with shrinking the
> JavaScript from ~1MB to ~200KB by dropping unused syntax-highlighting
> languages. That's not quite right, and the distinction is worth having.
> `highlight.js` ships ~190 language grammars, and importing the package
> normally pulls in all of them. The saving comes from `src/lib/highlight.js`
> importing *only* the ~19 grammars we want, one by one, by hand. Vite then
> bundles exactly what was asked for. A bundler can only remove code it can
> prove is unused; here the choice was made in the source, not by the tool.

## 6. Putting it all together — what happens on a double-click

1. Windows sees you double-click `notes.md` and looks up (in the Registry)
   which program owns `.md` files → finds MD Viewer, launches it with the
   file path as an argument.
2. **Rust** (already compiled into the `.exe`) starts up and checks whether
   MD Viewer is already running.
   - **If it isn't:** Rust stores the file path in memory and opens the
     window.
   - **If it is:** Rust intercepts this new launch, forwards the file path
     to the already-running window, and quietly closes this second attempt.
     That's the "everything opens as a tab in one window" behavior.
3. The window loads the frontend. Once **JavaScript** has finished setting
   up its event listeners, it calls Rust and asks: *were we launched with a
   file?* Rust hands over the path it stored in step 2.
4. JavaScript asks Rust (via Tauri's bridge) to read that file's raw text.
5. **markdown-it** converts the raw text into HTML.
6. That HTML goes through a **sanitizer** (§7) before anything is inserted
   into the page.
7. JavaScript builds a tab, drops the cleaned HTML into it, extracts the
   headings to build the outline panel, and rewrites any image paths so
   local images actually load (§8). The **CSS** does the rest — colors,
   spacing, syntax highlighting, all defined ahead of time.

Step 3 is more interesting than it looks. The obvious way to write it is for
Rust to just *send* the file path as soon as the window opens. The original
version did that, with a 400ms pause first to give the frontend time to start
listening. The problem is that 400ms is a guess: on a cold start, the WebView
can easily take longer, the message arrives before anyone is listening, and it
vanishes — you double-click a file and get an empty window. Having the
frontend *ask* when it's ready removes the timing assumption entirely. This
pattern is worth recognising: **if your fix is a `sleep`, you probably have a
race condition, not a slow thing.**

Nothing here is unique to MD Viewer's specific features — this
request → backend → frontend → rendered-result flow is roughly how the
vast majority of modern desktop and web apps work, just with different
specific tools filling each role.

## 7. Why a markdown viewer needs a security model

This section is new, and it's the least obvious part of the whole app.

Markdown allows raw HTML inside it. That's a feature — it's how you get
`<details>` dropdowns or `<kbd>` key styling in a README. But `markdown-it`
has to be told to allow it (`html: true`), and once you do, **a markdown file
is effectively an HTML file**. HTML can contain `<script>`. Script running
inside the app's window can call the same Rust functions the app itself can.

So the honest description of a naive markdown viewer is: *a program that
downloads arbitrary code from a file and runs it with your permissions.* For a
file type you routinely download from the internet, and which this app is
registered as the system-wide handler for, that's worth taking seriously.

Three overlapping defenses, because any one of them can have a hole:

1. **A sanitizer.** After markdown-it produces HTML but before it touches the
   page, `sanitize.js` walks the result and removes `<script>`, `<iframe>`,
   `<object>`, `<form>`, any `onclick`-style attribute, and any
   `javascript:` link — while leaving the harmless HTML alone.
2. **A Content Security Policy.** A CSP is a rule list the WebView itself
   enforces, independent of anything the app's JavaScript does. This one says
   scripts may only come from the app's own bundle, and plugins and frames are
   forbidden outright. Even if something slipped past the sanitizer, the
   WebView refuses to run it.
3. **Least privilege on the Rust side.** The `read_markdown_file` function
   checks the file extension, so it can't be turned into a general
   "read any file on this machine" tool. Tauri's filesystem plugin — which
   had been granted access to the entire disk — was removed, since the app
   never needed it.

The general principle: don't ask "is this likely to be attacked?" Ask "if it
were, what could it reach?" Then shrink that.

## 8. Two smaller things worth knowing

**Local images and the asset protocol.** You'd expect `![](./diagram.png)` to
just work. It doesn't, for a good reason: the page rendering your markdown
lives at an internal app URL, not in your Documents folder, so a relative path
resolves against the app bundle and finds nothing. And WebViews deliberately
refuse to load `file://` URLs from a web page — otherwise any web page could
read your disk. Tauri's answer is the **asset protocol**: you enable it,
declare which files it may serve (here, image extensions only), and convert
each path with `convertFileSrc()` into a URL the WebView will accept.

**Polling vs. watching.** To notice that you've edited the open file in
another editor, there are two approaches: register a filesystem *watcher* with
the OS and be notified, or just *ask* every couple of seconds whether the
timestamp changed. Watching is more elegant and is the right answer at scale.
This app polls, because it only ever checks one file — the tab you're actually
looking at — and a timestamp check is trivially cheap. Polling gets a bad name
from cases where you're checking thousands of things, or checking so often it
costs real work. Neither applies here, and it avoids a dependency.

---

## Quick glossary

- **Compiled vs. interpreted** — compiled code is translated to machine
  instructions once, ahead of time (Rust); interpreted code is read and
  run on the fly (plain JavaScript in a browser).
- **Framework** — a pre-built structure/toolkit that handles common,
  repetitive problems (like "connect a Rust backend to a web frontend")
  so you don't solve them from scratch each time.
- **Package manager** — a tool (npm for JS, Cargo for Rust) that
  downloads and manages other people's pre-written code your project
  depends on.
- **Bundler** — a build step (Vite) that combines many source files and
  their dependencies into one optimized file for the app to actually load.
- **Runtime vs. build-time** — "build-time" tools (Vite, Cargo, NSIS) only
  run once, while you're compiling the app; "runtime" is what actually
  executes when you, the user, are using the finished app.
- **IPC (Inter-Process Communication)** — the general term for how two
  separate running programs (here: the Rust backend and the JS frontend)
  send messages back and forth. Tauri's `invoke` and `listen` calls in
  `main.js` are this.
- **Race condition** — a bug where correctness depends on which of two
  independent things finishes first. The 400ms sleep in §6 was one.
- **Sanitizing** — removing the dangerous parts of untrusted content
  before using it, as opposed to rejecting it outright.
- **CSP (Content Security Policy)** — a set of rules the browser engine
  itself enforces about what a page is allowed to load and run.
- **Least privilege** — giving a component only the access it actually
  needs, so a bug in it can't reach further than necessary.
