import { el, extLink } from './utils.js';

// Quorum phase 1: a finding's single checkable sentences, with what the anchor check found.
const KIND_LABEL = { observation: 'Observation', negative: 'Not found', inference: 'Inference' };
const ANCHOR = {
  anchored: ['open', 'Quote found', 'The quoted words were found on the cited page'],
  quote_missing: ['stuck', 'Quote not on page', 'The cited page was read and the quoted words are not on it'],
  unfetchable: ['review', 'Page unreadable', 'The cited page could not be read'],
  pending: ['done', 'Checking', 'The quote has not been checked yet'],
  skipped: ['done', 'Not checked', 'Over the number of pages checked per finding'],
};

export function assertionList(list, gradeFor = null) {
  if (!list?.length) return null;
  return el('div', { class: 'assertions' },
    el('span', { class: 'side-title', text: `Assertions (${list.length})` }),
    el('ol', { class: 'assertions__list', start: 0 }, list.map((a) => {
      const anchor = ANCHOR[a.anchor];
      return el('li', { class: 'assertion', dataset: { kind: a.kind } },
        el('div', { class: 'meta' },
          el('span', { class: 'chip chip--plain', text: KIND_LABEL[a.kind] || a.kind }),
          anchor ? el('span', { class: 'chip', dataset: { status: anchor[0] }, title: anchor[2], text: anchor[1] }) : null,
          a.from?.length ? el('span', { class: 'small muted', text: `from ${a.from.join(', ')}` }) : null),
        el('p', { class: 'assertion__text', text: a.text }),
        a.evidence?.length
          ? el('ul', { class: 'links' }, a.evidence.map((e) => el('li', {},
            extLink(e.url, e.label || e.url),
            e.quote ? el('q', { class: 'assertion__quote', text: e.quote }) : null,
            e.state === 'unfetchable' && e.reason ? el('span', { class: 'small muted', text: ` (${e.reason})` }) : null)))
          : null,
        gradeFor ? gradeFor(a) : null);
    })));
}
