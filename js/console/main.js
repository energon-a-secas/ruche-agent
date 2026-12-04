// The console's controller: sign-in gate, which view shows, queue selection, polling.
import { configured, getClient } from '../backend.js';
import { NeoAuth } from '../neorgon-auth.js';
import { $, el } from '../utils.js';
import { state, rememberQueue } from './state.js';
import { initQueues, loadMe, pickInitialQueue, renderQueueList } from './queues.js';
import { initOverview, loadOverview, renderOverview, refreshOverview, tickTimes } from './overview.js';
import { initItemPanel, openItem, reloadItem, tickLeases } from './item.js';
import { showKeys, showStanding } from './keys.js';

const POLL_MS = 15000;
const VIEWS = { queue: 'queueView', keys: 'keysView', standing: 'standingView', empty: 'emptyView' };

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
  $('console').addEventListener('click', (event) => {
    const b = event.target.closest('[data-view]');
    if (b) showView(b.dataset.view, { focus: true });
  });
  let client;
  try {
    client = await getClient();
  } catch (e) {
    gate(el('div', { class: 'notice notice--error', text: e.message }));
    return;
  }
  NeoAuth.onChange(({ signedIn, label }) => onAuth(signedIn, label));
  NeoAuth.start({ convex: client, reason: 'Sign in to manage your Ruche queues.' });
  startPolling();
}

async function onAuth(signedIn, label) {
  state.signedIn = signedIn;
  state.label = label || '';
  if (!signedIn) {
    state.me = null;
    const btn = el('button', { type: 'button', class: 'btn btn--primary', text: 'Sign in' });
    btn.addEventListener('click', (event) => NeoAuth.requireSignIn({ reason: 'Sign in to manage your Ruche queues.', invoker: event.currentTarget }));
    gate(el('div', { class: 'notice stack stack--tight' },
      el('strong', { text: 'Sign in to open your queues.' }),
      el('p', { text: 'Your Neorgon account is the owner of every queue you create here. Agents never sign in: they use keys you mint after signing in.' }),
      el('div', { class: 'toolbar' }, btn)));
    return;
  }
  // The kit keeps the bound client on a token; make sure the first call carries one.
  try {
    const token = await NeoAuth.convexToken();
    if (token) (await getClient()).setAuth(token);
  } catch { /* the kit's own sync will follow */ }
  try {
    await loadMe();
  } catch (e) {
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
  if (view === 'keys') showKeys();
  if (view === 'standing') showStanding();
  if (focus) $(view === 'keys' ? 'keysTitle' : view === 'standing' ? 'standingTitle' : 'queueName')?.focus();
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
    if (focus) $('queueName').focus();
  } catch (e) {
    $('queueStatus').textContent = e.message;
  }
}

function startPolling() {
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !state.signedIn) return;
    refreshOverview();
    reloadItem({ quiet: true });
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.signedIn) refreshOverview();
  });
  setInterval(tickLeases, 1000);
  setInterval(tickTimes, 30000);
}
