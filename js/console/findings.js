// Findings in the item panel: review, publish (with the leak check), and record.
import { mutation } from '../backend.js';
import { el, say } from '../utils.js';
import { OUTCOME_LABEL } from '../utils.js';
import { findingCard } from '../board.js';
import { field, parseRefs, run, statusLine } from './ui.js';
import { openFact } from './known.js';
import { ignoreRepeats, twoStep } from './twostep.js';

export function findingsSection(findings, { onChange }) {
  const pending = findings.filter((f) => f.review === 'pending').length;
  return el('section', { class: 'panel__section', 'aria-labelledby': 'findingsTitle' },
    el('h3', { id: 'findingsTitle' }, `Findings (${findings.length})`,
      pending ? [' ', el('span', { class: 'badge', text: pending }), el('span', { class: 'visually-hidden', text: ' pending review' })] : null),
    findings.length
      ? findings.map((f) => findingCard(f, reviewControls(f, onChange), { gradeFor: gradeControl(f, onChange), factFor }))
      : el('p', { class: 'muted small', text: 'No findings yet. They arrive here, private to you, as agents submit them.' }));
}

function reviewControls(f, onChange) {
  const status = statusLine();
  const warnSlot = el('div');
  const review = (fields, done) => async (event) => {
    // The second click of a double click is not a second decision. By the time it lands the panel
    // may have been drawn again, with Unpublish where Publish was, or the other way round.
    if (event.detail > 1) return;
    const out = await run(event.currentTarget, status, () => mutation('owner:reviewFinding', { findingId: f.id, fields }));
    if (!out) return;
    if (fields.visibility === 'public' && !out.published && out.warnings?.length) {
      const warning = leakWarning(f, out.warnings, status, onChange);
      warnSlot.replaceChildren(warning);
      say(status, 'Not published yet: check the warnings above.', 'error');
      // Focus goes to the warning, never to the button that overrides it: the Enter that pressed
      // Publish may still be held down, and a key that repeats presses whatever has the focus.
      warning.focus();
      return;
    }
    say(status, done);
    await onChange();
  };
  const btn = (text, cls, fields, done, disabled) => {
    const b = el('button', { type: 'button', class: `btn btn--sm ${cls}`, text, disabled });
    b.addEventListener('click', review(fields, done));
    return b;
  };
  const isPublic = f.visibility === 'public';
  return el('div', { class: 'stack stack--tight' },
    el('div', { class: 'meta' },
      el('span', { class: 'chip', dataset: { status: f.review === 'accepted' ? 'done' : f.review === 'rejected' ? 'stuck' : 'review' }, text: reviewLabel(f.review) }),
      el('span', { text: isPublic ? 'Published' : 'Private' }),
      f.reviewNote ? el('span', { text: `Note: ${f.reviewNote}` }) : null),
    el('div', { class: 'toolbar', role: 'group', 'aria-label': 'Review this finding' },
      btn('Accept', 'btn--secondary', { review: 'accepted' }, 'Accepted.', f.review === 'accepted'),
      btn('Reject', 'btn--secondary', { review: 'rejected' }, 'Rejected.', f.review === 'rejected'),
      isPublic
        ? btn('Unpublish', 'btn--secondary', { visibility: 'private' }, 'Unpublished.')
        : btn('Publish', 'btn--primary', { review: 'accepted', visibility: 'public' }, 'Published.'),
      btn('Accept and close item', 'btn--secondary', { review: 'accepted', closeItem: true }, 'Accepted; item marked done.', false)),
    warnSlot,
    status);
}

// The owner's grade on one assertion. Grades stay private to the owner and feed the
// measurement of how often a missing quote marks a false assertion.
const GRADES = [['', 'Not graded'], ['supported', 'Supported'], ['refuted', 'Refuted'], ['insufficient', 'Cannot tell']];
function gradeControl(f, onChange) {
  return (a) => {
    const id = `grade-${f.id}-${a.position}`;
    const select = el('select', { id, class: 'input' },
      GRADES.map(([value, label]) => el('option', { value, text: label, selected: (a.verdict ?? '') === value })));
    const status = statusLine();
    select.addEventListener('change', async () => {
      const out = await run(select, status, () => mutation('owner:reviewFinding', {
        findingId: f.id, fields: { assertions: [{ position: a.position, verdict: select.value || null }] },
      }), { done: 'Grade saved' });
      if (out) await onChange();
    });
    return el('div', { class: 'assertion__grade' }, el('label', { for: id, class: 'small muted', text: 'Your grade ' }), select, status);
  };
}

// An assertion that reused a known fact links to it, so a doubt about the fact can be followed.
function factFor(a) {
  // The fact's id is on the button so that the fact panel finds it again when it closes: the
  // console's timer draws the item panel again while the fact is being read.
  const b = el('button', { type: 'button', class: 'link-btn small', dataset: { reusedFact: a.factId }, text: 'Open the known fact it reused' });
  b.addEventListener('click', () => openFact(a.factId, b));
  return el('p', {}, b);
}

function reviewLabel(r) {
  return r === 'accepted' ? 'Accepted' : r === 'rejected' ? 'Rejected' : 'Pending review';
}

function leakWarning(f, warnings, status, onChange) {
  const again = el('button', { type: 'button', class: 'btn btn--danger btn--sm', text: 'Publish anyway' });
  const cancel = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Keep it private' });
  const box = el('div', { class: 'notice notice--warn', role: 'alert', tabindex: '-1' },
    el('strong', { text: 'This finding may leak something private.' }),
    el('p', { text: 'It looks like it contains:' }),
    el('ul', {}, warnings.map((w) => el('li', { text: w }))),
    el('p', { class: 'small', text: 'Read it again before it goes public. Publishing shows it to anyone who opens the board.' }),
    el('div', { class: 'toolbar' }, again, cancel));
  // Publishing over the warning is a decision of its own, the second of two: Publish armed it by
  // bringing the warning up. A key held down that repeats, the later clicks of a double click and
  // any press that comes before the warning could be read are not that decision (twostep.js).
  const gate = twoStep(box);
  gate.arm();
  ignoreRepeats(again);
  again.addEventListener('click', async (event) => {
    if (!gate.confirms(event)) return;
    const out = await run(again, status, () => mutation('owner:reviewFinding', {
      findingId: f.id, fields: { review: 'accepted', visibility: 'public', confirm: true },
    }), { done: 'Published' });
    if (out) await onChange();
  });
  cancel.addEventListener('click', () => { box.remove(); say(status, 'Kept private.'); });
  return box;
}

export function recordForm(item, { onDone }) {
  const status = statusLine();
  const form = el('form', { class: 'form-grid form-grid--2', novalidate: true },
    field({ name: 'summary', label: 'Summary', kind: 'textarea', rows: 3, required: true, maxlength: 600, span: true, hint: 'One paragraph you could act on. A finding you record is accepted already.' }),
    field({ name: 'body', label: 'Full write-up', kind: 'textarea', rows: 6, span: true }),
    field({ name: 'evidence', label: 'Evidence', kind: 'textarea', rows: 3, span: true, placeholder: 'spec section 4 https://example.com/spec', hint: 'One URL per line; a label before the URL is kept.' }),
    field({ name: 'outcome', label: 'Outcome', kind: 'select', value: 'answered', options: Object.entries(OUTCOME_LABEL) }),
    el('div', { class: 'toolbar span-2' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Record finding' })),
    el('div', { class: 'span-2' }, status));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const f = new FormData(form);
    const out = await run(form, status, () => mutation('owner:recordFinding', {
      itemId: item.id,
      fields: { summary: f.get('summary'), body: f.get('body'), evidence: parseRefs(f.get('evidence')), outcome: f.get('outcome') },
    }), { done: 'Finding recorded' });
    if (!out) return;
    form.reset();
    await onDone();
  });
  return form;
}
