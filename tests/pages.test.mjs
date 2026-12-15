// The changelog, status and protocol pages: each one's real HTML is loaded into the DOM shim and
// its module is run against two deployments, the one production is today (0.1.0, no feature
// list, an edge with no GET /) and one that serves everything 0.3.0 describes. The pages must
// never call something live that the deployment did not report, and must say "not served by
// this deployment yet" where a failure would be a lie. Also here: what the three pages share
// (policy, header, footer), and that the generated changelog page is fresh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, settle } from './dom-shim.mjs';
import { API, SITE, OLD, NEW, ROOT, read, has, openPage, stubFetch, siteFiles, text } from './fixtures/pages/page-dom.mjs';
import { PROTOCOL as FIXTURE } from './fixtures/pages/protocol-data.js';

const PAGES = ['changelog', 'status', 'protocol'];
const html = Object.fromEntries(PAGES.map((p) => [p, read(`${p}/index.html`)]));
const landing = read('index.html');
const meta = (doc, name) => new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(doc)?.[1];
const SITE_VERSION = meta(html.status, 'ruche-version');

// The page modules read two metas when they load, and start themselves when their page is in
// the document. Load them into an empty document so each test starts its page by hand.
installDom({ meta: { 'ruche-api-url': API, 'ruche-version': SITE_VERSION } });
const shell = await import('../js/site/pages/shell.js');
const statusPage = await import('../js/site/pages/status.js');
const changelogPage = await import('../js/site/pages/changelog.js');
const protocolPage = await import('../js/site/pages/protocol.js');
const machine = await import('../js/site/pages/machine.js');
const changelogBuild = await import('../scripts/build-changelog.mjs');

const $ = (id) => document.getElementById(id);
const badges = () => document.querySelectorAll('[data-feature]').map((n) => {
  const own = n.children.filter((c) => c.classList.contains('feature-badge'));
  assert.equal(own.length, 1, `${n.dataset.feature} carries exactly one badge`);
  return { feature: n.dataset.feature, live: own[0].classList.contains('feature-badge--live'), text: own[0].textContent, title: own[0].getAttribute('title') };
});
/** Nothing a page sends may write, carry a key, or call the MCP endpoint itself. */
function assertOnlyKeylessReads(calls) {
  assert.ok(calls.length > 0, 'the page asked something');
  for (const c of calls) {
    assert.equal(c.method, 'GET', `${c.url} is a GET`);
    assert.equal(c.headers, undefined, `${c.url} carries no headers, so no key`);
    assert.equal(c.body, undefined);
    assert.notEqual(new URL(c.url).pathname, '/mcp', 'remote MCP is detected with GET /, never by calling it');
  }
}

// ── Status ─────────────────────────────────────────────────────────────────────

test('status: against production as it is today, nothing new is called live and nothing missing is called broken', async () => {
  const { events } = openPage('status/index.html');
  const calls = stubFetch(OLD);
  const detail = await statusPage.start();
  assert.deepEqual(detail, { version: '0.1.0', protocol: null, features: [], reachable: true });
  assert.deepEqual(events, [detail], 'one ruche:features event, with what the deployment said');
  assert.equal(document.documentElement.dataset.rucheFeatures, '');
  assert.equal(document.documentElement.dataset.rucheVersion, '0.1.0');

  assert.equal($('verdict').dataset.tone, 'ok', 'a deployment that serves less is still up');
  assert.match(text($('verdictLine')), /The ledger is up/);
  assert.match(text($('verdictSub')), /Ruche 0\.1\.0\. .*not served by this deployment yet/);
  assert.equal(text($('healthVersion')), '0.1.0');
  assert.equal(text($('healthProtocol')), 'not reported by this deployment yet');
  assert.match(text($('healthNote')), /describes 0\.3\.0; the ledger runs 0\.1\.0/);

  const all = badges();
  assert.deepEqual([...new Set(all.map((b) => b.feature))].sort(), [...shell.FEATURES, shell.REMOTE_MCP].sort(), 'every feature id is on the page');
  assert.ok(all.every((b) => !b.live && b.text === 'Next release'), 'no feature is labelled live');

  assert.equal($('cardJobs').dataset.tone, 'next');
  assert.equal(text($('jobsState')), 'Not served by this deployment yet');
  for (const tr of $('jobsRows').children) assert.equal(text(tr.children[2]), 'Not served by this deployment yet');
  assert.equal(text($('nowOpen')), '5');
  assert.equal(text($('nowQueues')), '4');
  assert.equal(text($('nowProtected')), '0');
  assert.equal(text($('pulseWorking')), 'not served by this deployment yet');
  assert.equal($('cardMcp').dataset.tone, 'next');
  assert.equal(text($('mcpState')), 'Not served by this deployment yet');
  assert.equal(text($('mcpUrl')), 'not served by this deployment yet');

  const docs = Object.fromEntries($('docsList').children.map((li) => [li.dataset.doc, { tone: li.children[2].dataset.tone, text: text(li.children[2]) }]));
  assert.match(docs.llms.text, /^Served, \d+ links$/);
  assert.match(docs['agents-json'].text, /^Served, \d+ capabilities, generated \d{4}-\d{2}-\d{2}$/);
  assert.match(docs['agents-txt'].text, /^Served, \d+ capabilities$/);
  assert.match(docs.security.text, /^Served, expires \d{4}-\d{2}-\d{2}$/);
  if (!has('openapi.json')) assert.deepEqual(docs.openapi, { tone: 'next', text: 'Not served by this deployment yet' });
  assert.equal($('recheck').hidden, false, 'the button appears once script runs');
  assertOnlyKeylessReads(calls);
  assert.deepEqual(calls.filter((c) => c.url.startsWith(API)).map((c) => new URL(c.url).pathname).sort(), ['/', '/v1/health', '/v1/public/stats', '/v1/public/status']);
});

test('status: against a deployment that serves 0.3.0, every part reads from its answer', async () => {
  openPage('status/index.html');
  const calls = stubFetch(NEW, siteFiles({ '/openapi.json': { openapi: '3.1.0', paths: { '/v1/health': {}, '/v1/claim': {} } } }));
  const detail = await statusPage.start();
  assert.deepEqual(detail.features, [...shell.FEATURES, shell.REMOTE_MCP]);
  assert.equal(document.documentElement.dataset.rucheFeatures, 'panal verify lending export erase status pulse mcp-remote');
  assert.ok(badges().every((b) => b.live && b.text === 'Live' && b.title === null));
  assert.equal(text($('healthProtocol')), 'ruche/1');
  assert.match(text($('healthNote')), /agree on 0\.3\.0/);
  assert.equal($('cardJobs').dataset.tone, 'ok');
  assert.equal(text($('jobsState')), 'All 4 checks pass');
  const rows = Object.fromEntries($('jobsRows').children.map((tr) => [tr.dataset.check, text(tr.children[2])]));
  assert.deepEqual(rows, { database: 'Ok', reaper: 'Ok, lag 12 s', verify_expiry: 'Ok, lag 0 s', watcher: 'Ok, lag 5 min 40 s' });
  assert.deepEqual(['pulseWorking', 'pulseClaims', 'pulseFindings', 'pulseAccepted'].map((id) => text($(id))), ['3', '11', '9', '21']);
  assert.equal(text($('mcpState')), 'Served');
  assert.equal(text($('mcpUrl')), `${API}/mcp`);
  assert.equal(text($('mcpVersions')), '2026-07-28, 2025-06-18');
  const openapi = $('docsList').children.find((li) => li.dataset.doc === 'openapi').children[2];
  assert.equal(text(openapi), 'Served, OpenAPI 3.1.0, 2 paths');
  assert.equal(text($('docsState')), '5 of 5 served');
  assert.equal($('verdict').dataset.tone, 'ok');
  assert.match(text($('verdictLine')), /everything it serves checks out/);
  assert.match(text($('verdictSub')), /Ruche 0\.3\.0, protocol ruche\/1\./);
  assertOnlyKeylessReads(calls);
});

test('status: a failing check is a warning, an unknown check is shown, and an unreachable API is never good news', async () => {
  openPage('status/index.html');
  stubFetch({ ...NEW, '/v1/public/status': { status: 200, body: { ok: true, status: 'degraded', version: '0.3.0', checks: [
    { id: 'database', ok: true }, { id: 'reaper', ok: false, lagSeconds: 7400 }, { id: 'ledger_audit', ok: true },
  ] } } });
  await statusPage.start();
  assert.equal($('cardJobs').dataset.tone, 'warn');
  assert.equal(text($('jobsState')), 'Degraded: 1 of 3 failing');
  const rows = Object.fromEntries($('jobsRows').children.map((tr) => [tr.dataset.check, text(tr.children[2])]));
  assert.equal(rows.reaper, 'Failing, lag 2 h 3 min');
  assert.equal(rows.watcher, 'Not reported');
  assert.equal(rows.ledger_audit, 'Ok', 'a check this page has no words for still gets a row');
  assert.equal($('verdict').dataset.tone, 'warn');
  assert.match(text($('verdictLine')), /1 check needs a look/);

  openPage('status/index.html');
  stubFetch(null);
  const detail = await statusPage.start();
  assert.deepEqual(detail, { version: null, protocol: null, features: [], reachable: false });
  assert.equal($('verdict').dataset.tone, 'bad');
  assert.match(text($('verdictLine')), /could not be reached from this browser/);
  assert.equal(text($('healthVersion')), 'no answer');
  const all = badges();
  assert.ok(all.every((b) => !b.live && b.text === 'Next release'), 'silence is never read as "live"');
  assert.ok(all.every((b) => /could not be asked/.test(b.title)), 'and the label says it is the careful one');
  assert.match(text($('docsState')), /served/, 'this site\'s own files are still checked');
});

test('status: a second check replaces the first answer, including a feature that went away', async () => {
  openPage('status/index.html');
  stubFetch(NEW);
  await statusPage.start();
  assert.ok(badges().every((b) => b.live));
  stubFetch(OLD);
  $('recheck').click();
  await settle();
  assert.ok(badges().every((b) => !b.live && b.text === 'Next release'));
  assert.equal(text($('healthProtocol')), 'not reported by this deployment yet');
  assert.equal(text($('jobsState')), 'Not served by this deployment yet');
});

test('status: Check again keeps the keyboard on the button while a check runs, and the answer is announced', async () => {
  openPage('status/index.html');
  const calls = stubFetch(OLD);
  await statusPage.start();
  const again = $('recheck');
  const asked = () => calls.filter((c) => c.url === `${API}/v1/health`).length;
  assert.equal(asked(), 1);
  again.focus();
  again.click();
  // A check is running now. A browser takes focus away from a button that becomes disabled and
  // leaves the person on the page body, so the button says it is busy without being disabled.
  assert.equal($('verdict').dataset.tone, 'busy');
  assert.equal(again.disabled, false, 'never disabled, so it keeps the focus it was pressed with');
  assert.equal(again.hasAttribute('disabled'), false);
  assert.equal(again.getAttribute('aria-disabled'), 'true');
  assert.equal(document.activeElement, again);
  // A second press while one check runs starts nothing.
  again.click();
  await settle();
  assert.equal(asked(), 2);
  assert.equal(again.getAttribute('aria-disabled'), null, 'and it is ready again once the answer is in');
  assert.equal(again.disabled, false);
  assert.equal(document.activeElement, again);
  // Still focused, so the next press works.
  again.click();
  await settle();
  assert.equal(asked(), 3);
  // The answer is written inside a polite live region, so a screen reader says it.
  for (const id of ['verdictLine', 'verdictSub']) {
    let node = $(id);
    while (node && node.getAttribute('role') !== 'status') node = node.parentNode?.getAttribute ? node.parentNode : null;
    assert.equal(node?.getAttribute('aria-live'), 'polite', `${id} sits inside a polite status region`);
  }
  assert.match(text($('verdictLine')), /^The ledger is up/);
  assert.match(html.status, /<div class="st-verdict" id="verdict" role="status" aria-live="polite" data-tone="idle">/);
});

test('pages: every link into the repository on GitHub names a file that is in this checkout', () => {
  // The site is deployed from main after the pull request is merged, so a file in this checkout
  // is a file on main by the time a visitor follows the link. One that is not here would answer
  // 404 for good. llms.txt and security.txt have the same check in tests/discovery.test.mjs.
  const REPO_FILE = /https:\/\/(?:github\.com\/energon-a-secas\/ruche-agent\/(?:blob|tree)\/main\/|raw\.githubusercontent\.com\/energon-a-secas\/ruche-agent\/main\/)([^\s"'`)<>#]+)/g;
  const sources = [...PAGES.map((p) => `${p}/index.html`), ...['shell', 'changelog', 'status', 'protocol', 'machine'].map((m) => `js/site/pages/${m}.js`), 'scripts/build-changelog.mjs', '404.html'];
  const linked = new Map();
  for (const file of sources) for (const m of read(file).matchAll(REPO_FILE)) linked.set(m[1], file);
  for (const [path, file] of linked) assert.ok(has(path), `${file} links ${path} on main, and no such file is in the repository`);
  // The ones a reader is sent to: the specification, the reference, the install guide, this file's source.
  for (const path of ['docs/PROTOCOL.md', 'docs/API.md', 'docs/INSTALL.md', 'CHANGELOG.md']) assert.ok(linked.has(path), `a page links ${path}`);
});

test('pages: what is written hidden stays hidden without script, and an anchor lands once under the header', () => {
  const css = read('css/pages.css');
  // The buttons that only script can make useful are written with `hidden`. .btn and .chip set
  // `display`, which beats the browser's own rule for the attribute, so without script they were
  // drawn and did nothing. One rule for the three pages, which all load this sheet.
  assert.match(css, /^\[hidden\] \{ display: none !important; \}$/m);
  const scriptOnly = { status: ['id="recheck"', 'data-copy="runCurl"', 'data-copy="runDoctor"'], protocol: ['data-copy="conformCmd"'], changelog: ['id="onlyBreaking"'] };
  for (const [page, marks] of Object.entries(scriptOnly)) {
    assert.match(html[page], /<link rel="stylesheet" href="\/css\/pages\.css">/, `${page} loads the sheet`);
    for (const mark of marks) {
      const tag = html[page].split('<').find((t) => t.startsWith('button') && t.includes(mark));
      assert.ok(tag, `${page}: a button with ${mark}`);
      assert.match(tag, / hidden>/, `${page}: the button with ${mark} is written hidden`);
    }
  }
  // The page keeps targets clear of the sticky header with scroll padding on <html>. A scroll
  // margin of the same size on a target adds to it, and the entry asked for landed 76 px low.
  assert.match(read('css/site.css'), /^html \{[^}]*scroll-padding-top: 76px/m);
  assert.doesNotMatch(css, /scroll-margin-top/);
});

// A browser scrolls to the place an address names once, when the page loads. These pages go on
// writing after that, so each one keeps that place until its own writing is done or the reader
// touches the page: js/site/pages/shell.js holdAnchor(). The fixture stands in for the address,
// for the scrolling and for the browser saying that the body changed height.
const landedOn = (anchor) => anchor.scrolled.map((x) => x.id);

test('protocol: a link to a section the page draws after load lands on it, with the keyboard there too', async () => {
  // #routes and every machine are drawn from the data, so the browser found nothing to scroll to.
  for (const id of ['routes', `machine-${FIXTURE.machines[FIXTURE.machines.length - 1].id}`, 'limits']) {
    const { anchor } = openPage('protocol/index.html', undefined, { hash: `#${id}` });
    assert.equal($(id), null, `${id} is not in the HTML`);
    stubFetch(OLD);
    await protocolPage.start({ load: async () => FIXTURE });
    assert.ok(landedOn(anchor).length > 0, `#${id}: the page scrolled to it once it was drawn`);
    assert.deepEqual([...new Set(landedOn(anchor))], [id], `#${id}: and to nothing else`);
    assert.deepEqual(anchor.scrolled[0].options, { block: 'start', behavior: 'instant' });
    // A browser focuses the target of the address when it finds one (HTML, "scroll to the
    // fragment"); here it found none, so the page does that part too.
    assert.equal(document.activeElement, $(id), `#${id}: focus is on it, as after a link followed on the page`);
    assert.equal($(id).getAttribute('tabindex'), '-1');
    // The page is done writing: nothing holds the reader in place any more.
    assert.equal(anchor.holding(), false);
    const n = anchor.scrolled.length;
    anchor.resize();
    assert.equal(anchor.scrolled.length, n, `#${id}: a later change of height scrolls nothing`);
  }
});

test('protocol: a section that was in the HTML is brought back under the header once the drawn ones push it down', async () => {
  const { anchor } = openPage('protocol/index.html', undefined, { hash: '#programs' });
  const before = document.activeElement;
  stubFetch(OLD);
  await protocolPage.start({ load: async () => FIXTURE });
  assert.deepEqual([...new Set(landedOn(anchor))], ['programs']);
  assert.equal(document.activeElement, before, 'the browser found this one itself, so the page moves no focus');
});

test('pages: with no place named, or one the page does not have, nothing is scrolled', async () => {
  // The last is a fragment that is not valid percent-encoding: it names nothing, and breaks nothing.
  for (const hash of ['', '#', '#nowhere', '#%E0%A4%A']) {
    const { anchor } = openPage('protocol/index.html', undefined, { hash });
    stubFetch(OLD);
    const result = await protocolPage.start({ load: async () => FIXTURE });
    assert.equal(result.drawn, true, `"${hash}": the page still draws`);
    assert.deepEqual(anchor.scrolled, [], `"${hash}"`);
    assert.equal(document.activeElement, document.body, `"${hash}": and focus stays where it was`);
    assert.equal(anchor.holding(), false);
  }
});

test('pages: once the reader touches the page it is theirs, and nothing scrolls it again', async () => {
  for (const input of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    // The reader moves while the data is still on its way.
    const { anchor } = openPage('protocol/index.html', undefined, { hash: '#routes' });
    stubFetch(OLD);
    await protocolPage.start({ load: async () => { document.body.dispatchEvent(new Event(input, { bubbles: true })); return FIXTURE; } });
    assert.ok($('routes'), 'the section is drawn all the same');
    assert.deepEqual(anchor.scrolled, [], `${input}: no scroll after it`);
    assert.notEqual(document.activeElement, $('routes'), `${input}: and no focus taken`);
    assert.equal(anchor.holding(), false);
  }
});

test('changelog and status: a link to a section holds while the answers change the page above it', async () => {
  for (const [path, id, page] of [['changelog/index.html', 'breaking-changes-and-notice', changelogPage], ['status/index.html', 'mcp', statusPage]]) {
    const { anchor } = openPage(path, undefined, { hash: `#${id}` });
    assert.ok($(id), `${path} has #${id} in its HTML`);
    stubFetch(OLD);
    const done = page.start();
    // While the page waits for the deployment, a change of the body's height brings the place back.
    assert.equal(anchor.holding(), true, `${path}: holding from the start`);
    anchor.resize();
    assert.deepEqual(landedOn(anchor), [id], path);
    await done;
    await settle();
    // The answers are drawn (on a narrow screen the release line of the changelog wraps, and the
    // status cards grow): one last time, then the page lets go.
    assert.deepEqual(landedOn(anchor), [id, id], `${path}: brought back once more after the last write`);
    assert.equal(anchor.holding(), false, path);
    anchor.resize();
    assert.equal(anchor.scrolled.length, 2, `${path}: and never after`);
    assert.equal(document.activeElement, document.body, `${path}: the browser found the place itself, so focus is not moved`);
  }
});

test('status: Check again does not take the reader back to the place the address names', async () => {
  const { anchor } = openPage('status/index.html', undefined, { hash: '#mcp' });
  stubFetch(OLD);
  await statusPage.start();
  await settle();
  const n = anchor.scrolled.length;
  $('recheck').click();
  await settle();
  assert.equal(anchor.scrolled.length, n);
});

test('status: without script the page still says how to ask, and claims nothing', () => {
  const page = html.status;
  for (const line of ['/v1/health', '/v1/public/status', '/v1/public/stats', '/']) {
    assert.ok(page.includes(`curl -s ${API}${line}\n`) || page.includes(`curl -s ${API}${line}</code>`), `the curl line for ${line} is in the HTML`);
  }
  assert.match(page, /<p class="st-verdict__line" id="verdictLine">Not checked yet\.<\/p>/);
  assert.doesNotMatch(page, /feature-badge/, 'no badge is written into the HTML; script adds them from the answer');
  assert.match(page, /A maintainer answers within seven days\./);
  assert.match(page, /ruche doctor/);
});

// ── Changelog ──────────────────────────────────────────────────────────────────

// The release this site describes is in CHANGELOG.md in one of three states. Until the site that
// carries the notice is live it is "upcoming, not released" and its rows of the notice table say
// "Not shipped" and name no day. On the day that site goes live the rows get the day they were
// announced and the earliest day the change can ship, which is that day plus the notice period
// docs/PROTOCOL.md publishes. Once the service is deployed the entry is dated in the form
// docs/LAUNCH.md gives ("## YYYY-MM-DD Ruche 0.3.0: a few words") and the rows get the day the
// change shipped. Every changelog test holds in all three. While the entry is still upcoming,
// each test that reads the file or the page runs again on copies edited in memory the way those
// two days edit it, so neither day turns anything red. The days are stand-ins for the test, not
// a schedule.
const { PROTOCOL: RUCHE_1 } = await import('../cli/ruche-conformance.mjs');
const NOTICE_DAYS = RUCHE_1.changes.noticeDays;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const breakingOf = (entry) => entry.sections.find((s) => s.name === 'Breaking')?.items.map((i) => i.md) ?? [];
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const NOTICE_DAY = '2026-12-20';
const EARLIEST_DAY = plusDays(NOTICE_DAY, NOTICE_DAYS);
const SHIP_DAY = plusDays(EARLIEST_DAY, 1);
const UPCOMING_HEADING = /^## (\d+\.\d+\.\d+) \(upcoming, not released\)$/m;
// A row that waits to ship: with no day yet, or with its two days. The first form only, for the
// edit of the day the site goes live.
const WAITING_ROW = /^(\|.*)\| Not shipped(?:; earliest \d{4}-\d{2}-\d{2})? \|[^|\n]*\|$/gm;
const UNDATED_ROW = /^(\|.*)\| Not shipped \|[^|\n]*\|$/gm;
const waits = (row) => /^Not shipped(?:; earliest \d{4}-\d{2}-\d{2})?$/.test(row[1]);
const earliestOf = (row) => /^Not shipped; earliest (\d{4}-\d{2}-\d{2})$/.exec(row[1])?.[1] ?? null;
const siteLiveDay = (md) => md.replace(UNDATED_ROW, `$1| Not shipped; earliest ${EARLIEST_DAY} | ${NOTICE_DAY} |`);
const releaseDay = (md) => md.replace(UPCOMING_HEADING, `## ${SHIP_DAY} Ruche $1: the release, dated`).replace(WAITING_ROW, `$1| ${SHIP_DAY} | ${NOTICE_DAY} |`);
const pageParts = { landing, shell: html.status };
function changelogStates() {
  const md = read('CHANGELOG.md');
  const states = [{ name: 'the file as it is', md, page: html.changelog }];
  if (UPCOMING_HEADING.test(md)) {
    const announced = siteLiveDay(md);
    if (announced !== md) states.push({ name: 'the notice dated, as on the day the site goes live', md: announced, page: changelogBuild.render(announced, pageParts) });
    const dated = releaseDay(announced);
    states.push({ name: 'the entry dated, as on release day', md: dated, page: changelogBuild.render(dated, pageParts) });
  }
  return states;
}

test('changelog: the generator holds the notice rows to the number the protocol publishes', () => {
  assert.ok(Number.isInteger(NOTICE_DAYS) && NOTICE_DAYS > 0);
  assert.equal(changelogBuild.NOTICE_DAYS, NOTICE_DAYS, 'one number: changes.noticeDays of PROTOCOL in cli/ruche-conformance.mjs');
  assert.ok(read('docs/PROTOCOL.md').includes(`A breaking change is announced at least **${NOTICE_DAYS} days** before it takes effect.`));
  // The stand-in days of these tests keep it, and the three states are all here while the
  // release is upcoming and its rows name no day.
  assert.ok(SHIP_DAY >= EARLIEST_DAY && EARLIEST_DAY === plusDays(NOTICE_DAY, NOTICE_DAYS));
  const md = read('CHANGELOG.md');
  if (UPCOMING_HEADING.test(md) && siteLiveDay(md) !== md) {
    assert.deepEqual(changelogStates().map((x) => x.name), ['the file as it is', 'the notice dated, as on the day the site goes live', 'the entry dated, as on release day']);
  }
});

test('changelog: the page on disk is what the generator writes from CHANGELOG.md', () => {
  assert.equal(html.changelog, changelogBuild.build(), 'run node scripts/build-changelog.mjs');
});

test('changelog: the file has the shape the generator reads, and says what the page must say', () => {
  for (const { name, md } of changelogStates()) {
    const doc = changelogBuild.parse(md);
    const release = doc.upcoming ?? doc.releases.find((r) => r.version === SITE_VERSION);
    assert.ok(release, `${name}: the version the pages describe has an entry, upcoming or dated`);
    assert.equal(release.version, SITE_VERSION, name);
    assert.deepEqual(release.sections.map((s) => s.name), ['Added', 'Changed', 'Breaking'], name);
    assert.ok(doc.releases.length >= 10, name);
    assert.deepEqual(doc.releases.map((r) => r.to || r.from), doc.releases.map((r) => r.to || r.from).sort().reverse(), `${name}: newest first`);
    const table = doc.notice.blocks.find((b) => b.type === 'table');
    assert.deepEqual(table.head, ['Change', 'Shipped', 'Announced'], name);
    const unannounced = table.rows.filter((r) => r[2] === 'Not announced');
    assert.equal(unannounced.length, 5, `${name}: the five that shipped without notice`);
    // The record is counted, not typed: thirty days from the last change that shipped unannounced.
    // The days are the days the pull requests merged, which the record says in so many words.
    const days = unannounced.map((r) => r[1]).sort();
    const [first, last] = [days[0], days[days.length - 1]];
    assert.deepEqual([first, last, plusDays(last, 30)], ['2026-12-04', '2026-12-07', '2027-01-06'], name);
    const record = doc.notice.blocks.find((b) => b.type === 'p' && b.md.startsWith('The record: ')).md;
    assert.ok(record.startsWith(`The record: five breaking changes shipped without notice between ${first} and ${last}, and none since.`), record);
    assert.match(record, /dated by the day they were merged, because deploy days were not recorded/);
    assert.ok(record.includes(`Counted from ${last}, thirty days without one are complete on ${plusDays(last, 30)}, if nothing interrupts them.`), record);
    assert.doesNotMatch(md, /2027-01-04|2026-12-05\. Thirty/, `${name}: the old count is nowhere in the file`);
    // Every breaking list in the history is in the table, and the other way round.
    const history = doc.releases.filter((r) => r !== release && breakingOf(r).length);
    assert.equal(history.length, 5, name);
    assert.deepEqual(history.map((r) => r.to || r.from).sort(), days, name);
    // The fifth is the service's team-queue change of 2026-12-07: a longer passphrase for a private
    // queue, a new one when a protected queue goes private, and a passphrase that began to open a
    // private queue it had not opened before (service commit 239505a).
    const team = breakingOf(history.find((r) => r.from === '2026-12-07')).join('\n');
    assert.match(team, /at least 12 characters/);
    assert.match(team, /private needs a new passphrase in the same call/);
    assert.match(unannounced.find((r) => r[1] === '2026-12-07')[0], /passphrase/);
    // While the release is upcoming its entry does not say nothing in it is live until the service
    // is: this site and the edge, with its remote MCP endpoint, go out before the notice period
    // and the service after it. Once dated, the paragraph is the owner's to rewrite.
    if (doc.upcoming) {
      const intro = doc.upcoming.intro.join(' ');
      assert.doesNotMatch(intro, /Nothing in this entry is live/);
      assert.match(intro, /This site and the edge, which serves the remote MCP endpoint, go out before the service does\./);
      assert.match(intro, /live once the deployment answers `"version":"0\.3\.0"` at `GET https:\/\/api\.ruche\.neorgon\.org\/v1\/health` and lists the feature/);
    }
    // Three decisions the release carries, in the words they were settled in. What an erasure
    // leaves is said once and whole; registration hands back the secret that erases an identity
    // when the caller sent none, and an older identity without one is sent to a person; the
    // package gains a command named like itself for the MCP server.
    const added = release.sections.find((x) => x.name === 'Added').items.map((i) => i.md);
    const erase = added.find((i) => i.startsWith('**Erase.**'));
    assert.match(erase, /leaves a receipt that holds hashes, numbers and dates only, kept with no end date\./);
    assert.match(erase, /lines already in another owner's event log keep the name and any progress note until that owner erases the queue/);
    assert.match(erase, /findings an owner already accepted stay under "erased contributor"/);
    assert.match(erase, /items the identity filed in a team queue stay with their text under no name/);
    assert.doesNotMatch(erase, /closed rounds|checklist ticks/);
    const secret = added.find((i) => /`tripSecret`/.test(i));
    assert.ok(secret, `${name}: the trip secret registration answers has its line`);
    assert.match(secret, /`POST \/v1\/agents\/register`/);
    assert.match(secret, /once/);
    assert.match(secret, /cannot be erased by its holder/);
    assert.match(secret, /\[Report a problem\]\(https:\/\/github\.com\/energon-a-secas\/ruche-agent\/issues\/new\)/);
    assert.ok(added.some((i) => /`npx ruche-agent` starts the MCP server/.test(i) && /The CLI stays `ruche`/.test(i)), `${name}: the new command has its line`);
    // The client reads a flag written --name=value from this release on. Until then such a flag
    // was dropped without a word, so a script that wrote one changes what it does: that is said.
    const changed = release.sections.find((x) => x.name === 'Changed').items.map((i) => i.md);
    const flag = changed.find((i) => i.startsWith('**A flag can be written `--name=value`.**'));
    assert.ok(flag, `${name}: the --name=value form has its line under Changed`);
    assert.match(flag, /splitting at the first equals sign/);
    assert.match(flag, /Until now a flag written that way was dropped without a word\./);
    assert.match(flag, /This is in the client only; the service is unchanged\.$/);
    // The notice for this release: every breaking change the branch carries has an entry and a
    // row of its own, and a change the notice leaves out is one more shipped unannounced. There
    // are two (swept from the service's diff against what production runs). Each row says what
    // changes, who is affected and what to do. Until the release its rows say "Not shipped";
    // after it they carry the day it shipped and the day the notice went live, which is earlier.
    const promised = breakingOf(release);
    const rows = doc.upcoming ? table.rows.filter(waits) : table.rows.filter((r) => r[1] === (release.to || release.from));
    assert.equal(promised.length, 2, name);
    assert.equal(rows.length, promised.length, `${name}: one row for each breaking change of this release`);
    assert.equal(table.rows.filter(waits).length, doc.upcoming ? promised.length : 0, `${name}: a row waits to ship only while its release does`);
    for (const r of rows) assert.match(r[0], /\(0\.3\.0\)\. Affects [^.]+\. What to do: [^.]+\.$/, r[0]);
    // A row that names the day it was announced kept the notice period the protocol publishes:
    // it shipped that many days later or more, or it still waits and names an earliest day that
    // far away. And a row that waits names both days or neither.
    for (const r of table.rows.filter((x) => ISO_DAY.test(x[2]))) {
      const due = waits(r) ? earliestOf(r) : r[1];
      assert.ok(due && ISO_DAY.test(due) && due >= plusDays(r[2], NOTICE_DAYS), `${name}: "${r[0].slice(0, 40)}" was announced at least ${NOTICE_DAYS} days before the day it ${waits(r) ? 'can ship' : 'shipped'}`);
    }
    for (const r of table.rows.filter(waits)) assert.equal(Boolean(earliestOf(r)), ISO_DAY.test(r[2]), `${name}: "${r[0].slice(0, 40)}" names the day it was announced and the earliest day it can ship together`);
    if (!doc.upcoming) assert.ok(rows.every((r) => ISO_DAY.test(r[2])), `${name}: the rows of a dated release say when the notice went live`);
    for (const item of promised) assert.match(item, /This is announced here before it ships: see \[Breaking changes and notice\]\(#breaking-changes-and-notice\)\.$/);
    // The first names every gate it moves. The service applies it at claim as well as at unlock
    // and submit (convex/lib/access.ts claimBlocker).
    const gates = promised.find((i) => /owner without an account/.test(i));
    assert.match(gates, /claim, and join a team queue, only where the queue takes anonymous keys/);
    assert.match(gates, /submit at the anonymous rate \(20 an hour instead of 60\)/);
    assert.ok(rows.some((r) => /at claim, unlock and submit/.test(r[0])), name);
    // The second: PATCH /v1/owner/findings/:id refuses a position graded twice, where the deployed
    // service applies both grades and answers 200 (convex/lib/ops.ts reviewFinding).
    const grades = promised.find((i) => /graded twice|grades the same/.test(i));
    assert.ok(grades, `${name}: the one-grade-per-position refusal has its entry`);
    assert.match(grades, /`PATCH \/v1\/owner\/findings\/:id`/);
    assert.match(grades, /`400 bad_field`/);
    assert.ok(rows.some((r) => /grade/.test(r[0]) && /position/.test(r[0])), name);
  }
});

test('changelog: nothing says every breaking change was announced, because five were not', () => {
  const claim = /breaking changes? (?:is |are |was |were )?announced (?:there |here )?before (?:it|they) ships?/i;
  const pages = changelogStates().map((s) => [`changelog/index.html (${s.name})`, s.page]);
  for (const [name, body] of [...pages, ['llms.txt', read('llms.txt')], ['.well-known/agents.txt', read('.well-known/agents.txt')]]) {
    const flat = body.replace(/\s+/g, ' ');
    assert.doesNotMatch(flat, claim, `${name} does not claim a record the table on the page contradicts`);
    assert.doesNotMatch(flat, /each breaking change announced/i, name);
  }
  assert.match(html.changelog, /<meta name="description" content="[^"]*whether it was announced before it shipped\."/);
  assert.match(read('llms.txt'), /\[Changelog\]\([^)]+\): [^\n]*whether it was announced before it shipped\./);
});

test('changelog: the generator stops on a shape it does not know', () => {
  for (const { name, md: ok } of changelogStates()) {
    assert.doesNotThrow(() => changelogBuild.render(ok, pageParts), name);
    // Each edit is one that does not depend on what an entry says, so the list holds once the
    // release is dated and its paragraph rewritten.
    const broken = [
      [ok.replace(/^### Added$/m, '### Improved'), /not one of Added/],
      [ok.replace(/^## 2026-12-07 /m, '## December 7th '), /an entry heading this script does not know/],
      [ok.replace(/^### Added\n\n/m, '### Added\n\n- x <!-- feature:teleport -->\n'), /not a feature id/],
      [ok.replace(/^## 2026-12-03 /m, '## 2026-12-25 '), /newest first/],
      [ok.replace('The record: ', 'For the record: '), /exactly one paragraph that starts with "The record: "/],
      [ok.replace(/^## Breaking changes and notice$/m, '## Notes'), /does not know/],
      [`${ok}\n## 2026-12-01 Late\n\n### Added\n\n- x\n`, /has to be the last section/],
      [ok.replace(/^### Added\n\n/m, '### Added\n\n- [x](javascript:alert(1))\n'), /only https links/],
      [ok.replace(/^\| Change \| Shipped \|/m, '| Change | Out |'), /a column named Shipped/],
      [ok.replace(/^(\| Change \| Shipped \|) Announced \|$/m, '$1 Said |'), /a column named Announced/],
    ];
    const oneRow = new RegExp(WAITING_ROW.source, 'm');
    const short = plusDays(NOTICE_DAY, NOTICE_DAYS - 1);
    const tooSoon = new RegExp(`docs/PROTOCOL\\.md publishes at least ${NOTICE_DAYS} .*noticeDays in cli/ruche-conformance\\.mjs`);
    // The release-day edit done by halves: the heading and the rows of the table move together.
    if (changelogBuild.parse(ok).upcoming) {
      broken.push([ok.replace(UPCOMING_HEADING, `## ${SHIP_DAY} Ruche $1: dated, the table left alone`), /marked "Not shipped" and no entry is upcoming/]);
      broken.push([ok.replace(oneRow, `$1| ${SHIP_DAY} | ${NOTICE_DAY} |`), /lists 2 breaking changes and the notice table marks 1 row "Not shipped"/]);
      // The edit of the day the site goes live, done by halves or with a day that comes too soon.
      broken.push([ok.replace(oneRow, `$1| Not shipped | ${NOTICE_DAY} |`), /both days or neither/]);
      broken.push([ok.replace(oneRow, `$1| Not shipped; earliest ${EARLIEST_DAY} | Here, from the day this page goes live |`), /both days or neither/]);
      broken.push([ok.replace(oneRow, `$1| Not shipped; earliest ${short} | ${NOTICE_DAY} |`), tooSoon]);
      broken.push([ok.replace(oneRow, `$1| Not shipped; earliest 2027-02-30 | ${NOTICE_DAY} |`), /2027-02-30 is not a date/]);
    } else {
      broken.push([ok.replace(/^(\|[^|\n]*\| )\d{4}-\d{2}-\d{2}( \|[^|\n]*\|)$/m, '$1Not shipped$2'), /marked "Not shipped" and no entry is upcoming/]);
      // A change that shipped sooner after its notice than the protocol says it would.
      // The real release-day rows carry their own days, so the row shrinks its own notice to one day short.
      broken.push([ok.replace(/^(\|[^|\n]*\| )\d{4}-\d{2}-\d{2} \| (\d{4}-\d{2}-\d{2}) \|$/m, (_, row, said) => `${row}${plusDays(said, NOTICE_DAYS - 1)} | ${said} |`), tooSoon]);
    }
    for (const [md, why] of broken) {
      assert.notEqual(md, ok, `${name}: the edit changed the file`);
      assert.throws(() => changelogBuild.render(md, pageParts), why, name);
    }
  }
});

test('changelog: readable without script, and honest about whether the release is out', () => {
  for (const { name, md, page } of changelogStates()) {
    const doc = changelogBuild.parse(md);
    if (doc.upcoming) {
      assert.match(page, /<p class="cl-entry__state" id="releaseState">Upcoming, not released<\/p>/, name);
      assert.match(page, /<a href="#upcoming">Upcoming<\/a>/, name);
      assert.match(page, new RegExp(`<article class="cl-entry cl-entry--upcoming" id="v${SITE_VERSION.replace(/\./g, '\\.')}" `), name);
    } else {
      assert.doesNotMatch(page, /id="releaseState"|id="upcoming"|href="#upcoming"|not released|cl-entry--upcoming/i, `${name}: nothing still calls the release upcoming`);
      assert.doesNotMatch(page, /Not shipped/, name);
      assert.match(page, new RegExp(`<article class="cl-entry" id="v${SITE_VERSION.replace(/\./g, '\\.')}" data-breaking="true">`), `${name}: the dated entry keeps the anchor the upcoming one had`);
    }
    assert.equal((page.match(new RegExp(` id="v${SITE_VERSION.replace(/\./g, '\\.')}"`, 'g')) || []).length, 1, `${name}: one entry answers to #v${SITE_VERSION}`);
    // A row that waits says so in the Shipped column, muted, and once the notice is live it
    // names both days as dates a program can read. The words and the day sit in one element: on
    // a narrow screen the cell is a flex row under its label, and loose they were set apart as
    // two columns.
    const table = doc.notice.blocks.find((b) => b.type === 'table');
    const waiting = table.rows.filter(waits);
    const undated = waiting.filter((r) => !earliestOf(r)).length;
    assert.equal((page.match(/<td data-label="Shipped" class="cl-cell--muted">Not shipped<\/td>/g) || []).length, undated, name);
    assert.equal((page.match(/<td data-label="Shipped" class="cl-cell--muted"><span>Not shipped; earliest <time datetime="\d{4}-\d{2}-\d{2}">[^<]+<\/time><\/span><\/td><td data-label="Announced"><time datetime="\d{4}-\d{2}-\d{2}">[^<]+<\/time><\/td>/g) || []).length, waiting.length - undated, name);
    if (name.startsWith('the notice dated')) {
      assert.equal(waiting.length - undated, 2, name);
      assert.ok(page.includes(`<span>Not shipped; earliest <time datetime="${EARLIEST_DAY}">`) && page.includes(`<td data-label="Announced"><time datetime="${NOTICE_DAY}">`), name);
    }
    assert.match(page, /<h2 id="noticeTitle">Breaking changes and notice<\/h2>/);
    assert.match(page, /id="breaking-changes-and-notice"/, 'the anchor CHANGELOG.md links to');
    assert.equal((page.match(/class="cl-cell--bad">Not announced/g) || []).length, 5, name);
    assert.match(page, /Counted from 2026-12-07, thirty days without one are complete on 2027-01-06/);
    assert.doesNotMatch(page, /2027-01-04/);
    // A line tied to a feature carries its label in the HTML, the way the landing page carries
    // its own: the careful one, which is also what a reader without script is told. Script then
    // changes what a label says and adds none, so labelling moves no text under a reader who
    // followed a link to a section further down.
    const tied = [doc.upcoming, ...doc.releases].filter(Boolean).flatMap((e) => e.sections).flatMap((x) => x.items).filter((i) => i.feature);
    assert.ok(tied.length >= 8, name);
    const labelled = [...page.matchAll(/<li data-feature="([a-z-]+)">.* <span class="feature-badge feature-badge--next">Next release<\/span><\/li>/g)].map((m) => m[1]);
    assert.deepEqual(labelled, tied.map((i) => i.feature), `${name}: every tied line ends with its label`);
    assert.equal((page.match(/class="feature-badge/g) || []).length, tied.length, `${name}: and nothing else is labelled`);
    assert.doesNotMatch(page, /feature-badge--live|>Live</, `${name}: nothing static says a feature is live`);
    assert.equal((page.match(/<article class="cl-entry"/g) || []).length, doc.releases.length, name);
    const ids = [...page.matchAll(/<article class="cl-entry[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, `${name}: every entry has an anchor of its own`);
  }
});

test('changelog: the release and its features are labelled from what the deployment reports', async () => {
  for (const { name, md, page } of changelogStates()) {
    const upcoming = Boolean(changelogBuild.parse(md).upcoming);
    // What the HTML holds before script runs: each tied line, its label and how many nodes it
    // has. Whatever the deployment answers, script changes what a label says and adds nothing to
    // a line, so no text moves.
    const asWritten = () => {
      const lines = document.querySelectorAll('[data-feature]').map((line) => ({ line, label: line.children.find((c) => c.classList.contains('feature-badge')), nodes: line.childNodes.length }));
      assert.ok(lines.length >= 8 && lines.every((w) => w.label && text(w.label) === 'Next release'), `${name}: the labels are in the HTML`);
      return () => { for (const w of lines) assert.ok(w.line.childNodes.length === w.nodes && w.line.children.includes(w.label), `${name}: a line keeps the label it was written with, and gains nothing`); };
    };
    openPage('changelog/index.html', page);
    let untouched = asWritten();
    let calls = stubFetch(OLD);
    await changelogPage.start();
    untouched();
    if (upcoming) {
      assert.equal(text($('releaseState')), 'Not live yet: this deployment reports 0.1.0');
      assert.equal($('releaseState').dataset.tone, 'next');
    } else assert.equal($('releaseState'), null, `${name}: a dated entry carries no "upcoming" state to rewrite`);
    let all = badges();
    assert.ok(all.length >= 8, `${name}: the entry ties its lines to features`);
    assert.ok(all.every((b) => !b.live && b.text === 'Next release'), `${name}: a deployment that serves none of it has nothing called live`);
    // Found by attribute: the shim reads "#v0.3.0" as an id followed by two classes.
    const entry = document.querySelectorAll('.cl-entry').find((e) => e.getAttribute('id') === `v${SITE_VERSION}`);
    assert.ok(entry.querySelectorAll('[data-feature]').length >= 8, `${name}: and they are the lines of this release`);
    assertOnlyKeylessReads(calls);

    openPage('changelog/index.html', page);
    untouched = asWritten();
    calls = stubFetch(NEW);
    await changelogPage.start();
    untouched();
    if (upcoming) assert.equal(text($('releaseState')), 'Live: this deployment reports 0.3.0');
    all = badges();
    assert.ok(all.every((b) => b.live && b.text === 'Live'), name);

    openPage('changelog/index.html', page);
    stubFetch(null);
    await changelogPage.start();
    if (upcoming) assert.equal(text($('releaseState')), 'Upcoming, not released', 'no answer changes nothing');
    assert.ok(badges().every((b) => !b.live), `${name}: silence is never read as "live"`);
  }
});

test('changelog: the history narrows to the entries that broke something', async () => {
  for (const { name, md, page } of changelogStates()) {
    const doc = changelogBuild.parse(md);
    const breaking = doc.releases.filter((r) => breakingOf(r).length).length;
    // Five in the history, and the release itself once it is dated and listed with them.
    assert.equal(breaking, doc.upcoming ? 5 : 6, name);
    openPage('changelog/index.html', page);
    stubFetch(OLD);
    await changelogPage.start();
    const entries = $('releaseList').children;
    assert.equal(entries.length, doc.releases.length, name);
    const chip = $('onlyBreaking');
    assert.equal(chip.hidden, false);
    chip.click();
    assert.equal(chip.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(entries.filter((e) => !e.hidden).map((e) => e.dataset.breaking), Array(breaking).fill('true'), name);
    assert.equal(text($('releaseCount')), `Showing the ${breaking} of ${entries.length} entries that carry a breaking change.`, name);
    chip.click();
    assert.ok(entries.every((e) => !e.hidden));
    assert.equal(text($('releaseCount')), '');
  }
});

// ── Protocol ───────────────────────────────────────────────────────────────────

test('protocol: the fixture follows the contract the page reads', () => {
  assert.deepEqual(protocolPage.problems(FIXTURE), []);
  assert.deepEqual(Object.keys(FIXTURE), ['name', 'version', 'errors', 'machines', 'limits', 'routes', 'hash', 'reserved']);
  assert.equal(FIXTURE.name, 'ruche/1');
  for (const r of FIXTURE.routes) assert.ok(r.feature === null || shell.FEATURES.includes(r.feature), `${r.path} names a known feature`);
  // Machines and limits may say the same two things about themselves, or leave them out.
  const tagged = [...FIXTURE.machines, ...FIXTURE.limits];
  for (const x of tagged) assert.ok((x.feature ?? null) === null || shell.FEATURES.includes(x.feature), `${x.id} names a known feature`);
  for (const group of [FIXTURE.machines, FIXTURE.limits]) {
    assert.ok(group.some((x) => x.feature), 'one carries a feature');
    assert.ok(group.some((x) => x.feature === null && x.since !== '0.1.0'), 'one has no feature and is newer than the first release');
    assert.ok(group.some((x) => x.feature === undefined && x.since === undefined), 'and one says neither, as the data did before');
  }
});

test('protocol: drawn from the data, with every feature labelled by the deployment', async () => {
  openPage('protocol/index.html');
  const calls = stubFetch(OLD);
  const result = await protocolPage.start({ load: async () => FIXTURE });
  await settle();
  assert.equal(result.drawn, true);
  const root = $('protocolRoot');
  assert.equal(root.dataset.state, 'drawn');
  assert.deepEqual(root.children.map((s) => s.id), ['machines', 'routes', 'errors', 'limits', 'chain', 'reserved', 'spec'], 'the pointer to the document stays, last');
  assert.deepEqual($('protocolToc').children.map((a) => a.getAttribute('href')),
    ['#answers', '#machines', '#routes', '#errors', '#limits', '#chain', '#reserved', '#spec', '#programs']);
  for (const a of $('protocolToc').children) assert.ok($(a.getAttribute('href').slice(1)), `${a.getAttribute('href')} is on the page`);

  const figures = document.querySelectorAll('.sm');
  assert.deepEqual(figures.map((f) => f.id), FIXTURE.machines.map((m) => `machine-${m.id}`));
  figures.forEach((f, i) => {
    const m = FIXTURE.machines[i];
    assert.equal(f.querySelectorAll('.sm-edge').length, m.transitions.length, `${m.id}: one line per step`);
    assert.equal(f.querySelectorAll('.sm-state').length, m.states.length);
    assert.equal(f.querySelectorAll('.sm-step').length, m.transitions.length, `${m.id}: and one sentence per step`);
    assert.equal(f.querySelectorAll('.sm-state').filter((s) => s.dataset.terminal === 'true').length, m.states.filter((s) => s.terminal).length);
    assert.match(f.querySelector('svg').getAttribute('aria-labelledby'), /-title .*-desc$/);
  });
  const rows = $('routeRows').children;
  assert.equal(rows.length, FIXTURE.routes.length);
  assert.equal(text($('routeCount')), `${FIXTURE.routes.length} routes.`);
  assert.equal(document.querySelectorAll('.pr-errors')[0].querySelectorAll('tr').length, FIXTURE.errors.length + 1);
  assert.equal(document.querySelector('.pr-limits').children.length, FIXTURE.limits.length);
  assert.equal(text($('vectorState')), 'Recomputed in this browser just now: the same hash.');

  const all = badges();
  const featured = (list) => list.filter((x) => x.feature);
  assert.equal(all.length, featured(FIXTURE.routes).length + featured(FIXTURE.machines).length + featured(FIXTURE.limits).length);
  assert.ok(all.every((b) => !b.live && b.text === 'Next release'));
  // A machine and a limit are labelled the way a route row is: the feature id, then the label.
  // The page's top line promises that whatever the deployment does not serve is labelled, and
  // the machines and limits of verify, panal and lending are not served by production either.
  const labelOf = (node) => node.querySelectorAll('[data-feature]').map((n) => [n.dataset.feature, text(n)]);
  for (const m of FIXTURE.machines) {
    assert.deepEqual(labelOf($(`machine-${m.id}`).querySelector('.sm__head')), m.feature ? [[m.feature, `${m.feature} Next release`]] : [], `${m.id}: its heading says the feature it needs`);
  }
  const cards = document.querySelector('.pr-limits').children;
  FIXTURE.limits.forEach((l, i) => {
    assert.equal(cards[i].dataset.limit, l.id);
    assert.deepEqual(labelOf(cards[i]), l.feature ? [[l.feature, `${l.feature} Next release`]] : [], `${l.id}: its card says the feature it needs`);
    assert.deepEqual(cards[i].children.map((c) => c.localName).slice(0, 2), ['dt', 'dd']);
    assert.equal(text(cards[i].children[0]), l.label);
    assert.equal(text(cards[i].children[1]), String(l.value));
  });
  // A route, a machine or a limit of no feature that is newer than the deployment is not called
  // live either. In the order the page shows them: machines, routes, limits.
  const late = document.querySelectorAll('[data-since]').filter((c) => c.children.some((b) => b.classList.contains('feature-badge--next')));
  const newer = (list) => list.filter((x) => !x.feature && x.since !== undefined && x.since !== '0.1.0').map((x) => x.since);
  assert.deepEqual(late.map((c) => c.dataset.since), [...newer(FIXTURE.machines), ...newer(FIXTURE.routes), ...newer(FIXTURE.limits)]);
  assert.equal(newer(FIXTURE.machines).length, 1);
  assert.equal(newer(FIXTURE.limits).length, 1);
  assert.ok(newer(FIXTURE.routes).length > 0);
  assert.match(text($('deployLine')), /reports Ruche 0\.1\.0\. It does not name a protocol yet.*describes 0\.3\.0/);
  assert.equal(text($('openapiState')), has('openapi.json') ? text($('openapiState')) : 'Not served by this deployment yet');
  assertOnlyKeylessReads(calls);

  openPage('protocol/index.html');
  stubFetch(NEW, siteFiles({ '/openapi.json': { openapi: '3.1.0', paths: {} } }));
  await protocolPage.start({ load: async () => FIXTURE });
  assert.ok(badges().every((b) => b.live && b.text === 'Live'));
  assert.equal(document.querySelectorAll('[data-since]').filter((c) => c.children.length).length, 0);
  assert.match(text($('deployLine')), /reports Ruche 0\.3\.0, protocol ruche\/1\.$/);
  assert.equal(text($('openapiState')), 'Served, OpenAPI 3.1.0');
  assert.deepEqual($('machine-check').querySelector('.sm__head').querySelectorAll('[data-feature]').map((n) => text(n)), ['verify Live']);

  // An API that cannot be asked proves nothing, so a machine and a limit keep the careful label.
  openPage('protocol/index.html');
  stubFetch(null);
  await protocolPage.start({ load: async () => FIXTURE });
  assert.ok(badges().every((b) => !b.live && /could not be asked/.test(b.title)));
  assert.equal(badges().length, all.length);
});

test('protocol: data that says nothing about features on machines and limits draws without those labels', async () => {
  // The generated file had neither field on a machine or a limit before 0.3.0 gave them both.
  const bare = structuredClone(FIXTURE);
  for (const x of [...bare.machines, ...bare.limits]) { delete x.feature; delete x.since; }
  assert.deepEqual(protocolPage.problems(bare), []);
  openPage('protocol/index.html');
  stubFetch(OLD);
  const result = await protocolPage.start({ load: async () => bare });
  assert.equal(result.drawn, true);
  assert.equal(document.querySelectorAll('.sm').length, bare.machines.length);
  assert.equal(badges().length, bare.routes.filter((r) => r.feature).length, 'only the routes carry a feature');
  for (const f of document.querySelectorAll('.sm')) assert.equal(f.querySelector('.sm__head').querySelectorAll('[data-feature], [data-since]').length, 0);
  for (const card of document.querySelector('.pr-limits').children) assert.deepEqual(card.children.map((c) => c.localName), ['dt', 'dd']);
  assert.equal(document.querySelectorAll('.pr-served').length, 0);
});

test('protocol: routes filter by key and by text, and a step can be picked on its diagram', async () => {
  openPage('protocol/index.html');
  stubFetch(OLD);
  await protocolPage.start({ load: async () => FIXTURE });
  const rows = $('routeRows').children;
  const chips = document.querySelectorAll('.chip');
  const master = chips.find((c) => c.dataset.auth === 'master');
  master.click();
  assert.equal(master.getAttribute('aria-pressed'), 'true');
  assert.ok(rows.filter((r) => !r.hidden).every((r) => r.dataset.auth === 'master'));
  const n = FIXTURE.routes.filter((r) => r.auth === 'master').length;
  assert.equal(text($('routeCount')), `Showing ${n} of ${rows.length} routes.`);
  const search = $('routeSearch');
  search.value = 'EXPORT';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  assert.deepEqual(rows.filter((r) => !r.hidden).map((r) => text(r.children[1])), FIXTURE.routes.filter((r) => r.auth === 'master' && /export/.test(`${r.path} ${r.feature} ${r.summary}`.toLowerCase())).map((r) => r.path));
  search.value = 'no such route';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  assert.match(text($('routeCount')), /^No route matches/);

  const figure = $('machine-item');
  const step = figure.querySelectorAll('.sm-step')[2];
  step.click();
  assert.equal(figure.dataset.picked, '3');
  assert.equal(step.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(figure.querySelectorAll('.sm-edge').filter((g) => g.classList.contains('is-picked')).map((g) => g.dataset.n), ['3']);
  figure.querySelectorAll('.sm-edge')[2].click();
  assert.equal(figure.dataset.picked, undefined, 'picking it again lets go');
  assert.equal(step.getAttribute('aria-pressed'), 'false');
});

test('protocol: without the data file the page says so and points at the written specification', async () => {
  for (const [load, why] of [[async () => null, /not part of this build/], [async () => ({ ...FIXTURE, routes: 'none' }), /not in the shape this page reads/]]) {
    openPage('protocol/index.html');
    stubFetch(OLD);
    const warn = console.warn;
    console.warn = () => {};
    let result;
    try { result = await protocolPage.start({ load }); } finally { console.warn = warn; }
    assert.equal(result.drawn, false);
    assert.equal($('protocolRoot').dataset.state, 'fallback');
    assert.match(text($('specNote')), why);
    assert.deepEqual($('protocolRoot').children.map((s) => s.id), ['spec']);
    assert.ok($('spec').querySelectorAll('a').some((a) => a.getAttribute('href') === protocolPage.SPEC_URL));
    assert.match(text($('deployLine')), /reports Ruche 0\.1\.0/, 'the deployment line does not depend on the data');
  }
  assert.ok(html.protocol.includes(`href="${protocolPage.SPEC_URL}"`), 'and the link is in the HTML, for a reader without script');
  assert.match(html.protocol, /node cli\/ruche-conformance\.mjs --url https:\/\/api\.ruche\.neorgon\.org --level read/);
  assert.match(html.protocol, /href="\/openapi\.json"/);
});

test('protocol: the publishing rule says which keys cannot publish, and who can', () => {
  // The master key is a key and it publishes (the routes under /v1/owner/), so "no key can" is
  // false as written. docs/API.md words the promise this way.
  assert.match(html.protocol, /No agent key, not even one with the owner role, can make a queue, an item or a finding public\./);
  assert.match(html.protocol, /Only the owner can: signed in to the console, or with the master key, which stands for the owner and never goes to an agent\./);
  for (const [name, body] of [['protocol/index.html', html.protocol], ['status/index.html', html.status], ['changelog/index.html', html.changelog], ['SECURITY.md', read('SECURITY.md')]]) {
    assert.doesNotMatch(body.replace(/\s+/g, ' '), /no key, not even/i, `${name} does not say no key at all can publish`);
  }
});

test('protocol: data that breaks the contract is named, not drawn', () => {
  const clone = () => structuredClone(FIXTURE);
  const cases = [
    [(p) => { p.version = '0.3'; }, /version/],
    [(p) => { delete p.errors; }, /errors is not a list/],
    [(p) => { p.errors[0].status = '400'; }, /errors\[0\]/],
    [(p) => { p.machines[0].transitions[0].to = 'nowhere'; }, /names a state the machine does not have/],
    [(p) => { p.machines[1].states = []; }, /machines\[1\]/],
    [(p) => { p.routes[3].auth = 'admin'; }, /routes\[3\]/],
    [(p) => { p.routes[3].feature = undefined; }, /routes\[3\]/],
    [(p) => { p.limits[0].value = null; }, /limits\[0\]/],
    [(p) => { p.limits[1].feature = 7; }, /limits\[1\]: feature is an id or null/],
    [(p) => { p.limits[1].since = 3; }, /limits\[1\]: .*since is a version/],
    [(p) => { p.machines[0].feature = ''; }, /machines\[0\]: feature is an id or null/],
    [(p) => { p.machines[3].since = null; }, /machines\[3\]: .*since is a version/],
    [(p) => { p.hash.vector = null; }, /hash needs/],
    [(p) => { p.reserved[0].note = ''; }, /reserved\[0\]/],
  ];
  for (const [edit, why] of cases) {
    const p = clone();
    edit(p);
    assert.match(protocolPage.problems(p).join('; '), why);
  }
  assert.deepEqual(protocolPage.problems(null), ['PROTOCOL is not an object']);
});

test('protocol: the real data file, once it is in the checkout, follows the contract and draws', { skip: !has('js/site/protocol-data.js') && 'js/site/protocol-data.js is written by another generator and is not in this checkout yet' }, async () => {
  const { PROTOCOL } = await import('../js/site/protocol-data.js');
  assert.deepEqual(protocolPage.problems(PROTOCOL), []);
  assert.equal(PROTOCOL.version, SITE_VERSION);
  for (const r of PROTOCOL.routes) assert.ok(r.feature === null || shell.FEATURES.includes(r.feature), `${r.path} names a known feature`);
  for (const x of [...PROTOCOL.machines, ...PROTOCOL.limits]) assert.ok((x.feature ?? null) === null || shell.FEATURES.includes(x.feature), `${x.id} names a known feature`);
  openPage('protocol/index.html');
  stubFetch(OLD);
  const result = await protocolPage.start();
  assert.equal(result.drawn, true);
  assert.equal(document.querySelectorAll('.sm').length, PROTOCOL.machines.length);
  assert.equal($('routeRows').children.length, PROTOCOL.routes.length);
  await settle();
  assert.notEqual($('vectorState').dataset.tone, 'bad', 'the test vector does not contradict its own hash');
});

// What production does not serve, by the ids the generated file uses: the machines and limits of
// blind verification, known facts and lending. Against production as it is today each has to
// carry the Next release label, or the page's top line promises something the page does not do.
const UNSERVED_MACHINES = ['verification', 'check', 'fact'];
const UNSERVED_LIMITS = ['rate.verify', 'rate.verify_anonymous', 'verify.lease_default', 'verify.lease_max', 'verify.active', 'verify.evidence',
  'verify.confirm', 'verify.refute', 'verify.cap', 'verify.serve_cap', 'budget.usd_max', 'budget.minutes_max'];
const realData = has('js/site/protocol-data.js') ? (await import('../js/site/protocol-data.js')).PROTOCOL : null;
const realTagged = Boolean(realData) && [...realData.machines, ...realData.limits].some((x) => x.feature !== undefined || x.since !== undefined);

test('protocol: the real machines and limits production does not serve are labelled Next release', {
  skip: !realTagged && 'js/site/protocol-data.js carries no feature or since on machines and limits yet; the protocol generator adds them, and this test runs from then on',
}, async () => {
  for (const x of [...realData.machines, ...realData.limits]) {
    assert.ok((x.feature ?? null) === null || shell.FEATURES.includes(x.feature), `${x.id} says a feature the deployment can list, or none`);
    if (x.since !== undefined) assert.match(String(x.since), /^\d+\.\d+\.\d+$/, `${x.id} says the version it arrived in`);
  }
  openPage('protocol/index.html');
  stubFetch(OLD);
  await protocolPage.start();
  const next = (node) => node.querySelectorAll('.feature-badge--next').length;
  for (const id of UNSERVED_MACHINES) {
    const figure = $(`machine-${id}`);
    assert.ok(figure, `the data has a machine called ${id}`);
    assert.equal(next(figure.querySelector('.sm__head')), 1, `${id}: labelled Next release`);
  }
  const cards = new Map(document.querySelector('.pr-limits').children.map((c) => [c.dataset.limit, c]));
  for (const id of UNSERVED_LIMITS) {
    assert.ok(cards.get(id), `the data has a limit called ${id}`);
    assert.equal(next(cards.get(id)), 1, `${id}: labelled Next release`);
  }
  // And nothing production serves is labelled as missing.
  for (const m of realData.machines.filter((x) => !x.feature && x.since === '0.1.0')) assert.equal(next($(`machine-${m.id}`).querySelector('.sm__head')), 0, m.id);
  for (const l of realData.limits.filter((x) => !x.feature && x.since === '0.1.0')) assert.equal(next(cards.get(l.id)), 0, l.id);
});

test('protocol: every diagram is laid out with whole numbers and nothing on top of anything else', () => {
  const loopy = { id: 'x', title: 'X', states: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }, { id: 'c', label: 'c' }], transitions: [
    { from: 'a', to: 'a', by: 'agent', when: 'x' }, { from: 'a', to: 'b', by: 'agent', when: 'x' }, { from: 'a', to: 'b', by: 'owner', when: 'x' },
    { from: 'b', to: 'a', by: 'owner', when: 'x' }, { from: 'b', to: 'a', by: 'ledger', when: 'x' }, { from: 'a', to: 'c', by: 'robot', when: 'x' },
    { from: 'c', to: 'a', by: 'agent', when: 'x' }, { from: 'c', to: 'c', by: 'agent', when: 'x' }, { from: 'b', to: 'c', by: 'agent', when: 'x' },
  ] };
  for (const m of [...FIXTURE.machines, loopy]) {
    const L = machine.layout(m);
    assert.equal(L.edges.length, m.transitions.length);
    assert.ok(L.width > 0 && L.height > 0 && Number.isInteger(L.width));
    for (const e of L.edges) {
      assert.doesNotMatch(e.d, /NaN|undefined|Infinity/, `${m.id} step ${e.n}`);
      assert.ok(e.bx > 0 && e.bx < L.width && e.by > 0 && e.by < L.height, `${m.id} step ${e.n}: its number is inside the picture`);
    }
    L.pills.forEach((p, i) => { if (i) assert.ok(p.x >= L.pills[i - 1].x + L.pills[i - 1].w + 40, `${m.id}: states do not touch`); });
    assert.ok(L.pills[L.pills.length - 1].x + L.pills[L.pills.length - 1].w < L.width);
    // No two numbers on the same spot, and no two arcs on one side at one height running over each other.
    const spots = L.edges.map((e) => `${e.bx},${e.by}`);
    assert.equal(new Set(spots).size, spots.length, `${m.id}: every step number has its own place`);
    for (const a of L.edges) {
      for (const b of L.edges) {
        if (a.n >= b.n || a.side === 'lane' || a.side !== b.side || a.level !== b.level) continue;
        const [a1, a2, b1, b2] = [Math.min(a.at.lo, a.at.hi), Math.max(a.at.lo, a.at.hi), Math.min(b.at.lo, b.at.hi), Math.max(b.at.lo, b.at.hi)];
        assert.ok(a2 < b1 || b2 < a1, `${m.id}: steps ${a.n} and ${b.n} share a height and do not overlap`);
      }
    }
  }
  const tones = machine.actorTones([loopy]);
  assert.deepEqual([...tones], [['agent', 'a'], ['owner', 'b'], ['ledger', 'c'], ['robot', 'd']]);
  // The generated data names four actors. The steps nobody asks for are the dashed ones, and the
  // owner in person keeps a line of their own.
  const real = { transitions: ['agent', 'service', 'owner', 'person'].map((by) => ({ from: 'a', to: 'b', by, when: 'x' })) };
  assert.deepEqual([...machine.actorTones([real])], [['agent', 'a'], ['service', 'c'], ['owner', 'b'], ['person', 'd']]);
});

// ── What the three pages share ─────────────────────────────────────────────────

const CSP = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/;
const block = (doc, name) => new RegExp(`<!-- shell:${name}:start -->\\n([\\s\\S]*?)\\n\\s*<!-- shell:${name}:end -->`).exec(doc)?.[1];
const hrefs = (fragment) => [...fragment.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((m) => new URL(m[1], `${SITE}/`).href);

test('every page carries the landing page\'s policy, and nothing inline', () => {
  const policy = CSP.exec(landing)?.[1];
  assert.ok(policy && policy.includes("script-src 'self'") && policy.includes("style-src 'self'"));
  for (const p of PAGES) {
    assert.equal(CSP.exec(html[p])?.[1], policy, `${p}: the same Content-Security-Policy as index.html`);
    assert.doesNotMatch(html[p], /<style\b/, `${p}: no inline stylesheet`);
    assert.doesNotMatch(html[p], /\sstyle="/, `${p}: no style attribute`);
    assert.doesNotMatch(html[p], /\son[a-z]+="/, `${p}: no inline handler`);
    const scripts = [...html[p].matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    assert.deepEqual(scripts.map((s) => [s[1].trim(), s[2]]), [[`type="module" src="/js/site/pages/${p}.js"`, '']], `${p}: one module, its own, and no inline script`);
    const sheets = [...html[p].matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(sheets, ['/css/site.css', '/css/pages.css'], `${p}: the landing stylesheet, then the pages one`);
    assert.equal(meta(html[p], 'ruche-version'), SITE_VERSION, `${p}: the same version meta`);
    assert.equal(meta(html[p], 'ruche-api-url'), API);
    assert.match(html[p], new RegExp(`<link rel="canonical" href="${SITE}/${p}/">`));
    for (const m of html[p].matchAll(/\b(?:src|href)="([^"]+)"/g)) {
      assert.match(m[1], /^(\/|#|https:\/\/)/, `${p}: ${m[1]} is root-absolute, a fragment or https`);
    }
    assert.ok(has(`js/site/pages/${p}.js`));
  }
  assert.match(SITE_VERSION, /^\d+\.\d+\.\d+$/);
});

test('every page has the same header and the landing page\'s footer links', () => {
  const landingFoot = /<nav class="foot__links"[^>]*>([\s\S]*?)<\/nav>/.exec(landing)?.[1];
  assert.ok(landingFoot, 'index.html has its footer links');
  const strip = (s) => s.replace(/ aria-current="page"/g, '');
  for (const p of PAGES) {
    const header = block(html[p], 'header');
    const footer = block(html[p], 'footer');
    assert.ok(header && footer, `${p}: shell markers`);
    assert.equal(strip(header), strip(block(html.status, 'header')), `${p}: the same header as the other pages`);
    assert.equal(footer, block(html.status, 'footer'), `${p}: the same footer as the other pages`);
    assert.deepEqual(hrefs(header).map((h) => h.replace(SITE, '')), ['/', '/#quests', '/#connect', '/protocol/', '/changelog/', '/status/', '/console.html']);
    assert.deepEqual([...header.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((m) => m[1]), [`/${p}/`], `${p}: the header marks this page and only this page`);
    const mine = new Set(hrefs(footer));
    for (const href of hrefs(landingFoot)) assert.ok(mine.has(href), `${p}: the footer links ${href}, as the landing page does`);
    for (const href of ['/changelog/', '/protocol/', '/status/'].map((x) => SITE + x)
      .concat('https://github.com/energon-a-secas/ruche-agent/issues/new', 'https://github.com/energon-a-secas/ruche-agent/security/policy')) {
      assert.ok(mine.has(href), `${p}: the footer links ${href}`);
    }
    assert.match(footer, new RegExp(`<a class="foot__version" href="/changelog/">v${SITE_VERSION.replace(/\./g, '\\.')}</a>`), `${p}: the version links to the changelog`);
  }
});

test('the new pages are shipped, mapped and linked', () => {
  const site = /^SITE = (.+)$/m.exec(read('Makefile'))[1].split(/\s+/);
  const sitemap = read('sitemap.xml');
  const notFound = read('404.html');
  for (const p of PAGES) {
    assert.ok(site.includes(p), `make dist copies ${p}/`);
    assert.ok(sitemap.includes(`<loc>${SITE}/${p}/</loc>`), `sitemap.xml lists /${p}/`);
    assert.ok(notFound.includes(`href="/${p}/"`), `404.html links /${p}/`);
  }
  assert.ok(sitemap.includes(`<loc>${SITE}/</loc>`));
  assert.equal((sitemap.match(/<loc>/g) || []).length, 4);
  assert.ok(site.includes('openapi.json'), 'make dist copies openapi.json when it is there');
  assert.match(read('Makefile'), /^SITE_OPTIONAL = openapi\.json$/m, 'and does not fail when it is not');
  for (const entry of site) if (entry !== 'openapi.json') assert.ok(has(entry), `${entry} in SITE exists`);
  const theme = /<meta name="theme-color" content="([^"]+)" media="\(prefers-color-scheme: dark\)">/.exec(landing)[1];
  const manifest = JSON.parse(read('site.webmanifest'));
  assert.equal(manifest.theme_color, theme, 'the manifest and the page agree on the theme colour');
  assert.equal(manifest.background_color, theme);
});

test('nothing this workstream wrote carries an em dash', () => {
  const files = ['CHANGELOG.md', 'SECURITY.md', 'Makefile', 'sitemap.xml', '_headers', '_redirects', 'robots.txt', 'llms.txt', '404.html', 'site.webmanifest',
    'css/pages.css', 'scripts/build-changelog.mjs', 'scripts/build-discovery.mjs', '.well-known/agents.json', '.well-known/agents.txt', '.well-known/security.txt',
    'tests/pages.test.mjs', 'tests/discovery.test.mjs', 'tests/fixtures/pages/page-dom.mjs', 'tests/fixtures/pages/protocol-data.js',
    ...PAGES.map((p) => `${p}/index.html`), ...['shell', 'machine', ...PAGES].map((m) => `js/site/pages/${m}.js`)];
  for (const f of files) assert.equal(read(f).includes('\u2014'), false, f);
  assert.ok(ROOT.href.endsWith('/'));
});
