/**
 * Boot test — runs the *built* bundle in jsdom with no Tauri present.
 *
 * This exists because of a real failure: `getCurrentWebview()` was called at
 * module scope, so opening the dev server in a browser threw a TypeError
 * before the startup code ran. The window rendered unstyled and inert, and
 * nothing in the existing unit tests caught it.
 *
 *   npm run build && npm run test:boot
 */

import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const DIST = path.join(process.cwd(), "dist");

if (!fs.existsSync(path.join(DIST, "index.html"))) {
  console.error("dist/ not found — run `npm run build` first.");
  process.exit(1);
}

const html = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
// The build is code-split now (one chunk per syntax-highlighting grammar), so
// "the first .js in assets/" picks an arbitrary grammar. Take the entry.
const bundle = fs
  .readdirSync(path.join(DIST, "assets"))
  .find((f) => /^index-.*\.js$/.test(f));
if (!bundle) {
  console.error("no entry bundle in dist/assets — run `npm run build` first.");
  process.exit(1);
}
/* jsdom can't evaluate an ES module, and the code-split build references
   `import.meta.url` to resolve its lazily loaded grammar chunks. Substituting a
   literal lets `window.eval` parse the bundle. Nothing at boot actually calls
   the dynamic imports — a grammar is only fetched once a document containing
   that fence is rendered — so this doesn't paper over anything the test cares
   about, which is whether the bundle runs at all with no Tauri globals. */
const BASE = `http://localhost:1420/assets/${bundle}`;
const js = fs
  .readFileSync(path.join(DIST, "assets", bundle), "utf8")
  .replace(/import\.meta\.resolve/g, "((s) => String(s))")
  .replace(/import\.meta\.url/g, JSON.stringify(BASE));

const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ""), {
  url: "http://localhost:1420",
  pretendToBeVisual: true,
  runScripts: "outside-only",
});
const { window } = dom;
const doc = window.document;

// Shims for the handful of things jsdom lacks but WebView2 has.
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
window.CSS = { escape: (s) => String(s) };
window.Element.prototype.scrollIntoView = function () {};

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log("  ok  ", name);
  } catch (error) {
    failures += 1;
    console.log("  FAIL", name, "-", error.message);
  }
}

let bootError = null;
try {
  window.eval(js);
} catch (error) {
  bootError = error;
}

check("bundle boots with no Tauri globals", () => {
  assert.equal(bootError, null, bootError ? `${bootError.name}: ${bootError.message}` : "");
});

check("stylesheet is linked from the document", () => {
  assert.ok(doc.querySelector('link[rel="stylesheet"]'));
});

check("empty state is revealed at startup", () => {
  assert.ok(doc.getElementById("empty-state").classList.contains("visible"));
});

check("theme and zoom are applied at startup", () => {
  assert.ok(["dark", "light"].includes(doc.documentElement.dataset.theme));
  assert.equal(doc.documentElement.style.getPropertyValue("--zoom"), "1");
});

check("content width defaults to full and cycles", () => {
  assert.equal(doc.documentElement.dataset.width, "full");
  doc.getElementById("width-btn").click();
  assert.equal(doc.documentElement.dataset.width, "wide");
  doc.getElementById("width-btn").click();
  assert.equal(doc.documentElement.dataset.width, "reading");
  doc.getElementById("width-btn").click();
  assert.equal(doc.documentElement.dataset.width, "full");
});

const drop = new window.Event("drop", { bubbles: true, cancelable: true });
Object.defineProperty(drop, "dataTransfer", {
  value: {
    files: [
      {
        name: "notes.md",
        text: async () => "# Hello\n\nSome **text** here.\n\n## Second\n",
      },
    ],
  },
});
window.dispatchEvent(drop);

setTimeout(() => {
  check("dropping a file opens a tab", () => {
    assert.equal(doc.querySelectorAll("#tabbar .tab").length, 1);
    assert.equal(doc.querySelector(".tab-name").textContent, "notes.md");
  });

  check("dropped content renders with an outline", () => {
    assert.equal(doc.querySelector(".md-body h1").textContent.replace("#", ""), "Hello");
    assert.equal(doc.querySelectorAll(".outline-item").length, 2);
  });

  check("Ctrl+O reaches the fallback picker", () => {
    let clicked = false;
    doc.getElementById("file-fallback").addEventListener("click", () => {
      clicked = true;
    });
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "o", ctrlKey: true, bubbles: true }),
    );
    assert.ok(clicked);
  });

  check("Ctrl+0 resets zoom", () => {
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "0",
        code: "Digit0",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    assert.equal(doc.getElementById("toast").textContent, "Zoom 100%");
  });

  console.log(failures === 0 ? "\nboot: all checks passed" : `\nboot: ${failures} failing`);
  process.exit(failures === 0 ? 0 : 1);
}, 250);
