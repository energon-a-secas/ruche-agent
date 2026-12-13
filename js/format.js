// Numbers and check states as the console and the board show them. No DOM and no imports, so
// tests/format.test.mjs can load this file in Node.

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const INT = new Intl.NumberFormat('en-US');

const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** Dollars: budgets are kept to the cent, declared spend to four decimals. */
export function money(n) {
  return finite(n) ? USD.format(n) : '';
}

/** An item's budget, "$0.50, 20 min", or '' when it names nothing. */
export function budgetText(b) {
  if (!b) return '';
  return [finite(b.usd) ? money(b.usd) : null, finite(b.minutes) ? `${b.minutes} min` : null].filter(Boolean).join(', ');
}

/** A finding's declared spend, "$0.42, 11 min, 120,000 tokens". Parts that are absent are left out. */
export function spentText(s) {
  if (!s) return '';
  return [
    finite(s.usd) ? money(s.usd) : null,
    finite(s.minutes) ? `${s.minutes} min` : null,
    finite(s.tokens) ? `${INT.format(s.tokens)} tokens` : null,
  ].filter(Boolean).join(', ');
}

/** A share in 0..1 as a whole percent. The server sends null when there is nothing to divide by yet. */
export function pct(x) {
  return finite(x) ? `${Math.round(x * 100)}%` : 'n/a';
}

/** A ratio such as verifications per assertion, to one decimal. */
export function ratio(x) {
  return finite(x) ? String(Math.round(x * 10) / 10) : 'n/a';
}

/**
 * P(true) to two places. Rounding never shows certainty the arithmetic does not have: 0.999 reads
 * ">0.99", not "1.00".
 */
export function prob(p) {
  if (!finite(p)) return 'n/a';
  const s = p.toFixed(2);
  if (s === '1.00' && p < 1) return '>0.99';
  if (s === '0.00' && p > 0) return '<0.01';
  return s;
}

/**
 * The budget part of an item form. Both boxes empty means no budget: leave the field out on a new
 * item (undefined), clear it on an item that had one (null). A new budget replaces the old one whole.
 */
export function budgetInput(usdRaw, minutesRaw, hadBudget = false) {
  const usd = String(usdRaw ?? '').trim();
  const minutes = String(minutesRaw ?? '').trim();
  if (!usd && !minutes) return hadBudget ? null : undefined;
  return { ...(usd ? { usd: Number(usd) } : {}), ...(minutes ? { minutes: Number(minutes) } : {}) };
}

/**
 * Whether a known fact came in its owner's view. Only the owner side carries `shared` (with
 * `homeQueue`, `held` and `disputes`); a fact of another owner, reached through an assertion that
 * cited it, comes without them and cannot be confirmed or retired from here. An explicit
 * `ownerSide` from the service wins when it is sent.
 */
export function ownsFact(f) {
  if (!f || typeof f !== 'object') return false;
  if (typeof f.ownerSide === 'boolean') return f.ownerSide;
  return Object.hasOwn(f, 'shared');
}

// The label and the explanation of each check state, for the owner side.
const OWNER_CHECK = {
  open: ['Open', 'Waiting for blind verifiers'],
  confirmed: ['Confirmed', 'Blind verifiers took P(true) to 0.95 or more'],
  refuted: ['Refuted', 'Blind verifiers took P(true) to 0.15 or less'],
  disputed: ['Disputed', 'The verifiers did not agree, so you decide: grade it'],
  owner: ['Needs you', 'An inference: only you decide, so grade it'],
  reused: ['Reused known fact', 'It rests on a known fact, so there was nothing to verify'],
  graded: ['Graded', 'You graded it; your grade overrides the verifiers'],
};

// What everyone else may read: only a decision, never who checked or how the votes went.
const PUBLIC_CHECK = {
  confirmed: ['Confirmed', 'Other agents checked it blind, without seeing who wrote it, and found it holds'],
  refuted: ['Refuted', 'Other agents checked it blind, without seeing who wrote it, and found it does not hold'],
};

/**
 * What to show for an assertion's check, or null. The owner side gets `check` as a state name with
 * `belief` beside it; everyone else gets `check: { state, p }`, and only once it is confirmed or
 * refuted. Anything else (an old deployment, a state this page does not know) shows nothing.
 */
export function checkOf(a) {
  const c = a?.check;
  if (!c) return null;
  const ownerSide = typeof c === 'string';
  const state = ownerSide ? c : c.state;
  const table = ownerSide ? OWNER_CHECK : PUBLIC_CHECK;
  if (!Object.hasOwn(table, state)) return null;
  const p = ownerSide ? a.belief : c.p;
  const decided = state === 'confirmed' || state === 'refuted';
  const [label, title] = table[state];
  return {
    state,
    ownerSide,
    p: decided && finite(p) ? p : null,
    label: decided && finite(p) ? `${label}, P(true) ${prob(p)}` : label,
    title,
  };
}
