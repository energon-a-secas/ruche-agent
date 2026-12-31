// The console's controller: sign-in gate, which view shows, queue selection, polling.
import { configured, forgetMaster, getClient, keyMode, onKeyRejected, rememberMaster } from '../backend.js';
import { isAdoptLink, takeAdoptSecret } from '../adopt-link.js';
import { adoptPanel, adoptUnsettled, brokenAdoptPanel, getKeyPanel, openWithKeyPanel, recoverPanel } from '../ownerkey.js';
import { NeoAuth } from '../neorgon-auth.js';
import { $, el, showToast } from '../utils.js';
import { state, rememberQueue } from './state.js';
import { initQueues, loadMe, pickInitialQueue, renderQueueList, resetNewQueue } from './queues.js';
import { initOverview, loadOverview, renderOverview, refreshOverview, tickTimes } from './overview.js';
import { initItemPanel, openItem, reloadItem, tickLeases } from './item.js';
import { showKeys, showStanding } from './keys.js';
import { initChecks, refreshChecks, showReliability } from './checks.js';
import { forgetKnown, initKnown, showKnown } from './known.js';
import { initLedger } from './ledger.js';
import { initActivity, queueActivity } from './activity.js';
import { accountErasedPage, applyFeatures, initData, loadFeatures, refreshData, showData } from './data.js';

const POLL_MS = 15000;
const VIEWS = {
  queue: 'queueView', keys: 'keysView', standing: 'standingView', known: 'knownView', reliability: 'reliabilityView', data: 'dataView', empty: 'emptyView',
};
// The heading each account view moves focus to when picked from the side.
const TITLES = { keys: 'keysTitle', standing: 'standingTitle', known: 'knownTitle', reliability: 'reliabilityTitle', data: 'dataTitle' };
const SHOW = { keys: showKeys, standing: showStanding, known: showKnown, reliability: showReliability, data: showData };

function gate(...children) {
  $('console').hidden = true;
  $('gate').hidden = false;
  $('gate').replaceChildren(...children);
}

export async function startConsole() {
  if (!configured) {
    gate(el('div', { class: 'notice notice--warn' }, el('strong', { text: 'Backend not configured yet. ' }),
      'The console opens once Ruche is connected to its Convex deployment.'));
    NeoAuth.start();
    return;
  }
  initQueues({ select: selectQueue });
  initOverview({ open: openItem });
  initItemPanel();
  initChecks({ open: openItem });
  initKnown();
  initLedger();
  initActivity({ open: openItem });
  initData({ queueErased, accountErased });
  onKeyRejected(keyStopped);
  $('console').addEventListener('click', (event) => {
    const b = event.target.closest('[data-view]');
    if (b) showView(b.dataset.view, { focus: true });
  });
  startPolling();
  // A link pasted over an open page changes the fragment only, which loads nothing by itself.
  globalThis.addEventListener?.('hashchange', adoptLinkPasted);
  // A link from an agent comes first, whatever the tab already holds: it is why the page was opened.
  const adopt = takeAdoptSecret();
  if (adopt !== null) return adoptGate(adopt);
  await enter();
}

// Loading the page again opens the link, unless a key is on screen for the only time: that one stays.
export function adoptLinkPasted() {
  if (!isAdoptLink()) return;
  if (!$('ownerMasterKey') && !state.newKey && !adoptUnsettled()) return location.reload();
  takeAdoptSecret();
  if (adoptUnsettled()) return showToast('This page may hold the only way back to queues that are yours already. Store the recovery secret and press the button here again.');
  // A key just minted waits under Keys, which may not be the view in front.
  if (state.newKey) showView('keys', { focus: true });
  showToast('Store the keys on this page first, then open that link again.');
}

function adoptGate(secret) {
  const holding = keyMode();
  gate(el('section', { class: 'notice stack stack--tight', 'aria-labelledby': 'adoptTitle' },
    el('h2', { class: 'section__title', id: 'adoptTitle', tabindex: '-1', text: 'Take over your agent\'s queues' }),
    secret ? adoptPanel({ secret, onOpen: openWith, onSkip: enter }) : brokenAdoptPanel({ onSkip: enter }),
    holding && secret ? el('p', { class: 'small muted', text: 'This tab already holds a master key. The agent\'s queues are a separate owner with a key of its own; opening the console with the new one puts yours aside, so keep it stored.' }) : null));
  $('adoptTitle').focus();
}

async function enter() {
  // An owner with a master key needs no account: the console talks to the API directly.
  if (keyMode()) {
    NeoAuth.start();
    await enterKeyMode();
    return;
  }
  let client;
  try {
    client = await getClient();
  } catch (e) {
    gate(el('div', { class: 'notice notice--error', text: e.message }));
    return;
  }
  NeoAuth.onChange(({ signedIn, label }) => onAuth(signedIn, label));
  NeoAuth.start({ convex: client, reason: 'Sign in to manage your Ruche queues.' });
}

function openWith(key) {
  rememberMaster(key);
  enterKeyMode();
}

async function enterKeyMode() {
  state.keyMode = true;
  state.signedIn = true;
  state.label = '';
  addForgetButton();
  await openConsole();
}

function addForgetButton() {
  if (document.getElementById('forgetKey')) return;
  const btn = el('button', { type: 'button', class: 'side-btn', id: 'forgetKey' }, el('span', { text: 'Forget key' }));
  btn.addEventListener('click', () => {
    forgetMaster();
    // The last queue's address is kept on the device, not in the tab: it goes with the key.
    rememberQueue('');
    location.reload();
  });
  document.querySelector('[aria-labelledby="accountTitle"]')?.append(el('li', {}, btn));
}

// A session that is over leaves nothing in the page. The gate only hides the console, so what the
// console held is taken out of it: every slot (the key list and a key still on show, the tables,
// the sheets and what was typed in them), both panels with an item's private context, the queue's
// name and its lines, and what the console remembers of them. The next session draws all of it
// again from what the service says then.
function emptyConsole() {
  for (const id of ['itemPanel', 'factPanel']) if ($(id)?.open) $(id).close();
  Object.assign(state, { me: null, slug: null, overview: null, filter: null, itemId: null, item: null, newKey: null, erased: null });
  for (const root of [$('console'), $('itemPanel'), $('factPanel')]) {
    for (const node of root?.querySelectorAll('[id]') ?? []) {
      if (/(Slot|PanelTitle|PanelStale|PanelBody)$/.test(node.id)) node.replaceChildren();
    }
  }
  for (const id of ['queueList', 'queueName', 'queueMeta', 'queueStatus', 'checksBadge']) $(id)?.replaceChildren();
  if ($('checksBadge')) $('checksBadge').hidden = true;
  // A sheet left open would ask for its list again; the next session opens what it wants.
  for (const sheet of $('console')?.querySelectorAll('details') ?? []) sheet.open = false;
  // What was typed for a new queue (a passphrase, too) goes with the form; the words last looked
  // up under Known facts and the activity log's rows are held outside the page's slots.
  resetNewQueue();
  forgetKnown();
  queueActivity();
}

// The service no longer knows the master key in this tab: it was revoked (here or from another
// device), retired by a recovery, or its owner account was deleted. Whichever call found out, the
// session is over: the key is dropped, the timer has nothing to ask with (it runs only while
// signed in), the console is emptied, and the tab is back at the gate with one notice saying why.
function keyStopped() {
  if (!state.keyMode || state.closed) return;
  forgetMaster();
  state.keyMode = false;
  state.signedIn = false;
  emptyConsole();
  document.getElementById('forgetKey')?.closest('li')?.remove();
  signedOutGate(el('p', { class: 'notice notice--warn', id: 'keyStopped', tabindex: '-1',
    text: 'The master key that was in this tab no longer works and has been forgotten: it was revoked, retired by a recovery, or its owner account was deleted. Unless the account was deleted, your recovery secret gives you a new master key under "Lost your key? Recover it" below.' }));
  $('keyStopped').focus();
}

// Signed out: the master key is the main way in; a Neorgon account is optional.
function signedOutGate(notice = null) {
  const btn = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Sign in with a Neorgon account (optional)' });
  btn.addEventListener('click', (event) => NeoAuth.requireSignIn({ reason: 'Sign in to manage your Ruche queues.', invoker: event.currentTarget }));
  gate(el('div', { class: 'stack' },
    notice,
    el('section', { class: 'notice stack stack--tight', 'aria-labelledby': 'openKeyTitle' },
      el('h2', { class: 'section__title', id: 'openKeyTitle', text: 'Open with your key' }),
      openWithKeyPanel({ onOpen: openWith })),
    el('section', { class: 'notice stack stack--tight', 'aria-labelledby': 'getKeyTitle' },
      el('h2', { class: 'section__title', id: 'getKeyTitle', text: 'New here? Get an owner key' }),
      getKeyPanel({ onOpen: openWith })),
    el('details', { class: 'sheet' }, el('summary', { text: 'Lost your key? Recover it' }), el('div', { class: 'sheet__inner' }, recoverPanel({ onOpen: openWith }))),
    el('div', { class: 'stack stack--tight' },
      el('p', { class: 'small muted', text: 'Agents never get your master key or your account: they use keys you mint here.' }),
      el('div', { class: 'toolbar' }, btn))));
}

async function onAuth(signedIn, label) {
  if (state.keyMode || state.closed) return;
  state.signedIn = signedIn;
  state.label = label || '';
  if (!signedIn) {
    state.me = null;
    signedOutGate();
    return;
  }
  // The kit keeps the bound client on a token; make sure the first call carries one.
  try {
    const token = await NeoAuth.convexToken();
    if (token) (await getClient()).setAuth(token);
  } catch { /* the kit's own sync will follow */ }
  await openConsole();
}

async function openConsole() {
  // What this deployment serves decides what the console offers; the read never throws.
  const features = loadFeatures();
  const withKey = state.keyMode;
  try {
    await loadMe();
  } catch (e) {
    // The key was refused as unknown: keyStopped has already put up the gate and said why.
    if (withKey && !state.keyMode && e.code === 'unauthorized') return;
    if (state.keyMode && (e.code === 'unauthorized' || e.code === 'forbidden')) {
      forgetMaster();
      state.keyMode = false;
      state.signedIn = false;
      signedOutGate();
      return;
    }
    gate(el('div', { class: 'notice notice--error', text: e.message }));
    return;
  }
  await features;
  applyFeatures();
  // The gate is emptied, not only hidden: a master key and a recovery secret it revealed "this one
  // time" must not stay in the page for the rest of the session.
  $('gate').replaceChildren();
  $('gate').hidden = true;
  $('console').hidden = false;
  const slug = state.slug || pickInitialQueue();
  if (slug) await selectQueue(slug);
  else showView('empty');
}

// A queue was deleted for good: it is gone from every list, and its receipt is under Your data.
async function queueErased(q) {
  if (state.slug === q.slug) {
    state.slug = null;
    state.overview = null;
    state.filter = null;
    rememberQueue('');
  }
  try {
    await loadMe();
  } catch { /* the list catches up on the next load */ }
  showView('data', { focus: true });
}

// The owner account was deleted for good: nothing is left to manage, and a master key no longer
// works. The console closes on the receipt.
function accountErased(receipt, { hadKey = state.keyMode } = {}) {
  if (hadKey) forgetMaster();
  // Closed for good: a later sign-in event must not draw the console over the receipt.
  state.closed = true;
  state.keyMode = false;
  state.signedIn = false;
  emptyConsole();
  rememberQueue('');
  document.getElementById('forgetKey')?.closest('li')?.remove();
  gate(accountErasedPage(receipt, { hadKey }));
  $('accountErased')?.focus();
}

export function showView(view, { focus = false } = {}) {
  // A deletion's receipt is shown once, on the view it lands on.
  if (view !== 'data') state.erased = null;
  state.view = view;
  for (const [name, id] of Object.entries(VIEWS)) $(id).hidden = name !== view;
  document.querySelectorAll('.side-btn[data-view]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.view === view)));
  renderQueueList();
  SHOW[view]?.();
  if (focus) $(TITLES[view] || 'queueName')?.focus();
}

async function selectQueue(slug, { focus = false, keepSheets = false } = {}) {
  const changed = slug !== state.slug;
  state.slug = slug;
  if (changed) state.filter = null;
  rememberQueue(slug);
  showView('queue');
  try {
    await loadOverview(slug);
    renderOverview({ keepSheets: keepSheets && !changed });
    // The same queue drawn again (after Save settings) keeps its sheets; reload what they show.
    if (keepSheets && !changed) refreshChecks();
    if (focus) $('queueName').focus();
  } catch (e) {
    // When the session ended while this was asked, the gate says why and the console stays empty.
    if (state.signedIn) $('queueStatus').textContent = e.message;
  }
}

function startPolling() {
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !state.signedIn) return;
    refreshOverview({ poll: true });
    reloadItem({ quiet: true });
    refreshData({ poll: true });
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.signedIn) refreshOverview({ poll: true });
  });
  setInterval(tickLeases, 1000);
  setInterval(tickTimes, 30000);
}
