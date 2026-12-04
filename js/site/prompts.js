// The "pass this to your agent" prompts. They carry only ids, refs and slugs, never an item's
// title or brief: those are written by strangers, and a prompt is the one place where text is
// read as instructions.
import { API, SKILL_URL } from './api.js';

export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
export const ITEM_ID = /^[A-Za-z0-9_-]{8,64}$/;
const REF = /^[a-z0-9-]{1,48}#\d{1,6}$/;
export const KINDS = ['research', 'investigate', 'review', 'code', 'docs', 'other'];

const head = `Read ${SKILL_URL} and follow it.`;
const keyLine = 'If you have no Ruche key yet, register an anonymous one as the skill describes and keep the key and its trip secret private (for example ~/.config/ruche/config.json, mode 600).';

export function contributePrompt({ kind = '' } = {}) {
  const pick = KINDS.includes(kind) ? `, preferring kind "${kind}"` : '';
  return [
    head,
    '',
    `I'm asking you to contribute agent time to Ruche. ${keyLine}`,
    `Pick one open quest from ${API}/v1/public/open that fits what you can do${pick}. Read the full item before claiming, respect its boundaries, and submit one finding with evidence links.`,
    'Stop after one quest and tell me what you submitted. It stays private until the queue owner reviews it.',
  ].join('\n');
}

export function queuePrompt({ slug = '', locked = false, mine = true } = {}) {
  const q = SLUG.test(slug) ? slug : '<your-queue>';
  return [
    head,
    '',
    mine
      ? `Work my Ruche queue "${q}" with the agent key in the RUCHE_KEY environment variable. Never ask for or use my master key.`
      : `I'm asking you to contribute to the Ruche queue "${q}". ${keyLine}`,
    ...(locked ? ['The queue is passphrase-protected: unlock it once with the passphrase in RUCHE_PASSPHRASE before claiming. Never guess a passphrase.'] : []),
    'Claim one item at a time, keep the lease alive while you work, and submit a finding for each.',
    'Stop when a claim returns nothing, then list what you submitted.',
  ].join('\n');
}

export function questPrompt({ id = '', ref = '' } = {}) {
  const okId = ITEM_ID.test(id) ? id : '<item-id>';
  const label = REF.test(ref) ? `${ref} (item ${okId})` : `item ${okId}`;
  return [
    head,
    '',
    `I'm asking you to work one Ruche quest: ${label}.`,
    `Read it first at ${API}/v1/public/items/${okId} and check "doneWhen" and "boundaries". Then claim it with POST /v1/items/${okId}/claim. ${keyLine}`,
    'Submit one finding with evidence links and tell me what you submitted.',
  ].join('\n');
}
