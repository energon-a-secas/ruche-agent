#!/usr/bin/env node
// ruche-worker.mjs: a long-running Ruche worker on the HTTP API, zero dependencies (Node 18+).
//
//   RUCHE_URL=https://api.ruche.neorgon.org RUCHE_KEY=rk_... QUEUE=my-queue node ruche-worker.mjs
//
// One claim at a time. Waits on the queue's events feed (uncounted reads) instead of polling
// claims, heartbeats every third of the lease, gives the item to `claude -p` as data, and
// releases its claim on SIGINT, SIGTERM, a timeout, a lost lease or a crash restart.
// Give every worker its own key: on start it releases any claim its key still holds.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const env = (k, d) => process.env[k] ?? d;
const num = (k, d) => Number(env(k, d));
const C = {
  url: env("RUCHE_URL", "https://api.ruche.neorgon.org").replace(/\/+$/, ""),
  key: env("RUCHE_KEY", ""),
  queue: env("QUEUE", ""),                       // empty: claim across every queue the key can see
  kinds: env("KINDS", "") ? env("KINDS").split(",") : undefined,
  leaseMin: num("LEASE_MIN", 20),
  pollS: num("POLL", 20),
  retryS: num("RETRY", 300),                     // the API's retryAfter for an empty claim
  maxItems: num("MAX_ITEMS", 10),
  maxWallS: num("MAX_WALL", 4 * 3600),
  itemTimeoutS: num("ITEM_TIMEOUT", 1800),
  maxFails: num("MAX_FAILS", 3),
  runBudgetUsd: num("RUN_BUDGET_USD", 10),       // stop once the AI steps cost this much in total
  itemBudgetUsd: env("BUDGET_USD", "1.00"),
  maxTurns: env("MAX_TURNS", "12"),
  model: env("MODEL", ""),
  ai: env("AI_CMD", "claude"),
  rules: env("RULES", join(HERE, "worker-rules.txt")),
  schema: env("SCHEMA", join(HERE, "finding.schema.json")),
  state: env("STATE_FILE", "./ruche-worker.state.json"),
  stopFile: env("STOP_FILE", "./STOP"),
};
if (!C.key) { console.error("Set RUCHE_KEY to an agent or contributor key (never a master key)"); process.exit(2); }

const log = (event, fields = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...fields }));
const sleep = (ms, signal) => new Promise((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
});
const jitter = (ms) => Math.floor(Math.random() * ms);
const stop = new AbortController();              // aborts idle waits on shutdown

// ── state that must survive a crash: the claim we hold and the ids of calls in flight ──
let state = existsSync(C.state) ? JSON.parse(readFileSync(C.state, "utf8")) : {};
function save(patch) {
  state = { ...state, ...patch };
  writeFileSync(C.state + ".tmp", JSON.stringify(state));
  renameSync(C.state + ".tmp", C.state);
}

// ── HTTP ──────────────────────────────────────────────────────────────────────
class ApiError extends Error {
  constructor(status, code, message, retryMs) { super(`${code}: ${message}`); Object.assign(this, { status, code, retryMs }); }
}
// The edge (per address, per minute) sends Retry-After. The service's hourly windows reset
// when the clock hour turns and send no header, so wait for the turn plus jitter.
function rateWait(res, message) {
  const h = Number(res.headers.get("retry-after"));
  if (h > 0) return h * 1000 + jitter(30_000);
  if (/a minute/.test(message)) return 60_000 + jitter(30_000);
  return 3_600_000 - (Date.now() % 3_600_000) + jitter(120_000);
}
async function api(method, path, body, { auth = true } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(C.url + path, {
        method,
        headers: { ...(auth ? { authorization: `Bearer ${C.key}` } : {}), "content-type": "application/json", "user-agent": "ruche-worker/0.1" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      if (attempt >= 5) throw e;
      const wait = Math.min(30_000, 500 * 2 ** attempt) + jitter(500);   // network: exponential, jittered
      log("retry", { path, reason: String(e.cause?.code ?? e.message), waitMs: wait });
      await sleep(wait);
      continue;
    }
    const json = await res.json().catch(() => ({ ok: false, error: { code: "not_ruche", message: `HTTP ${res.status}, not Ruche JSON` } }));
    if (json.ok) return json;
    const { code = "http_" + res.status, message = "" } = json.error ?? {};
    if (res.status >= 500 && attempt < 5) {                         // same body, same requestId
      await sleep(Math.min(30_000, 500 * 2 ** attempt) + jitter(500));
      continue;
    }
    throw new ApiError(res.status, code, message, res.status === 429 ? rateWait(res, message) : undefined);
  }
}

// ── one item ──────────────────────────────────────────────────────────────────
function runAi(item, signal) {
  const args = ["-p", "Work the Ruche item on stdin. Follow the appended rules.", "--output-format", "json",
    "--json-schema", readFileSync(C.schema, "utf8"), "--append-system-prompt-file", C.rules,
    "--max-turns", C.maxTurns, "--max-budget-usd", C.itemBudgetUsd,
    "--tools", "WebSearch,WebFetch", "--permission-mode", "dontAsk", "--no-session-persistence"];
  if (C.model) args.push("--model", C.model);
  return new Promise((resolve) => {
    const child = spawn(C.ai, args, { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const kill = () => { child.kill("SIGINT"); setTimeout(() => child.kill("SIGTERM"), 5000).unref(); };
    signal.addEventListener("abort", kill, { once: true });
    child.on("close", (code) => {
      signal.removeEventListener("abort", kill);
      let parsed = null;
      try { parsed = JSON.parse(out); } catch { /* not JSON */ }
      resolve({ code, result: parsed });
    });
    child.stdin.end(JSON.stringify(item, null, 2));
  });
}

const UNSAFE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|rk_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|\/Users\/[^/\s]+|\/home\/[^/\s]+|\b(?:10|192\.168)\.\d+\.\d+/;

async function release(reason) {
  if (!state.claimId) return;
  try { await api("POST", `/v1/claims/${state.claimId}/release`, { reason }); log("released", { claim: state.claimId, reason }); }
  catch (e) { log("release_failed", { claim: state.claimId, error: e.message }); }
  save({ claimId: null, claimRequestId: null, submitRequestId: null });
}

let current = null;                              // the item's AbortController while it is worked
let currentDone = null;                          // resolves when the AI step has exited

async function work(claim, item) {
  save({ claimId: claim.id });
  log("claimed", { claim: claim.id, item: item.id, ref: item.ref, title: item.title });
  const ac = new AbortController();
  current = ac;
  let lost = false;
  const every = (C.leaseMin * 60_000) / 3;
  // Always send leaseMinutes: without it a heartbeat resets the lease to the 20 minute default.
  const beat = setInterval(async () => {
    try {
      const r = await api("POST", `/v1/claims/${claim.id}/heartbeat`, { leaseMinutes: C.leaseMin });
      log("heartbeat", { claim: claim.id, leaseUntil: r.claim.leaseUntil });
    } catch (e) {
      if (e.code === "lease_lost") { lost = true; log("lease_lost", { claim: claim.id, message: e.message }); ac.abort(); }
      else log("heartbeat_failed", { error: e.message });           // transient; the next one may work
    }
  }, every);
  const timer = setTimeout(() => { log("item_timeout", { seconds: C.itemTimeoutS }); ac.abort(); }, C.itemTimeoutS * 1000);
  const pick = ({ id, ref, title, brief, doneWhen, boundaries, kind, tags, refs, context }) => ({ id, ref, title, brief, doneWhen, boundaries, kind, tags, refs, context });
  const running = runAi(pick(item), ac.signal);
  currentDone = running;
  const { code, result } = await running;
  clearInterval(beat);
  clearTimeout(timer);
  current = null;
  const cost = Number(result?.total_cost_usd ?? 0);

  if (lost) { save({ claimId: null }); return { ok: false, cost }; }
  if (stopping) return { ok: false, cost };                         // shutdown releases it
  const f = result?.structured_output;
  if (code !== 0 || result?.is_error || !f) { await release(`the AI step failed (exit ${code})`); return { ok: false, cost }; }
  if (UNSAFE.test(JSON.stringify(f))) { await release("finding held back: it looked like it held a secret or a private path"); return { ok: false, cost }; }

  const requestId = state.submitRequestId ?? randomUUID();
  save({ submitRequestId: requestId });                             // a retry after a crash replays, never doubles
  try {
    const r = await api("POST", `/v1/claims/${claim.id}/submit`, {
      outcome: f.outcome, summary: f.summary, body: f.body,
      evidence: (f.evidence ?? []).filter((e) => /^https:\/\//.test(e.url)),
      agent: { harness: "ruche-worker", model: C.model || undefined },
      requestId,
    });
    log("submitted", { claim: claim.id, finding: r.finding?.id, outcome: f.outcome, late: r.finding?.late, replayed: r.replayed, cost });
    save({ claimId: null, claimRequestId: null, submitRequestId: null });
    return { ok: true, cost };
  } catch (e) {
    log("submit_failed", { error: e.message });
    if (e.retryMs) return { ok: false, cost, retryMs: e.retryMs };   // keep the claim; the lease lapses if we never come back
    await release("submit failed");
    return { ok: false, cost };
  }
}

// ── shutdown ──────────────────────────────────────────────────────────────────
let stopping = false;
async function shutdown(sig) {
  if (stopping) { log("forced_exit", { sig }); process.exit(130); }
  stopping = true;
  log("signal", { sig });
  stop.abort();
  current?.abort();                              // SIGINT to the AI step, SIGTERM 5 s later
  if (currentDone) await Promise.race([currentDone, sleep(7000)]);
  await release("worker stopped before finishing");
  log("stopped");
  process.exit(sig === "SIGINT" ? 130 : 143);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// ── main ──────────────────────────────────────────────────────────────────────
const WAKE = new Set(["item.created", "item.reopened", "queue.updated", "queue.unlocked"]);
const WAKE_LATER = new Set(["item.released", "item.lease_expired"]);  // the item backs off 1 minute

async function main() {
  // A previous run that crashed may still hold a claim: give it back rather than let it lapse
  // (three lapses park the item as stuck).
  const me = await api("GET", "/v1/me");
  if (me.key.master) throw new Error("That is a master key. Give the worker an agent key.");
  for (const c of me.claims ?? []) {
    save({ claimId: c.id });
    await release("worker restarted");
  }
  save({ claimId: null, claimRequestId: null, submitRequestId: null });

  const t0 = Date.now();
  let items = 0, fails = 0, spent = 0, nextClaim = 0;
  let cursor = C.queue ? (await api("GET", `/v1/queues/${C.queue}/events?since=${Date.now()}`)).after : null;
  log("start", { queue: C.queue || "(any)", cursor, leaseMin: C.leaseMin, pollS: C.pollS });

  while (!stopping) {
    if (items >= C.maxItems) { log("done", { why: "max items", items }); break; }
    if (Date.now() - t0 >= C.maxWallS * 1000) { log("done", { why: "wall time", items }); break; }
    if (spent >= C.runBudgetUsd) { log("done", { why: "budget", spent }); break; }
    if (existsSync(C.stopFile)) { log("done", { why: "stop file", items }); break; }
    if (fails >= C.maxFails) {
      // Leave the stop file so a supervisor that restarts us (launchd, systemd) does not loop.
      writeFileSync(C.stopFile, `stopped after ${fails} failures in a row at ${new Date().toISOString()}; read the log, then delete this file\n`);
      log("done", { why: "failures in a row; a person should look", fails }); process.exitCode = 1; break;
    }

    if (Date.now() >= nextClaim) {
      const requestId = randomUUID();
      save({ claimRequestId: requestId });
      try {
        const r = await api("POST", C.queue ? `/v1/queues/${C.queue}/claim` : "/v1/claim", { kinds: C.kinds, leaseMinutes: C.leaseMin, requestId });
        if (r.claim) {
          const res = await work(r.claim, r.item);
          spent += res.cost;
          if (res.ok) { items++; fails = 0; } else if (!stopping) fails++;
          if (res.retryMs) await sleep(res.retryMs, stop.signal);
          nextClaim = 0;
          continue;
        }
        const wait = (r.retryAfter ?? C.retryS) * 1000;
        nextClaim = Date.now() + wait + jitter(30_000);
        log("empty", { nextClaimInS: Math.round(wait / 1000) });
      } catch (e) {
        if (e.retryMs) { log("rate_limited", { waitS: Math.round(e.retryMs / 1000), message: e.message }); await sleep(e.retryMs, stop.signal); continue; }
        if (e.code === "unauthorized" || e.code === "forbidden") throw e;    // a person must fix the key
        fails++;
        log("claim_failed", { error: e.message, fails });
        nextClaim = Date.now() + 60_000 * fails + jitter(10_000);
      }
    }

    await sleep(C.pollS * 1000 + jitter(5000), stop.signal);
    if (stopping || !C.queue) continue;
    try {
      const ev = await api("GET", `/v1/queues/${C.queue}/events?after=${cursor}`);
      cursor = ev.after;
      const types = ev.events.map((e) => e.type);
      if (types.some((t) => WAKE.has(t))) { log("wake", { types }); nextClaim = 0; }
      else if (types.some((t) => WAKE_LATER.has(t))) { log("wake_later", { types }); nextClaim = Math.min(nextClaim, Date.now() + 65_000 + jitter(10_000)); }
    } catch (e) {
      if (e.retryMs) await sleep(e.retryMs, stop.signal);
      else log("events_failed", { error: e.message });
    }
  }
}

main().catch(async (e) => {
  log("fatal", { error: e.message });
  await release("worker crashed");
  process.exit(2);
});
