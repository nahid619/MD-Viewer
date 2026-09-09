# MD Viewer — User Guide

A quick reference for using the app day-to-day. (For installing/building it
in the first place, see `README.md` instead — this file assumes it's already
installed.)

## Opening files

- **Double-click** any `.md` or `.markdown` file in File Explorer.
- **Drag and drop** one or more files onto the app window.
- **Ctrl+O**, or the **+** button top-right, to browse.

Every file lands as a **tab in the same window** — it doesn't matter which
folder it's in. Open a file from your Desktop, then one from a project folder
three levels deep; both show up side by side.

## Making MD Viewer your default markdown app

Right-click any `.md` file → **Open with** → **Choose another app** → select
**MD Viewer** → check **"Always use this app for .md files"** → OK.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Open a file | `Ctrl` `O` |
| Close the current tab | `Ctrl` `W` |
| Next / previous tab | `Ctrl` `Tab` / `Ctrl` `Shift` `Tab` |
| Jump to tab 1–8, or the last tab | `Ctrl` `1`–`8`, `Ctrl` `9` |
| Find in this document | `Ctrl` `F` |
| Next / previous match | `Enter` / `Shift` `Enter`, or `F3` / `Shift` `F3` |
| Match case / whole word (while finding) | `Alt` `C` / `Alt` `W` |
| Cycle content width | `Ctrl` `Shift` `W` |
| Show or hide the outline | `Ctrl` `B` |
| Reload from disk | `F5` or `Ctrl` `R` |
| Zoom in / out / reset | `Ctrl` `+` / `Ctrl` `-` / `Ctrl` `0` |
| Reopen tabs on startup, on / off | `Ctrl` `Shift` `R` |

Tabs also respond to **middle-click** to close, and to arrow keys once a tab
has keyboard focus.

## Picking up where you left off

Close the app with files open and they come back next time you start it, in the
same order, with the same tab in front, **each one scrolled back to the
paragraph you were reading** — the way Sublime Text does.

- The position holds at any window size and any zoom level, and survives a full
  shutdown or reboot. What's saved is which paragraph you were on, not how far
  down the page you had scrolled, so resizing the window between sessions
  doesn't throw it off.
- Background tabs restore their position too, the moment you click them.
- Scroll a file back to the top and it opens at the top next time — a document
  you've finished with won't keep dropping you at the end of it.
- If you **edited the file** while the app was closed, an exact position isn't
  recoverable, so it lands on the nearest heading instead — or roughly the right
  part of the document if that heading is gone too. Worst case it opens at the
  top.
- Only the tab you're looking at is read on startup. The others are real tabs
  straight away but load the instant you click them, so a big session doesn't
  slow the app down starting up.
- Files are always re-read from disk, never cached, so you never open a stale
  copy of something you edited elsewhere.
- Files that were moved or deleted since last time are dropped quietly.
- Launching from Explorer still works as expected: your old tabs come back, and
  the file you double-clicked opens in front of them.
- `Ctrl+Shift+R` turns the whole thing off, and clears what's stored.

## Reading a file

- **Outline panel** — a live table of contents down the left, built from the
  document's headings. It highlights the section you're currently in; click any
  entry to jump there. `Ctrl+B` hides it.
- **Find** — `Ctrl+F` (or the magnifier in the title bar) searches the open
  document and highlights every match, with a running `3 of 47` count. `Enter`
  and `Shift+Enter` walk the matches; `F3` works too. The **Aa** and **ab**
  buttons in the find bar turn on match-case and whole-word, the same way
  Sublime Text and VS Code do, and both settings are remembered.

  It searches the text as it appears on screen, so a phrase works even when part
  of it is **bold**, a link, or `inline code`, and even when the line was
  wrapped across two lines in the file. Type one space and it matches whatever
  whitespace is really there. A phrase won't match across two paragraphs or two
  table cells. Matches inside a collapsed `<details>` block open it as you step
  onto them. Buttons and labels that belong to the app rather than your document
  — the **Copy** button, a code block's language tag, the `#` beside a heading —
  are never matched.
- **Content width** — the button beside the theme picker cycles three modes,
  and the choice is remembered:

  | Mode | What it does |
  |---|---|
  | **Full width** (default) | Text fills the window, the way a code editor does. Best for wide ASCII diagrams and big tables. |
  | **Wide** | Caps lines at about 118 characters. |
  | **Reading** | Caps lines at about 78 characters — easiest on the eyes for long prose. |
- **Links** behave sensibly: web links open in your normal browser, links to
  other markdown files open as a new tab, `#section` links jump within the
  page, and anything else is revealed in File Explorer. The app window itself
  never navigates away.
- **Code blocks** have a **Copy** button that copies the original text exactly,
  blank lines and all.
- **Headings** show a `#` on hover — that's a link to that section.
- **Images** work, including ones stored next to your file (`![](./img.png)`).

## It updates while you read

If you edit the open file in another editor and save, MD Viewer notices within
a couple of seconds and re-renders it, keeping your scroll position. You can
leave it open beside your editor as a live preview.

## Themes and zoom

The theme button in the title bar cycles **system → dark → light**. On
*system* it follows whatever Windows is set to, and switches with it. Your
theme and zoom level are remembered between sessions.

## Callouts

GitHub-style callouts render as coloured panels:

```markdown
> [!NOTE]
> Useful context.

> [!WARNING]
> Something to be careful about.
```

`NOTE`, `TIP`, `IMPORTANT`, `WARNING`, and `CAUTION` are supported. You can add
your own title after the marker: `> [!TIP] Faster approach`.

## The status bar

Shows the current file, its word count, and an estimated reading time. Click
the file path to open its folder in File Explorer.

## What it doesn't do (by design)

This is a **preview-only** viewer, not an editor:

- No editing or saving. Task-list checkboxes render as ticked or unticked, but
  aren't clickable — there'd be nowhere to save the change to.
- No syncing across devices — it reads files already on your PC.
- No printing or export.

If you need to edit, open the file in whatever text editor you normally use.
MD Viewer is just for the "click and read it rendered" step — and it'll pick up
your edits as you make them.

## Troubleshooting

- **A file opens in a new window instead of a new tab** — this happens if
  you're running from `npm run tauri:dev` rather than the installed build.
  Tab reuse relies on Windows recognising it as the same registered program.
- **A file won't open, and the tab says it can't be read** — it's been moved,
  renamed, or deleted since you opened it, or another program has it locked.
- **Windows SmartScreen warning on first run** — normal for an unsigned
  personal app. Click "More info" → "Run anyway."
- **The `.md` icon in Explorer didn't update after install** — Windows caches
  file-type icons; a restart fixes it. Cosmetic only.
- **Callouts look flat, or the drop overlay isn't blurred** — your WebView2 is
  old enough to be missing `color-mix()`. Everything still works; let Windows
  Update refresh WebView2 if it bothers you.

## Uninstalling

The installer is a per-user NSIS package, so removing it needs no admin
rights and touches nothing outside your own profile.

**The normal way:** Windows Settings → **Apps** → **Installed apps** → find
**MD Viewer** → **⋯** → **Uninstall**. (`Win+I`, then search "Installed apps".)

**If it isn't listed**, run the uninstaller directly:

```
%LOCALAPPDATA%\MD Viewer\uninstall.exe
```

Paste that into the Run box (`Win+R`) or the Explorer address bar.

Uninstalling removes the program, the Start-menu entry, and the `.md` file
association. Your markdown files are never touched — the app only ever reads
them. Two harmless leftovers you can ignore or delete by hand:

- `%LOCALAPPDATA%\com.local.mdviewer\` — the WebView2 data folder holding your
  remembered theme, zoom and width. Delete it to reset preferences to
  factory defaults without reinstalling.
- Explorer may keep showing the old `.md` icon until you restart, because
  Windows caches file-type icons.

Reinstalling over an existing copy is fine; the installer replaces the old
version in place and keeps your preferences.

## A note on speed

**The installed app is light.** It's a WebView2 window plus a small Rust
process — no bundled browser engine, because WebView2 already ships with
Windows. Expect roughly 60–120 MB of RAM with a few tabs open, and near-zero
CPU when you're just reading.

**`dev.cmd` is not light, and that's expected.** Development mode runs several
things the finished app doesn't: the Rust compiler (`cargo` will happily
saturate every core on a first build), a Node/Vite dev server watching your
files, and the app itself in an uncompiled debug build. The heaviness you feel
is the *toolchain*, not the product. Once `build.cmd` produces the installer,
none of that ships — and the release build is compiled with optimisations that
the debug build skips.
