// "Who reads whose messages": agents never message each other directly, they write records to the
// ledger and read what their key allows. Pick a channel to see who writes into it (left) and who
// reads out of it (right); pick a role, in the drawing or in the list, to trace its lines. The
// data, and the static table under the drawing, live in channel-data.js.
import { $, el } from '../utils.js';
import { arrowTabs } from './hero.js';
import { svg, marker, glyph, textWidth } from './svg.js';
import { ROLES, CHANNELS, W_TEXT, R_TEXT } from './channel-data.js';

const state = { c: CHANNELS.find((c) => c.id === 'findings'), role: '', width: 0 };

export function initChannels() {
  const tabs = $('chanTabs');
  if (!tabs) return;
  tabs.replaceChildren(...CHANNELS.map((c) => el('button', { type: 'button', role: 'tab', id: `ctab-${c.id}`, 'aria-controls': 'chanPanel', 'aria-selected': 'false', tabindex: '-1', dataset: { chan: c.id } }, c.short || c.name)));
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-chan]');
    if (b) select(b.dataset.chan);
  });
  tabs.addEventListener('keydown', (e) => arrowTabs(e, tabs));
  // A role is picked from the drawing (pointer) or from its name in the list (any input).
  const toggle = (e) => {
    const n = e.target.closest('[data-pick]');
    if (n) pick(state.role === n.dataset.pick ? '' : n.dataset.pick);
  };
  $('chanCanvas').addEventListener('click', toggle);
  $('chanPanel').addEventListener('click', toggle);
  if ('ResizeObserver' in window) {
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (Math.abs(width() - state.width) > 2) { draw(); pick(state.role); } });
    }).observe($('chanCanvas'));
  }
  select(state.c.id);
}

function select(id) {
  state.c = CHANNELS.find((c) => c.id === id) || CHANNELS[0];
  for (const b of $('chanTabs').querySelectorAll('[data-chan]')) {
    const on = b.dataset.chan === state.c.id;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('chanPanel').setAttribute('aria-labelledby', `ctab-${state.c.id}`);
  const c = state.c;
  $('chanPanel').replaceChildren(
    el('p', { class: 'chan__desc' }, el('strong', { text: `${c.name}. ` }), c.desc),
    el('ul', { class: 'chan__roles' }, ROLES.map((r) => {
      const [w, rd, note] = c.cells[r.id];
      return el('li', { class: 'chan__role', dataset: { role: r.id, w, r: rd } },
        el('div', { class: 'chan__who' },
          el('button', { type: 'button', class: 'chan__pick', 'aria-pressed': 'false', title: 'Trace in the drawing', dataset: { pick: r.id }, text: r.name }),
          el('ul', { class: 'chan__marks' },
            el('li', { class: 'chan__mark', dataset: { w }, text: W_TEXT[w] }),
            el('li', { class: 'chan__mark', dataset: { r: rd }, text: R_TEXT[rd] }))),
        el('p', { class: 'chan__note', text: note }));
    })));
  draw();
  pick(state.role);
}

/** Highlight one role in the drawing and in the list under it. */
function pick(role) {
  state.role = role;
  for (const n of $('chanCanvas').querySelectorAll('[data-pick]')) n.classList.toggle('is-picked', n.dataset.pick === role);
  for (const w of $('chanCanvas').querySelectorAll('.chan-wire')) {
    w.classList.toggle('is-picked', !!role && w.dataset.for === role);
    w.classList.toggle('is-dim', !!role && w.dataset.for !== role);
  }
  for (const li of $('chanPanel').querySelectorAll('.chan__role')) li.classList.toggle('is-picked', li.dataset.role === role);
  for (const b of $('chanPanel').querySelectorAll('[data-pick]')) b.setAttribute('aria-pressed', String(b.dataset.pick === role));
}

function width() {
  return Math.max(240, Math.floor($('chanCanvas').clientWidth));
}

function draw() {
  const c = state.c;
  const W = width();
  state.width = W;
  const wide = W >= 520;
  // The hub takes its share first; the role boxes give way so every wire keeps a run long enough
  // to show its dashes and its arrowhead, down to the narrowest phone.
  const cw = Math.max(76, Math.min(196, W * 0.3));
  const run = W < 340 ? 26 : 34;
  const roleW = Math.max(56, Math.min(150, (W - 8 - cw - 2 * run) / 2));
  const xL = 2;
  const xR = W - 2 - roleW;
  const cx = W / 2;
  const nodeH = wide ? 46 : 40;
  const gap = wide ? 12 : 10;
  const top = 30;
  const colH = ROLES.length * nodeH + (ROLES.length - 1) * gap;
  const H = top + colH + 6;
  const cy = top + colH / 2;
  const chH = Math.min(colH, wide ? 132 : 118);
  const ry = (k) => top + k * (nodeH + gap) + nodeH / 2;
  const fan = (k) => cy + (k - (ROLES.length - 1) / 2) * (wide ? 13 : 12);

  const root = svg('svg', { class: 'chan-svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true', focusable: 'false' },
    svg('defs', {}, marker('cmW', 'fm fm--w'), marker('cmR', 'fm fm--r'), marker('cmP', 'fm fm--o')));
  $('chanCanvas').replaceChildren(root);
  root.append(
    svg('text', { class: 'chan-col', x: xL + roleW / 2, y: 14, 'text-anchor': 'middle', text: 'WRITES IT' }),
    svg('text', { class: 'chan-col', x: cx, y: 14, 'text-anchor': 'middle', text: 'THE LEDGER' }),
    svg('text', { class: 'chan-col', x: xR + roleW / 2, y: 14, 'text-anchor': 'middle', text: 'READS IT' }));

  const wires = svg('g', { class: 'chan-wires' });
  root.append(wires);
  ROLES.forEach((r, k) => {
    const [w, rd] = c.cells[r.id];
    const y = ry(k);
    if (w !== 'no') {
      const x1 = xL + roleW;
      const x2 = cx - cw / 2 - 2;
      const m = (x1 + x2) / 2;
      wires.append(svg('path', { class: `chan-wire chan-wire--${w}`, d: `M${x1} ${y} C${m} ${y} ${m} ${fan(k)} ${x2} ${fan(k)}`, 'marker-end': 'url(#cmW)', 'data-for': r.id }));
    }
    if (rd !== 'no') {
      const x1 = cx + cw / 2 + 2;
      const x2 = xR - 2;
      const m = (x1 + x2) / 2;
      wires.append(svg('path', { class: `chan-wire chan-wire--${rd}`, d: `M${x1} ${fan(k)} C${m} ${fan(k)} ${m} ${y} ${x2} ${y}`, 'marker-end': `url(#${rd === 'all' ? 'cmR' : 'cmP'})`, 'data-for': r.id }));
    }
    root.append(roleNode(r, xL, y, roleW, nodeH, w === 'no', wide ? (w === 'if' ? 'if allowed' : w === 'yes' ? 'writes' : 'no') : ''));
    root.append(roleNode(r, xR, y, roleW, nodeH, rd === 'no', wide ? (rd === 'all' ? 'all of it' : rd === 'part' ? 'part of it' : 'never') : ''));
  });

  const hub = svg('g', { class: 'chan-hub' },
    svg('rect', { x: cx - cw / 2, y: cy - chH / 2, width: cw, height: chH, rx: 16 }),
    glyph('ledger', cx, cy - chH / 2 + 26));
  root.append(hub);
  const name = svg('text', { class: 'chan-hub__name', x: cx, y: cy + 6, 'text-anchor': 'middle', text: c.name });
  hub.append(name);
  if (textWidth(name) > cw - 14) { name.classList.add('is-tight'); if (textWidth(name) > cw - 14 && c.short) name.textContent = c.short; }
  if (textWidth(name) > cw - 14) { name.setAttribute('textLength', cw - 14); name.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
  const sub = svg('text', { class: 'chan-hub__sub', x: cx, y: cy + 26, 'text-anchor': 'middle', text: c.sub });
  hub.append(sub);
  if (textWidth(sub) > cw - 12) sub.classList.add('is-hidden');
}

function roleNode(r, x, y, w, h, off, tag) {
  const g = svg('g', { class: `chan-node${off ? ' is-off' : ''}`, 'data-pick': r.id },
    svg('rect', { x, y: y - h / 2, width: w, height: h, rx: 10 }));
  const label = svg('text', { class: 'chan-node__label', x: x + w / 2, y: tag ? y - 2 : y + 4.5, 'text-anchor': 'middle', text: r.name });
  g.append(label);
  if (tag) g.append(svg('text', { class: 'chan-node__tag', x: x + w / 2, y: y + 14, 'text-anchor': 'middle', text: tag }));
  queueMicrotask(() => {
    if (textWidth(label) > w - 10) { label.classList.add('is-tight'); if (textWidth(label) > w - 10) label.textContent = r.short; }
  });
  return g;
}
