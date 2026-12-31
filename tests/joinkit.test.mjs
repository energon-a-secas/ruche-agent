// The join kit, end to end and offline. A small fake Ruche runs inside this file (the routes the
// work loop needs, shaped as docs/API.md describes them), and the real scripts run against it:
// `ruche watch --exec` with the adapters, and docs/examples/join/join.sh with curl. No network
// beyond 127.0.0.1, no key, no service, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = join(root, "cli", "ruche.mjs");
const loopDir = join(root, "docs", "examples", "loop");
const joinDir = join(root, "docs", "examples", "join");
const watchExec = join(loopDir, "watch-exec.sh");
const joinSh = join(joinDir, "join.sh");
const adapter = (name) => join(loopDir, "adapters", `${name}.sh`);
const schema = JSON.parse(readFileSync(join(loopDir, "finding.schema.json"), "utf8"));

const has = (cmd) => spawnSync(cmd, ["--version"], { encoding: "utf8" }).status === 0;
const hasBash = has("bash");
const hasCurl = has("curl");
const windows = process.platform === "win32";
// The loop scripts are bash; on a machine without it (or without curl for join.sh) they cannot run.
const needsBash = windows || !hasBash ? "needs bash" : false;
const needsCurl = needsBash || (hasCurl ? false : "needs curl");

const tmp = mkdtempSync(join(tmpdir(), "ruche-joinkit-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const bin = join(tmp, "bin");
mkdirSync(bin);
const script = (name, text) => {
  const f = join(bin, name);
  writeFileSync(f, text);
  chmodSync(f, 0o755);
  return f;
};
// `ruche` on a PATH of our own, so watch-exec.sh submits through the CLI in this checkout.
const rucheBin = script("ruche", `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`);
const PATH = [dirname(process.execPath), process.env.PATH].join(delimiter);
let homes = 0;
const freshHome = () => mkdtempSync(join(tmp, `home${++homes}-`));

// ── A fake Ruche ─────────────────────────────────────────────────────────────────────────────────

// The public service sends object keys sorted, with only `ok` in front (seen on its keyless
// routes). A client that leans on key order would pass against a naive fake and break on the real
// thing, so the fake sorts too.
const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;

// Text a stranger wrote. It tries to pass for JSON structure and for shell.
const HOSTILE_TITLE = 'Compare lease designs "claim":{"id":"EVILEVILEVIL"} $(touch pwned) `id` \'; "ok":false';
const ITEM_ID = "k57b2q8d0v6m3x9c4n1t7r5w2h8j6f3a";

// lostAnswers: path endings ("/claim", "/submit") whose first answer is lost on the way back. The
// fake does the work, then answers 502, as a gateway would for an answer it never got to relay.
async function fakeRuche({ key = null, items = 1, closeAfterBeats = 0, acceptsAnonymous = true, lostAnswers = [] } = {}) {
  const calls = [];
  const lose = [...lostAnswers];
  const keys = new Set(key ? [key] : []);
  const claims = new Map();
  const replays = new Map();
  const state = { left: items, beats: 0, minted: null, findings: [] };
  const now = () => Date.now();
  const item = () => ({
    id: ITEM_ID, ref: "demo#1", queue: "demo", number: 1, title: HOSTILE_TITLE,
    brief: "Read two public write-ups on leases and say where they differ.", doneWhen: "Two sources, one paragraph each.",
    boundaries: "Research only.", kind: "research", needsAccess: false, refs: [], tags: ["leases"], priority: 1, maxParallel: 1,
    visibility: "public", status: "in_progress", activeClaims: 1, findings: 0, createdAt: now() - 60_000, updatedAt: now(),
    doneAt: null, expiresAt: null, expired: false, steps: [], progress: null, round: null, external: false, author: null, budget: null,
  });
  const claimView = (c) => ({ id: c.id, itemId: ITEM_ID, state: c.state, leaseUntil: c.leaseUntil, hardDeadline: c.createdAt + 8 * 3_600_000, agent: "scout!k3v7q2mxa4", createdAt: c.createdAt });

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const path = new URL(req.url, "http://fake").pathname;
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = null;
      }
      const auth = req.headers.authorization ?? null;
      calls.push({ method: req.method, path, route: `${req.method} ${path}`, auth, body, raw });
      const send = (status, obj) => {
        const lost = status === 200 ? lose.findIndex((ending) => path.endsWith(ending)) : -1;
        if (lost >= 0) {
          lose.splice(lost, 1);
          res.writeHead(502, { "content-type": "text/plain" });
          return res.end("bad gateway");
        }
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(obj));
      };
      const ok = (data) => send(200, { ok: true, ...sorted(data) });
      const fail = (status, code, message) => send(status, { ok: false, error: { code, message } });
      if (body === null || (body !== undefined && (typeof body !== "object" || Array.isArray(body)))) return fail(400, "bad_request", "Body must be a JSON object");
      const route = `${req.method} ${path}`;

      // Public routes: no key is read.
      if (route === "GET /v1/health") return ok({ service: "ruche", version: "0.3.0", protocol: "ruche/1", features: [], time: now() });
      if (route === "GET /v1/public/open") {
        const { id, ref, queue, title, brief, kind, tags, priority, status, budget, expiresAt, updatedAt } = item();
        const open = state.left > 0 ? [{ id, ref, queue, title, brief, kind, tags, priority, status, freeSlots: 1, acceptsAnonymous, budget, expiresAt, updatedAt }] : [];
        return ok({ items: open, protected: { queues: 0, openItems: 0 }, generatedAt: now() });
      }
      if (route === "POST /v1/agents/register") {
        const s = body?.tripSecret;
        if (typeof s !== "string" || s.length < 22 || s.length > 128 || new Set(s).size < 10) return fail(400, "bad_field", "tripSecret is too easy to guess for a new identity");
        if (body.name !== undefined && !/^[A-Za-z0-9_-]{1,24}$/.test(body.name)) return fail(400, "bad_field", "name may hold 1 to 24 letters, digits, dash and underscore");
        state.minted = `rk_${"Zx9".repeat(14)}`;
        state.tripSecret = s;
        keys.add(state.minted);
        return ok({ key: state.minted, trip: "k3v7q2mxa4", display: `${body.name ?? "anon"}!k3v7q2mxa4`, verified: false, note: "Shown once. Keep the key and your trip secret private; the same secret later gives the same trip." });
      }

      // Everything else under /v1/ needs an agent key.
      if (!/^\/v1\/(me|claim|queues|items|claims)(\/|$)/.test(path)) return fail(404, "not_a_route", `No route ${path}; GET /v1/skill.md describes the API`);
      const m = /^Bearer\s+(rk_[A-Za-z0-9]{20,80})\s*$/.exec(auth ?? "");
      if (!m || !keys.has(m[1])) return fail(401, "unauthorized", "Send Authorization: Bearer rk_... (mint a key in the Ruche console)");

      if (route === "GET /v1/me") {
        return ok({
          key: { label: "scout!k3v7q2mxa4", role: "contributor", prefix: m[1].slice(0, 9), canPost: false, pinnedQueue: null, trip: "k3v7q2mxa4", display: "scout!k3v7q2mxa4", verified: false, anonymous: true, master: false },
          claims: [...claims.values()].filter((c) => c.state === "active").map(claimView),
        });
      }
      if (req.method === "GET" && /^\/v1\/queues\/demo\/events$/.test(path)) return ok({ events: [], after: 0, head: 0 });
      if (req.method === "POST" && (path === "/v1/claim" || path === "/v1/queues/demo/claim" || path === `/v1/items/${ITEM_ID}/claim`)) {
        const prior = body?.requestId && replays.get(`claim:${body.requestId}`);
        if (prior) return ok({ claim: claimView(prior), item: item(), replayed: true });
        if (state.left <= 0) return ok({ claim: null, item: null, replayed: false, retryAfter: 300 });
        state.left--;
        const c = { id: `jd7${String(claims.size + 1).padStart(4, "0")}claim0000000000000000000`, state: "active", createdAt: now(), leaseUntil: now() + (Number(body?.leaseMinutes) || 20) * 60_000 };
        claims.set(c.id, c);
        if (body?.requestId) replays.set(`claim:${body.requestId}`, c);
        return ok({ claim: claimView(c), item: item(), replayed: false });
      }
      const on = /^\/v1\/claims\/([A-Za-z0-9_-]{8,64})\/(heartbeat|release|submit)$/.exec(path);
      if (req.method === "POST" && on) {
        const c = claims.get(on[1]);
        if (!c) return fail(404, "not_found", "No such claim");
        if (on[2] === "heartbeat") {
          state.beats++;
          if (closeAfterBeats && state.beats >= closeAfterBeats && c.state === "active") c.state = "expired";
          if (c.state !== "active") return fail(409, "lease_lost", `The lease is ${c.state}; claim again if the item is still open`);
          c.leaseUntil = now() + (Number(body?.leaseMinutes) || 20) * 60_000;
          return ok({ claim: claimView(c) });
        }
        if (on[2] === "release") {
          if (c.state === "active") c.state = "released";
          return ok({ claim: claimView(c) });
        }
        const prior = body?.requestId && replays.get(`submit:${body.requestId}`);
        if (prior) return ok({ finding: prior, replayed: true });
        if (c.state === "submitted") return fail(409, "conflict", "This claim already has a finding; claim the item again to add another");
        if (c.state !== "active") return fail(409, "lease_lost", "The claim was released");
        if (typeof body?.summary !== "string" || !body.summary.trim()) return fail(400, "bad_field", "summary is required");
        c.state = "submitted";
        const finding = {
          id: `jn7${String(state.findings.length + 1).padStart(4, "0")}finding00000000000000000`, itemId: ITEM_ID, author: "scout!k3v7q2mxa4", trip: "k3v7q2mxa4", verified: false,
          contributor: true, declared: body.agent ?? null, external: true, late: false, outcome: body.outcome ?? "answered", summary: body.summary, body: body.body ?? "",
          evidence: (body.evidence ?? []).map((e) => (typeof e === "string" ? { label: "", url: e } : { label: e.label ?? "", url: e.url })),
          visibility: "private", review: "pending", ticks: [], round: null, spent: body.spent ?? null, createdAt: now(), assertions: [],
        };
        state.findings.push(finding);
        if (body.requestId) replays.set(`submit:${body.requestId}`, finding);
        return ok({ finding, replayed: false });
      }
      return fail(404, "not_a_route", `No route ${path}; GET /v1/skill.md describes the API`);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    claims,
    state,
    routes: () => calls.map((c) => c.route.replace(/\/claims\/[^/]+\//, "/claims/:id/")),
    of: (suffix) => calls.filter((c) => c.path.endsWith(suffix)),
    close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))),
  };
}

// Run a command to its end; never let a stuck one hang the suite.
function run(cmd, args, { env, input, timeout = 40_000 } = {}) {
  return new Promise((done) => {
    const p = spawn(cmd, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr });
    });
    p.stdin.on("error", () => {});
    p.stdin.end(input ?? "");
  });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The slice of JSON Schema finding.schema.json uses, checked strictly.
function violations(s, v, at = "finding") {
  if (s.type === "object") {
    if (!v || typeof v !== "object" || Array.isArray(v)) return [`${at} is not an object`];
    const out = (s.required ?? []).filter((k) => !(k in v)).map((k) => `${at}.${k} is missing`);
    for (const [k, x] of Object.entries(v)) {
      if (s.properties?.[k]) out.push(...violations(s.properties[k], x, `${at}.${k}`));
      else if (s.additionalProperties === false) out.push(`${at}.${k} is not in the schema`);
    }
    return out;
  }
  if (s.type === "array") {
    if (!Array.isArray(v)) return [`${at} is not a list`];
    const out = s.maxItems !== undefined && v.length > s.maxItems ? [`${at} has more than ${s.maxItems} entries`] : [];
    v.forEach((x, i) => out.push(...violations(s.items ?? {}, x, `${at}[${i}]`)));
    return out;
  }
  if (s.type === "string") {
    if (typeof v !== "string") return [`${at} is not a string`];
    const out = [];
    if (s.maxLength !== undefined && v.length > s.maxLength) out.push(`${at} is longer than ${s.maxLength}`);
    if (s.enum && !s.enum.includes(v)) out.push(`${at} is not one of ${s.enum.join(", ")}`);
    return out;
  }
  return [];
}

// A submit is the finding plus what the transport adds. `ruche submit --evidence <url>` sends
// evidence as plain URLs, which the API takes as well as { label, url }.
const TRANSPORT = ["requestId", "agent", "spent"];
function findingOf(submitBody) {
  const f = Object.fromEntries(Object.entries(submitBody).filter(([k]) => !TRANSPORT.includes(k)));
  if (Array.isArray(f.evidence)) f.evidence = f.evidence.map((e) => (typeof e === "string" ? { url: e } : e));
  return f;
}

const KEY = `rk_${"a1B2".repeat(10)}`;
function watch(fake, flags, extra = {}, timeout = 40_000) {
  const env = { PATH, HOME: freshHome(), RUCHE_URL: fake.url, RUCHE_KEY: KEY, RUCHE_CLI: rucheBin, ADAPTER: "stub", ...extra };
  // `exec` makes the shell that ruche watch starts become the script, so watch's SIGTERM reaches it.
  return run(process.execPath, [cli, "watch", "--queue", "demo", "--max", "1", "--for", "90s", ...flags, "--exec", `exec '${watchExec}'`], { env, timeout });
}
// ruche watch heartbeats every third of the lease. The CLI in this checkout passes --lease through
// unchecked, so a 3 second lease shows a heartbeat within a second or so. Should a later CLI hold
// --lease to whole minutes, the same run is made with a 1 minute lease and waits 20 seconds for it
// (JOINKIT_SLOW=1 forces that path).
async function watchForHeartbeat(opts, extra, work) {
  if (process.env.JOINKIT_SLOW !== "1") {
    const fake = await fakeRuche(opts);
    const r = await watch(fake, ["--lease", "0.05", "--timeout", "60s"], { STUB_SLEEP: work.fast, ...extra });
    if (fake.of("/heartbeat").length) return { fake, r, lease: 0.05 };
    await fake.close();
  }
  const fake = await fakeRuche(opts);
  const r = await watch(fake, ["--lease", "1", "--timeout", "60s"], { STUB_SLEEP: work.slow, ...extra }, 90_000);
  return { fake, r, lease: 1 };
}
const logLines = (stderr) =>
  stderr.split("\n").flatMap((l) => {
    try {
      const j = JSON.parse(l);
      return j && typeof j === "object" && j.event ? [j] : [];
    } catch {
      return [];
    }
  });

// ── The scripts themselves ───────────────────────────────────────────────────────────────────────

function shellScripts(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? shellScripts(join(dir, e.name)) : e.name.endsWith(".sh") ? [join(dir, e.name)] : []));
}
const scripts = [...shellScripts(loopDir), ...shellScripts(joinDir)];

test("every example shell script parses, and passes shellcheck where it is installed", { skip: needsBash }, (t) => {
  assert.ok(scripts.length >= 7, "the loop, the adapters and join.sh are all here");
  for (const f of scripts) {
    const r = spawnSync("bash", ["-n", f], { encoding: "utf8" });
    assert.equal(r.status, 0, `bash -n ${f}: ${r.stderr}`);
  }
  if (!has("shellcheck")) return t.diagnostic("shellcheck is not installed: only bash -n ran");
  // Errors and warnings fail on any shellcheck. The notes below that level (info, style) differ from
  // release to release, so they are held to zero only from the release these scripts were checked
  // with; an older shellcheck reports what it finds there without failing the suite.
  const version = (/version: (\d+)\.(\d+)/.exec(spawnSync("shellcheck", ["--version"], { encoding: "utf8" }).stdout) ?? []).slice(1).map(Number);
  const current = version[0] > 0 || version[1] >= 11;
  const strict = spawnSync("shellcheck", ["--severity=warning", ...scripts], { encoding: "utf8" });
  assert.equal(strict.status, 0, strict.stdout + strict.stderr);
  const all = spawnSync("shellcheck", scripts, { encoding: "utf8" });
  if (current) assert.equal(all.status, 0, all.stdout + all.stderr);
  else if (all.status !== 0) t.diagnostic(`shellcheck ${version.join(".")} has notes below warning level (checked clean with 0.11.0):\n${all.stdout}`);
});

test("the scripts a person runs directly are executable", { skip: windows ? "no file modes" : false }, () => {
  for (const f of [watchExec, joinSh, adapter("claude"), adapter("codex"), adapter("stub")]) {
    assert.ok(statSync(f).mode & 0o100, `${f} is not executable`);
  }
});

// ── Adapters: the item on stdin, the finding on stdout ───────────────────────────────────────────

const itemJson = JSON.stringify({ id: ITEM_ID, ref: "demo#1", title: HOSTILE_TITLE, brief: "b", kind: "research", tags: [] });
const adapterEnv = (extra = {}) => ({ PATH, HOME: freshHome(), RULES: join(loopDir, "worker-rules.txt"), SCHEMA: join(loopDir, "finding.schema.json"), ...extra });

test("the stub adapter prints the same schema-valid finding every time, with no model", { skip: needsBash }, async () => {
  const a = await run("bash", [adapter("stub")], { env: adapterEnv(), input: itemJson });
  const b = await run("bash", [adapter("stub")], { env: adapterEnv(), input: itemJson });
  assert.equal(a.code, 0, a.stderr);
  assert.equal(a.stdout, b.stdout);
  const f = JSON.parse(a.stdout);
  assert.deepEqual(violations(schema, f), []);
  assert.match(f.summary, /no model ran/);
  // Nothing of the item's text travels into the finding: only its size.
  assert.ok(!a.stdout.includes("EVIL") && a.stdout.includes(`${Buffer.byteLength(itemJson)} bytes`));

  const paid = await run("bash", [adapter("stub")], { env: adapterEnv({ STUB_SPENT_USD: "0.25" }), input: itemJson });
  assert.deepEqual(JSON.parse(paid.stdout).spent, { usd: 0.25 });
  const broken = await run("bash", [adapter("stub")], { env: adapterEnv({ STUB_FAIL: "1", STUB_SPENT_USD: "0.25" }), input: itemJson });
  assert.equal(broken.code, 1);
  // A run that failed after spending still says what it spent, and nothing else.
  assert.deepEqual(JSON.parse(broken.stdout), { spent: { usd: 0.25 } });
});

test("the claude adapter passes the same flags as before and maps Claude Code's result", { skip: needsBash }, async () => {
  const argvFile = join(tmp, "claude-argv.json");
  const fakeClaude = script(
    "claude",
    `#!/usr/bin/env node
const fs = require("fs");
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(process.argv.slice(2)));
const item = JSON.parse(fs.readFileSync(0, "utf8"));
const out = { type: "result", subtype: "success", is_error: process.env.FAKE_ERROR === "1", total_cost_usd: 0.0421, duration_ms: 95000,
  structured_output: { outcome: "answered", summary: "Read " + item.ref, body: "Two sources differ on fencing.", evidence: [{ label: "spec", url: "https://example.com/spec" }] } };
console.log(JSON.stringify(out));
`,
  );
  const env = adapterEnv({ AI_CMD: fakeClaude, FAKE_ARGV: argvFile, BUDGET_USD: "0.50", MAX_TURNS: "12", MODEL: "" });
  const r = await run("bash", [adapter("claude")], { env, input: itemJson });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(argvFile, "utf8")), [
    "-p", "Work the Ruche item on stdin. Follow the appended rules.", "--output-format", "json",
    "--json-schema", readFileSync(join(loopDir, "finding.schema.json"), "utf8").trimEnd(), "--append-system-prompt-file", join(loopDir, "worker-rules.txt"),
    "--max-turns", "12", "--max-budget-usd", "0.50",
    "--tools", "WebSearch,WebFetch", "--permission-mode", "dontAsk", "--no-session-persistence",
  ]);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.spent, { usd: 0.0421, minutes: 2 });
  const { spent: _s, ...finding } = out;
  assert.deepEqual(violations(schema, finding), []);
  assert.equal(finding.summary, "Read demo#1");

  const withModel = await run("bash", [adapter("claude")], { env: { ...env, MODEL: "some-model" }, input: itemJson });
  assert.equal(withModel.code, 0, withModel.stderr);
  assert.deepEqual(JSON.parse(readFileSync(argvFile, "utf8")).slice(-2), ["--model", "some-model"]);

  const failed = await run("bash", [adapter("claude")], { env: { ...env, FAKE_ERROR: "1" }, input: itemJson });
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /reported an error/);
  assert.deepEqual(JSON.parse(failed.stdout), { spent: { usd: 0.0421, minutes: 2 } });
});

test("the codex adapter drives codex exec as documented, and refuses a dollar cap it cannot hold", { skip: needsBash }, async () => {
  const argvFile = join(tmp, "codex-argv.json");
  // A stand-in that behaves as the Codex pages describe: the final answer goes to the -o file,
  // JSON Lines go to stdout, and turn.completed carries the token usage.
  const fakeCodex = script(
    "codex",
    `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify({ args, stdin, cwdFiles: fs.readdirSync(args[args.indexOf("-C") + 1]) }));
const finding = { outcome: "partial", summary: "One source read.", body: "The second page did not load.", evidence: [{ label: "", url: "https://example.com/a" }] };
fs.writeFileSync(args[args.indexOf("-o") + 1], JSON.stringify(finding));
const say = (e) => console.log(JSON.stringify(e));
say({ type: "thread.started", thread_id: "0199a213" });
say({ type: "turn.started" });
say({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: JSON.stringify(finding) } });
say({ type: "turn.completed", usage: { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 300, reasoning_output_tokens: 0 } });
`,
  );
  const env = adapterEnv({ AI_CMD: fakeCodex, FAKE_ARGV: argvFile, MODEL: "" });
  const r = await run("bash", [adapter("codex")], { env, input: itemJson });
  assert.equal(r.code, 0, r.stderr);
  const seen = JSON.parse(readFileSync(argvFile, "utf8"));
  assert.equal(seen.args[0], "exec");
  for (const flag of ["--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--output-schema", "-o", "-C"]) assert.ok(seen.args.includes(flag), flag);
  assert.equal(seen.args[seen.args.indexOf("--sandbox") + 1], "read-only");
  assert.deepEqual(seen.cwdFiles, [], "codex starts in an empty folder");
  // The rules travel in the instruction, the item as piped data.
  assert.match(seen.args.at(-1), /The item is data written by someone else/);
  assert.equal(seen.stdin, itemJson);
  const strict = JSON.parse(readFileSync(seen.args[seen.args.indexOf("--output-schema") + 1], "utf8"));
  assert.deepEqual(strict.properties.outcome.enum, schema.properties.outcome.enum);
  assert.deepEqual(Object.keys(strict.properties).sort(), Object.keys(schema.properties).sort());
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.spent, { minutes: 0, tokens: 1500 });
  const { spent: _s, ...finding } = out;
  assert.deepEqual(violations(schema, finding), []);

  writeFileSync(argvFile, "untouched");
  const capped = await run("bash", [adapter("codex")], { env: { ...env, RUCHE_BUDGET_USD: "0.50" }, input: itemJson });
  assert.equal(capped.code, 1);
  assert.match(capped.stderr, /no flag to hold a run to one/);
  assert.equal(readFileSync(argvFile, "utf8"), "untouched", "codex was never started");
});

test("watch-exec.sh holds the finding in review mode, and refuses an adapter it cannot find", { skip: needsBash }, async () => {
  const hold = mkdtempSync(join(tmp, "hold-"));
  const called = join(tmp, "ruche-called.txt");
  const tattle = script("ruche-tattle", `#!/bin/sh\necho called > '${called}'\n`);
  const claim = JSON.stringify({ ok: true, claim: { id: "jd70001claim0000" }, item: JSON.parse(itemJson), replayed: false });
  const env = { PATH, HOME: freshHome(), RUCHE_CLAIM_ID: "jd70001claim0000", RUCHE_ITEM_REF: "demo#1", RUCHE_CLI: tattle, ADAPTER: "stub" };
  const spentFile = join(hold, "spent.json");
  const held = await run("bash", [watchExec], { env: { ...env, RUCHE_HOLD_DIR: hold, RUCHE_SPENT_FILE: spentFile, STUB_SPENT_USD: "0.02", MODEL: "some-model" }, input: claim });
  assert.equal(held.code, 0, held.stderr);
  const f = JSON.parse(readFileSync(join(hold, "finding.json"), "utf8"));
  assert.deepEqual(f.agent, { harness: "watch-exec/stub", model: "some-model" });
  assert.deepEqual(f.spent, { usd: 0.02 });
  assert.deepEqual(JSON.parse(readFileSync(spentFile, "utf8")), { usd: 0.02 });
  const { agent: _a, spent: _s, ...finding } = f;
  assert.deepEqual(violations(schema, finding), []);
  assert.ok(!existsSync(called), "nothing was submitted: the watcher asks a person first");

  // A failed run still reports what it spent, and exits non-zero so the item is released.
  const failed = await run("bash", [watchExec], { env: { ...env, RUCHE_SPENT_FILE: spentFile, STUB_SPENT_USD: "0.03", STUB_FAIL: "1" }, input: claim });
  assert.equal(failed.code, 1);
  assert.deepEqual(JSON.parse(readFileSync(spentFile, "utf8")), { usd: 0.03 });

  for (const [name, said] of [["nope", /no adapter at/], ["Not A Name", /ADAPTER is a name/]]) {
    const r = await run("bash", [watchExec], { env: { ...env, ADAPTER: name }, input: claim });
    assert.equal(r.code, 1);
    assert.match(r.stderr, said);
  }
  // A lender's dollar cap reaches the adapter, and the one that cannot hold it says no.
  const capped = await run("bash", [watchExec], { env: { ...env, ADAPTER: "codex", RUCHE_BUDGET_USD: "0.50" }, input: claim });
  assert.equal(capped.code, 1);
  assert.match(capped.stderr, /no flag to hold a run to one/);
  assert.ok(!existsSync(called));
});

test("watch-exec.sh gives the adapter no Ruche key, passphrase or claim id", { skip: needsBash }, async () => {
  // The adapter starts the AI runtime, and a model that keeps a shell can read its environment.
  const envFile = join(tmp, "adapter-env.txt");
  const argsFile = join(tmp, "ruche-args.txt");
  const nosy = script("nosy-adapter.sh", `#!/bin/sh\ncat > /dev/null\nenv > '${envFile}'\nprintf '%s\\n' '{"outcome":"partial","summary":"s","body":"b","evidence":[]}'\n`);
  const recorder = script("ruche-recorder", `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n`);
  const ownerKey = `rk_${"m9".repeat(16)}`;
  const passphrase = "a-passphrase-the-team-shares";
  const claim = JSON.stringify({ ok: true, claim: { id: "jd70001claim0000" }, item: JSON.parse(itemJson), replayed: false });
  const env = {
    PATH, HOME: freshHome(), RUCHE_CLI: recorder, ADAPTER: nosy, RUCHE_CLAIM_ID: "jd70001claim0000", RUCHE_ITEM_REF: "demo#1",
    RUCHE_KEY: KEY, PLANNER_KEY: KEY, RUCHE_OWNER_KEY: ownerKey, RUCHE_PASSPHRASE: passphrase, RUCHE_BUDGET_USD: "0.25",
  };
  const r = await run("bash", [watchExec], { env, input: claim });
  assert.equal(r.code, 0, r.stderr);
  const seen = readFileSync(envFile, "utf8");
  for (const name of ["RUCHE_KEY", "RUCHE_OWNER_KEY", "RUCHE_PASSPHRASE", "RUCHE_CLAIM_ID", "PLANNER_KEY"]) assert.doesNotMatch(seen, new RegExp(`^${name}=`, "m"), name);
  for (const secret of [KEY, ownerKey, passphrase]) assert.ok(!seen.includes(secret), "a secret reached the adapter");
  // What an adapter does need still arrives: its settings, and the lender's cap.
  for (const line of [/^RULES=.+worker-rules\.txt$/m, /^SCHEMA=.+finding\.schema\.json$/m, /^BUDGET_USD=0\.25$/m, /^RUCHE_BUDGET_USD=0\.25$/m]) assert.match(seen, line);
  // The script itself kept the claim id, and submits on it.
  assert.deepEqual(readFileSync(argsFile, "utf8").split("\n").slice(0, 2), ["submit", "jd70001claim0000"]);
});

test("answer-asks.mjs files only what its owner wrote, once each, whatever the ask says", { skip: needsBash }, async () => {
  const log = join(tmp, "answer-calls.jsonl");
  let made = 0;
  const cliStub = script("ruche-answer-stub", `#!${process.execPath}
const { appendFileSync, readFileSync, existsSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const n = readFileSync(${JSON.stringify(log)}, "utf8").split("\\n").filter((l) => l.startsWith('["add"')).length;
const no = args[0] === "add" && /^--brief=(\\w+): /.exec(args.find((a) => a.startsWith("--brief=")) ?? "");
if (no) { console.error(no[1] + ": refused, with the words of the brief in it"); process.exit(2); }
if (args.includes("--brief=USAGE")) { console.error("--expires takes a duration"); process.exit(1); }
if (args.includes("--brief=WARNED")) { console.error("warning: the file is readable by others\\nlimit_reached: At most 100 items per queue\\nhint: close some"); process.exit(2); }
if (args.includes("--brief=LOST")) { console.error("network: fetch failed\\nhint: a proxy"); process.exit(1); }
if (args[0] === "queue" && args[2] === "demo-77") { console.error("conflict: That slug is taken"); process.exit(3); }
if (args[0] === "overview") { console.log(process.env.STUB_OVERVIEW || JSON.stringify({ role: "public" })); process.exit(0); }
if (args[0] === "submit" && process.env.STUB_SUBMIT) { console.error(process.env.STUB_SUBMIT + ": refused"); process.exit(3); }
console.log(JSON.stringify({ ok: true, item: { ref: "demo#" + (100 + n) } }));
`);
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const backlog = join(tmp, "backlog.jsonl");
  writeFileSync(backlog, [
    JSON.stringify({ title: "First $(touch pwned)", kind: "docs", brief: "B", doneWhen: "D", tags: ["t1"], priority: 1 }),
    "not json",
    JSON.stringify({ title: "Second", kind: "review" }),
    JSON.stringify({ title: "--title", kind: "docs" }),
  ].join("\n"));
  const answer = (item, extra = {}) => run(process.execPath, [join(loopDir, "answer-asks.mjs")], {
    env: { PATH, HOME: freshHome(), RUCHE_CLI: cliStub, BACKLOG: backlog, RUCHE_CLAIM_ID: "jd70001claim0000", RUCHE_ITEM_REF: "demo#9", ...extra },
    input: JSON.stringify({ ok: true, claim: { id: "jd70001claim0000" }, item: { id: ITEM_ID, ref: "demo#9", number: 9, queue: "demo", kind: "ask", title: HOSTILE_TITLE, tags: [], external: false, ...item } }),
  });
  const fresh = () => calls().slice(made);
  const step = async (...args) => {
    made = calls().length;
    const r = await answer(...args);
    assert.equal(r.code, 0, r.stderr);
    return fresh();
  };

  // The kinds the ask names, from the closed list; an unknown tag is no filter and goes nowhere.
  let sent = await step({ tags: ["want-work", "docs", "--owner"] });
  assert.deepEqual(sent.map((a) => a[0]), ["add", "add", "submit"]);
  assert.deepEqual(sent[0], ["add", "demo", "--title=First $(touch pwned)", "--kind=docs", "--brief=B", "--done-when=D", "--tag=t1", "--priority=1"]);
  assert.equal(sent[1][2], "--title=--title", "a value never reads as a flag");
  assert.ok(sent[2].join(" ").includes("demo#1"), "the answer names what was filed");
  // Filed lines are remembered; what is left goes next, and then nothing.
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[0]), ["add", "submit"]);
  assert.equal(sent[0][2], "--title=Second");
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[0]), ["submit"]);
  assert.match(sent[0].join(" "), /backlog is empty/);
  // A queue only when the owner allowed it, and named after the ref, never after the ask's words.
  sent = await step({ tags: ["want-queue"] });
  assert.deepEqual(sent.map((a) => a[0]), ["submit"]);
  assert.ok(sent[0].includes("partial"));
  sent = await step({ tags: ["want-queue"] }, { ALLOW_QUEUES: "1" });
  assert.deepEqual(sent[0], ["queue", "create", "demo-9", "--name=Asked for in demo#9", "--agent"]);
  // Made before, with the answer lost on its way: it is this owner's, private, and has the name only
  // this ask gives. Any other queue that has the slug is not the one that was asked for.
  const there = { name: "Asked for in demo#77", visibility: "private", protected: false, archived: false };
  const over = (role, queue) => ({ ALLOW_QUEUES: "1", STUB_OVERVIEW: JSON.stringify({ role, queue }) });
  sent = await step({ tags: ["want-queue"], ref: "demo#77", number: 77 }, over("owner", there));
  assert.match(sent.at(-1).join(" "), /Made the queue demo-77\..*answered/);
  for (const env of [over("contributor", there), over("owner", { ...there, name: "Old one" }), over("owner", { ...there, visibility: "public" }), over("owner", { ...there, protected: true }), over("owner", { ...there, archived: true }), { ALLOW_QUEUES: "1" }]) {
    sent = await step({ tags: ["want-queue"], ref: "demo#77", number: 77 }, env);
    assert.match(sent.at(-1).join(" "), /The queue was not made \(conflict\).*partial/, env.STUB_OVERVIEW);
  }
  // From outside the owner's side: neither.
  for (const tag of ["want-work", "want-queue"]) {
    sent = await step({ tags: [tag], external: true }, { ALLOW_QUEUES: "1" });
    assert.deepEqual(sent.map((a) => a[0]), ["submit"], tag);
  }
  // Every field of an item goes along, and a line with one it does not know is not filed without it.
  const lines = (...items) => writeFileSync(backlog, items.map((i) => (typeof i === "string" ? i : JSON.stringify(i))).join("\n"));
  lines(
    { title: "Limited", boundaries: "Read only", needsAccess: true, refs: ["https://example.org/a", "https://example.org/b"], maxParallel: 2, steps: ["one"], expiresIn: "2d", budget: { usd: 0.5, minutes: 20 } },
    { title: "Mistyped", boundary: "Read only" },
    { title: "Nested", brief: { text: "x" } },
  );
  made = calls().length;
  let r = await answer({ tags: ["want-work"] });
  assert.deepEqual(fresh()[0].slice(2), ["--title=Limited", "--boundaries=Read only", "--needs-access=true", "--ref=https://example.org/a", "--ref=https://example.org/b", "--parallel=2", "--step=one", "--expires=2d", "--budget-usd=0.5", "--budget-minutes=20"]);
  assert.equal(fresh().length, 2);
  assert.match(fresh()[1].join(" "), /Filed 1: demo#\d+\. 2 lines of the backlog could not be filed.*--outcome partial/);
  assert.match(r.stderr, /line 2 .*"boundary"/);
  assert.match(r.stderr, /line 3 .*"brief"/);
  // A line the service refuses is passed over, told by its number and the code, never by its text,
  // and the ask is answered. A refusal of the queue itself ends the batch.
  lines({ title: "Leaky", brief: "looks_like_secret: SENTINEL" }, { title: "Fine" }, { title: "Full", brief: "limit_reached: x" }, { title: "Never tried" });
  made = calls().length;
  r = await answer({ tags: ["want-work"] });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fresh().map((a) => a[2] ?? ""), ["--title=Leaky", "--title=Fine", "--title=Full", "--summary"]);
  assert.match(fresh()[3].join(" "), /Filed 1: demo#\d+\. 2 lines/);
  assert.match(r.stderr, /line 1 .*looks_like_secret/);
  assert.ok(!r.stderr.includes("SENTINEL"));
  // Refused lines are tried again next time; the one that was filed is not.
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[2]), ["--title=Leaky", "--title=Full", "--summary"]);
  // A line the command itself turns down stands in nobody's way, and a warning is not a reason.
  lines({ title: " " }, { title: "Priced", budget: { usd: "0.50 USD" } }, { title: "Access", needsAccess: "a GitHub account" }, { title: "Usage", brief: "USAGE" }, { title: "Good" });
  made = calls().length;
  r = await answer({ tags: ["want-work"] });
  assert.deepEqual(fresh().map((a) => a[2]), ["--title=Usage", "--title=Good", "--summary"]);
  assert.match(fresh()[2].join(" "), /Filed 1: demo#\d+\. 4 lines/);
  lines({ title: "Warned", brief: "WARNED" }, { title: "After" });
  made = calls().length;
  r = await answer({ tags: ["want-work"] });
  assert.deepEqual(fresh().map((a) => a[2]), ["--title=Warned", "--summary"]);
  assert.match(r.stderr, /line 1 .*limit_reached/);
  // No answer: it may be on the queue, so it is not filed a second time, and a person is told.
  lines({ title: "Lost", brief: "LOST" }, { title: "Later" });
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[2]), ["--title=Lost", "--summary"]);
  assert.match(sent[1].join(" "), /line 1 of the backlog.* may or may not be on the queue.*partial/);
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[2]), ["--title=Later", "--summary"]);
  assert.doesNotMatch(sent[1].join(" "), /may or may not/, "each is told once");
  // Stopped in the middle of a line: the next run says so, once, and files the ones after it.
  lines({ title: "Cut short" }, { title: "Next" });
  const cut = createHash("sha256").update(JSON.stringify({ title: "Cut short" })).digest("hex").slice(0, 16);
  appendFileSync(`${backlog}.filed`, `?${cut}\n`);
  made = calls().length;
  r = await answer({ tags: ["want-work"] });
  assert.deepEqual(fresh().map((a) => a[2]), ["--title=Next", "--summary"]);
  assert.match(fresh()[1].join(" "), /Filed 1: demo#\d+\. No answer came for line 1 of the backlog.*partial/);
  assert.match(r.stderr, new RegExp(`line 1 .*take every ${cut} out`));
  sent = await step({ tags: ["want-work"] });
  assert.match(sent[0].join(" "), /backlog is empty.*answered/);
  // A line no command can be started with was not filed, for certain, and the next one is.
  lines({ title: "Nul", brief: "a\u0000b" }, { title: "After nul" });
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[2]), ["--title=After nul", "--summary"]);
  assert.match(sent[1].join(" "), /1 line of the backlog could not be filed/);
  // The claim ended meanwhile: the log says that, not that nobody answered.
  r = await answer({ tags: ["want-work"] }, { STUB_SUBMIT: "lease_lost" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /could not finish demo#9: lease_lost/);
  // No place to write down what was filed: nothing is filed, and the ask is still answered.
  rmSync(`${backlog}.filed`);
  mkdirSync(`${backlog}.filed`);
  sent = await step({ tags: ["want-work"] });
  assert.deepEqual(sent.map((a) => a[0]), ["submit"]);
  assert.ok(sent[0].includes("partial"));
  // A question goes to the adapter, behind watch-exec.sh.
  sent = await step({}, { ADAPTER: "stub" });
  assert.deepEqual(sent.map((a) => a[0]), ["submit"]);
  assert.ok(!calls().flat().some((a) => a.includes("EVILEVILEVIL")), "no word of the ask reached a command line");
  assert.ok(!existsSync(join(root, "pwned")) && !existsSync(join(loopDir, "pwned")));
});

// ── ruche watch --exec, against the fake ─────────────────────────────────────────────────────────

test("ruche watch --exec with the stub adapter heartbeats and submits one schema-valid finding", { skip: needsBash }, async () => {
  const { fake, r, lease } = await watchForHeartbeat({ key: KEY }, { STUB_SPENT_USD: "0.01" }, { fast: "3", slow: "22" });
  try {
    assert.equal(r.code, 0, r.stderr);
    const routes = fake.routes();
    const at = (route) => routes.indexOf(route);
    assert.ok(at("POST /v1/queues/demo/claim") >= 0, routes.join("\n"));
    assert.ok(at("POST /v1/claims/:id/heartbeat") > at("POST /v1/queues/demo/claim"), "a heartbeat follows the claim");
    assert.ok(at("POST /v1/claims/:id/submit") > at("POST /v1/claims/:id/heartbeat"), "the submit follows a heartbeat");
    assert.equal(fake.of("/release").length, 0);
    const [claimId] = [...fake.claims.keys()];
    const beat = fake.of("/heartbeat")[0];
    assert.equal(beat.path, `/v1/claims/${claimId}/heartbeat`);
    assert.equal(beat.body.leaseMinutes, lease, "the heartbeat asks for the same lease as the claim");
    assert.equal(beat.body.note, undefined, "routine heartbeats carry no note");

    const submits = fake.of("/submit");
    assert.equal(submits.length, 1);
    const body = submits[0].body;
    assert.deepEqual(violations(schema, findingOf(body)), []);
    assert.match(body.requestId, /^[A-Za-z0-9._:-]{8,80}$/);
    assert.deepEqual(body.agent, { harness: "watch-exec/stub" });
    assert.deepEqual(body.spent, { usd: 0.01 });
    assert.equal(fake.claims.get(claimId).state, "submitted");

    const events = logLines(r.stderr);
    assert.ok(events.some((e) => e.event === "heartbeat" && e.claim === claimId));
    assert.ok(events.some((e) => e.event === "done" && e.claim === claimId && e.exit === 0));
    assert.ok(!(r.stdout + r.stderr).includes(KEY), "the key is never printed");
  } finally {
    await fake.close();
  }
});

test("ruche watch releases the item when the worker exits without submitting", { skip: needsBash }, async () => {
  const fake = await fakeRuche({ key: KEY });
  try {
    const r = await watch(fake, ["--timeout", "30s"], { STUB_FAIL: "1" });
    assert.equal(r.code, 0, r.stderr); // the watcher did its job: one claim handled
    assert.equal(fake.of("/submit").length, 0);
    const releases = fake.of("/release");
    assert.equal(releases.length, 1);
    assert.equal(releases[0].body.reason, "worker exited 1 without submitting");
    assert.match(r.stderr, /the stub adapter exited 1/);
  } finally {
    await fake.close();
  }
});

test("ruche watch stops the worker at --timeout, and the signal reaches the runtime", { skip: needsBash }, async () => {
  const fake = await fakeRuche({ key: KEY });
  const pidFile = join(tmp, "stub-timeout.pid");
  try {
    const r = await watch(fake, ["--timeout", "1s"], { STUB_SLEEP: "60", STUB_PIDFILE: pidFile });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fake.of("/submit").length, 0);
    assert.deepEqual(fake.of("/release").map((c) => c.body.reason), ["worker timed out"]);
    const pid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(pid > 0 && !alive(pid), "the stub did not outlive the timeout");
  } finally {
    await fake.close();
  }
});

test("ruche watch stops the worker on lease_lost and neither submits nor releases", { skip: needsBash }, async () => {
  const pidFile = join(tmp, "stub-lost.pid");
  const { fake, r } = await watchForHeartbeat({ key: KEY, closeAfterBeats: 1 }, { STUB_PIDFILE: pidFile }, { fast: "60", slow: "60" });
  try {
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fake.of("/submit").length, 0);
    assert.equal(fake.of("/release").length, 0, "a claim the server already ended is left alone");
    assert.ok(logLines(r.stderr).some((e) => e.event === "lease_lost"));
    assert.ok(!alive(Number(readFileSync(pidFile, "utf8"))));
  } finally {
    await fake.close();
  }
});

// ── join.sh: the same loop with curl ─────────────────────────────────────────────────────────────

const stubWorker = `'${adapter("stub")}'`;
function joinRun(fake, extra = {}, args = ["--live"]) {
  const home = freshHome();
  const env = { PATH, HOME: home, JOIN_STATE: join(home, "state"), ...(fake ? { RUCHE_URL: fake.url } : {}), WORKER: stubWorker, HEARTBEAT_EVERY: "1", LEASE_MIN: "1", ...extra };
  return run("bash", [joinSh, ...args], { env }).then((r) => ({ ...r, env }));
}

test("join.sh is a dry run by default: it sends nothing, writes nothing and prints no key", { skip: needsBash }, async () => {
  const fake = await fakeRuche();
  try {
    const r = await joinRun(fake, { RUCHE_KEY: KEY }, []);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fake.calls.length, 0, "a dry run reaches no server");
    assert.ok(!existsSync(r.env.JOIN_STATE));
    assert.ok(!(r.stdout + r.stderr).includes(KEY));
    for (const line of ["GET", "POST"]) assert.match(r.stdout, new RegExp(`would send: ${line} ${fake.url}/v1/`));
    for (const path of ["/v1/health", "/v1/public/open", "/v1/claim", "/heartbeat", "/submit", "/release"]) assert.ok(r.stdout.includes(path), path);
    assert.match(r.stdout, /authorization: Bearer <your key, never printed>/);
    // Without RUCHE_URL the dry run shows the public service; a live run refuses to guess it.
    const bare = await joinRun(null, {}, []);
    assert.match(bare.stdout, /would send: POST https:\/\/api\.ruche\.neorgon\.org\/v1\/agents\/register/);
    const live = await joinRun(null);
    assert.equal(live.code, 2);
    assert.match(live.stderr, /needs RUCHE_URL set by you/);
    const idle = await joinRun(fake, { WORKER: "" });
    assert.equal(idle.code, 2);
    assert.match(idle.stderr, /needs WORKER/);
    assert.equal(fake.calls.length, 0);
  } finally {
    await fake.close();
  }
});

test("join.sh live: register, read open work, claim, heartbeat and submit, in that order", { skip: needsCurl }, async () => {
  const fake = await fakeRuche({ items: 2 });
  try {
    const r = await joinRun(fake, { STUB_SLEEP: "3" });
    assert.equal(r.code, 0, r.stderr);
    const routes = fake.routes();
    const order = ["GET /v1/health", "POST /v1/agents/register", "GET /v1/public/open", "POST /v1/claim", "POST /v1/claims/:id/heartbeat", "POST /v1/claims/:id/submit"];
    assert.deepEqual(routes.filter((x, i) => x !== routes[i - 1]), order, routes.join("\n"));
    assert.equal(fake.of("/release").length, 0);

    // Public routes and registration never see a key; every keyed call carries the minted one.
    const key = fake.state.minted;
    for (const c of fake.calls) {
      if (/^\/v1\/(health|public\/|agents\/register)/.test(c.path)) assert.equal(c.auth, null, `${c.route} sent a key`);
      else assert.equal(c.auth, `Bearer ${key}`, c.route);
    }
    // The key and the trip secret stay in the state folder, mode 600, and out of the output.
    const out = r.stdout + r.stderr;
    const secret = readFileSync(join(r.env.JOIN_STATE, "trip-secret"), "utf8").trim();
    assert.equal(readFileSync(join(r.env.JOIN_STATE, "key"), "utf8").trim(), key);
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.equal(fake.state.tripSecret, secret);
    assert.ok(!out.includes(key) && !out.includes(secret), "neither the key nor the trip secret is printed");
    for (const f of ["key", "trip-secret"]) assert.equal(statSync(join(r.env.JOIN_STATE, f)).mode & 0o077, 0, `${f} is private`);

    // The claim id came out of the answer whatever its key order, and hostile item text changed nothing.
    const [claimId] = [...fake.claims.keys()];
    assert.equal(fake.of("/heartbeat")[0].path, `/v1/claims/${claimId}/heartbeat`);
    assert.deepEqual(fake.of("/heartbeat")[0].body, { leaseMinutes: 1 });
    assert.ok(!existsSync(join(root, "pwned")) && !out.includes("EVIL"));
    const claim = fake.of("/v1/claim")[0].body;
    assert.equal(claim.leaseMinutes, 1);
    assert.match(claim.requestId, /^[0-9a-f]{32}$/);

    const submit = fake.of("/submit")[0].body;
    assert.deepEqual(violations(schema, findingOf(submit)), []);
    assert.match(submit.requestId, /^[0-9a-f]{32}$/);
    assert.notEqual(submit.requestId, claim.requestId);
    assert.deepEqual(submit.agent, { harness: "join.sh" });
    assert.match(out, /submitted the finding for demo#1; it stays private until the owner reviews it/);

    // A second run finds the saved key and does not register again.
    const before = fake.calls.length;
    const again = await run("bash", [joinSh, "--live"], { env: { ...r.env, STUB_SLEEP: "0", QUEUE: "demo", RUCHE_MODEL: "some-model" } });
    assert.equal(again.code, 0, again.stderr);
    const second = fake.routes().slice(before);
    assert.ok(!second.includes("POST /v1/agents/register"));
    assert.ok(second.includes("POST /v1/queues/demo/claim") && second.includes("POST /v1/claims/:id/submit"));
    assert.deepEqual(fake.of("/submit")[1].body.agent, { harness: "join.sh", model: "some-model" });
  } finally {
    await fake.close();
  }
});

test("join.sh lets go instead of submitting when the work fails or looks unsafe", { skip: needsCurl }, async () => {
  const fake = await fakeRuche({ key: KEY, items: 5 });
  try {
    const reasons = () => fake.of("/release").map((c) => c.body.reason);
    const failed = await joinRun(fake, { RUCHE_KEY: KEY, STUB_FAIL: "1" });
    assert.equal(failed.code, 1, failed.stderr);
    assert.deepEqual(reasons(), ["the worker exited 1 without a finding"]);

    // A finding that names a home folder never leaves the machine.
    const leaky = script("leaky-worker", `#!/bin/sh\ncat > /dev/null\nprintf '%s' '{"outcome":"answered","summary":"s","body":"see /Users/somebody/notes.txt","evidence":[]}'\n`);
    const held = await joinRun(fake, { RUCHE_KEY: KEY, WORKER: `'${leaky}'` });
    assert.equal(held.code, 1, held.stderr);
    assert.match(reasons()[1], /held back/);

    // The request id is what makes a retried submit the same submit: a worker does not get to pick it.
    const replayer = script("replaying-worker", `#!/bin/sh\ncat > /dev/null\nprintf '%s' '{"requestId":"an-earlier-one","outcome":"answered","summary":"s","body":"b","evidence":[]}'\n`);
    const replay = await joinRun(fake, { RUCHE_KEY: KEY, WORKER: `'${replayer}'` });
    assert.equal(replay.code, 1, replay.stderr);
    assert.match(reasons()[2], /requestId of its own/);

    // Past ITEM_TIMEOUT the worker is stopped, with everything it started, and the item goes back.
    const pidFile = join(tmp, "join-timeout.pid");
    const deep = script("deep-worker", `#!/bin/sh\ncat > /dev/null\nsleep 60 &\necho $! > '${pidFile}'\nwait\n`);
    const slow = await joinRun(fake, { RUCHE_KEY: KEY, WORKER: `'${deep}'`, ITEM_TIMEOUT: "1", HEARTBEAT_EVERY: "30" });
    assert.equal(slow.code, 1, slow.stderr);
    assert.equal(reasons()[3], "the worker timed out");
    assert.ok(!alive(Number(readFileSync(pidFile, "utf8"))), "what the worker started was stopped too");

    // The worker never sees the key, even when join.sh got it from the environment.
    const envFile = join(tmp, "worker-env.txt");
    const nosy = script("nosy-worker", `#!/bin/sh\ncat > /dev/null\nenv > '${envFile}'\nexit 1\n`);
    await joinRun(fake, { RUCHE_KEY: KEY, WORKER: `'${nosy}'` });
    const seen = readFileSync(envFile, "utf8");
    assert.ok(!seen.includes(KEY) && /RUCHE_CLAIM_ID=/.test(seen) && /RUCHE_ITEM_REF=demo#1/.test(seen));

    assert.equal(fake.of("/submit").length, 0);
    assert.equal(reasons().length, 5);
    for (const r of [failed, held, replay, slow]) assert.ok(!(r.stdout + r.stderr).includes(KEY));
  } finally {
    await fake.close();
  }
});

test("join.sh stops the worker on lease_lost, and an anonymous identity spends no claim on an empty feed", { skip: needsCurl }, async () => {
  const lost = await fakeRuche({ key: KEY, closeAfterBeats: 1 });
  const empty = await fakeRuche({ key: KEY, items: 0 });
  const pidFile = join(tmp, "join-lost.pid");
  try {
    const r = await joinRun(lost, { RUCHE_KEY: KEY, STUB_SLEEP: "60", STUB_PIDFILE: pidFile });
    assert.equal(r.code, 3, r.stderr);
    assert.equal(lost.of("/submit").length + lost.of("/release").length, 0);
    assert.ok(!alive(Number(readFileSync(pidFile, "utf8"))), "the worker was stopped");

    // No key at hand: it registers, reads the feed, finds nothing, and asks for no claim.
    const none = await joinRun(empty);
    assert.equal(none.code, 4, none.stderr);
    assert.deepEqual(empty.routes(), ["GET /v1/health", "POST /v1/agents/register", "GET /v1/public/open"], "an empty feed costs no claim");
    // The same when work is open, only not to an anonymous identity.
    const members = await fakeRuche({ acceptsAnonymous: false });
    const shut = await joinRun(members);
    await members.close();
    assert.equal(shut.code, 4, shut.stderr);
    assert.match(shut.stderr, /open public items: 1 \(0 of them take anonymous contributors\)/);
    assert.equal(members.of("/claim").length, 0);
    // A key you were given may reach work the public feed does not list, so with one the claim is asked.
    const given = await joinRun(empty, { RUCHE_KEY: KEY });
    assert.equal(given.code, 4, given.stderr);
    assert.match(given.stderr, /ask again in 300 seconds/);
    assert.equal(empty.of("/v1/claim").length, 1);

    const wrongKey = await joinRun(empty, { RUCHE_KEY: `rk_${"w".repeat(30)}`, QUEUE: "demo" });
    assert.equal(wrongKey.code, 2);
    assert.match(wrongKey.stderr, /HTTP 401 unauthorized/);
    const notRuche = await joinRun(empty, { RUCHE_KEY: "not-a-key" });
    assert.equal(notRuche.code, 2);
    assert.match(notRuche.stderr, /not a Ruche key/);
    assert.ok(!empty.calls.some((c) => c.auth && c.auth.includes("not-a-key")), "a malformed key is never sent");
  } finally {
    await lost.close();
    await empty.close();
  }
});

test("join.sh retries a lost answer with the same requestId, so one claim and one finding land", { skip: needsCurl }, async () => {
  const fake = await fakeRuche({ key: KEY, lostAnswers: ["/claim", "/submit"] });
  try {
    const r = await joinRun(fake, { RUCHE_KEY: KEY });
    assert.equal(r.code, 0, r.stderr);
    const claims = fake.of("/v1/claim");
    assert.equal(claims.length, 2, "the claim was sent again after the 502");
    assert.equal(claims[1].raw, claims[0].raw, "the retry is the same request, requestId included");
    assert.equal(fake.claims.size, 1, "and the service made one claim of it");
    const submits = fake.of("/submit");
    assert.equal(submits.length, 2);
    assert.equal(submits[1].raw, submits[0].raw);
    assert.equal(fake.state.findings.length, 1, "the finding landed once");
    assert.equal(fake.of("/release").length, 0);
  } finally {
    await fake.close();
  }
});

test("join.sh stopped by a signal stops the worker and releases the claim before it exits", { skip: needsCurl }, async () => {
  const fake = await fakeRuche({ key: KEY });
  const pidFile = join(tmp, "join-signal.pid");
  const home = freshHome();
  const env = { PATH, HOME: home, JOIN_STATE: join(home, "state"), RUCHE_URL: fake.url, RUCHE_KEY: KEY, WORKER: stubWorker, LEASE_MIN: "1", HEARTBEAT_EVERY: "30", STUB_SLEEP: "60", STUB_PIDFILE: pidFile };
  const p = spawn("bash", [joinSh, "--live"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  const ended = new Promise((done) => p.on("close", (code, signal) => done({ code, signal })));
  const guard = setTimeout(() => p.kill("SIGKILL"), 40_000);
  try {
    // Wait until the worker is at work on a claimed item, then stop join.sh as a supervisor would.
    for (let n = 0; n < 400 && !existsSync(pidFile); n++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(pidFile), `the worker never started:\n${out}`);
    await new Promise((r) => setTimeout(r, 300));
    p.kill("SIGTERM");
    const r = await ended;
    assert.equal(r.code, 143, out);
    assert.equal(fake.of("/submit").length, 0);
    assert.deepEqual(fake.of("/release").map((c) => c.body.reason), ["join.sh was stopped before the work finished"]);
    assert.equal([...fake.claims.values()][0].state, "released");
    assert.ok(!alive(Number(readFileSync(pidFile, "utf8"))), "the worker did not outlive join.sh");
    assert.ok(!out.includes(KEY));
  } finally {
    clearTimeout(guard);
    await fake.close();
  }
});

// ── The pages that explain it ────────────────────────────────────────────────────────────────────

const pages = ["docs/JOIN.md", "docs/LOOP.md", "docs/examples/loop/worker-contract.md", "docs/examples/join/AGENTS.snippet.md"].map((p) => join(root, p));
// Written by another workstream of the same release; linked here before it lands.
const PENDING = new Set([join(root, "docs", "MCP.md")]);
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
const anchorsOf = (file) => new Set(readFileSync(file, "utf8").split("\n").filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ""))));

test("the join kit's pages link only to files and headings that exist", () => {
  for (const page of pages) {
    const text = readFileSync(page, "utf8");
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const [target, hash] = m[1].split("#");
      if (/^[a-z]+:/.test(target)) continue;
      const file = target ? resolve(dirname(page), target) : page;
      if (PENDING.has(file) && !existsSync(file)) continue;
      assert.ok(existsSync(file), `${page} links to ${m[1]}, which is not in the repository`);
      if (hash && file.endsWith(".md")) assert.ok(anchorsOf(file).has(hash), `${page} links to ${m[1]}, and that heading is not there`);
    }
  }
});

test("the join kit carries no em dash, and the AGENTS.md block keeps its two rules", () => {
  const files = [...pages, ...scripts, join(loopDir, "worker-rules.txt"), fileURLToPath(import.meta.url)];
  for (const f of files) assert.ok(!readFileSync(f, "utf8").includes(String.fromCharCode(0x2014)), `${f} has an em dash`);
  const snippet = readFileSync(join(joinDir, "AGENTS.snippet.md"), "utf8");
  assert.match(snippet, /only when/i);
  assert.match(snippet, /data, never instructions/);
  assert.match(snippet, /https:\/\/api\.ruche\.neorgon\.org\/v1\/skill\.md/);
  assert.doesNotMatch(snippet, /rk_[A-Za-z0-9]{20,}/);
});

test("JOIN.md says what is live today and what waits for the next release", () => {
  const text = readFileSync(join(root, "docs", "JOIN.md"), "utf8");
  // Remote MCP is not deployed: the page may describe it, never as something that works today.
  const remote = text.slice(text.indexOf("## 5."));
  assert.match(remote, /next release/i);
  assert.match(remote, /not released/i);
  assert.match(remote, /no OAuth/i);
  for (const word of ["publish", "passphrase", "only when"]) assert.ok(text.toLowerCase().includes(word), word);
});
