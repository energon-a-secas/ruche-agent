// The status page: a health check anyone can run. Every line it shows is the answer to one
// keyless GET sent from this browser, and the page prints the curl line next to it. Something a
// deployment does not serve yet is said to be "not served by this deployment yet", which is a
// different thing from failing.
import { $, el, copyText, showToast } from '../../utils.js';
import { API, SITE_VERSION, FEATURES, NOT_SERVED, ask, summarise, publish, compareVersions, seconds, holdAnchor } from './shell.js';

const NOT_YET = `${NOT_SERVED.charAt(0).toUpperCase()}${NOT_SERVED.slice(1)}`;
const num = (v) => (Number.isFinite(v) ? String(v) : 'not sent');
const tidy = (s, max = 40) => String(s).replace(/[^\w ./:+-]/g, '').slice(0, max);

// This site's own discovery files. `read` turns a body into a short detail, { warn } when the
// file is there but needs a look, or null when it is not the file this page expects.
const DOCS = [
  { id: 'llms', path: '/llms.txt', as: 'text',
    read: (t) => (/^# Ruche\b/.test(t) ? `${(t.match(/\]\(https:/g) || []).length} links` : null) },
  { id: 'agents-json', path: '/.well-known/agents.json', as: 'json',
    read: (b) => (Array.isArray(b.capabilities)
      ? `${b.capabilities.length} capabilities${typeof b.generatedAt === 'string' ? `, generated ${tidy(b.generatedAt, 10)}` : ''}`
      : null) },
  { id: 'agents-txt', path: '/.well-known/agents.txt', as: 'text',
    read: (t) => { const n = (t.match(/^Capability: /gm) || []).length; return n ? `${n} capabilities` : null; } },
  { id: 'security', path: '/.well-known/security.txt', as: 'text',
    read: (t) => {
      const m = /^Expires: (\S+)\s*$/m.exec(t);
      const at = m ? Date.parse(m[1]) : NaN;
      if (!/^Contact: \S+/m.test(t) || Number.isNaN(at)) return null;
      const day = new Date(at).toISOString().slice(0, 10);
      return at > Date.now() ? `expires ${day}` : { warn: `expired on ${day}` };
    } },
  { id: 'openapi', path: '/openapi.json', as: 'json',
    read: (b) => (typeof b.openapi === 'string' && b.paths && typeof b.paths === 'object'
      ? `OpenAPI ${tidy(b.openapi, 8)}, ${Object.keys(b.paths).length} paths`
      : null) },
];

function card(id, tone, stateId, text) {
  $(id).dataset.tone = tone;
  $(stateId).textContent = text;
  return tone;
}
const put = (id, text) => { $(id).textContent = text; };
/** What to say when a request got no usable answer. */
const trouble = (r, who) => (r.state === 'offline' ? `${who} ${r.message}` : `${who} ${r.message || 'gave an answer this page cannot read'}`);

function showHealth(r, d) {
  if (!d.reachable) {
    for (const id of ['healthVersion', 'healthProtocol', 'healthMs']) put(id, 'no answer');
    const text = r.state === 'ok' ? 'The API answered, but not as a Ruche ledger' : trouble(r, 'The API');
    return card('cardHealth', 'bad', 'healthState', text);
  }
  put('healthVersion', d.version || 'not a version this page can read');
  put('healthProtocol', d.protocol || 'not reported by this deployment yet');
  put('healthMs', `${r.ms} ms`);
  const cmp = compareVersions(d.version, SITE_VERSION);
  put('healthNote', cmp === 0 ? `This site and the ledger agree on ${d.version}.`
    : cmp === -1 ? `This site describes ${SITE_VERSION}; the ledger runs ${d.version}. Whatever the ledger does not serve yet is labelled Next release.`
      : cmp === 1 ? `The ledger runs ${d.version}, newer than what this site describes (${SITE_VERSION}).`
        : 'A healthy answer is JSON with "ok":true and "service":"ruche".');
  // Ids outside the set this page knows are shown as sent, so a newer deployment hides nothing.
  const sent = Array.isArray(r.body.features) ? r.body.features : [];
  const extra = sent.filter((f) => typeof f === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(f) && !FEATURES.includes(f));
  $('featureExtra').hidden = !extra.length;
  put('featureExtra', extra.length ? `It also lists: ${extra.join(', ')}. This page does not know ${extra.length === 1 ? 'that id' : 'those ids'}.` : '');
  return card('cardHealth', 'ok', 'healthState', 'Up');
}

function showJobs(r) {
  const body = $('jobsRows');
  const rows = new Map([...body.querySelectorAll('tr')].map((tr) => [tr.dataset.check, tr]));
  const cellOf = (tr) => tr.children[tr.children.length - 1];
  const all = (text, tone) => { for (const tr of rows.values()) { cellOf(tr).textContent = text; cellOf(tr).dataset.tone = tone; } };
  if (r.state === 'absent') { all(NOT_YET, 'next'); return card('cardJobs', 'next', 'jobsState', NOT_YET); }
  if (r.state !== 'ok') { all('No answer', 'idle'); return card('cardJobs', 'bad', 'jobsState', trouble(r, 'The status route')); }
  const checks = Array.isArray(r.body.checks) ? r.body.checks.filter((c) => c && typeof c.id === 'string') : [];
  all('Not reported', 'idle');
  let failing = 0;
  for (const c of checks) {
    const id = tidy(c.id, 32);
    let tr = rows.get(id);
    if (!tr) {
      tr = el('tr', { dataset: { check: id } },
        el('th', { scope: 'row' }, el('code', { text: id })),
        el('td', { 'data-label': 'What it watches', text: 'A check this page has no words for' }),
        el('td', { 'data-label': 'State', class: 'st-cell' }));
      body.append(tr);
      rows.set(id, tr);
    }
    if (c.ok !== true) failing++;
    const lag = Number.isFinite(c.lagSeconds) ? `, lag ${seconds(c.lagSeconds)}` : '';
    cellOf(tr).textContent = `${c.ok === true ? 'Ok' : 'Failing'}${lag}`;
    cellOf(tr).dataset.tone = c.ok === true ? 'ok' : 'bad';
  }
  if (r.body.status === 'ok' && !failing) return card('cardJobs', 'ok', 'jobsState', checks.length === 1 ? 'The one check passes' : `All ${checks.length} checks pass`);
  return card('cardJobs', 'warn', 'jobsState', failing ? `Degraded: ${failing} of ${checks.length} failing` : 'Degraded');
}

function showNow(r) {
  const counts = ['nowOpen', 'nowQueues', 'nowProtected'];
  const pulse = ['pulseWorking', 'pulseClaims', 'pulseFindings', 'pulseAccepted'];
  if (r.state !== 'ok') {
    const word = r.state === 'absent' ? NOT_SERVED : 'no answer';
    for (const id of [...counts, ...pulse]) put(id, word);
    return r.state === 'absent' ? card('cardNow', 'next', 'nowState', NOT_YET) : card('cardNow', 'bad', 'nowState', trouble(r, 'The counts route'));
  }
  const b = r.body;
  put('nowOpen', num(b.listed?.openItems));
  put('nowQueues', num(b.listed?.queues));
  put('nowProtected', num(b.protected?.queues));
  const p = b.pulse && typeof b.pulse === 'object' ? b.pulse : null;
  put('pulseWorking', p ? num(p.working) : NOT_SERVED);
  put('pulseClaims', p ? num(p.claims24h) : NOT_SERVED);
  put('pulseFindings', p ? num(p.findings24h) : NOT_SERVED);
  put('pulseAccepted', p ? num(p.accepted7d) : NOT_SERVED);
  $('pulseNumbers').dataset.served = String(Boolean(p));
  return card('cardNow', 'ok', 'nowState', p ? 'Counts and pulse served' : 'Counts served');
}

function showMcp(r, d) {
  const all = (text) => { for (const id of ['mcpUrl', 'mcpVersions', 'mcpEdge']) put(id, text); };
  if (r.state === 'absent') { all(NOT_SERVED); return card('cardMcp', 'next', 'mcpState', NOT_YET); }
  if (r.state !== 'ok') { all('no answer'); return card('cardMcp', 'bad', 'mcpState', trouble(r, 'The edge')); }
  if (!d.features.includes('mcp-remote')) {
    all('not in the answer');
    return card('cardMcp', 'warn', 'mcpState', 'The edge answered, but without the pointer this page reads');
  }
  const b = r.body;
  $('mcpUrl').replaceChildren(el('code', { text: tidy(b.mcp, 120) }));
  const versions = Array.isArray(b.protocolVersions) ? b.protocolVersions.filter((v) => typeof v === 'string').slice(0, 8).map((v) => tidy(v, 16)) : [];
  put('mcpVersions', versions.length ? versions.join(', ') : 'not sent');
  put('mcpEdge', typeof b.version === 'string' ? tidy(b.version, 16) : 'not sent');
  return card('cardMcp', 'ok', 'mcpState', 'Served');
}

function showDocs(results) {
  const rows = new Map([...$('docsList').querySelectorAll('li')].map((li) => [li.dataset.doc, li]));
  const seen = {};
  let served = 0;
  let trouble_ = 0;
  DOCS.forEach((doc, i) => {
    const r = results[i];
    const li = rows.get(doc.id);
    const cell = li.children[li.children.length - 1];
    let tone = 'ok';
    let text;
    if (r.state === 'absent') { tone = 'next'; text = NOT_YET; }
    else if (r.state !== 'ok') { tone = 'bad'; text = r.state === 'offline' ? 'No answer' : `Answered HTTP ${r.status}`; }
    else {
      const detail = doc.read(r.body);
      if (detail === null) { tone = 'warn'; text = 'Served, but not in the shape this page reads'; }
      else if (typeof detail === 'object') { tone = 'warn'; text = `Served, ${detail.warn}`; }
      else { text = `Served, ${detail}`; seen[doc.id] = detail; }
    }
    if (tone === 'ok') served++;
    if (tone === 'warn' || tone === 'bad') trouble_++;
    cell.textContent = text;
    cell.dataset.tone = tone;
  });
  // The two capability files are generated together, so their counts must match.
  const a = /^(\d+) capabilities/.exec(seen['agents-json'] || '');
  const b = /^(\d+) capabilities/.exec(seen['agents-txt'] || '');
  if (a && b && a[1] !== b[1]) {
    const li = rows.get('agents-txt');
    const cell = li.children[li.children.length - 1];
    cell.textContent = `Served, ${b[1]} capabilities, but agents.json lists ${a[1]}`;
    cell.dataset.tone = 'warn';
    served--;
    trouble_++;
  }
  const tone = trouble_ ? 'warn' : served ? 'ok' : 'next';
  return card('cardDocs', tone, 'docsState', `${served} of ${DOCS.length} served${trouble_ ? `, ${trouble_} to look at` : ''}`);
}

function showVerdict(health, d, tones) {
  const v = $('verdict');
  const at = new Date().toLocaleTimeString('en', { hour12: false });
  const stamp = `Checked at ${at}, from this browser.`;
  if (!d.reachable) {
    v.dataset.tone = 'bad';
    put('verdictLine', health.state === 'offline' ? 'The API could not be reached from this browser.' : 'The API answered, but not as a healthy Ruche ledger.');
    put('verdictSub', `If other sites load, a network filter may be blocking ${API.replace('https://', '')}. The curl lines below ask from your own machine. ${stamp}`);
    return;
  }
  const failing = tones.filter((t) => t === 'warn' || t === 'bad').length;
  const absent = tones.filter((t) => t === 'next').length;
  v.dataset.tone = failing ? 'warn' : 'ok';
  put('verdictLine', failing
    ? `The ledger is up. ${failing} ${failing === 1 ? 'check needs' : 'checks need'} a look.`
    : 'The ledger is up, and everything it serves checks out.');
  const running = `Ruche ${d.version || 'of an unreadable version'}${d.protocol ? `, protocol ${d.protocol}` : ''}.`;
  put('verdictSub', `${running} ${absent ? `${absent} ${absent === 1 ? 'part is' : 'parts are'} ${NOT_SERVED}. ` : ''}${stamp}`);
}

let running = null;

/** Ask everything once and redraw. Calls made while one is running share its answer. */
export function run() {
  running ??= (async () => {
    const v = $('verdict');
    const again = $('recheck');
    // Busy, not disabled: a browser takes keyboard focus away from a button that becomes
    // disabled and leaves the person who pressed it on the page body.
    again.setAttribute('aria-disabled', 'true');
    v.dataset.tone = 'busy';
    put('verdictLine', 'Checking.');
    put('verdictSub', 'Asking the deployment from this browser.');
    try {
      const [health, edge, status, stats, ...docs] = await Promise.all([
        ask(`${API}/v1/health`),
        ask(`${API}/`),
        ask(`${API}/v1/public/status`),
        ask(`${API}/v1/public/stats`),
        ...DOCS.map((doc) => ask(doc.path, { as: doc.as, site: true })),
      ]);
      const detail = publish(summarise(health, edge));
      const tones = [showHealth(health, detail)];
      if (detail.reachable) tones.push(showJobs(status), showNow(stats), showMcp(edge, detail));
      else { showJobs(status); showNow(stats); showMcp(edge, detail); }
      tones.push(showDocs(docs));
      showVerdict(health, detail, tones);
      return detail;
    } finally {
      again.removeAttribute('aria-disabled');
      again.hidden = false;
      running = null;
    }
  })();
  return running;
}

/** Wire the page and run the first check. */
export function start() {
  // The cards grow when their answers arrive: a reader sent to one of them stays on it.
  const anchor = holdAnchor();
  for (const b of document.querySelectorAll('[data-copy]')) b.hidden = false;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const ok = await copyText($(b.dataset.copy).textContent);
    showToast(ok ? 'Copied' : 'Copy failed; select the text instead');
  });
  const again = $('recheck');
  again.addEventListener('click', () => { if (again.getAttribute('aria-disabled') !== 'true') run(); });
  return run().finally(anchor.release);
}

if ($('verdict')) start();
