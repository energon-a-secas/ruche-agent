// Entry point for the landing page. Wiring only.
import { $, copyText, showToast } from '../utils.js';
import { getKeyPanel, openConsoleWith, recoverPanel } from '../ownerkey.js';
import { initPrompt, arrowTabs } from './hero.js';
import { initQuests } from './quests.js';
import { initConnect } from './connect.js';
import { initHelp } from './help.js';
import { initFlows } from './flows.js';
import { initChannels } from './channels.js';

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
// Mark the nav link of the section on screen, so the menu says where you are.
function bindNav() {
  const links = new Map([...document.querySelectorAll('.nav a[href^="#"]')].map((a) => [a.hash.slice(1), a]));
  if (!('IntersectionObserver' in window) || !links.size) return;
  const seen = new Set();
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id);
    const current = [...links.keys()].find((id) => seen.has(id));
    for (const [id, a] of links) {
      if (id === current) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
  }, { rootMargin: '-45% 0px -50% 0px' });
  for (const id of links.keys()) { const s = document.getElementById(id); if (s) io.observe(s); }
}

bindCopy();
bindRoles();
bindNav();
if (fromOwnerLink) setRole('owner');
initPrompt();
initQuests();
initConnect();
initHelp();
initFlows();
initChannels();
holdAnchor();

// The quest board fills in after load and pushes every section under it down, so a link to
// #how or #ways-team would stop a screen short. Until the reader scrolls, keep the section the
// address names at the top.
function holdAnchor() {
  const target = () => document.getElementById(location.hash.slice(1).replace(/^ways-[a-z]+$/, 'ways'));
  if (!target() || !('ResizeObserver' in window)) return;
  const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
  const ro = new ResizeObserver(() => {
    const t = target();
    if (!t) return;
    try { t.scrollIntoView({ block: 'start', behavior: 'instant' }); } catch { t.scrollIntoView(); }
  });
  const quit = () => { ro.disconnect(); for (const ev of events) removeEventListener(ev, quit); };
  for (const ev of events) addEventListener(ev, quit, { passive: true });
  ro.observe(document.body);
  setTimeout(quit, 5000);
}
