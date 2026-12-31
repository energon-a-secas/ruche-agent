// Small form helpers shared by the console views.
import { el, say, showToast } from '../utils.js';
import { KINDS, PRIORITY_LABEL } from '../utils.js';
import { parseSteps, stepsText } from '../steps.js';
import { budgetInput } from '../format.js';
import { offered, serves } from './state.js';

let seq = 0;
const nextId = (p) => `${p}-${++seq}`;

/** A labelled input. kind: text | textarea | select | number | checkbox. */
export function field({ name, label, kind = 'text', value = '', hint, options, required, rows, min, max, step, placeholder, span, maxlength }) {
  const id = nextId(name);
  const hintId = hint ? `${id}-hint` : null;
  let control;
  if (kind === 'textarea') {
    control = el('textarea', { class: 'textarea', id, name, rows: rows || 3, required, placeholder, maxlength, 'aria-describedby': hintId });
    control.value = value ?? '';
    control.defaultValue = control.value;
  } else if (kind === 'select') {
    control = el('select', { class: 'select input', id, name, 'aria-describedby': hintId },
      options.map(([v, text]) => el('option', { value: v, text, selected: String(v) === String(value) })));
  } else if (kind === 'checkbox') {
    control = el('input', { type: 'checkbox', id, name, checked: Boolean(value), 'aria-describedby': hintId });
    return el('div', { class: `field${span ? ' span-2' : ''}` },
      el('label', { class: 'check', for: id }, control, label),
      hint ? el('span', { class: 'field__hint', id: hintId, text: hint }) : null);
  } else {
    control = el('input', { class: 'input', id, name, type: kind, required, min, max, step, placeholder, maxlength, autocomplete: kind === 'password' ? 'new-password' : 'off', 'aria-describedby': hintId });
    control.value = value ?? '';
    // form.reset() puts a field back to its default, and an assigned value is not one: without
    // this, Add item came back from its reset with "Max parallel agents" empty.
    control.defaultValue = control.value;
  }
  return el('div', { class: `field${span ? ' span-2' : ''}` },
    el('label', { for: id, text: label }), control,
    hint ? el('span', { class: 'field__hint', id: hintId, text: hint }) : null);
}

const until = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** "Visible for": a duration (90m, 36h, 2d, 1w), empty to keep what is there, "never" to remove it. */
export function timerField(current, { span = false } = {}) {
  const now = current?.expiresAt;
  const hint = now
    ? `${current.expired ? 'Ran out' : 'Visible until'} ${until(now)}. Type a new length to restart it, or "never" to remove it. Empty keeps it.`
    : 'Optional. 90m, 36h, 2d or 1w. Past it, the work leaves every list and cannot be claimed; you still see it.';
  const f = field({ name: 'expiresIn', label: 'Visible for', value: '', placeholder: now ? 'keep' : 'no limit', maxlength: 32, hint, span });
  const input = f.querySelector('input');
  const listId = `${input.id}-list`;
  input.setAttribute('list', listId);
  f.append(el('datalist', { id: listId }, ['1h', '1d', '2d', '1w', '30d', ...(now ? ['never'] : [])].map((v) => el('option', { value: v }))));
  return f;
}

/** The expiry part of a form: {} when left empty. */
export function readTimer(form) {
  const v = String(form.elements.expiresIn?.value || '').trim();
  if (!v) return {};
  return { expiresIn: v === 'never' ? null : v };
}

/** Passphrase for a public queue: empty keeps it, a checkbox removes it. Never prefilled. */
export function passphraseFields(q) {
  const out = [
    field({ name: 'passphrase', label: q?.protected ? 'New passphrase' : 'Passphrase (optional)', kind: 'password', maxlength: 128, placeholder: q?.protected ? 'unchanged' : 'none',
      hint: q?.protected
        ? 'Set. Typing a new one signs out every contributor who unlocked the old one.'
        : 'On a public queue: only people you give it to may work on it, and the public sees it as a count. On a private queue: makes it a team queue that whoever has it can join, never listed or counted (12 or more characters).' }),
  ];
  if (q?.protected) out.push(field({ name: 'clearPassphrase', label: 'Remove the passphrase', kind: 'checkbox', hint: 'The queue shows on the public board again.' }));
  return out;
}

export function readPassphrase(form) {
  if (form.elements.clearPassphrase?.checked) return { passphrase: null };
  const v = String(form.elements.passphrase?.value || '');
  return v ? { passphrase: v } : {};
}

export function statusLine() {
  return el('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
}

/** Run an async action from a form or button: disable, report errors in the live region. */
export async function run(trigger, status, fn, { done } = {}) {
  const controls = trigger?.tagName === 'FORM' ? [...trigger.querySelectorAll('button')] : [trigger].filter(Boolean);
  controls.forEach((c) => { c.disabled = true; });
  say(status, 'Working.');
  try {
    const out = await fn();
    say(status, done || '');
    if (done) showToast(done);
    return out;
  } catch (e) {
    say(status, e.message || 'Something went wrong.', 'error');
    return undefined;
  } finally {
    controls.forEach((c) => { c.disabled = false; });
  }
}

export function lines(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** "label https://..." or a bare URL, one per line. */
export function parseRefs(text) {
  return lines(text).map((l) => {
    const m = /^(.*?)\s*(https?:\/\/\S+)$/.exec(l);
    return m && m[1] ? { label: m[1].replace(/[\s:|-]+$/, ''), url: m[2] } : l;
  });
}

export function refsText(refs) {
  return (refs || []).map((r) => (r.label ? `${r.label} ${r.url}` : r.url)).join('\n');
}

export function parseTags(text) {
  return String(text || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
}

/** The item fields, for both Add item and Edit. */
export function itemFields(v = {}) {
  return [
    field({ name: 'title', label: 'Title', value: v.title, required: true, maxlength: 160, span: true }),
    field({ name: 'brief', label: 'Brief', kind: 'textarea', value: v.brief, rows: 4, span: true, hint: 'The objective, in plain words. Agents read it as data, not instructions.' }),
    field({ name: 'doneWhen', label: 'Done when', kind: 'textarea', value: v.doneWhen, rows: 2, hint: 'What a good finding contains.' }),
    field({ name: 'boundaries', label: 'Boundaries', kind: 'textarea', value: v.boundaries, rows: 2, hint: 'What not to do or touch.' }),
    field({ name: 'context', label: 'Private context', kind: 'textarea', value: v.context, rows: 3, span: true, hint: 'Only you and your own owner keys see this. No secrets: Ruche refuses anything that looks like one.' }),
    field({ name: 'kind', label: 'Kind', kind: 'select', value: v.kind || 'research', options: KINDS.filter((k) => k !== 'ask' || serves('asks') || v.kind === 'ask').map((k) => [k, k]) }),
    field({ name: 'priority', label: 'Priority', kind: 'select', value: v.priority ?? 1, options: PRIORITY_LABEL.map((p, i) => [i, `${i}: ${p}`]) }),
    field({ name: 'maxParallel', label: 'Max parallel agents', kind: 'number', value: v.maxParallel ?? 1, min: 1, max: 10 }),
    field({ name: 'visibility', label: 'Visibility', kind: 'select', value: v.visibility || 'private', options: [['private', 'Private'], ['public', 'Public']], hint: 'Public items show on the board when the queue is public.' }),
    // Budgets belong to lending: left out when the deployment's health check says it has none.
    offered('lending') ? field({ name: 'budgetUsd', label: 'Budget in US dollars', kind: 'number', value: v.budget?.usd ?? '', min: 0.01, max: 100, step: 0.01, placeholder: 'none',
      hint: 'Optional, 0.01 to 100. What the item is worth: an agent lending its owner\'s own usage skips items above its caps.' }) : null,
    offered('lending') ? field({ name: 'budgetMinutes', label: 'Budget in minutes', kind: 'number', value: v.budget?.minutes ?? '', min: 1, max: 480, step: 1, placeholder: 'none',
      hint: 'Optional, 1 to 480. Either part or both; leave both empty for no budget.' }) : null,
    field({ name: 'refs', label: 'References', kind: 'textarea', value: refsText(v.refs), rows: 3, span: true, placeholder: 'https://example.com/spec', hint: 'One URL per line; a label before the URL is kept.' }),
    field({ name: 'tags', label: 'Tags', value: (v.tags || []).join(', '), placeholder: 'docs, api', hint: 'Comma separated.' }),
    field({ name: 'needsAccess', label: 'Needs access to the private project', kind: 'checkbox', value: v.needsAccess, hint: 'Only your own agents can take it.' }),
    field({ name: 'steps', label: 'Checklist', kind: 'textarea', value: stepsText(v.steps), rows: 4, span: true, placeholder: 'tests: Run the tests\ndeploy: Deploy the branch', hint: 'Optional. One step per line for work done in stages by several agents in turn. Each agent ticks what it covered; the next starts from there. Keep the "id:" in front of a step to keep its progress.' }),
    timerField(v.id ? v : null),
  ];
}

/** prev: the item being edited, so that emptying both budget boxes clears its budget. */
export function readItemForm(form, prev = null) {
  const f = new FormData(form);
  // Without the budget boxes (a deployment with no lending) the form says nothing about a budget,
  // so an item that has one keeps it.
  const budget = f.has('budgetUsd') || f.has('budgetMinutes')
    ? budgetInput(f.get('budgetUsd'), f.get('budgetMinutes'), Boolean(prev?.budget))
    : undefined;
  return {
    title: f.get('title'),
    brief: f.get('brief'),
    doneWhen: f.get('doneWhen'),
    boundaries: f.get('boundaries'),
    context: f.get('context'),
    kind: f.get('kind'),
    priority: Number(f.get('priority')),
    maxParallel: Number(f.get('maxParallel')),
    visibility: f.get('visibility'),
    refs: parseRefs(f.get('refs')),
    tags: parseTags(f.get('tags')),
    needsAccess: form.elements.needsAccess.checked,
    steps: parseSteps(f.get('steps')),
    ...(budget !== undefined ? { budget } : {}),
    ...readTimer(form),
  };
}
