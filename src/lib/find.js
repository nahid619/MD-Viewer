/**
 * In-document find. WebView2 gives us no built-in Ctrl+F, so a viewer without
 * this is effectively unsearchable once a document gets long.
 *
 * Implementation note: matches are wrapped in <mark> and unwrapped on clear,
 * rather than using the CSS Custom Highlight API, so behaviour doesn't depend
 * on the WebView2 version the user happens to have.
 *
 * Two performance fixes over v0.2.6, both of which showed up as multi-second
 * freezes while typing in a 7,000-word document:
 *
 *   1. clear() called parentNode.normalize() once per mark. normalize() walks
 *      every child of that parent, so N marks under one paragraph cost O(N²).
 *      Measured at 2,000 marks: 2,894ms before, 370ms after batching — and
 *      search() calls clear() first, so every keystroke paid it.
 *
 *   2. There was no ceiling on match count. A one- or two-character query
 *      against a long document built tens of thousands of elements
 *      synchronously. Matches are now capped; the count reports the true total
 *      so you still know how many there are.
 */

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "MARK", "TEXTAREA"]);

/** Word characters for the whole-word option — letters, digits and underscore,
 *  Unicode-aware so `naive` and CJK behave like words rather than boundaries. */
const WORD_RE = /[\p{L}\p{N}_]/u;

/** Above this, we stop creating elements. High enough that a real search is
 *  never truncated, low enough that "e" doesn't lock the window. */
export const MARK_LIMIT = 2000;

function isWordChar(ch) {
  return typeof ch === "string" && WORD_RE.test(ch);
}

export class Finder {
  constructor() {
    this.marks = [];
    this.index = -1;
    this.root = null;
    this.query = "";
    /** True when the document held more matches than we were willing to mark. */
    this.truncated = false;
    /** Real match count, which can exceed marks.length when truncated. */
    this.total = 0;
    this.options = { caseSensitive: false, wholeWord: false };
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
    this.index = -1;
    this.query = "";
    this.truncated = false;
    this.total = 0;
  }

  /**
   * @param {HTMLElement|null} root
   * @param {string} query
   * @param {{caseSensitive?: boolean, wholeWord?: boolean}} [options]
   * @returns {{ total: number, current: number, truncated: boolean }}
   */
  search(root, query, options = {}) {
    this.clear();
    this.root = root;
    this.query = query;
    this.options = {
      caseSensitive: Boolean(options.caseSensitive),
      wholeWord: Boolean(options.wholeWord),
    };
    if (!root || query.length < 1) return { total: 0, current: 0, truncated: false };

    const { caseSensitive, wholeWord } = this.options;
    const needle = caseSensitive ? query : query.toLowerCase();

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(node.parentNode?.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const targets = [];
    while (walker.nextNode()) targets.push(walker.currentNode);

    let total = 0;

    for (const node of targets) {
      const original = node.nodeValue;
      const haystack = caseSensitive ? original : original.toLowerCase();

      // Collect hit offsets first, so a node whose only candidates were
      // rejected by whole-word is left untouched rather than being rebuilt
      // into an identical fragment on every keystroke.
      const hits = [];
      let from = 0;
      let hit = haystack.indexOf(needle, from);
      while (hit !== -1) {
        const before = original[hit - 1];
        const after = original[hit + needle.length];
        if (!wholeWord || (!isWordChar(before) && !isWordChar(after))) hits.push(hit);
        from = hit + Math.max(1, needle.length);
        hit = haystack.indexOf(needle, from);
      }
      total += hits.length;
      if (!hits.length) continue;

      // Past the cap we keep counting but stop building DOM. Counting is a
      // string scan; marking is layout.
      if (this.marks.length >= MARK_LIMIT) {
        this.truncated = true;
        continue;
      }

      const frag = document.createDocumentFragment();
      let cursor = 0;
      for (const start of hits) {
        if (this.marks.length >= MARK_LIMIT) {
          this.truncated = true;
          break;
        }
        if (start > cursor) frag.appendChild(document.createTextNode(original.slice(cursor, start)));
        const mark = document.createElement("mark");
        mark.className = "find-hit";
        mark.textContent = original.slice(start, start + needle.length);
        frag.appendChild(mark);
        this.marks.push(mark);
        cursor = start + needle.length;
      }
      if (cursor < original.length) {
        frag.appendChild(document.createTextNode(original.slice(cursor)));
      }
      node.parentNode.replaceChild(frag, node);
    }

    this.total = total;
    if (this.marks.length) this.step(0);
    return { total, current: this.marks.length ? 1 : 0, truncated: this.truncated };
  }

  /** @param {number} delta 0 = first hit, +1 = next, -1 = previous */
  step(delta) {
    if (!this.marks.length) return 0;
    if (this.index >= 0) this.marks[this.index]?.classList.remove("find-hit-active");
    this.index = delta === 0 ? 0 : (this.index + delta + this.marks.length) % this.marks.length;
    const mark = this.marks[this.index];
    mark.classList.add("find-hit-active");
    // `inline: "nearest"` is the default, but spelling it out matters here: the
    // panes are horizontally scrollable, and an implicit horizontal scroll to a
    // match inside a wide code block drags the whole view sideways.
    mark.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    return this.index + 1;
  }
}
