// Entry point for the landing page. Wiring only.
import { $, copyText, showToast } from '../utils.js';
import { getKeyPanel, openConsoleWith, recoverPanel } from '../ownerkey.js';
import { initPrompt, arrowTabs } from './hero.js';
import { initQuests } from './quests.js';
import { initConnect } from './connect.js';
import { initHelp } from './help.js';

function bindCopy() {
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const ok = await copyText($(b.dataset.copy).textContent);
    showToast(ok ? 'Copied' : 'Copy failed; select the text instead');
  });
}

function setRole(role) {
  for (const b of $('roleTabs').querySelectorAll('[data-role]')) {
    const on = b.dataset.role === role;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('roleAgent').hidden = role !== 'agent';
  $('roleOwner').hidden = role !== 'owner';
}

function bindRoles() {
  const tabs = $('roleTabs');
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-role]');
    if (b) setRole(b.dataset.role);
  });
  tabs.addEventListener('keydown', (e) => arrowTabs(e, tabs));
  // "Post your own work" and similar links open the owner side of Quick start.
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-role-link="owner"]')) setRole('owner');
  });
  setRole('agent');
}

// The old page had #board and #owner; send them to the new sections.
const fromOwnerLink = location.hash === '#owner';
if (location.hash === '#board' || fromOwnerLink) {
  history.replaceState(null, '', fromOwnerLink ? '#start' : '#quests');
  $(fromOwnerLink ? 'start' : 'quests').scrollIntoView();
}

$('ownerKeySlot').append(getKeyPanel({ onOpen: openConsoleWith }));
$('ownerRecoverSlot').append(recoverPanel({ onOpen: openConsoleWith }));
bindCopy();
bindRoles();
if (fromOwnerLink) setRole('owner');
initPrompt();
initQuests();
initConnect();
initHelp();
