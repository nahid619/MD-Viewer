#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::env;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

/// Path handed to us on the command line at launch, parked here until the
/// WebView tells us it's ready to receive it.
#[derive(Default)]
struct LaunchFile(Mutex<Option<String>>);

#[derive(Serialize)]
struct MarkdownFile {
    content: String,
    /// Modification time in milliseconds since the epoch.
    mtime: u64,
}

#[derive(Clone, Serialize)]
struct FileChanged {
    path: String,
    mtime: u64,
}

const MARKDOWN_EXTENSIONS: [&str; 4] = ["md", "markdown", "mdown", "mkd"];

/// Editors write atomically: temp file, then rename over the target. That fires
/// several events in quick succession, and on Windows the file is briefly
/// missing between them. Coalescing over this window turns a save into exactly
/// one reload instead of three, and gives the rename time to land.
const DEBOUNCE: Duration = Duration::from_millis(180);

fn has_markdown_extension(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| MARKDOWN_EXTENSIONS.contains(&ext.to_lowercase().as_str()))
        .unwrap_or(false)
}

fn is_markdown_file(arg: &str) -> bool {
    has_markdown_extension(arg) && Path::new(arg).is_file()
}

/// Pull every markdown file out of an argv list, skipping argv[0] (the exe
/// itself) and anything that looks like a flag.
///
/// v0.2.6 returned only the first match, so selecting several files in Explorer
/// and pressing Enter opened one of them.
fn find_markdown_args(argv: &[String]) -> Vec<String> {
    argv.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .filter(|arg| is_markdown_file(arg))
        .cloned()
        .collect()
}

fn modified_ms(path: &str) -> Result<u64, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let modified = meta.modified().map_err(|e| e.to_string())?;
    Ok(modified
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64)
}

/* ------------------------------------------------------------- file watcher */

/// Directory-level watches, reference counted by the files inside them.
///
/// We watch directories rather than individual files on purpose. A file watch
/// dies the moment an editor replaces the inode via atomic save — the classic
/// "saved once, then never noticed again" bug. Watching the parent directory
/// survives that, at the cost of filtering events ourselves.
struct WatchState {
    watcher: Option<RecommendedWatcher>,
    /// Directory -> how many watched files live in it.
    dirs: HashMap<PathBuf, usize>,
    /// Normalised path -> original path as the frontend knows it.
    files: HashMap<String, String>,
}

impl Default for WatchState {
    fn default() -> Self {
        Self {
            watcher: None,
            dirs: HashMap::new(),
            files: HashMap::new(),
        }
    }
}

#[derive(Default)]
struct Watched(Arc<Mutex<WatchState>>);

/// Windows paths are case-insensitive and mix separators. The frontend
/// normalises the same way when it keys its tab map.
fn normalize(path: &str) -> String {
    path.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

fn parent_dir(path: &str) -> Option<PathBuf> {
    Path::new(path).parent().map(|p| p.to_path_buf())
}

/// Start watching a file's directory, or bump its refcount if we already are.
#[tauri::command]
fn watch_file(path: String, app: AppHandle, state: State<'_, Watched>) -> Result<(), String> {
    if !has_markdown_extension(&path) {
        return Err("Only markdown files can be watched".into());
    }
    let dir = parent_dir(&path).ok_or_else(|| "No parent directory".to_string())?;

    let shared = state.0.clone();
    let mut guard = shared.lock().map_err(|e| e.to_string())?;

    let key = normalize(&path);
    if guard.files.contains_key(&key) {
        return Ok(());
    }
    guard.files.insert(key, path.clone());

    if guard.watcher.is_none() {
        guard.watcher = Some(spawn_watcher(app, shared.clone())?);
    }

    let count = guard.dirs.entry(dir.clone()).or_insert(0);
    *count += 1;
    if *count == 1 {
        if let Some(watcher) = guard.watcher.as_mut() {
            watcher
                .watch(&dir, RecursiveMode::NonRecursive)
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Stop watching a file, releasing the directory watch when it was the last one.
#[tauri::command]
fn unwatch_file(path: String, state: State<'_, Watched>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.files.remove(&normalize(&path)).is_none() {
        return Ok(());
    }
    let Some(dir) = parent_dir(&path) else {
        return Ok(());
    };
    if let Some(count) = guard.dirs.get_mut(&dir) {
        *count = count.saturating_sub(1);
        if *count == 0 {
            guard.dirs.remove(&dir);
            if let Some(watcher) = guard.watcher.as_mut() {
                let _ = watcher.unwatch(&dir);
            }
        }
    }
    Ok(())
}

/// Create the OS watcher and the thread that debounces and forwards its events.
///
/// This replaces the frontend's `setInterval(…, 1800)`, which woke the WebView,
/// crossed the IPC boundary and stat'd a file roughly fifty times a minute
/// whether or not anything had changed — and only ever checked the active tab,
/// so background tabs went stale in silence.
fn spawn_watcher(
    app: AppHandle,
    shared: Arc<Mutex<WatchState>>,
) -> Result<RecommendedWatcher, String> {
    let (tx, rx) = mpsc::channel();

    let watcher = RecommendedWatcher::new(
        move |result: notify::Result<notify::Event>| {
            if let Ok(event) = result {
                let _ = tx.send(event);
            }
        },
        Config::default(),
    )
    .map_err(|e| e.to_string())?;

    thread::spawn(move || {
        // Path -> when we last saw activity on it.
        let mut pending: HashMap<String, Instant> = HashMap::new();

        loop {
            // The whole point of this rewrite is that nothing wakes up while a
            // document is just sitting there being read. So: block indefinitely
            // when there's nothing in flight, and only fall back to a timeout
            // while a debounce window is actually open.
            let received = if pending.is_empty() {
                match rx.recv() {
                    Ok(event) => Some(event),
                    // Every sender is gone, which means the watcher was dropped.
                    Err(_) => return,
                }
            } else {
                match rx.recv_timeout(DEBOUNCE / 4) {
                    Ok(event) => Some(event),
                    Err(mpsc::RecvTimeoutError::Timeout) => None,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            };

            if let Some(event) = received {
                let interesting = matches!(
                    event.kind,
                    EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                );
                if interesting {
                    for path in event.paths {
                        if let Some(text) = path.to_str() {
                            pending.insert(text.to_string(), Instant::now());
                        }
                    }
                }
            }

            if pending.is_empty() {
                continue;
            }

            let now = Instant::now();
            let ripe: Vec<String> = pending
                .iter()
                .filter(|(_, seen)| now.duration_since(**seen) >= DEBOUNCE)
                .map(|(path, _)| path.clone())
                .collect();

            for path in ripe {
                pending.remove(&path);

                // Only report files the frontend actually has open, and report
                // them under the exact path it used to open them.
                let original = {
                    let Ok(guard) = shared.lock() else { continue };
                    match guard.files.get(&normalize(&path)) {
                        Some(original) => original.clone(),
                        None => continue,
                    }
                };

                // A delete, or the gap in the middle of an atomic save. Either
                // way there's nothing useful to hand over yet; if it was a save,
                // the rename fires its own event a moment later.
                let Ok(mtime) = modified_ms(&original) else {
                    continue;
                };

                let _ = app.emit(
                    "file-changed",
                    FileChanged {
                        path: original,
                        mtime,
                    },
                );
            }
        }
    });

    Ok(watcher)
}

/* ---------------------------------------------------------------- commands */

/// Read a markdown file for display.
///
/// The extension check is deliberate: this command is reachable from anything
/// rendered inside the WebView, so it must not become a general-purpose
/// "read any file on this machine" primitive.
#[tauri::command]
fn read_markdown_file(path: String) -> Result<MarkdownFile, String> {
    if !has_markdown_extension(&path) {
        return Err("Only markdown files can be opened".into());
    }
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mtime = modified_ms(&path).unwrap_or(0);
    Ok(MarkdownFile { content, mtime })
}

/// Kept for the frontend's reconnect path: after the window regains focus it
/// verifies the tabs it holds, in case an event was missed while the watcher
/// was being rebuilt.
#[tauri::command]
fn file_mtime(path: String) -> Result<u64, String> {
    modified_ms(&path)
}

/// Handshake: the frontend calls this once its listeners are attached, and gets
/// the files the app was launched with (if any).
#[tauri::command]
fn take_launch_files(state: State<'_, LaunchFile>) -> Vec<String> {
    state
        .0
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
        .map(|joined| joined.split('\n').map(str::to_string).collect())
        .unwrap_or_default()
}

fn main() {
    tauri::Builder::default()
        // Registered first, as the plugin requires: it has to intercept the
        // second process before any window work happens.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            for path in find_markdown_args(&argv) {
                let _ = app.emit("open-file", path);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LaunchFile::default())
        .manage(Watched::default())
        .invoke_handler(tauri::generate_handler![
            read_markdown_file,
            file_mtime,
            take_launch_files,
            watch_file,
            unwatch_file
        ])
        .setup(|app| {
            let args: Vec<String> = env::args().collect();
            let found = find_markdown_args(&args);
            if !found.is_empty() {
                // `state` and the lock result are separate bindings on purpose.
                // Written as `if let Ok(..) = state.0.lock()`, the temporary
                // Result lives to the end of this block and is dropped *after*
                // `state` — which it borrows from. That's E0597. Naming it
                // makes it a local declared after `state`, so it drops first.
                let state = app.state::<LaunchFile>();
                let locked = state.0.lock();
                if let Ok(mut slot) = locked {
                    *slot = Some(found.join("\n"));
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running MD Viewer");
}
