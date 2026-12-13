// The console's controller: sign-in gate, which view shows, queue selection, polling.
import { configured, forgetMaster, getClient, keyMode, rememberMaster } from '../backend.js';
import { getKeyPanel, openWithKeyPanel, recoverPanel } from '../ownerkey.js';
import { NeoAuth } from '../neorgon-auth.js';
import { $, el } from '../utils.js';
import { state, rememberQueue } from './state.js';
import { initQueues, loadMe, pickInitialQueue, renderQueueList } from './queues.js';
import { initOverview, loadOverview, renderOverview, refreshOverview, tickTimes } from './overview.js';
import { initItemPanel, openItem, reloadItem, tickLeases } from './item.js';
import { showKeys, showStanding } from './keys.js';
import { initChecks, refreshChecks, showReliability } from './checks.js';
import { initKnown, showKnown } from './known.js';
import { initLedger } from './ledger.js';

const POLL_MS = 15000;
const VIEWS = {
  queue: 'queueView', keys: 'keysView', standing: 'standingView', known: 'knownView', reliability: 'reliabilityView', empty: 'emptyView',
};
// The heading each account view moves focus to when picked from the side.
const TITLES = { keys: 'keysTitle', standing: 'standingTitle', known: 'knownTitle', reliability: 'reliabilityTitle' };
const SHOW = { keys: showKeys, standing: showStanding, known: showKnown, reliability: showReliability };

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
  $('console').addEventListener('click', (event) => {
    const b = event.target.closest('[data-view]');
    if (b) showView(b.dataset.view, { focus: true });
  });
  startPolling();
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
    location.reload();
  });
  document.querySelector('[aria-labelledby="accountTitle"]')?.append(el('li', {}, btn));
}

// Signed out: the master key is the main way in; a Neorgon account is optional.
function signedOutGate() {
  const btn = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Sign in with a Neorgon account (optional)' });
  btn.addEventListener('click', (event) => NeoAuth.requireSignIn({ reason: 'Sign in to manage your Ruche queues.', invoker: event.currentTarget }));
  gate(el('div', { class: 'stack' },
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
  if (state.keyMode) return;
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
  try {
    await loadMe();
  } catch (e) {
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
  $('gate').hidden = true;
  $('console').hidden = false;
  const slug = state.slug || pickInitialQueue();
  if (slug) await selectQueue(slug);
  else showView('empty');
}

export function showView(view, { focus = false } = {}) {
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
    $('queueStatus').textContent = e.message;
  }
}

function startPolling() {
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !state.signedIn) return;
    refreshOverview({ poll: true });
    reloadItem({ quiet: true });
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.signedIn) refreshOverview({ poll: true });
  });
  setInterval(tickLeases, 1000);
  setInterval(tickTimes, 30000);
}
