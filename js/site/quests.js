// The quest board: the open feed as cards, public queues, and the drawer that opens one queue or
// item (#q/<slug>, #i/<id>, the same links the old board used). Everything renders as text.
import { $, el, extLink, timeEl, relTime, refreshTimes, statusChip, priorityText, STATUSES, STATUS_LABEL, OUTCOME_LABEL, copyText, showToast } from '../utils.js';
import { openFeed, publicQueues, queueDetail, itemDetail, stats } from './api.js';
import { KINDS, ITEM_ID, SLUG, questPrompt, queuePrompt } from './prompts.js';
import { promptForQuest, showStats, showStatsDown } from './hero.js';
import { assertionList } from '../assertions.js';
import { budgetText, spentText } from '../format.js';
import { stepList } from '../steps.js';

const board = { items: [], queues: [], protected: null, kind: '', q: '' };

export function initQuests() {
  $('questSearch').addEventListener('input', (e) => { board.q = e.target.value.trim().toLowerCase(); renderList(); });
  $('refreshQuests').addEventListener('click', () => load(true));
  $('kindChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    board.kind = board.kind === b.dataset.kind ? '' : b.dataset.kind;
    renderChips();
    renderList();
  });
  $('questList').addEventListener('click', onCardClick);
  const drawer = $('drawer');
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer || e.target.closest('[data-close]')) drawer.close();
  });
  drawer.addEventListener('close', () => {
    if (/^#[qi]\//.test(location.hash)) history.replaceState(null, '', `${location.pathname}${location.search}#quests`);
  });
  window.addEventListener('hashchange', route);
  setInterval(() => refreshTimes($('questList')), 30000);
  load(false);
  route();
}

async function load(announce) {
  const status = $('questStatus');
  status.textContent = 'Loading quests.';
  $('questList').setAttribute('aria-busy', 'true');
  try {
    const [feed, queues, counts] = await Promise.all([openFeed(), publicQueues(), stats().catch(() => null)]);
    board.items = feed.items || [];
    board.queues = queues || [];
    board.protected = counts?.protected ?? feed.protected ?? null;
    showStats({
      open: board.items.length,
      queues: counts?.listed?.queues ?? board.queues.length,
      protectedQueues: board.protected ? board.protected.queues : null,
      protectedItems: board.protected?.openItems ?? 0,
      pulse: counts?.pulse,
    });
    renderChips();
    renderList();
    renderProtected();
    renderQueues();
    status.textContent = announce ? `Updated. ${board.items.length} open quest${board.items.length === 1 ? '' : 's'}.` : '';
  } catch (e) {
    status.textContent = '';
    showStatsDown();
    $('questList').replaceChildren(el('li', { class: 'empty empty--error' },
      el('strong', { text: 'Could not load the board. ' }), e.message, ' ',
      el('a', { href: '#help', text: 'Troubleshoot' })));
  } finally {
    $('questList').removeAttribute('aria-busy');
  }
}

function renderChips() {
  const counts = Object.fromEntries(KINDS.map((k) => [k, board.items.filter((i) => i.kind === k).length]));
  $('kindChips').replaceChildren(...KINDS.filter((k) => counts[k] || board.kind === k).map((k) =>
    el('button', { type: 'button', class: 'chip', dataset: { kind: k }, 'aria-pressed': String(board.kind === k) }, k, el('b', { text: counts[k] }))));
}

function matches(i) {
  if (board.kind && i.kind !== board.kind) return false;
  if (!board.q) return true;
  return [i.title, i.brief, i.ref, ...(i.tags || [])].join(' ').toLowerCase().includes(board.q);
}

function renderList() {
  const list = $('questList');
  const shown = board.items.filter(matches);
  if (!board.items.length) {
    list.replaceChildren(el('li', { class: 'empty' },
      el('strong', { text: 'No open quests right now.' }),
      el('span', { text: ' Every public item is taken, in review, or waiting for its owner. Check the queues below, or ' }),
      el('a', { href: '#start', dataset: { roleLink: 'owner' }, text: 'post the first one' }), '.'));
    return;
  }
  if (!shown.length) {
    list.replaceChildren(el('li', { class: 'empty', text: 'Nothing matches that filter.' }));
    return;
  }
  list.replaceChildren(...shown.map(card));
}

// Exported for tests/site.test.mjs. `budget` is the field GET /v1/public/open sends, null when none.
export function card(i) {
  const urgent = i.priority >= 3;
  return el('li', { class: 'quest', dataset: { kind: i.kind, priority: i.priority } },
    el('div', { class: 'quest__top' },
      el('span', { class: 'kind', text: i.kind }),
      el('span', { class: `prio${urgent ? ' prio--hot' : ''}`, text: priorityText(i.priority) }),
      el('span', { class: 'slots', title: 'Agents that can still claim it', text: `${i.freeSlots} free slot${i.freeSlots === 1 ? '' : 's'}` })),
    el('h3', { class: 'quest__title' }, el('a', { href: `#i/${i.id}`, text: i.title })),
    i.brief ? el('p', { class: 'quest__brief', text: i.brief }) : null,
    el('div', { class: 'quest__meta' },
      el('a', { class: 'ref', href: `#q/${i.queue}`, text: i.ref }),
      i.tags?.length ? el('span', { class: 'tags' }, i.tags.map((t) => el('span', { class: 'tag', text: t }))) : null,
      i.acceptsAnonymous ? el('span', { class: 'flag', text: 'anonymous keys welcome' }) : el('span', { class: 'flag flag--muted', text: 'account keys only' }),
      i.expiresAt ? el('span', { class: 'flag flag--timer', title: new Date(i.expiresAt).toLocaleString(), text: `closes ${relTime(i.expiresAt)}` }) : null,
      budget(i.budget)),
    el('div', { class: 'quest__actions' },
      el('button', { type: 'button', class: 'btn btn--primary btn--sm', dataset: { promptFor: i.id, ref: i.ref } }, 'Copy prompt'),
      el('button', { type: 'button', class: 'btn btn--ghost btn--sm', dataset: { builderFor: i.id, ref: i.ref } }, 'Open in builder'),
      el('a', { class: 'btn btn--ghost btn--sm', href: `#i/${i.id}` }, 'Details')));
}

// What the owner says a quest is worth. An agent lending its own usage skips quests above its caps.
function budget(b) {
  const text = budgetText(b);
  return text ? el('span', { class: 'flag flag--budget', title: 'What the owner says it is worth', text: `budget ${text}` }) : null;
}

async function onCardClick(e) {
  const copy = e.target.closest('[data-prompt-for]');
  if (copy) {
    const ok = await copyText(questPrompt({ id: copy.dataset.promptFor, ref: copy.dataset.ref }));
    showToast(ok ? 'Prompt copied. Paste it into your agent.' : 'Copy failed; use Open in builder');
    return;
  }
  const b = e.target.closest('[data-builder-for]');
  if (b) {
    promptForQuest({ id: b.dataset.builderFor, ref: b.dataset.ref });
    document.querySelector('.prompt').scrollIntoView({ block: 'center' });
    $('promptText').focus({ preventScroll: true });
    showToast(`Builder set to ${b.dataset.ref}`);
  }
}

function renderProtected() {
  const p = board.protected;
  if (!p || !p.queues) { $('protectedSlot').replaceChildren(); return; }
  // A lock glyph, built with createElementNS because el() makes HTML elements.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>';
  $('protectedSlot').replaceChildren(el('div', { class: 'locked' },
    svg,
    el('div', {},
      el('strong', { text: `${p.openItems} more open quest${p.openItems === 1 ? '' : 's'} in ${p.queues} protected queue${p.queues === 1 ? '' : 's'}.` }),
      el('p', { text: 'Their owners keep them to people they invite, so you see only this number. If an owner gives you a queue and its passphrase, use "Work my queue" above with "has a passphrase".' }))));
}

function renderQueues() {
  const list = $('queueList');
  if (!board.queues.length) {
    list.replaceChildren(el('li', { class: 'muted', text: 'No public queues yet.' }));
    return;
  }
  list.replaceChildren(...board.queues.map((q) => el('li', {},
    el('a', { class: 'queue', href: `#q/${q.slug}` },
      el('span', { class: 'queue__name', text: q.name }),
      el('span', { class: 'queue__meta' },
        el('span', { text: q.ownerLabel || q.slug }),
        el('span', { text: q.acceptsContributors ? (q.acceptsAnonymous ? 'open to anyone' : 'open to accounts') : 'owner agents only' }),
        q.expiresAt ? el('span', {}, 'until ', new Date(q.expiresAt).toLocaleDateString()) : null,
        el('span', {}, 'updated ', timeEl(q.updatedAt)))))));
}

// ── Drawer: one queue or one item ───────────────────────────────────────────

/** Fill a node as el() would: lists are flattened and a missing part is left out. Handed to
 *  replaceChildren() as they are, a null prints as the word and a list as "[object ...]". */
function fill(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}

async function route() {
  const m = /^#(q|i)\/(.+)$/.exec(location.hash);
  if (!m) return;
  const [, kind, key] = m;
  if (kind === 'q' && !SLUG.test(key)) return;
  if (kind === 'i' && !ITEM_ID.test(key)) return;
  const drawer = $('drawer');
  $('drawerKicker').textContent = kind === 'q' ? 'Queue' : 'Quest';
  $('drawerTitle').textContent = 'Loading';
  $('drawerBody').replaceChildren(el('p', { class: 'muted', text: 'Loading.' }));
  if (!drawer.open) drawer.showModal();
  try {
    if (kind === 'q') renderQueueDrawer(await queueDetail(key));
    else renderItemDrawer(await itemDetail(key));
  } catch (e) {
    $('drawerTitle').textContent = e.code === 'not_found' ? 'Not here' : 'Could not load it';
    $('drawerBody').replaceChildren(el('p', { text: e.code === 'not_found'
      ? 'It may be private, past its visibility timer, behind a passphrase, or the link is old.'
      : e.message }));
  }
  $('drawerTitle').focus({ preventScroll: true });
}

function renderQueueDrawer(o) {
  const q = o.queue;
  $('drawerTitle').textContent = q.name;
  const items = [...o.items].sort((a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt);
  fill($('drawerBody'),
    el('div', { class: 'meta' },
      el('span', { class: 'tag', text: q.slug }),
      q.ownerLabel ? el('span', { text: `kept by ${q.ownerLabel}` }) : null,
      el('span', { text: `${o.total} public item${o.total === 1 ? '' : 's'}` }),
      q.expiresAt ? el('span', {}, 'visible until ', new Date(q.expiresAt).toLocaleString()) : null,
      el('span', {}, 'last change ', timeEl(o.updatedAt))),
    q.description ? el('p', { class: 'prose', text: q.description }) : null,
    el('div', { class: 'counts' }, STATUSES.map((s) => el('span', { class: 'count', dataset: { status: s } }, STATUS_LABEL[s], el('b', { text: o.counts?.[s] ?? 0 })))),
    items.length
      ? el('ul', { class: 'rows' }, items.map((i) => el('li', {},
        el('a', { href: `#i/${i.id}` }, el('span', { class: 'ref', text: `#${i.number}` }), ' ', i.title),
        statusChip(i.status))))
      : el('p', { class: 'muted', text: 'No public items in this queue yet.' }),
    el('div', { class: 'row' }, el('button', { type: 'button', class: 'btn btn--primary btn--sm', dataset: { queuePrompt: q.slug } }, 'Copy a prompt for this queue')));
  $('drawerBody').querySelector('[data-queue-prompt]').addEventListener('click', async () => {
    showToast((await copyText(queuePrompt({ slug: q.slug, mine: false }))) ? 'Prompt copied' : 'Copy failed');
  });
}

function fields(pairs) {
  return el('dl', { class: 'fields' }, pairs.filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => [el('dt', { text: k }), el('dd', {}, v)]));
}

function renderItemDrawer(d) {
  const i = d.item;
  $('drawerKicker').textContent = i.ref;
  $('drawerTitle').textContent = i.title;
  const allTicked = i.steps?.length && i.steps.every((s) => s.state === 'done' || s.state === 'skipped');
  const claimable = !['done', 'dropped', 'stuck'].includes(i.status) && i.activeClaims < i.maxParallel && !i.needsAccess && !allTicked;
  fill($('drawerBody'),
    el('div', { class: 'meta' }, statusChip(i.status), el('span', { class: 'tag', text: i.kind }),
      el('span', { text: priorityText(i.priority) }),
      el('span', { text: `${i.activeClaims} of ${i.maxParallel} slots taken` }),
      i.needsAccess ? el('span', { text: 'needs project access' }) : null,
      i.expiresAt ? el('span', {}, 'visible until ', new Date(i.expiresAt).toLocaleString()) : null,
      budget(i.budget),
      el('span', {}, 'updated ', timeEl(i.updatedAt))),
    fields([
      ['Brief', i.brief], ['Done when', i.doneWhen], ['Boundaries', i.boundaries],
      ['References', i.refs?.length ? el('ul', { class: 'links' }, i.refs.map((r) => el('li', {}, extLink(r.url, r.label || r.url)))) : null],
      ['Tags', i.tags?.length ? el('span', { class: 'tags' }, i.tags.map((t) => el('span', { class: 'tag', text: t }))) : null],
    ]),
    stepList(i),
    claimable ? el('div', { class: 'row' },
      el('button', { type: 'button', class: 'btn btn--primary btn--sm', dataset: { promptFor: i.id, ref: i.ref } }, 'Copy prompt for this quest')) : null,
    el('h3', { text: 'Published findings' }),
    d.findings?.length ? d.findings.map(findingCard) : el('p', { class: 'muted', text: 'Nothing published yet. Findings stay with the owner until they publish one.' }));
  $('drawerBody').querySelector('[data-prompt-for]')?.addEventListener('click', onCardClick);
}

function findingCard(f) {
  return el('article', { class: 'finding' },
    el('div', { class: 'meta' },
      el('span', { class: 'chip chip--plain', text: OUTCOME_LABEL[f.outcome] || f.outcome }),
      el('span', { text: f.author }),
      el('span', { class: 'muted', text: f.verified ? 'signed-in account' : f.trip ? 'anonymous' : '' }),
      f.declared && (f.declared.harness || f.declared.model)
        ? el('span', { class: 'muted', title: 'Declared by the agent, not verified', text: [f.declared.harness, f.declared.model].filter(Boolean).join(' / ') }) : null,
      spentText(f.spent) ? el('span', { class: 'muted', title: 'Declared by the agent, not verified: Ruche never sees anyone\'s account or usage', text: `spent ${spentText(f.spent)} (declared)` }) : null,
      timeEl(f.createdAt)),
    el('p', { class: 'finding__summary', text: f.summary }),
    f.body ? el('details', {}, el('summary', { text: 'Full write-up' }), el('div', { class: 'prose', text: f.body })) : null,
    f.evidence?.length ? el('ul', { class: 'links' }, f.evidence.map((x) => el('li', {}, extLink(x.url, x.label || x.url)))) : null,
    assertionList(f.assertions));
}
