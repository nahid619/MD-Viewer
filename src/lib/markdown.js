import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import { convertFileSrc } from "@tauri-apps/api/core";

import { escapeHtml, localName, scrubElement } from "./sanitize.js";
import { highlightWith, loadLanguage, resolveLanguage } from "./highlight.js";
import { isMarkdownPath, resolveRelative } from "./paths.js";

/* ------------------------------------------------------------------ parser */

export const md = new MarkdownIt({
  html: true,
  linkify: true,
  /* Typographer was on in v0.2.6 and was quietly rewriting technical prose:
     (c) -> ©, (r) -> ®, (tm) -> ™, ... -> …, 1--5 -> 1–5, and — worst for a
     viewer used to read documentation about exact-match string constants —
     straight quotes to curly ones. Copying 'Electronic - Clearinghouse' out of
     a rendered document produced Apex that fails a picklist comparison. A
     viewer's job is to show the file, not improve it. */
  typographer: false,
  breaks: false,
});

/**
 * Fenced code blocks.
 *
 * Emitted as escaped plain text with the resolved grammar recorded on the
 * wrapper. Highlighting happens later, in highlightPending(), once the grammar
 * chunk has loaded — that keeps the render pass synchronous and keeps ~190KB
 * of grammars out of the main bundle.
 *
 * This overrides the `fence` renderer rule rather than using MarkdownIt's
 * `highlight` option. That option only skips its own <pre><code> wrapper when
 * the returned string starts with "<pre", so returning a <div> wrapper nests
 * the whole block inside an extra <pre><code>.
 */
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const info = token.info ? md.utils.unescapeAll(token.info).trim() : "";
  const requested = info.split(/\s+/)[0] || "";
  const label = requested || "text";
  const grammar = resolveLanguage(requested);
  const code = token.content;

  // The raw source is stashed on the wrapper so Copy reproduces the file
  // exactly — reading it back off the DOM loses trailing whitespace, can mangle
  // blank lines, and would pick up <mark> elements left by find.
  return (
    `<div class="code-block" data-source="${escapeHtml(code)}"` +
    (grammar ? ` data-grammar="${escapeHtml(grammar)}"` : "") +
    `>` +
    `<div class="code-block-header">` +
    `<span class="code-lang">${escapeHtml(label)}</span>` +
    `<button class="copy-btn" type="button" aria-label="Copy code">` +
    `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">` +
    `<rect x="5.5" y="5.5" width="8" height="8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/>` +
    `<path d="M10.5 5.5v-1a1.5 1.5 0 0 0-1.5-1.5H4a1.5 1.5 0 0 0-1.5 1.5v5A1.5 1.5 0 0 0 4 11h1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>` +
    `</svg><span>Copy</span></button>` +
    `</div>` +
    `<pre><code class="hljs language-${escapeHtml(label)}">${escapeHtml(code)}</code></pre>` +
    `</div>`
  );
};

md.use(taskLists, { enabled: false, label: true });
md.use(calloutPlugin);

/* --------------------------------------------------- GitHub-style callouts */

const CALLOUTS = {
  note: { label: "Note", icon: "i" },
  tip: { label: "Tip", icon: "*" },
  important: { label: "Important", icon: "!" },
  warning: { label: "Warning", icon: "!" },
  caution: { label: "Caution", icon: "!" },
};

/**
 * Turns
 *   > [!WARNING]
 *   > Body text
 * into a styled callout, matching how GitHub renders the same syntax.
 */
function calloutPlugin(mdInstance) {
  mdInstance.core.ruler.after("block", "callouts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "blockquote_open") continue;

      const inline = tokens[i + 2];
      if (!inline || inline.type !== "inline") continue;

      const match = /^\[!(note|tip|important|warning|caution)\][ \t]*([^\n]*)/i.exec(inline.content);
      if (!match) continue;

      const kind = match[1].toLowerCase();
      tokens[i].attrJoin("class", `callout callout-${kind}`);
      tokens[i].meta = { calloutKind: kind, calloutTitle: match[2].trim() };

      // Drop the marker line; the title is rendered from token meta instead.
      const rest = inline.content.replace(/^[^\n]*\n?/, "");
      if (rest.trim()) {
        inline.content = rest;
        inline.children = null;
        state.md.inline.parse(inline.content, state.md, state.env, (inline.children = []));
      } else {
        tokens.splice(i + 1, 3); // paragraph_open, inline, paragraph_close
      }
    }
    return true;
  });

  const defaultOpen =
    mdInstance.renderer.rules.blockquote_open ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  mdInstance.renderer.rules.blockquote_open = function (tokens, idx, options, env, self) {
    const meta = tokens[idx].meta;
    const rendered = defaultOpen(tokens, idx, options, env, self);
    if (!meta?.calloutKind) return rendered;

    const spec = CALLOUTS[meta.calloutKind];
    const title = meta.calloutTitle || spec.label;
    return (
      rendered +
      `<p class="callout-title"><span class="callout-glyph" aria-hidden="true">${spec.icon}</span>${escapeHtml(title)}</p>`
    );
  };
}

/* ---------------------------------------------------------------- slugging */

function slugify(text) {
  return (
    String(text)
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "section"
  );
}

/** Plain text of an inline token, without re-rendering it to HTML. */
function inlineText(token) {
  if (!token) return "";
  if (!token.children || !token.children.length) return token.content || "";
  let out = "";
  for (const child of token.children) {
    if (child.type === "text" || child.type === "code_inline") out += child.content;
    else if (child.type === "softbreak" || child.type === "hardbreak") out += " ";
    else if (child.children) out += inlineText(child);
  }
  return out;
}

/* ------------------------------------------------------------- token pass */

const WORD_RE = /[\p{L}\p{N}'’-]+/gu;

/**
 * Split the token stream into renderable groups.
 *
 * Cuts are only made where block nesting is back to zero, so every chunk is a
 * self-contained sequence of complete blocks — a list or table is never sliced
 * down the middle. `target` is a soft minimum: the current block always
 * finishes before the cut lands.
 */
function chunkTokens(tokens, target) {
  const chunks = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < tokens.length; i++) {
    depth += tokens[i].nesting;
    if (depth === 0 && i - start + 1 >= target) {
      chunks.push([start, i + 1]);
      start = i + 1;
    }
  }
  if (start < tokens.length) chunks.push([start, tokens.length]);
  return chunks.length ? chunks : [[0, tokens.length]];
}

/**
 * Parse markdown once, up front.
 *
 * Returns everything the shell needs to draw itself immediately — outline,
 * word count, the grammars this document will want — plus the token stream and
 * chunk boundaries the renderer walks through afterwards. Parsing a 10,000-line
 * document costs a few hundred milliseconds; building its DOM costs several
 * times that, which is why the two are separated.
 *
 * @param {string} raw
 * @param {string} filePath
 * @param {{chunkSize?: number}} [options]
 */
export function parseDocument(raw, filePath, options = {}) {
  const env = {};
  const tokens = md.parse(String(raw ?? ""), env);

  const headings = [];
  const slugs = [];
  const seen = new Map();
  const grammars = new Set();
  let words = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];

    if (token.type === "heading_open") {
      const text = inlineText(tokens[i + 1]).trim();
      let slug = token.attrGet("id") || slugify(text);
      if (seen.has(slug)) {
        const n = seen.get(slug) + 1;
        seen.set(slug, n);
        slug = `${slug}-${n}`;
      } else {
        seen.set(slug, 0);
      }
      slugs.push(slug);
      headings.push({ level: Number(token.tag[1]), text, slug });
      continue;
    }

    if (token.type === "fence" || token.type === "code_block") {
      words += (token.content.match(WORD_RE) || []).length;
      if (token.type === "fence") {
        const requested = (token.info ? md.utils.unescapeAll(token.info).trim() : "").split(/\s+/)[0];
        const grammar = resolveLanguage(requested);
        if (grammar) grammars.add(grammar);
      }
      continue;
    }

    if (token.type === "inline") {
      words += (token.content.match(WORD_RE) || []).length;
    }
  }

  return {
    tokens,
    env,
    headings,
    slugs,
    words,
    grammars: [...grammars],
    chunks: chunkTokens(tokens, options.chunkSize ?? 400),
    filePath,
  };
}

/** Render one chunk of a parsed document to an HTML string. */
export function renderChunk(doc, index) {
  const [from, to] = doc.chunks[index];
  return md.renderer.render(doc.tokens.slice(from, to), md.options, doc.env);
}

/* --------------------------------------------------- single-pass DOM fixup */

/**
 * Elements that get a `data-block` index — the stable identity a restored
 * reading position points at.
 *
 * The token stream is deterministic: the same file text always produces the
 * same blocks in the same order, whatever the window width, zoom level or DPI
 * happens to be. So "the 14th block" survives everything a pixel offset didn't,
 * and restoring means scrolling to a real element rather than replaying a
 * measurement taken under conditions that no longer hold.
 *
 * Nested blocks are stamped too (a `li` inside a `ul`, a `p` inside a
 * blockquote), which is what takes the precision from "the right section" to
 * "the right paragraph".
 */
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "caption", "dd", "details",
  "div", "dl", "dt", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section",
  "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

/**
 * Sanitize and enhance a freshly parsed subtree in one traversal.
 *
 * v0.2.6 walked the tree once for sanitising and then ran four separate
 * querySelectorAll passes for headings, images, links and tables. On a
 * 10,000-line document that repeated work measured ~350ms on its own. This does
 * all of it in a single TreeWalker.
 *
 * @param {ParentNode} root       container holding the chunk's nodes
 * @param {object} doc            the parseDocument() result
 * @param {{headingCursor: number, blockCursor?: number}} cursor  mutable,
 *        carried across chunks so slugs and block indices stay in document
 *        order
 */
export function enhance(root, doc, cursor) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  const doomed = [];
  const headings = [];
  const tables = [];
  // The one-shot renderer and the test harness pass a cursor without this.
  if (typeof cursor.blockCursor !== "number") cursor.blockCursor = 0;

  while (walker.nextNode()) {
    const el = walker.currentNode;

    if (scrubElement(el)) {
      doomed.push(el);
      continue;
    }

    const name = localName(el);

    // Stamped before the per-kind branches below, every one of which continues.
    if (BLOCK_TAGS.has(name)) el.dataset.block = String(cursor.blockCursor++);

    if (name.length === 2 && name[0] === "h" && name[1] >= "1" && name[1] <= "6") {
      headings.push(el);
      continue;
    }

    if (name === "img") {
      // Local images need the asset protocol — a plain relative src resolves
      // against the bundle root and silently 404s.
      const src = el.getAttribute("src") || "";
      el.setAttribute("loading", "lazy");
      el.setAttribute("decoding", "async");
      if (!/^(https?:|data:|asset:|http:\/\/asset\.)/i.test(src)) {
        const resolved = resolveRelative(doc.filePath, src);
        if (resolved) {
          try {
            el.setAttribute("src", convertFileSrc(resolved));
          } catch {
            /* outside Tauri there is no asset protocol; leave the src alone */
          }
        }
      }
      continue;
    }

    if (name === "a" && el.hasAttribute("href")) {
      // Tag links so the click handler in main.js knows what to do with them
      // without re-parsing every href at click time.
      const href = el.getAttribute("href");
      if (href.startsWith("#")) el.dataset.linkType = "anchor";
      else if (/^(https?:|mailto:|tel:)/i.test(href)) {
        el.dataset.linkType = "external";
        el.setAttribute("title", href);
      } else if (isMarkdownPath(href)) el.dataset.linkType = "markdown";
      else el.dataset.linkType = "file";
      continue;
    }

    if (name === "table") tables.push(el);
  }

  for (const el of doomed) el.remove();

  // Mutations are applied after the walk so the walker never has to reason
  // about a tree that changed under it.
  for (const heading of headings) {
    const slug = doc.slugs[cursor.headingCursor++] ?? slugify(heading.textContent);
    /* `data-slug`, not `id`. Every pane lives in the same document, so five
       tabs each containing "## Overview" produced five elements sharing
       id="overview" — invalid HTML, and any document-level lookup picked
       whichever came first. Lookups are scoped to a pane and go through
       [data-slug] now. */
    heading.dataset.slug = slug;
    const anchor = document.createElement("a");
    anchor.className = "heading-anchor";
    anchor.href = `#${slug}`;
    anchor.dataset.linkType = "anchor";
    anchor.setAttribute("aria-label", `Link to “${heading.textContent.trim()}”`);
    anchor.textContent = "#";
    heading.appendChild(anchor);
  }

  // Wide tables scroll inside their own box rather than stretching the page.
  for (const table of tables) {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "Table");
    table.replaceWith(wrap);
    wrap.appendChild(table);
  }

  return root;
}

/* --------------------------------------------------- deferred highlighting */

/**
 * Upgrade the plain code blocks under `root` once their grammars are available.
 *
 * Applied in small batches so a document with hundreds of fences doesn't hold
 * the main thread. `shouldStop` lets the caller abandon the work when the tab
 * is closed or reloaded out from under it.
 *
 * @param {ParentNode} root
 * @param {{shouldStop?: () => boolean, batch?: number}} [options]
 */
export async function highlightPending(root, options = {}) {
  const { shouldStop = () => false, batch = 25 } = options;
  const blocks = [...root.querySelectorAll(".code-block[data-grammar]")];
  if (!blocks.length) return;

  /** @type {Map<string, Element[]>} */
  const byGrammar = new Map();
  for (const block of blocks) {
    const grammar = block.dataset.grammar;
    if (!byGrammar.has(grammar)) byGrammar.set(grammar, []);
    byGrammar.get(grammar).push(block);
  }

  for (const [grammar, group] of byGrammar) {
    if (shouldStop()) return;
    const ready = await loadLanguage(grammar);
    if (!ready || shouldStop()) continue;

    for (let i = 0; i < group.length; i += batch) {
      if (shouldStop()) return;
      for (const block of group.slice(i, i + batch)) {
        const code = block.querySelector("pre > code");
        if (!code) continue;
        const html = highlightWith(ready, block.dataset.source ?? code.textContent);
        if (html !== null) {
          code.innerHTML = html;
          delete block.dataset.grammar;
        }
      }
      // Yield between batches so scrolling stays smooth while colour lands.
      if (i + batch < group.length) await new Promise((r) => setTimeout(r, 0));
    }
  }
}

/* ------------------------------------------------------- one-shot renderer */

/**
 * Render a whole document synchronously. Kept for small documents, the browser
 * preview path, and the test suite; main.js uses the chunked path for anything
 * large.
 *
 * @returns {{ fragment: DocumentFragment, headings: Array, words: number }}
 */
export function renderMarkdown(raw, filePath) {
  const doc = parseDocument(raw, filePath, { chunkSize: Infinity });
  const host = document.createElement("div");
  host.innerHTML = renderChunk(doc, 0);
  enhance(host, doc, { headingCursor: 0 });

  const fragment = document.createDocumentFragment();
  while (host.firstChild) fragment.appendChild(host.firstChild);
  return { fragment, headings: doc.headings, words: doc.words, doc };
}
