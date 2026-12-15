import { el, timeEl } from './utils.js';

// A standing checklist: an item's steps, ticked by the agents that worked it in turn. Everyone
// who sees the item sees each step's state; who ticked it and the note come only to the owner.
const STATE = {
  done: ['open', 'Done'],
  skipped: ['done', 'Skipped'],
  blocked: ['stuck', 'Blocked'],
  todo: ['review', 'To do'],
};

// `round: false` when the title already names the round (the console's "Round N"), so the
// heading does not say it twice.
export function stepList(item, { title = 'Checklist', round = true } = {}) {
  const steps = item?.steps;
  if (!steps?.length) return null;
  const p = item.progress || {};
  const ticked = (p.done || 0) + (p.skipped || 0);
  return el('div', { class: 'steps' },
    el('span', { class: 'side-title', text: `${title}: ${ticked} of ${steps.length} ticked${round && item.round > 1 ? `, round ${item.round}` : ''}${p.blocked ? `, ${p.blocked} blocked` : ''}` }),
    el('ol', { class: 'steps__list' }, steps.map((s) => {
      const [chip, label] = STATE[s.state] || ['review', s.state];
      return el('li', { class: 'step', dataset: { state: s.state } },
        el('div', { class: 'meta' },
          el('span', { class: 'chip', dataset: { status: chip }, text: label }),
          el('code', { class: 'small muted', text: s.id }),
          s.by ? el('span', { class: 'small muted' }, s.by, s.at ? ', ' : '', s.at ? timeEl(s.at) : '') : null),
        el('p', { class: 'step__text', text: s.text }),
        s.note ? el('p', { class: 'step__note small', text: s.note }) : null);
    })));
}

/** The owner's edit box: one step per line, "id: text" keeps a step's id (and its progress). */
export function stepsText(steps) {
  return (steps || []).map((s) => `${s.id}: ${s.text}`).join('\n');
}

export function parseSteps(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, '').trim()).filter(Boolean).map((l) => {
    const m = /^([a-z0-9][a-z0-9-]{0,31}):\s+(.+)$/.exec(l);
    return m ? { id: m[1], text: m[2] } : { text: l };
  });
}
