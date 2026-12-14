// The changelog page. The page itself is static HTML written from CHANGELOG.md by
// scripts/build-changelog.mjs and reads whole without script. This module adds three things:
// the upcoming entry says whether the live deployment already runs it, each line tied to a
// feature has its Next release label (written in the HTML) changed to Live when the same answer
// says so, and the history can be narrowed to the entries that broke something.
import { $ } from '../../utils.js';
import { readDeployment, compareVersions, holdAnchor } from './shell.js';

function showRelease(detail) {
  const entry = document.querySelector('.cl-entry--upcoming');
  const state = $('releaseState');
  if (!entry || !state || !detail.reachable) return;
  const cmp = compareVersions(detail.version, entry.dataset.version);
  if (cmp === null) return;
  state.dataset.tone = cmp < 0 ? 'next' : 'live';
  state.textContent = cmp < 0 ? `Not live yet: this deployment reports ${detail.version}`
    : cmp === 0 ? `Live: this deployment reports ${detail.version}`
      : `Released: this deployment reports ${detail.version}`;
}

function bindFilter() {
  const chip = $('onlyBreaking');
  const list = $('releaseList');
  if (!chip || !list) return;
  const entries = [...list.querySelectorAll('.cl-entry')];
  const breaking = entries.filter((e) => e.dataset.breaking === 'true').length;
  chip.hidden = false;
  chip.addEventListener('click', () => {
    const on = chip.getAttribute('aria-pressed') !== 'true';
    chip.setAttribute('aria-pressed', String(on));
    for (const e of entries) e.hidden = on && e.dataset.breaking !== 'true';
    $('releaseCount').textContent = on ? `Showing the ${breaking} of ${entries.length} entries that carry a breaking change.` : '';
  });
}

/** Wire the page, then ask the deployment what it runs. */
export async function start() {
  // On a narrow screen the release line wraps once it names the deployment, which pushes the
  // sections under it down: a reader who came for one of them stays on it.
  const anchor = holdAnchor();
  bindFilter();
  const { detail } = await readDeployment();
  showRelease(detail);
  anchor.release();
  return detail;
}

if ($('releaseList')) start();
