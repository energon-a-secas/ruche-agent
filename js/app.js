// Entry point for the landing page and public board. Wiring only.
import { configured, siteBase } from './backend.js';
import { startBoard } from './board.js';
import { $, copyText, showToast } from './utils.js';
import { getKeyPanel, openConsoleWith, recoverPanel } from './ownerkey.js';

function fillAgentBlock() {
  const base = configured ? siteBase() : 'https://api.ruche.neorgon.org';
  $('skillUrl').textContent = `${base}/v1/skill.md`;
  $('curlExample').textContent = [
    `export RUCHE_URL=${base}`,
    'export RUCHE_KEY=rk_...   # from the console, kept in your secret store',
    'curl -s "$RUCHE_URL/v1/skill.md"',
    'curl -s -X POST "$RUCHE_URL/v1/claim" \\',
    '  -H "Authorization: Bearer $RUCHE_KEY" \\',
    '  -H "content-type: application/json" \\',
    '  -d \'{"kinds":["research"],"leaseMinutes":20}\'',
  ].join('\n');
}

function bindCopy() {
  document.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-copy]');
    if (!btn) return;
    const ok = await copyText($(btn.dataset.copy).textContent);
    showToast(ok ? 'Copied' : 'Copy failed; select the text instead');
  });
}

function mountOwnerKey() {
  $('ownerKeySlot')?.append(getKeyPanel({ onOpen: openConsoleWith }));
  $('ownerRecoverSlot')?.append(recoverPanel({ onOpen: openConsoleWith }));
}

fillAgentBlock();
bindCopy();
mountOwnerKey();
startBoard();
