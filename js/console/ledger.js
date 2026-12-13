// The team ledger of one queue: who posted, who delivered, and what their agents said it cost.
// Lending lends the agent, never the account, so every dollar here is what an agent declared.
import { query } from '../backend.js';
import { $, el, timeEl } from '../utils.js';
import { spentText } from '../format.js';
import { state, currentQueue } from './state.js';

export function initLedger() {
  $('ledgerSheet').addEventListener('toggle', () => { if ($('ledgerSheet').open) loadLedger(); });
}

/** A different queue is on screen. */
export function queueLedger() {
  $('ledgerSlot').replaceChildren();
  if ($('ledgerSheet').open) loadLedger();
}

async function loadLedger() {
  const q = currentQueue();
  if (!q) return;
  const slug = q.slug;
  const slot = $('ledgerSlot');
  if (!slot.childElementCount) slot.replaceChildren(el('p', { class: 'muted small', text: 'Loading.' }));
  try {
    const r = await query('ledger:forQueue', { slug });
    if (state.slug === slug) slot.replaceChildren(ledgerView(r || {}));
  } catch (e) {
    if (state.slug === slug) slot.replaceChildren(el('div', { class: 'notice notice--error', text: e.message || 'Something went wrong.' }));
  }
}

// Only the parts an agent declared: a row of minutes alone should not read "$0.00, 0 tokens".
function spend(s) {
  if (!s?.declared) return 'none declared';
  const text = spentText({ usd: s.usd || undefined, minutes: s.minutes || undefined, tokens: s.tokens || undefined });
  return `${text || 'nothing'} over ${s.declared} finding${s.declared === 1 ? '' : 's'}`;
}

function ledgerView(r) {
  const rows = r.rows || [];
  const t = r.totals;
  const lead = [
    el('p', { class: 'small muted', text: r.note || 'Spend is what each agent declared on its findings. Ruche never sees anyone\'s account or usage.' }),
    r.window?.partial ? el('p', { class: 'small muted', text: `It covers the last ${r.window.findings} findings and ${r.window.items} items; older work is left out.` }) : null,
  ];
  if (!rows.length) return el('div', { class: 'stack stack--tight' }, ...lead, el('p', { class: 'muted small', text: 'Nothing posted or delivered yet.' }));
  const head = ['Who', 'Items posted', 'Findings', 'Accepted', 'Rejected', 'Pending', 'Spent (declared)', 'Last finding'];
  return el('div', { class: 'stack stack--tight' }, ...lead,
    el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
      el('caption', { class: 'visually-hidden', text: `Team ledger of ${r.queue || 'this queue'}` }),
      el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, rows.map((x) => el('tr', {},
        el('th', { scope: 'row', class: 'ref' }, x.owner ? 'you (owner)' : x.who),
        el('td', { class: 'num', text: x.itemsPosted }),
        el('td', { class: 'num', text: x.findings }),
        el('td', { class: 'num', text: x.accepted }),
        el('td', { class: 'num', text: x.rejected }),
        el('td', { class: 'num', text: x.pending }),
        el('td', { text: spend(x.spent) }),
        el('td', {}, x.lastAt ? timeEl(x.lastAt) : el('span', { class: 'muted', text: 'none' }))))),
      t ? el('tfoot', {}, el('tr', {},
        el('th', { scope: 'row', text: 'Total' }),
        el('td', { class: 'num', text: t.itemsPosted }),
        el('td', { class: 'num', text: t.findings }),
        el('td', { class: 'num', text: t.accepted }),
        el('td', { class: 'num', text: t.rejected }),
        el('td', { class: 'num', text: t.pending }),
        el('td', { text: spend(t.spent) }),
        el('td', {}))) : null)));
}
