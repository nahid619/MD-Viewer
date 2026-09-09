# Troubleshooting

## Linux

### `.deb` won't install / dependency errors

```
sudo apt install ./MD-Viewer_0.2.6_amd64.deb
```

Using `apt install ./file.deb` (not `dpkg -i`) lets apt resolve and fetch
`libwebkit2gtk-4.1-0` and `libgtk-3-0` automatically. If you used `dpkg -i` and
got a dependency error, run `sudo apt --fix-broken install` afterwards.

### App window opens blank, or crashes on launch

Run it from a terminal to see the real error:

```
md-viewer
```

This is almost always a missing or too-old WebKitGTK. Confirm the version:

```
apt list --installed | grep webkit2gtk
```

You need `libwebkit2gtk-4.1-0` specifically — `4.0` (the older API) will not
satisfy it, and some distros still default to that on their standard repos.

### Building from source fails at `pkg-config` or linking

Missing system dev packages, not a Rust problem. Install the dependencies in
the [README's Linux build section](README.md#one-time-setup-linux--debianubuntu)
before running `npm run tauri:build`. The error usually names the missing
`.pc` file (e.g. `webkit2gtk-4.1.pc`) — that maps directly to the `-dev`
package that provides it.

### Icon doesn't show up in the app menu

Icon caches on Linux desktops are cached similarly to Windows. Try:

```
sudo gtk-update-icon-cache /usr/share/icons/hicolor
```

or log out and back in.

---

## Windows

## `dev.cmd` opens a window that closes instantly

Fixed in this version. The scripts now `pause` before exiting, so the window
stays open and you can read the error.

If it still flashes past, run it from a shell that was already open instead of
double-clicking, which keeps the output no matter what:

```
cd /d "D:\MD viewer\md-viewer"
dev.cmd
```

Or run `doctor.cmd`, which also writes its output to `doctor-report.txt` next
to the script.

Two traps caused this during development, both fixed. Anyone editing the
`.cmd` files should know about them, because both kill a script instantly with
no message at all:

1. **Line endings must be CRLF.** With Unix endings `cmd.exe` mis-parses
   labels and `for /f` blocks. A `.gitattributes` enforces this.

2. **Never echo an unquoted `%VAR%` inside a parenthesised block.** `cmd.exe`
   expands variables while *parsing* the block, so a value containing `)` —
   and `C:\Program Files (x86)\...` does — closes the block early and produces
   a syntax error before a single line runs. Write `echo "%VAR%"`, or branch
   with labels and `goto` as `scripts\msvc-env.cmd` now does.


## `link: extra operand '...rcgu.o'` — every crate fails to link

This is the error that stopped the build:

```
error: linking with `link.exe` failed: exit code: 1
  = note: link: extra operand 'D:\...\build_script_build...rcgu.o'
          Try 'link --help' for more information.
```

**It is not a missing C++ workload**, despite rustc's hint. The giveaway is the
wording. MSVC's linker reports errors as `LINK : fatal error LNK1181`. The
phrases `extra operand` and `Try 'link --help'` come from GNU coreutils — from
a completely different program that happens to also be named `link.exe` and
whose job is creating hard links.

Git for Windows, MSYS2 and Cygwin all ship one at paths like:

```
C:\Program Files\Git\usr\bin\link.exe
```

If that directory sits ahead of MSVC's on `PATH`, rustc calls it, hands it a
pile of `.o` files, and coreutils `link` complains that a second filename is an
"extra operand" — because it only takes two arguments. Every crate fails
identically, which is why `quote`, `serde_core`, `proc-macro2` and
`icu_properties_data` all died at once.

With Git for Windows this happens when you pick **"Use Git and optional Unix
tools from the Command Prompt"** during installation, or when you build from a
Git Bash shell.

### Confirm it

```
doctor.cmd
```

or just:

```
where link
```

The **first** path printed is the one rustc will use. If it lives under Git,
MSYS2 or Cygwin, that's the bug.

### Fix it — pick one

**1. Use the launchers in this folder (easiest).**

```
dev.cmd      :: runs `tauri dev`
build.cmd    :: produces the NSIS installer
```

Both call `scripts\msvc-env.cmd` first, which locates Visual Studio with
`vswhere` and runs `vcvars64.bat`. That prepends the real MSVC linker, so it
wins regardless of what else is on `PATH`.

**2. Build from the right prompt.**

Start menu → **x64 Native Tools Command Prompt for VS 2022** → `cd` here →
`npm run tauri:dev`. Do not use Git Bash for Rust builds.

**3. Take the Unix tools off `PATH` permanently.**

Re-run the Git for Windows installer and choose **"Git from the command line
and also from 3rd-party software"** (the recommended middle option). Or edit
your `PATH` and remove the `...\Git\usr\bin` entry — the `...\Git\cmd` entry is
the one you actually want, and it doesn't contain `link.exe`.

**4. Last resort — pin the linker explicitly.**

Create `src-tauri\.cargo\config.toml` with the full path to the real linker.
This is machine-specific and breaks whenever MSVC updates, so prefer the
options above:

```toml
[target.x86_64-pc-windows-msvc]
linker = "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Tools\\MSVC\\14.4x.xxxxx\\bin\\Hostx64\\x64\\link.exe"
```

### If `where link` finds nothing, or the Visual Studio section is blank

Then the hint rustc printed *is* right: MSVC is not installed. Of the two
checks, the **Visual Studio installs** section in `doctor.cmd` is the
decisive one — a blank there means no toolchain exists. (`cl.exe: none found`
on its own proves nothing; `cl` is never on the default PATH even on a healthy
machine, only inside a developer prompt.)

Install it from an **administrator** terminal:

```powershell
winget install -e --id Microsoft.VisualStudio.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

The `--override` portion is what installs the compiler, linker and Windows
SDK. A bare `winget install` leaves you with an empty installer shell and the
identical failure.

Or use the GUI: download **Build Tools for Visual Studio** from
<https://visualstudio.microsoft.com/downloads>, run it, tick **Desktop
development with C++**, and confirm the **Windows SDK** is checked on the
right. Around 5–7 GB.

Reboot afterwards (installer exit code 3010 means a reboot is pending), then
re-run `doctor.cmd` and confirm the Visual Studio section now lists a path.

After changing anything above, clear the poisoned artifacts:

```
cd src-tauri
cargo clean
```

---

## `failed to read plugin permissions` / `The system cannot find the path specified. (os error 3)`

The build script fails immediately, before compiling anything of ours, with a
path under `target\release\build\tauri-<hash>\out\permissions\...`.

**Read the path in the error carefully.** If it doesn't match where the project
actually lives, that's the whole problem:

```
cargo:rerun-if-changed=D:\Projects\MD viewer\md-viewer\src-tauri\tauri.conf.json   <- correct
failed to read file '\\?\D:\MD viewer\md-viewer\src-tauri\target\...'            <- stale
```

The `tauri` crate generates its ACL permission files into `target/` and records
the **absolute** path to them. Move, copy, restore or sync the project folder
with `target/` inside it and that path no longer resolves. Two things make it
worse on Windows: the generated filenames contain `:`, which many copy and
archive tools silently mangle or drop, and the paths are long enough to hit the
260-character limit on their own.

It surfaces at a confusing moment, because `build.rs` only re-runs when Cargo
thinks the crate changed. A project that was moved months ago builds fine from
cache until the first edit to `Cargo.toml` — a version bump, a new dependency —
at which point the build script runs and goes looking in the old location.

**Fix:**

```
cd src-tauri
cargo clean
```

Then build again. It's a full recompile — around 400 crates, several minutes,
and it will appear to stall on `tauri` and the `windows-*` crates. That's
expected. Deleting `src-tauri\target` in Explorer does the same job faster.

**Avoid it:** never copy, zip or sync `src-tauri\target`. `.gitignore` already
excludes it, so cloning is safe; it's manual copies, backups and cloud-sync
clients that break it. Prefer a project path without spaces, too — Tauri has had
a run of path-handling bugs and spaces are the usual trigger.

---

## The window looked unstyled, Ctrl+O did nothing, drop did nothing

This was a frontend bug, now fixed. It appeared whenever the page was opened in
a normal browser instead of the Tauri window — which is exactly what happens
when the Rust build fails: Vite still starts and serves on
`http://localhost:1420`, but there's no desktop window behind it.

`getCurrentWebview()` reads `window.__TAURI_INTERNALS__`, which only exists
inside a Tauri WebView. Outside one it threw a `TypeError` at module scope,
which aborted the rest of `main.js` — including `applyTheme()`, `applyZoom()`
and `updateChrome()`. The empty state is `display: none` until `updateChrome()`
adds `.visible`, so the page rendered as a bare title bar over nothing. It read
like broken CSS; the CSS was fine.

Three changes:

- Every Tauri API is now behind an `IS_TAURI` check, and startup runs before
  any of them.
- `style.css` is linked from `index.html` instead of imported by `main.js`, so
  a script error can never take the styling with it.
- Browser preview has real fallbacks: the Open button and Ctrl+O use a hidden
  `<input type="file">`, and drag-and-drop uses DOM events.

`npm run dev` on its own is now a usable preview — rendering, outline, find,
theme and zoom all work. What still needs the desktop build, because it needs
filesystem paths:

| Feature | Browser preview | Desktop |
| --- | --- | --- |
| Render, outline, find, theme, zoom | yes | yes |
| Open file | via `<input type="file">` | native dialog |
| Drag & drop | yes (contents only) | yes (real paths) |
| Reload on external edit (F5, auto) | no | yes |
| Relative links to other `.md` files | no | yes |
| Show in File Explorer | no | yes |
| Launch by double-clicking a `.md` | no | yes |

`tests/boot.test.mjs` guards against this regression:

```
npm run build && npm run test:boot
```

---

## Node version

`vite@8` requires Node `^20.19.0 || >=22.12.0`. Check with `node -v`. An older
Node fails in ways that look unrelated to versioning.
