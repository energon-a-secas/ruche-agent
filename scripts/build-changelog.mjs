#!/usr/bin/env node
// Writes changelog/index.html from CHANGELOG.md, so the page and the file cannot say different
// things. No dependencies. The file has a fixed shape (its own comment describes it) and this
// script stops on anything else instead of guessing.
//
//   node scripts/build-changelog.mjs          write the page
//   node scripts/build-changelog.mjs --check  exit 1 when the page is stale
//
// The page takes its Content-Security-Policy from index.html, and its header, footer and site
// version from status/index.html, so a change to either shows up here as a stale page.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROTOCOL } from '../cli/ruche-conformance.mjs';

const ROOT = new URL('../', import.meta.url);
const SITE = 'https://ruche.neorgon.org';
const SECTIONS = ['Added', 'Changed', 'Fixed', 'Breaking'];
// What a list item may be tied to: the ids /v1/health reports, plus the edge's remote MCP.
export const FEATURE_IDS = ['panal', 'verify', 'lending', 'export', 'erase', 'status', 'pulse', 'agentqueues', 'asks', 'mcp-remote'];
const NOTICE = 'Breaking changes and notice';
const NOTICE_ID = 'breaking-changes-and-notice';
// What the Shipped cell of the notice table says while a release that carries the change waits:
// the two words alone until the notice is live, then with the earliest day the change can ship.
const NOT_SHIPPED = 'Not shipped';
const WAITING = /^Not shipped(?:; earliest (\d{4}-\d{2}-\d{2}))?$/;
// How many days a breaking change is announced before it ships. One number, kept in one place:
// changes.noticeDays of PROTOCOL in cli/ruche-conformance.mjs. scripts/build-contract.mjs writes
// it into docs/PROTOCOL.md, and this script holds every dated row of the notice table to it.
export const NOTICE_DAYS = PROTOCOL.changes.noticeDays;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fail = (line, why) => { throw new Error(`CHANGELOG.md line ${line}: ${why}`); };
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// ── Parse ──────────────────────────────────────────────────────────────────────

/** CHANGELOG.md as data: { title, intro, upcoming, releases, notice }. Throws on an unknown shape. */
export function parse(md) {
  // Comments may span lines (the shape note). A feature comment at the end of a list item stays.
  const text = md.replace(/<!--(?! feature:)[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ''));
  const lines = text.split('\n');
  const doc = { title: '', intro: [], upcoming: null, releases: [], notice: null };
  let entry = null;      // the entry being read
  let section = null;    // its current Added, Changed, Fixed or Breaking list
  let para = [];
  let table = null;

  const flush = (n) => {
    if (para.length) {
      const p = para.join(' ');
      if (doc.notice) doc.notice.blocks.push({ type: 'p', md: p });
      else if (entry) {
        if (section) fail(n, 'a paragraph inside a list section; list items are one line each');
        entry.intro.push(p);
      } else doc.intro.push(p);
      para = [];
    }
    if (table) { doc.notice.blocks.push(table); table = null; }
  };

  lines.forEach((raw, i) => {
    const n = i + 1;
    const line = raw.trimEnd();
    if (!line.trim()) { flush(n); return; }

    if (line.startsWith('# ')) {
      if (doc.title) fail(n, 'a second title');
      doc.title = line.slice(2).trim();
      return;
    }
    if (line.startsWith('## ')) {
      flush(n);
      if (doc.notice) fail(n, `"${NOTICE}" has to be the last section`);
      const head = line.slice(3).trim();
      section = null;
      const up = /^(\d+\.\d+\.\d+) \(upcoming, not released\)$/.exec(head);
      const dated = /^(\d{4}-\d{2}-\d{2})(?: to (\d{4}-\d{2}-\d{2}))? (\S.*)$/.exec(head);
      if (head === NOTICE) {
        entry = null;
        doc.notice = { blocks: [] };
      } else if (up) {
        if (doc.upcoming || doc.releases.length) fail(n, 'the upcoming entry comes first, and there is one at most');
        entry = { kind: 'upcoming', version: up[1], intro: [], sections: [] };
        doc.upcoming = entry;
      } else if (dated) {
        const [, from, to, label] = dated;
        for (const d of [from, to]) if (d && Number.isNaN(Date.parse(`${d}T00:00:00Z`))) fail(n, `${d} is not a date`);
        if (to && to <= from) fail(n, 'a range runs from the earlier day to the later one');
        const prev = doc.releases[doc.releases.length - 1];
        if (prev && (to || from) > (prev.to || prev.from)) fail(n, 'entries run newest first');
        const colon = label.indexOf(': ');
        const scope = colon > 0 ? label.slice(0, colon) : '';
        entry = {
          kind: 'dated', from, to: to || null, label, scope,
          title: colon > 0 ? label.slice(colon + 2) : label,
          // A release of the whole product ("Ruche 0.3.0: ...") keeps its number, as it had while upcoming.
          version: /^Ruche (\d+\.\d+\.\d+)$/.exec(scope)?.[1] ?? null,
          intro: [], sections: [],
        };
        doc.releases.push(entry);
      } else fail(n, `an entry heading this script does not know: "${head}"`);
      return;
    }
    if (line.startsWith('### ')) {
      flush(n);
      const name = line.slice(4).trim();
      if (!entry) fail(n, 'a list section outside an entry');
      if (!SECTIONS.includes(name)) fail(n, `"${name}" is not one of ${SECTIONS.join(', ')}`);
      if (entry.sections.some((s) => s.name === name)) fail(n, `"${name}" twice in one entry`);
      section = { name, items: [] };
      entry.sections.push(section);
      return;
    }
    if (line.startsWith('- ')) {
      flush(n);
      if (!section) fail(n, 'a list item outside Added, Changed, Fixed or Breaking');
      const m = /^- (.*?)(?:\s*<!-- feature:([a-z-]+) -->)?$/.exec(line);
      if (m[2] && !FEATURE_IDS.includes(m[2])) fail(n, `"${m[2]}" is not a feature id`);
      if (/<!--/.test(m[1])) fail(n, 'a comment in the middle of a list item');
      section.items.push({ md: m[1], feature: m[2] || null });
      return;
    }
    if (line.startsWith('|')) {
      if (!doc.notice) fail(n, `a table outside "${NOTICE}"`);
      if (para.length) flush(n);
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      if (!table) {
        if (doc.notice.blocks.some((b) => b.type === 'table')) fail(n, 'a second table');
        table = { type: 'table', head: cells, rows: [], at: [], line: n };
      } else if (cells.every((c) => /^:?-+:?$/.test(c))) {
        if (table.rows.length || table.ruled) fail(n, 'a rule in the middle of the table');
        table.ruled = true;
      } else {
        if (!table.ruled) fail(n, 'the table needs its |---| rule under the heading row');
        if (cells.length !== table.head.length) fail(n, `${cells.length} cells in a table of ${table.head.length} columns`);
        table.rows.push(cells);
        table.at.push(n);
      }
      return;
    }
    if (/^\s/.test(raw) || /^[#>*+]|^\d+\. /.test(line)) fail(n, `a form this script does not read: "${line.slice(0, 40)}"`);
    if (table) flush(n);
    if (section && !doc.notice) fail(n, 'text after a list; list items are one line each');
    para.push(line.trim());
  });
  flush(lines.length);

  if (!doc.title) throw new Error('CHANGELOG.md has no title');
  for (const e of [doc.upcoming, ...doc.releases].filter(Boolean)) {
    if (!e.sections.length) throw new Error(`CHANGELOG.md: the entry "${e.label || e.version}" has no list`);
    for (const s of e.sections) if (!s.items.length) throw new Error(`CHANGELOG.md: "${s.name}" under "${e.label || e.version}" is empty`);
  }
  if (!doc.notice) throw new Error(`CHANGELOG.md needs its "${NOTICE}" section`);
  if (!doc.notice.blocks.some((b) => b.type === 'table')) throw new Error(`"${NOTICE}" needs its table`);
  if (doc.notice.blocks.filter((b) => b.type === 'p' && b.md.startsWith('The record: ')).length !== 1) {
    throw new Error(`"${NOTICE}" needs exactly one paragraph that starts with "The record: "`);
  }
  // The table and the entries change together. While a release is upcoming, each breaking change
  // it lists has a row that says "Not shipped". The day the site that carries the notice goes
  // live, the row gets that day under Announced and the earliest day the change can ship beside
  // "Not shipped"; the edit that dates the release puts the day it shipped there. Half of either
  // edit stops here, and so does a day that comes sooner than the notice period.
  const notice = doc.notice.blocks.find((b) => b.type === 'table');
  const shipped = notice.head.indexOf('Shipped');
  if (shipped < 0) throw new Error(`CHANGELOG.md line ${notice.line}: the table of "${NOTICE}" needs a column named Shipped`);
  const announced = notice.head.indexOf('Announced');
  if (announced < 0) throw new Error(`CHANGELOG.md line ${notice.line}: the table of "${NOTICE}" needs a column named Announced`);
  const isDay = (c) => /^\d{4}-\d{2}-\d{2}$/.test(c);
  // Date.parse reads 2027-02-30 as 2 March, so a day is real only when it comes back unchanged.
  const real = (n, d) => { if (Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || plusDays(d, 0) !== d) fail(n, `${d} is not a date`); };
  const short = (from, to) => `${Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)} days after it was announced on ${from}; docs/PROTOCOL.md publishes at least ${NOTICE_DAYS} (noticeDays in cli/ruche-conformance.mjs), which makes it ${plusDays(from, NOTICE_DAYS)} or later. To ship sooner, change noticeDays first and run node scripts/build-contract.mjs --write`;
  notice.rows.forEach((r, i) => {
    const n = notice.at[i];
    const said = isDay(r[announced]) ? r[announced] : null;
    const wait = WAITING.exec(r[shipped]);
    for (const d of [said, wait?.[1], isDay(r[shipped]) ? r[shipped] : null]) if (d) real(n, d);
    if (wait) {
      if (Boolean(wait[1]) !== Boolean(said)) fail(n, `a row that waits to ship carries both days or neither: under Announced the day the notice went live, and under Shipped "${NOT_SHIPPED}; earliest YYYY-MM-DD"`);
      if (said && wait[1] < plusDays(said, NOTICE_DAYS)) fail(n, `the earliest day this change can ship is given as ${wait[1]}, ${short(said, wait[1])}`);
    } else if (said) {
      if (!isDay(r[shipped])) fail(n, `a row with the day it was announced has, under Shipped, the day it shipped or "${NOT_SHIPPED}; earliest YYYY-MM-DD"`);
      if (r[shipped] < plusDays(said, NOTICE_DAYS)) fail(n, `this change shipped on ${r[shipped]}, ${short(said, r[shipped])}`);
    }
  });
  const waiting = notice.rows.filter((r) => WAITING.test(r[shipped])).length;
  const promised = doc.upcoming?.sections.find((s) => s.name === 'Breaking')?.items.length ?? 0;
  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (waiting && !doc.upcoming) {
    throw new Error(`CHANGELOG.md line ${notice.line}: ${count(waiting, 'row')} of the notice table marked "${NOT_SHIPPED}" and no entry is upcoming; when a release is dated, its rows get the day the notice went live and the day the change shipped`);
  }
  if (waiting !== promised) {
    throw new Error(`CHANGELOG.md line ${notice.line}: the upcoming entry lists ${count(promised, 'breaking change')} and the notice table marks ${count(waiting, 'row')} "${NOT_SHIPPED}"; each change needs a row of its own`);
  }
  return doc;
}

// ── Render ─────────────────────────────────────────────────────────────────────

/** Links may point at this site, at an https page, or at a place on this page. */
function href(url) {
  if (url.startsWith(`${SITE}/`)) return url.slice(SITE.length);
  if (/^#[a-z0-9-]+$/.test(url) || /^https:\/\/[^\s"<>]+$/.test(url)) return url;
  throw new Error(`CHANGELOG.md links to "${url}": only https links and #anchors are read`);
}

/** The inline forms the file may use: `code`, **bold**, [text](link). Everything else is text. */
export function inline(md) {
  const re = /`([^`]+)`|\*\*([^*]+(?:\*(?!\*)[^*]*)*)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let out = '';
  let last = 0;
  for (let m = re.exec(md); m; m = re.exec(md)) {
    out += esc(md.slice(last, m.index));
    if (m[1] !== undefined) out += `<code>${esc(m[1])}</code>`;
    else if (m[2] !== undefined) out += `<strong>${inline(m[2])}</strong>`;
    else out += `<a href="${esc(href(m[4]))}">${inline(m[3])}</a>`;
    last = re.lastIndex;
  }
  return out + esc(md.slice(last));
}

const day = (iso) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const time = (iso) => `<time datetime="${iso}">${day(iso)}</time>`;
function when(e) {
  if (!e.to) return `<time datetime="${e.from}">${day(e.from)}</time>`;
  const sameMonth = e.from.slice(0, 7) === e.to.slice(0, 7);
  const first = sameMonth ? String(Number(e.from.slice(8))) : day(e.from);
  return `<time datetime="${e.from}">${first}</time> to <time datetime="${e.to}">${day(e.to)}</time>`;
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48).replace(/-$/, '');
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// A line tied to a feature carries its label in the HTML, the careful one, as the landing page
// does. The page's script changes what the label says when the deployment lists the feature and
// adds nothing, so labelling moves no text under a reader who followed a link further down.
const NEXT_LABEL = ' <span class="feature-badge feature-badge--next">Next release</span>';

function groups(e, pad) {
  return e.sections.map((s) => {
    const kind = s.name.toLowerCase();
    const items = s.items.map((it) => `${pad}    <li${it.feature ? ` data-feature="${it.feature}"` : ''}>${inline(it.md)}${it.feature ? NEXT_LABEL : ''}</li>`).join('\n');
    return `${pad}<div class="cl-group" data-kind="${kind}">
${pad}  <h4 class="cl-tag cl-tag--${kind}">${s.name}</h4>
${pad}  <ul class="cl-list">
${items}
${pad}  </ul>
${pad}</div>`;
  }).join('\n');
}

function upcomingHTML(e) {
  const intro = e.intro.map((p) => `            <p class="cl-entry__intro">${inline(p)}</p>`).join('\n');
  return `        <article class="cl-entry cl-entry--upcoming" id="v${e.version}" data-version="${e.version}" data-breaking="${e.sections.some((s) => s.name === 'Breaking')}">
          <header class="cl-entry__meta">
            <p class="cl-entry__when">${e.version}</p>
            <p class="cl-entry__state" id="releaseState">Upcoming, not released</p>
          </header>
          <div class="cl-entry__body">
            <h3>Ruche ${e.version}</h3>
${intro}
${groups(e, '            ')}
          </div>
        </article>`;
}

function releaseHTML(e, ids) {
  // A release of the whole product answers to the anchor its upcoming entry had (#v0.3.0), so a
  // link made during the notice period still lands on it once the entry is dated.
  let id = e.version ? `v${e.version}` : `r${e.from}-${slug(e.label)}`;
  while (ids.has(id)) id += '-2';
  ids.add(id);
  const breaking = e.sections.some((s) => s.name === 'Breaking');
  const intro = e.intro.map((p) => `            <p class="cl-entry__intro">${inline(p)}</p>`).join('\n');
  return `        <article class="cl-entry" id="${id}" data-breaking="${breaking}">
          <header class="cl-entry__meta">
            <p class="cl-entry__when">${when(e)}</p>${e.scope ? `
            <p class="cl-entry__scope">${esc(e.scope)}</p>` : ''}${breaking ? `
            <p class="cl-flag">Breaking</p>` : ''}
          </header>
          <div class="cl-entry__body">
            <h3><a class="cl-anchor" href="#${id}">${inline(upper(e.title))}</a></h3>${intro ? `\n${intro}` : ''}
${groups(e, '            ')}
          </div>
        </article>`;
}

function noticeHTML(notice) {
  return notice.blocks.map((b) => {
    if (b.type === 'p') {
      if (b.md.startsWith('The record: ')) {
        return `        <p class="cl-record"><strong>The record.</strong> ${inline(upper(b.md.slice('The record: '.length)))}</p>`;
      }
      return `        <p class="pg-text">${inline(b.md)}</p>`;
    }
    const head = b.head.map((h) => `<th scope="col">${inline(h)}</th>`).join('');
    const rows = b.rows.map((r) => {
      const cells = r.map((c, i) => {
        const iso = /^\d{4}-\d{2}-\d{2}$/.test(c);
        const wait = WAITING.exec(c);
        // One element for the words and the day: on a narrow screen the cell is a flex row under
        // its label, and a loose text beside a <time> would be set apart as two columns.
        const body = iso ? time(c) : wait?.[1] ? `<span>${NOT_SHIPPED}; earliest ${time(wait[1])}</span>` : inline(c);
        const tone = c === 'Not announced' ? ' class="cl-cell--bad"' : wait ? ' class="cl-cell--muted"' : '';
        return i === 0 ? `<th scope="row">${body}</th>` : `<td data-label="${esc(b.head[i])}"${tone}>${body}</td>`;
      }).join('');
      return `              <tr>${cells}</tr>`;
    }).join('\n');
    return `        <div class="table-wrap">
          <table class="pg-table pg-table--cards cl-notice">
            <thead><tr>${head}</tr></thead>
            <tbody>
${rows}
            </tbody>
          </table>
        </div>`;
  }).join('\n');
}

const between = (html, name, file) => {
  const m = new RegExp(`<!-- shell:${name}:start -->\\n([\\s\\S]*?)\\n\\s*<!-- shell:${name}:end -->`).exec(html);
  if (!m) throw new Error(`${file} has no shell:${name} markers`);
  return m[1];
};

/** The whole page. `landing` is index.html (for the policy) and `shell` is status/index.html. */
export function render(md, { landing, shell }) {
  const doc = parse(md);
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(landing)?.[1];
  if (!csp) throw new Error('index.html has no Content-Security-Policy meta');
  const version = /<meta name="ruche-version" content="([^"]+)">/.exec(shell)?.[1];
  if (!version) throw new Error('status/index.html has no ruche-version meta');
  // Same header on every sub-page; only the link that says "you are here" moves.
  const header = between(shell, 'header', 'status/index.html')
    .replace(/ aria-current="page"/g, '')
    .replace('<a href="/changelog/">', '<a href="/changelog/" aria-current="page">');
  const footer = between(shell, 'footer', 'status/index.html');
  const [lead, ...notes] = doc.intro;
  const ids = new Set();
  // Not "announced before they ship": the page's own table records five that were not.
  const description = 'Every release of the Ruche service, client and site, newest first, with a record of each breaking change and whether it was announced before it shipped.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <!-- Generated from CHANGELOG.md by scripts/build-changelog.mjs. Edit that file, then run the script. -->
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Changelog | Ruche</title>
  <meta name="description" content="${description}">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="manifest" href="/site.webmanifest">
  <link rel="canonical" href="${SITE}/changelog/">
  <meta name="theme-color" content="#0d0b08" media="(prefers-color-scheme: dark)">
  <meta name="theme-color" content="#fbf7f0" media="(prefers-color-scheme: light)">
  <meta name="color-scheme" content="dark light">
  <meta property="og:title" content="Changelog | Ruche">
  <meta property="og:description" content="${description}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${SITE}/changelog/">
  <meta property="og:site_name" content="Ruche">
  <meta name="twitter:card" content="summary">
  <meta name="robots" content="index, follow">
  <meta name="ruche-api-url" content="https://api.ruche.neorgon.org">
  <meta name="ruche-version" content="${version}">
  <link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt">
  <link rel="stylesheet" href="/css/site.css">
  <link rel="stylesheet" href="/css/pages.css">
</head>
<body class="pg">
  <a class="skip" href="#main">Skip to content</a>

  <!-- shell:header:start -->
${header}
  <!-- shell:header:end -->

  <main id="main" tabindex="-1">
    <header class="pg-head">
      <div class="wrap">
        <p class="kicker">Changelog</p>
        <h1>What changed, and when</h1>
        <p class="pg-lead">${inline(lead || '')}</p>
${notes.map((p) => `        <p class="pg-note">${inline(p)}</p>`).join('\n')}
        <nav class="pg-toc" aria-label="On this page">
${doc.upcoming ? '          <a href="#upcoming">Upcoming</a>\n' : ''}          <a href="#${NOTICE_ID}">${NOTICE}</a>
          <a href="#releases">Releases</a>
        </nav>
      </div>
    </header>
${doc.upcoming ? `
    <section class="pg-section" id="upcoming" aria-labelledby="upcomingTitle" tabindex="-1">
      <div class="wrap">
        <div class="pg-section__head">
          <p class="kicker">Next</p>
          <h2 id="upcomingTitle">Upcoming</h2>
        </div>
${upcomingHTML(doc.upcoming)}
      </div>
    </section>
` : ''}
    <section class="pg-section pg-section--alt" id="${NOTICE_ID}" aria-labelledby="noticeTitle" tabindex="-1">
      <div class="wrap">
        <div class="pg-section__head">
          <p class="kicker">Thirty days</p>
          <h2 id="noticeTitle">${NOTICE}</h2>
        </div>
${noticeHTML(doc.notice)}
      </div>
    </section>

    <section class="pg-section" id="releases" aria-labelledby="releasesTitle" tabindex="-1">
      <div class="wrap">
        <div class="pg-section__head pg-section__head--row">
          <div>
            <p class="kicker">History</p>
            <h2 id="releasesTitle">Releases</h2>
          </div>
          <button type="button" class="chip" id="onlyBreaking" aria-pressed="false" hidden>Breaking only</button>
        </div>
        <p class="status" id="releaseCount" role="status" aria-live="polite"></p>
        <div class="cl-entries" id="releaseList">
${doc.releases.map((e) => releaseHTML(e, ids)).join('\n')}
        </div>
        <p class="pg-note">The same record as a file: <a href="https://github.com/energon-a-secas/ruche-agent/blob/main/CHANGELOG.md">CHANGELOG.md</a> in the client repository.</p>
      </div>
    </section>
  </main>

  <!-- shell:footer:start -->
${footer}
  <!-- shell:footer:end -->

  <div id="app-toast" class="toast" role="status" aria-live="polite" aria-atomic="true"></div>
  <script type="module" src="/js/site/pages/changelog.js"></script>
</body>
</html>
`;
}

// ── Command line ───────────────────────────────────────────────────────────────

const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

/** The page as it should be on disk right now. */
export function build() {
  return render(read('CHANGELOG.md'), { landing: read('index.html'), shell: read('status/index.html') });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = new URL('changelog/index.html', ROOT);
  const html = build();
  if (process.argv.includes('--check')) {
    let current = '';
    try { current = readFileSync(out, 'utf8'); } catch { /* missing counts as stale */ }
    if (current !== html) {
      console.error('changelog/index.html is stale: run node scripts/build-changelog.mjs');
      process.exit(1);
    }
    console.log('changelog/index.html is fresh');
  } else {
    mkdirSync(new URL('changelog/', ROOT), { recursive: true });
    writeFileSync(out, html);
    console.log('changelog/index.html written');
  }
}
