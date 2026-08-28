import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.NodeFilter = dom.window.NodeFilter; globalThis.DocumentFragment = dom.window.DocumentFragment;
globalThis.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, "\\$&") };
dom.window.Element.prototype.scrollIntoView = function () {};
dom.window.__TAURI_INTERNALS__ = { convertFileSrc: (p) => p };
globalThis.__TAURI_INTERNALS__ = dom.window.__TAURI_INTERNALS__;
const { parseDocument, renderChunk, enhance, renderMarkdown } = await import("../src/lib/markdown.js");
const { Finder } = await import("../src/lib/find.js");

function makeDoc(lines){const o=[];for(let i=0;i<lines/10;i++){o.push(`## Section ${i}`,"",
 `Prose with \`inline_${i}\` and [link](https://e.com/${i}).`,"","```apex",
 `Integer f${i}(Integer a){ return a + ${i}; }`,"```","","| A | B | C |","|---|---|---|",`| ${i} | v${i} | n${i} |`,"");}
 return o.join("\n");}

const chunked = (src) => {
  const doc = parseDocument(src, "C:\\d\\n.md");
  const host = document.createElement("div");
  const cursor = { headingCursor: 0 };
  const t = performance.now();
  let first = 0;
  for (let i = 0; i < doc.chunks.length; i++) {
    const h = document.createElement("div");
    h.innerHTML = renderChunk(doc, i);
    enhance(h, doc, cursor);
    while (h.firstChild) host.appendChild(h.firstChild);
    if (i === 0) first = performance.now() - t;
  }
  return { first, total: performance.now() - t, chunks: doc.chunks.length, headings: doc.headings.length };
};

// Warm the JIT so neither path gets an unfair first run.
for (let i = 0; i < 3; i++) { chunked(makeDoc(500)); renderMarkdown(makeDoc(500), "C:\\d\\n.md"); }

console.log("jsdom numbers — Chromium is much faster in absolute terms, but the shape holds.\n");
console.log("lines  | v0.2.6 one-shot | v0.3.0 first paint | v0.3.0 complete | outline ready");
console.log("-------|-----------------|--------------------|-----------------|--------------");
for (const n of [2000, 10000, 30000]) {
  const src = makeDoc(n);
  let t = performance.now(); renderMarkdown(src, "C:\\d\\n.md"); const old = performance.now() - t;
  t = performance.now(); const doc = parseDocument(src, "C:\\d\\n.md"); const parse = performance.now() - t;
  const now = chunked(src);
  console.log(`${String(n).padStart(6)} | ${(old.toFixed(0)+"ms").padStart(15)} | ${(now.first.toFixed(0)+"ms").padStart(18)} | ${(now.total.toFixed(0)+"ms").padStart(15)} | ${(parse.toFixed(0)+"ms").padStart(13)}`);
}

console.log("\nFind:");
const words = Array.from({length:2000},(_,i)=>`word${i} the fox`).join(" ");
const h = document.createElement("div");
h.appendChild(renderMarkdown(`# B\n\n${words}\n`, "C:\\d\\n.md").fragment);
const f = new Finder();
const r = f.search(h, "the");
const marks = f.marks.length;
let t = performance.now(); f.clear(); const tClear = performance.now() - t;
console.log(`  "the": ${r.total} matches / ${marks} marks -> clear ${tClear.toFixed(0)}ms  (v0.2.6: 2894ms)`);

const many = document.createElement("div");
many.appendChild(renderMarkdown(Array.from({length:6000},(_,i)=>`e${i}`).join(" "), "C:\\d\\n.md").fragment);
const f2 = new Finder();
t = performance.now(); const res = f2.search(many, "e"); const tS = performance.now() - t;
const m2 = f2.marks.length;
t = performance.now(); f2.clear(); const tC = performance.now() - t;
console.log(`  "e"  : ${res.total} matches / ${m2} marks (capped) -> search ${tS.toFixed(0)}ms, clear ${tC.toFixed(0)}ms`);
