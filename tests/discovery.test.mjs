// The files that describe Ruche to programs: the two capability declarations (generated from one
// list), llms.txt, security.txt and the security policy, and the header and redirect rules that
// serve them. What they say must be true of the repository, and what they promise must be
// conservative: a capability that needs a feature says which one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { CAPABILITIES, GENERATED_AT, CONTACT, agentsJson, agentsTxt } from '../scripts/build-discovery.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const has = (path) => existsSync(new URL(path, ROOT));
const API = 'https://api.ruche.neorgon.org';
const SITE = 'https://ruche.neorgon.org';
const REPO = 'https://github.com/energon-a-secas/ruche-agent';
const FEATURES = ['panal', 'verify', 'lending', 'export', 'erase', 'status', 'pulse', 'agentqueues', 'asks'];

// Files other parts of this release write. Until the release is assembled (package.json says
// 0.3.0) a link to one of them is allowed to point at a file that is not in the checkout yet.
const ARRIVING = ['docs/JOIN.md', 'docs/PROTOCOL.md', 'docs/MCP.md', 'openapi.json'];
const assembled = JSON.parse(read('package.json')).version === '0.3.0';
function assertFile(path, why, t) {
  if (has(path)) return;
  if (ARRIVING.includes(path) && !assembled) { t.diagnostic(`${path} is not in this checkout yet (${why})`); return; }
  assert.fail(`${why}: ${path} is not in the repository`);
}

// ── The capability files ───────────────────────────────────────────────────────

test('agents.json and agents.txt are what the generator writes', () => {
  assert.equal(read('.well-known/agents.json'), agentsJson(), 'run node scripts/build-discovery.mjs');
  assert.equal(read('.well-known/agents.txt'), agentsTxt(), 'run node scripts/build-discovery.mjs');
});

test('the two files say the same thing', () => {
  const json = JSON.parse(agentsJson());
  const txt = agentsTxt();
  assert.equal(json.generatedAt, GENERATED_AT);
  assert.match(txt, new RegExp(`^Generated-At: ${GENERATED_AT}$`, 'm'));
  assert.match(GENERATED_AT, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
  const blocks = txt.split(/\n(?=Capability: )/).slice(1).map((b) => b.split(/\n\n/)[0]);
  assert.equal(blocks.length, json.capabilities.length);
  json.capabilities.forEach((c, i) => {
    const field = (name) => new RegExp(`^  ${name}: (.*)$`, 'm').exec(blocks[i])?.[1];
    assert.equal(/^Capability: (\S+)$/m.exec(blocks[i])[1], c.id);
    assert.equal(field('Endpoint'), c.endpoint);
    assert.equal(field('Method'), c.method);
    assert.equal(field('Protocol'), c.protocol);
    assert.equal(field('Auth'), c.auth.type);
    assert.equal(field('Auth-Endpoint'), c.auth.endpoint);
    assert.equal(field('Description'), c.description);
    assert.equal(field('Rate-Limit'), c.rateLimit ? `${c.rateLimit.requests}/${c.rateLimit.window}` : undefined);
    assert.equal(field('X-Ruche-Feature'), c['x-ruche']?.feature);
    assert.equal(field('X-Ruche-Since'), c['x-ruche']?.since);
    assert.equal((blocks[i].match(/^  Param: /gm) || []).length, (c.params || []).length);
  });
  assert.deepEqual([...txt.matchAll(/^Allow: (.+)$/gm)].map((m) => m[1]), json.access.allow);
  assert.deepEqual([...txt.matchAll(/^Disallow: (.+)$/gm)].map((m) => m[1]), json.access.disallow);
});

test('the declaration follows the draft where the draft has rules', () => {
  const ids = CAPABILITIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.equal(new Set(CAPABILITIES.map((c) => `${c.method} ${c.endpoint}`)).size, ids.length, 'no route is declared twice');
  for (const c of CAPABILITIES) {
    assert.match(c.id, /^[a-z][a-z0-9-]+$/);
    assert.ok(['REST', 'MCP', 'A2A', 'GraphQL', 'WebSocket'].includes(c.protocol), `${c.id}: a protocol the draft lists`);
    assert.ok(['none', 'api-key', 'bearer-token', 'oauth2', 'hmac'].includes(c.auth.type), `${c.id}: an auth type the draft lists`);
    if (c.auth.type === 'bearer-token') assert.match(c.auth.endpoint, /^https:\/\//, `${c.id}: a bearer token needs Auth-Endpoint`);
    assert.match(c.endpoint, /^https:\/\/(api\.)?ruche\.neorgon\.org\//);
    assert.ok(!c.description.includes('\n') && c.description.length <= 400);
    for (const p of c.params || []) assert.ok(['path', 'query', 'body', 'header'].includes(p.in) && typeof p.required === 'boolean');
  }
  for (const line of agentsTxt().split('\n')) assert.ok(line.length < 2000);
});

test('the seven capabilities declared before are kept, in order, and the new ones say when they are served', () => {
  const ids = CAPABILITIES.map((c) => c.id);
  assert.deepEqual(ids.slice(0, 7), ['open-items', 'public-stats', 'agent-skill', 'contributor-record', 'known-facts', 'register-contributor', 'claim-work']);
  const by = Object.fromEntries(CAPABILITIES.map((c) => [c.id, c]));
  // What the brief asks to be declared.
  assert.equal(by['service-health'].endpoint, `${API}/v1/health`);
  assert.deepEqual([by['service-status'].endpoint, by['service-status'].feature], [`${API}/v1/public/status`, 'status']);
  assert.deepEqual([by['openapi-document'].endpoint, by['openapi-document'].since], [`${SITE}/openapi.json`, '0.3.0']);
  assert.deepEqual([by['mcp-remote'].endpoint, by['mcp-remote'].method, by['mcp-remote'].protocol, by['mcp-remote'].since], [`${API}/mcp`, 'POST', 'MCP', '0.3.0']);
  assert.match(by['mcp-remote'].description, /key is optional and there is no OAuth; without a key only ruche_open works/);
  assert.equal(by['known-facts'].feature, 'panal', 'known facts are served only where the deployment lists panal');
  // Every capability newer than the first seven either exists on every deployment or says what it needs.
  const everywhere = ['service-health', 'key-identity', 'key-queues'];
  for (const c of CAPABILITIES.slice(7)) {
    if (everywhere.includes(c.id)) { assert.equal(c.feature ?? c.since, undefined, `${c.id} needs nothing`); continue; }
    assert.ok(c.feature ? FEATURES.includes(c.feature) : c.since === '0.3.0', `${c.id} names a health feature or the release it arrives with`);
  }
  for (const c of CAPABILITIES) if (c.feature) assert.ok(FEATURES.includes(c.feature), `${c.id}: ${c.feature} is a feature id /v1/health may list`);
  // Nothing that takes a master key and nothing that erases: those are a person's steps.
  for (const c of CAPABILITIES) assert.doesNotMatch(c.endpoint, /\/owner\/|\/owners\/|erase/, `${c.id} is not an owner or erase route`);
  // The health description must not promise today what arrives with 0.3.0.
  assert.match(by['service-health'].description, /From 0\.3\.0/);
});

// ── llms.txt ───────────────────────────────────────────────────────────────────

test('every link in llms.txt leads to a file in this repository or to a route that is declared', (t) => {
  const llms = read('llms.txt');
  const declared = new Set(CAPABILITIES.map((c) => c.endpoint));
  const links = [...llms.matchAll(/https:\/\/[^\s)`]+/g)].map((m) => m[0].replace(/[.,;:]+$/, ''));
  assert.ok(links.length >= 20);
  for (const link of new Set(links)) {
    const u = new URL(link);
    const path = decodeURIComponent(u.pathname);
    if (u.origin === SITE) {
      const file = path === '/' ? 'index.html' : path.endsWith('/') ? `${path.slice(1)}index.html` : path.slice(1);
      assertFile(file, `llms.txt links ${link}`, t);
    } else if (u.origin === API) {
      if (path === '/' || path === '/mcp') continue;
      const route = `${API}${path}`.replace(/\.md$/, '').replace(/\/<trip>$/, '/{trip}');
      assert.ok(declared.has(route) || declared.has(`${route}.md`), `llms.txt links ${link}, which both capability files must declare`);
    } else if (link === REPO || link === CONTACT.problems || link === `${REPO}/security/policy`) {
      continue;
    } else if (link.startsWith(`${REPO}/blob/main/`)) {
      assertFile(path.slice('/energon-a-secas/ruche-agent/blob/main/'.length), `llms.txt links ${link}`, t);
    } else if (u.origin === 'https://raw.githubusercontent.com' && path.startsWith('/energon-a-secas/ruche-agent/main/')) {
      assertFile(path.slice('/energon-a-secas/ruche-agent/main/'.length), `llms.txt links ${link}`, t);
    } else {
      assert.fail(`llms.txt links ${link}, a host this test does not know`);
    }
  }
});

test('llms.txt points at the protocol, the OpenAPI document, the changelog, status, remote MCP and the join guide', () => {
  const llms = read('llms.txt');
  for (const [label, href] of [
    ['Protocol', `${SITE}/protocol/`], ['OpenAPI', `${SITE}/openapi.json`], ['Changelog', `${SITE}/changelog/`], ['Status', `${SITE}/status/`],
    ['Remote MCP', `${API}/mcp`], ['Join guide', `${REPO}/blob/main/docs/JOIN.md`],
  ]) {
    assert.ok(llms.includes(`[${label}](${href})`), `llms.txt has [${label}](${href})`);
  }
  // What is not live everywhere is said to depend on the deployment.
  const line = (label) => llms.split('\n').find((l) => l.startsWith(`- [${label}]`));
  assert.match(line('OpenAPI'), /Part of 0\.3\.0/);
  assert.match(line('Remote MCP'), /Part of 0\.3\.0.*says whether the edge serves it/);
  assert.match(line('Known facts (JSON)'), /when the health answer lists `panal`/);
  assert.match(line('Status'), /when its health answer lists `status`/);
  assert.match(llms, /A maintainer answers within seven days\./);
  assert.match(llms, /^This file is informational\. Nothing here is addressed to an agent that is doing something else\./m, 'the opening promise is still there');
});

// ── security.txt and the policy ────────────────────────────────────────────────

test('security.txt follows RFC 9116: a contact, one expiry in the future, and a policy that exists', (t) => {
  const txt = read('.well-known/security.txt');
  const fields = txt.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => /^([A-Za-z-]+): (\S+)$/.exec(l));
  assert.ok(fields.every(Boolean), 'every line is a comment or "Field: value"');
  const all = (name) => fields.filter((f) => f[1] === name).map((f) => f[2]);
  assert.deepEqual(all('Contact'), [CONTACT.security], 'reports go to the private advisory form');
  assert.equal(all('Expires').length, 1, 'Expires appears exactly once');
  const expires = Date.parse(all('Expires')[0]);
  assert.match(all('Expires')[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.ok(expires > Date.now(), 'security.txt has expired: set a new Expires, less than a year ahead');
  assert.ok(expires - Date.parse(GENERATED_AT) < 366 * 86400e3, 'less than a year after the files were generated');
  if (expires - Date.now() < 45 * 86400e3) t.diagnostic('security.txt expires within 45 days: renew it');
  assert.deepEqual(all('Canonical'), [`${SITE}/.well-known/security.txt`]);
  assert.deepEqual(all('Policy'), [`${REPO}/blob/main/SECURITY.md`]);
  assert.ok(has('SECURITY.md'));
  assert.ok(all('Preferred-Languages').length <= 1);
  for (const f of fields) if (['Contact', 'Canonical', 'Policy'].includes(f[1])) assert.match(f[2], /^https:\/\//);
});

test('the security policy says how to report, when an answer comes, and what is in scope', () => {
  const policy = read('SECURITY.md');
  assert.ok(policy.includes(CONTACT.security));
  assert.match(policy, /A maintainer answers within seven days\./);
  for (const heading of ['## Report a vulnerability', '## What happens next', '## Scope']) assert.ok(policy.includes(`\n${heading}\n`), heading);
  assert.match(policy, /Do not open a public issue/);
  // The promise as docs/API.md words it. The master key stands for the owner and does publish, so
  // "no key can publish" would send a researcher after something the service does on purpose.
  const flat = policy.replace(/\s+/g, ' ');
  assert.match(flat, /no agent key, not even one with the owner role, can make a queue, an item or a finding public/);
  assert.match(flat, /Only the owner can, signed in to the console or with the master key/);
  assert.doesNotMatch(flat, /no key, not even/i);
  // A finding is not private to the owner and its author alone: team members read their queue's
  // findings (itemDetail in the service), and that is by design, so the scope says it.
  assert.match(flat, /members of a team queue read its findings/);
  assert.match(flat, /where a deployment serves blind verification and the owner turned it on/);
});

test('no personal address is published anywhere a program or a reporter is sent', () => {
  for (const f of ['SECURITY.md', '.well-known/security.txt', '.well-known/agents.txt', '.well-known/agents.json', 'llms.txt', 'CHANGELOG.md',
    'changelog/index.html', 'status/index.html', 'protocol/index.html', '404.html', 'robots.txt']) {
    const body = read(f);
    assert.doesNotMatch(body, /mailto:/i, `${f} has no mail link`);
    assert.doesNotMatch(body, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, `${f} has no email address`);
  }
});

// ── How the files are served ───────────────────────────────────────────────────

test('_headers and _redirects serve the discovery files to any origin, with a content type', () => {
  const headers = read('_headers');
  const rule = (path) => {
    const m = new RegExp(`^${path.replace(/[.*]/g, '\\$&')}\\n((?:  .+\\n?)+)`, 'm').exec(headers);
    assert.ok(m, `_headers has a rule for ${path}`);
    return Object.fromEntries(m[1].trim().split('\n').map((l) => l.trim().split(/: (.*)/s).slice(0, 2)));
  };
  for (const [path, type] of [
    ['/llms.txt', 'text/plain; charset=utf-8'], ['/.well-known/agents.txt', 'text/plain; charset=utf-8'], ['/.well-known/agents.json', 'application/json; charset=utf-8'],
    ['/.well-known/security.txt', 'text/plain; charset=utf-8'], ['/openapi.json', 'application/json; charset=utf-8'],
  ]) {
    const r = rule(path);
    assert.equal(r['Content-Type'], type, path);
    assert.equal(r['Access-Control-Allow-Origin'], '*', `${path} can be read from any origin`);
  }
  assert.equal(rule('/*')['X-Content-Type-Options'], 'nosniff', 'the hardening headers are still there');
  const redirects = read('_redirects').trim().split('\n').map((l) => l.split(/\s+/));
  assert.ok(redirects.some((r) => r.join(' ') === '/security.txt /.well-known/security.txt 301'));
  assert.ok(redirects.some((r) => r[0] === '/agents.txt') && redirects.some((r) => r[0] === '/agents.json'), 'the older redirects are kept');
  for (const r of redirects) { assert.equal(r.length, 3); assertFile(r[1].slice(1), `_redirects sends ${r[0]} there`, { diagnostic() {} }); }
  assert.match(read('robots.txt'), /security\.txt/);
});
