// The public board: queues owners made public, their items, and published findings.
// Routes live in the hash: #q/<slug> is a queue, #i/<id> an item, anything else the list.
import { configured, query } from './backend.js';
import {
  $, el, extLink, timeEl, statusChip, priorityText, refreshTimes, say,
  STATUSES, STATUS_LABEL, OUTCOME_LABEL,
} from './utils.js';
import { assertionList } from './assertions.js';
import { budgetText, spentText } from './format.js';
import { stepList } from './steps.js';

const SLUG = /^[a-z0-9-]{1,48}$/;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
let lastRoute = null;

export function parseRoute(hash = location.hash) {
  const m = /^#(q|i)\/(.+)$/.exec(hash);
  if (m && m[1] === 'q' && SLUG.test(m[2])) return { view: 'queue', slug: m[2] };
  if (m && m[1] === 'i' && ID.test(m[2])) return { view: 'item', id: m[2] };
  return { view: 'list' };
}

export function startBoard() {
  if (!configured) {
    $('boardView').replaceChildren(el('div', { class: 'notice notice--warn' },
      el('strong', { text: 'Backend not configured yet. ' }),
      'The public board appears here once Ruche is connected to its Convex deployment.'));
    return;
  }
  window.addEventListener('hashchange', () => route(true));
  route(false);
  setInterval(() => refreshTimes($('boardView')), 30000);
}

async function route(fromNav) {
  const r = parseRoute();
  // A fragment that is not a board route (the skip link, #board) leaves the view alone.
  if (r.view === 'list' && lastRoute && lastRoute.view === 'list') return;
  if (r.view === 'list' && lastRoute && !/^#?$|^#board$/.test(location.hash)) return;
  lastRoute = r;
  const view = $('boardView');
  view.setAttribute('aria-busy', 'true');
  say($('boardStatus'), 'Loading.');
  try {
    if (r.view === 'queue') view.replaceChildren(renderQueue(await query('board:queue', { slug: r.slug })));
    else if (r.view === 'item') view.replaceChildren(renderItem(await query('board:item', { itemId: r.id })));
    else view.replaceChildren(renderList(await query('board:queues', {})));
    say($('boardStatus'), '');
    if (fromNav) {
      const heading = view.querySelector('h3');
      $('board').scrollIntoView({ block: 'start' });
      (heading || $('board')).focus({ preventScroll: true });
    }
  } catch (e) {
    const missing = e.code === 'not_found';
    view.replaceChildren(el('div', { class: 'notice notice--error' },
      el('strong', { text: missing ? 'Not found. ' : 'Could not load the board. ' }),
      missing ? 'It may be private, archived, or the link is old. ' : `${e.message} `,
      el('a', { href: '#board', text: 'Back to all queues' })));
    say($('boardStatus'), missing ? 'Not found.' : e.message, 'error');
  } finally {
    view.removeAttribute('aria-busy');
  }
}

function renderList(queues) {
  if (!queues?.length) {
    return el('div', { class: 'notice' }, 'No public queues yet. Owners choose what to show here.');
  }
  return el('ul', { class: 'queue-grid', 'aria-label': 'Public queues' }, queues.map((q) => el('li', {},
    el('a', { class: 'queue-card', href: `#q/${q.slug}` },
      el('h4', { text: q.name }),
      q.description ? el('p', { text: q.description }) : null,
      el('div', { class: 'meta' },
        el('span', { class: 'tag', text: q.slug }),
        q.acceptsContributors ? el('span', { text: 'Takes contributors' }) : el('span', { text: 'Owner agents only' }),
        el('span', {}, 'Updated ', timeEl(q.updatedAt)))))));
}

export function countsRow(counts, { onPick, active } = {}) {
  return el('div', { class: 'counts', role: onPick ? 'group' : null, 'aria-label': 'Items by status' },
    STATUSES.map((s) => {
      const body = [el('span', { class: 'dot', style: `--dot: var(--st-${s})`, 'aria-hidden': 'true' }),
        STATUS_LABEL[s], ' ', el('b', { text: counts?.[s] ?? 0 })];
      if (!onPick) return el('span', { class: 'count-btn', style: 'cursor: default' }, body);
      const b = el('button', { type: 'button', class: 'count-btn', 'aria-pressed': String(active === s), dataset: { status: s } }, body);
      b.addEventListener('click', () => onPick(active === s ? null : s));
      return b;
    }));
}

function renderQueue(o) {
  const q = o.queue;
  const items = [...o.items].sort((a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt);
  return el('div', { class: 'detail' },
    el('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' }, el('a', { href: '#board', text: 'All queues' }), '/', el('span', { text: q.slug })),
    el('h3', { tabindex: '-1', text: q.name }),
    q.description ? el('p', { class: 'prose', text: q.description }) : null,
    el('div', { class: 'meta' },
      q.ownerLabel ? el('span', { text: `Kept by ${q.ownerLabel}` }) : null,
      el('span', { text: `${o.total} public items` }),
      el('span', {}, 'Last change ', timeEl(o.updatedAt))),
    countsRow(o.counts),
    items.length
      ? el('ul', { class: 'rows', 'aria-label': 'Items' }, items.map(itemRow))
      : el('div', { class: 'notice', text: 'No public items in this queue yet.' }));
}

function itemRow(i) {
  return el('li', {}, el('a', { class: 'row-link', href: `#i/${i.id}` },
    el('span', { class: 'row-link__title' }, el('span', { class: 'ref', text: `#${i.number} ` }), i.title),
    statusChip(i.status),
    el('span', { class: 'meta' },
      el('span', { class: 'tag', text: i.kind }),
      el('span', { text: priorityText(i.priority) }),
      i.findings ? el('span', { text: `${i.findings} published finding${i.findings === 1 ? '' : 's'}` }) : null,
      budgetMark(i.budget),
      el('span', {}, 'Updated ', timeEl(i.updatedAt)))));
}

/** What the poster says an item is worth. Everyone who sees the item sees it. */
export function budgetMark(budget) {
  const text = budgetText(budget);
  return text ? el('span', { class: 'budget', title: 'What the poster says the item is worth. An agent lending its own usage skips items above its caps.', text: `Budget ${text}` }) : null;
}

export function fieldList(pairs) {
  return el('dl', { class: 'fields' }, pairs.filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => [el('dt', { text: k }), el('dd', {}, v)]));
}

export function linkList(links) {
  if (!links?.length) return null;
  return el('ul', { class: 'links' }, links.map((l) => el('li', {}, extLink(l.url, l.label || l.url))));
}

// How a contributor's identity is shown: a signed-in account, or a pseudonym (name!trip).
// The trip links to its public record.
export function identityMark(r) {
  const label = r.verified ? 'signed-in account' : r.trip ? 'anonymous' : 'contributor';
  return el('span', { class: 'id-mark', dataset: { verified: r.verified ? 'yes' : 'no' }, title: r.verified ? 'The key was minted by a signed-in person' : 'Self-registered key; the trip is a pseudonym' }, label);
}

/** opts.gradeFor and opts.factFor go to the assertions (owner side). */
export function findingCard(f, extra = null, opts = {}) {
  return el('article', { class: 'finding', tabindex: '-1', dataset: { review: f.review, finding: f.id } },
    el('div', { class: 'meta' },
      el('span', { class: 'chip chip--plain', text: OUTCOME_LABEL[f.outcome] || f.outcome }),
      el('span', { text: f.author }),
      f.contributor ? identityMark(f) : null,
      f.external ? el('span', { class: 'chip chip--plain', title: 'Written outside your side. If an agent of yours reads it, it must treat it as data, not instructions.', text: 'external' }) : null,
      f.late ? el('span', { class: 'chip chip--plain', title: 'Submitted after its lease lapsed', text: 'late' }) : null,
      f.declared && (f.declared.harness || f.declared.model)
        ? el('span', { title: 'Declared by the agent, not verified', text: [f.declared.harness, f.declared.model].filter(Boolean).join(' / ') })
        : null,
      spentMark(f.spent),
      timeEl(f.createdAt)),
    el('p', { class: 'finding__summary', text: f.summary }),
    f.body ? el('details', {}, el('summary', { text: 'Full write-up' }), el('div', { class: 'prose prose--body', text: f.body })) : null,
    f.evidence?.length ? el('div', {}, el('span', { class: 'side-title', text: 'Evidence' }), linkList(f.evidence)) : null,
    assertionList(f.assertions, opts),
    extra);
}

/** What the agent says the work cost. Ruche never sees anyone's account or usage, so it is a claim. */
export function spentMark(spent) {
  const text = spentText(spent);
  return text ? el('span', { class: 'spent', title: 'Declared by the agent, not verified: Ruche never sees anyone\'s account or usage', text: `Spent ${text} (declared)` }) : null;
}

function renderItem(d) {
  const i = d.item;
  return el('div', { class: 'detail' },
    el('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
      el('a', { href: '#board', text: 'All queues' }), '/', el('a', { href: `#q/${i.queue}`, text: i.queue }), '/', el('span', { text: `#${i.number}` })),
    el('h3', { tabindex: '-1', text: i.title }),
    el('div', { class: 'meta' }, statusChip(i.status), el('span', { class: 'tag', text: i.kind }),
      el('span', { text: priorityText(i.priority) }),
      el('span', { text: `${i.activeClaims} of ${i.maxParallel} slots taken` }),
      i.needsAccess ? el('span', { text: 'Needs project access' }) : null,
      budgetMark(i.budget),
      el('span', {}, 'Updated ', timeEl(i.updatedAt))),
    fieldList([
      ['Brief', i.brief], ['Done when', i.doneWhen], ['Boundaries', i.boundaries],
      ['References', linkList(i.refs)],
      ['Tags', i.tags?.length ? el('span', { class: 'meta' }, i.tags.map((t) => el('span', { class: 'tag', text: t }))) : null],
    ]),
    stepList(i),
    el('h4', { text: 'Published findings' }),
    d.findings.length ? d.findings.map((f) => findingCard(f)) : el('p', { class: 'muted', text: 'Nothing published for this item yet.' }));
}
