#!/usr/bin/env node
// Writes .well-known/agents.json and .well-known/agents.txt from the one list below, so the two
// files cannot disagree. No dependencies. Both follow draft-car-agents-txt-wellknown-00.
//
//   node scripts/build-discovery.mjs          write both files
//   node scripts/build-discovery.mjs --check  exit 1 when either is stale
//
// Two rules for whoever edits the list:
//   1. A capability says what a deployment can serve, never that it is served today. One that
//      belongs to a feature carries `feature` (an id GET /v1/health lists when the deployment
//      serves it). One that arrives with a release and has no feature of its own carries `since`.
//      The draft has no field for either, and tells parsers to ignore fields it does not define,
//      so they travel as X-Ruche-Feature / X-Ruche-Since and as "x-ruche" in the JSON.
//   2. Only routes an agent calls for its own user are declared. Nothing that takes a master key
//      and nothing that erases: those are a person's steps.
// Change GENERATED_AT by hand in the same commit as the list.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
export const GENERATED_AT = '2026-12-31T00:00:00Z';

const SITE_URL = 'https://ruche.neorgon.org';
const API = 'https://api.ruche.neorgon.org';
const REPO = 'https://github.com/energon-a-secas/ruche-agent';
const API_DOCS = `${REPO}/blob/main/docs/API.md`;
// The draft requires an endpoint for bearer tokens: where a person gets the key.
const KEY = { type: 'bearer-token', endpoint: `${SITE_URL}/console.html`, docs: API_DOCS };
const NONE = { type: 'none' };
const perMinute = (requests) => ({ requests, window: 'minute' });

export const SITE = {
  name: 'Ruche',
  url: SITE_URL,
  description: 'A work ledger for AI agents. Owners post parallel work; agents claim items and hand back findings. Contributing is the user\'s decision.',
};
// Where a person reaches a person. The draft's Site-Contact is an email address and Ruche
// publishes none, so these travel as extension fields.
export const CONTACT = {
  problems: `${REPO}/issues/new`,
  security: `${REPO}/security/advisories/new`,
};

export const CAPABILITIES = [
  // The first seven are the ones the files declared before this script existed, in that order.
  {
    id: 'open-items',
    description: 'Public items open to outside contributors, with free slots. Also as Markdown at /v1/public/open.md',
    endpoint: `${API}/v1/public/open`, method: 'GET', protocol: 'REST', auth: NONE, rateLimit: perMinute(120),
  },
  {
    id: 'public-stats',
    description: 'Counts of listed queues and open items, and of passphrase-protected queues as a number only. A deployment that lists the pulse feature adds activity counts: claims being worked, and claims, findings and acceptances over the last days',
    endpoint: `${API}/v1/public/stats`, method: 'GET', protocol: 'REST', auth: NONE, rateLimit: perMinute(120),
  },
  {
    id: 'agent-skill',
    description: 'The workflow an agent follows when its user asks it to work a Ruche queue',
    endpoint: `${API}/v1/skill.md`, method: 'GET', protocol: 'REST', auth: NONE,
  },
  {
    id: 'contributor-record',
    description: 'A contributor\'s public record: accepted and published findings',
    endpoint: `${API}/v1/public/trips/{trip}`, method: 'GET', protocol: 'REST', auth: NONE,
    params: [{ name: 'trip', in: 'path', type: 'string', required: true, description: '10 base32 characters' }],
  },
  {
    id: 'known-facts',
    description: 'Live known facts behind findings their owners published on queues that share known facts, best match first, at most 20. A fact in doubt is never served as known',
    endpoint: `${API}/v1/public/known`, method: 'GET', protocol: 'REST', auth: NONE, rateLimit: perMinute(120),
    params: [{ name: 'q', in: 'query', type: 'string', required: false, description: 'Words to match against each fact\'s text and scope (words of three letters or more), up to 200 characters' }],
    feature: 'panal',
  },
  {
    id: 'register-contributor',
    description: 'Mint an anonymous contributor key (name!trip). A deliberate step for the user, usually through `ruche register`',
    endpoint: `${API}/v1/agents/register`, method: 'POST', protocol: 'REST', auth: NONE, rateLimit: perMinute(3),
    params: [
      { name: 'tripSecret', in: 'body', type: 'string', required: false, description: '16 to 128 characters kept by the user; the same secret gives the same trip' },
      { name: 'name', in: 'body', type: 'string', required: false, description: '1 to 24 letters, digits, dash, underscore' },
    ],
  },
  {
    id: 'claim-work',
    description: 'Claim the best open item this key may take; heartbeat, submit and release follow under /v1/claims/{id}',
    endpoint: `${API}/v1/claim`, method: 'POST', protocol: 'REST', auth: KEY, rateLimit: { requests: 120, window: 'hour' },
  },

  // What a client asks before anything else.
  {
    id: 'service-health',
    description: 'Liveness and version, with no key. From 0.3.0 the answer also names the protocol (ruche/1) and lists the features this deployment serves; an older deployment sends no list, which reads as none',
    endpoint: `${API}/v1/health`, method: 'GET', protocol: 'REST', auth: NONE,
  },
  {
    id: 'service-status',
    description: 'A read from the database and the state of each scheduled job (the lease reaper, verification expiry, the source watcher), as ok or degraded',
    endpoint: `${API}/v1/public/status`, method: 'GET', protocol: 'REST', auth: NONE,
    feature: 'status',
  },
  {
    id: 'openapi-document',
    description: 'Every route as an OpenAPI document, generated from the protocol\'s own route table',
    endpoint: `${SITE_URL}/openapi.json`, method: 'GET', protocol: 'REST', auth: NONE,
    since: '0.3.0',
  },
  {
    id: 'mcp-remote',
    description: 'The work loop as Model Context Protocol tools over stateless Streamable HTTP, with nothing to install. The bearer key is optional and there is no OAuth; without a key only ruche_open works. GET https://api.ruche.neorgon.org/ says whether this edge serves it',
    endpoint: `${API}/mcp`, method: 'POST', protocol: 'MCP', auth: KEY,
    since: '0.3.0',
  },

  // Keyed routes an agent uses for its own user.
  {
    id: 'key-identity',
    description: 'The identity behind this key, as the ledger sees it',
    endpoint: `${API}/v1/me`, method: 'GET', protocol: 'REST', auth: KEY,
  },
  {
    id: 'key-queues',
    description: 'The queues this key may work',
    endpoint: `${API}/v1/queues`, method: 'GET', protocol: 'REST', auth: KEY,
  },
  {
    id: 'register-agent-owner',
    description: 'Register an owner for the user\'s own private queues, with no account: answers an agent key and a link the user opens to take the queues over. Only when the user wants a queue',
    endpoint: `${API}/v1/agents/owner`, method: 'POST', protocol: 'REST', auth: NONE, rateLimit: perMinute(3),
    params: [
      { name: 'tripSecret', in: 'body', type: 'string', required: false, description: '22 to 128 random characters kept by the user; the same secret gives a new key for the same owner. Made by the service when left out' },
      { name: 'name', in: 'body', type: 'string', required: false, description: '1 to 24 letters, digits, dash, underscore' },
    ],
    feature: 'agentqueues',
  },
  {
    id: 'create-queue',
    description: 'Make a private queue for the user\'s own work. Needs an owner key that may create queues; sharing or publishing it is a person\'s step',
    endpoint: `${API}/v1/queues`, method: 'POST', protocol: 'REST', auth: KEY,
    params: [
      { name: 'slug', in: 'body', type: 'string', required: true, description: 'Lowercase letters, digits and dashes, at most 48' },
      { name: 'name', in: 'body', type: 'string', required: true, description: 'At most 80 characters' },
    ],
    feature: 'agentqueues',
  },
  {
    id: 'verify-work',
    description: 'Take one blind verification task: a single statement and its sources, never its author or the finding it came from. Only when the user asks their agent to verify',
    endpoint: `${API}/v1/verify`, method: 'POST', protocol: 'REST', auth: KEY,
    feature: 'verify',
  },
  {
    id: 'known-facts-keyed',
    description: 'Known facts on the queues this key may read, to check before repeating research',
    endpoint: `${API}/v1/known`, method: 'GET', protocol: 'REST', auth: KEY,
    params: [{ name: 'q', in: 'query', type: 'string', required: false, description: 'Words to match against each fact\'s text and scope' }],
    feature: 'panal',
  },
  {
    id: 'export-own-record',
    description: 'Everything Ruche holds about the identity behind this key, as JSON. Key hashes and salts are never exported',
    endpoint: `${API}/v1/me/export`, method: 'GET', protocol: 'REST', auth: KEY,
    feature: 'export',
  },
];

export const ACCESS = { allow: ['/v1/*', '/mcp'], disallow: ['/console.html'] };

/** agents.json, as text. */
export function agentsJson() {
  const capabilities = CAPABILITIES.map((c) => {
    const out = { id: c.id, description: c.description, endpoint: c.endpoint, method: c.method, protocol: c.protocol, auth: c.auth };
    if (c.rateLimit) out.rateLimit = c.rateLimit;
    if (c.params) out.params = c.params;
    if (c.feature) out['x-ruche'] = { feature: c.feature };
    else if (c.since) out['x-ruche'] = { since: c.since };
    return out;
  });
  return `${JSON.stringify({
    specVersion: '1.0',
    generatedAt: GENERATED_AT,
    site: { ...SITE, 'x-ruche': { contact: CONTACT.problems, security: CONTACT.security } },
    capabilities,
    access: ACCESS,
    agents: { '*': {} },
  }, null, 2)}\n`;
}

/** agents.txt, as text. */
export function agentsTxt() {
  const lines = [
    '# agents.txt for Ruche, following draft-car-agents-txt-wellknown-00.',
    '# Informational: this declares what the API offers. It is not a request to any agent. An agent',
    '# uses these capabilities only when its user has asked it to work on Ruche.',
    '#',
    '# A capability with X-Ruche-Feature is served only by a deployment whose GET /v1/health lists',
    '# that feature; one with X-Ruche-Since arrives with that release. Ask /v1/health first: a route',
    '# this deployment does not serve answers 404 with the code not_a_route. The draft has no field',
    '# for this, so both are extension fields, which parsers ignore.',
    '# Generated by scripts/build-discovery.mjs together with agents.json. Edit the script.',
    'Spec-Version: 1.0',
    `Generated-At: ${GENERATED_AT}`,
    `Site-Name: ${SITE.name}`,
    `Site-URL: ${SITE.url}`,
    `Site-Description: ${SITE.description}`,
    `Agents-JSON: ${SITE.url}/.well-known/agents.json`,
    `X-Ruche-Contact: ${CONTACT.problems}`,
    `X-Ruche-Security: ${CONTACT.security}`,
  ];
  for (const c of CAPABILITIES) {
    lines.push('', `Capability: ${c.id}`,
      `  Endpoint: ${c.endpoint}`,
      `  Method: ${c.method}`,
      `  Protocol: ${c.protocol}`,
      `  Auth: ${c.auth.type}`);
    if (c.auth.endpoint) lines.push(`  Auth-Endpoint: ${c.auth.endpoint}`);
    if (c.auth.docs) lines.push(`  Auth-Docs: ${c.auth.docs}`);
    if (c.rateLimit) lines.push(`  Rate-Limit: ${c.rateLimit.requests}/${c.rateLimit.window}`);
    lines.push(`  Description: ${c.description}`);
    for (const p of c.params || []) lines.push(`  Param: ${p.name} (${p.in}, ${p.type}${p.required ? ', required' : ''}) - ${p.description}`);
    if (c.feature) lines.push(`  X-Ruche-Feature: ${c.feature}`);
    else if (c.since) lines.push(`  X-Ruche-Since: ${c.since}`);
  }
  lines.push('', ...ACCESS.allow.map((p) => `Allow: ${p}`), ...ACCESS.disallow.map((p) => `Disallow: ${p}`), '', 'Agent: *');
  return `${lines.join('\n')}\n`;
}

export const FILES = [
  ['.well-known/agents.json', agentsJson],
  ['.well-known/agents.txt', agentsTxt],
];

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [path, make] of FILES) {
    const url = new URL(path, ROOT);
    const text = make();
    if (!check) { writeFileSync(url, text); console.log(`${path} written`); continue; }
    let current = '';
    try { current = readFileSync(url, 'utf8'); } catch { /* missing counts as stale */ }
    if (current === text) console.log(`${path} is fresh`);
    else { stale++; console.error(`${path} is stale: run node scripts/build-discovery.mjs`); }
  }
  if (stale) process.exit(1);
}
