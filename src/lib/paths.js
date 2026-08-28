/**
 * Small path helpers. We can't use Node's `path` here (this runs in a
 * WebView), and Tauri's async path API is overkill for string work we do
 * on every link in a document.
 */

const SEP = /[\\/]/;

export function fileName(path) {
  return String(path).split(SEP).pop() || String(path);
}

export function dirName(path) {
  const parts = String(path).split(SEP);
  parts.pop();
  return parts.join("\\");
}

/** Windows paths are case-insensitive and mix separators; normalise so that
 *  `C:\docs\a.md` and `c:/docs/a.md` are recognised as the same open tab. */
export function normalizeKey(path) {
  return String(path).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function isAbsolute(path) {
  return /^[a-zA-Z]:[\\/]/.test(path) || /^\\\\/.test(path) || path.startsWith("/");
}

/** Resolve a relative reference (`./img/a.png`, `../notes/b.md`) against the
 *  directory of the file currently being viewed. */
export function resolveRelative(baseFile, ref) {
  const cleaned = decodeURI(String(ref).split("#")[0].split("?")[0]);
  if (!cleaned) return null;
  if (isAbsolute(cleaned)) return cleaned.replace(/\//g, "\\");

  const stack = dirName(baseFile).split(SEP).filter(Boolean);
  for (const segment of cleaned.split(SEP)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") stack.pop();
    else stack.push(segment);
  }
  return stack.join("\\");
}

export function isMarkdownPath(path) {
  // Both suffixes have to come off. resolveRelative already stripped `?` and
  // `#`, but this is called directly on hrefs too, and `notes.md?v=2` was
  // being classified as a non-markdown file and revealed in Explorer instead
  // of opened.
  return /\.(md|markdown|mdown|mkd)$/i.test(String(path).split("#")[0].split("?")[0]);
}
