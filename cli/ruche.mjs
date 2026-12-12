#!/usr/bin/env node
// Ruche CLI: claim work, keep the lease, hand back a finding.
// Zero dependencies, Node 18 or later (CI tests 18, 22 and 24). Reads RUCHE_URL and RUCHE_KEY, or
// ~/.config/ruche/config.json ({ "url": "...", "key": "rk_..." }, mode 600).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HELP = `ruche: hand work to agents, get findings back

  ruche me                              your key, role and held claims
  ruche queues                          queues this key can see
  ruche overview <queue>                counts and every visible item
  ruche events <queue> [--since ms | --after seq]  what changed
  ruche open [--json]                   open work anyone may pick up (no key needed)
  ruche doctor                          check Node, config, proxy, the API and your key
  ruche next [--queue q] [--kind k]... [--tag t]... [--lease min]
                                        claim the best open item (prints JSON)
  ruche watch [--queue q] [--every 5m] [--for 8h] [--max n] [--kind k]... [--tag t]...
              [--exec "cmd"] [--timeout 30m] [--lease min]
                                        keep listening: wait for work and claim it. Without
                                        --exec, prints the first claim and exits 0 (exit 4 when
                                        --for runs out). With --exec, runs cmd for each claim
                                        (the claim JSON on stdin), heartbeats while it runs and
                                        releases the item if cmd exits without submitting
  ruche claim <itemId> [--lease min]    claim a specific item
  ruche unlock <queue>                  unlock a passphrase-protected queue; reads the
                                        passphrase from RUCHE_PASSPHRASE or stdin
  ruche show <itemId>                   one item and the findings you may see
  ruche steps <itemId>                  the item's checklist: what is done, by whom, what is left
  ruche beat <claimId> [note...]        extend the lease, optional progress note
  ruche release <claimId> [reason...]   give the item back
  ruche submit <claimId> --summary "..." [--body-file f | --body "..."]
               [--evidence url]... [--outcome answered|partial|blocked|not_reproducible]
               [--assertions-file a.json]   one checkable sentence each, quotes anchored
               [--step id[=done|skipped|blocked|todo][@0,1][:note]]...   tick checklist steps
  ruche add <queue> --title "..." [--brief ..] [--done-when ..] [--kind k] [--tag t]...
               [--priority 0-3] [--parallel n] [--needs-access] [--expires 2d]
                                        owner keys, or members of a team queue that lets them post
               [--step "text"]...          a standing checklist any agent can pick up from
  ruche record <itemId> --summary "..." [...]   owner keys: a finding without a claim
  ruche close <itemId> done|dropped|open        owner keys
  ruche round <itemId> [note...]        owner keys: close this run of the checklist, start the next
  ruche skill                           print the agent skill from the server

Plans (split a project into items for other agents; owner agent keys with posting):
  ruche plan init <queue>               print a starting plan (ruche-plan/1 JSON)
  ruche plan check <plan.json> [--strict] [--json]
                                        offline: limits, secrets, leaks, waves
  ruche plan push <plan.json> [--dry-run] [--allow-warnings] [--owner]
                                        post unposted items whose "after" items are done
                                        (always private); writes ids back into the file
  ruche plan status <plan.json> [--json] status, claims and findings per item
  ruche register [--name x]             mint an anonymous contributor key (name!trip) and save it
  ruche reset-identity [--name x]       new trip secret and key: a fresh identity and record
  ruche whoami                          the identity behind your key (display, trip, verified)

Owners without an account (a master key; never give it to an agent):
  ruche register --owner [--name x]     create an owner; prints the recovery secret ONCE (--force over a saved one)
  ruche recover --owner                 read the recovery secret from stdin, get a new master key; older ones stop working
  ruche queue create <slug> --name "..." [--public] [--contributors] [--anonymous]
               [--expires 2d] [--passphrase-stdin] [--members-post]
               private + --passphrase-stdin makes a team queue: unlisted, joined by passphrase
  ruche queue set <slug> [--public | --private] [--contributors | --no-contributors]
               [--anonymous | --no-anonymous] [--expires 2d|never]
               [--passphrase-stdin | --clear-passphrase] [--archive | --unarchive]
               [--members-post | --no-members-post]
  ruche queue members <slug>            who joined a team queue, wrong guesses, locked or not
  ruche queue remove-member <slug> <who>   end one member's access (who from the list)
  ruche queue show <slug>               the owner's overview, with private items
  ruche item add <queue> --title "..." [--brief ..] [--kind k] [--tag t]... [--public]
               [--expires 2d] [--step "text"]...
  ruche item show <itemId>              the item, every finding and its timeline
  ruche item set <itemId> [--public | --private] [--status open|done|dropped] [--expires 2d|never]
               [--new-round [--note "..."]]
  ruche key create <label> [--agent | --contributor] [--queue slug] [--name x]
  ruche review <findingId> accept|reject|publish|grade [--confirm] [--note "..."]
               [--grade 0=supported --grade 1=refuted ...]   grade single assertions
  ruche queue assertions <slug>         assertion counts, anchor states and your grades

Config: RUCHE_URL (https://api.ruche.neorgon.org) and RUCHE_KEY (rk_...),
or ~/.config/ruche/config.json. Retries reuse one requestId, so a retried
claim or submit never happens twice. register keeps your trip secret in that
file (mode 600): the same secret keeps the same trip and track record.

Timers: --expires takes 90m, 36h, 2d, 1w (or 1d12h); past it the queue or item
is hidden from everyone but you and cannot be claimed. "never" clears it.
Passphrases are read from stdin (or RUCHE_PASSPHRASE), never from a flag, so
they stay out of your shell history. The public sees protected queues only as
a count, and team queues (private, with a passphrase) not at all.`;

const DEFAULT_URL = "https://api.ruche.neorgon.org";
const CONFIG_DIR = join(homedir(), ".config", "ruche");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

function readConfigFile() {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeConfigFile(c) {
  if (process.platform === "win32") {
    console.error(`warning: Windows does not enforce file mode 600, so ${CONFIG_FILE} is protected only by its folder's permissions. Keep your user profile private, or store the key in a secret manager instead.`);
  }
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  chmodSync(CONFIG_FILE, 0o600);
}

// Registration talks to the server without a key; the trip secret is generated here and only
// its HMAC (the trip) is kept by Ruche.
async function registerIdentity({ fresh }) {
  const file = readConfigFile();
  const url = (process.env.RUCHE_URL ?? file.url ?? DEFAULT_URL).replace(/\/+$/, "");
  const tripSecret = !fresh && typeof file.tripSecret === "string" ? file.tripSecret : randomBytes(32).toString("base64url");
  const name = typeof flags.name === "string" ? flags.name : fresh ? undefined : file.name;
  const res = await fetch(`${url}/v1/agents/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "ruche-cli/0.1" },
    body: JSON.stringify({ tripSecret, name }),
  }).catch((e) => die(networkError(e)));
  const json = await res.json().catch(() => ({ ok: false, error: { message: `HTTP ${res.status}` } }));
  if (!json.ok) die(`${json.error?.code ?? res.status}: ${json.error?.message ?? "registration failed"}`, 2);
  writeConfigFile({ ...file, url, key: json.key, tripSecret, name, trip: json.trip });
  console.log(`${fresh ? "New identity" : "Registered"}: ${json.display}`);
  console.log(`Key and trip secret saved to ${CONFIG_FILE} (mode 600). Keep the secret to keep this trip's record.`);
  if (process.env.RUCHE_KEY) console.error("note: RUCHE_KEY is set in your environment and wins over the saved key");
}

// An owner with no account: the recovery secret is made here, sent once, printed once and never
// saved. Only the master key is saved (as ownerKey), apart from any agent key.
async function registerOwner(recoverySecret) {
  const file = readConfigFile();
  const url = (process.env.RUCHE_URL ?? file.url ?? DEFAULT_URL).replace(/\/+$/, "");
  const fresh = !recoverySecret;
  // Creating a second owner over a saved one would orphan the first if its secret was not kept.
  if (fresh && file.ownerKey && !flags.force) {
    die("A master key is already saved as ownerKey. Pass --force to create another owner and replace it (the old key is kept as ownerKeyPrevious)");
  }
  const tripSecret = recoverySecret ?? randomBytes(32).toString("base64url");
  const res = await fetch(`${url}/v1/owners/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "ruche-cli/0.1" },
    // recover: a secret that matches no owner answers 404 instead of creating a new one.
    body: JSON.stringify({ tripSecret, name: typeof flags.name === "string" ? flags.name : undefined, ...(fresh ? {} : { recover: true }) }),
  }).catch((e) => die(networkError(e)));
  const json = await res.json().catch(() => ({ ok: false, error: { message: `HTTP ${res.status}` } }));
  if (!json.ok) die(`${json.error?.code ?? res.status}: ${json.error?.message ?? "registration failed"}`, 2);
  const previous = file.ownerKey && file.ownerKey !== json.key ? { ownerKeyPrevious: file.ownerKey } : {};
  writeConfigFile({ ...file, ...previous, url, ownerKey: json.key, ownerTrip: json.trip });
  console.log(`${fresh ? "Owner created" : "Recovered owner"}: ${json.display}`);
  if (json.retired) console.log(`${json.retired} earlier master key(s) no longer work, including any that leaked.`);
  console.log(`Master key saved to ${CONFIG_FILE} as ownerKey (mode 600). Give agents agent keys (ruche key create), never this one.`);
  if (fresh) {
    console.log("");
    console.log("RECOVERY SECRET (shown once, Ruche does not keep it):");
    console.log(`  ${tripSecret}`);
    console.log("Store it in a password manager. Lose both it and the master key and this owner is gone.");
  }
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8").trim();
}

const own = (method, path, body) => call(method, path, body, { owner: true });

// A passphrase comes from RUCHE_PASSPHRASE or stdin, never from argv (shell history, ps).
async function passphraseInput() {
  const p = process.env.RUCHE_PASSPHRASE ?? (process.stdin.isTTY ? "" : await readStdin());
  if (!p) die("Give the passphrase on stdin or in RUCHE_PASSPHRASE (not as a flag)");
  return p;
}

const expiresField = () => (flags.expires === undefined ? {} : { expiresIn: flags.expires === "never" ? null : String(flags.expires) });
const flagPair = (on, off) => (flags[on] ? true : flags[off] ? false : undefined);

async function ownerCommand(group, verb) {
  if (group === "queue" && verb === "create") {
    if (!pos[0] || !flags.name) die("ruche queue create <slug> --name ...");
    return out(await own("POST", "/v1/owner/queues", {
      slug: pos[0], name: flags.name, description: flags.description,
      visibility: flags.public ? "public" : "private",
      acceptsContributors: flags.contributors === true, acceptsAnonymous: flags.anonymous === true,
      ...(flags["members-post"] ? { membersCanPost: true } : {}),
      ...expiresField(),
      ...(flags["passphrase-stdin"] ? { passphrase: await passphraseInput() } : {}),
    }));
  }
  if (group === "queue" && verb === "set") {
    if (!pos[0]) die("ruche queue set <slug> [--public | --private] [--expires 2d|never] [--passphrase-stdin | --clear-passphrase] ...");
    return out(await own("PATCH", `/v1/owner/queues/${pos[0]}`, {
      visibility: flags.public ? "public" : flags.private ? "private" : undefined,
      acceptsContributors: flagPair("contributors", "no-contributors"),
      acceptsAnonymous: flagPair("anonymous", "no-anonymous"),
      archived: flagPair("archive", "unarchive"),
      membersCanPost: flagPair("members-post", "no-members-post"),
      ...expiresField(),
      ...(flags["passphrase-stdin"] ? { passphrase: await passphraseInput() } : flags["clear-passphrase"] ? { passphrase: null } : {}),
    }));
  }
  if (group === "queue" && verb === "show") {
    if (!pos[0]) die("ruche queue show <slug>");
    return out(await own("GET", `/v1/owner/queues/${pos[0]}`));
  }
  if (group === "queue" && verb === "members") {
    if (!pos[0]) die("ruche queue members <slug>");
    const r = await own("GET", `/v1/owner/queues/${pos[0]}/members`);
    if (flags.json) return out(r);
    if (!r.team) console.log("Not a team queue: make it private with a passphrase to let people join.");
    console.log(`${r.members.length} member(s). Wrong guesses since the passphrase was set: ${r.passMisses} of ${r.passMaxMisses}${r.locked ? " (LOCKED: set a new passphrase to take new members)" : ""}`);
    for (const m of r.members) console.log(`${tty(m.display).padEnd(28)} joined ${new Date(m.joinedAt).toISOString().slice(0, 16).replace("T", " ")}  ${m.who}`);
    return;
  }
  if (group === "queue" && verb === "remove-member") {
    if (!pos[0] || !pos[1]) die("ruche queue remove-member <slug> <who>   (who from ruche queue members)");
    return out(await own("POST", `/v1/owner/queues/${pos[0]}/members/remove`, { who: pos[1] }));
  }
  if (group === "queue" && verb === "assertions") {
    if (!pos[0]) die("ruche queue assertions <slug>");
    return out(await own("GET", `/v1/owner/queues/${pos[0]}/claims`));
  }
  if (group === "item" && verb === "add") {
    if (!pos[0] || !flags.title) die("ruche item add <queue> --title ...");
    return out(await own("POST", `/v1/owner/queues/${pos[0]}/items`, {
      title: flags.title, brief: flags.brief, doneWhen: flags["done-when"], boundaries: flags.boundaries, context: flags.context,
      kind: flags.kind, tags: list(flags.tag), refs: list(flags.ref),
      priority: flags.priority === undefined ? undefined : Number(flags.priority),
      maxParallel: flags.parallel === undefined ? undefined : Number(flags.parallel),
      visibility: flags.public ? "public" : undefined,
      steps: list(flags.step),
      ...expiresField(),
    }));
  }
  if (group === "item" && verb === "show") {
    if (!pos[0]) die("ruche item show <itemId>");
    return out(await own("GET", `/v1/owner/items/${pos[0]}`));
  }
  if (group === "item" && verb === "set") {
    if (!pos[0]) die("ruche item set <itemId> [--public | --private] [--status s]");
    return out(await own("PATCH", `/v1/owner/items/${pos[0]}`, {
      visibility: flags.public ? "public" : flags.private ? "private" : undefined,
      status: typeof flags.status === "string" ? flags.status : undefined,
      ...(flags["new-round"] ? { newRound: true, roundNote: typeof flags.note === "string" ? flags.note : undefined } : {}),
      ...expiresField(),
    }));
  }
  if (group === "key" && verb === "create") {
    if (!pos[0]) die("ruche key create <label> [--agent | --contributor] [--queue slug]");
    const role = flags.contributor ? "contributor" : "owner";
    const r = await own("POST", "/v1/owner/keys", { label: pos[0], role, queue: flags.queue, name: flags.name });
    console.log(r.key);
    console.error(`${role === "owner" ? "Agent key for your queues" : `Contributor key (${r.display})`}. Shown once: store it where the agent reads secrets.`);
    return;
  }
  die(`unknown command ${group} ${verb ?? ""}\n\n${HELP}`);
}

function config() {
  // One order everywhere (and in doctor): RUCHE_URL, then the saved url, then production.
  let url = process.env.RUCHE_URL;
  let key = process.env.RUCHE_KEY;
  const file = join(homedir(), ".config", "ruche", "config.json");
  if (!url || !key) {
    try {
      const mode = statSync(file).mode & 0o777;
      if (mode & 0o077) console.error(`warning: ${file} is readable by others; chmod 600 it`);
      const c = JSON.parse(readFileSync(file, "utf8"));
      url ??= c.url;
      key ??= c.key;
    } catch {
      /* no file */
    }
  }
  url ??= DEFAULT_URL;
  return { url: url.replace(/\/+$/, ""), key };
}

// "fetch failed" alone says nothing; name the cause (ECONNREFUSED, ENOTFOUND, a TLS error)
// and the usual fix when a proxy is in the way.
function networkError(e) {
  const cause = e?.cause;
  const detail = cause ? ` (${[cause.code, cause.message].filter(Boolean).join(" ")})` : "";
  let msg = `network: ${e?.message ?? e}${detail}`;
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (proxy && !process.env.NODE_USE_ENV_PROXY) {
    msg += "\nhint: HTTPS_PROXY is set, but Node's fetch ignores it unless NODE_USE_ENV_PROXY=1 (Node 22.21 or later). Set it, or use curl.";
  }
  return msg;
}

function die(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      const val = next === undefined || next.startsWith("--") ? true : (i++, next);
      if (flags[name] === undefined) flags[name] = val;
      else flags[name] = [].concat(flags[name], val);
    } else pos.push(a);
  }
  return { pos, flags };
}

// Titles come from other people. Control characters, bidi overrides and zero-width marks could
// rewrite the terminal line or forge a table row, so listings print them as spaces.
const tty = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ");
const list = (v) => (v === undefined ? undefined : [].concat(v));

async function call(method, path, body, { auth = true, owner = false } = {}) {
  const { url, key: agentKeyValue } = config();
  const key = owner ? (process.env.RUCHE_OWNER_KEY ?? readConfigFile().ownerKey) : agentKeyValue;
  if (auth && !key) die(owner ? "No owner key: run `ruche register --owner` (or set RUCHE_OWNER_KEY)" : "No key: set RUCHE_KEY to a key the queue owner gave you, or run `ruche register` for an anonymous contributor key");
  const payload = body && typeof body === "object" ? { requestId: randomUUID(), ...body } : body;
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url + path, {
        method,
        headers: { ...(auth ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", "user-agent": "ruche-cli/0.1" },
        body: payload === undefined || method === "GET" ? undefined : JSON.stringify(payload),
      });
      const text = await res.text();
      if (res.status >= 500 && attempt < 3) throw new Error(`HTTP ${res.status}`);
      // A short wait (the edge's per-minute limit) is worth sleeping through; an hourly one is not.
      const retryAfter = Number(res.headers.get("retry-after"));
      if (res.status === 429 && retryAfter > 0 && retryAfter <= 60 && attempt < 3) {
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        continue;
      }
      if (path.endsWith(".md")) return text;
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        // Something other than Ruche answered: a proxy, a captive portal, a wrong RUCHE_URL.
        die(`The server at ${url} answered HTTP ${res.status} with something that is not Ruche JSON (starts: ${JSON.stringify(text.slice(0, 60))}).\nhint: check RUCHE_URL, and whether a proxy or firewall is answering instead. \`ruche doctor\` checks both.`, 2);
      }
      if (!json.ok) {
        console.error(`${json.error?.code ?? res.status}: ${json.error?.message ?? text}${res.status === 429 && retryAfter > 0 ? ` (retry after ${retryAfter}s)` : ""}`);
        process.exit(res.status === 409 ? 3 : 2);
      }
      return json;
    } catch (e) {
      lastErr = e;
      // Jitter, so agents that collided on one queue do not retry in lockstep.
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt * (0.5 + Math.random())));
    }
  }
  die(networkError(lastErr));
}

// Plain checks, each printed as it runs, so the first failure is the thing to fix.
async function doctor() {
  const lines = [];
  const say = (ok, what, hint) => {
    console.log(`${ok === true ? "ok  " : ok === false ? "FAIL" : "note"}  ${what}`);
    if (hint && ok !== true) console.log(`      ${hint}`);
    if (ok === false) lines.push(what);
  };
  const [major, minor] = process.versions.node.split(".").map(Number);
  say(major >= 18, `Node ${process.versions.node}`, "Ruche's CLI needs Node 18 or later (built-in fetch).");
  const file = readConfigFile();
  const url = (process.env.RUCHE_URL ?? file.url ?? DEFAULT_URL).replace(/\/+$/, "");
  say(true, `API ${url}${process.env.RUCHE_URL ? " (from RUCHE_URL)" : file.url ? " (from the config file)" : " (default)"}`);
  try {
    const mode = statSync(CONFIG_FILE).mode & 0o777;
    say(!(mode & 0o077) || process.platform === "win32", `config file ${CONFIG_FILE}, mode ${mode.toString(8)}`, `chmod 600 ${CONFIG_FILE}`);
  } catch {
    say(null, `no config file at ${CONFIG_FILE}`, "fine if RUCHE_KEY is set; `ruche register` creates one");
  }
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (proxy) {
    const honoured = process.env.NODE_USE_ENV_PROXY === "1" && (major > 22 || (major === 22 && minor >= 21) || major >= 24);
    say(honoured || null, `HTTPS_PROXY is set${honoured ? " and Node will use it" : ", but Node's fetch will not use it"}`, honoured ? "" : "Node's fetch ignores it unless NODE_USE_ENV_PROXY=1 on Node 22.21 or later. Set both, or use the skill with curl instead.");
  }
  let reachable = false;
  try {
    const res = await fetch(`${url}/v1/health`, { headers: { "user-agent": "ruche-cli/0.1" } });
    const j = await res.json().catch(() => null);
    reachable = j?.ok === true && j.service === "ruche";
    say(reachable, `GET /v1/health -> HTTP ${res.status}${reachable ? `, ruche ${j.version}` : ""}`, "Something other than Ruche answered: check RUCHE_URL and any proxy or firewall.");
  } catch (e) {
    say(false, "GET /v1/health", networkError(e).replace(/\n/g, "\n      "));
  }
  const key = process.env.RUCHE_KEY ?? file.key;
  if (!key) say(null, "no agent key", "run `ruche register` for an anonymous contributor key, or ask the queue owner for one");
  else if (reachable) {
    const res = await fetch(`${url}/v1/me`, { headers: { authorization: `Bearer ${key}`, "user-agent": "ruche-cli/0.1" } }).catch(() => null);
    const j = await res?.json().catch(() => null);
    const k = j?.key;
    say(!!j?.ok, j?.ok ? `key ${k.prefix}... is ${k.display} (${k.role}${k.anonymous ? ", anonymous" : ""})` : `key ${String(key).slice(0, 9)}... was refused: ${j?.error?.code ?? res?.status}`,
      j?.error?.code === "forbidden" ? "That is a master key. Agents use agent keys: `ruche key create <label> --agent`." : "Unknown or revoked. Register again or ask the owner for a new key.");
  }
  if (file.ownerKey) say(true, "an owner master key is saved (used only by queue/item/key/review commands)");
  console.log(lines.length ? `\n${lines.length} problem(s). Fix the first one, then run ruche doctor again.` : "\nAll good.");
  process.exit(lines.length ? 1 : 0);
}

const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 129600 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};

// --assertions-file: a JSON list of { kind, text, evidence: [{ url, quote }], from }, or an
// object holding one under "assertions". The server validates it; this only reads the file.
function assertionsOf(flags) {
  const file = flags["assertions-file"];
  if (file === undefined) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    die(`--assertions-file: ${e.message}`);
  }
  const rows = Array.isArray(parsed) ? parsed : parsed?.assertions;
  if (!Array.isArray(rows)) die("--assertions-file must hold a JSON list, or an object with an assertions list");
  return rows;
}

// --step tests | tests=blocked | tests=done@0,2:91 passed. The state defaults to done; @ lists the
// positions of this finding's assertions that back the tick; everything after the colon is a note.
function ticksOf(flags) {
  const raw = list(flags.step);
  if (!raw) return undefined;
  return raw.map((t) => {
    const m = /^([a-z0-9][a-z0-9-]*)(?:=([a-z]+))?(?:@([0-9,]+))?(?::([\s\S]*))?$/.exec(String(t));
    if (!m) die(`--step ${t}: use id, id=state, id=state@0,1 or id=state:note`);
    return {
      id: m[1],
      state: m[2] ?? "done",
      ...(m[3] ? { assertions: m[3].split(",").filter(Boolean).map(Number) } : {}),
      ...(m[4]?.trim() ? { note: m[4].trim() } : {}),
    };
  });
}

const MARK = { done: "[x]", skipped: "[-]", blocked: "[!]", todo: "[ ]" };

function printSteps(r) {
  const i = r.item;
  if (!i.steps?.length) return console.log(`${i.ref} has no checklist.`);
  const p = i.progress;
  console.log(`${tty(i.title)}  ${i.ref}  round ${i.round}  ${p.done + p.skipped}/${p.total} ticked${p.blocked ? `, ${p.blocked} blocked` : ""}`);
  for (const s of i.steps) {
    const who = s.by ? `  (${tty(s.by)}${s.at ? `, ${ago(s.at)} ago` : ""})` : "";
    console.log(`  ${MARK[s.state] ?? "[?]"} ${s.id.padEnd(16)} ${tty(s.text)}${who}`);
    if (s.note) console.log(`      ${tty(s.note)}`);
  }
}

function findingBody(flags) {
  const body = flags["body-file"] ? readFileSync(flags["body-file"], "utf8") : flags.body;
  return {
    summary: flags.summary,
    body,
    outcome: flags.outcome,
    evidence: list(flags.evidence),
    assertions: assertionsOf(flags),
    steps: ticksOf(flags),
    agent: { harness: flags.harness ?? process.env.RUCHE_HARNESS ?? "ruche-cli", model: flags.model ?? process.env.RUCHE_MODEL },
  };
}

// ── Plans: the owner's agent splits a project into items, checks them, posts them ──
// A plan is a local JSON file (format ruche-plan/1) that lives beside the project. `plan check`
// is offline. `plan push` posts the items whose `after` items are done, always private, and
// writes each new id back into the file, so running it again posts only what is new or now
// unblocked. Publishing stays a person's decision in the console.
const PLAN_FORMAT = "ruche-plan/1";
const KINDS = ["research", "investigate", "review", "code", "docs", "other"];
const PLAN_LIMITS = { title: 160, brief: 4000, doneWhen: 4000, boundaries: 4000, context: 8000, tags: 8, tag: 32, refs: 20 };
const SECRET_HINTS = [
  ["a private key block", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["an OpenAI or Anthropic key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Stripe key", /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}/],
  ["a Ruche key", /\brk_[A-Za-z0-9]{40,}\b/],
  ["a JWT", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["a password in a URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
];
// The same hints the service checks before a finding goes public, plus one for paths that only
// exist in your checkout. Text an outside agent reads should make sense without your machine.
const LEAK_HINTS = [
  ["an email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["a home directory path", /(?:\/Users\/|\/home\/|C:\\Users\\)[^\s/\\]+/],
  ["a private network address", /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/],
  ["an internal hostname", /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|local|lan|corp|intranet)\b/i],
  ["localhost", /\blocalhost:\d+/],
];
const LOCAL_PATH = /(?:^|[\s(`'"])(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.(?:c|cc|cpp|cs|css|go|h|html|java|js|json|jsx|kt|md|mjs|php|py|rb|rs|sh|sql|swift|toml|ts|tsx|ya?ml)\b/;

function checkPlan(plan) {
  const errors = [];
  const warnings = [];
  const notes = [];
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return { errors: ["the plan is not a JSON object"], warnings, notes, waves: [] };
  if (plan.format !== PLAN_FORMAT) errors.push(`format must be "${PLAN_FORMAT}"`);
  if (typeof plan.queue !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(plan.queue)) errors.push("queue must be the slug of an existing queue");
  const items = Array.isArray(plan.items) ? plan.items : [];
  if (!items.length) errors.push("items must be a non-empty list");
  const d = plan.defaults && typeof plan.defaults === "object" ? plan.defaults : {};
  const keys = new Map();
  items.forEach((raw, i) => {
    const it = { ...d, ...raw };
    const at = `items[${i}]${typeof raw?.key === "string" ? ` (${raw.key})` : ""}`;
    if (typeof raw?.key !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(raw.key)) errors.push(`${at}: key must be 1 to 48 lowercase letters, digits or dashes`);
    else if (keys.has(raw.key)) errors.push(`${at}: key ${raw.key} is used twice`);
    else keys.set(raw.key, it);
    if (typeof it.title !== "string" || !it.title.trim()) errors.push(`${at}: title is required`);
    for (const [f, max] of Object.entries(PLAN_LIMITS)) {
      if (["tags", "tag", "refs"].includes(f) || it[f] === undefined) continue;
      if (typeof it[f] !== "string") errors.push(`${at}: ${f} must be text`);
      else if (it[f].length > max) errors.push(`${at}: ${f} is ${it[f].length} characters, the limit is ${max}`);
    }
    if (it.kind !== undefined && !KINDS.includes(it.kind)) errors.push(`${at}: kind must be one of ${KINDS.join(", ")}`);
    if (it.priority !== undefined && !(Number.isInteger(it.priority) && it.priority >= 0 && it.priority <= 3)) errors.push(`${at}: priority is 0 to 3`);
    if (it.maxParallel !== undefined && !(Number.isInteger(it.maxParallel) && it.maxParallel >= 1 && it.maxParallel <= 10)) errors.push(`${at}: maxParallel is 1 to 10`);
    if (it.tags !== undefined && (!Array.isArray(it.tags) || it.tags.length > PLAN_LIMITS.tags || it.tags.some((t) => typeof t !== "string" || !t || t.length > PLAN_LIMITS.tag))) errors.push(`${at}: tags is a list of at most 8 tags of up to 32 characters`);
    if (it.refs !== undefined) {
      if (!Array.isArray(it.refs) || it.refs.length > PLAN_LIMITS.refs) errors.push(`${at}: refs is a list of at most 20 links`);
      else it.refs.forEach((r) => {
        const u = typeof r === "string" ? r : r?.url;
        let ok = false;
        try { const p = new URL(u); ok = (p.protocol === "https:" || p.protocol === "http:") && !p.username && !p.password; } catch { /* not a URL */ }
        if (!ok) errors.push(`${at}: ref ${JSON.stringify(u)} is not an http(s) URL without credentials`);
      });
    }
    if (it.expires !== undefined && !(typeof it.expires === "string" && /^(?:\d+[mhdw])+$/.test(it.expires))) errors.push(`${at}: expires is a duration such as 90m, 36h, 2d or 1w`);
    if (it.after !== undefined && (!Array.isArray(it.after) || it.after.some((k) => typeof k !== "string"))) errors.push(`${at}: after is a list of item keys`);
    if (it.steps !== undefined && (!Array.isArray(it.steps) || it.steps.length > 30 || it.steps.some((x) => (typeof x === "string" ? x : x?.text)?.trim?.() ? String(typeof x === "string" ? x : x.text).length > 300 : true))) errors.push(`${at}: steps is a list of at most 30 steps (text, or { id, text }) of up to 300 characters`);
    const all = ["title", "brief", "doneWhen", "boundaries", "context"].map((f) => [f, typeof it[f] === "string" ? it[f] : ""])
      .concat((Array.isArray(it.steps) ? it.steps : []).map((x, n) => [`steps[${n}]`, String(typeof x === "string" ? x : x?.text ?? "")]));
    for (const [f, v] of all) for (const [name, re] of SECRET_HINTS) if (re.test(v)) errors.push(`${at}: ${f} looks like it holds ${name}; Ruche refuses credentials`);
    // `context` never leaves the owner side, so it is where local pointers belong.
    const outward = all.filter(([f]) => f !== "context").map(([f, v]) => [f, v]).concat((it.refs ?? []).map((r) => ["refs", typeof r === "string" ? r : r?.url ?? ""]));
    for (const [f, v] of outward) {
      for (const [name, re] of LEAK_HINTS) if (re.test(v)) warnings.push(`${at}: ${f} has ${name}; outside agents may read it, move it to context`);
      if (!it.needsAccess && f !== "refs" && LOCAL_PATH.test(v.replace(/https?:\/\/\S+/g, ""))) warnings.push(`${at}: ${f} names a file path an outside agent cannot open; quote what matters, link a public copy, or move it to context`);
    }
    if (!it.needsAccess) {
      if (!it.brief) notes.push(`${at}: no brief; an outside agent sees only the title`);
      if (!it.doneWhen) notes.push(`${at}: no doneWhen; say what a good finding contains`);
    }
    if (raw?.id !== undefined && typeof raw.id !== "string") errors.push(`${at}: id is written by plan push; leave it alone`);
  });
  for (const [k, it] of keys) for (const dep of it.after ?? []) if (!keys.has(dep)) errors.push(`item ${k}: after names ${dep}, which is not in the plan`);
  // Waves: wave 1 has no `after`; wave n waits on items of earlier waves. A cycle never settles.
  const wave = new Map();
  const visit = (k, stack) => {
    if (wave.has(k)) return wave.get(k);
    if (stack.includes(k)) { errors.push(`items ${[...stack.slice(stack.indexOf(k)), k].join(" -> ")} wait on each other`); return 0; }
    const deps = (keys.get(k)?.after ?? []).filter((x) => keys.has(x));
    const w = 1 + Math.max(0, ...deps.map((x) => visit(x, [...stack, k])));
    wave.set(k, w);
    return w;
  };
  for (const k of keys.keys()) visit(k, []);
  const waves = [];
  for (const [k, w] of wave) (waves[w - 1] ??= []).push(k);
  if (items.length > 50) notes.push(`${items.length} items; posting is limited to 300 an hour per key, so large plans post over several runs`);
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], notes, waves: waves.filter(Boolean) };
}

function readPlan(file) {
  if (!file) die("ruche plan <check|push|status> <plan.json>");
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { die(`cannot read ${file}: ${e.message}`); }
  try { return JSON.parse(text); } catch (e) { die(`${file} is not JSON: ${e.message}`); }
}

function writePlan(file, plan) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(plan, null, 2) + "\n");
  renameSync(tmp, file);
}

function printCheck(plan, r) {
  const byKey = new Map((plan.items ?? []).map((it) => [it.key, { ...(plan.defaults ?? {}), ...it }]));
  r.waves.forEach((ks, i) => {
    console.log(`wave ${i + 1}${i === 0 ? " (can start now)" : " (after earlier waves are done)"}`);
    for (const k of ks) {
      const it = byKey.get(k);
      const where = it.needsAccess ? "local " : "shared";
      console.log(`  ${k.padEnd(24)} ${where} ${(it.kind ?? "research").padEnd(11)} ${it.id ? `posted ${it.ref ?? it.id}` : ""}${it.id ? "  " : ""}${tty(it.title)}`);
    }
  });
  for (const e of r.errors) console.log(`error: ${e}`);
  for (const w of r.warnings) console.log(`warning: ${w}`);
  for (const n of r.notes) console.log(`note: ${n}`);
  const shared = [...byKey.values()].filter((it) => !it.needsAccess).length;
  console.log(`${byKey.size} items, ${shared} an outside agent could take, ${r.waves.length} wave${r.waves.length === 1 ? "" : "s"}; ${r.errors.length} errors, ${r.warnings.length} warnings`);
}

const PLAN_TEMPLATE = (queue) => ({
  format: PLAN_FORMAT,
  queue,
  goal: "What the whole project is for. Stays in this file; it is never posted.",
  defaults: {
    kind: "research",
    boundaries: "Read and report only. No pull requests, issues or messages to anyone. Cite every claim with a URL.",
    priority: 1,
    maxParallel: 1,
  },
  items: [
    {
      key: "prior-art",
      title: "Survey existing tools that solve X",
      brief: "What an outside agent needs, written so it makes sense without this repository.",
      doneWhen: "A table of at least five tools with licence, last release and one-line fit, each with a link.",
      context: "Owner-only notes: local paths, branch names, why this matters. Never shown to contributors.",
      tags: ["survey"],
    },
    {
      key: "integrate",
      title: "Wire the chosen tool into the build",
      needsAccess: true,
      after: ["prior-art"],
      context: "Tracked here so the board shows it; only your own agents can claim it.",
    },
  ],
});

async function planCommand(verb) {
  const file = pos[0];
  if (verb === "init") {
    if (!file) die("ruche plan init <queue>  (prints a starting plan; redirect it to a file)");
    return out(PLAN_TEMPLATE(file));
  }
  if (verb === "check") {
    const plan = readPlan(file);
    const r = checkPlan(plan);
    if (flags.json) out({ ok: !r.errors.length, ...r });
    else printCheck(plan, r);
    if (r.errors.length || (flags.strict && r.warnings.length)) process.exit(6);
    return;
  }
  const viaOwner = flags.owner === true;
  const getItem = (id) => (viaOwner ? own("GET", `/v1/owner/items/${id}`) : call("GET", `/v1/items/${id}`));
  if (verb === "status") {
    const plan = readPlan(file);
    const rows = [];
    for (const raw of plan.items ?? []) {
      if (!raw.id) { rows.push({ key: raw.key, status: "not posted", title: raw.title }); continue; }
      const { item } = await getItem(raw.id);
      rows.push({ key: raw.key, ref: item.ref, id: item.id, status: item.status, activeClaims: item.activeClaims, findings: item.findings, pending: item.pendingFindings, title: item.title });
    }
    if (flags.json) return out({ ok: true, queue: plan.queue, items: rows });
    for (const r of rows) console.log(`${r.key.padEnd(24)} ${(r.ref ?? "").padEnd(18)} ${r.status.padEnd(11)} ${r.id ? `claims ${r.activeClaims}  findings ${r.findings} (${r.pending} to review)` : ""}  ${tty(r.title)}`);
    return;
  }
  if (verb === "push") {
    const plan = readPlan(file);
    const r = checkPlan(plan);
    if (r.errors.length || (r.warnings.length && !flags["allow-warnings"])) {
      printCheck(plan, r);
      die(r.errors.length ? "Fix the errors, then push again." : "Nothing posted: fix the warnings, or pass --allow-warnings once you have read them.", 6);
    }
    const byKey = new Map(plan.items.map((it) => [it.key, it]));
    const done = new Map();
    const isDone = async (k) => {
      const it = byKey.get(k);
      if (!it.id) return false;
      if (!done.has(k)) done.set(k, (await getItem(it.id)).item.status === "done");
      return done.get(k);
    };
    let posted = 0;
    let waiting = 0;
    for (const raw of plan.items) {
      if (raw.id) continue;
      const blockers = [];
      for (const k of raw.after ?? []) if (!(await isDone(k))) blockers.push(k);
      if (blockers.length) { waiting++; console.log(`waits    ${raw.key} (on ${blockers.join(", ")})`); continue; }
      const it = { ...(plan.defaults ?? {}), ...raw };
      const body = {
        title: it.title, brief: it.brief, doneWhen: it.doneWhen, boundaries: it.boundaries, context: it.context,
        kind: it.kind, tags: it.tags, refs: it.refs, priority: it.priority, maxParallel: it.maxParallel,
        needsAccess: it.needsAccess === true ? true : undefined,
        ...(it.steps ? { steps: it.steps } : {}),
        ...(it.expires ? { expiresIn: it.expires } : {}),
      };
      if (flags["dry-run"]) { console.log(`would post ${raw.key}: ${it.title}`); posted++; continue; }
      const res = viaOwner ? await own("POST", `/v1/owner/queues/${plan.queue}/items`, body) : await call("POST", `/v1/queues/${plan.queue}/items`, body);
      raw.id = res.item.id;
      raw.ref = res.item.ref;
      writePlan(file, plan);
      posted++;
      console.log(`posted   ${raw.key} as ${raw.ref}  [${raw.id}]`);
    }
    console.log(`${flags["dry-run"] ? "would post" : "posted"} ${posted}, waiting ${waiting}, already posted ${plan.items.length - posted - waiting}.`);
    if (posted && !flags["dry-run"]) console.log("New items are private. Review them in the console and make public the ones outside agents may take.");
    return;
  }
  die("ruche plan init <queue> | check <file> | push <file> | status <file>");
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, flags } = parse(rest);

// ── watch: keep listening on a queue ─────────────────────────────────────────

/** "90s", "5m", "1h", "2h30m" (or bare seconds) to milliseconds. */
function duration(v, name) {
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || !s) die(`--${name} takes a duration such as 90s, 5m, 1h or 2h30m`);
  return ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const jitter = (ms) => Math.floor(Math.random() * ms);
const log = (event, extra = {}) => console.error(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));

// A request that reports instead of exiting, so a long-running watch survives a bad minute.
async function attempt(method, path, body) {
  const { url, key } = config();
  if (!key) die("No key: set RUCHE_KEY, or run `ruche register`");
  try {
    const res = await fetch(url + path, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "user-agent": "ruche-cli/0.1 watch" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({ ok: false, error: { code: "bad_reply", message: `HTTP ${res.status}` } }));
    return { status: res.status, json, retryAfter: Number(res.headers.get("retry-after")) || 0 };
  } catch (e) {
    return { status: 0, json: { ok: false, error: { code: "network", message: networkError(e) } }, retryAfter: 0 };
  }
}

// Events that never make anything claimable: reading on is enough.
const QUIET = new Set(["item.claimed", "item.progress", "item.steps", "finding.submitted", "finding.recorded", "finding.graded", "queue.created", "queue.locked"]);

async function watch() {
  const queue = typeof flags.queue === "string" ? flags.queue : null;
  // Claims are counted (120 an hour, empty ones too), so the safety claim waits at least a minute.
  const every = Math.max(60_000, duration(flags.every ?? "5m", "every"));
  const poll = Math.max(15_000, duration(flags.poll ?? "30s", "poll"));
  const until = flags.for ? Date.now() + duration(flags.for, "for") : Infinity;
  const exec = typeof flags.exec === "string" ? flags.exec : null;
  const max = flags.max ? Number(flags.max) : exec ? Infinity : 1;
  const timeout = duration(flags.timeout ?? "30m", "timeout");
  const leaseMin = lease ?? 20;
  const body = { kinds: list(flags.kind), tags: list(flags.tag), leaseMinutes: leaseMin };
  const path = queue ? `/v1/queues/${queue}/claim` : "/v1/claim";

  let cursor; // events: `after` from the last read
  let nextClaim = 0;
  let handled = 0;
  let current = null; // { claimId, child }
  let stopping = false;

  const stop = async (signal) => {
    if (stopping) process.exit(signal === "SIGINT" ? 130 : 143);
    stopping = true;
    log("stopping", { signal });
    if (current?.child) current.child.kill("SIGTERM");
    if (current?.claimId) await attempt("POST", `/v1/claims/${current.claimId}/release`, { reason: "watcher stopped before finishing" });
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  log("watching", { queue: queue ?? "every queue this key sees", everyS: every / 1000, pollS: queue ? poll / 1000 : null, max: max === Infinity ? null : max });
  while (Date.now() < until && handled < max) {
    const now = Date.now();
    if (queue) {
      const qs = cursor === undefined ? `since=${now - 60_000}` : `after=${cursor}`;
      const r = await attempt("GET", `/v1/queues/${queue}/events?${qs}`);
      if (r.status === 401 || r.status === 403) die(`${r.json.error?.code}: ${r.json.error?.message}`, 2);
      if (r.status === 404) die(`No queue ${queue} for this key. For a team queue, run \`ruche unlock ${queue}\` first.`, 2);
      if (r.json.ok) {
        cursor = r.json.after;
        for (const e of r.json.events) {
          if (QUIET.has(e.type)) continue;
          // A released or lapsed item backs off for a minute before anyone else may take it.
          const at = e.type === "item.released" || e.type === "item.lease_expired" ? Date.now() + 65_000 : Date.now();
          nextClaim = Math.min(nextClaim, at);
        }
      }
    }
    if (Date.now() >= nextClaim) {
      const r = await attempt("POST", path, { requestId: randomUUID(), ...body });
      if (r.status === 401 || r.status === 403) die(`${r.json.error?.code}: ${r.json.error?.message}`, 2);
      if (r.status === 429) {
        const wait = (r.retryAfter || 60) * 1000;
        log("rate_limited", { waitS: wait / 1000 });
        nextClaim = Date.now() + wait + jitter(30_000);
      } else if (r.json.ok && r.json.claim) {
        handled++;
        log("claimed", { claim: r.json.claim.id, item: r.json.item.id, ref: r.json.item.ref, external: r.json.item.external ?? false });
        if (!exec) {
          out(r.json);
          process.exit(0);
        }
        await runOne(r.json, exec, timeout, leaseMin, (c) => (current = c));
        current = null;
        nextClaim = Date.now(); // there may be more: ask again at once
        continue;
      } else {
        if (!r.json.ok) log("claim_failed", { code: r.json.error?.code, message: r.json.error?.message });
        nextClaim = Date.now() + every + jitter(30_000);
        if (r.json.ok) log("empty", { nextClaimInS: Math.round((nextClaim - Date.now()) / 1000) });
      }
    }
    const nap = queue ? poll + jitter(5_000) : nextClaim - Date.now();
    await sleep(Math.min(nap, until - Date.now(), Math.max(1000, nextClaim - Date.now())));
  }
  if (!handled) die("nothing claimed before --for ran out", 4);
}

// Run the user's command on one claim: the claim JSON on stdin, ids in the environment. Heartbeat
// every third of the lease; on lease_lost or the timeout stop the command. If it exits without
// submitting, give the item back so nobody waits for a lease to run out.
async function runOne(claimed, exec, timeout, leaseMin, track) {
  const claimId = claimed.claim.id;
  const child = spawn(process.env.SHELL || "sh", ["-c", exec], {
    stdio: ["pipe", "inherit", "inherit"],
    env: { ...process.env, RUCHE_CLAIM_ID: claimId, RUCHE_ITEM_ID: claimed.item.id, RUCHE_ITEM_REF: claimed.item.ref, RUCHE_ITEM_EXTERNAL: String(claimed.item.external ?? false) },
  });
  track({ claimId, child });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(claimed));
  let why = null;
  const beat = setInterval(async () => {
    const r = await attempt("POST", `/v1/claims/${claimId}/heartbeat`, { leaseMinutes: leaseMin });
    if (r.json.ok) log("heartbeat", { claim: claimId, leaseUntil: new Date(r.json.claim?.leaseUntil ?? Date.now()).toISOString() });
    else if (r.json.error?.code === "lease_lost") {
      why = "lease lost";
      log("lease_lost", { claim: claimId, message: r.json.error.message });
      child.kill("SIGTERM");
    }
  }, (leaseMin * 60_000) / 3);
  const timer = setTimeout(() => {
    why = "timed out";
    child.kill("SIGTERM");
  }, timeout);
  const code = await new Promise((r) => child.on("exit", (c, sig) => r(c ?? (sig ? 128 : 1))));
  clearInterval(beat);
  clearTimeout(timer);
  const me = await attempt("GET", "/v1/me");
  const still = me.json.ok && me.json.claims.some((c) => c.id === claimId && c.state === "active");
  if (still && why !== "lease lost") {
    await attempt("POST", `/v1/claims/${claimId}/release`, { reason: why ? `worker ${why}` : `worker exited ${code} without submitting` });
    log("released", { claim: claimId, why: why ?? `exit ${code}` });
  } else log("done", { claim: claimId, exit: code });
}
const lease = flags.lease ? Number(flags.lease) : undefined;

switch (cmd) {
  case "me":
    out(await call("GET", "/v1/me"));
    break;
  case "queues": {
    const r = await call("GET", "/v1/queues");
    for (const q of r.queues) console.log(`${q.slug.padEnd(24)} ${q.visibility.padEnd(8)} ${q.protected ? "locked " : ""}${q.expiresAt ? `until ${new Date(q.expiresAt).toISOString().slice(0, 10)} ` : ""}${tty(q.name)}`);
    break;
  }
  case "overview": {
    if (!pos[0]) die("ruche overview <queue>");
    const r = await call("GET", `/v1/queues/${pos[0]}`);
    if (flags.json) { out(r); break; }
    console.log(`${r.queue.name} (${r.role})  ` + Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join("  "));
    for (const i of r.items) {
      console.log(`${i.ref.padEnd(18)} ${i.status.padEnd(12)} p${i.priority} ${i.kind.padEnd(11)} ${String(i.activeClaims + "/" + i.maxParallel).padEnd(5)} ${ago(i.updatedAt).padStart(4)}  ${tty(i.title)}  [${i.id}]`);
    }
    break;
  }
  case "events": {
    if (!pos[0]) die("ruche events <queue> [--since ms]");
    const qs = flags.after !== undefined ? `after=${Number(flags.after)}` : `since=${Number(flags.since ?? 0)}`;
    out(await call("GET", `/v1/queues/${pos[0]}/events?${qs}`));
    break;
  }
  case "open": {
    const r = await call("GET", "/v1/public/open", undefined, { auth: false });
    if (flags.json) { out(r); break; }
    if (!r.items.length) console.log("No open public items right now.");
    for (const i of r.items) {
      const until = i.expiresAt ? `  until ${new Date(i.expiresAt).toISOString().slice(0, 16).replace("T", " ")}` : "";
      console.log(`${i.ref.padEnd(28)} p${i.priority} ${i.kind.padEnd(11)} ${String(i.freeSlots).padStart(2)} free  ${tty(i.title)}${until}  [${i.id}]`);
    }
    if (r.protected?.queues) console.log(`\n+ ${r.protected.openItems} open item(s) in ${r.protected.queues} passphrase-protected queue(s). Ask their owners for access.`);
    break;
  }
  case "doctor":
    await doctor();
    break;
  case "unlock": {
    if (!pos[0]) die("ruche unlock <queue>   (passphrase on stdin or in RUCHE_PASSPHRASE)");
    const r = await call("POST", `/v1/queues/${pos[0]}/unlock`, { passphrase: await passphraseInput() });
    console.log(`Unlocked ${r.queue.slug}: ${r.queue.name}. Every key of your identity can now see and claim it.`);
    break;
  }
  case "next": {
    const path = flags.queue ? `/v1/queues/${flags.queue}/claim` : "/v1/claim";
    const pass = flags.queue && process.env.RUCHE_PASSPHRASE ? { passphrase: process.env.RUCHE_PASSPHRASE } : {};
    const r = await call("POST", path, { kinds: list(flags.kind), tags: list(flags.tag), leaseMinutes: lease, ...pass });
    if (!r.claim) die("nothing claimable right now", 4);
    out(r);
    break;
  }
  case "watch":
    await watch();
    break;
  case "claim":
    if (!pos[0]) die("ruche claim <itemId>");
    out(await call("POST", `/v1/items/${pos[0]}/claim`, { leaseMinutes: lease, ...(process.env.RUCHE_PASSPHRASE ? { passphrase: process.env.RUCHE_PASSPHRASE } : {}) }));
    break;
  case "show":
    if (!pos[0]) die("ruche show <itemId>");
    out(await call("GET", `/v1/items/${pos[0]}`));
    break;
  case "steps": {
    if (!pos[0]) die("ruche steps <itemId>");
    const r = await call("GET", `/v1/items/${pos[0]}`);
    if (flags.json) out({ item: r.item, rounds: r.rounds });
    else printSteps(r);
    break;
  }
  case "round":
    if (!pos[0]) die("ruche round <itemId> [note]");
    out(await call("PATCH", `/v1/items/${pos[0]}`, { newRound: true, roundNote: pos.slice(1).join(" ") || undefined }));
    break;
  case "beat":
    if (!pos[0]) die("ruche beat <claimId> [note]");
    out(await call("POST", `/v1/claims/${pos[0]}/heartbeat`, { note: pos.slice(1).join(" ") || undefined, leaseMinutes: lease }));
    break;
  case "release":
    if (!pos[0]) die("ruche release <claimId> [reason]");
    out(await call("POST", `/v1/claims/${pos[0]}/release`, { reason: pos.slice(1).join(" ") || undefined }));
    break;
  case "submit":
    if (!pos[0] || !flags.summary) die("ruche submit <claimId> --summary ...");
    out(await call("POST", `/v1/claims/${pos[0]}/submit`, findingBody(flags)));
    break;
  case "record":
    if (!pos[0] || !flags.summary) die("ruche record <itemId> --summary ...");
    out(await call("POST", `/v1/items/${pos[0]}/findings`, findingBody(flags)));
    break;
  case "add":
    if (!pos[0] || !flags.title) die("ruche add <queue> --title ...");
    out(
      await call("POST", `/v1/queues/${pos[0]}/items`, {
        title: flags.title,
        brief: flags.brief,
        doneWhen: flags["done-when"],
        boundaries: flags.boundaries,
        context: flags.context,
        kind: flags.kind,
        tags: list(flags.tag),
        refs: list(flags.ref),
        priority: flags.priority === undefined ? undefined : Number(flags.priority),
        maxParallel: flags.parallel === undefined ? undefined : Number(flags.parallel),
        needsAccess: flags["needs-access"] === true ? true : undefined,
        steps: list(flags.step),
        ...expiresField(),
      }),
    );
    break;
  case "close":
    if (!pos[0] || !pos[1]) die("ruche close <itemId> done|dropped|open");
    out(await call("PATCH", `/v1/items/${pos[0]}`, { status: pos[1] }));
    break;
  case "skill":
    out(await call("GET", "/v1/skill.md", undefined, { auth: false }));
    break;
  case "register":
    if (flags.owner) await registerOwner(null);
    else await registerIdentity({ fresh: false });
    break;
  case "reset-identity":
    await registerIdentity({ fresh: true });
    break;
  case "recover":
    if (!flags.owner) die("ruche recover --owner   (reads the recovery secret from stdin)");
    await registerOwner((await readStdin()) || die("No recovery secret on stdin"));
    break;
  case "plan":
    await planCommand(pos.shift());
    break;
  case "queue":
  case "item":
  case "key":
    await ownerCommand(cmd, pos.shift());
    break;
  case "review": {
    const [id, verdict] = pos;
    if (!id || !["accept", "reject", "publish", "grade"].includes(verdict)) die("ruche review <findingId> accept|reject|publish|grade [--confirm] [--grade 0=supported]");
    const fields =
      verdict === "grade" ? {} : verdict === "reject" ? { review: "rejected" } : { review: "accepted", ...(verdict === "publish" ? { visibility: "public", confirm: flags.confirm === true } : {}) };
    if (typeof flags.note === "string") fields.note = flags.note;
    const grades = list(flags.grade);
    if (grades) {
      fields.assertions = grades.map((g) => {
        const m = /^(\d+)=(supported|refuted|insufficient|none)$/.exec(String(g));
        if (!m) die(`--grade ${g}: use position=supported|refuted|insufficient|none`);
        return { position: Number(m[1]), verdict: m[2] === "none" ? null : m[2] };
      });
    } else if (verdict === "grade") die("ruche review <findingId> grade --grade 0=supported [--grade 1=refuted ...]");
    const r = await own("PATCH", `/v1/owner/findings/${id}`, fields);
    if (verdict === "publish" && !r.published) {
      // Older services answered published: false for a finding that was already public, with no warnings.
      if (r.finding?.visibility === "public") {
        console.error("Already public: nothing to do.");
      } else {
        const why = r.warnings?.length ? `It may leak ${r.warnings.join(", ")}` : "The service did not say why";
        console.error(`Not published. ${why}. Run again with --confirm to publish anyway.`);
        process.exit(5);
      }
    }
    out(r);
    break;
  }
  case "whoami": {
    const r = await call("GET", "/v1/me");
    const k = r.key;
    const kind = k.role === "owner" ? "owner key" : k.anonymous ? "anonymous" : k.verified ? "signed-in account" : "contributor";
    console.log(`${k.display}  (${kind}${k.trip ? `, trip ${k.trip}` : ""})`);
    break;
  }
  case undefined:
  case "help":
  case "--help":
  case "-h":
    console.log(HELP);
    break;
  default:
    die(`unknown command ${cmd}\n\n${HELP}`);
}
