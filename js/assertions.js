import { el, extLink, timeEl } from './utils.js';
import { checkOf, prob } from './format.js';

// Quorum: a finding's single checkable sentences, with what the anchor check found (phase 1) and
// what blind verification decided (phase 2). Owner-only fields (votes, verdicts, audit, reuse) are
// only ever in the owner's view of a finding; this module shows what it was sent and nothing more.
const KIND_LABEL = { observation: 'Observation', negative: 'Not found', inference: 'Inference' };
const ANCHOR = {
  anchored: ['open', 'Quote found', 'The quoted words were found on the cited page'],
  quote_missing: ['stuck', 'Quote not on page', 'The cited page was read and the quoted words are not on it'],
  unfetchable: ['review', 'Page unreadable', 'The cited page could not be read'],
  pending: ['done', 'Checking', 'The quote has not been checked yet'],
  skipped: ['done', 'Not checked', 'Over the number of pages checked per finding'],
};
export const VERDICT_LABEL = { supported: 'Supported', refuted: 'Refuted', insufficient: 'Cannot tell' };

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * opts.gradeFor(a): the owner's grade control. opts.factFor(a): a control that opens the known fact
 * an assertion reused (owner side only, where `factId` is sent).
 */
export function assertionList(list, opts = {}) {
  if (!list?.length) return null;
  return el('div', { class: 'assertions' },
    el('span', { class: 'side-title', text: `Assertions (${list.length})` }),
    el('ol', { class: 'assertions__list', start: 0 }, list.map((a) => assertionItem(a, opts))));
}

/** One assertion as a list item. The console's "Needs you" list reuses it for rows of its own. */
export function assertionItem(a, { gradeFor = null, factFor = null, lead = null } = {}) {
  const anchor = ANCHOR[a.anchor];
  return el('li', { class: 'assertion', dataset: { kind: a.kind } },
    el('div', { class: 'meta' },
      lead,
      el('span', { class: 'chip chip--plain', text: KIND_LABEL[a.kind] || a.kind }),
      anchor ? el('span', { class: 'chip', dataset: { status: anchor[0] }, title: anchor[2], text: anchor[1] }) : null,
      checkChips(a),
      a.from?.length ? el('span', { class: 'small muted', text: `from ${a.from.join(', ')}` }) : null),
    el('p', { class: 'assertion__text', text: a.text }),
    a.scope ? el('p', { class: 'assertion__scope small muted', title: 'The version, date or conditions it holds under' }, 'Scope: ', a.scope) : null,
    a.evidence?.length
      ? el('ul', { class: 'links' }, a.evidence.map((e) => el('li', {},
        extLink(e.url, e.label || e.url),
        e.quote ? el('q', { class: 'assertion__quote', text: e.quote }) : null,
        e.state === 'unfetchable' && e.reason ? el('span', { class: 'small muted', text: ` (${e.reason})` }) : null)))
      : null,
    voteLine(a),
    a.factId && factFor ? factFor(a) : null,
    verdictList(a.verdicts),
    gradeFor ? gradeFor(a) : null);
}

function checkChips(a) {
  const c = checkOf(a);
  const out = [];
  if (c) out.push(el('span', { class: 'chip', dataset: { check: c.state }, title: c.title, text: c.label }));
  // A reuse is marked even on a queue with blind verification off, where there is no check.
  if (a.reused === true && c?.state !== 'reused') {
    out.push(el('span', { class: 'chip', dataset: { check: 'reused' }, title: 'It rests on a known fact', text: 'Reused known fact' }));
  }
  // An audit is picked at random from what verifiers confirmed. Grading it is what makes the
  // stated probability checkable; once graded it stays marked as audited.
  if (a.audit === true) {
    const pending = a.check === 'confirmed';
    out.push(el('span', {
      class: 'chip', dataset: { check: pending ? 'audit' : 'graded' },
      title: 'Picked at random from what verifiers confirmed, for you to grade. Your grades check the stated probability.',
      text: pending ? 'Audit: grade it' : 'Audited',
    }));
  }
  return out;
}

// Owner side only: how many verdicts counted, how many tasks went out, and the belief so far.
function voteLine(a) {
  if (typeof a.check !== 'string' || a.check === 'reused') return null;
  // An inference goes straight to the owner; with no task served there is nothing to count.
  if (!a.served && !a.votes && !a.decidedAt) return null;
  const decided = a.check === 'confirmed' || a.check === 'refuted';
  const parts = [`${plural(a.votes ?? 0, 'vote')} counted`, `${plural(a.served ?? 0, 'task')} served`];
  if (!decided && typeof a.belief === 'number') parts.push(`P(true) ${prob(a.belief)} so far`);
  return el('p', { class: 'small muted assertion__votes' }, parts.join(', '),
    a.decidedAt ? [', decided ', timeEl(a.decidedAt)] : null);
}

// Owner side only: each verdict, with the verifier's declared model family. Verifiers never saw
// the author, and nobody sees a verdict before the assertion is decided.
function verdictList(verdicts) {
  if (!verdicts?.length) return null;
  return el('details', { class: 'verdicts' },
    el('summary', { class: 'small', text: `Verdicts (${verdicts.length})` }),
    el('ul', { class: 'verdicts__list' }, verdicts.map((v) => el('li', { class: 'verdict' },
      el('div', { class: 'meta' },
        el('strong', { text: v.display || 'verifier' }),
        el('span', { class: 'tag', title: 'The model family the verifier declared', text: v.family || 'undeclared' }),
        v.verdict ? el('span', { class: 'chip', dataset: { verdict: v.verdict }, text: VERDICT_LABEL[v.verdict] || v.verdict }) : null,
        v.at ? timeEl(v.at) : null),
      v.note ? el('p', { class: 'verdict__note small', text: v.note }) : null,
      v.evidence?.length ? el('ul', { class: 'links' }, v.evidence.map((u) => el('li', {}, extLink(u)))) : null))));
}
