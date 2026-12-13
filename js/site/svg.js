// A tiny SVG builder for the interactive diagrams. Same rules as el() in utils.js: strings become
// text nodes, never markup, and no style attributes (the CSP has no 'unsafe-inline').
const NS = 'http://www.w3.org/2000/svg';

export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** One arrowhead marker per diagram, coloured by the class on its path. */
export function marker(id, cls) {
  // Sized in drawing units, so a thicker active line does not grow a bigger head.
  return svg('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 11, markerHeight: 11, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' },
    svg('path', { class: cls, d: 'M0 0 10 5 0 10z' }));
}

/** Small glyphs for lane and node heads, drawn around (x, y) at about 16 px. */
export function glyph(kind, x, y) {
  const g = svg('g', { class: `glyph glyph--${kind}`, transform: `translate(${x - 8} ${y - 8})` });
  if (kind === 'ledger') {
    g.append(svg('path', { d: 'M8 0.5 14.5 4.25v7.5L8 15.5 1.5 11.75v-7.5Z' }));
  } else if (kind === 'agent') {
    g.append(svg('rect', { x: 1.5, y: 3.5, width: 13, height: 10, rx: 3 }),
      svg('path', { d: 'M8 0.8v2.7M5.6 8.2h.01M10.4 8.2h.01' }));
  } else if (kind === 'public') {
    g.append(svg('circle', { cx: 8, cy: 8, r: 6.5 }), svg('path', { d: 'M1.5 8h13M8 1.5c2.2 2 2.2 11 0 13M8 1.5c-2.2 2-2.2 11 0 13' }));
  } else {
    g.append(svg('circle', { cx: 8, cy: 5, r: 3.2 }), svg('path', { d: 'M2 15c.6-3.6 3-5.4 6-5.4s5.4 1.8 6 5.4' }));
  }
  return g;
}

/** Width of a text node once it is in the document; 0 when it cannot be measured. */
export function textWidth(node) {
  try { return node.getComputedTextLength(); } catch { return 0; }
}

export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
