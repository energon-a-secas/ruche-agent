// Owner keys without an account: create one (the recovery secret is made here, in the browser),
// recover one from the secret, adopt the one an agent registered for itself, or open the console
// with one. Everything renders as text.
import { api, notServed, rememberMaster } from './backend.js';
import { copyText, el, say, showToast } from './utils.js';

const NAME_RE = /^[A-Za-z0-9_-]{1,24}$/;

function recoverySecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  // base64url, the same shape the CLI makes
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function copyRow(id, label, value) {
  const input = el('input', { class: 'input', id, readonly: true, autocomplete: 'off', 'aria-label': label });
  input.value = value;
  const copy = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: `Copy ${label.toLowerCase()}` });
  copy.addEventListener('click', async () => showToast((await copyText(value)) ? `${label} copied` : 'Copy failed; select the field instead'));
  return el('div', { class: 'stack stack--tight' }, el('label', { for: id, class: 'small', text: label }), el('div', { class: 'key-reveal' }, input, copy));
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = el('a', { download: name });
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The once-only reveal of a new master key (and, on creation, its recovery secret). */
function reveal(out, secret, onOpen) {
  const lines = [
    'Ruche owner',
    `Owner: ${out.display}`,
    `Master key: ${out.key}`,
    ...(secret ? [`Recovery secret: ${secret}`] : []),
    '',
    'Keep both private. The master key publishes findings and mints keys: give agents agent keys, never this one.',
    secret ? 'The recovery secret gets you a new master key if you lose this one. Ruche does not keep it.' : '',
  ].join('\n');
  const save = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Download as text file' });
  save.addEventListener('click', () => download(`ruche-owner-${out.trip}.txt`, lines));
  const open = el('button', { type: 'button', class: 'btn btn--primary btn--sm', text: 'Open the console with this key' });
  open.addEventListener('click', () => onOpen(out.key));
  return el('div', { class: 'notice notice--key stack stack--tight', role: 'alert' },
    el('strong', { text: `You are ${out.display}. This is the only time these are shown.` }),
    copyRow('ownerMasterKey', 'Master key', out.key),
    secret ? copyRow('ownerRecovery', 'Recovery secret', secret) : null,
    el('p', { class: 'small', text: secret
      ? 'Store both in a password manager now. Lose the key and you can recover with the secret; lose both and this owner and its queues are out of reach for good.'
      : 'Store the key in a password manager now. Your recovery secret still works if you lose it.' }),
    el('p', { class: 'small', text: 'Agents never get the master key. Mint agent keys in the console, under Keys.' }),
    el('div', { class: 'toolbar' }, save, open));
}

/** "Get an owner key": no account, a recovery secret made on this device. */
export function getKeyPanel({ onOpen }) {
  const slot = el('div');
  const status = el('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
  const name = el('input', { class: 'input', id: 'ownerName', maxlength: 24, placeholder: 'maintainer', autocomplete: 'off' });
  const go = el('button', { type: 'submit', class: 'btn btn--primary btn--sm', text: 'Get an owner key' });
  const form = el('form', { class: 'stack stack--tight', novalidate: true },
    el('label', { for: 'ownerName', class: 'small', text: 'Display name (optional, shown as name!trip)' }), name,
    el('div', { class: 'toolbar' }, go), status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const n = name.value.trim();
    if (n && !NAME_RE.test(n)) return say(status, 'Use 1 to 24 letters, digits, dash or underscore.', 'error');
    go.disabled = true;
    say(status, 'Creating your owner key.');
    const secret = recoverySecret();
    try {
      const out = await api('POST', '/v1/owners/register', { tripSecret: secret, ...(n ? { name: n } : {}) });
      form.hidden = true;
      slot.replaceChildren(reveal(out, secret, onOpen));
      slot.querySelector('input')?.focus();
    } catch (e) {
      say(status, e.message, 'error');
    } finally {
      go.disabled = false;
    }
  });
  return el('div', { class: 'stack stack--tight' },
    el('p', { text: 'No account needed. Your browser makes a recovery secret, Ruche turns it into your owner identity, and you get a master key for the console.' }),
    form, slot);
}

/**
 * "Recover": the recovery secret gives a new master key for the same owner, and the master keys
 * that owner had before stop working (recovery is rotation: the usual reason to recover is a key
 * that was lost or leaked). The request says recover: true, so a secret that matches no owner is
 * answered 404 and creates nothing; without it a typo would mint a second, empty owner.
 */
export function recoverPanel({ onOpen }) {
  const slot = el('div');
  const status = el('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
  const secret = el('input', { class: 'input', id: 'ownerRecoverSecret', type: 'password', autocomplete: 'off', spellcheck: 'false' });
  const go = el('button', { type: 'submit', class: 'btn btn--secondary btn--sm', text: 'Recover' });
  const form = el('form', { class: 'stack stack--tight', novalidate: true },
    el('label', { for: 'ownerRecoverSecret', class: 'small', text: 'Recovery secret' }), secret,
    el('div', { class: 'toolbar' }, go), status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = secret.value.trim();
    if (value.length < 16) return say(status, 'That is not a recovery secret.', 'error');
    go.disabled = true;
    try {
      const out = await api('POST', '/v1/owners/register', { tripSecret: value, recover: true });
      secret.value = '';
      // A deployment that does not know recover: true makes a new owner instead of refusing. Say so.
      if (!out.returning) say(status, 'That secret did not match an existing owner, so it made a new one.', 'error');
      else if (!Number.isFinite(out.retired)) {
        // The service's own count is the only proof that anything was retired: without it, claim nothing.
        say(status, 'Recovered: use the new master key below. The service did not say that it retired the earlier ones, so treat them as still working.');
      } else {
        say(status, out.retired > 0
          ? `Recovered. The ${out.retired === 1 ? 'earlier master key' : `${out.retired} earlier master keys`} of this owner no longer work${out.retired === 1 ? 's' : ''}: use the new one below.`
          : 'Recovered. This owner had no earlier master key still working: use the new one below.');
      }
      slot.replaceChildren(reveal(out, null, onOpen));
    } catch (e) {
      // Nothing was created: the secret stays in the field so a typo can be fixed.
      say(status, e.code === 'not_found' ? 'No owner has that recovery secret, and nothing was created. Check it for a typo and try again.' : e.message, 'error');
    } finally {
      go.disabled = false;
    }
  });
  return el('div', { class: 'stack stack--tight' },
    el('p', { class: 'small', text: 'Your recovery secret gives you a new master key for the same owner and its queues. Recovering retires the master keys you had before: they stop working at once. Agent keys you minted are not touched.' }),
    form, slot);
}

/** Shown for a link that lost its end on the way here. */
export function brokenAdoptPanel({ onSkip }) {
  const skip = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Go to the console' });
  skip.addEventListener('click', () => onSkip());
  return el('div', { class: 'stack stack--tight' },
    el('p', { text: 'This link is not complete, so nothing was changed. Ask your agent for it again, and copy all of it: ruche register --owner --agent --link prints it.' }),
    el('div', { class: 'toolbar' }, skip));
}

// Refusals of a press that changed nothing. Any other failure may have come after the queues changed
// hands: the answer was lost, not the request. The first two also say what became of an earlier
// press: the queues belong to nobody under this link, or to somebody else.
const SETTLED = ['not_found', 'conflict'];
const REFUSED = [...SETTLED, 'not_a_route', 'rate_limited', 'busy', 'bad_field', 'bad_request', 'forbidden', 'not_configured'];
// When to press again, from the wait the refusal itself names: a minute, or most of an hour.
const later = ({ code, retryAfter }) => (code !== 'rate_limited' || !retryAfter ? '' : retryAfter <= 60 ? ' in a minute' : ` in ${Math.ceil(retryAfter / 60)} minutes`);
const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);

// True while a press is under way, or ended without an answer: the recovery secret on the page may
// be the only way to the queues, so the page is not to be replaced (console/main.js).
let unsettled = false;
export const adoptUnsettled = () => unsettled;

/**
 * "Take over your agent's queues": the owner an agent registered becomes this person's, with a
 * recovery secret made here that the agent never sees. The person decides after reading what it
 * means: opening the link alone changes nothing.
 */
export function adoptPanel({ secret, onOpen, onSkip }) {
  const slot = el('div', { class: 'stack stack--tight' });
  const status = el('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
  const go = el('button', { type: 'button', class: 'btn btn--primary btn--sm', text: 'Make these queues mine' });
  const skip = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Not now' });
  const choice = el('div', { class: 'toolbar' }, go, skip);
  // What the decision means. Gone once it is made, so the page is left with what to keep.
  const about = el('div', { class: 'stack stack--tight' },
    el('p', { text: 'An agent registered these queues and gave you this link. Take them over and you get the master key: the limits go up, and you can share a queue, publish findings or delete it all.' }),
    el('p', { class: 'small', text: 'Go on only if the link came from an agent you run. Until you revoke its key, that agent reads and files work in every queue this owner has, those you add later included.' }));
  // One recovery secret for this panel: when the answer to the first press is lost on its way, the
  // second press sends the same pair, and the service answers it as a retry. It is on the page
  // before anything is sent, because once the queues have changed hands it is the only way back to
  // them for somebody who never saw the answer.
  const own = recoverySecret();
  const first = el('div', { class: 'stack stack--tight' },
    copyRow('adoptRecovery', 'Recovery secret', own),
    el('p', { class: 'small', text: 'Store this in a password manager first. It is made here and your agent never sees it. If anything goes wrong on the way, or you lose the master key you get next, it is what brings the queues back to you.' }));
  let warned = false;
  unsettled = false;
  skip.addEventListener('click', () => {
    if (unsettled && !warned) {
      warned = true;
      return say(status, 'The queues may be yours already, and then the recovery secret above is the only way back to them. Store it, and press Not now again to leave.', 'error');
    }
    unsettled = false;
    onSkip();
  });
  let maybe = false; // an earlier press may have gone through
  go.addEventListener('click', async () => {
    // Both: leaving now would throw away the page the keys are about to be shown on.
    go.disabled = skip.disabled = unsettled = true;
    warned = false;
    say(status, 'Making them yours.');
    try {
      const out = await api('POST', '/v1/owners/adopt', { adopt: secret, tripSecret: own });
      unsettled = false;
      about.hidden = first.hidden = choice.hidden = true;
      first.replaceChildren();
      say(status, out.queues?.length ? `Yours now: ${out.queues.join(', ')}.` : 'Yours now. It has no queues yet.');
      slot.replaceChildren(
        reveal(out, own, onOpen),
        el('p', { class: 'small', text: 'The agent keeps the key it works with, and the link it gave you no longer opens anything. To stop the agent, revoke its key in the console, under Keys.' }));
      slot.querySelector('input')?.focus();
    } catch (e) {
      if (SETTLED.includes(e.code)) maybe = false;
      else if (!REFUSED.includes(e.code)) maybe = true;
      unsettled = maybe;
      const told = notServed(e) ? 'This deployment does not serve this yet.'
        : e.code === 'not_found' ? 'No owner has the secret in that link, so nothing was changed. Ask your agent for the link again, and copy all of it: ruche register --owner --agent --link prints it.'
          : sentence(e.message);
      say(status, maybe ? `${told} The queues may be yours already. Press again${later(e)} to find out; if this page is gone, use Recover in the console with the recovery secret above.` : told, 'error');
      go.disabled = skip.disabled = false;
    }
  });
  return el('div', { class: 'stack stack--tight' }, about, first, choice, status, slot);
}

/** "Open with your key": paste a master key; it stays in this tab only. */
export function openWithKeyPanel({ onOpen }) {
  const status = el('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
  const key = el('input', { class: 'input', id: 'ownerKeyInput', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'rk_...' });
  const go = el('button', { type: 'submit', class: 'btn btn--primary btn--sm', text: 'Open' });
  const form = el('form', { class: 'stack stack--tight', novalidate: true },
    el('label', { for: 'ownerKeyInput', class: 'small', text: 'Master key' }), key,
    el('p', { class: 'small muted', text: 'Kept for this tab only, never saved on this device. Close the tab or press Forget key to drop it.' }),
    el('div', { class: 'toolbar' }, go), status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = key.value.trim();
    if (!/^rk_[A-Za-z0-9]{20,80}$/.test(value)) return say(status, 'A master key looks like rk_ followed by letters and digits.', 'error');
    go.disabled = true;
    try {
      await api('GET', '/v1/owner/me', null, value);
      key.value = '';
      onOpen(value);
    } catch (e) {
      say(status, e.code === 'forbidden' ? 'That is an agent or contributor key. The console needs your master key.' : e.message, 'error');
    } finally {
      go.disabled = false;
    }
  });
  return form;
}

export function openConsoleWith(key) {
  rememberMaster(key);
  location.href = 'console.html';
}
