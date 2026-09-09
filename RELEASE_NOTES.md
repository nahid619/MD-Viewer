# MD Viewer 0.4.0

**Find now searches what you can actually see, and the app remembers where you
were reading.**

Two fixes, no visual changes, no new keyboard shortcuts, no new dependencies.
Install size and startup time are unchanged.

---

## Reopen where you left off

Close the app halfway through a document — or shut the machine down entirely —
and reopening it puts you back at that paragraph, not at the top of the file.

It works at any window size, any zoom level, and after a reboot, because what
gets saved is *which paragraph you were on*, not how many pixels down the page
you had scrolled. A pixel offset stops meaning anything the moment you resize
the window or change the zoom; a paragraph is still that paragraph.

- Every open tab restores its own position, including background tabs — they
  restore when you first click them.
- Scroll back to the top of a file and it opens at the top next time. Finished
  documents don't nag you.
- If the file was **edited** while the app was closed, it lands on the nearest
  heading instead, then falls back to roughly the right part of the document.
  Worst case it opens at the top, which is what it always did.
- Turn the whole thing off with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>
  (this also wipes what's already stored), same as before.

## Find actually finds things

<kbd>Ctrl</kbd>+<kbd>F</kbd> was searching the page's internal structure rather
than the text on screen. Several things that looked like unrelated glitches were
all the same underlying problem:

- **Phrases containing bold, italic, links or `code` now match.** Searching
  `the bold word` against **the bold word** used to return nothing.
- **Phrases inside code blocks now match.** Coloured code is split into dozens
  of pieces internally, so most multi-word searches inside a fence silently
  failed.
- **Phrases split across a line break in the source now match.** If a paragraph
  was written across two lines in the file, searching a phrase that straddled
  the break found nothing.
- **`copy` and `text` no longer match every code block.** The Copy button and
  the language label were being searched as if they were part of your document.
  Same for the `#` beside every heading.
- **Highlights no longer disappear on long documents.** Searching while syntax
  colouring was still loading wiped the highlights out from under you and left
  <kbd>Enter</kbd> doing nothing, while the counter still claimed a match count.
- **Matches inside a collapsed `<details>` block now open it** instead of
  appearing to stall.
- **The match counter counts matches**, not internal fragments, so a phrase
  spanning a bold word counts as one hit rather than three.

Non-breaking spaces and repeated spaces are handled too: typing one space
matches whatever whitespace is really in the file. A phrase still won't match
across two different paragraphs or two table cells, which is what you want.

---

## Install

### Windows 10 / 11

Run `MD-Viewer_0.4.0_x64-setup.exe`. It installs for your user account only, so
there's no admin prompt, and it registers `.md` / `.markdown` file associations
automatically. Installing over an earlier version keeps your tabs, theme, zoom
and width settings.

### Debian / Ubuntu

The Linux `.deb` is still at **0.2.6** and does **not** include the fixes above.
Windows and Linux are packaged and versioned independently right now; the Linux
line needs a rebuild to catch up.

---

## Upgrading from 0.3.0

Nothing to do. Your open tabs and preferences carry over — the stored session
format gained a field, and an older session still loads (it just has no saved
reading positions in it, so the first launch after upgrading opens tabs at the
top; positions start being remembered from then on).

## Known limitations

- You land at the top of the paragraph you were reading, not the exact word.
- If the file changed while the app was closed, an exact position isn't
  recoverable — a bookmark into a rewritten page has no correct answer. It falls
  back to the nearest heading.
- Find is still a literal text search; no regular expressions or fuzzy matching.
- Still a viewer, not an editor. Still no Mermaid diagrams. Tabs still can't be
  dragged to reorder — use <kbd>Ctrl</kbd>+<kbd>Tab</kbd> or
  <kbd>Ctrl</kbd>+<kbd>1</kbd>–<kbd>9</kbd>.

## Verification

Frontend test suite: 75 checks passing (up from 52), covering every find bug
listed above and the reading-position logic, plus a clean production build and
the no-Tauri boot test.

The Rust backend is unchanged in this release.

Full technical detail, including why the earlier pixel-offset approach was
removed rather than kept: [CHANGELOG.md](CHANGELOG.md).
