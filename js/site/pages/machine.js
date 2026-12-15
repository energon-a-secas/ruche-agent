// One state machine as a picture and as words. States sit on a line in the order the data gives
// them. The first step between two neighbours runs along the line; every other step forward
// arches over it, every step back runs under it, and a state that returns to itself loops on
// top. Each step carries a number, and the list under the picture says the same step in words,
// so nothing is told by the drawing alone.
import { el } from '../../utils.js';
import { svg, marker } from '../svg.js';

const PILL_H = 38;   // height of a state
const GAP = 58;      // room between two states, enough for an arrow and its number
const LEVEL = 26;    // distance between two arcs stacked on the same side
const FIRST = 20;    // distance from a state to the first arc
const PAD = 14;
const SLOT = 16;     // least room per line that leaves or enters a state on one side
const CHAR = 7.3;    // estimated width of one label character at 13px
const TONES = ['a', 'b', 'c', 'd', 'e'];

// Whoever causes a step picks its line. Agents and owners keep their colour on every diagram;
// steps nobody asks for (the clock, a scheduled job) are dashed. `service` is the word the
// generated data uses for those, and `ruche` the one the ledger signs its own events with.
const AUTOMATIC = new Set(['service', 'ruche', 'ledger', 'system', 'clock', 'time', 'schedule', 'cron', 'reaper', 'watcher']);

/** Line style per actor, the same across every machine on the page. */
export function actorTones(machines) {
  const tones = new Map();
  const spare = ['d', 'e'];
  for (const m of machines) {
    for (const t of m.transitions) {
      const by = String(t.by);
      if (tones.has(by)) continue;
      tones.set(by, by === 'agent' ? 'a' : by === 'owner' ? 'b' : AUTOMATIC.has(by) ? 'c' : spare.shift() || 'e');
    }
  }
  return tones;
}

const round = (n) => Math.round(n * 10) / 10;
const span = (e) => e.hi - e.lo;
const isLoop = (e) => e.lo === e.hi;
// Two arcs need different heights when one runs over part of the other, or when both join the
// same two states. Arcs that only meet at a state do not: the one arriving lands on its left
// half and the one leaving starts on its right half.
const overlap = (a, b) => !(isLoop(a) && isLoop(b)) && a.lo < b.hi && b.lo < a.hi;
const order = (a, b) => span(a) - span(b) || a.level - b.level || a.n - b.n;

/** Where everything goes. Pure: numbers in, numbers out, so it can be checked without a browser. */
export function layout(machine) {
  const index = new Map(machine.states.map((s, i) => [s.id, i]));
  const edges = machine.transitions.map((t, k) => {
    const i = index.get(t.from);
    const j = index.get(t.to);
    return { n: k + 1, t, i, j, lo: Math.min(i, j), hi: Math.max(i, j), at: {} };
  }).filter((e) => e.i !== undefined && e.j !== undefined);

  const lane = new Set();
  for (const e of edges) {
    if (e.j === e.i + 1 && !lane.has(e.i)) { e.side = 'lane'; lane.add(e.i); }
    else e.side = e.j < e.i ? 'below' : 'above';
  }

  const depth = { above: 0, below: 0 };
  for (const side of ['above', 'below']) {
    const placed = [];
    for (const e of edges.filter((x) => x.side === side).sort((a, b) => span(a) - span(b) || a.n - b.n)) {
      e.level = 1;
      while (placed.some((p) => p.level === e.level && overlap(p, e))) e.level++;
      placed.push(e);
      depth[side] = Math.max(depth[side], e.level);
    }
  }

  // The lines that touch one side of one state, left to right: arrivals from the left (shortest
  // first), loops, then departures to the right (longest first). In that order none of them cross.
  const slots = (p, side) => {
    const on = edges.filter((e) => e.side === side);
    return [
      ...on.filter((e) => e.hi === p && e.lo < p).sort(order).map((e) => ({ e, end: 'hi' })),
      // A loop takes three places and uses the outer two, so it is wide enough to read as a loop.
      ...on.filter((e) => isLoop(e) && e.lo === p).flatMap((e) => [{ e, end: 'lo' }, { e: { at: {} }, end: 'gap' }, { e, end: 'hi' }]),
      ...on.filter((e) => e.lo === p && e.hi > p).sort((a, b) => order(b, a)).map((e) => ({ e, end: 'lo' })),
    ];
  };

  const topH = depth.above ? FIRST + (depth.above - 1) * LEVEL + 14 : 8;
  const botH = depth.below ? FIRST + (depth.below - 1) * LEVEL + 14 : 8;
  const top = topH;
  const bottom = topH + PILL_H;
  const cy = topH + PILL_H / 2;

  let x = PAD;
  const pills = machine.states.map((state, p) => {
    const sides = [slots(p, 'above'), slots(p, 'below')];
    const most = Math.max(sides[0].length, sides[1].length);
    const w = Math.ceil(Math.max(64, String(state.label).length * CHAR + 30, most * SLOT + 20));
    for (const list of sides) {
      list.forEach((s, k) => { s.e.at[s.end] = round(x + (w * (k + 1)) / (list.length + 1)); });
    }
    const pill = { state, x, y: top, w, h: PILL_H };
    x += w + GAP;
    return pill;
  });

  for (const e of edges) {
    if (e.side === 'lane') {
      const from = pills[e.i];
      const to = pills[e.j];
      e.d = `M${from.x + from.w} ${cy}H${to.x - 2}`;
      e.bx = round((from.x + from.w + to.x) / 2);
      e.by = cy;
      continue;
    }
    const up = e.side === 'above';
    const edge = up ? top : bottom;                       // the side of the state the line touches
    const y = up ? top - FIRST - (e.level - 1) * LEVEL : bottom + FIRST + (e.level - 1) * LEVEL;
    const forward = e.i <= e.j;
    const x1 = forward ? e.at.lo : e.at.hi;
    const x2 = forward ? e.at.hi : e.at.lo;
    const dir = x2 > x1 ? 1 : -1;
    const r = Math.min(8, Math.abs(x2 - x1) / 2);
    const bend = up ? y + r : y - r;                      // where the corner meets the upright
    e.d = `M${x1} ${edge}V${bend}Q${x1} ${y} ${round(x1 + dir * r)} ${y}H${round(x2 - dir * r)}Q${x2} ${y} ${x2} ${bend}V${up ? edge - 2 : edge + 2}`;
    e.bx = round((x1 + x2) / 2);
    e.by = y;
  }
  return { width: Math.ceil(x - GAP + PAD), height: topH + PILL_H + botH, cy, pills, edges };
}

const anchor = (id) => String(id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'machine';

/** The picture alone: an <svg> at its natural size, to sit in a container that scrolls sideways. */
export function drawMachine(machine, tones = actorTones([machine])) {
  const L = layout(machine);
  const id = `sm-${anchor(machine.id)}`;
  const toneOf = (e) => tones.get(String(e.t.by)) || 'e';
  const used = TONES.filter((t) => L.edges.some((e) => toneOf(e) === t));
  return svg('svg', {
    class: 'sm-svg', viewBox: `0 0 ${L.width} ${L.height}`, width: L.width, height: L.height,
    role: 'img', 'aria-labelledby': `${id}-title ${id}-desc`,
  },
  svg('title', { id: `${id}-title`, text: `${machine.title}: its states and the steps between them` }),
  svg('desc', { id: `${id}-desc`, text: `${machine.states.length} states and ${L.edges.length} steps. The list under the diagram says each step in words.` }),
  svg('defs', {}, used.map((t) => marker(`${id}-head-${t}`, `sm-head sm-head--${t}`))),
  svg('g', { class: 'sm-edges' }, L.edges.map((e) => svg('g', { class: 'sm-edge', 'data-n': e.n, 'data-tone': toneOf(e) },
    svg('path', { class: 'sm-line', d: e.d, 'marker-end': `url(#${id}-head-${toneOf(e)})` }),
    svg('circle', { class: 'sm-badge', cx: e.bx, cy: e.by, r: 9.5 }),
    svg('text', { class: 'sm-badge__n', x: e.bx, y: e.by, text: e.n })))),
  svg('g', { class: 'sm-pills' }, L.pills.map((p) => svg('g', { class: 'sm-state', 'data-state': p.state.id, 'data-terminal': p.state.terminal ? 'true' : null },
    svg('rect', { class: 'sm-state__box', x: p.x, y: p.y, width: p.w, height: p.h, rx: p.h / 2 }),
    p.state.terminal && svg('rect', { class: 'sm-state__ring', x: p.x + 3.5, y: p.y + 3.5, width: p.w - 7, height: p.h - 7, rx: (p.h - 7) / 2 }),
    svg('text', { class: 'sm-state__label', x: round(p.x + p.w / 2), y: L.cy, text: p.state.label })))));
}

/**
 * The whole figure for one machine: heading, picture, states and numbered steps. `served` is an
 * element the caller puts beside the counts (the feature the machine belongs to), or nothing.
 */
export function machineFigure(machine, tones = actorTones([machine]), served = null) {
  const id = `machine-${anchor(machine.id)}`;
  const label = new Map(machine.states.map((s) => [s.id, s.label]));
  const picture = drawMachine(machine, tones);
  const rows = machine.transitions.map((t, k) => el('li', {},
    el('button', { type: 'button', class: 'sm-step', 'aria-pressed': 'false', dataset: { n: String(k + 1) } },
      el('span', { class: 'sm-step__n', text: k + 1 }),
      el('span', { class: 'sm-step__path' },
        el('span', { class: 'sm-name', text: label.get(t.from) ?? t.from }),
        el('span', { class: 'sm-arrow', 'aria-hidden': 'true', text: '→' }),
        el('span', { class: 'visually-hidden', text: ' to ' }),
        el('span', { class: 'sm-name', text: label.get(t.to) ?? t.to })),
      el('span', { class: 'sm-by', dataset: { tone: tones.get(String(t.by)) || 'e' }, text: t.by }),
      el('span', { class: 'sm-step__when', text: t.when }))));
  const figure = el('article', { class: 'sm card', id, tabindex: '-1' },
    el('header', { class: 'sm__head' },
      el('h3', { text: machine.title }),
      el('p', { class: 'fine sm__meta' }, `${machine.states.length} states, ${machine.transitions.length} steps`, served)),
    el('div', { class: 'sm__scroll', tabindex: '0', role: 'group', 'aria-label': `${machine.title}, diagram. Scrolls sideways on a narrow screen.` }, picture),
    el('p', { class: 'swipe-hint', text: 'Swipe the diagram sideways to see all of it.' }),
    el('div', { class: 'sm__cols' },
      el('div', { class: 'sm__col' },
        el('h4', { class: 'sm__sub', text: 'States' }),
        el('dl', { class: 'sm-states' }, machine.states.map((s) => el('div', {},
          el('dt', {},
            el('span', { class: 'sm-pill', dataset: s.terminal ? { terminal: 'true' } : {}, text: s.label }),
            s.terminal && el('span', { class: 'sm-final', text: 'final' })),
          el('dd', { text: s.note || '' }))))),
      el('div', { class: 'sm__col' },
        el('h4', { class: 'sm__sub', text: 'Steps' }),
        el('ol', { class: 'sm-steps' }, rows))));

  // Picking a step, in the list or on the picture, lights its line and fades the others.
  const lines = picture.querySelectorAll('.sm-edge');
  const buttons = figure.querySelectorAll('.sm-step');
  const pick = (n) => {
    const now = figure.dataset.picked === n ? '' : n;
    if (now) figure.dataset.picked = now; else delete figure.dataset.picked;
    for (const g of lines) g.classList.toggle('is-picked', g.dataset.n === now);
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.n === now));
  };
  for (const b of buttons) b.addEventListener('click', () => pick(b.dataset.n));
  for (const g of lines) g.addEventListener('click', () => pick(g.dataset.n));
  return figure;
}
