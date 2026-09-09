/**
 * In-document find. WebView2 gives us no built-in Ctrl+F, so a viewer without
 * this is effectively unsearchable once a document gets long.
 *
 * Implementation note: matches are wrapped in <mark> and unwrapped on clear,
 * rather than using the CSS Custom Highlight API, so behaviour doesn't depend
 * on the WebView2 version the user happens to have.
 *
 * v0.4.0 replaced the search itself. Every version up to 0.3.0 matched inside
 * one text node at a time, which meant the *rendered* document was never
 * really what got searched:
 *
 *   1. Inline markup splits a sentence into several text nodes. `the **bold**
 *      word` is three of them, so the query `the bold word` matched nothing —
 *      and inside a highlighted code block, where every token is its own
 *      <span>, almost any multi-token query failed.
 *   2. Markdown wraps prose in the source file. A paragraph broken over two
 *      lines renders as one line but keeps the newline in its text node, so
 *      `left right` never matched `left\nright`.
 *   3. Chrome was searchable. Every fence carries a language label ("text" when
 *      it has none) and a Copy button, and every heading a "#" anchor — so
 *      `text` hit every unlabelled code block and `copy` hit every fence.
 *
 * The fix is to search a flattened, whitespace-normalised projection of the
 * pane, keeping a per-character map back into the DOM, and to wrap each match
 * through that map — one <mark> per text node the match crosses. Block
 * boundaries become newlines in the projection, so a phrase still cannot match
 * across two paragraphs or two table cells.
 *
 * Two performance fixes from v0.3.0 are kept:
 *
 *   1. clear() called parentNode.normalize() once per mark. normalize() walks
 *      every child of that parent, so N marks under one parent cost O(N²).
 *      Measured at 2,000 marks: 2,894ms before, 370ms after batching — and
 *      search() calls clear() first, so every keystroke paid it.
 *
 *   2. There was no ceiling on match count. A one- or two-character query
 *      against a long document built tens of thousands of elements
 *      synchronously. Marks are capped; the count reports the true total so you
 *      still know how many there are.
 */

/** Subtrees with no searchable content: script/style payloads, form controls,
 *  SVG icon guts, and marks left by a previous pass. */
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "BUTTON",
  "MARK",
  "SVG",
]);

/** Application chrome that renders as text but isn't part of the document:
 *  fence headers (language label + Copy), the "#" beside every heading, the
 *  callout glyph, and our own placeholder and error notes. Searching these is
 *  what made `text` and `copy` match every code block. */
const SKIP_CLASSES = [
  "code-block-header",
  "code-lang",
  "copy-btn",
  "heading-anchor",
  "callout-glyph",
  "pane-pending",
  "load-error",
];

/** Elements that start a new line of reading. Each contributes a newline to the
 *  projection, which is what stops a phrase matching across a paragraph or a
 *  table-cell boundary. */
const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "CAPTION",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

/** Word characters for the whole-word option — letters, digits and underscore,
 *  Unicode-aware so `naive` and CJK behave like words rather than boundaries. */
const WORD_RE = /[\p{L}\p{N}_]/u;

/** Collapsed to a single space in the projection. Includes NBSP, which reads as
 *  a space but never matched one before. */
const SPACE_RE = /[ \t\n\r\f\v\u00a0\u2007\u202f]/;

/** DOCUMENT_POSITION_FOLLOWING. Spelled out because `Node` is not a global in
 *  the jsdom harness the tests run in. */
const FOLLOWING = 4;

/** Above this, we stop creating elements. High enough that a real search is
 *  never truncated, low enough that "e" doesn't lock the window. */
export const MARK_LIMIT = 2000;

function isWordChar(ch) {
  return typeof ch === "string" && WORD_RE.test(ch);
}

function isSkipped(element) {
  const tag = element.tagName ? element.tagName.toUpperCase() : "";
  if (SKIP_TAGS.has(tag)) return true;
  const list = element.classList;
  if (!list || !list.length) return false;
  for (const name of SKIP_CLASSES) if (list.contains(name)) return true;
  return false;
}

/**
 * Flatten `root` into one searchable string plus a map back into the DOM.
 *
 * Runs of whitespace collapse to a single space, so the projection matches what
 * the reader sees rather than how the markdown happened to be wrapped. Every
 * projected character remembers the text node and source offset it came from,
 * which is what lets a match crossing `<strong>` or a highlight `<span>` be
 * wrapped correctly.
 *
 * @param {ParentNode} root
 * @returns {{ text: string, segments: Array<{node: Text, start: number, offsets: Int32Array}> }}
 */
function project(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === 3) {
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
      // FILTER_REJECT on an element prunes its whole subtree, which is the
      // point: a rejected <button> takes its label with it.
      return isSkipped(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });

  const pieces = [];
  const segments = [];
  let length = 0;
  let started = false;
  let pendingSpace = false;
  let atBoundary = true;

  while (walker.nextNode()) {
    const node = walker.currentNode;

    if (node.nodeType === 1) {
      const tag = node.tagName ? node.tagName.toUpperCase() : "";
      if (tag === "BR") {
        // A hard break reads as a space, not as a new block.
        if (started) pendingSpace = true;
        continue;
      }
      if (BLOCK_TAGS.has(tag) && started && !atBoundary) {
        pieces.push("\n");
        length += 1;
        atBoundary = true;
        pendingSpace = false;
      }
      continue;
    }

    const raw = node.nodeValue;
    let chars = "";
    const offsets = [];

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (SPACE_RE.test(ch)) {
        if (started) pendingSpace = true;
        continue;
      }
      if (pendingSpace && !atBoundary) {
        chars += " ";
        offsets.push(i);
      }
      chars += ch;
      offsets.push(i);
      pendingSpace = false;
      atBoundary = false;
      started = true;
    }

    if (!chars) continue;

    segments.push({ node, start: length, offsets: Int32Array.from(offsets) });
    pieces.push(chars);
    length += chars.length;
  }

  return { text: pieces.join(""), segments };
}

/** Index of the segment containing projected offset `at`, or -1 for a block
 *  boundary, which belongs to no text node. */
function segmentAt(segments, at) {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const segment = segments[mid];
    if (at < segment.start) hi = mid - 1;
    else if (at >= segment.start + segment.offsets.length) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Collapse a query the same way the document was collapsed, so a typed space
 *  matches a newline in the source file. */
function normalizeQuery(query) {
  let out = "";
  let space = false;
  for (const ch of String(query ?? "")) {
    if (SPACE_RE.test(ch)) {
      space = out.length > 0;
      continue;
    }
    if (space) out += " ";
    space = false;
    out += ch;
  }
  return out;
}

/** Open any collapsed <details> between `node` and `root`, so stepping to a
 *  match inside one doesn't scroll to something that cannot be seen. */
function reveal(node, root) {
  let current = node.parentElement;
  while (current && current !== root) {
    if (current.tagName === "DETAILS" && !current.open) current.open = true;
    current = current.parentElement;
  }
}

export class Finder {
  constructor() {
    /** Every <mark> in the document, in no particular order — clear()'s input. */
    this.marks = [];
    /** One entry per match, in document order. Each holds the marks that match
     *  spans, which is more than one when it crosses inline markup. */
    this.groups = [];
    this.index = -1;
    this.root = null;
    this.query = "";
    /** True when the document held more matches than we were willing to mark. */
    this.truncated = false;
    /** Real match count, which can exceed groups.length when truncated. */
    this.total = 0;
    this.options = { caseSensitive: false, wholeWord: false };
  }

  /** Matches actually highlighted and navigable. */
  get shown() {
    return this.groups.length;
  }

  clear() {
    // Unwrap every mark first, remembering which parents were touched, then
    // normalise each of those parents exactly once. Doing it per mark is the
    // quadratic path this replaces.
    const parents = new Set();
    for (const mark of this.marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parents.add(parent);
    }
    for (const parent of parents) {
      try {
        parent.normalize();
      } catch {
        /* detached during a reload; nothing to merge */
      }
    }
    this.marks = [];
    this.groups = [];
    this.index = -1;
    this.query = "";
    this.truncated = false;
    this.total = 0;
  }

  /**
   * @param {HTMLElement|null} root
   * @param {string} query
   * @param {{caseSensitive?: boolean, wholeWord?: boolean,
   *          select?: number, scroll?: boolean}} [options]
   * @returns {{ total: number, shown: number, current: number, truncated: boolean }}
   */
  search(root, query, options = {}) {
    this.clear();
    this.root = root;
    this.query = query;
    this.options = {
      caseSensitive: Boolean(options.caseSensitive),
      wholeWord: Boolean(options.wholeWord),
    };

    const needle = normalizeQuery(query);
    const miss = { total: 0, shown: 0, current: 0, truncated: false };
    if (!root || !needle) return miss;

    const { caseSensitive, wholeWord } = this.options;
    const { text, segments } = project(root);
    if (!segments.length) return miss;

    const haystack = caseSensitive ? text : text.toLowerCase();
    const target = caseSensitive ? needle : needle.toLowerCase();

    /* Pass one: count every match against the projection. Counting is a string
       scan; marking is layout, so the cap applies only to the second pass. */
    const hits = [];
    let total = 0;
    let from = 0;
    let at = haystack.indexOf(target, from);
    while (at !== -1) {
      const before = text[at - 1];
      const after = text[at + target.length];
      if (!wholeWord || (!isWordChar(before) && !isWordChar(after))) {
        total += 1;
        if (hits.length < MARK_LIMIT) hits.push(at);
        else this.truncated = true;
      }
      from = at + Math.max(1, target.length);
      at = haystack.indexOf(target, from);
    }

    /* Pass two: turn projected ranges back into per-text-node slices. A match
       spanning <strong> or a highlight <span> yields one slice per node. */
    /** @type {Map<Text, Array<{from: number, to: number, group: number}>>} */
    const byNode = new Map();
    const groups = [];

    for (const start of hits) {
      const end = start + target.length;
      const first = segmentAt(segments, start);
      if (first === -1) continue;
      const group = [];
      groups.push(group);

      for (let s = first; s < segments.length; s++) {
        const segment = segments[s];
        if (segment.start >= end) break;
        const localFrom = Math.max(0, start - segment.start);
        const localTo = Math.min(segment.offsets.length, end - segment.start);
        if (localTo <= localFrom) continue;
        // `+ 1` because an offset records the first source character of a
        // projected character; the slice has to include that character itself.
        if (!byNode.has(segment.node)) byNode.set(segment.node, []);
        byNode.get(segment.node).push({
          from: segment.offsets[localFrom],
          to: segment.offsets[localTo - 1] + 1,
          group: groups.length - 1,
        });
      }
    }

    /* Pass three: wrap. Slices inside one node are applied back to front, so
       splitting the node never invalidates an offset still to be used. */
    for (const [node, slices] of byNode) {
      slices.sort((a, b) => b.from - a.from);
      let boundary = node.length;
      for (const slice of slices) {
        const to = Math.min(slice.to, boundary);
        if (slice.from >= to) continue; // touching or overlapping; skip
        if (to < node.length) node.splitText(to);
        const piece = node.splitText(slice.from);
        const mark = document.createElement("mark");
        mark.className = "find-hit";
        mark.textContent = piece.data;
        piece.parentNode.replaceChild(mark, piece);
        this.marks.push(mark);
        groups[slice.group].push(mark);
        boundary = slice.from;
      }
    }

    /* Wrapping ran per node, so a multi-node match collected its marks out of
       order. Put each group back into document order for step(). */
    for (const group of groups) {
      if (group.length > 1) {
        group.sort((a, b) => (a.compareDocumentPosition(b) & FOLLOWING ? -1 : 1));
      }
    }

    this.groups = groups.filter((group) => group.length);
    this.total = total;

    const select = Number.isInteger(options.select) ? options.select : 0;
    const current = this.groups.length
      ? this.stepTo(select, { scroll: options.scroll !== false })
      : 0;

    return { total, shown: this.groups.length, current, truncated: this.truncated };
  }

  /** @param {number} delta 0 = first hit, +1 = next, -1 = previous */
  step(delta) {
    if (!this.groups.length) return 0;
    const next = delta === 0 ? 0 : (this.index + delta + this.groups.length) % this.groups.length;
    return this.stepTo(next);
  }

  /**
   * Move to an absolute match, clamped into range. Used by step(), and by the
   * re-search that follows deferred syntax highlighting — which has to land on
   * the match the reader was already on, without yanking the view.
   *
   * @param {number} index
   * @param {{scroll?: boolean}} [options]
   */
  stepTo(index, { scroll = true } = {}) {
    if (!this.groups.length) return 0;
    if (this.index >= 0) {
      for (const mark of this.groups[this.index] ?? []) {
        mark.classList.remove("find-hit-active");
      }
    }
    const count = this.groups.length;
    this.index = Math.min(count - 1, Math.max(0, Number.isInteger(index) ? index : 0));
    const group = this.groups[this.index];
    for (const mark of group) mark.classList.add("find-hit-active");

    if (scroll) {
      const first = group[0];
      reveal(first, this.root);
      // `inline: "nearest"` is the default, but spelling it out matters here:
      // the panes are horizontally scrollable, and an implicit horizontal
      // scroll to a match inside a wide code block drags the whole view
      // sideways.
      first.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    }
    return this.index + 1;
  }
}
