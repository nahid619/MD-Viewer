// Run with: npm test   (requires the devDependency `jsdom`)
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.CSS = dom.window.CSS ?? { escape: (s) => s.replace(/[^\w-]/g, "\\$&") };
globalThis.DocumentFragment = dom.window.DocumentFragment;
dom.window.Element.prototype.scrollIntoView = function () {};

// @tauri-apps/api/core reads window internals that only exist inside a
// WebView; stub the one function markdown.js uses.
const core = await import("@tauri-apps/api/core");
if (typeof core.convertFileSrc !== "function") {
  throw new Error("convertFileSrc missing from @tauri-apps/api/core");
}
dom.window.__TAURI_INTERNALS__ = { convertFileSrc: (p) => "asset://localhost/" + encodeURIComponent(p) };
globalThis.__TAURI_INTERNALS__ = dom.window.__TAURI_INTERNALS__;

// Stub the Tauri module that markdown.js imports.
const results = [];
const t = (name, fn) => { try { fn(); results.push(["PASS", name]); } catch (e) { results.push(["FAIL", name, e.message]); } };

const { renderMarkdown, parseDocument, renderChunk, enhance } = await import("../src/lib/markdown.js");
const hl = await import("../src/lib/highlight.js");
const { Finder, MARK_LIMIT } = await import("../src/lib/find.js");
const paths = await import("../src/lib/paths.js");

const render = (src, file = "C:\\docs\\note.md") => {
  const { fragment, headings, words } = renderMarkdown(src, file);
  const host = document.createElement("div");
  host.appendChild(fragment);
  return { host, headings, words, html: host.innerHTML };
};

/* --------------------------------------------------- security regressions */
t("script tags are stripped", () => {
  const { html } = render("Hello\n\n<script>alert(1)</script>\n");
  assert.ok(!html.includes("<script"), html);
});

t("inline event handlers are stripped", () => {
  const { host } = render('<img src="x" onerror="alert(1)">');
  assert.equal(host.querySelector("img").hasAttribute("onerror"), false);
});

t("javascript: hrefs are stripped", () => {
  const { host } = render("[click](javascript:alert(1))");
  assert.equal(host.querySelector("a")?.getAttribute("href") ?? null, null);
});

t("iframes are stripped", () => {
  const { html } = render('<iframe src="https://evil.example"></iframe>');
  assert.ok(!html.includes("<iframe"), html);
});

t("fence info string cannot inject html", () => {
  const { html } = render('```<img src=x onerror=alert(1)>\ncode\n```');
  assert.ok(!/onerror/.test(html), html);
});

t("safe inline html survives", () => {
  const { host } = render("<details><summary>More</summary>\n\nbody\n\n</details>");
  assert.ok(host.querySelector("details"));
  assert.ok(host.querySelector("summary"));
});

/* ------------------------------------------------------------- rendering */
t("headings get stable unique slugs", () => {
  const { headings } = render("# Setup\n\n## Notes\n\n## Notes\n");
  assert.deepEqual(headings.map((h) => h.slug), ["setup", "notes", "notes-1"]);
});

t("anchor links resolve to a heading slug", () => {
  const { host } = render("# Big Picture\n\n[jump](#big-picture)\n");
  // Headings carry data-slug rather than id: every pane shares one document,
  // so ids would collide across tabs that use the same heading text.
  assert.ok(host.querySelector('[data-slug="big-picture"]'));
  assert.equal(host.querySelector("h1").hasAttribute("id"), false);
  assert.equal(host.querySelector('a[href="#big-picture"]').dataset.linkType, "anchor");
});

t("link kinds are classified", () => {
  const { host } = render("[a](https://x.com) [b](./other.md) [c](img/pic.png) [d](#top)");
  const kinds = [...host.querySelectorAll("a")].map((a) => a.dataset.linkType);
  assert.deepEqual(kinds, ["external", "markdown", "file", "anchor"]);
});

t("tables get a scroll wrapper", () => {
  const { host } = render("| a | b |\n|---|---|\n| 1 | 2 |\n");
  assert.ok(host.querySelector(".table-wrap > table"));
});

t("code blocks keep the exact source for copying", () => {
  const src = "line one\n\nline three\n";
  const { host } = render("```js\n" + src + "```");
  assert.equal(host.querySelector(".code-block").dataset.source, src);
});

t("unknown fence language still renders escaped", () => {
  const { host } = render("```wat\n<b>x</b>\n```");
  assert.equal(host.querySelector("code").textContent.trim(), "<b>x</b>");
});

t("task lists render checkboxes", () => {
  const { host } = render("- [x] done\n- [ ] todo\n");
  assert.equal(host.querySelectorAll('input[type="checkbox"]').length, 2);
});

t("callouts render with a title", () => {
  const { host } = render("> [!WARNING]\n> Be careful here.\n");
  const bq = host.querySelector("blockquote.callout-warning");
  assert.ok(bq, "no callout element");
  assert.match(bq.querySelector(".callout-title").textContent, /Warning/);
  assert.match(bq.textContent, /Be careful here/);
});

t("callout with custom title text", () => {
  const { host } = render("> [!NOTE] Read this first\n> Body\n");
  assert.match(host.querySelector(".callout-title").textContent, /Read this first/);
});

t("plain blockquotes are untouched", () => {
  const { host } = render("> just a quote\n");
  assert.equal(host.querySelector("blockquote").classList.contains("callout"), false);
});

t("word count is sane", () => {
  const { words } = render("# Title\n\nOne two three four five.\n");
  assert.equal(words, 6);
});

t("word count includes fenced code", () => {
  const { words } = render("Prose here.\n\n```js\nconst answer = 42;\n```\n");
  assert.ok(words >= 5, `unexpectedly low: ${words}`);
});

/* ------------------------------------------------------------------ paths */
t("relative paths resolve against the file dir", () => {
  assert.equal(paths.resolveRelative("C:\\docs\\a\\note.md", "../b/img.png"), "C:\\docs\\b\\img.png");
  assert.equal(paths.resolveRelative("C:\\docs\\note.md", "./sub/x.md"), "C:\\docs\\sub\\x.md");
});

t("absolute paths pass through", () => {
  assert.equal(paths.resolveRelative("C:\\docs\\note.md", "D:/other/x.md"), "D:\\other\\x.md");
});

t("tab keys normalise case and separators", () => {
  assert.equal(paths.normalizeKey("C:\\Docs\\A.md"), paths.normalizeKey("c:/docs/a.md"));
});

t("markdown detection covers query/hash suffixes", () => {
  assert.equal(paths.isMarkdownPath("notes.md#top"), true);
  assert.equal(paths.isMarkdownPath("photo.png"), false);
});

/* ------------------------------------------------------------------- find */
t("finder highlights and clears cleanly", () => {
  const { host } = render("alpha beta alpha gamma alpha\n");
  const before = host.innerHTML;
  const f = new Finder();
  const { total } = f.search(host, "alpha");
  assert.equal(total, 3);
  assert.equal(host.querySelectorAll("mark.find-hit").length, 3);
  f.clear();
  assert.equal(host.querySelectorAll("mark").length, 0);
  assert.equal(host.innerHTML, before, "DOM not restored after clear");
});

t("finder is case-insensitive and handles no matches", () => {
  const { host } = render("Alpha\n");
  const f = new Finder();
  assert.equal(f.search(host, "alpha").total, 1);
  f.clear();
  assert.equal(f.search(host, "zzz").total, 0);
});

t("finder match-case only hits the exact casing", () => {
  const { host } = render("Alpha alpha ALPHA\n");
  const f = new Finder();
  assert.equal(f.search(host, "alpha", { caseSensitive: true }).total, 1);
  f.clear();
  assert.equal(f.search(host, "alpha", { caseSensitive: false }).total, 3);
});

t("finder whole-word rejects substrings", () => {
  const { host } = render("cat category cat_scan the-cat.\n");
  const f = new Finder();
  // "category" and "cat_scan" are rejected; "cat" and "-cat." are kept.
  assert.equal(f.search(host, "cat", { wholeWord: true }).total, 2);
  f.clear();
  assert.equal(f.search(host, "cat", { wholeWord: false }).total, 4);
});

t("finder leaves the DOM untouched when whole-word rejects every hit", () => {
  const { host } = render("category\n");
  const before = host.innerHTML;
  const f = new Finder();
  assert.equal(f.search(host, "cat", { wholeWord: true }).total, 0);
  assert.equal(host.innerHTML, before);
});

/* =====================================================================
   v0.3.0 regressions — one test per issue found in the v0.2.6 review.
   ===================================================================== */

/* --- security: namespace-aware sanitising ------------------------------- */
t("svg-namespaced script is stripped", () => {
  // SVG elements report tagName in their original case, so an uppercase-only
  // blocklist missed <svg><script>. v0.2.6 let this through.
  const { html } = render("<svg><script>window.pwned=1</script></svg>");
  assert.ok(!/script/i.test(html), html);
});

t("svg-namespaced style is stripped", () => {
  // The CSP stops <script> from running, but style-src allows 'unsafe-inline',
  // so <svg><style> was a working CSS-injection primitive.
  const { html } = render("<svg><style>body{display:none}</style></svg>");
  assert.ok(!/<style/i.test(html), html);
});

t("svg foreignObject is stripped", () => {
  const { html } = render("<svg><foreignObject><div>x</div></foreignObject></svg>");
  assert.ok(!/foreignobject/i.test(html), html);
});

t("style attributes are stripped", () => {
  // background:url(...) is a working beacon under a CSP that allows remote
  // images; position:fixed;inset:0 can cover the whole UI.
  const { host } = render('<div style="background:url(https://evil.example/b)">x</div>');
  assert.equal(host.querySelector("div").hasAttribute("style"), false);
});

t("srcset cannot smuggle a second url", () => {
  const { host } = render('<img src="a.png" srcset="https://evil.example/x.png 2x">');
  assert.equal(host.querySelector("img").hasAttribute("srcset"), false);
});

/* --- typographer must not rewrite technical prose ----------------------- */
t("straight quotes survive in prose", () => {
  // These documents are about exact-match string constants. Curly quotes copied
  // out of the viewer produce Apex that fails a picklist comparison.
  const { host } = render("Use 'Electronic - Clearinghouse' exactly.\n");
  assert.match(host.textContent, /'Electronic - Clearinghouse'/);
});

t("parenthesised letters are not turned into symbols", () => {
  const { host } = render("Options are (c), (r) and (tm).\n");
  assert.match(host.textContent, /\(c\), \(r\) and \(tm\)/);
  assert.ok(!/[©®™]/.test(host.textContent), host.textContent);
});

t("double hyphens and ellipses are left alone", () => {
  const { host } = render("Run --dry-run, then wait ... for 1--5 seconds.\n");
  assert.match(host.textContent, /--dry-run/);
  assert.match(host.textContent, /1--5/);
  assert.ok(!/[…–—]/.test(host.textContent), host.textContent);
});

/* --- language coverage --------------------------------------------------- */
t("apex, soql and sosl resolve to a grammar", () => {
  for (const label of ["apex", "Apex", "soql", "SOQL", "sosl", "trigger", "cls"]) {
    assert.equal(hl.resolveLanguage(label), "apex", `unresolved: ${label}`);
  }
});

t("the long tail of common languages resolves", () => {
  const expected = {
    js: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
    py: "python", rb: "ruby", rs: "rust", kt: "kotlin", php: "php",
    scss: "scss", less: "less", sass: "scss", html: "xml", vue: "xml",
    yml: "yaml", toml: "ini", tf: "ini", dockerfile: "dockerfile",
    graphql: "graphql", psql: "sql", tsql: "sql", swift: "swift",
    dart: "dart", groovy: "groovy", lua: "lua", "c++": "cpp", "c#": "csharp",
    ps1: "powershell", sh: "bash", patch: "diff", make: "makefile",
  };
  for (const [label, grammar] of Object.entries(expected)) {
    assert.equal(hl.resolveLanguage(label), grammar, `${label} -> ${hl.resolveLanguage(label)}`);
  }
});

t("unknown labels resolve to null rather than throwing", () => {
  assert.equal(hl.resolveLanguage("definitely-not-a-language"), null);
  assert.equal(hl.resolveLanguage(""), null);
  assert.equal(hl.resolveLanguage(undefined), null);
});

t("known fences are tagged for deferred highlighting", () => {
  const { host } = render("```apex\nInteger x = 1;\n```");
  assert.equal(host.querySelector(".code-block").dataset.grammar, "apex");
});

t("unknown fences are not tagged, and stay escaped", () => {
  const { host } = render("```wat\n<b>x</b>\n```");
  const block = host.querySelector(".code-block");
  assert.equal(block.dataset.grammar, undefined);
  assert.equal(host.querySelector("code").textContent.trim(), "<b>x</b>");
});

t("the fence label is preserved even when the grammar is aliased", () => {
  const { host } = render("```soql\nSELECT Id FROM Account\n```");
  assert.equal(host.querySelector(".code-lang").textContent, "soql");
  assert.equal(host.querySelector(".code-block").dataset.grammar, "apex");
});

/* --- chunked rendering --------------------------------------------------- */
t("chunked and one-shot rendering agree", () => {
  const src = Array.from({ length: 60 }, (_, i) =>
    `## Section ${i}\n\nProse ${i} with \`code${i}\`.\n\n- item a\n- item b\n\n| A | B |\n|---|---|\n| ${i} | x |\n`
  ).join("\n");

  const oneShot = render(src).html;

  const doc = parseDocument(src, "C:\\docs\\note.md", { chunkSize: 20 });
  assert.ok(doc.chunks.length > 3, `expected several chunks, got ${doc.chunks.length}`);
  const streamed = document.createElement("div");
  const cursor = { headingCursor: 0 };
  for (let i = 0; i < doc.chunks.length; i++) {
    const holder = document.createElement("div");
    holder.innerHTML = renderChunk(doc, i);
    enhance(holder, doc, cursor);
    while (holder.firstChild) streamed.appendChild(holder.firstChild);
  }
  assert.equal(streamed.innerHTML, oneShot, "streamed output differs from one-shot");
});

t("chunk boundaries never split a block", () => {
  // A list or table sliced down the middle would render as two broken halves.
  const src = "- a\n- b\n- c\n- d\n- e\n\n| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n";
  const doc = parseDocument(src, "C:\\docs\\note.md", { chunkSize: 1 });
  for (const [from, to] of doc.chunks) {
    let depth = 0;
    for (let i = from; i < to; i++) depth += doc.tokens[i].nesting;
    assert.equal(depth, 0, `chunk ${from}..${to} left nesting at ${depth}`);
  }
});

t("slugs stay unique and ordered across chunks", () => {
  const src = "# Notes\n\ntext\n\n# Notes\n\ntext\n\n# Notes\n";
  const doc = parseDocument(src, "C:\\docs\\note.md", { chunkSize: 1 });
  const host = document.createElement("div");
  const cursor = { headingCursor: 0 };
  for (let i = 0; i < doc.chunks.length; i++) {
    const holder = document.createElement("div");
    holder.innerHTML = renderChunk(doc, i);
    enhance(holder, doc, cursor);
    while (holder.firstChild) host.appendChild(holder.firstChild);
  }
  const slugs = [...host.querySelectorAll("h1")].map((h) => h.dataset.slug);
  assert.deepEqual(slugs, ["notes", "notes-1", "notes-2"]);
});

t("outline is available from the parse, before any DOM exists", () => {
  const doc = parseDocument("# A\n\n## B\n\n### C\n", "C:\\docs\\note.md");
  assert.deepEqual(doc.headings.map((h) => `${h.level}:${h.text}`), ["1:A", "2:B", "3:C"]);
  assert.deepEqual(doc.grammars, []);
});

t("grammars needed by a document are known up front", () => {
  const doc = parseDocument("```apex\nx\n```\n\n```python\ny\n```\n", "C:\\d\\n.md");
  assert.deepEqual([...doc.grammars].sort(), ["apex", "python"]);
});

t("heading text ignores inline markup", () => {
  const doc = parseDocument("# The `pcWsHome` **thing**\n", "C:\\d\\n.md");
  assert.equal(doc.headings[0].text, "The pcWsHome thing");
});

/* --- find ---------------------------------------------------------------- */
t("finder caps runaway match counts but still counts them", () => {
  // A one-character query used to build tens of thousands of elements
  // synchronously and freeze the window.
  const src = Array.from({ length: 3000 }, (_, i) => `e${i}`).join(" ");
  const { host } = render(src);
  const f = new Finder();
  const result = f.search(host, "e");
  assert.equal(result.truncated, true);
  assert.equal(f.marks.length, MARK_LIMIT);
  assert.ok(result.total > MARK_LIMIT, `total ${result.total} should exceed the cap`);
  f.clear();
  assert.equal(host.querySelectorAll("mark").length, 0);
});

t("clear restores the DOM exactly, in one normalize per parent", () => {
  const { host } = render("alpha beta alpha gamma alpha delta alpha\n");
  const before = host.innerHTML;
  const f = new Finder();
  f.search(host, "alpha");
  assert.equal(host.querySelectorAll("mark").length, 4);
  f.clear();
  assert.equal(host.innerHTML, before);
  // A single merged text node, not four fragments left behind.
  assert.equal(host.querySelector("p").childNodes.length, 1);
});

t("repeated search/clear cycles do not accumulate nodes", () => {
  const { host } = render("one two three two one two\n");
  const before = host.innerHTML;
  const f = new Finder();
  for (let i = 0; i < 25; i++) {
    f.search(host, "two");
    f.clear();
  }
  assert.equal(host.innerHTML, before);
});

t("finder skips code-block source and leaves highlighting intact", () => {
  const { host } = render("```js\nconst theValue = theOther();\n```");
  const source = host.querySelector(".code-block").dataset.source;
  const f = new Finder();
  f.search(host, "the");
  assert.equal(host.querySelector(".code-block").dataset.source, source);
  f.clear();
  assert.equal(host.querySelector("pre code").textContent.trim(), "const theValue = theOther();");
});

/* --- launch arguments ----------------------------------------------------- */
t("markdown detection still rejects lookalikes", () => {
  assert.equal(paths.isMarkdownPath("notes.md.txt"), false);
  assert.equal(paths.isMarkdownPath("NOTES.MARKDOWN"), true);
  assert.equal(paths.isMarkdownPath("a.mkd?v=2"), true);
});

let failed = 0;
for (const [status, name, msg] of results) {
  if (status === "FAIL") failed++;
  console.log(`${status === "PASS" ? "  ok  " : "  FAIL"} ${name}${msg ? "\n        " + msg : ""}`);
}
console.log(`\n${results.length - failed}/${results.length} passing`);
process.exit(failed ? 1 : 0);
