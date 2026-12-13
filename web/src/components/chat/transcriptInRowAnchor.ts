// What the reader of a row taller than the view is reading, so a height change
// inside that row can be held when it is above the reading point (an image, a
// diagram, a fold opening) and left alone when it is below (streaming).

/** Content inside a row: the element or text and its offset from the row's top. */
export interface InnerAnchor {
  key: string;
  row: Element;
  node: Element | Text;
  offset: number;
}

/**
 * The deepest element or text of `row` at the viewport's top (`viewTop`,
 * client coordinates), else the first starting below it: what the reader of a
 * row taller than the view is reading. Text is measured whole, so an inline
 * element above the reading point moves it and one below does not. Null when
 * the row has no such child.
 */
export function innerAnchorAt(row: Element, viewTop: number): Element | Text | null {
  let node: Element | Text = row;
  for (let depth = 0; depth < 24 && node instanceof Element; depth++) {
    let next: Element | Text | null = null;
    for (const child of node.childNodes) {
      let candidate: Element | Text;
      if (child instanceof Element) {
        if (isDecoration(child)) continue;
        candidate = child;
      } else if (child instanceof Text && child.data.trim()) {
        candidate = child;
      } else {
        continue;
      }
      const rect = boxOf(candidate);
      if (rect.height > 0 && rect.bottom > viewTop) {
        next = candidate;
        break;
      }
    }
    if (next === null) break;
    node = next;
    if (boxOf(next).top >= viewTop) break;
  }
  return node === row ? null : node;
}

/** Guides and overlays (a fold's vertical line) span content without moving with it. */
function isDecoration(element: Element): boolean {
  if (element.getAttribute("aria-hidden") === "true") return true;
  if (element.getBoundingClientRect().width === 0) return true;
  const { position } = getComputedStyle(element);
  return position === "absolute" || position === "fixed";
}

function boxOf(node: Element | Text): DOMRect {
  if (node instanceof Element) return node.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

/** The anchor in `row` at the top of `scrollEl`'s view, or null when nothing in it is. */
export function captureInnerAnchor(
  key: string,
  row: Element,
  scrollEl: HTMLElement,
): InnerAnchor | null {
  const node = innerAnchorAt(row, scrollEl.getBoundingClientRect().top);
  if (!node) return null;
  return { key, row, node, offset: boxOf(node).top - row.getBoundingClientRect().top };
}

/** How far an inner anchor moved inside its row since it was captured, or 0 if it is gone. */
export function innerAnchorShift(anchor: InnerAnchor): number {
  if (!anchor.row.isConnected || !anchor.row.contains(anchor.node)) return 0;
  const offset = boxOf(anchor.node).top - anchor.row.getBoundingClientRect().top;
  return offset - anchor.offset;
}

/**
 * Whether a row's height change of `delta` happened above the reading point:
 * the anchor moved inside the row by at least half of it, the same way. When a
 * growth above and a change below land together the larger part decides.
 */
export function changedAboveReader(anchor: InnerAnchor, delta: number): boolean {
  const shift = innerAnchorShift(anchor);
  return shift * delta > 0 && Math.abs(shift) >= Math.abs(delta) / 2;
}
