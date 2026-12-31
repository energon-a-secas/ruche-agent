// The CLI's 0.3.0 commands (version, status, export, erase, the chain check) against a small
// fake of the service inside this file. The fake answers what the 0.3.0 contract says a deployment
// answers, and in "old" mode what production answers today: health 0.1.0 with no protocol and no
// features, and 404 not_a_route on every route that came later. No network, no dependencies.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../cli/ruche.mjs", import.meta.url));
const CLIENT = /const VERSION = "([^"]+)"/.exec(readFileSync(cli, "utf8"))[1];
const MASTER = `rk_${"M".repeat(32)}`;
const AGENT = `rk_${"a".repeat(32)}`;
const TRIP_SECRET = "trip-secret-for-the-fake-0123456789abcdef";
const FEATURES = ["panal", "verify", "lending", "export", "erase", "status", "pulse", "agentqueues", "asks"];
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// The chain as the service writes it: sha256 over prevHash|seq|type|itemId|actor|detail|at.
function chain(rows) {
  let prev = "genesis";
  return rows.map((r, i) => {
    const e = { seq: i + 1, at: 1797156000000 + i * 1000, type: r.type, itemId: r.itemId ?? null, actor: r.actor, detail: r.detail ?? null, public: false, prevHash: prev };
    e.hash = sha256([e.prevHash, e.seq, e.type, e.itemId ?? "", e.actor, e.detail ?? "", e.at].join("|"));
    prev = e.hash;
    return e;
  });
}

const EVENTS = {
  alpha: chain([
    { type: "queue.created", actor: "owner" },
    { type: "item.created", itemId: "item_alpha_1", actor: "owner", detail: "Survey the parsers" },
    { type: "item.claimed", itemId: "item_alpha_1", actor: "scout!abcdefghij" },
    { type: "item.progress", itemId: "item_alpha_1", actor: "scout!abcdefghij", detail: "halfway | with a pipe" },
    { type: "finding.submitted", itemId: "item_alpha_1", actor: "scout!abcdefghij", detail: "answered" },
    { type: "finding.accepted", itemId: "item_alpha_1", actor: "owner" },
    { type: "item.created", itemId: "item_alpha_2", actor: "owner", detail: "Read the changelog" },
  ]),
  beta: chain([{ type: "queue.created", actor: "owner" }]),
};
// Alpha again, with a title that repeats the owner's key: the server chained it with the key in it.
const KEYED = chain([
  { type: "queue.created", actor: "owner" },
  { type: "item.created", itemId: "item_alpha_1", actor: "owner", detail: `#1 pasted by mistake: ${MASTER}` },
  { type: "item.claimed", itemId: "item_alpha_1", actor: "scout!abcdefghij" },
]);
const ITEMS = {
  alpha: [
    { id: "item_alpha_1", ref: "alpha#1", title: "Survey the parsers", context: "an owner-only note" },
    { id: "item_alpha_2", ref: "alpha#2", title: "Read the changelog", context: null },
  ],
  beta: [],
};
const PARTS = ["queues", "items", "findings", "assertions", "events", "claims", "rounds", "ledger", "keys", "standing", "reliability", "facts"];
// What the queue's own row says of its chain: the events as they were logged, whatever a test does
// to the rows that are served afterwards.
const logged = (slug) => (fake.keyInEvent && slug === "alpha" ? KEYED : EVENTS[slug]);
const queueRow = (slug) => ({ slug, name: slug === "alpha" ? "Alpha" : "Beta", eventSeq: logged(slug).length, eventHead: logged(slug).at(-1).hash, counts: { items: ITEMS[slug].length, findings: slug === "alpha" ? 1 : 0, events: logged(slug).length } });

// What the tests turn: an old deployment, a changed event, a chain written again whole, events cut
// from the end, a row or an event that repeats a key, a newer part, a time no clock shows.
const fresh = () => ({
  old: false, degraded: false, flip: null, forge: null, cut: null, echoKey: false, keyInEvent: false, statusTime: 1797156000000, extraParts: [], requests: [], erasures: [],
  // Something that is not Ruche behind the health check, and a status route that refuses.
  notRuche: false, statusDown: 0,
  // The claims GET /v1/me lists as held, the findings filed by request id, and a busy /v1/me.
  held: [], filed: new Map(), meBusy: false,
  // An events feed whose head keeps moving away: "garbage" rows, or a "valid" chain with no end.
  endless: null,
  // An export part that is never answered (onHold is told when it is asked for), or is refused.
  holdPart: null, onHold: null, failPart: null,
  // Findings the owner reviews: one with nothing to flag, one the leak check flags, one already
  // public, and one held back with no reason given (a service that says nothing).
  findings: {
    finding_clean: { review: "pending", visibility: "private", leaks: [] },
    finding_leaky: { review: "pending", visibility: "private", leaks: ["an email address"] },
    finding_public: { review: "accepted", visibility: "public", leaks: [] },
    finding_silent: { review: "pending", visibility: "private", leaks: [], silent: true },
  },
});
const fake = fresh();
const reset = () => Object.assign(fake, fresh());

// A queue's events as they are served, to the export and to the owner's feed alike.
function servedEvents(slug) {
  let rows = logged(slug);
  if (fake.flip?.slug === slug) rows = rows.map((e) => (fake.flip.seq === e.seq ? { ...e, detail: `${e.detail ?? ""}!` } : e));
  // One detail changed and every hash after it computed again: each link holds, the head does not.
  if (fake.forge?.slug === slug) rows = chain(rows.map((e) => (fake.forge.seq === e.seq ? { ...e, detail: "written again" } : e)));
  if (fake.cut?.slug === slug) rows = rows.slice(0, rows.length - fake.cut.rows);
  return rows;
}

// Alpha's chain as it was logged, then one that goes on for as long as it is asked for.
const ENDLESS = [...EVENTS.alpha];
function endlessRows(from, count) {
  while (ENDLESS.length < from + count) {
    const prev = ENDLESS.at(-1);
    const e = { seq: prev.seq + 1, at: prev.at + 1000, type: "item.progress", itemId: "item_alpha_1", actor: "scout!abcdefghij", detail: null, public: false, prevHash: prev.hash };
    e.hash = sha256([e.prevHash, e.seq, e.type, e.itemId, e.actor, "", e.at].join("|"));
    ENDLESS.push(e);
  }
  return ENDLESS.slice(from, from + count);
}

function partRows(part, slug, auth) {
  if (part === "queues") return ["alpha", "beta"].map((s) => ({ ...queueRow(s), visibility: "private", createdAt: 1797156000000 }));
  if (part === "items") return ITEMS[slug];
  if (part === "events") return servedEvents(slug);
  if (part === "findings") return slug === "alpha" ? [{ id: "finding_1", itemId: "item_alpha_1", summary: "Three parsers compared", reviewNote: fake.echoKey ? `the caller sent ${auth}` : "a note only the owner reads" }] : [];
  if (part === "keys") return [{ id: "key_1", label: "laptop", role: "owner", prefix: "rk_aaaaaa", createdAt: 1797156000000 }];
  if (part === "future-rows") return slug ? [{ id: `${slug}-future` }] : null;
  return [];
}

let server;
let base = "";

before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url, "http://fake");
    const path = url.pathname;
    const auth = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    fake.requests.push({ method: req.method, path, search: url.search, auth, agent: req.headers["user-agent"], body: raw });
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const ok = (body) => send(200, { ok: true, ...body });
    const refuse = (status, code, message) => send(status, { ok: false, error: { code, message } });
    const notARoute = () => refuse(404, "not_a_route", `No route ${path}; GET /v1/skill.md describes the API`);
    const body = () => (raw ? JSON.parse(raw) : {});

    if (req.method === "GET" && path === "/v1/health") {
      if (fake.notRuche) return ok({ service: "something-else", time: 1 });
      return fake.old ? ok({ service: "ruche", version: "0.1.0", time: 1 }) : ok({ service: "ruche", version: "0.3.0", protocol: "ruche/1", features: FEATURES, time: 1 });
    }
    // Routes every deployment has.
    if (req.method === "GET" && path === "/v1/me") {
      if (fake.meBusy) return refuse(429, "rate_limited", "Too many requests");
      return auth === AGENT ? ok({ key: { prefix: "rk_aaaaaa", display: "scout!abcdefghij", role: "contributor", anonymous: true }, claims: fake.held }) : refuse(401, "unauthorized", "Unknown key");
    }
    // Submit and record as the service answers them: a request id this key has used before is
    // answered with the finding it filed then, whatever claim or item the path names.
    const submitTo = /^\/v1\/claims\/([a-z0-9_]+)\/submit$/.exec(path)?.[1];
    const recordOn = /^\/v1\/items\/([a-z0-9_]+)\/findings$/.exec(path)?.[1];
    if (req.method === "POST" && (submitTo || recordOn)) {
      const b = body();
      const prior = fake.filed.get(b.requestId);
      if (prior) return ok({ finding: prior, replayed: true });
      const claim = fake.held.find((c) => c.id === submitTo);
      if (submitTo && !claim) return refuse(409, "conflict", "This claim already has a finding; claim the item again to add another");
      const finding = { id: `finding_${fake.filed.size + 1}`, itemId: claim?.itemId ?? recordOn, summary: b.summary, review: "pending" };
      fake.filed.set(b.requestId, finding);
      fake.held = fake.held.filter((c) => c !== claim);
      return ok({ finding, replayed: false });
    }
    // Claiming: a deployment that serves lending sends "budget" on every item (null when unpriced);
    // an older one has no such field, and takes no account of the caps in the body.
    if (req.method === "POST" && path === "/v1/claim") {
      return ok({ claim: { id: "claim_12345678", state: "active", leaseUntil: 1797157200000 }, item: { id: "item_alpha_1", ref: "alpha#1", title: "Survey the parsers", ...(fake.old ? {} : { budget: null }) }, replayed: false });
    }
    if (req.method === "POST" && path === "/v1/claims/claim_12345678/release") return ok({ claim: { id: "claim_12345678", state: "released" } });
    // Review and publish, a route every deployment has. published is where the finding stands
    // after the call, and alreadyPublic (from 0.3.0) marks one that was public before it too. An
    // older deployment answered published: false for that one, with no warnings.
    const reviewed = /^\/v1\/owner\/findings\/([a-z_]+)$/.exec(path)?.[1];
    if (req.method === "PATCH" && reviewed) {
      if (auth !== MASTER) return refuse(auth ? 403 : 401, auth ? "forbidden" : "unauthorized", "The owner routes take a master key");
      const f = fake.findings[reviewed];
      if (!f) return refuse(404, "not_found", "No such finding");
      const b = body();
      const before = f.visibility;
      let warnings = [];
      if (b.review) f.review = b.review;
      if (b.visibility === "public" && before !== "public") {
        warnings = f.leaks;
        if (b.confirm === true || (!warnings.length && !f.silent)) f.visibility = "public";
      }
      if (b.visibility === "private") f.visibility = "private";
      const published = f.visibility === "public";
      const finding = { id: reviewed, review: f.review, visibility: f.visibility };
      if (fake.old) return ok({ finding, warnings: published ? [] : warnings, published: published && before !== "public" });
      return ok({ finding, warnings: published ? [] : warnings, published, alreadyPublic: published && before === "public" });
    }
    // The owner's queue and its events feed, three events a page: what `ruche queue chain` reads.
    const owned = /^\/v1\/owner\/queues\/([a-z0-9-]+)(\/events)?$/.exec(path);
    if (req.method === "GET" && owned) {
      if (auth !== MASTER) return refuse(auth ? 403 : 401, auth ? "forbidden" : "unauthorized", "The owner routes take a master key");
      const [, slug, feed] = owned;
      if (!EVENTS[slug]) return refuse(404, "not_found", "No such queue");
      const row = queueRow(slug);
      if (!feed) return ok({ queue: { slug, name: row.name, visibility: "private", events: row.eventSeq, eventHead: row.eventHead } });
      const from = Number(url.searchParams.get("after") ?? 0);
      if (fake.endless === "garbage") return ok({ events: [{ seq: "x" }], after: from + 1, head: from + 1000 });
      if (fake.endless === "valid") {
        const count = Number(url.searchParams.get("limit") ?? 200);
        return ok({ events: endlessRows(from, count), after: from + count, head: from + count + 1000 });
      }
      const page = servedEvents(slug).filter((e) => e.seq > from).slice(0, 3);
      return ok({ events: page, after: page.length ? page.at(-1).seq : from, head: row.eventSeq });
    }
    if (fake.old) return notARoute();

    if (req.method === "GET" && path === "/v1/public/status") {
      if (fake.statusDown) return refuse(fake.statusDown, "unavailable", "try again");
      return ok({
        status: fake.degraded ? "degraded" : "ok",
        version: "0.3.0",
        checks: [{ id: "database", ok: true }, { id: "reaper", ok: true, lagSeconds: 12 }, { id: "verify_expiry", ok: true, lagSeconds: 0 }, { id: "watcher", ok: !fake.degraded, lagSeconds: fake.degraded ? 5400 : 340 }],
        time: fake.statusTime,
      });
    }
    if (path.startsWith("/v1/owner/") && auth !== MASTER) return refuse(auth ? 403 : 401, auth ? "forbidden" : "unauthorized", "The owner routes take a master key");
    if (req.method === "GET" && path === "/v1/owner/export") {
      return ok({ format: "ruche-export/1", version: "0.3.0", generatedAt: 1797156009000, owner: "keeper!ownerowner", queues: ["alpha", "beta"].map(queueRow), parts: [...PARTS, ...fake.extraParts] });
    }
    const part = /^\/v1\/owner\/export\/([a-z-]+)$/.exec(path)?.[1];
    if (req.method === "GET" && part) {
      const slug = url.searchParams.get("queue");
      const perQueue = ["items", "findings", "assertions", "events", "claims", "rounds", "ledger", "future-rows"].includes(part);
      if (perQueue && !slug) return refuse(400, "bad_request", `The part ${part} needs ?queue=`);
      if (slug && !EVENTS[slug]) return refuse(404, "not_found", "No such queue");
      if (fake.failPart === part) return refuse(401, "unauthorized", "Unknown key");
      // Never answered: the connection stays open until the client goes away.
      if (fake.holdPart === part) return fake.onHold?.();
      const rows = partRows(part, perQueue ? slug : null, auth);
      // Three rows a page, so every part of any size is walked by cursor.
      const from = Number(Buffer.from(url.searchParams.get("cursor") ?? "", "base64url").toString() || 0);
      const next = from + 3 < rows.length ? Buffer.from(String(from + 3)).toString("base64url") : null;
      return ok({ part, queue: perQueue ? slug : null, rows: rows.slice(from, from + 3), cursor: next });
    }
    const receipt = (kind, subject, extra = {}) => {
      const r = { id: `erasure_${fake.erasures.length + 1}`, kind, subject: sha256(subject), eventSeq: null, eventHead: null, requestedAt: 1797156100000, doneAt: null, counts: null, ...extra };
      fake.erasures.unshift(r);
      return r;
    };
    const eraseQueue = /^\/v1\/owner\/queues\/([a-z0-9-]+)\/erase$/.exec(path)?.[1];
    if (req.method === "POST" && eraseQueue) {
      if (!EVENTS[eraseQueue]) return refuse(404, "not_found", "No such queue");
      if (body().confirm !== eraseQueue) return refuse(400, "bad_request", "confirm must be the queue's slug");
      return ok({ receipt: receipt("queue", `queue:${eraseQueue}`, { eventSeq: EVENTS[eraseQueue].length, eventHead: EVENTS[eraseQueue].at(-1).hash }) });
    }
    if (req.method === "POST" && path === "/v1/owner/erase") {
      if (body().confirm !== "erase my account") return refuse(400, "bad_request", 'confirm must be "erase my account"');
      return ok({ receipt: receipt("owner", "owner:keeper") });
    }
    if (req.method === "GET" && path === "/v1/owner/erasures") {
      return ok({ erasures: [...fake.erasures, { id: "erasure_0", kind: "queue", subject: sha256("queue:old"), eventSeq: 4, eventHead: "f".repeat(64), requestedAt: 1797036000000, doneAt: 1797036060000, counts: { items: 2, findings: 1, events: 4 } }] });
    }
    if (path.startsWith("/v1/me/") && auth !== AGENT) return refuse(401, "unauthorized", "Unknown key");
    if (req.method === "GET" && path === "/v1/me/export") {
      return ok({ format: "ruche-export/1", kind: "identity", key: { display: "scout!abcdefghij", role: "contributor", anonymous: true }, claims: [{ id: "claim_1", state: "submitted" }], findings: [{ id: "finding_1", summary: "Three parsers compared" }], verifications: [], unlocks: [], truncated: false });
    }
    if (req.method === "POST" && path === "/v1/me/erase") {
      const b = body();
      if (b.confirm !== "erase my identity") return refuse(400, "bad_request", 'confirm must be "erase my identity"');
      if (b.tripSecret !== TRIP_SECRET) return refuse(403, "forbidden", "The trip secret does not derive this key's trip");
      return ok({ receipt: receipt("identity", "trip:abcdefghij") });
    }
    return notARoute();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

// The CLI as a child process, with stdin a pipe (no terminal). Never throws: { code, stdout, stderr }.
const tmp = mkdtempSync(join(tmpdir(), "ruche-dataout-"));
const emptyHome = join(tmp, "empty");
mkdirSync(emptyHome);
function ruche(args, env = {}, home = emptyHome, opts = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH, HOME: home, RUCHE_URL: base, ...env }, ...opts }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
    );
    child.stdin.end();
  });
}
const asOwner = (args, env = {}, ...rest) => ruche(args, { RUCHE_OWNER_KEY: MASTER, ...env }, ...rest);
const asAgent = (args, env = {}, ...rest) => ruche(args, { RUCHE_KEY: AGENT, ...env }, ...rest);
const feature = (name) => `This deployment (version 0.1.0) does not serve ${name} yet.`;

test("version --server reads what the deployment reports; an old one lists nothing", async () => {
  reset();
  const now = await ruche(["version", "--server"]);
  assert.equal(now.code, 0);
  assert.match(now.stdout, new RegExp(`^ruche ${CLIENT.replaceAll(".", "\\.")} \\(protocol ruche/1\\)`));
  assert.match(now.stdout, /version {3}0\.3\.0/);
  assert.match(now.stdout, /protocol {2}ruche\/1/);
  assert.match(now.stdout, /features {2}panal, verify, lending, export, erase, status, pulse/);
  assert.doesNotMatch(now.stdout, /not yet/);
  fake.old = true;
  const old = JSON.parse((await ruche(["version", "--server", "--json"])).stdout);
  assert.deepEqual(old, { client: { version: CLIENT, protocol: "ruche/1" }, server: { url: base, reachable: true, version: "0.1.0", protocol: null, features: [] } });
  assert.match((await ruche(["version", "--server"])).stdout, /not yet {3}panal, verify, lending, export, erase, status, pulse/);
  // Every request names the one client version.
  assert.deepEqual([...new Set(fake.requests.map((r) => r.agent))], [`ruche-cli/${CLIENT}`]);
});

test("status prints each check and exits 0 when ok, 1 when degraded, and falls back on an old deployment", async () => {
  reset();
  const ok = await ruche(["status"]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`^Ruche at ${base}: ok, version 0\\.3\\.0, checked 2026-12-13 10:00:00 UTC`));
  assert.match(ok.stdout, /ok {4}database/);
  assert.match(ok.stdout, /ok {4}reaper {10}12s behind/);
  assert.match(ok.stdout, /ok {4}verify_expiry {3}0s behind/);
  assert.match(ok.stdout, /ok {4}watcher {9}6 minutes behind/);
  // No key was needed or sent.
  assert.deepEqual(fake.requests.map((r) => [r.path, r.auth]), [["/v1/public/status", ""]]);

  fake.degraded = true;
  const bad = await ruche(["status"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /: degraded, version 0\.3\.0/);
  assert.match(bad.stdout, /FAIL {2}watcher {9}90 minutes behind/);
  const json = await ruche(["status", "--json"]);
  assert.equal(json.code, 1);
  assert.equal(JSON.parse(json.stdout).status, "degraded");

  // A time no clock shows (anything may answer at a wrong RUCHE_URL) is said, not thrown.
  reset();
  fake.statusTime = 9e15;
  const odd = await ruche(["status"]);
  assert.equal(odd.code, 0, odd.stderr);
  assert.match(odd.stdout, /: ok, version 0\.3\.0, checked an unstated time/);

  reset();
  fake.old = true;
  const old = await ruche(["status"]);
  assert.equal(old.code, 0, old.stderr);
  assert.match(old.stdout, /reachable, version 0\.1\.0/);
  assert.match(old.stdout, /ok {4}health/);
  assert.ok(old.stdout.includes("This deployment (version 0.1.0) does not serve status yet: the deep checks (database, reaper, verify_expiry, watcher) were not run."));
  assert.deepEqual(JSON.parse((await ruche(["status", "--json"])).stdout).status, null);

  // Nothing listening: unreachable is exit 1, with the cause.
  const down = await ruche(["status"], { RUCHE_URL: "http://127.0.0.1:9" });
  assert.equal(down.code, 1);
  assert.match(down.stderr, /unreachable/);
});

test("export writes one ruche-export/1 document, page by page, whose chains check out", async () => {
  reset();
  const file = join(tmp, "export.json");
  const r = await asOwner(["export", "--out", file]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(`Exported the account of keeper!ownerowner (ruche-export/1, service 0.3.0) to ${file}: 2 queues`));
  assert.match(r.stdout, /alpha\s+items 2, findings 1, events 7; chain intact: 7 events, matching the queue's head/);
  assert.match(r.stdout, /beta\s+items 0, findings 0, events 1; chain intact: 1 event, matching the queue's head/);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(tmp).filter((f) => f.includes(".tmp-")), []);

  const text = readFileSync(file, "utf8");
  const doc = JSON.parse(text);
  assert.deepEqual(Object.keys(doc), ["format", "version", "generatedAt", "owner", "scope", "client", "queues", "parts"]);
  assert.deepEqual({ ...doc, queues: null, parts: null }, { format: "ruche-export/1", version: "0.3.0", generatedAt: 1797156009000, owner: "keeper!ownerowner", scope: "account", client: `ruche-cli/${CLIENT}`, queues: null, parts: null });
  assert.deepEqual(doc.queues, ["alpha", "beta"].map(queueRow));
  // Every part the manifest names, in its order: per queue by slug, or one list for the account.
  assert.deepEqual(Object.keys(doc.parts), PARTS);
  for (const p of ["items", "findings", "assertions", "events", "claims", "rounds", "ledger"]) assert.deepEqual(Object.keys(doc.parts[p]), ["alpha", "beta"], p);
  for (const p of ["queues", "keys", "standing", "reliability", "facts"]) assert.ok(Array.isArray(doc.parts[p]), p);
  // Seven events at three a page arrive whole and in order, with the hashes that link them.
  assert.deepEqual(doc.parts.events.alpha, EVENTS.alpha);
  assert.deepEqual(doc.parts.items.alpha, ITEMS.alpha);
  assert.equal(doc.parts.findings.alpha[0].reviewNote, "a note only the owner reads");
  assert.deepEqual(doc.parts.items.beta, []);
  const eventPages = fake.requests.filter((q) => q.path === "/v1/owner/export/events" && q.search.includes("queue=alpha"));
  assert.equal(eventPages.length, 3);
  assert.ok(eventPages[1].search.includes("cursor="));
  // The key rides in the Authorization header alone: never in a URL, the file or the output.
  assert.ok(fake.requests.every((q) => q.auth === MASTER && !q.search.includes(MASTER)));
  for (const s of [text, r.stdout, r.stderr]) assert.ok(!s.includes(MASTER));

  // A directory is no place for the document, and is said before any part is fetched.
  fake.requests.length = 0;
  const dir = await asOwner(["export", "--out", tmp]);
  assert.equal(dir.code, 1);
  assert.match(dir.stderr, /it is a directory/);
  assert.deepEqual(fake.requests.map((q) => q.path), ["/v1/owner/export"]);

  // Without --out the document is stdout, and what is said about it goes to stderr.
  const piped = await asOwner(["export"]);
  assert.equal(piped.code, 0);
  assert.deepEqual(JSON.parse(piped.stdout), doc);
  assert.match(piped.stderr, /to stdout: 2 queues/);
  assert.match(piped.stderr, /chain intact/);
});

test("the copy an export is written to is made new, never opened through a link left under its name", { skip: process.platform === "win32" }, async () => {
  // The copy is named after the process that writes it. This wrapper leaves a link under that very
  // name first, pointing at a file elsewhere, then runs the CLI in the same process.
  reset();
  const out = join(tmp, "linked.json");
  const elsewhere = join(tmp, "elsewhere.txt");
  writeFileSync(elsewhere, "left alone");
  const wrapper = join(tmp, "linked.mjs");
  writeFileSync(wrapper, `import { symlinkSync } from "node:fs";
symlinkSync(${JSON.stringify(elsewhere)}, ${JSON.stringify(out)} + ".tmp-" + process.pid);
process.argv.splice(2, process.argv.length, "export", "--out", ${JSON.stringify(out)});
await import(${JSON.stringify(pathToFileURL(cli).href)});
`);
  const r = await new Promise((resolve) => {
    const child = execFile(process.execPath, [wrapper], { env: { PATH: process.env.PATH, HOME: emptyHome, RUCHE_URL: base, RUCHE_OWNER_KEY: MASTER } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    child.stdin.end();
  });
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /^cannot write .*linked\.json: EEXIST/);
  assert.equal(readFileSync(elsewhere, "utf8"), "left alone");
  assert.ok(!existsSync(out));
  // The link is someone else's: it is not followed, and not removed either.
  assert.ok(readdirSync(tmp).filter((f) => f.startsWith("linked.json.tmp-")).every((f) => lstatSync(join(tmp, f)).isSymbolicLink()));
});

test("export --queue keeps one queue: its row and its own parts, none of the account's", async () => {
  reset();
  const r = await asOwner(["export", "--queue", "alpha"]);
  assert.equal(r.code, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.equal(doc.scope, "queue");
  assert.deepEqual(doc.queues, [queueRow("alpha")]);
  assert.deepEqual(Object.keys(doc.parts), ["queues", "items", "findings", "assertions", "events", "claims", "rounds", "ledger"]);
  assert.deepEqual(doc.parts.queues.map((q) => q.slug), ["alpha"]);
  assert.deepEqual(Object.keys(doc.parts.events), ["alpha"]);
  assert.ok(r.stderr.includes("Left out with --queue, since they belong to the whole account: keys, standing, reliability, facts"));
  assert.ok(!fake.requests.some((q) => q.search.includes("queue=beta") || q.path.endsWith("/keys")));
  const none = await asOwner(["export", "--queue", "nope"]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /No queue nope/);
});

test("one changed character in an exported event is reported at its seq, and the document is still written", async () => {
  reset();
  fake.flip = { slug: "alpha", seq: 4 };
  const file = join(tmp, "flipped.json");
  const r = await asOwner(["export", "--out", file]);
  assert.equal(r.code, 7);
  assert.match(r.stdout, /alpha\s+items 2, findings 1, events 7; chain BROKEN at seq 4: its fields hash to [0-9a-f]{64}, not to the hash it carries \([0-9a-f]{64}\) \(3 events before it check out\)/);
  assert.match(r.stdout, /beta\s+.*chain intact/);
  assert.match(r.stderr, /1 queue's chain does not check out\. The document was written as the server sent it\./);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).parts.events.alpha[3].detail, "halfway | with a pipe!");
});

test("a chain written again whole, or cut short, no longer matches the queue's head", async () => {
  // Every event carries the hash of its own fields and links to the one before: only the head the
  // queue keeps tells this chain from the one that was logged.
  reset();
  fake.forge = { slug: "alpha", seq: 4 };
  const forged = await asOwner(["export", "--out", join(tmp, "forged.json")]);
  assert.equal(forged.code, 7);
  assert.ok(forged.stdout.includes(`chain BROKEN at seq 7: it hashes to ${servedEvents("alpha").at(-1).hash}, and the queue's head for this seq is ${EVENTS.alpha.at(-1).hash} (6 events before it check out)`), forged.stdout);
  assert.match(forged.stdout, /beta\s+.*chain intact/);

  reset();
  fake.cut = { slug: "alpha", rows: 2 };
  const short = await asOwner(["export", "--out", join(tmp, "cut.json")]);
  assert.equal(short.code, 7);
  assert.match(short.stdout, /alpha\s+items 2, findings 1, events 5 \(the manifest counted 7\); chain BROKEN at seq 6: the events end at seq 5, and the queue's head is at seq 7 \(5 events before it check out\)/);
});

test("queue chain walks the owner's events feed, on an old deployment as on a new one", async () => {
  const head = EVENTS.alpha.at(-1).hash;
  for (const old of [true, false]) {
    reset();
    fake.old = old;
    const r = await asOwner(["queue", "chain", "alpha"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), `alpha: chain intact: 7 events, matching the queue's head (now ${head})`);
    // The head first, then the feed three events a page, with the master key and no other route.
    assert.deepEqual(fake.requests.map((q) => `${q.path}${q.search}`), ["/v1/owner/queues/alpha", "/v1/owner/queues/alpha/events?after=0&limit=200", "/v1/owner/queues/alpha/events?after=3&limit=200", "/v1/owner/queues/alpha/events?after=6&limit=200"]);
    assert.ok(fake.requests.every((q) => q.auth === MASTER));
  }
  assert.deepEqual(JSON.parse((await asOwner(["queue", "chain", "alpha", "--json"])).stdout), { ok: true, queue: "alpha", intact: true, events: 7, seen: 7, head, headSeq: 7, compared: true, brokenAt: null, reason: null });

  fake.flip = { slug: "alpha", seq: 4 };
  const flipped = await asOwner(["queue", "chain", "alpha"]);
  assert.equal(flipped.code, 7);
  assert.match(flipped.stdout, /^alpha: chain BROKEN at seq 4: its fields hash to [0-9a-f]{64}, not to the hash it carries \([0-9a-f]{64}\) \(3 events before it check out\)/);
  fake.flip = null;
  fake.forge = { slug: "alpha", seq: 2 };
  const forged = JSON.parse((await asOwner(["queue", "chain", "alpha", "--json"])).stdout);
  assert.deepEqual([forged.intact, forged.brokenAt, forged.events], [false, 7, 6]);
  fake.forge = null;
  fake.cut = { slug: "alpha", rows: 1 };
  const cut = await asOwner(["queue", "chain", "alpha"]);
  assert.equal(cut.code, 7);
  assert.match(cut.stdout, /BROKEN at seq 7: the events end at seq 6, and the queue's head is at seq 7/);

  // An agent key is not an owner key, and a missing queue is said plainly.
  reset();
  const agent = await ruche(["queue", "chain", "alpha"], { RUCHE_OWNER_KEY: AGENT });
  assert.equal(agent.code, 2);
  assert.match(agent.stderr, /^forbidden: /);
  const missing = await asOwner(["queue", "chain", "nope"]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /^not_found: /);
});

test("an export never carries a key, even when a row repeats one", async () => {
  reset();
  fake.echoKey = true;
  const file = join(tmp, "echo.json");
  const r = await asOwner(["export", "--out", file]);
  assert.equal(r.code, 0, r.stderr);
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes(MASTER));
  assert.equal(JSON.parse(text).parts.findings.alpha[0].reviewNote, "the caller sent [removed by ruche-cli: a secret this machine holds]");
  assert.match(r.stderr, /warning: 1 place\(s\) in the export repeated a secret this machine holds/);
  assert.ok(!r.stderr.includes(MASTER) && !r.stdout.includes(MASTER));
  assert.doesNotMatch(r.stderr, /inside an event/);

  // The key inside an event: it is still removed, and the chain line no longer speaks for the file.
  reset();
  fake.keyInEvent = true;
  const keyed = join(tmp, "keyed.json");
  const k = await asOwner(["export", "--out", keyed]);
  assert.equal(k.code, 0, k.stderr);
  assert.match(k.stdout, /alpha\s+.*chain intact: 3 events, matching the queue's head/);
  assert.ok(k.stderr.includes("warning: a removal fell inside an event of alpha. Its chain was checked as the server sent it; recomputed from the written document it breaks at that event."), k.stderr);
  const kept = readFileSync(keyed, "utf8");
  assert.ok(!kept.includes(MASTER));
  assert.equal(JSON.parse(kept).parts.events.alpha[1].detail, "#1 pasted by mistake: [removed by ruche-cli: a secret this machine holds]");
  for (const s of [k.stdout, k.stderr]) assert.ok(!s.includes(MASTER));
});

test("a part newer than the client is still exported, per queue when the server asks for one", async () => {
  reset();
  fake.extraParts = ["future-rows"];
  const doc = JSON.parse((await asOwner(["export"])).stdout);
  assert.deepEqual(doc.parts["future-rows"], { alpha: [{ id: "alpha-future" }], beta: [{ id: "beta-future" }] });
});

test("export --me writes the identity behind an agent key", async () => {
  reset();
  const file = join(tmp, "me.json");
  const r = await asAgent(["export", "--me", "--out", file]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(`Exported the identity scout!abcdefghij (ruche-export/1) to ${file}: 1 claims, 1 findings, 0 verifications, 0 unlocks`));
  const doc = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(doc), ["format", "kind", "key", "claims", "findings", "verifications", "unlocks", "truncated"]);
  assert.equal(doc.kind, "identity");
  assert.ok(!readFileSync(file, "utf8").includes(AGENT));
  assert.deepEqual(fake.requests.map((q) => [q.method, q.path]), [["GET", "/v1/me/export"]]);
  const both = await asAgent(["export", "--me", "--queue", "alpha"]);
  assert.equal(both.code, 1);
  assert.match(both.stderr, /takes no --queue/);
});

test("erase queue sends the slug as the confirmation and prints the receipt", async () => {
  reset();
  // No terminal and no --confirm, or the wrong words: nothing is sent.
  for (const args of [["erase", "queue", "alpha"], ["erase", "queue", "alpha", "--confirm", "alpha "], ["erase", "queue", "alpha", "--confirm"], ["erase", "owner"], ["erase", "owner", "--confirm", "alpha"]]) {
    const no = await asOwner(args);
    assert.equal(no.code, 1, args.join(" "));
    assert.match(no.stderr, /Nothing was erased\./, args.join(" "));
  }
  assert.deepEqual(fake.requests, []);

  const r = await asOwner(["erase", "queue", "alpha", "--confirm", "alpha"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Erasing the queue alpha: it answers not_found from now on\./);
  assert.match(r.stdout, /receipt {4}erasure_1/);
  assert.match(r.stdout, /kind {7}queue/);
  assert.ok(r.stdout.includes(`subject    ${sha256("queue:alpha")}`));
  assert.ok(r.stdout.includes(`events     7, the last hashing to ${EVENTS.alpha.at(-1).hash}`));
  assert.match(r.stdout, /requested {2}2026-12-13 10:01:40 UTC/);
  assert.match(r.stdout, /done {7}not yet: rows are deleted in batches/);
  // Exactly the body the contract names, on the one route, with the master key.
  assert.deepEqual(fake.requests.map((q) => [q.method, q.path, q.auth, q.body]), [["POST", "/v1/owner/queues/alpha/erase", MASTER, '{"confirm":"alpha"}']]);

  const json = JSON.parse((await asOwner(["erase", "queue", "beta", "--confirm", "beta", "--json"])).stdout);
  assert.deepEqual(Object.keys(json.receipt), ["id", "kind", "subject", "eventSeq", "eventHead", "requestedAt", "doneAt", "counts"]);

  const missing = await asOwner(["erase", "queue", "nope", "--confirm", "nope"]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /not_found: No such queue/);
  assert.match(missing.stderr, /ruche erase status/);
});

test("erase owner and erase status: the phrase, the receipt, the list", async () => {
  reset();
  const r = await asOwner(["erase", "owner", "--confirm", "erase my account"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /kind {7}owner/);
  assert.match(r.stdout, /The master key that asked no longer works\./);
  // `ruche erase status` reads with the master key, which this erasure takes with it.
  assert.match(r.stdout, /done {7}not yet: rows are deleted in batches\. Keep this receipt/);
  assert.doesNotMatch(r.stdout, /ruche erase status/);
  assert.equal(fake.requests.at(-1).body, '{"confirm":"erase my account"}');

  const list = await asOwner(["erase", "status"]);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /^2 erasures, newest first/);
  assert.match(list.stdout, /erasure_1\s+owner\s+requested 2026-12-13 10:01:40 UTC {2}in progress/);
  assert.match(list.stdout, /erasure_0\s+queue\s+requested 2026-12-12 00:40:00 UTC {2}done 2026-12-12 00:41:00 UTC {2}items 2, findings 1, events 4/);
  assert.equal(JSON.parse((await asOwner(["erase", "status", "--json"])).stdout).erasures.length, 2);
  // An agent key is not an owner key.
  const agent = await ruche(["erase", "status"], { RUCHE_OWNER_KEY: AGENT });
  assert.equal(agent.code, 2);
  assert.match(agent.stderr, /forbidden/);
});

test("erase me reads the trip secret from the config file and sends it in the body alone", async () => {
  reset();
  const home = join(tmp, "anon");
  mkdirSync(join(home, ".config", "ruche"), { recursive: true });
  const config = join(home, ".config", "ruche", "config.json");
  writeFileSync(config, JSON.stringify({ url: base, key: AGENT, tripSecret: TRIP_SECRET, name: "scout" }));
  chmodSync(config, 0o600);

  // Without the config file there is no secret, and a flag cannot supply one.
  const bare = await asAgent(["erase", "me", "--confirm", "erase my identity", "--trip-secret", TRIP_SECRET]);
  assert.equal(bare.code, 1);
  assert.match(bare.stderr, /No trip secret in /);
  assert.match(bare.stderr, /never from a flag/);
  const unconfirmed = await ruche(["erase", "me"], {}, home);
  assert.equal(unconfirmed.code, 1);
  assert.ok(unconfirmed.stderr.includes('pass --confirm "erase my identity"'));
  assert.deepEqual(fake.requests, []);

  const r = await ruche(["erase", "me", "--confirm", "erase my identity"], {}, home);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Erasing this identity\./);
  assert.match(r.stdout, /kind {7}identity/);
  assert.match(r.stdout, /Every key of this identity is deleted/);
  // An identity has no owner key, so it is never sent to `ruche erase status`.
  assert.match(r.stdout, /done {7}not yet: rows are deleted in batches\. Keep this receipt/);
  assert.doesNotMatch(r.stdout, /ruche erase status/);
  const sent = fake.requests.at(-1);
  assert.deepEqual([sent.method, sent.path, sent.auth, sent.search], ["POST", "/v1/me/erase", AGENT, ""]);
  assert.deepEqual(JSON.parse(sent.body), { confirm: "erase my identity", tripSecret: TRIP_SECRET });
  for (const s of [r.stdout, r.stderr]) assert.ok(!s.includes(TRIP_SECRET) && !s.includes(AGENT));
  // The file is left as it was: the CLI erases on the server, not on your disk.
  assert.equal(JSON.parse(readFileSync(config, "utf8")).tripSecret, TRIP_SECRET);
});

test("against an old deployment every later command says what is not served, never a raw 404", async () => {
  reset();
  fake.old = true;
  const cases = [
    [asOwner, ["export"], "export"],
    [asAgent, ["export", "--me"], "export"],
    [asOwner, ["erase", "status"], "erase"],
    [asOwner, ["erase", "queue", "alpha", "--confirm", "alpha"], "erase"],
    [asOwner, ["erase", "owner", "--confirm", "erase my account"], "erase"],
    [asAgent, ["known", "retention"], "panal"],
    [asAgent, ["known", "show", "fact_12345678"], "panal"],
    [asOwner, ["queue", "known"], "panal"],
    [asAgent, ["verify"], "verify"],
    [asAgent, ["verify", "release", "task_12345678"], "verify"],
    [asOwner, ["queue", "checks", "alpha"], "verify"],
    [asOwner, ["queue", "reliability"], "verify"],
    [asAgent, ["ledger", "alpha"], "lending"],
    [asOwner, ["queue", "ledger", "alpha"], "lending"],
  ];
  for (const [who, args, name] of cases) {
    const r = await who(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.ok(r.stderr.startsWith(feature(name)), `${args.join(" ")}: ${r.stderr}`);
    assert.ok(r.stderr.includes(`This client is ${CLIENT}; \`ruche version --server\` lists what the deployment serves.`), args.join(" "));
    assert.doesNotMatch(r.stderr, /not_a_route|No route/, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
  }
  assert.ok(!existsSync(join(tmp, "never.json")));
  // A route that is no feature's keeps its plain error.
  const plain = await asAgent(["show", "item_12345678"]);
  assert.equal(plain.code, 2);
  assert.match(plain.stderr, /^not_a_route: /);
  // The doctor names the gap without calling it a failure.
  const doctor = await asAgent(["doctor"]);
  assert.equal(doctor.code, 0, doctor.stdout);
  assert.match(doctor.stdout, /ok {4}GET \/v1\/health -> HTTP 200, ruche 0\.1\.0/);
  assert.match(doctor.stdout, /note {2}the server names no protocol/);
  assert.match(doctor.stdout, /note {2}server features: none listed/);
  assert.match(doctor.stdout, /note {2}not served by this deployment yet: panal, verify, lending, export, erase, status, pulse/);
  assert.match(doctor.stdout, /All good\./);
});

test("a deployment that lists the feature keeps its plain error: a bad id is not a missing feature", async () => {
  reset();
  const cases = [
    [asAgent, ["known", "show", "abc"], "panal"],
    [asAgent, ["verify", "release", "x"], "verify"],
    [asOwner, ["queue", "ledger", "nope"], "lending"],
  ];
  for (const [who, args, name] of cases) {
    const r = await who(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.stderr, /^not_a_route: No route /, args.join(" "));
    assert.ok(r.stderr.includes(`This deployment lists ${name} among its features, so the route exists`), r.stderr);
    assert.doesNotMatch(r.stderr, /does not serve/, args.join(" "));
  }
});

test("erase status skips rows that are not receipts instead of failing on them", async () => {
  reset();
  fake.erasures.push(null, "not a receipt");
  const list = await asOwner(["erase", "status"]);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /^1 erasure, newest first/);
  assert.match(list.stdout, /erasure_0\s+queue/);
});

test("caps an old deployment ignored are never taken for caps it applied: the item goes back", async () => {
  reset();
  fake.old = true;
  const released = () => fake.requests.filter((q) => q.path === "/v1/claims/claim_12345678/release");
  for (const args of [["next", "--max-usd", "1"], ["next", "--require-budget"], ["watch", "--max-minutes", "20", "--for", "20s"], ["watch", "--require-budget", "--for", "20s", "--exec", "exit 0"]]) {
    fake.requests.length = 0;
    const r = await asAgent(args);
    assert.equal(r.code, 2, args.join(" ") + r.stderr);
    assert.ok(r.stderr.includes(feature("lending")), r.stderr);
    assert.ok(r.stderr.includes("It took no account of --max-usd, --max-minutes or --require-budget, so alpha#1 was given back and nothing ran."), r.stderr);
    assert.equal(r.stdout, "", args.join(" "));
    assert.equal(released().length, 1, args.join(" "));
    assert.match(JSON.parse(released()[0].body).reason, /the lender's caps were not applied/);
  }
  // Without caps there is nothing to ignore: the old deployment's claim is taken as it comes.
  fake.requests.length = 0;
  const plain = await asAgent(["next"]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(JSON.parse(plain.stdout).claim.id, "claim_12345678");
  assert.equal(released().length, 0);
  // And a deployment that serves lending keeps its claim: "budget" is there, if only as null.
  reset();
  const capped = await asAgent(["next", "--max-usd", "1"]);
  assert.equal(capped.code, 0, capped.stderr);
  assert.equal(JSON.parse(capped.stdout).item.budget, null);
  assert.equal(fake.requests.filter((q) => q.path.endsWith("/release")).length, 0);
});

test("review publish: a held-back publish exits 5 and names the hints; an already-public finding is no error, on any deployment", async () => {
  for (const old of [false, true]) {
    reset();
    fake.old = old;
    const label = old ? "an old deployment" : "a 0.3.0 deployment";
    const first = await asOwner(["review", "finding_clean", "publish"]);
    assert.equal(first.code, 0, `${label}: ${first.stderr}`);
    assert.equal(JSON.parse(first.stdout).published, true);
    assert.equal(first.stderr, "", label);
    // Publishing it again publishes nothing new, and the CLI says so on stderr and exits 0.
    const again = await asOwner(["review", "finding_clean", "publish"]);
    assert.equal(again.code, 0, `${label}: ${again.stderr}`);
    assert.equal(again.stderr, "Already public: nothing to publish.\n", label);
    assert.equal(JSON.parse(again.stdout).finding.visibility, "public");
    // A publish the leak check holds back names what it found, and --confirm goes through.
    const held = await asOwner(["review", "finding_leaky", "publish"]);
    assert.equal(held.code, 5, label);
    assert.equal(held.stderr, "Not published. It may leak an email address. Run again with --confirm to publish anyway.\n", label);
    assert.equal(fake.findings.finding_leaky.visibility, "private");
    const confirmed = await asOwner(["review", "finding_leaky", "publish", "--confirm"]);
    assert.equal(confirmed.code, 0, `${label}: ${confirmed.stderr}`);
    assert.equal(confirmed.stderr, "", label);
    assert.equal(fake.findings.finding_leaky.visibility, "public");
    // Held back with no reason given is still held back, and the CLI does not make one up.
    const silent = await asOwner(["review", "finding_silent", "publish"]);
    assert.equal(silent.code, 5, label);
    assert.equal(silent.stderr, "Not published. The service did not say why. Run again with --confirm to publish anyway.\n", label);
  }
  // A review that does not publish says nothing about publishing, public finding or not.
  reset();
  const accepted = await asOwner(["review", "finding_public", "accept"]);
  assert.equal(accepted.code, 0, accepted.stderr);
  assert.equal(accepted.stderr, "");
  assert.equal(JSON.parse(accepted.stdout).alreadyPublic, true);
});

test("--lease takes a number of minutes above zero: a word, zero or the bare flag is refused before any request", async () => {
  reset();
  const refused = [
    ["watch", "--queue", "alpha", "--lease", "abc"],
    ["watch", "--queue", "alpha", "--lease", "0"],
    ["watch", "--queue", "alpha", "--lease"],
    ["next", "--lease"],
    ["next", "--lease", "--json"],
    ["next", "--lease", "-5"],
    ["next", "--lease", ""],
    ["next", "--lease", "5", "--lease", "10"],
    ["claim", "item_alpha_1", "--lease"],
    ["beat", "claim_12345678", "--lease"],
    ["verify", "--lease"],
  ];
  for (const args of refused) {
    const r = await asAgent(args, {}, emptyHome, { timeout: 20_000 });
    assert.equal(r.code, 1, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stderr.trim(), "--lease takes a number of minutes, for example --lease 20", args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
  }
  assert.deepEqual(fake.requests, []);
  // A number travels as it was typed, whole or not.
  for (const [typed, sent] of [["20", 20], ["0.5", 0.5]]) {
    fake.requests.length = 0;
    const r = await asAgent(["next", "--lease", typed]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(fake.requests.at(-1).body).leaseMinutes, sent);
  }
  // Without the flag no lease is asked for, and the service gives its own.
  fake.requests.length = 0;
  await asAgent(["next"]);
  assert.ok(!("leaseMinutes" in JSON.parse(fake.requests.at(-1).body)));
});

test("a --request-id already used for another claim files nothing, and the CLI says so instead of printing the earlier finding", async () => {
  reset();
  fake.held = [{ id: "claim_aaaaaaaa", itemId: "item_alpha_1", state: "active" }, { id: "claim_bbbbbbbb", itemId: "item_alpha_2", state: "active" }];
  const first = ["submit", "claim_aaaaaaaa", "--summary", "Finding for the first item", "--request-id", "nightly"];
  const one = await asAgent(first);
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual([JSON.parse(one.stdout).finding.itemId, JSON.parse(one.stdout).replayed], ["item_alpha_1", false]);
  // The whole command again, as after a crash: the same finding, filed once, and exit 0.
  const again = await asAgent(first);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual([JSON.parse(again.stdout).finding.id, JSON.parse(again.stdout).replayed], ["finding_1", true]);
  // The claim is no longer held, so the CLI cannot tell this retry from a claim that was let go: one
  // line says the finding was filed earlier and that this run filed nothing new.
  assert.equal(again.stderr, "note: the finding shown was filed earlier under --request-id nightly, on item_alpha_1. This run filed nothing new: if claim_aaaaaaaa is not a claim on item_alpha_1, nothing was filed for it.\n");

  // The same id on another claim: the service answers with the first finding and files nothing.
  const two = await asAgent(["submit", "claim_bbbbbbbb", "--summary", "Finding for the second item", "--request-id", "nightly"]);
  assert.equal(two.code, 3, two.stdout);
  assert.equal(two.stdout, "");
  assert.ok(two.stderr.includes("--request-id nightly was already used for another claim"), two.stderr);
  assert.ok(two.stderr.includes("Nothing was filed for claim_bbbbbbbb, which is still open"), two.stderr);
  assert.ok(two.stderr.includes("finding_1 on item_alpha_1"), two.stderr);
  assert.deepEqual(fake.held.map((c) => c.id), ["claim_bbbbbbbb"]);
  // An id of its own lands it.
  const three = await asAgent(["submit", "claim_bbbbbbbb", "--summary", "Finding for the second item", "--request-id", "nightly-2"]);
  assert.equal(three.code, 0, three.stderr);
  assert.deepEqual([JSON.parse(three.stdout).finding.itemId, JSON.parse(three.stdout).replayed], ["item_alpha_2", false]);

  // When the held claims cannot be read, the answer is printed with a note, not passed off as checked.
  fake.meBusy = true;
  const unsure = await asAgent(first);
  assert.equal(unsure.code, 0, unsure.stderr);
  assert.equal(JSON.parse(unsure.stdout).finding.id, "finding_1");
  assert.ok(unsure.stderr.includes("could not be checked"), unsure.stderr);

  // record names its item on the command line, so the answer is compared with it.
  reset();
  const rec = await asAgent(["record", "item_alpha_1", "--summary", "Recorded for the first item", "--request-id", "rec-1"]);
  assert.equal(rec.code, 0, rec.stderr);
  assert.equal(JSON.parse((await asAgent(["record", "item_alpha_1", "--summary", "Recorded for the first item", "--request-id", "rec-1"])).stdout).replayed, true);
  const other = await asAgent(["record", "item_alpha_2", "--summary", "Recorded for the second item", "--request-id", "rec-1"]);
  assert.equal(other.code, 3, other.stdout);
  assert.equal(other.stdout, "");
  assert.ok(other.stderr.includes("--request-id rec-1 was already used on another item"), other.stderr);
  assert.ok(other.stderr.includes("Nothing was recorded on item_alpha_2"), other.stderr);
  // No request beyond the one that was refused: the item is on the command line.
  assert.deepEqual(fake.requests.slice(-1).map((q) => q.path), ["/v1/items/item_alpha_2/findings"]);
  assert.match((await asAgent(["help"])).stdout, /\[--request-id id\][^\n]*\n[^\n]*\n[^\n]*one id per claim/);
});

test("status --json prints JSON when nothing answers as Ruche, with the same exit code", async () => {
  reset();
  const read = (r) => {
    const j = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(j), ["ok", "status", "reachable", "http", "error"]);
    assert.deepEqual([j.ok, j.status, j.reachable, typeof j.error], [false, null, false, "string"]);
    return j;
  };
  // Nothing listening.
  const down = await ruche(["status", "--json"], { RUCHE_URL: "http://127.0.0.1:9" });
  assert.equal(down.code, 1);
  assert.equal(read(down).http, 0);
  assert.match(read(down).error, /unreachable\nnetwork: /);
  assert.match(down.stderr, /unreachable/);
  // The status route refuses.
  fake.statusDown = 503;
  const refused = await ruche(["status", "--json"]);
  assert.equal(refused.code, 1);
  assert.equal(read(refused).http, 503);
  assert.match(read(refused).error, /GET \/v1\/public\/status answered HTTP 503, unavailable/);
  // No status route, and what answers the health check is not Ruche.
  reset();
  fake.old = true;
  fake.notRuche = true;
  const other = await ruche(["status", "--json"]);
  assert.equal(other.code, 1);
  assert.equal(read(other).http, 404);
  assert.match(read(other).error, /its health check did not answer as Ruche \(HTTP 200\)/);
  // Without --json nothing changes: one line on stderr, nothing on stdout.
  const plain = await ruche(["status"]);
  assert.equal(plain.code, 1);
  assert.equal(plain.stdout, "");
  assert.match(plain.stderr, /did not answer as Ruche/);
});

test("queue chain stops at the first break, and gives up on a feed whose head keeps moving away", async () => {
  // One row that is no event, a cursor that moves by one and a head a thousand ahead, every time.
  reset();
  fake.endless = "garbage";
  const broken = await asOwner(["queue", "chain", "alpha"], {}, emptyHome, { timeout: 20_000 });
  assert.equal(broken.code, 7, `${broken.stdout}${broken.stderr}`);
  assert.match(broken.stdout, /^alpha: chain BROKEN at seq 1: expected seq 1 here, found seq x/);
  assert.deepEqual(fake.requests.map((q) => `${q.path}${q.search}`), ["/v1/owner/queues/alpha", "/v1/owner/queues/alpha/events?after=0&limit=200"]);

  // A chain that checks out for as long as it is read, whose head is never reached.
  reset();
  fake.endless = "valid";
  const endless = await asOwner(["queue", "chain", "alpha"], {}, emptyHome, { timeout: 60_000 });
  assert.equal(endless.code, 2, `${endless.stdout}${endless.stderr}`.slice(0, 400));
  assert.equal(endless.stdout, "");
  assert.match(endless.stderr, /^The events feed for alpha does not end: /);
  assert.ok(endless.stderr.includes("The chain was not checked"), endless.stderr);
  // The queue's head was at seq 7: the walk went 100,000 events past it, 200 a page, and stopped.
  assert.ok(fake.requests.length > 500 && fake.requests.length < 510, `${fake.requests.length} requests`);
});

test("an export stopped by a signal leaves no half-written copy beside --out", { skip: process.platform === "win32" }, async () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) {
    reset();
    const dir = mkdtempSync(join(tmp, "stopped-"));
    const file = join(dir, "half.json");
    fake.holdPart = "events";
    const asked = new Promise((resolve) => { fake.onHold = resolve; });
    const child = execFile(process.execPath, [cli, "export", "--out", file], { env: { PATH: process.env.PATH, HOME: emptyHome, RUCHE_URL: base, RUCHE_OWNER_KEY: MASTER } }, () => {});
    child.stdin.end();
    const ended = new Promise((resolve) => child.on("exit", (code, killedBy) => resolve({ code, killedBy })));
    // The events part is waited for: queues, items and findings are already in the copy.
    await asked;
    assert.deepEqual(readdirSync(dir), [`half.json.tmp-${child.pid}`], signal);
    child.kill(signal);
    const end = await ended;
    assert.deepEqual(readdirSync(dir), [], `${signal}: ended ${JSON.stringify(end)}`);
    // It left through its own exit, not by the signal's default.
    assert.deepEqual(end, { code: 130, killedBy: null }, signal);
  }
});

test("export to stdout says when it stopped before the document was whole; --out leaves nothing", async () => {
  reset();
  fake.failPart = "events";
  const piped = await asOwner(["export"]);
  assert.equal(piped.code, 2);
  assert.match(piped.stderr, /^unauthorized: Unknown key$/m);
  assert.throws(() => JSON.parse(piped.stdout), "half a document is not JSON");
  assert.ok(piped.stderr.includes("The export stopped before it was whole: what reached stdout is not a complete document."), piped.stderr);
  // The same failure with --out: no file, no copy, and nothing to warn about.
  const dir = mkdtempSync(join(tmp, "failed-"));
  const filed = await asOwner(["export", "--out", join(dir, "export.json")]);
  assert.equal(filed.code, 2);
  assert.deepEqual(readdirSync(dir), []);
  assert.doesNotMatch(filed.stderr, /not a complete document/);
  // A refusal before the first byte, and a run that ends well, say nothing of the kind.
  fake.failPart = null;
  const none = await asOwner(["export", "--queue", "nope"]);
  assert.equal(none.code, 2);
  assert.equal(none.stdout, "");
  assert.doesNotMatch(none.stderr, /not a complete document/);
  assert.doesNotMatch((await asOwner(["export"])).stderr, /not a complete document/);
  assert.doesNotMatch((await asAgent(["export", "--me"])).stderr, /not a complete document/);
  // The help does not present the two destinations as the same.
  const help = (await ruche(["help"])).stdout;
  assert.ok(help.includes("Only --out is all or nothing"), "help says which destination is all or nothing");
});
