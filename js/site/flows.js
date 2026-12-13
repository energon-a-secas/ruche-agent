// "Variants": one card per way of sharing work, and a sequence diagram of it that plays step by
// step. The diagram is drawn from flow-data.js at the width it has, so it never needs a sideways
// scroll; the step list next to it is the same story in words, and the part a screen reader uses.
import { $, el, copyText, showToast } from '../utils.js';
import { arrowTabs } from './hero.js';
import { VARIANTS } from './flow-data.js';
import { svg, marker, glyph, textWidth, reducedMotion } from './svg.js';

const STEP_MS = 3200;
const state = { v: VARIANTS[0], i: -1, playing: false, timer: 0, width: 0, rows: [], short: new Set() };

export function initFlows() {
  const tabs = $('variantTabs');
  if (!tabs) return;
  renderCards(tabs);
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-variant]');
    if (b) selectVariant(b.dataset.variant, { fromUser: true });
  });
  tabs.addEventListener('keydown', (e) => arrowTabs(e, tabs));

  // Back and Next use aria-disabled, not disabled, so a button keeps focus at either end.
  const stepBy = (d) => (e) => {
    if (e.currentTarget.getAttribute('aria-disabled') === 'true') return;
    stop();
    setStep(state.i + d, true);
  };
  $('flowPrev').addEventListener('click', stepBy(-1));
  $('flowNext').addEventListener('click', stepBy(1));
  $('flowPlay').addEventListener('click', () => (state.playing ? stop() : play()));
  $('flowSteps').addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (b) { stop(); setStep(Number(b.dataset.step), true); }
  });
  $('flowCanvas').addEventListener('click', (e) => {
    const r = e.target.closest('[data-row]');
    if (r) { stop(); setStep(Number(r.dataset.row), true); }
  });
  $('variantPanel').addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, [role="tab"]')) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'ArrowRight') { stop(); setStep(state.i + 1, true); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { stop(); setStep(state.i - 1, true); e.preventDefault(); }
  });
  $('variantCopy').addEventListener('click', async () => {
    const ok = await copyText(state.v.setup);
    showToast(ok ? 'Copied' : 'Copy failed; select the text instead');
  });

  if ('ResizeObserver' in window) {
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (Math.abs(canvasWidth() - state.width) > 2) { draw(); setStep(state.i, false); }
      });
    }).observe($('flowCanvas'));
  }
  // Pause when the diagram leaves the screen, so nothing moves where nobody is looking.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => { if (entries.some((x) => !x.isIntersecting)) stop(); }, { threshold: 0 })
      .observe($('flowCanvas'));
  }

  // #ways-team and the like open one variant: on load, from links on the page (clicked twice
  // too, when the address already says #ways-team), and on Back and Forward.
  const fromHash = (hash) => VARIANTS.find((x) => x.id === /^#ways-([a-z]+)$/.exec(hash)?.[1]);
  window.addEventListener('hashchange', () => {
    const v = fromHash(location.hash);
    if (v) { selectVariant(v.id); $('ways').scrollIntoView(); }
  });
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#ways-"]');
    const v = a && fromHash(a.getAttribute('href'));
    if (!v || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (location.hash !== `#ways-${v.id}`) history.pushState(null, '', `#ways-${v.id}`);
    selectVariant(v.id);
    $('ways').scrollIntoView();
    $(`vtab-${v.id}`).focus({ preventScroll: true });
  });
  const start = fromHash(location.hash);
  selectVariant(start ? start.id : VARIANTS[0].id);
}

function renderCards(tabs) {
  const groups = [...new Set(VARIANTS.map((v) => v.group))];
  tabs.replaceChildren(...groups.map((g) => el('div', { class: 'vcards__group' },
    el('p', { class: 'vcards__label', 'aria-hidden': 'true', text: `${g}s` }),
    el('div', { class: 'vcards__row' }, VARIANTS.filter((v) => v.group === g).map((v) =>
      el('button', { type: 'button', role: 'tab', class: 'vcard', id: `vtab-${v.id}`, 'aria-controls': 'variantPanel', 'aria-selected': 'false', tabindex: '-1',
        'aria-labelledby': `vname-${v.id}`, 'aria-describedby': `vdesc-${v.id}`, dataset: { variant: v.id } },
        el('span', { class: 'vcard__top', 'aria-hidden': 'true' }, el('span', { class: 'vcard__group', text: v.group }), el('span', { class: 'vcard__badge', dataset: { badge: v.badge }, text: v.badge })),
        el('strong', { class: 'vcard__name', id: `vname-${v.id}`, text: v.name }),
        el('span', { class: 'vcard__tag', id: `vdesc-${v.id}`, text: v.tagline })))))));
}

/** Show one variant. A pick by the reader also puts it in the address, so it can be shared;
 *  the first draw leaves the address alone, or a plain #ways would lose its scroll. */
function selectVariant(id, { fromUser = false } = {}) {
  const v = VARIANTS.find((x) => x.id === id) || VARIANTS[0];
  stop();
  state.v = v;
  for (const b of $('variantTabs').querySelectorAll('[data-variant]')) {
    const on = b.dataset.variant === v.id;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on) showInRow(b);
  }
  $('variantPanel').setAttribute('aria-labelledby', `vname-${v.id}`);
  if (fromUser && /^#ways(-|$)/.test(location.hash)) history.replaceState(null, '', `#ways-${v.id}`);

  $('variantFacts').replaceChildren(...v.facts.map(([k, val]) => el('div', {}, el('dt', { text: k }), el('dd', { text: val }))));
  $('variantSetup').textContent = v.setup;
  $('variantSetupHead').textContent = v.group === 'Queue' ? 'Set it up' : 'Try it';
  $('flowSteps').replaceChildren(...v.steps.map((s, i) => el('li', { class: 'fstep', dataset: { kind: s.kind || '' } },
    el('button', { type: 'button', class: 'fstep__btn', 'aria-expanded': 'false', 'aria-controls': `fdet-${i}`, dataset: { step: i } },
      el('span', { class: 'fstep__n', 'aria-hidden': 'true', text: i + 1 }),
      el('span', { class: 'fstep__title' }, el('span', { class: 'visually-hidden', text: `Step ${i + 1}: ` }), s.title),
      el('span', { class: 'fstep__route' })),
    el('div', { class: 'fstep__detail', id: `fdet-${i}`, hidden: true },
      el('p', { text: s.text }),
      s.code ? el('pre', { class: 'code' }, el('code', { text: s.code })) : null,
      el('div', { class: 'fstep__seen' }, el('span', { class: 'fstep__seen-k', text: 'Who can read it' }),
        el('ul', { class: 'tags' }, s.seen.map((who) => el('li', { class: 'tag', text: who }))))))));
  draw();
  setStep(-1, false);
}

/** In the phone layout the cards are a row you swipe: bring the chosen one into view, sideways only. */
function showInRow(card) {
  const row = card.parentElement;
  if (!row || row.scrollWidth <= row.clientWidth + 1) return;
  const r = row.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  if (c.left >= r.left && c.right <= r.right) return;
  row.scrollTo({ left: row.scrollLeft + c.left - r.left - 16, behavior: reducedMotion() ? 'auto' : 'smooth' });
}

/** The step list says the same names the lane heads show, short ones included. */
function updateRoutes() {
  const v = state.v;
  [...$('flowSteps').querySelectorAll('.fstep__route')].forEach((n, i) => { n.textContent = route(v, v.steps[i]); });
}

/** "Contributor to Ruche", "Ruche to Anyone", "at Planner", "You to Teammate, outside Ruche". */
function route(v, s) {
  const name = (id) => { const l = v.lanes.find((x) => x.id === id); return state.short.has(id) ? l.short : l.label; };
  if (s.from === s.to) return `at ${name(s.from)}`;
  if (s.kind === 'oob') return `${name(s.from)} to ${name(s.to)}, outside Ruche`;
  return `${name(s.from)} to ${name(s.to)}`;
}

function canvasWidth() {
  const c = $('flowCanvas');
  return Math.max(240, Math.floor(c.clientWidth));
}

// ── Drawing ─────────────────────────────────────────────────────────────────

function draw() {
  const v = state.v;
  const W = canvasWidth();
  state.width = W;
  const wide = W >= 560;
  const padX = 6;
  const colW = (W - padX * 2) / v.lanes.length;
  const lx = v.lanes.map((_, i) => padX + colW * (i + 0.5));
  const lane = (id) => v.lanes.findIndex((l) => l.id === id);
  const headH = wide ? 66 : 50;
  const rowH = wide ? 52 : 46;
  const top0 = 6 + headH + 14;
  const H = top0 + v.steps.length * rowH + 10;
  const bw = Math.max(26, Math.min(56, colW * 0.36));
  const hw = Math.min(colW - 4, 156);

  const root = svg('svg', { class: 'flow-svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true', focusable: 'false' },
    svg('defs', {}, marker('fmW', 'fm fm--w'), marker('fmR', 'fm fm--r'), marker('fmO', 'fm fm--o'), marker('fmF', 'fm fm--f')));
  const lanesG = svg('g', { class: 'flow-lanes' });
  const rowsG = svg('g', { class: 'flow-rows' });
  root.append(lanesG, rowsG);
  $('flowCanvas').replaceChildren(root);

  // Lanes: the ledger is a column of comb, the others a thin line.
  const labels = [];
  v.lanes.forEach((l, i) => {
    const x = lx[i];
    const isLedger = l.kind === 'ledger';
    if (isLedger) lanesG.append(svg('rect', { class: 'flow-ledger', x: x - bw / 2, y: 6 + headH + 4, width: bw, height: H - headH - 14, rx: 12 }));
    else lanesG.append(svg('line', { class: 'flow-lane', x1: x, y1: 6 + headH + 4, x2: x, y2: H - 6 }));
    const head = svg('g', { class: `flow-head${isLedger ? ' flow-head--ledger' : ''}` },
      svg('rect', { x: x - hw / 2, y: 6, width: hw, height: headH, rx: 12 }),
      glyph(l.kind, x, 6 + (wide ? 18 : 15)));
    const label = svg('text', { class: 'flow-head__label', x, y: 6 + (wide ? 42 : 39), 'text-anchor': 'middle', text: l.label });
    head.append(label);
    lanesG.append(head);
    labels.push(label);
    if (wide) {
      const sub = svg('text', { class: 'flow-head__sub', x, y: 6 + 58, 'text-anchor': 'middle', text: l.sub });
      head.append(sub);
      fit(sub, hw - 8);
    }
  });
  fitHeads(labels, hw - 6, v.lanes);
  updateRoutes();

  state.rows = v.steps.map((s, i) => {
    const y = top0 + i * rowH + rowH / 2;
    const g = svg('g', { class: `flow-row${s.kind ? ` flow-row--${s.kind}` : ''}`, 'data-row': i });
    g.append(svg('rect', { class: 'flow-hit', x: 2, y: y - rowH / 2 + 2, width: W - 4, height: rowH - 4, rx: 9 }));
    rowsG.append(g);
    const a = lane(s.from);
    const b = lane(s.to);
    const row = { g, y };

    if (a === b) {
      // Work done in one place: a pill on that lane, wide enough for its words.
      const label = svg('text', { class: 'flow-label flow-label--in', x: lx[a], y: y + 4.5, 'text-anchor': 'middle', text: s.label });
      g.append(label);
      const tw = textWidth(label) || s.label.length * 7;
      const boxW = Math.min(tw + 34, W - padX * 2 - 4);
      const x0 = Math.min(Math.max(lx[a] - boxW / 2, padX + 2), W - padX - 2 - boxW);
      const box = svg('rect', { class: 'flow-self', x: x0, y: y - (rowH - 18) / 2, width: boxW, height: rowH - 18, rx: (rowH - 18) / 2 });
      g.insertBefore(box, label);
      label.setAttribute('x', x0 + boxW / 2 + 6);
      g.append(badge(x0 + 2, y, i));
      row.self = box;
    } else {
      const dir = b > a ? 1 : -1;
      const fromLedger = v.lanes[a].kind === 'ledger';
      const toLedger = v.lanes[b].kind === 'ledger';
      const x1 = lx[a] + dir * (fromLedger ? Math.max(13, bw / 2 + 3) : 13);
      const x2 = lx[b] - dir * (toLedger ? bw / 2 + 3 : 5);
      const cls = s.kind === 'oob' ? 'o' : s.kind === 'fail' ? 'f' : toLedger ? 'w' : 'r';
      const markerId = { w: 'fmW', r: 'fmR', o: 'fmO', f: 'fmF' }[cls];
      const ledger = v.lanes.findIndex((l) => l.kind === 'ledger');
      const passes = cls === 'o' && (ledger - a) * (ledger - b) < 0;
      if (passes) {
        // Outside Ruche: the arrow hops over the ledger column, and its words sit past it.
        const lift = rowH / 2 - 5;
        const arrow = svg('path', { class: `flow-arrow flow-arrow--${cls}`, d: `M${x1} ${y} C${x1 + dir * 24} ${y - lift} ${x2 - dir * 24} ${y - lift} ${x2} ${y}`, 'marker-end': `url(#${markerId})` });
        g.append(arrow);
        const edge = lx[ledger] + dir * (bw / 2 + 4);
        const mid = (edge + x2) / 2;
        const label = svg('text', { class: 'flow-label', x: mid, y: y + 4, 'text-anchor': 'middle', text: s.label });
        const note = svg('text', { class: 'flow-note', x: mid, y: y + 17, 'text-anchor': 'middle', text: 'outside Ruche' });
        g.append(label, note);
        place(label, mid, edge, dir, W);
        place(note, mid, edge, dir, W);
        row.arc = arrow;
      } else {
        g.append(svg('path', { class: `flow-arrow flow-arrow--${cls}`, d: `M${x1} ${y} H${x2}`, 'marker-end': `url(#${markerId})` }));
        const label = svg('text', { class: 'flow-label', x: (x1 + x2) / 2, y: y - 9, 'text-anchor': 'middle', text: s.label });
        g.append(label);
        place(label, (x1 + x2) / 2, lx[a], dir, W);
        row.packet = { x1, x2, y, cls };
      }
      g.append(badge(lx[a], y, i));
    }
    return row;
  });
}

function badge(x, y, i) {
  return svg('g', { class: 'flow-badge' }, svg('circle', { cx: x, cy: y, r: 10 }),
    svg('text', { x, y: y + 4, 'text-anchor': 'middle', text: i + 1 }));
}

/** Keep a label inside the drawing and off the step's number badge. */
function place(node, mid, badgeX, dir, W) {
  const w = textWidth(node);
  if (!w) return;
  if (w > W - 8) { node.classList.add('is-hidden'); return; }
  let c = mid;
  const left = c - w / 2;
  const right = c + w / 2;
  if (dir > 0 && left < badgeX + 13) c += badgeX + 13 - left;
  if (dir < 0 && right > badgeX - 13) c -= right - (badgeX - 13);
  c = Math.min(Math.max(c, 4 + w / 2), W - 4 - w / 2);
  node.setAttribute('x', c);
}

/** Shrink a line that does not fit its head. */
function fit(node, max) {
  if (textWidth(node) > max) node.classList.add('is-tight');
}

/** Lane titles shrink together, so the row keeps one size; any still too wide takes its short name. */
function fitHeads(labels, max, lanes) {
  state.short = new Set();
  if (!labels.some((n) => textWidth(n) > max)) return;
  for (const n of labels) n.classList.add('is-tight');
  labels.forEach((n, i) => {
    if (lanes[i].short && textWidth(n) > max) { n.textContent = lanes[i].short; state.short.add(lanes[i].id); }
  });
}

// ── Playing ─────────────────────────────────────────────────────────────────

function setStep(i, animate) {
  const n = state.v.steps.length;
  state.i = Math.max(-1, Math.min(n - 1, i));
  const cur = state.i;
  state.rows.forEach((r, k) => {
    r.g.classList.toggle('is-active', k === cur);
    r.g.classList.toggle('is-future', cur >= 0 && k > cur);
  });
  [...$('flowSteps').children].forEach((li, k) => {
    const on = k === cur;
    const b = li.querySelector('.fstep__btn');
    if (on) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    b.setAttribute('aria-expanded', String(on));
    li.classList.toggle('is-future', cur >= 0 && k > cur);
    li.querySelector('.fstep__detail').hidden = !on;
  });
  $('flowPrev').setAttribute('aria-disabled', String(cur < 0));
  $('flowNext').setAttribute('aria-disabled', String(cur >= n - 1));
  $('flowCount').textContent = cur < 0 ? `${n} steps. Press play, or pick one.` : `Step ${cur + 1} of ${n}`;
  syncPlay();
  if (animate) {
    $('flowLive').textContent = cur < 0 ? `Overview, ${n} steps.` : `Step ${cur + 1} of ${n}. ${state.v.steps[cur].title}.`;
    if (cur >= 0) {
      pulse(state.rows[cur]);
      const li = $('flowSteps').children[cur];
      if (li && $('flowSteps').scrollHeight > $('flowSteps').clientHeight) li.scrollIntoView({ block: 'nearest' });
    }
  }
}

/** A dot that travels along the arrow, or a short glow on a pill. Skipped for reduced motion. */
function pulse(row) {
  if (!row || reducedMotion()) return;
  if (row.packet) {
    const { x1, x2, y, cls } = row.packet;
    const dot = svg('circle', { class: `flow-packet flow-packet--${cls}`, cx: x1, cy: y, r: 5 });
    const anim = svg('animate', { attributeName: 'cx', from: x1, to: x2, dur: '0.75s', begin: 'indefinite', fill: 'freeze', calcMode: 'spline', keyTimes: '0;1', keySplines: '0.4 0 0.2 1' });
    dot.append(anim);
    row.g.append(dot);
    try { anim.beginElement(); } catch { /* no SMIL: the highlight alone still shows the step */ }
    setTimeout(() => dot.remove(), 1100);
  } else if (row.arc) {
    row.arc.classList.remove('is-pulse');
    void row.arc.getBBox();
    row.arc.classList.add('is-pulse');
  } else if (row.self) {
    row.self.classList.remove('is-pulse');
    void row.self.getBBox();
    row.self.classList.add('is-pulse');
  }
}

function play() {
  if (state.i >= state.v.steps.length - 1) setStep(-1, false);
  state.playing = true;
  setStep(state.i + 1, true);
  state.timer = setInterval(() => {
    if (state.i >= state.v.steps.length - 1) stop();
    else setStep(state.i + 1, true);
  }, STEP_MS);
}

function stop() {
  clearInterval(state.timer);
  state.playing = false;
  syncPlay();
}

function syncPlay() {
  const b = $('flowPlay');
  if (!b) return;
  const atEnd = state.i >= state.v.steps.length - 1;
  b.textContent = state.playing ? 'Pause' : atEnd ? 'Replay' : state.i >= 0 ? 'Resume' : 'Play';
}
