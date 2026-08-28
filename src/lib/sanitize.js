/**
 * Minimal, dependency-free HTML hardening for rendered markdown.
 *
 * Why this exists: markdown-it is configured with `html: true` (so that docs
 * containing real HTML — <details>, <kbd>, <sub> — render properly). That means
 * a markdown file is, effectively, an HTML file. Since this app can read any
 * file on disk over the Tauri bridge, a hostile .md file could otherwise run
 * <script> and exfiltrate whatever it likes. We keep the useful HTML and drop
 * the executable parts.
 *
 * v0.2.6 had two holes, both fixed here:
 *
 *   1. Tag names were compared against an uppercase set. HTML elements report
 *      `tagName` uppercased, but *SVG and MathML elements report it in their
 *      original case* — so `<svg><script>` and `<svg><style>` walked straight
 *      through. The CSP stopped the script from executing, but `style-src`
 *      allows 'unsafe-inline', which made `<svg><style>` a working
 *      CSS-injection primitive from any untrusted file.
 *
 *   2. The `style` attribute was never stripped. Combined with a CSP that
 *      permits remote images, `style="background:url(https://…)"` is a working
 *      beacon, and `position:fixed;inset:0` can cover the whole UI.
 */

/* Compared against the *lowercased local name*, which is namespace-agnostic. */
const BLOCKED_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "meta",
  "link",
  "form",
  "template",
  "noscript",
  "portal",
  "slot",
]);

/* Attributes that take a URL. Checked case-insensitively and namespace-blind:
   SVG's `xlink:href` reports as `xlink:href`, plain `href` in SVG 2. */
const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "formaction", "data", "poster"]);

/* Presentational attributes we refuse outright. `style` is the important one;
   the rest are legacy vectors that no legitimate markdown needs. */
const BLOCKED_ATTRS = new Set(["style", "srcset", "background", "dynsrc", "lowsrc", "ping"]);

// Only these URL schemes may appear in href/src. Anything else (javascript:,
// vbscript:, data: with a non-image payload) is dropped.
const SAFE_SCHEMES = /^(https?:|mailto:|tel:|#|\/|\.|[^:]*$)/i;

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Namespace-safe element name: always the lowercase local name. */
export function localName(el) {
  return String(el.localName || el.tagName || "").toLowerCase();
}

function isSafeUrl(value) {
  const v = String(value).trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  if (/^data:image\/(png|jpe?g|gif|webp|avif);/i.test(v)) return true;
  return SAFE_SCHEMES.test(v);
}

/**
 * Scrub one element in place.
 * @returns {boolean} true if the element itself must be removed.
 */
export function scrubElement(el) {
  const name = localName(el);
  if (BLOCKED_TAGS.has(name)) return true;

  // Task-list checkboxes are legitimate; every other <input> is not.
  if (name === "input" && el.getAttribute("type") !== "checkbox") return true;

  for (const attr of [...el.attributes]) {
    const attrName = attr.name.toLowerCase();

    // Any inline event handler.
    if (attrName.startsWith("on")) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (BLOCKED_ATTRS.has(attrName)) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (URL_ATTRS.has(attrName) && !isSafeUrl(attr.value)) {
      el.removeAttribute(attr.name);
    }
  }

  // <svg> can host arbitrary HTML through foreignObject. Nothing in markdown
  // needs it, and letting it through means re-implementing HTML sanitisation
  // inside a second namespace.
  if (name === "foreignobject") return true;

  return false;
}

/**
 * Scrub a live DOM subtree in place.
 *
 * Kept as a standalone export for the test suite and for any caller that
 * doesn't want the full enhance() pass; markdown.js does this work inside its
 * single TreeWalker traversal instead of walking the tree twice.
 *
 * @param {ParentNode} root
 */
export function sanitizeDom(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  const doomed = [];
  while (walker.nextNode()) {
    if (scrubElement(walker.currentNode)) doomed.push(walker.currentNode);
  }
  for (const el of doomed) el.remove();
  return root;
}
