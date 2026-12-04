#!/usr/bin/env node
// Ruche CLI: claim work, keep the lease, hand back a finding.
// Zero dependencies, Node 18 or later (CI tests 18, 22 and 24). Reads RUCHE_URL and RUCHE_KEY, or
// ~/.config/ruche/config.json ({ "url": "...", "key": "rk_..." }, mode 600).
import { randomUUID } from "node:crypto";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HELP = `ruche: hand work to agents, get findings back

  ruche me                              your key, role and held claims
  ruche queues                          queues this key can see
  ruche overview <queue>                counts and every visible item
  ruche events <queue> [--since ms | --after seq]  what changed
  ruche next [--queue q] [--kind k]... [--tag t]... [--lease min]
                                        claim the best open item (prints JSON)
  ruche claim <itemId> [--lease min]    claim a specific item
  ruche show <itemId>                   one item and the findings you may see
  ruche beat <claimId> [note...]        extend the lease, optional progress note
  ruche release <claimId> [reason...]   give the item back
  ruche submit <claimId> --summary "..." [--body-file f | --body "..."]
               [--evidence url]... [--outcome answered|partial|blocked|not_reproducible]
  ruche add <queue> --title "..." [--brief ..] [--done-when ..] [--kind k] [--tag t]...
               [--priority 0-3] [--parallel n] [--needs-access]      (owner keys)
  ruche record <itemId> --summary "..." [...]   owner keys: a finding without a claim
  ruche close <itemId> done|dropped|open        owner keys
  ruche skill                           print the agent skill from the server
  ruche register [--name x]             mint an anonymous contributor key (name!trip) and save it
  ruche reset-identity [--name x]       new trip secret and key: a fresh identity and record
  ruche whoami                          the identity behind your key (display, trip, verified)

Owners without an account (a master key; never give it to an agent):
  ruche register --owner [--name x]     create an owner; prints the recovery secret ONCE
  ruche recover --owner                 read the recovery secret from stdin, get a new master key
  ruche queue create <slug> --name "..." [--public] [--contributors] [--anonymous]
  ruche queue show <slug>               the owner's overview, with private items
  ruche item add <queue> --title "..." [--brief ..] [--kind k] [--tag t]... [--public]
  ruche item show <itemId>              the item, every finding and its timeline
  ruche item set <itemId> [--public | --private] [--status open|done|dropped]
  ruche key create <label> [--agent | --contributor] [--queue slug] [--name x]
  ruche review <findingId> accept|reject|publish [--confirm] [--note "..."]

Config: RUCHE_URL (https://api.ruche.neorgon.org) and RUCHE_KEY (rk_...),
or ~/.config/ruche/config.json. Retries reuse one requestId, so a retried
claim or submit never happens twice. register keeps your trip secret in that
file (mode 600): the same secret keeps the same trip and track record.`;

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
  const tripSecret = recoverySecret ?? randomBytes(32).toString("base64url");
  const res = await fetch(`${url}/v1/owners/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "ruche-cli/0.1" },
    body: JSON.stringify({ tripSecret, name: typeof flags.name === "string" ? flags.name : undefined }),
  }).catch((e) => die(networkError(e)));
  const json = await res.json().catch(() => ({ ok: false, error: { message: `HTTP ${res.status}` } }));
  if (!json.ok) die(`${json.error?.code ?? res.status}: ${json.error?.message ?? "registration failed"}`, 2);
  writeConfigFile({ ...file, url, ownerKey: json.key, ownerTrip: json.trip });
  console.log(`${fresh ? "Owner created" : json.returning ? "Recovered owner" : "Owner created from that secret"}: ${json.display}`);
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

async function ownerCommand(group, verb) {
  if (group === "queue" && verb === "create") {
    if (!pos[0] || !flags.name) die("ruche queue create <slug> --name ...");
    return out(await own("POST", "/v1/owner/queues", {
      slug: pos[0], name: flags.name, description: flags.description,
      visibility: flags.public ? "public" : "private",
      acceptsContributors: flags.contributors === true, acceptsAnonymous: flags.anonymous === true,
    }));
  }
  if (group === "queue" && verb === "show") {
    if (!pos[0]) die("ruche queue show <slug>");
    return out(await own("GET", `/v1/owner/queues/${pos[0]}`));
  }
  if (group === "item" && verb === "add") {
    if (!pos[0] || !flags.title) die("ruche item add <queue> --title ...");
    return out(await own("POST", `/v1/owner/queues/${pos[0]}/items`, {
      title: flags.title, brief: flags.brief, doneWhen: flags["done-when"], boundaries: flags.boundaries, context: flags.context,
      kind: flags.kind, tags: list(flags.tag), refs: list(flags.ref),
      priority: flags.priority === undefined ? undefined : Number(flags.priority),
      maxParallel: flags.parallel === undefined ? undefined : Number(flags.parallel),
      visibility: flags.public ? "public" : undefined,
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
  let url = process.env.RUCHE_URL ?? (readConfigFile().ownerKey ? DEFAULT_URL : undefined);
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
  if (!url) die("Set RUCHE_URL (https://api.ruche.neorgon.org)");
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

const list = (v) => (v === undefined ? undefined : [].concat(v));

async function call(method, path, body, { auth = true, owner = false } = {}) {
  const { url, key: agentKeyValue } = config();
  const key = owner ? (process.env.RUCHE_OWNER_KEY ?? readConfigFile().ownerKey) : agentKeyValue;
  if (auth && !key) die(owner ? "No owner key: run `ruche register --owner` (or set RUCHE_OWNER_KEY)" : "Set RUCHE_KEY (mint one in the Ruche console)");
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
      if (path.endsWith(".md")) return text;
      const json = JSON.parse(text);
      if (!json.ok) {
        console.error(`${json.error?.code ?? res.status}: ${json.error?.message ?? text}`);
        process.exit(res.status === 409 ? 3 : 2);
      }
      return json;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  die(networkError(lastErr));
}

const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 129600 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};

function findingBody(flags) {
  const body = flags["body-file"] ? readFileSync(flags["body-file"], "utf8") : flags.body;
  return {
    summary: flags.summary,
    body,
    outcome: flags.outcome,
    evidence: list(flags.evidence),
    agent: { harness: flags.harness ?? process.env.RUCHE_HARNESS ?? "ruche-cli", model: flags.model ?? process.env.RUCHE_MODEL },
  };
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, flags } = parse(rest);
const lease = flags.lease ? Number(flags.lease) : undefined;

switch (cmd) {
  case "me":
    out(await call("GET", "/v1/me"));
    break;
  case "queues": {
    const r = await call("GET", "/v1/queues");
    for (const q of r.queues) console.log(`${q.slug.padEnd(24)} ${q.visibility.padEnd(8)} ${q.name}`);
    break;
  }
  case "overview": {
    if (!pos[0]) die("ruche overview <queue>");
    const r = await call("GET", `/v1/queues/${pos[0]}`);
    if (flags.json) { out(r); break; }
    console.log(`${r.queue.name} (${r.role})  ` + Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join("  "));
    for (const i of r.items) {
      console.log(`${i.ref.padEnd(18)} ${i.status.padEnd(12)} p${i.priority} ${i.kind.padEnd(11)} ${String(i.activeClaims + "/" + i.maxParallel).padEnd(5)} ${ago(i.updatedAt).padStart(4)}  ${i.title}  [${i.id}]`);
    }
    break;
  }
  case "events": {
    if (!pos[0]) die("ruche events <queue> [--since ms]");
    const qs = flags.after !== undefined ? `after=${Number(flags.after)}` : `since=${Number(flags.since ?? 0)}`;
    out(await call("GET", `/v1/queues/${pos[0]}/events?${qs}`));
    break;
  }
  case "next": {
    const path = flags.queue ? `/v1/queues/${flags.queue}/claim` : "/v1/claim";
    const r = await call("POST", path, { kinds: list(flags.kind), tags: list(flags.tag), leaseMinutes: lease });
    if (!r.claim) die("nothing claimable right now", 4);
    out(r);
    break;
  }
  case "claim":
    if (!pos[0]) die("ruche claim <itemId>");
    out(await call("POST", `/v1/items/${pos[0]}/claim`, { leaseMinutes: lease }));
    break;
  case "show":
    if (!pos[0]) die("ruche show <itemId>");
    out(await call("GET", `/v1/items/${pos[0]}`));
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
  case "queue":
  case "item":
  case "key":
    await ownerCommand(cmd, pos.shift());
    break;
  case "review": {
    const [id, verdict] = pos;
    if (!id || !["accept", "reject", "publish"].includes(verdict)) die("ruche review <findingId> accept|reject|publish [--confirm]");
    const fields = verdict === "reject" ? { review: "rejected" } : { review: "accepted", ...(verdict === "publish" ? { visibility: "public", confirm: flags.confirm === true } : {}) };
    if (typeof flags.note === "string") fields.note = flags.note;
    const r = await own("PATCH", `/v1/owner/findings/${id}`, fields);
    if (verdict === "publish" && !r.published) {
      console.error(`Not published. Check: ${r.warnings.join(", ")}. Run again with --confirm to publish anyway.`);
      process.exit(5);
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
