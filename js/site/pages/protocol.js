// The protocol page. The static HTML states the basics and points at the written specification.
// This module adds the rest from /js/site/protocol-data.js, a file generated out of the
// service's own rules: each state machine as a diagram, the route table, the error codes, the
// limits and the event hash. When that file is missing, or not in the shape this page reads,
// the page says so and keeps pointing at the specification. Nothing here is typed by hand twice.
import { $, el, copyText, showToast } from '../../utils.js';
import { API, NOT_SERVED, ask, readDeployment, applyBadges, current, compareVersions, arrowKeys, holdAnchor } from './shell.js';
import { actorTones, machineFigure } from './machine.js';

export const SPEC_URL = 'https://github.com/energon-a-secas/ruche-agent/blob/main/docs/PROTOCOL.md';
const AUTH = { none: 'No key', key: 'Key', master: 'Master key' };
const NOT_YET = `${NOT_SERVED.charAt(0).toUpperCase()}${NOT_SERVED.slice(1)}`;

const str = (v) => typeof v === 'string' && v.length > 0;
const list = (v) => Array.isArray(v);
// A machine and a limit may say which feature they belong to and the version they arrived in.
// Data written before those two fields existed has neither, and is still drawn.
const tagOk = (x) => (x.feature === undefined || x.feature === null || str(x.feature)) && (x.since === undefined || str(x.since));

/** What is wrong with the data, as sentences. An empty list means the page can draw it. */
export function problems(p) {
  const out = [];
  if (!p || typeof p !== 'object') return ['PROTOCOL is not an object'];
  if (!str(p.name)) out.push('name is missing');
  if (!/^\d+\.\d+\.\d+$/.test(String(p.version))) out.push('version is not x.y.z');
  for (const key of ['errors', 'machines', 'limits', 'routes', 'reserved']) if (!list(p[key])) out.push(`${key} is not a list`);
  if (out.length) return out;
  p.errors.forEach((e, i) => { if (!str(e?.code) || !Number.isInteger(e.status) || !str(e.meaning)) out.push(`errors[${i}] needs code, status and meaning`); });
  p.machines.forEach((m, i) => {
    if (!str(m?.id) || !str(m.title) || !list(m.states) || !m.states.length || !list(m.transitions)) { out.push(`machines[${i}] needs id, title, states and transitions`); return; }
    const ids = new Set();
    m.states.forEach((s, k) => { if (!str(s?.id) || !str(s.label)) out.push(`machines[${i}].states[${k}] needs id and label`); else ids.add(s.id); });
    m.transitions.forEach((t, k) => {
      if (!ids.has(t?.from) || !ids.has(t.to)) out.push(`machines[${i}].transitions[${k}] names a state the machine does not have`);
      else if (!str(t.by) || !str(t.when)) out.push(`machines[${i}].transitions[${k}] needs by and when`);
    });
    if (!tagOk(m)) out.push(`machines[${i}]: feature is an id or null and since is a version, when they are there`);
  });
  p.limits.forEach((l, i) => {
    if (!str(l?.id) || !str(l.label) || !(str(l.value) || Number.isFinite(l.value))) out.push(`limits[${i}] needs id, label and value`);
    else if (!tagOk(l)) out.push(`limits[${i}]: feature is an id or null and since is a version, when they are there`);
  });
  p.routes.forEach((r, i) => {
    if (!str(r?.method) || !str(r.path) || !r.path.startsWith('/') || !Object.hasOwn(AUTH, r.auth) || !(r.feature === null || str(r.feature)) || !str(r.since) || !str(r.summary)) {
      out.push(`routes[${i}] needs method, path, auth, feature, since and summary`);
    }
  });
  p.reserved.forEach((r, i) => { if (!str(r?.name) || !str(r.note)) out.push(`reserved[${i}] needs name and note`); });
  if (!p.hash || !str(p.hash.formula) || !str(p.hash.genesis) || !p.hash.vector || !str(p.hash.vector.hash)) out.push('hash needs formula, genesis and a vector');
  return out;
}

/** The generated data, or null when this build of the site does not carry it. */
export async function loadProtocol() {
  try {
    const mod = await import('../protocol-data.js');
    return mod.PROTOCOL ?? null;
  } catch {
    return null;
  }
}

const head = (kicker, id, title, ...sub) => el('div', { class: 'pg-section__head' },
  el('p', { class: 'kicker', text: kicker }),
  el('h2', { id: `${id}Title`, text: title }),
  sub.length ? el('p', { class: 'pg-sub' }, sub) : null);
const section = (id, alt, ...children) => el('section', { class: `pg-section${alt ? ' pg-section--alt' : ''}`, id, 'aria-labelledby': `${id}Title`, tabindex: '-1' },
  el('div', { class: 'wrap' }, children));
const code = (text) => el('code', { text });

/**
 * What a machine or a limit says about being served, written the way a route row says it: the
 * feature it belongs to, which applyBadges labels Live or Next release, or for one of no feature
 * the version it arrived in, which markSince labels when the deployment is older. Null when the
 * data says neither.
 */
function servedTag(x) {
  if (str(x.feature)) return el('span', { class: 'pr-feature', dataset: { feature: x.feature } }, code(x.feature));
  if (str(x.since)) return el('span', { class: 'pr-since', dataset: { since: x.since } });
  return null;
}

// ── State machines ─────────────────────────────────────────────────────────────

function machinesSection(p) {
  const tones = actorTones(p.machines);
  const figures = p.machines.map((m) => machineFigure(m, tones, servedTag(m)));
  return section('machines', true,
    head('States', 'machines', 'What can happen to each record',
      'Every record in the ledger is in exactly one state, and only the steps drawn here move it. The colour of a line says who causes the step.'),
    el('ul', { class: 'sm-legend', 'aria-label': 'Who causes a step' },
      [...tones].map(([by, tone]) => el('li', { class: 'sm-by', dataset: { tone }, text: by }))),
    el('nav', { class: 'pg-toc pg-toc--inner', 'aria-label': 'State machines' },
      figures.map((f, i) => el('a', { href: `#${f.id}`, text: p.machines[i].title }))),
    el('div', { class: 'sm-list' }, figures));
}

// ── Routes ─────────────────────────────────────────────────────────────────────

function routesSection(p) {
  const rows = p.routes.map((r) => {
    const feature = r.feature
      ? el('span', { class: 'pr-feature', dataset: { feature: r.feature } }, code(r.feature))
      : el('span', { class: 'muted', text: 'core' });
    return el('tr', { dataset: { auth: r.auth, text: `${r.method} ${r.path} ${r.feature || ''} ${r.summary}`.toLowerCase() } },
      el('td', { class: 'pr-method', 'data-label': 'Method', dataset: { method: r.method } }, code(r.method)),
      el('th', { scope: 'row', class: 'pr-path' }, code(r.path)),
      el('td', { 'data-label': 'Key', text: AUTH[r.auth] }),
      el('td', { 'data-label': 'Feature' }, feature),
      el('td', { 'data-label': 'Since', class: 'pr-since', dataset: r.feature ? {} : { since: r.since }, text: r.since }),
      el('td', { 'data-label': 'What it does', text: r.summary }));
  });
  const count = el('p', { class: 'status', id: 'routeCount', role: 'status', 'aria-live': 'polite' });
  const search = el('input', { type: 'search', id: 'routeSearch', placeholder: 'Filter by path, method or feature', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Filter routes' });
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Key a route needs' },
    [['all', 'All'], ...Object.entries(AUTH)].map(([id, label]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(id === 'all'), dataset: { auth: id } },
      label, el('b', { text: id === 'all' ? p.routes.length : p.routes.filter((r) => r.auth === id).length }))));
  let auth = 'all';
  const apply = () => {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const tr of rows) {
      const on = (auth === 'all' || tr.dataset.auth === auth) && (!q || tr.dataset.text.includes(q));
      tr.hidden = !on;
      if (on) shown++;
    }
    count.textContent = shown === rows.length ? `${rows.length} routes.` : shown ? `Showing ${shown} of ${rows.length} routes.` : 'No route matches. Clear the filter to see them all.';
  };
  search.addEventListener('input', apply);
  chips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    auth = chip.dataset.auth;
    for (const c of chips.children) c.setAttribute('aria-pressed', String(c === chip));
    apply();
  });
  arrowKeys(chips, '.chip');
  apply();
  return section('routes', false,
    head('Routes', 'routes', 'Every route',
      'A route takes no key, the key of a contributor or a team, or an owner\'s master key. A route that belongs to a feature is served only when ', code('/v1/health'), ' lists that feature.'),
    el('div', { class: 'pr-filter' }, el('label', { class: 'search' }, search), chips),
    count,
    el('div', { class: 'table-wrap' },
      el('table', { class: 'pg-table pg-table--cards pr-routes' },
        el('thead', {}, el('tr', {}, ['Method', 'Path', 'Key', 'Feature', 'Since', 'What it does'].map((h) => el('th', { scope: 'col', text: h })))),
        el('tbody', { id: 'routeRows' }, rows))),
    el('p', { class: 'fine' }, 'Paths are relative to ', code(API), '. A keyed route takes the key as ', code('Authorization: Bearer rk_...'), '.'));
}

/** Routes, machines and limits of no feature that are newer than the deployment get the careful label too. */
function markSince() {
  const now = current();
  for (const cell of document.querySelectorAll('[data-since]')) {
    const late = now.reachable && compareVersions(cell.dataset.since, now.version) === 1;
    let badge = [...cell.children].find((c) => c.classList.contains('feature-badge'));
    if (late && !badge) {
      badge = el('span', { class: 'feature-badge feature-badge--next', text: 'Next release' });
      cell.append(' ', badge);
    } else if (!late && badge) badge.remove();
  }
}

// ── Errors, limits, the chain, reserved names ──────────────────────────────────

function errorsSection(p) {
  return section('errors', true,
    head('Errors', 'errors', 'Error codes',
      'A client branches on ', code('error.code'), '. The HTTP status says the same thing to tools that only read the status line.'),
    el('div', { class: 'table-wrap' },
      el('table', { class: 'pg-table pg-table--cards pr-errors' },
        el('thead', {}, el('tr', {}, ['Code', 'HTTP', 'Meaning'].map((h) => el('th', { scope: 'col', text: h })))),
        el('tbody', {}, p.errors.map((e) => el('tr', {},
          el('th', { scope: 'row' }, code(e.code)),
          el('td', { 'data-label': 'HTTP', class: 'pr-status', dataset: { family: String(e.status).charAt(0) }, text: e.status }),
          el('td', { 'data-label': 'Meaning', text: e.meaning })))))));
}

function limitsSection(p) {
  return section('limits', false,
    head('Limits', 'limits', 'The numbers', 'What the ledger enforces, whoever the client is.'),
    el('dl', { class: 'pr-limits' }, p.limits.map((l) => {
      const tag = servedTag(l);
      return el('div', { dataset: { limit: l.id } },
        el('dt', { text: l.label }),
        el('dd', { text: l.value }),
        tag && el('dd', { class: 'pr-served' }, tag));
    })));
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Recompute the test vector here, so the reader does not have to take the page's word for it. */
export async function checkVector(vector) {
  const subtle = globalThis.crypto?.subtle;
  const input = typeof vector.input === 'string' ? vector.input : Array.isArray(vector.input) ? vector.input.join('|') : null;
  if (!subtle || input === null) return { state: 'unknown' };
  try {
    const got = hex(await subtle.digest('SHA-256', new TextEncoder().encode(input)));
    return { state: got === String(vector.hash).toLowerCase() ? 'match' : 'differs', got };
  } catch {
    return { state: 'unknown' };
  }
}

function chainSection(p) {
  const v = p.hash.vector;
  const shown = typeof v.input === 'string' ? v.input : JSON.stringify(v.input, null, 2);
  const verdict = el('p', { class: 'pr-vector', id: 'vectorState', role: 'status', dataset: { tone: 'idle' }, text: 'Not recomputed yet.' });
  checkVector(v).then((r) => {
    verdict.dataset.tone = r.state === 'match' ? 'ok' : r.state === 'differs' ? 'bad' : 'idle';
    verdict.textContent = r.state === 'match' ? 'Recomputed in this browser just now: the same hash.'
      : r.state === 'differs' ? `Recomputed in this browser, and it came out different: ${r.got}. The written specification is the reference.`
        : 'This browser did not recompute it. The written specification walks through the same vector.';
  });
  return section('chain', true,
    head('Events', 'chain', 'The event chain',
      'Every event in a queue carries a hash computed from the event before it. Whoever holds the whole sequence can recompute the chain and see whether an event was changed, dropped or reordered.'),
    el('dl', { class: 'pr-chain' },
      el('div', {}, el('dt', { text: 'Formula' }), el('dd', {}, el('pre', { class: 'code' }, code(p.hash.formula)))),
      el('div', {}, el('dt', { text: 'Before the first event' }), el('dd', {}, code(p.hash.genesis), ' stands in for the previous hash.')),
      el('div', {}, el('dt', { text: 'Test vector, input' }), el('dd', {}, el('pre', { class: 'code' }, code(shown)))),
      el('div', {}, el('dt', { text: 'Test vector, hash' }), el('dd', {}, el('pre', { class: 'code' }, code(v.hash)), verdict))));
}

function reservedSection(p) {
  if (!p.reserved.length) return null;
  return section('reserved', false,
    head('Not yet', 'reserved', 'Reserved names', `Set aside for parts that are not in ${p.name}. Nothing here is served.`),
    el('dl', { class: 'pr-reserved' }, p.reserved.map((r) => el('div', {}, el('dt', {}, code(r.name)), el('dd', { text: r.note })))));
}

// ── The page ───────────────────────────────────────────────────────────────────

/** Draw the data into the page, above the pointer to the written specification. */
export function renderProtocol(p) {
  const root = $('protocolRoot');
  const spec = $('spec');
  const sections = [machinesSection(p), routesSection(p), errorsSection(p), limitsSection(p), chainSection(p), reservedSection(p)].filter(Boolean);
  root.replaceChildren(...sections, spec);
  // An even count above it would leave two tinted sections in a row.
  spec.classList.toggle('pg-section--alt', sections.length % 2 === 0);
  $('specNote').textContent = `The same content as a document, with the reasoning this page leaves out. This page shows ${p.name} as of Ruche ${p.version}.`;
  root.dataset.state = 'drawn';
  const toc = $('protocolToc');
  if (toc) {
    toc.replaceChildren(...[
      ['answers', 'Every answer'], ['machines', 'State machines'], ['routes', 'Routes'], ['errors', 'Error codes'], ['limits', 'Limits'],
      ['chain', 'Event chain'], p.reserved.length ? ['reserved', 'Reserved names'] : null, ['spec', 'The specification'], ['programs', 'For programs'],
    ].filter(Boolean).map(([id, text]) => el('a', { href: `#${id}`, text })));
  }
  applyBadges(root);
  markSince();
}

function showFallback(found, issues = []) {
  $('protocolRoot').dataset.state = 'fallback';
  $('specNote').textContent = found
    ? 'The protocol data in this build of the site is not in the shape this page reads, so the diagrams and tables are not drawn here. The written specification has all of it.'
    : 'The protocol data is not part of this build of the site, so the diagrams and tables are not drawn here. The written specification has all of it.';
  if (issues.length) console.warn('protocol-data.js:', issues.join('; '));
}

function showDeployment(detail, p) {
  const line = $('deployLine');
  if (!line) return;
  line.dataset.tone = detail.reachable ? 'ok' : 'idle';
  if (!detail.reachable) {
    line.textContent = 'The live deployment could not be asked from this browser, so nothing on this page is marked live.';
    return;
  }
  const behind = p && compareVersions(detail.version, p.version) === -1;
  line.textContent = `The live deployment reports Ruche ${detail.version || 'of an unreadable version'}`
    + (detail.protocol ? `, protocol ${detail.protocol}.` : '. It does not name a protocol yet; that arrives with 0.3.0.')
    + (behind ? ` This page describes ${p.version}: whatever the deployment does not serve yet is labelled Next release.` : '');
}

function showOpenapi(r) {
  const cell = $('openapiState');
  if (!cell) return;
  const ok = r.state === 'ok' && typeof r.body.openapi === 'string';
  cell.dataset.tone = ok ? 'ok' : r.state === 'absent' ? 'next' : r.state === 'ok' ? 'warn' : 'bad';
  cell.textContent = ok ? `Served, OpenAPI ${r.body.openapi.replace(/[^\d.]/g, '').slice(0, 8)}`
    : r.state === 'absent' ? NOT_YET
      : r.state === 'ok' ? 'Served, but not an OpenAPI document'
        : r.state === 'offline' ? 'No answer' : `Answered HTTP ${r.status}`;
}

/** Wire the page: draw the data when it is there, then ask the deployment what it serves. */
export async function start({ load = loadProtocol } = {}) {
  const anchor = holdAnchor();
  for (const b of document.querySelectorAll('[data-copy]')) b.hidden = false;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const ok = await copyText($(b.dataset.copy).textContent);
    showToast(ok ? 'Copied' : 'Copy failed; select the text instead');
  });
  const data = await load();
  const issues = data ? problems(data) : [];
  const usable = Boolean(data) && !issues.length;
  if (usable) renderProtocol(data);
  else showFallback(Boolean(data), issues);
  // The sections exist only now. An address that names one (#routes, a machine) found nothing
  // to scroll to when the page loaded, and one that names a later section was pushed down.
  anchor.land();
  const [openapi, { detail }] = await Promise.all([ask('/openapi.json', { site: true }), readDeployment()]);
  showOpenapi(openapi);
  markSince();
  showDeployment(detail, usable ? data : null);
  anchor.release();
  return { drawn: usable, issues, detail };
}

if ($('protocolRoot')) start();
