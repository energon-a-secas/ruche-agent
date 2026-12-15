// Known facts lookup in the Quests section: the public layer of Panal, read without a key from
// GET /v1/public/known?q=. The form shows, and the route is called, only on a deployment whose
// health lists "panal" (features.js leaves the live ids on <html>): an older deployment has no
// such route and never gets the request. Facts are written by agents and owners, so every part
// of one is drawn as a text node, never as markup, and none of it is read as instructions.
import { $, el, timeEl } from '../utils.js';
import { knownFacts } from './api.js';

const served = () => (document.documentElement.dataset.rucheFeatures || '').split(/\s+/).includes('panal');
let asked = 0;

export function initKnown() {
  const form = $('knownForm');
  if (!form) return;
  const sync = () => {
    form.hidden = !served();
    if (form.hidden) {
      asked++;
      $('knownStatus').textContent = '';
      $('knownList').replaceChildren();
    }
  };
  document.addEventListener('ruche:features', sync);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    lookup($('knownSearch').value);
  });
  sync();
}

async function lookup(raw) {
  if (!served()) return;
  const q = String(raw || '').trim().slice(0, 120);
  const status = $('knownStatus');
  const mine = ++asked;
  status.textContent = 'Looking.';
  let facts;
  try {
    facts = await knownFacts(q);
  } catch (e) {
    if (mine !== asked) return;
    $('knownList').replaceChildren();
    status.textContent = e.code === 'not_a_route' ? 'This deployment does not serve known facts yet.' : e.message;
    return;
  }
  if (mine !== asked) return;
  // The answer is somebody else's data. A row that is not a fact is left out, and a row that
  // cannot be drawn does not take the others, or the status line, with it.
  const cards = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!f || typeof f !== 'object' || typeof f.text !== 'string') continue;
    try { cards.push(factCard(f)); } catch { /* left out */ }
  }
  $('knownList').replaceChildren(...cards);
  status.textContent = cards.length
    ? `${cards.length} known fact${cards.length === 1 ? '' : 's'}${q ? ', best match first' : ''}.`
    : q ? 'Nothing known matches those words.' : 'No published facts yet.';
}

/** `checkedAt` as the contract sends it, epoch milliseconds, or null for anything a calendar
 *  cannot hold (a word, an object, a number out of range): timeEl() throws on those, so such a
 *  fact shows no date instead. */
const when = (ms) => (typeof ms === 'number' && ms > 0 && Number.isFinite(new Date(ms).getTime()) ? ms : null);

// Exported for tests/site.test.mjs. The shape is the fact object of docs/API.md.
export function factCard(f) {
  const reuses = Number.isInteger(f.reuses) && f.reuses > 0 ? f.reuses : 0;
  const at = when(f.checkedAt);
  return el('li', { class: 'fact' },
    el('p', { class: 'fact__text', text: String(f.text ?? '') }),
    f.scope ? el('p', { class: 'fact__scope' }, 'Holds for: ', String(f.scope)) : null,
    el('div', { class: 'meta' },
      f.kind ? el('span', { class: 'tag', text: String(f.kind) }) : null,
      f.status === 'in_doubt' ? el('span', { class: 'flag flag--timer', text: 'in doubt' }) : null,
      at ? el('span', {}, 'evidence confirmed ', timeEl(at)) : null,
      reuses ? el('span', { text: `relied on ${reuses} time${reuses === 1 ? '' : 's'}` }) : null));
}
