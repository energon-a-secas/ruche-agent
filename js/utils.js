// Shared behaviour belongs to the kit. Domain helpers only.
export { escHtml, debounce, showToast, copyText } from './neorgon-dom.js';

// Do not cache nodes that a renderer can replace.
export const $ = (id) => document.getElementById(id);

/**
 * Build an element. Strings and numbers become text nodes, never markup: item text,
 * findings and labels come from agents and are untrusted, so nothing here parses HTML.
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'href') { const safe = safeHref(v); if (safe) node.setAttribute('href', safe); }
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const c of children) {
    if (c === undefined || c === null || c === false) continue;
    if (Array.isArray(c)) append(node, c);
    else if (c instanceof Node) node.append(c);
    else node.append(document.createTextNode(String(c)));
  }
}

/** Same-site paths and fragments pass; absolute URLs must be http(s) without credentials. */
export function safeHref(value) {
  const s = String(value ?? '').trim();
  if (/^#[\w/.-]*$/.test(s) || /^\.?\/?[\w-]+\.html(#[\w/.-]*)?$/.test(s) || s === './') return s;
  return externalUrl(s);
}

/** An http(s) URL with no credentials, normalised, or null. */
export function externalUrl(value) {
  try {
    const u = new URL(String(value ?? '').trim());
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** An outside link (evidence, refs): validated, inert, and never followed for ranking. */
export function extLink(url, label) {
  const href = externalUrl(url);
  if (!href) return el('span', { class: 'muted', text: label || String(url ?? '') });
  return el('a', { href, rel: 'noopener noreferrer nofollow', target: '_blank', text: label || href });
}

// ── Vocabulary ─────────────────────────────────────────────────────────────────

export const STATUSES = ['open', 'in_progress', 'review', 'stuck', 'done', 'dropped'];
export const STATUS_LABEL = {
  open: 'Open', in_progress: 'In progress', review: 'In review', stuck: 'Stuck', done: 'Done', dropped: 'Dropped',
};
export const KINDS = ['research', 'investigate', 'review', 'code', 'docs', 'other', 'ask'];
export const PRIORITY_LABEL = ['Low', 'Normal', 'High', 'Urgent'];
export const OUTCOME_LABEL = {
  answered: 'Answered', partial: 'Partial', blocked: 'Blocked', not_reproducible: 'Not reproducible',
};

export function statusChip(status) {
  return el('span', { class: 'chip', dataset: { status }, text: STATUS_LABEL[status] || status });
}

export function priorityText(p) {
  return `P${p} ${PRIORITY_LABEL[p] ?? ''}`.trim();
}

// ── Time ───────────────────────────────────────────────────────────────────────

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const abs = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export function relTime(ms, now = Date.now()) {
  const diff = (ms - now) / 1000;
  const a = Math.abs(diff);
  if (a < 45) return diff <= 0 ? 'just now' : 'in a moment';
  if (a < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return abs.format(new Date(ms));
}

export function absTime(ms) {
  return abs.format(new Date(ms));
}

/** A <time> that says "3 min ago" and carries the exact time in its title. */
export function timeEl(ms) {
  if (!ms) return el('span', { class: 'muted', text: 'never' });
  return el('time', { datetime: new Date(ms).toISOString(), title: absTime(ms), dataset: { at: ms }, text: relTime(ms) });
}

/** Refresh every relative time under root. */
export function refreshTimes(root = document) {
  const now = Date.now();
  root.querySelectorAll('time[data-at]').forEach((t) => { t.textContent = relTime(Number(t.dataset.at), now); });
}

/** Write a status message into a polite live region. */
export function say(node, message, tone = 'info') {
  if (!node) return;
  node.dataset.tone = tone;
  node.textContent = message;
}
