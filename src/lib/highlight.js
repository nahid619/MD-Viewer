/**
 * Syntax highlighting, loaded on demand.
 *
 * v0.2.6 registered nineteen grammars eagerly, which cost ~190KB of the main
 * bundle and still rendered anything outside that list as plain text with no
 * signal. Apex and SOQL — the two languages this app is mostly used to read —
 * were among the misses.
 *
 * Here every grammar is a separate dynamic import, so Vite emits it as its own
 * chunk and the browser fetches it the first time a document actually contains
 * that fence. The core engine is ~40KB; a typical document pulls one or two
 * grammars at a few KB each.
 *
 * Because loading is async and markdown-it's renderer is not, highlighting is
 * no longer part of the render pass. Code blocks are emitted as escaped plain
 * text, and `highlightPending()` in markdown.js upgrades them once their
 * grammars land. A document is readable before its grammars arrive.
 */
import hljs from "highlight.js/lib/core";

/* Grammar name -> loader. Keys are the canonical hljs language names. These
   must be literal import() calls: Vite can only code-split a dynamic import it
   can see statically, so a computed path would bundle everything or nothing. */
const LOADERS = {
  apex: () => import("highlightjs-apex/src/languages/apex.js"),
  ada: () => import("highlight.js/lib/languages/ada"),
  apache: () => import("highlight.js/lib/languages/apache"),
  awk: () => import("highlight.js/lib/languages/awk"),
  bash: () => import("highlight.js/lib/languages/bash"),
  basic: () => import("highlight.js/lib/languages/basic"),
  c: () => import("highlight.js/lib/languages/c"),
  clojure: () => import("highlight.js/lib/languages/clojure"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  crystal: () => import("highlight.js/lib/languages/crystal"),
  csharp: () => import("highlight.js/lib/languages/csharp"),
  css: () => import("highlight.js/lib/languages/css"),
  dart: () => import("highlight.js/lib/languages/dart"),
  delphi: () => import("highlight.js/lib/languages/delphi"),
  diff: () => import("highlight.js/lib/languages/diff"),
  django: () => import("highlight.js/lib/languages/django"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  dos: () => import("highlight.js/lib/languages/dos"),
  elixir: () => import("highlight.js/lib/languages/elixir"),
  elm: () => import("highlight.js/lib/languages/elm"),
  erb: () => import("highlight.js/lib/languages/erb"),
  erlang: () => import("highlight.js/lib/languages/erlang"),
  fsharp: () => import("highlight.js/lib/languages/fsharp"),
  go: () => import("highlight.js/lib/languages/go"),
  gradle: () => import("highlight.js/lib/languages/gradle"),
  graphql: () => import("highlight.js/lib/languages/graphql"),
  groovy: () => import("highlight.js/lib/languages/groovy"),
  handlebars: () => import("highlight.js/lib/languages/handlebars"),
  haskell: () => import("highlight.js/lib/languages/haskell"),
  http: () => import("highlight.js/lib/languages/http"),
  ini: () => import("highlight.js/lib/languages/ini"),
  java: () => import("highlight.js/lib/languages/java"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  json: () => import("highlight.js/lib/languages/json"),
  julia: () => import("highlight.js/lib/languages/julia"),
  kotlin: () => import("highlight.js/lib/languages/kotlin"),
  latex: () => import("highlight.js/lib/languages/latex"),
  less: () => import("highlight.js/lib/languages/less"),
  lisp: () => import("highlight.js/lib/languages/lisp"),
  lua: () => import("highlight.js/lib/languages/lua"),
  makefile: () => import("highlight.js/lib/languages/makefile"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  matlab: () => import("highlight.js/lib/languages/matlab"),
  nginx: () => import("highlight.js/lib/languages/nginx"),
  nim: () => import("highlight.js/lib/languages/nim"),
  objectivec: () => import("highlight.js/lib/languages/objectivec"),
  ocaml: () => import("highlight.js/lib/languages/ocaml"),
  perl: () => import("highlight.js/lib/languages/perl"),
  php: () => import("highlight.js/lib/languages/php"),
  plaintext: () => import("highlight.js/lib/languages/plaintext"),
  powershell: () => import("highlight.js/lib/languages/powershell"),
  prolog: () => import("highlight.js/lib/languages/prolog"),
  properties: () => import("highlight.js/lib/languages/properties"),
  protobuf: () => import("highlight.js/lib/languages/protobuf"),
  python: () => import("highlight.js/lib/languages/python"),
  r: () => import("highlight.js/lib/languages/r"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  rust: () => import("highlight.js/lib/languages/rust"),
  scala: () => import("highlight.js/lib/languages/scala"),
  scss: () => import("highlight.js/lib/languages/scss"),
  sql: () => import("highlight.js/lib/languages/sql"),
  swift: () => import("highlight.js/lib/languages/swift"),
  twig: () => import("highlight.js/lib/languages/twig"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  vbnet: () => import("highlight.js/lib/languages/vbnet"),
  vim: () => import("highlight.js/lib/languages/vim"),
  xml: () => import("highlight.js/lib/languages/xml"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
};

/* Fence label -> canonical grammar. hljs registers each grammar's own aliases
   automatically, but only once that grammar is loaded — and we have to resolve
   a label to a chunk *before* loading it. So the mapping lives here.

   Two deliberate approximations: SOQL/SOSL route to the Apex grammar, which
   understands both natively; and the Salesforce markup dialects route to xml. */
const ALIASES = {
  // Salesforce
  soql: "apex", sosl: "apex", lightning: "apex", cls: "apex", trigger: "apex",
  vf: "xml", visualforce: "xml", aura: "xml", lwc: "javascript",
  // shells
  sh: "bash", shell: "bash", zsh: "bash", console: "bash", ksh: "bash",
  ps: "powershell", ps1: "powershell", pwsh: "powershell",
  bat: "dos", cmd: "dos", batch: "dos",
  // C family
  h: "c", "c++": "cpp", hpp: "cpp", cc: "cpp", cxx: "cpp",
  cs: "csharp", "c#": "csharp", "f#": "fsharp", vb: "vbnet",
  objc: "objectivec", "obj-c": "objectivec", mm: "objectivec",
  pascal: "delphi", pas: "delphi",
  // web
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  node: "javascript", ts: "typescript", tsx: "typescript", mts: "typescript",
  html: "xml", htm: "xml", xhtml: "xml", svg: "xml", rss: "xml", atom: "xml",
  plist: "xml", xsl: "xml", wsdl: "xml", vue: "xml", svelte: "xml",
  sass: "scss", styl: "css", stylus: "css", gql: "graphql",
  // data and config
  yml: "yaml", toml: "ini", cfg: "ini", conf: "ini", editorconfig: "ini",
  gitconfig: "ini", hcl: "ini", terraform: "ini", tf: "ini", tfvars: "ini",
  jsonc: "json", json5: "json", jsonl: "json", ndjson: "json",
  props: "properties", dotenv: "properties", env: "properties",
  gitignore: "properties", containerfile: "dockerfile",
  make: "makefile", mk: "makefile", mak: "makefile",
  psql: "sql", mysql: "sql", tsql: "sql", "t-sql": "sql", plsql: "sql",
  sqlite: "sql", pgsql: "sql", hive: "sql",
  // languages
  py: "python", python3: "python", py3: "python",
  rb: "ruby", gemfile: "ruby", rake: "ruby",
  rs: "rust", golang: "go", kt: "kotlin", kts: "kotlin",
  pl: "perl", pm: "perl", ex: "elixir", exs: "elixir",
  erl: "erlang", hs: "haskell", ml: "ocaml", clj: "clojure", cljs: "clojure",
  jl: "julia", sc: "scala", gvy: "groovy", cr: "crystal",
  el: "lisp", scheme: "lisp", racket: "lisp", commonlisp: "lisp",
  // markup and misc
  md: "markdown", mkd: "markdown", mdown: "markdown",
  tex: "latex", patch: "diff", udiff: "diff",
  text: "plaintext", txt: "plaintext", plain: "plaintext", none: "plaintext",
  log: "plaintext", output: "plaintext", ascii: "plaintext",
  proto: "protobuf", hbs: "handlebars", jinja: "django", jinja2: "django",
  htaccess: "apache", vimscript: "vim", viml: "vim",
};

const loaded = new Set();
const inflight = new Map();

/** Fence label -> canonical grammar name, or null if we have no grammar. */
export function resolveLanguage(label) {
  if (!label) return null;
  const key = String(label).trim().toLowerCase();
  if (LOADERS[key]) return key;
  const aliased = ALIASES[key];
  return aliased && LOADERS[aliased] ? aliased : null;
}

/** True once the grammar is registered and `highlightWith` can run for it. */
export function isLoaded(name) {
  return loaded.has(name);
}

/**
 * Register a grammar, fetching its chunk if needed. Resolves to the canonical
 * name on success and null if the label is unknown or the chunk fails to load
 * (offline, corrupt install) — callers fall back to plain text either way, so
 * a failed grammar costs colour, never content.
 */
export function loadLanguage(label) {
  const name = resolveLanguage(label);
  if (!name) return Promise.resolve(null);
  if (loaded.has(name)) return Promise.resolve(name);
  if (inflight.has(name)) return inflight.get(name);

  const task = LOADERS[name]()
    .then((mod) => {
      const grammar = mod.default ?? mod;
      if (typeof grammar !== "function") throw new Error(`bad grammar module: ${name}`);
      // Guard against two documents racing to register the same grammar.
      if (!loaded.has(name)) {
        hljs.registerLanguage(name, grammar);
        loaded.add(name);
      }
      return name;
    })
    .catch(() => null)
    .finally(() => inflight.delete(name));

  inflight.set(name, task);
  return task;
}

/**
 * Highlight to an HTML string. Returns null when the grammar isn't loaded, so
 * the caller leaves the already-escaped text in place rather than clobbering it
 * with something worse.
 */
export function highlightWith(name, code) {
  if (!name || !loaded.has(name)) return null;
  try {
    return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

/** Every fence label the app understands. Used by the tests. */
export function supportedLabels() {
  return [...new Set([...Object.keys(LOADERS), ...Object.keys(ALIASES)])].sort();
}

export default hljs;
