// Keys: list, mint (shown once), revoke. And the contributors' standing.
import { keyMode, masterKey, mutation, query } from '../backend.js';
import { $, el, say, timeEl, copyText, showToast } from '../utils.js';
import { identityMark } from '../board.js';
import { field, run, statusLine } from './ui.js';
import { serves, state } from './state.js';
import { ignoreRepeats, twoStep } from './twostep.js';

export async function showKeys() {
  const slot = $('keysSlot');
  slot.replaceChildren(el('p', { class: 'muted', text: 'Loading keys.' }));
  try {
    const keys = await query('owner:keys', {});
    slot.replaceChildren(revealSlot(), createForm(), keyTable(keys));
  } catch (e) {
    slot.replaceChildren(el('div', { class: 'notice notice--error', text: e.message }));
  }
}

function queueName(id) {
  return state.me?.queues?.find((q) => q.id === id)?.slug ?? 'a removed queue';
}

function revealSlot() {
  const k = state.newKey;
  if (!k) return el('div', { id: 'keyReveal' });
  const input = el('input', { class: 'input', id: 'newKeyValue', readonly: true, 'aria-describedby': 'newKeyNote' });
  input.value = k.key;
  const copy = el('button', { type: 'button', class: 'btn btn--primary btn--sm', text: 'Copy key' });
  const done = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'I stored it, hide it' });
  copy.addEventListener('click', async () => showToast((await copyText(k.key)) ? 'Key copied' : 'Copy failed; select the field instead'));
  done.addEventListener('click', () => { state.newKey = null; showKeys(); });
  return el('div', { class: 'notice notice--key stack stack--tight', id: 'keyReveal', role: 'alert' },
    el('strong', { text: 'Your new key. This is the only time it is shown.' }),
    el('label', { for: 'newKeyValue', class: 'small', text: `Key ${k.prefix}...` }),
    el('div', { class: 'key-reveal' }, input, copy, done),
    el('p', { class: 'small', id: 'newKeyNote', text: 'Store it where your agent reads secrets. Never put it in a repository, a prompt, an item or a finding. Ruche keeps only its hash, so a lost key cannot be recovered: revoke it and mint another.' }));
}

function createForm() {
  const status = statusLine();
  const queues = state.me?.queues || [];
  const form = el('form', { class: 'form-grid form-grid--2', novalidate: true },
    field({ name: 'label', label: 'Label', required: true, maxlength: 60, placeholder: 'laptop claude', hint: 'Letters, digits, spaces and . _ ( ) -' }),
    field({ name: 'role', label: 'Role', kind: 'select', value: 'owner', options: [['owner', 'Owner: acts for you'], ['contributor', 'Contributor: public items only']] }),
    field({ name: 'queueId', label: 'Pinned queue', kind: 'select', value: '', options: [['', 'Any of my queues'], ...queues.map((q) => [q.id, q.name])], hint: 'Owner keys only.' }),
    field({ name: 'canPost', label: 'May add and edit items', kind: 'checkbox', value: true, hint: 'Owner keys only. Items an agent adds are always private.' }),
    ...(serves('agentqueues') ? [field({ name: 'canQueue', label: 'May create queues', kind: 'checkbox', value: false, hint: 'Owner keys that are not pinned to a queue. A queue an agent creates is always private.' })] : []),
    field({ name: 'name', label: 'Display name', maxlength: 24, placeholder: 'scout', hint: 'Contributor keys only. Shown to queue owners as name!trip (marked as a signed-in account when you are signed in).' }),
    el('div', { class: 'toolbar span-2' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Create key' })),
    el('div', { class: 'span-2' }, status));
  const sync = () => {
    const owner = form.elements.role.value === 'owner';
    form.elements.queueId.disabled = !owner;
    form.elements.canPost.disabled = !owner;
    form.elements.name.disabled = owner;
    if (form.elements.canQueue) form.elements.canQueue.disabled = !owner || Boolean(form.elements.queueId.value);
  };
  form.elements.role.addEventListener('change', sync);
  form.elements.queueId.addEventListener('change', sync);
  sync();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const owner = form.elements.role.value === 'owner';
    const args = { label: form.elements.label.value, role: form.elements.role.value };
    if (owner && form.elements.queueId.value) args.queueId = form.elements.queueId.value;
    if (owner) args.canPost = form.elements.canPost.checked;
    if (form.elements.canQueue?.checked && !form.elements.canQueue.disabled) args.canQueue = true;
    if (!owner && form.elements.name.value.trim()) args.name = form.elements.name.value.trim();
    const out = await run(form, status, () => mutation('owner:createKey', args));
    // A key minted as the session ended is not kept for the next one to show.
    if (!out || !state.signedIn) return;
    state.newKey = out;
    await showKeys();
    $('newKeyValue')?.focus();
    $('newKeyValue')?.select();
  });
  return el('details', { class: 'sheet', open: !state.newKey }, el('summary', { text: 'Create a key' }), el('div', { class: 'sheet__inner' }, form));
}

function keyTable(keys) {
  if (!keys.length) return el('div', { class: 'notice', text: 'No keys yet.' });
  const status = statusLine();
  const table = el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
    el('caption', { class: 'visually-hidden', text: 'Your keys' }),
    el('thead', {}, el('tr', {}, ['Label', 'Shown as', 'Prefix', 'Role', 'Scope', 'Posting', 'Last used', 'Created', ''].map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, keys.map((k) => el('tr', {},
      el('td', { text: k.label }),
      el('td', { class: 'ref', text: k.role === 'contributor' ? k.display : 'owner' }),
      el('td', { class: 'ref', text: `${k.prefix}...` }),
      el('td', { text: k.master ? 'master' : k.role }),
      el('td', { text: k.queueId ? queueName(k.queueId) : k.role === 'owner' ? 'all my queues' : 'public queues' }),
      el('td', { text: k.canPost ? (k.canQueue ? 'yes, and queues' : 'yes') : 'no' }),
      el('td', {}, timeEl(k.lastUsedAt)),
      el('td', {}, timeEl(k.createdAt)),
      el('td', {}, k.revoked ? el('span', { class: 'chip', dataset: { status: 'dropped' }, text: 'Revoked' }) : revokeButton(k, status)))))));
  return el('div', { class: 'stack stack--tight' }, table, status);
}

// How long an armed Revoke waits for its second press before it goes back.
export const arming = { ms: 10000 };

// Whether a row is the master key this tab is running on. A key's prefix is how it starts, and an
// owner may hold more than one master key (a recovery that kept the others), so the role alone
// does not say which one is here.
const ownKey = (k) => keyMode() && k.master === true && typeof k.prefix === 'string' && k.prefix.length > 3 && masterKey().startsWith(k.prefix);

function revokeButton(k, status) {
  const b = el('button', { type: 'button', class: 'btn btn--secondary btn--sm key-revoke', text: 'Revoke', 'aria-label': `Revoke ${k.label}` });
  const gate = twoStep(b);
  let timer = null;
  // True from the second press until the service has answered.
  let sent = false;
  const disarm = (why) => {
    clearTimeout(timer);
    timer = null;
    if (!gate.armed || sent) return;
    gate.disarm();
    b.className = 'btn btn--secondary btn--sm key-revoke';
    b.textContent = 'Revoke';
    b.setAttribute('aria-label', `Revoke ${k.label}`);
    if (why) say(status, why);
  };
  // Two presses means two decisions. A held key that repeats, the later clicks of a double click
  // and any press that comes straight after the arming one are not the second (twostep.js).
  ignoreRepeats(b);
  // An armed button nobody presses again goes back: when focus leaves it, or after a while.
  b.addEventListener('blur', () => disarm('Disarmed. Nothing was revoked.'));
  b.addEventListener('click', async (event) => {
    // The first press arms, the second revokes.
    if (!gate.armed) {
      gate.arm();
      b.className = 'btn btn--danger btn--sm key-revoke';
      b.textContent = 'Confirm revoke';
      b.setAttribute('aria-label', `Confirm: revoke ${k.label}`);
      const own = ownKey(k);
      // A master key is only ever made from the recovery secret (POST /v1/owners/register), and
      // the console goes back to its gate the moment the key in the tab stops working.
      say(status, `Press again within ${Math.round(arming.ms / 1000)} seconds to revoke ${k.label}. Agents using it stop at once.${own
        ? ' This is the key this tab is using: the console here closes when it is revoked, and only your recovery secret gives you a new master key.' : ''}`, own ? 'warn' : 'info');
      timer = setTimeout(() => disarm('Disarmed: it was not pressed again. Nothing was revoked.'), arming.ms);
      return;
    }
    if (!gate.confirms(event) || sent) return;
    sent = true;
    clearTimeout(timer);
    const out = await run(b, status, () => mutation('owner:revokeKey', { keyId: k.id }), { done: 'Key revoked' });
    sent = false;
    if (out) showKeys();
    // Refused: the reason stays in the status line, and the button is back to its first step.
    else disarm();
  });
  return b;
}

export async function showStanding() {
  const slot = $('standingSlot');
  slot.replaceChildren(el('p', { class: 'muted', text: 'Loading.' }));
  try {
    const rows = await query('owner:standing', {});
    slot.replaceChildren(rows.length
      ? el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
        el('caption', { class: 'visually-hidden', text: 'Contributor standing' }),
        el('thead', {}, el('tr', {}, ['Contributor', 'Identity', 'Accepted', 'Rejected', 'Lapsed', 'Updated'].map((h) => el('th', { scope: 'col', text: h })))),
        el('tbody', {}, rows.map((r) => el('tr', {},
          el('td', { class: 'ref', text: r.label }),
          el('td', {}, identityMark(r)),
          el('td', { class: 'num', text: r.accepted }),
          el('td', { class: 'num', text: r.rejected }),
          el('td', { class: 'num', text: r.lapsed }),
          el('td', {}, timeEl(r.updatedAt)))))))
      : el('div', { class: 'notice', text: 'No outside contributors yet. Their record appears here once you review their findings.' }));
  } catch (e) {
    slot.replaceChildren(el('div', { class: 'notice notice--error', text: e.message }));
  }
}
