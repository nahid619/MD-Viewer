/**
 * Reading positions, expressed as content rather than as a measurement.
 *
 * The two pieces in here are the ones worth testing on their own: the search
 * that decides *which* block you were on, and the validator that decides
 * whether a stored position can be believed. Both are pure — the search takes a
 * measure function rather than reading the DOM itself — so they can be checked
 * without a layout engine, which jsdom does not have.
 *
 * The rest of the mechanism lives in main.js, where the panes are.
 *
 * Why not a pixel offset, which is what versions up to 0.3.0 stored and then
 * removed: a pixel offset is only meaningful under the layout it was measured
 * in. Change the zoom, the width mode, or let an image finish loading, and it
 * points somewhere else. A block index doesn't, because the token stream is
 * deterministic — the same file text always produces the same blocks in the
 * same order — and restoring scrolls to a real element, measured against
 * whatever the layout happens to be now.
 */

/** @typedef {{ b: number|null, f: number, s: string|null, r: number, m: number }} Anchor */

/** Storage is untrusted input, so slugs are length-capped before they ever
 *  reach a selector. */
const MAX_SLUG = 200;

/** Tolerance, in px, when deciding whether a block starts at or above the top
 *  of the pane. Absorbs sub-pixel rounding at fractional zoom levels, where a
 *  block restored to the top can measure -0.4 rather than 0. */
const EDGE_TOLERANCE = 2;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Index of the last block starting at or above `target`.
 *
 * Blocks arrive in document order and their tops are non-decreasing along it —
 * including nested ones, since a child never starts above its parent — so this
 * is a binary search. That matters: a 4,000-block document would otherwise cost
 * 4,000 forced layouts every time the reader stops scrolling. Ties resolve to
 * the last (deepest) block, which is what gives paragraph precision inside a
 * list rather than list precision.
 *
 * @param {(index: number) => number} measure  content-relative top of a block
 * @param {number} count
 * @param {number} target
 * @returns {number} index, or -1 when every block starts below `target`
 */
export function blockAtTop(measure, count, target) {
  let lo = 0;
  let hi = count - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (measure(mid) <= target + EDGE_TOLERANCE) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Validate a stored anchor map.
 *
 * Every field is checked independently, so a partially corrupt entry degrades
 * to whichever rungs of the fallback ladder still make sense instead of being
 * thrown away — or worse, trusted. An entry with nothing left to aim at is
 * dropped rather than kept as a position of "top", which is what you get
 * anyway when there's no anchor at all.
 *
 * @param {unknown} input
 * @returns {Record<string, Anchor>}
 */
export function readAnchors(input) {
  /** @type {Record<string, Anchor>} */
  const out = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;

  for (const [key, value] of Object.entries(input)) {
    if (!key || typeof key !== "string") continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;

    const anchor = {
      b: Number.isInteger(value.b) && value.b >= 0 ? value.b : null,
      f: Number.isFinite(value.f) ? clamp(value.f, 0, 1) : 0,
      s: typeof value.s === "string" && value.s && value.s.length <= MAX_SLUG ? value.s : null,
      r: Number.isFinite(value.r) ? clamp(value.r, 0, 1) : 0,
      m: Number.isFinite(value.m) && value.m >= 0 ? value.m : 0,
    };

    if (anchor.b === null && !anchor.s && !anchor.r) continue;
    out[key] = anchor;
  }

  return out;
}
