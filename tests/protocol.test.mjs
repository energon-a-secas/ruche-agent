// ruche/1 as data, offline: the PROTOCOL object is well formed, the files generated from it are
// fresh, and the conformance runner's read level passes against a small stand-in server for both
// shapes of /v1/health (and fails when that server breaks a rule). No network, no key, no service.
// The service's own tests hold PROTOCOL equal to its code; this file cannot, the code is not here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_HOSTS, PROTOCOL, RUNNER, eventHash, formatCheck, run } from "../cli/ruche-conformance.mjs";
import { applyDocBlocks, buildOpenApi, buildProtocolData, docBlocks, openApiPath, operationId, outputs, stale } from "../scripts/build-contract.mjs";
import { PROTOCOL as SITE } from "../js/site/protocol-data.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const runner = fileURLToPath(new URL("../cli/ruche-conformance.mjs", import.meta.url));
const builder = fileURLToPath(new URL("../scripts/build-contract.mjs", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const env = { PATH: process.env.PATH, HOME: "/nonexistent" };
const FEATURES = ["panal", "verify", "lending", "export", "erase", "status", "pulse", "agentqueues", "asks"];
// Named by code point, so this file does not carry the character it forbids.
const EM_DASH = String.fromCharCode(0x2014);
const keys = (o) => Object.keys(o).sort();
const routeKey = (r) => `${r.method} ${r.path.replace(/:[A-Za-z]+/g, ":x")}`;

// ── PROTOCOL is well formed ──────────────────────────────────────────────────

test("PROTOCOL names ruche/1, one version and the closed set of features", () => {
  assert.equal(PROTOCOL.name, "ruche/1");
  assert.match(PROTOCOL.version, /^\d+\.\d+\.\d+$/);
  assert.equal(RUNNER.version, PROTOCOL.version);
  assert.deepEqual(PROTOCOL.features.map((f) => f.id), FEATURES);
  for (const f of PROTOCOL.features) assert.ok(f.title && f.note, `feature ${f.id} needs a title and a note`);
  assert.deepEqual(PROTOCOL.health.shapes.map((s) => s.id), ["0.3.0", "0.1.0"]);
  assert.deepEqual(PROTOCOL.health.shapes[0].fields, ["ok", "service", "version", "protocol", "features", "time"]);
  assert.deepEqual(PROTOCOL.health.shapes[1].fields, ["ok", "service", "version", "time"]);
});

test("every error code is listed once, with an HTTP status and a meaning", () => {
  const codes = PROTOCOL.errors.map((e) => e.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const e of PROTOCOL.errors) {
    assert.match(e.code, /^[a-z_]+$/);
    assert.ok(Number.isInteger(e.status) && e.status >= 400 && e.status <= 599, `${e.code} has status ${e.status}`);
    assert.ok(e.meaning.length > 10, `${e.code} needs a meaning`);
    assert.ok(["service", "router"].includes(e.source));
  }
  // The ones a client branches on.
  const status = Object.fromEntries(PROTOCOL.errors.map((e) => [e.code, e.status]));
  assert.equal(status.unauthorized, 401);
  assert.equal(status.forbidden, 403);
  assert.equal(status.not_a_route, 404);
  assert.equal(status.lease_lost, 409);
  assert.equal(status.looks_like_secret, 422);
  assert.equal(status.rate_limited, 429);
  assert.equal(status.busy, 503);
  // A text field past its cap answers too_large as a list does.
  assert.match(PROTOCOL.errors.find((e) => e.code === "too_large").meaning, /text field/);
});

test("every state machine is closed: transitions join declared states, and every state can be reached", () => {
  const ids = PROTOCOL.machines.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ["item", "claim", "finding-review", "finding-visibility", "verification", "fact"]) assert.ok(ids.includes(id), `no machine for ${id}`);
  for (const m of PROTOCOL.machines) {
    const states = m.states.map((s) => s.id);
    assert.equal(new Set(states).size, states.length, `${m.id} lists a state twice`);
    assert.ok(states.includes(m.initial), `${m.id} starts in ${m.initial}, which it does not declare`);
    assert.ok(m.feature === null || FEATURES.includes(m.feature), `${m.id} belongs to an unknown feature`);
    assert.ok(["0.1.0", "0.3.0"].includes(m.since), `${m.id} should say the release it came with`);
    for (const s of m.states) {
      assert.equal(typeof s.terminal, "boolean");
      assert.ok(s.label && s.note, `${m.id}.${s.id} needs a label and a note`);
    }
    const seen = new Set();
    for (const t of m.transitions) {
      assert.ok(states.includes(t.from), `${m.id}: a transition leaves ${t.from}, which is not a state`);
      assert.ok(states.includes(t.to), `${m.id}: a transition enters ${t.to}, which is not a state`);
      assert.notEqual(t.from, t.to, `${m.id}: a transition from ${t.from} to itself`);
      assert.ok(["agent", "owner", "person", "service"].includes(t.by), `${m.id}: unknown actor ${t.by}`);
      assert.ok(t.when.length > 5);
      const k = `${t.from} ${t.to} ${t.by}`;
      assert.ok(!seen.has(k), `${m.id}: ${k} is listed twice`);
      seen.add(k);
    }
    // Reachable from the start.
    const reached = new Set([m.initial]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const t of m.transitions) {
        if (reached.has(t.from) && !reached.has(t.to)) {
          reached.add(t.to);
          grew = true;
        }
      }
    }
    assert.deepEqual([...reached].sort(), [...states].sort(), `${m.id}: a state cannot be reached from ${m.initial}`);
    // Terminal means no agent and no timer moves the record on.
    for (const s of m.states.filter((x) => x.terminal)) {
      const moved = m.transitions.filter((t) => t.from === s.id && (t.by === "agent" || t.by === "service"));
      assert.deepEqual(moved, [], `${m.id}.${s.id} is terminal, yet an agent or the service moves it on`);
    }
  }
});

test("publishing is never an agent's move, in any machine", () => {
  const vis = PROTOCOL.machines.find((m) => m.id === "finding-visibility");
  assert.deepEqual(vis.states.map((s) => s.id), ["private", "public"]);
  assert.equal(vis.initial, "private");
  for (const t of vis.transitions) assert.equal(t.by, "person", "only a person changes a finding's visibility");
  const review = PROTOCOL.machines.find((m) => m.id === "finding-review");
  for (const t of review.transitions) assert.equal(t.by, "person", "only a person reviews a finding");
});

test("a known fact: verifiers can retire one in doubt, and only a person moves a retired one", () => {
  const fact = PROTOCOL.machines.find((m) => m.id === "fact");
  assert.equal(fact.feature, "panal");
  const by = (from, to) => fact.transitions.filter((t) => t.from === from && t.to === to).map((t) => t.by).sort();
  // A refuted recheck is the service's move; the service's own tests hold this to the code.
  assert.deepEqual(by("in_doubt", "retired"), ["person", "service"]);
  assert.deepEqual(by("live", "retired"), ["person"], "a live fact is never retired by a recheck: only a fact in doubt is rechecked");
  for (const t of fact.transitions.filter((x) => x.from === "retired")) assert.equal(t.by, "person", "nothing but the owner's word brings a retired fact back");
  // A refuted reuse is the owner's grade, so it is not among the service's reasons.
  const doubt = (who) => fact.transitions.find((t) => t.from === "live" && t.to === "in_doubt" && t.by === who).when;
  assert.match(doubt("person"), /reuse/);
  assert.doesNotMatch(doubt("service"), /reuse/);
});

test("a machine or a limit that came with a feature says which, and nothing of 0.1.0 is labelled new", () => {
  // The release a feature came with is the one its routes say.
  const cameWith = (feature) => {
    const since = [...new Set(PROTOCOL.routes.filter((r) => r.feature === feature).map((r) => r.since))];
    assert.equal(since.length, 1, `the routes of ${feature} came with one release`);
    return since[0];
  };
  const tagged = (list) => Object.fromEntries(list.filter((x) => x.feature !== null).map((x) => [x.id, x.feature]));
  assert.deepEqual(tagged(PROTOCOL.machines), { verification: "verify", check: "verify", fact: "panal" });
  assert.deepEqual(tagged(PROTOCOL.limits), {
    "agent.queues": "agentqueues",
    "agent.items_per_queue": "agentqueues",
    "agent.keys": "agentqueues",
    "rate.verify": "verify",
    "rate.verify_anonymous": "verify",
    "verify.lease_default": "verify",
    "verify.lease_max": "verify",
    "verify.active": "verify",
    "verify.evidence": "verify",
    "verify.confirm": "verify",
    "verify.refute": "verify",
    "verify.cap": "verify",
    "verify.serve_cap": "verify",
    "budget.usd_max": "lending",
    "budget.minutes_max": "lending",
  });
  for (const x of [...PROTOCOL.machines, ...PROTOCOL.limits]) {
    assert.ok("feature" in x && "since" in x, `${x.id} carries feature and since`);
    assert.equal(x.since, x.feature ? cameWith(x.feature) : "0.1.0", `since of ${x.id}`);
  }
  // The page reads them from the generated data, record for record.
  const pick = ({ id, feature, since }) => ({ id, feature, since });
  assert.deepEqual(SITE.machines.map(pick), PROTOCOL.machines.map(pick));
  assert.deepEqual(SITE.limits.map(pick), PROTOCOL.limits.map(pick));
  // The specification says it too, in the limits table and under each machine's heading.
  const doc = read("docs/PROTOCOL.md");
  for (const l of PROTOCOL.limits) {
    const row = doc.split("\n").find((line) => line.startsWith(`| \`${l.id}\` |`));
    assert.ok(row, `docs/PROTOCOL.md has a row for ${l.id}`);
    assert.ok(row.endsWith(`| ${l.feature ? `\`${l.feature}\`` : ""} | ${l.since} |`), `the row of ${l.id} names its feature and its release: ${row}`);
  }
  for (const m of PROTOCOL.machines) {
    const said = m.feature ? `Part of the feature \`${m.feature}\`, since ${m.since}. Starts as` : `Since ${m.since}. Starts as`;
    assert.ok(doc.includes(`### ${m.title}\n\n${said}`), `docs/PROTOCOL.md says where ${m.id} belongs`);
  }
});

test("limits are named once and carry numbers", () => {
  const ids = PROTOCOL.limits.map((l) => l.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const l of PROTOCOL.limits) {
    assert.match(l.id, /^[a-z_]+\.[a-z_]+$/);
    assert.ok(l.label.length > 5 && l.source.includes("."), `${l.id} needs a label and a source`);
    const values = Array.isArray(l.value) ? l.value : [l.value];
    assert.ok(values.length > 0 && values.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0), `${l.id} should be a positive number`);
    assert.ok(l.feature === null || FEATURES.includes(l.feature), `${l.id} names a feature id, or null`);
    assert.ok(["0.1.0", "0.3.0"].includes(l.since), `${l.id} should say the release it came with`);
  }
  const value = (id) => PROTOCOL.limits.find((l) => l.id === id).value;
  assert.ok(value("lease.default") <= value("lease.max"));
  assert.ok(value("lease.max") <= value("claim.hard_deadline") * 60);
  assert.ok(value("claim.active_anonymous") <= value("claim.active"));
  assert.ok(value("verify.refute") < value("verify.confirm"));
  // The typed bodies say the same numbers.
  assert.equal(PROTOCOL.bodies.claim.properties.leaseMinutes.maximum, value("lease.max"));
  assert.equal(PROTOCOL.bodies.claim.properties.leaseMinutes.default, value("lease.default"));
  assert.equal(PROTOCOL.bodies.submit.properties.summary.maxLength, value("text.summary"));
  assert.equal(PROTOCOL.bodies.submit.properties.requestId.maxLength, value("request_id.max"));
});

test("the route table: unique routes, known auth, features and parameters, and no DELETE", () => {
  const seen = new Set();
  for (const r of PROTOCOL.routes) {
    const k = routeKey(r);
    assert.ok(!seen.has(k), `${k} is listed twice`);
    seen.add(k);
    assert.ok(["GET", "POST", "PATCH"].includes(r.method), `${k}: method ${r.method}`);
    assert.match(r.path, /^\/v1\/[A-Za-z0-9/:._-]+$/);
    assert.ok(["none", "key", "master"].includes(r.auth));
    assert.ok(r.feature === null || FEATURES.includes(r.feature), `${k}: unknown feature ${r.feature}`);
    assert.ok(["0.1.0", PROTOCOL.version].includes(r.since), `${k}: since ${r.since}`);
    if (r.feature) assert.equal(r.since, PROTOCOL.version, `${k} belongs to a feature, so it is since ${PROTOCOL.version}`);
    assert.ok(r.summary.length > 5);
    // The master key is for the owner routes, and only for them.
    assert.equal(r.auth === "master", r.path.startsWith("/v1/owner/"), `${k}: auth ${r.auth}`);
    if (r.path.startsWith("/v1/public/")) assert.equal(r.auth, "none", `${k} is public`);
    for (const [, name] of r.path.matchAll(/:([A-Za-z]+)/g)) assert.ok(name in PROTOCOL.params, `${k}: no schema for :${name}`);
    for (const q of r.query ?? []) assert.ok(q in PROTOCOL.query, `${k}: no schema for ?${q}`);
    if (r.body) {
      assert.ok(r.body in PROTOCOL.bodies, `${k}: no body called ${r.body}`);
      assert.notEqual(r.method, "GET");
    }
  }
  // The typed bodies are each used by a route.
  assert.deepEqual(keys(PROTOCOL.bodies), ["adopt", "agentOwner", "claim", "createQueue", "heartbeat", "register", "release", "submit", "verifyAnswer"]);
  for (const b of Object.keys(PROTOCOL.bodies)) assert.ok(PROTOCOL.routes.some((r) => r.body === b), `no route takes the ${b} body`);
  // Every feature that has routes names at least one; pulse is a field, not a route.
  for (const f of FEATURES.filter((x) => !["pulse", "asks"].includes(x))) assert.ok(PROTOCOL.routes.some((r) => r.feature === f), `no route belongs to ${f}`);
  assert.ok(!PROTOCOL.routes.some((r) => ["pulse", "asks"].includes(r.feature)), "a block of the stats and a kind of item, not routes");
});

test("the 0.3.0 routes of the contract are in the table, with their auth and feature", () => {
  const find = (method, path) => PROTOCOL.routes.find((r) => r.method === method && r.path === path);
  const expected = [
    ["GET", "/v1/public/status", "none", "status"],
    ["GET", "/v1/owner/export", "master", "export"],
    ["GET", "/v1/owner/export/:part", "master", "export"],
    ["POST", "/v1/owner/queues/:slug/erase", "master", "erase"],
    ["POST", "/v1/owner/erase", "master", "erase"],
    ["GET", "/v1/owner/erasures", "master", "erase"],
    ["GET", "/v1/me/export", "key", "export"],
    ["POST", "/v1/me/erase", "key", "erase"],
  ];
  for (const [method, path, auth, feature] of expected) {
    const r = find(method, path);
    assert.ok(r, `${method} ${path} is missing`);
    assert.deepEqual([r.auth, r.feature, r.since], [auth, feature, "0.3.0"], `${method} ${path}`);
  }
  assert.deepEqual(PROTOCOL.enums.exportParts, ["queues", "items", "findings", "assertions", "events", "claims", "rounds", "ledger", "keys", "standing", "reliability", "facts"]);
  assert.deepEqual(PROTOCOL.params.part.enum, PROTOCOL.enums.exportParts);
});

test("what is reserved says so, and says who may share a note", () => {
  const names = PROTOCOL.reserved.map((x) => x.name).join(" | ");
  for (const word of ["Questions to the owner", "dependencies", "Handoff notes", "roster", "Push delivery"]) assert.ok(names.includes(word), `reserved should name ${word}`);
  for (const x of PROTOCOL.reserved) assert.match(x.note, /^Not part of ruche\/1\. /, `${x.name}: the note should open by saying it is not part of ruche/1`);
  const all = PROTOCOL.reserved.map((x) => x.note).join(" ");
  for (const word of ["after", "waitingOn", "item.unblocked"]) assert.ok(all.includes(word), `reserved should keep the name ${word}`);
  assert.match(all, /only after a person shares them/);
});

test("the change rules name what is additive, what breaks, and the notice", () => {
  assert.equal(PROTOCOL.changes.noticeDays, 30);
  assert.ok(PROTOCOL.changes.additive.length >= 4 && PROTOCOL.changes.breaking.length >= 4);
});

// ── The event hash ───────────────────────────────────────────────────────────

test("the worked hash vectors recompute, and the second one chains from the first", () => {
  const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
  const { vectors, vector, genesis, fields } = PROTOCOL.hash;
  assert.deepEqual(fields, ["prevHash", "seq", "type", "itemId", "actor", "detail", "at"]);
  assert.equal(vector, vectors[0]);
  assert.ok(vectors.length >= 2);
  for (const v of vectors) {
    const f = v.fields;
    assert.equal([f.prevHash, f.seq, f.type, f.itemId ?? "", f.actor, f.detail ?? "", f.at].join("|"), v.input);
    assert.equal(sha(v.input), v.hash);
    assert.equal(eventHash(f), v.hash, "the runner's own function is the formula");
    assert.match(v.hash, /^[0-9a-f]{64}$/);
  }
  assert.equal(vectors[0].fields.prevHash, genesis);
  assert.equal(vectors[0].fields.seq, 1);
  assert.equal(vectors[1].fields.prevHash, vectors[0].hash);
  assert.equal(vectors[1].fields.seq, 2);
  // One changed field changes the hash.
  assert.notEqual(eventHash({ ...vectors[1].fields, actor: "agent:someone-else" }), vectors[1].hash);
  // An event with no item and no detail hashes the two as empty strings, null or left out alike.
  const { itemId: _i, detail: _d, ...bare } = vectors[0].fields;
  assert.equal(eventHash(bare), vectors[0].hash);
  assert.equal(eventHash({ ...bare, itemId: "", detail: "" }), vectors[0].hash);
});

// ── The generated files ──────────────────────────────────────────────────────

test("openapi.json, protocol-data.js and the blocks of PROTOCOL.md are fresh", () => {
  assert.deepEqual(stale(), [], "run node scripts/build-contract.mjs --write and commit the result");
  const r = spawnSync(process.execPath, [builder, "--check"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("--check names a stale file and exits 1; --write repairs it; anything else is refused", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ruche-contract-"));
  for (const dir of ["cli", "scripts", "docs", "js/site"]) mkdirSync(join(tmp, dir), { recursive: true });
  for (const file of ["cli/ruche-conformance.mjs", "scripts/build-contract.mjs", "docs/PROTOCOL.md", "openapi.json", "js/site/protocol-data.js"]) copyFileSync(join(root, file), join(tmp, file));
  const build = (...args) => spawnSync(process.execPath, [join(tmp, "scripts/build-contract.mjs"), ...args], { env, encoding: "utf8" });
  assert.equal(build("--check").status, 0);

  const doc = readFileSync(join(tmp, "docs/PROTOCOL.md"), "utf8");
  writeFileSync(join(tmp, "docs/PROTOCOL.md"), doc.replace("| `lease_lost` | 409 |", "| `lease_lost` | 410 |"));
  writeFileSync(join(tmp, "openapi.json"), "{}\n");
  const check = build("--check");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /openapi\.json/);
  assert.match(check.stderr, /docs\/PROTOCOL\.md/);
  assert.doesNotMatch(check.stderr, /protocol-data\.js/);

  assert.equal(build("--write").status, 0);
  assert.equal(build("--check").status, 0);
  assert.equal(readFileSync(join(tmp, "docs/PROTOCOL.md"), "utf8"), doc, "the prose is left alone and the block is put back");
  assert.equal(readFileSync(join(tmp, "openapi.json"), "utf8"), read("openapi.json"));

  assert.equal(build().status, 2);
  assert.equal(build("--write", "--check").status, 2);
  assert.equal(build("--deploy").status, 2);
});

test("a block of PROTOCOL.md that nothing generates, or one that is missing, is an error", () => {
  const blocks = docBlocks();
  const doc = read("docs/PROTOCOL.md");
  assert.equal(applyDocBlocks(doc, blocks), doc);
  assert.throws(() => applyDocBlocks(`${doc}\n<!-- contract:nonsense -->\n<!-- /contract:nonsense -->\n`, blocks), /nonsense/);
  assert.throws(() => applyDocBlocks(doc.replace("<!-- contract:errors -->", "<!-- errors -->"), blocks), /errors/);
  for (const o of outputs()) assert.ok(o.text.endsWith("\n"), `${o.path} should end with a newline`);
});

test("openapi.json is OpenAPI 3.1 with every route, and every reference resolves", () => {
  const doc = JSON.parse(read("openapi.json"));
  assert.deepEqual(doc, JSON.parse(JSON.stringify(buildOpenApi())));
  assert.match(doc.openapi, /^3\.1\.\d+$/);
  assert.ok(doc.info.title && doc.info.version === PROTOCOL.version);
  assert.equal(doc["x-ruche-protocol"], "ruche/1");
  assert.deepEqual(doc.security, [{ bearerKey: [] }]);
  assert.deepEqual({ type: doc.components.securitySchemes.bearerKey.type, scheme: doc.components.securitySchemes.bearerKey.scheme }, { type: "http", scheme: "bearer" });
  const tags = doc.tags.map((t) => t.name);
  assert.deepEqual(tags, ["public", "agent", "master-key"]);

  const resolve = (ref) => {
    assert.match(ref, /^#\/components\/[a-zA-Z]+\/[A-Za-z0-9_]+$/);
    const [, , kind, name] = ref.split("/");
    const hit = doc.components[kind]?.[name];
    assert.ok(hit, `${ref} points at nothing`);
    return hit;
  };
  // Every $ref anywhere in the document.
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    if (typeof x.$ref === "string") resolve(x.$ref);
    Object.values(x).forEach(walk);
  };
  walk(doc);

  const ids = new Set();
  let operations = 0;
  for (const [path, item] of Object.entries(doc.paths)) {
    assert.ok(path.startsWith("/v1/"), path);
    assert.ok(!path.includes(":"), `${path} still carries a :param`);
    assert.ok(Object.keys(item).length > 0, `${path} has no operation`);
    for (const [method, op] of Object.entries(item)) {
      operations++;
      const where = `${method.toUpperCase()} ${path}`;
      assert.ok(["get", "post", "patch"].includes(method), where);
      assert.ok(op.summary, `${where} needs a summary`);
      assert.ok(!ids.has(op.operationId), `operationId ${op.operationId} is used twice`);
      ids.add(op.operationId);
      // A response, each with a description, the success one first.
      const responses = Object.entries(op.responses);
      assert.ok(responses.length >= 2 && "200" in op.responses && "default" in op.responses, `${where} needs a 200 and a default response`);
      for (const [status, res] of responses) {
        assert.match(status, /^(default|[1-5]\d\d)$/);
        const full = res.$ref ? resolve(res.$ref) : res;
        assert.ok(full.description, `${where} ${status} needs a description`);
      }
      // Every {param} in the path is declared, as a required path parameter.
      const declared = (op.parameters ?? []).map((p) => resolve(p.$ref));
      for (const [, name] of path.matchAll(/\{([A-Za-z]+)\}/g)) {
        const p = declared.find((d) => d.in === "path" && d.name === name);
        assert.ok(p && p.required === true, `${where}: {${name}} is not a required path parameter`);
      }
      for (const p of declared) assert.ok(p.in === "path" ? path.includes(`{${p.name}}`) : p.in === "query", `${where}: parameter ${p.name}`);
      // Auth, feature and version on each operation.
      assert.ok(["none", "key", "master"].includes(op["x-ruche-auth"]), where);
      assert.ok("x-ruche-feature" in op && (op["x-ruche-feature"] === null || FEATURES.includes(op["x-ruche-feature"])), `${where}: x-ruche-feature`);
      assert.match(op["x-ruche-since"], /^\d+\.\d+\.\d+$/, `${where}: x-ruche-since`);
      const auth = op["x-ruche-auth"];
      assert.deepEqual(op.tags, [{ none: "public", key: "agent", master: "master-key" }[auth]], `${where}: tags`);
      if (auth === "none") assert.deepEqual(op.security, [], `${where} takes no key`);
      else {
        assert.equal(op.security, undefined, `${where} inherits the bearer key`);
        assert.ok("401" in op.responses && "403" in op.responses, `${where} can answer 401 and 403`);
      }
      assert.equal(method === "get", op.requestBody === undefined, `${where}: a body on a GET, or none on a write`);
    }
  }
  assert.equal(operations, PROTOCOL.routes.length);
  for (const r of PROTOCOL.routes) {
    const op = doc.paths[openApiPath(r.path)]?.[r.method.toLowerCase()];
    assert.ok(op, `${r.method} ${r.path} is not in openapi.json`);
    assert.equal(op.operationId, operationId(r));
    assert.deepEqual([op["x-ruche-auth"], op["x-ruche-feature"], op["x-ruche-since"], op.summary], [r.auth, r.feature, r.since, r.summary]);
  }
});

test("openapi.json types the six bodies, the envelope and the errors, and leaves the rest open", () => {
  const doc = JSON.parse(read("openapi.json"));
  const body = (method, path) => doc.paths[path][method].requestBody.content["application/json"].schema.$ref;
  assert.equal(body("post", "/v1/agents/register"), "#/components/schemas/RegisterBody");
  assert.equal(body("post", "/v1/claim"), "#/components/schemas/ClaimBody");
  assert.equal(body("post", "/v1/queues/{slug}/claim"), "#/components/schemas/ClaimBody");
  assert.equal(body("post", "/v1/items/{id}/claim"), "#/components/schemas/ClaimBody");
  assert.equal(body("post", "/v1/claims/{id}/heartbeat"), "#/components/schemas/HeartbeatBody");
  assert.equal(body("post", "/v1/claims/{id}/release"), "#/components/schemas/ReleaseBody");
  assert.equal(body("post", "/v1/claims/{id}/submit"), "#/components/schemas/SubmitBody");
  assert.equal(body("post", "/v1/verifications/{id}/submit"), "#/components/schemas/VerifyAnswerBody");
  assert.equal(body("post", "/v1/owner/queues"), "#/components/schemas/OpenBody");
  assert.equal(body("patch", "/v1/owner/findings/{id}"), "#/components/schemas/OpenBody");
  assert.equal(doc.paths["/v1/claims/{id}/submit"].post.requestBody.required, true);
  assert.equal(doc.paths["/v1/claim"].post.requestBody.required, false);
  const s = doc.components.schemas;
  assert.deepEqual(s.SubmitBody, JSON.parse(JSON.stringify(PROTOCOL.bodies.submit)));
  assert.deepEqual(s.SubmitBody.required, ["summary"]);
  assert.deepEqual(s.VerifyAnswerBody.properties.verdict.enum, PROTOCOL.enums.verdicts);
  assert.equal(s.OpenBody.properties, undefined);
  // The envelope.
  assert.deepEqual(s.Success.properties.ok, { const: true });
  assert.deepEqual(s.Failure.properties.ok, { const: false });
  assert.deepEqual(s.Failure.properties.error.properties.code.enum, PROTOCOL.errors.map((e) => e.code));
  assert.deepEqual(s.Failure.properties.error.required, ["code", "message"]);
  assert.deepEqual(s.Health.required, ["ok", "service", "version", "time"], "the older health shape stays valid");
  assert.equal(doc.paths["/v1/health"].get.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Health");
  // One error response per HTTP status, naming its codes.
  const byStatus = {};
  for (const e of PROTOCOL.errors) (byStatus[e.status] ??= []).push(e.code);
  for (const [status, codes] of Object.entries(byStatus)) assert.deepEqual(doc.components.responses[`Error${status}`]["x-ruche-codes"], codes);
  assert.ok(doc.components.responses.Error429.headers["Retry-After"]);
  assert.ok(doc.components.responses.Error503.headers["Retry-After"]);
  // The two Markdown routes.
  for (const path of ["/v1/skill.md", "/v1/public/open.md"]) assert.ok(doc.paths[path].get.responses["200"].content["text/markdown"], `${path} answers Markdown`);
  // A feature's route says what a deployment without the feature answers.
  assert.match(doc.paths["/v1/verify"].post.description, /does not list it in \/v1\/health answers 404 not_a_route/);
  // Honest about what a deployment serves.
  assert.match(doc.info.description, /only authority on what a deployment serves/);
});

test("openapi.json types the answer of PATCH /v1/owner/findings/{id}: published, alreadyPublic and warnings", () => {
  const doc = JSON.parse(read("openapi.json"));
  const answer = (method, path) => doc.paths[path][method].responses["200"].content["application/json"].schema.$ref;
  assert.equal(answer("patch", "/v1/owner/findings/{id}"), "#/components/schemas/ReviewAnswer");
  const s = doc.components.schemas.ReviewAnswer;
  assert.deepEqual(s, JSON.parse(JSON.stringify(PROTOCOL.answers.review)));
  assert.deepEqual(keys(s.properties), ["alreadyPublic", "finding", "ok", "published", "warnings"]);
  assert.deepEqual(s.properties.ok, { const: true });
  assert.equal(s.properties.published.type, "boolean");
  assert.equal(s.properties.alreadyPublic.type, "boolean");
  assert.deepEqual(s.properties.warnings, { ...s.properties.warnings, type: "array", items: { type: "string" } });
  // published is the finding's state after the call, so a repeat publish answers true.
  assert.match(s.properties.published.description, /after this call/);
  assert.match(s.properties.alreadyPublic.description, /before this call/);
  // A deployment before 0.3.0 sends no alreadyPublic: it is not required.
  assert.deepEqual(s.required, ["ok", "finding", "warnings", "published"]);
  assert.match(s.properties.alreadyPublic.description, /0\.3\.0/);
  // Every route a typed answer belongs to exists, and every other JSON answer stays the open envelope.
  assert.deepEqual(keys(PROTOCOL.answers), ["review"]);
  for (const r of PROTOCOL.routes) {
    if (r.answer) assert.ok(r.answer in PROTOCOL.answers, `${routeKey(r)}: no answer called ${r.answer}`);
    if (r.markdown || r.path === "/v1/health") continue;
    const ref = answer(r.method.toLowerCase(), openApiPath(r.path));
    assert.equal(ref, r.answer ? "#/components/schemas/ReviewAnswer" : "#/components/schemas/Success", routeKey(r));
  }
  assert.deepEqual(PROTOCOL.routes.filter((r) => r.answer).map(routeKey), ["PATCH /v1/owner/findings/:x"]);
});

test("protocol-data.js is exactly the shape the site contract names", () => {
  assert.deepEqual(SITE, buildProtocolData());
  assert.deepEqual(keys(SITE), ["errors", "hash", "limits", "machines", "name", "reserved", "routes", "version"]);
  assert.equal(SITE.name, "ruche/1");
  assert.equal(SITE.version, PROTOCOL.version);
  for (const e of SITE.errors) assert.deepEqual(keys(e), ["code", "meaning", "status"]);
  for (const m of SITE.machines) {
    assert.deepEqual(keys(m), ["feature", "id", "since", "states", "title", "transitions"]);
    for (const s of m.states) assert.deepEqual(keys(s), ["id", "label", "note", "terminal"]);
    for (const t of m.transitions) assert.deepEqual(keys(t), ["by", "from", "to", "when"]);
  }
  for (const l of SITE.limits) {
    assert.deepEqual(keys(l), ["feature", "id", "label", "since", "value"]);
    assert.ok(["number", "string"].includes(typeof l.value), `${l.id}: a value the page can print as it is`);
  }
  for (const r of SITE.routes) assert.deepEqual(keys(r), ["auth", "feature", "method", "path", "since", "summary"]);
  assert.deepEqual(keys(SITE.hash), ["formula", "genesis", "vector"]);
  assert.deepEqual(keys(SITE.hash.vector), ["hash", "input"]);
  assert.equal(createHash("sha256").update(SITE.hash.vector.input).digest("hex"), SITE.hash.vector.hash);
  for (const x of SITE.reserved) assert.deepEqual(keys(x), ["name", "note"]);
  assert.equal(SITE.errors.length, PROTOCOL.errors.length);
  assert.equal(SITE.routes.length, PROTOCOL.routes.length);
  assert.equal(SITE.machines.length, PROTOCOL.machines.length);
  // The file is a plain module: no import, nothing but the one export, and no claim of liveness.
  const src = read("js/site/protocol-data.js");
  assert.doesNotMatch(src, /^\s*import\b/m);
  assert.equal(src.match(/^export /gm).length, 1);
  assert.match(src, /Generated by scripts\/build-contract\.mjs/);
});

test("PROTOCOL.md carries every part the specification promises", () => {
  const doc = read("docs/PROTOCOL.md");
  for (const block of ["version", "errors", "features", "machines", "leases", "limits", "routes", "hash", "changes", "reserved"]) {
    assert.ok(doc.includes(`<!-- contract:${block} -->`) && doc.includes(`<!-- /contract:${block} -->`), `no ${block} block`);
  }
  for (const heading of ["Roles and principals", "The envelope", "Errors", "Feature negotiation", "State machines", "Leases", "Idempotency", "Events and the hash chain", "Limits", "Routes", "Changes", "Reserved", "Conformance", "What the suite cannot check"]) {
    assert.match(doc, new RegExp(`^##+ ${heading}$`, "m"), `no section called ${heading}`);
  }
  for (const e of PROTOCOL.errors) assert.ok(doc.includes(`| \`${e.code}\` | ${e.status} |`), `the error table misses ${e.code}`);
  for (const m of PROTOCOL.machines) {
    assert.ok(doc.includes(`### ${m.title}\n`), `no machine called ${m.title}`);
    for (const s of m.states) assert.ok(doc.includes(`(["${s.id}"])`) || doc.includes(`[["${s.id}"]]`), `${m.id}: no node for ${s.id} in a diagram`);
  }
  assert.equal(doc.match(/```mermaid\n/g).length, PROTOCOL.machines.length, "one diagram per machine");
  for (const r of PROTOCOL.routes) assert.ok(doc.includes(`| ${r.method} | \`${r.path}\` | ${r.auth} |`), `the route table misses ${r.method} ${r.path}`);
  for (const v of PROTOCOL.hash.vectors) assert.ok(doc.includes(v.hash) && doc.includes(v.input));
  // Said in so many words.
  assert.match(doc, /written back from one implementation/);
  assert.match(doc, /needs a clock/);
  assert.match(doc, /only\s+authority on what a given deployment serves/);
  assert.match(doc, /\*\*30 days\*\*/);
  // Nothing in /v1/health says a deployment serves remote MCP, so no example gives the public one an endpoint.
  assert.doesNotMatch(doc, /api\.ruche\.neorgon\.org\/mcp/);
  assert.match(doc, /only an account that\s+held no\s+queue when the run began/);
  assert.ok(!doc.includes(EM_DASH), "no em dash");
});

// ── The runner ───────────────────────────────────────────────────────────────

test("the runner has no dependencies and takes no key on the command line", () => {
  const src = read("cli/ruche-conformance.mjs");
  assert.ok(src.startsWith("#!/usr/bin/env node\n"));
  const imports = [...src.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
  assert.ok(imports.length > 0 && imports.every((m) => m.startsWith("node:")), `imports: ${imports.join(", ")}`);
  assert.doesNotMatch(src, /\brequire\(|\bimport\(/);
  assert.doesNotMatch(src, /--owner-key|--key\b/, "the master key comes from RUCHE_OWNER_KEY, never from argv");
  assert.doesNotMatch(src, /readFileSync|writeFileSync|node:child_process/, "it reads and writes no files and starts nothing");
  assert.ok(!src.includes(EM_DASH), "no em dash");
  const help = spawnSync(process.execPath, [runner, "help"], { env, encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--level read/);
  assert.match(help.stdout, /RUCHE_OWNER_KEY, never from the command line/);
  assert.match(help.stdout, /--erase-owner +after a work run .* also erase the whole\n +account behind RUCHE_OWNER_KEY\. Only an account that held no queue/);
  const printed = spawnSync(process.execPath, [runner, "protocol"], { env, encoding: "utf8" });
  assert.equal(printed.status, 0);
  assert.deepEqual(JSON.parse(printed.stdout), JSON.parse(JSON.stringify(PROTOCOL)));
});

test("the runner refuses what it should, with exit code 2 and nothing sent", async () => {
  const cli = (args, extra = {}) => spawnSync(process.execPath, [runner, ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  assert.equal(cli([]).status, 2);
  assert.match(cli([]).stderr, /No URL/);
  assert.equal(cli(["--url", "ftp://example.invalid"]).status, 2);
  assert.equal(cli(["--url", "http://127.0.0.1:1", "--level", "everything"]).status, 2);
  assert.equal(cli(["--url", "http://127.0.0.1:1", "--features", "telepathy"]).status, 2);
  assert.equal(cli(["--nonsense"]).status, 2);
  // The work level: no key, a key that is not one, and production by name.
  const noKey = cli(["--url", "http://127.0.0.1:1", "--level", "work"]);
  assert.equal(noKey.status, 2);
  assert.match(noKey.stderr, /RUCHE_OWNER_KEY/);
  assert.equal(cli(["--url", "http://127.0.0.1:1", "--level", "work"], { RUCHE_OWNER_KEY: "hunter2" }).status, 2);
  const stand = `rk_${"a".repeat(32)}`;
  for (const host of PRODUCTION_HOSTS) {
    const r = cli(["--url", `https://${host}`, "--level", "work"], { RUCHE_OWNER_KEY: stand });
    assert.equal(r.status, 2, host);
    assert.match(r.stderr, /is production/);
    // The root dot of a fully qualified name reaches the same host.
    const dotted = cli(["--url", `https://${host}./`, "--level", "work"], { RUCHE_OWNER_KEY: stand });
    assert.equal(dotted.status, 2, `${host}.`);
    assert.match(dotted.stderr, /is production/);
    assert.equal(dotted.stdout.includes("ok  "), false, "no check ran");
  }
  assert.ok(PRODUCTION_HOSTS.includes("api.ruche.neorgon.org"));
  // As a module: the refusal comes before any request.
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => {
    calls++;
    throw new Error("no request may leave");
  };
  try {
    await assert.rejects(run({ url: "https://api.ruche.neorgon.org", level: "work", ownerKey: stand }), /production/);
    await assert.rejects(run({ url: "https://API.RUCHE.NEORGON.ORG/", level: "work", ownerKey: stand }), /production/);
    for (const host of PRODUCTION_HOSTS) {
      for (const url of [`https://${host}.`, `https://${host}../v1`, `https://${host.toUpperCase()}.:443/`, `https://someone@${host}./`, `http://${host}%2e/`]) {
        await assert.rejects(run({ url, level: "work", ownerKey: stand }), /production/, url);
      }
    }
    await assert.rejects(run({ url: "http://127.0.0.1:1", level: "work" }), /master key/);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls, 0);
  // A server that is not there is a failed check, not a crash.
  const down = cli(["--url", "http://127.0.0.1:1", "--json"]);
  assert.equal(down.status, 1);
  assert.equal(JSON.parse(down.stdout).checks[0].status, "fail");
});

test("a switch given a value is read: =false, =0 and =no turn it off, and anything else is refused", async () => {
  // Every run here is started with fetch replaced, so a switch that is misread cannot reach the
  // host it names: what it tried is written to a file instead.
  const dir = mkdtempSync(join(tmpdir(), "ruche-switch-"));
  const preload = join(dir, "no-network.cjs");
  const log = join(dir, "attempts.log");
  writeFileSync(preload, 'const fs = require("node:fs");\nglobalThis.fetch = async (url) => {\n  fs.appendFileSync(process.env.ATTEMPTS, String(url) + "\\n");\n  throw new Error("no request may leave");\n};\n');
  const attempts = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  const cli = (args, extra = {}) => spawnSync(process.execPath, ["--require", preload, runner, ...args], { env: { ...env, ATTEMPTS: log, ...extra }, encoding: "utf8" });
  const stand = `rk_${"a".repeat(32)}`;

  // --allow-production turned off in so many words still refuses production, and sends nothing.
  for (const off of ["false", "0", "no", "FALSE", "No"]) {
    const r = cli(["--url", "https://api.ruche.neorgon.org", "--level", "work", `--allow-production=${off}`], { RUCHE_OWNER_KEY: stand });
    assert.equal(r.status, 2, `--allow-production=${off}: ${r.stdout.slice(0, 200)}`);
    assert.match(r.stderr, /api\.ruche\.neorgon\.org is production/, off);
    assert.equal(r.stdout.includes("ok  ") || r.stdout.includes("FAIL"), false, `--allow-production=${off}: a check ran`);
  }
  // A value that is neither on nor off is refused by name, before anything else is looked at.
  for (const [flag, value] of [["allow-production", "maybe"], ["allow-production", ""], ["erase-owner", "perhaps"], ["erase-owner", "2"], ["json", "yaml"], ["help", "me"]]) {
    const r = cli(["--url", "https://api.ruche.neorgon.org", "--level", "work", `--${flag}=${value}`], { RUCHE_OWNER_KEY: stand });
    assert.equal(r.status, 2, `--${flag}=${value}`);
    assert.match(r.stderr, new RegExp(`--${flag}`), `--${flag}=${value}: the refusal names the switch`);
    assert.doesNotMatch(r.stderr, /is production/, `--${flag}=${value}: refused for its value, before the host is looked at`);
    assert.equal(r.stdout, "", `--${flag}=${value}`);
  }
  assert.deepEqual(attempts(), [], "none of these tried to send a request");

  // --help and --json follow the same rule.
  const noHelp = cli(["--help=false"]);
  assert.equal(noHelp.status, 2);
  assert.match(noHelp.stderr, /No URL/);
  assert.doesNotMatch(noHelp.stdout, /--level read/);
  for (const on of ["true", "1", "yes"]) {
    const help = cli([`--help=${on}`]);
    assert.equal(help.status, 0, on);
    assert.match(help.stdout, /--level read/);
  }
  // Against an address nothing listens on (and fetch is replaced anyway): one failed check each.
  const text = cli(["--url", "http://127.0.0.1:1", "--json=false"]);
  assert.equal(text.status, 1);
  assert.match(text.stdout, /^FAIL {2}health\.shape/m);
  assert.throws(() => JSON.parse(text.stdout), "--json=false prints the text report");
  for (const on of ["--json", "--json=true", "--json=1", "--json=yes"]) {
    const json = cli(["--url", "http://127.0.0.1:1", on]);
    assert.equal(json.status, 1, on);
    assert.equal(JSON.parse(json.stdout).checks[0].status, "fail", on);
  }
  assert.ok(attempts().every((u) => u.startsWith("http://127.0.0.1:1/")), "only the local address was ever tried");
});

// A stand-in for a Ruche deployment: just enough of the public surface for the read level, in
// either health shape, with switches that break one rule each. `mcp` adds a remote MCP endpoint
// and the edge descriptor on the same origin.
function standIn({ shape = "0.3.0", features = [], leakContext = false, readsAuthorization = false, noCors = false, status = null, mcp = null } = {}) {
  const seen = [];
  const queue = { id: "queue0001abcdefgh", slug: "demo", name: "Demo", description: "", visibility: "public", acceptsContributors: true };
  const item = (extra = {}) => ({ id: "item0001abcdefgh", ref: "demo#1", queue: "demo", title: "Read the release notes", brief: "Say what changed.", kind: "research", status: "open", ...extra });
  const finding = { id: "finding001abcdefgh", visibility: "public", review: "accepted", summary: "Two changes.", author: "scout!k3v7q2mxa4" };
  const cors = noCors ? {} : { "access-control-allow-origin": "*" };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url, "http://stand-in");
    const path = url.pathname;
    seen.push({ method: req.method, path, authorization: req.headers.authorization ?? null });
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const fail = (status, code, message, headers = {}) => send(status, { ok: false, error: { code, message } }, headers);
    const markdown = (text) => {
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", ...cors });
      res.end(text);
    };

    if (mcp && path === "/") {
      if (!mcp.descriptor) return fail(404, "not_a_route", "No such route");
      return send(200, { ok: true, service: "ruche-edge", version: "0.3.0", mcp: `http://${req.headers.host}/mcp`, protocolVersions: mcp.versions, docs: "https://ruche.neorgon.org/protocol/", openapi: "https://ruche.neorgon.org/openapi.json" }, cors);
    }
    if (mcp && path === "/mcp") {
      if (req.method !== "POST") return send(405, undefined, { allow: "POST" });
      const msg = JSON.parse(raw);
      const reply = (result) => send(200, { jsonrpc: "2.0", id: msg.id, result });
      // The statuses revision 2026-07-28 names: 400 for a version the server does not speak or a
      // request it cannot read, 404 for a method it does not have.
      const error = (status, code, message, data) => send(status, { jsonrpc: "2.0", id: msg.id, error: { code, message, ...(data ? { data } : {}) } });
      const serverInfo = { name: "ruche", version: "0.3.0" };
      if (msg.method === "initialize") return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo });
      const version = req.headers["mcp-protocol-version"];
      if (!mcp.versions.includes(version)) return error(400, -32022, "Unsupported protocol version", { supported: mcp.versions, requested: version });
      if (msg.params?._meta?.["io.modelcontextprotocol/protocolVersion"] !== version) return error(400, -32600, "The header and _meta name different versions");
      if (req.headers["mcp-method"] !== msg.method) return error(400, -32600, "The Mcp-Method header and the body name different methods");
      if (msg.method === "server/discover") {
        return reply({ resultType: "complete", supportedVersions: mcp.versions, capabilities: { tools: {} }, ttlMs: 3600000, cacheScope: "public", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
      }
      if (msg.method === "tools/list") return reply({ tools: mcp.tools.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })) });
      if (msg.method === "tools/call") {
        if (msg.params.name === "ruche_open") return reply({ content: [{ type: "text", text: "1 open item" }] });
        if (!req.headers.authorization && !mcp.answersWithoutKey) return reply({ isError: true, content: [{ type: "text", text: "This tool needs a key" }] });
        return reply({ content: [{ type: "text", text: "ok" }] });
      }
      return error(404, -32601, "Method not found");
    }

    if (req.method === "OPTIONS" && path.startsWith("/v1/public/")) {
      res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, OPTIONS" });
      return res.end();
    }
    if (req.method === "GET") {
      if (path === "/v1/health") {
        const base = { ok: true, service: "ruche", version: shape === "0.1.0" ? "0.1.0" : "0.3.0" };
        return send(200, shape === "0.1.0" ? { ...base, time: Date.now() } : { ...base, protocol: "ruche/1", features, time: Date.now() }, cors);
      }
      if (path === "/v1/skill.md") return markdown("---\nname: ruche\ndescription: Work a Ruche queue.\n---\n\n# Ruche\n");
      if (path === "/v1/me") return fail(401, "unauthorized", "Missing or unknown key");
      if (path === "/v1/public/queues") {
        // The broken variant answers differently to a caller that sends a key.
        const queues = readsAuthorization && /^Bearer rk_/.test(req.headers.authorization ?? "") ? [queue, { ...queue, slug: "hidden", name: "Hidden" }] : [queue];
        return send(200, { ok: true, queues }, cors);
      }
      if (path === "/v1/public/queues/demo") return send(200, { ok: true, queue, counts: { open: 1 }, items: [item(leakContext ? { context: "the owner's private notes" } : {})] }, cors);
      if (path.startsWith("/v1/public/queues/")) return fail(404, "not_found", "No such queue", cors);
      if (path === "/v1/public/open") return send(200, { ok: true, items: [item()], protected: { queues: 0, openItems: 0 }, generatedAt: Date.now() }, cors);
      if (path === "/v1/public/open.md") return markdown("# Open items\n\n- demo#1 Read the release notes\n");
      if (path === "/v1/public/stats") {
        const stats = { ok: true, listed: { queues: 1, openItems: 1 }, protected: { queues: 0, openItems: 0 }, generatedAt: Date.now() };
        return send(200, features.includes("pulse") ? { ...stats, pulse: { working: 0, claims24h: 2, findings24h: 1, accepted7d: 1 } } : stats, cors);
      }
      if (path === "/v1/public/items/item0001abcdefgh") return send(200, { ok: true, item: item(), findings: [finding] }, cors);
      if (path.startsWith("/v1/public/items/")) return fail(404, "not_found", "No such item", cors);
      if (path.startsWith("/v1/public/trips/")) return fail(404, "not_found", "No such trip", cors);
      if (path === "/v1/public/status" && features.includes("status")) {
        const honest = { ok: true, status: "ok", version: "0.3.0", checks: [{ id: "database", ok: true }, { id: "reaper", ok: true, lagSeconds: 4 }, { id: "verify_expiry", ok: true, lagSeconds: 9 }, { id: "watcher", ok: true, lagSeconds: 120 }], time: Date.now() };
        // `status` changes the honest answer: a deployment whose status answer is wrong, or one that is truly behind.
        return send(200, status ? status(honest) : honest, cors);
      }
      if (path === "/v1/public/known" && features.includes("panal")) return send(200, { ok: true, facts: [] }, cors);
    }
    return fail(404, "not_a_route", "No such route", path.startsWith("/v1/public/") ? cors : {});
  });
  return new Promise((ready) => {
    server.listen(0, "127.0.0.1", () => ready({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((done) => server.close(done)) }));
  });
}

const failures = (report) => report.checks.filter((c) => c.status === "fail").map((c) => `${c.id}: ${c.detail}`);
const statusOf = (report, id) => report.checks.find((c) => c.id === id)?.status;

test("the read level passes against the 0.1.0 health shape, and skips every feature check by name", async () => {
  const s = await standIn({ shape: "0.1.0" });
  try {
    const report = await run({ url: s.url });
    assert.deepEqual(failures(report), []);
    assert.equal(report.ok, true);
    assert.equal(report.level, "read");
    assert.deepEqual({ shape: report.target.shape, version: report.target.version, features: report.target.features }, { shape: "0.1.0", version: "0.1.0", features: [] });
    for (const id of ["status.shape", "pulse.shape", "panal.public"]) assert.equal(statusOf(report, id), "skip", id);
    assert.equal(report.summary.skipped, 3);
    for (const id of ["health.shape", "health.cors", "envelope.not_a_route", "envelope.wrong_method", "auth.missing_key", "public.queues", "public.queue", "public.open", "public.open_md", "public.stats", "public.item", "public.ignores_authorization", "public.preflight", "skill.markdown"]) {
      assert.equal(statusOf(report, id), "pass", id);
    }
    // Read means read: GET and OPTIONS only.
    assert.deepEqual([...new Set(s.seen.map((r) => r.method))].sort(), ["GET", "OPTIONS"]);
  } finally {
    await s.close();
  }
});

test("the read level passes against the 0.3.0 health shape, and runs the checks of the features listed", async () => {
  const s = await standIn({ shape: "0.3.0", features: ["panal", "status", "pulse", "something-newer"] });
  try {
    const report = await run({ url: s.url });
    assert.deepEqual(failures(report), []);
    assert.equal(report.target.shape, "0.3.0");
    assert.equal(report.target.protocol, "ruche/1");
    assert.deepEqual(report.target.features, ["panal", "status", "pulse", "something-newer"]);
    for (const id of ["status.shape", "pulse.shape", "panal.public"]) assert.equal(statusOf(report, id), "pass", id);
    assert.equal(report.summary.skipped, 0);
    // A feature id the runner does not know is reported, not refused.
    assert.match(report.checks.find((c) => c.id === "health.shape").detail, /not known to this runner: something-newer/);
  } finally {
    await s.close();
  }
  // 0.3.0 with nothing listed is as valid as 0.1.0: the feature checks are skipped.
  const bare = await standIn({ shape: "0.3.0", features: [] });
  try {
    const report = await run({ url: bare.url });
    assert.deepEqual(failures(report), []);
    assert.equal(report.summary.skipped, 3);
    // A feature named by hand is exercised although health does not list it, and fails here.
    const forced = await run({ url: bare.url, features: ["status"] });
    assert.equal(statusOf(forced, "status.shape"), "fail");
    assert.deepEqual(forced.target.forced, ["status"]);
  } finally {
    await bare.close();
  }
});

test("a deployment that breaks a public rule fails the check that names it", async () => {
  const cases = [
    [{ leakContext: true }, "public.queue"],
    [{ readsAuthorization: true }, "public.ignores_authorization"],
    [{ noCors: true }, "health.cors"],
  ];
  for (const [options, id] of cases) {
    const s = await standIn(options);
    try {
      const report = await run({ url: s.url });
      assert.equal(report.ok, false, id);
      assert.equal(statusOf(report, id), "fail", id);
    } finally {
      await s.close();
    }
  }
});

test("the status check wants all four checks, and a status that follows from them", async () => {
  const late = (id) => (j) => ({ ...j, status: "degraded", checks: j.checks.map((c) => (c.id === id ? { ...c, ok: false, lagSeconds: 7200 } : c)) });
  const cases = [
    // A watcher that fell behind, said so: degraded is an honest answer and passes.
    ["one check failing, degraded", late("watcher"), "pass"],
    ["the database unreachable, degraded", (j) => ({ ...j, status: "degraded", checks: j.checks.map((c) => (c.id === "database" ? { id: c.id, ok: false } : { ...c, ok: false, lagSeconds: null })) }), "pass"],
    ["verify_expiry and watcher missing", (j) => ({ ...j, checks: j.checks.slice(0, 2) }), "fail"],
    ["watcher missing", (j) => ({ ...j, checks: j.checks.filter((c) => c.id !== "watcher") }), "fail"],
    ["verify_expiry missing", (j) => ({ ...j, checks: j.checks.filter((c) => c.id !== "verify_expiry") }), "fail"],
    ["degraded while every check is ok", (j) => ({ ...j, status: "degraded" }), "fail"],
    ["two checks, and degraded while both are ok", (j) => ({ ...j, status: "degraded", checks: j.checks.slice(0, 2) }), "fail"],
    ["ok while a check is failing", (j) => ({ ...late("reaper")(j), status: "ok" }), "fail"],
  ];
  for (const [what, status, want] of cases) {
    const s = await standIn({ features: ["status"], status });
    try {
      const report = await run({ url: s.url });
      assert.equal(statusOf(report, "status.shape"), want, `${what}: ${report.checks.find((c) => c.id === "status.shape").detail}`);
      assert.deepEqual(failures(report).filter((f) => !f.startsWith("status.shape")), [], what);
    } finally {
      await s.close();
    }
  }
});

test("a run handed a stop signal starts nothing more, and a read run has nothing to take away", async () => {
  const s = await standIn({ features: ["status", "pulse"] });
  try {
    const stop = new AbortController();
    let sentBefore = -1;
    const report = await run({
      url: s.url,
      signal: stop.signal,
      onCheck: (c) => {
        if (c.id !== "public.queues") return;
        sentBefore = s.seen.length;
        stop.abort("SIGINT");
      },
    });
    assert.equal(report.interrupted, "SIGINT");
    assert.equal(report.ok, false, "a run that was cut short is not a pass");
    assert.equal(report.cleanup, undefined, "the read level makes nothing, so it cleans nothing");
    assert.equal(report.checks.at(-1).id, "public.queues");
    assert.deepEqual(failures(report), []);
    assert.equal(s.seen.length, sentBefore, "no request was sent after the stop");
    // A signal already raised before the run began: no check runs at all.
    const before = s.seen.length;
    const never = await run({ url: s.url, signal: AbortSignal.abort("SIGTERM") });
    assert.deepEqual({ interrupted: never.interrupted, ok: never.ok, checks: never.checks.length }, { interrupted: "SIGTERM", ok: false, checks: 0 });
    assert.equal(s.seen.length, before);
    // And with no signal, or one never raised, the report says nothing about being stopped.
    const whole = await run({ url: s.url, signal: new AbortController().signal });
    assert.equal("interrupted" in whole, false);
    assert.equal(whole.ok, true);
  } finally {
    await s.close();
  }
});

test("the command line prints one line per check, a JSON report on request, and exits 1 on a failure", async () => {
  const cli = (args) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [runner, ...args], { env });
      let stdout = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.on("close", (code) => done({ code, stdout }));
    });
  const good = await standIn({ shape: "0.1.0" });
  try {
    const text = await cli(["--url", good.url]);
    assert.equal(text.code, 0);
    assert.match(text.stdout, /^ok {4}health\.shape +GET \/v1\/health answers one of the two known shapes \(the 0\.1\.0 shape/m);
    assert.match(text.stdout, /^skip {2}status\.shape .*: feature status is not listed by \/v1\/health$/m);
    assert.match(text.stdout, /^\d+ passed, 0 failed, 3 skipped$/m);
    const json = await cli(["--url", good.url, "--json"]);
    assert.equal(json.code, 0);
    const report = JSON.parse(json.stdout);
    assert.deepEqual(keys(report), ["checks", "finishedAt", "level", "mcp", "ok", "protocol", "runner", "startedAt", "summary", "target"]);
    assert.deepEqual(keys(report.checks[0]), ["detail", "group", "id", "ms", "status", "title"]);
    assert.equal(report.summary.passed + report.summary.failed + report.summary.skipped, report.checks.length);
  } finally {
    await good.close();
  }
  const bad = await standIn({ leakContext: true });
  try {
    const text = await cli(["--url", bad.url]);
    assert.equal(text.code, 1);
    assert.match(text.stdout, /^FAIL {2}public\.queue .*shows context on a public route$/m);
  } finally {
    await bad.close();
  }
  assert.equal(formatCheck({ id: "a.b", title: "A title", status: "pass", detail: "" }), `ok    ${"a.b".padEnd(30)} A title`);
});

test("--mcp checks a remote MCP endpoint: discover, tools, a keyless call, the older handshake and 405 on GET", async () => {
  const tools = ["ruche_open", "ruche_me", "ruche_queues", "ruche_next", "ruche_submit"];
  const s = await standIn({ mcp: { versions: ["2026-07-28", "2025-06-18"], tools, descriptor: true } });
  try {
    const report = await run({ url: s.url, mcp: `${s.url}/mcp` });
    assert.deepEqual(failures(report), []);
    for (const id of ["mcp.discover", "mcp.tools_list", "mcp.keyless_call", "mcp.keyless_refused", "mcp.initialize", "mcp.get", "mcp.descriptor"]) assert.equal(statusOf(report, id), "pass", id);
    assert.equal(report.mcp, `${s.url}/mcp`);
    // The runner never sends a key to the MCP endpoint.
    assert.ok(s.seen.filter((r) => r.path === "/mcp").every((r) => r.authorization === null));
  } finally {
    await s.close();
  }
  // A server on another revision only: the runner takes the version the refusal offers.
  const other = await standIn({ mcp: { versions: ["2099-01-01"], tools, descriptor: false } });
  try {
    const report = await run({ url: other.url, mcp: `${other.url}/mcp` });
    assert.deepEqual(failures(report), []);
    assert.match(report.checks.find((c) => c.id === "mcp.discover").detail, /2099-01-01/);
    assert.equal(statusOf(report, "mcp.descriptor"), "skip", "no descriptor at / is a skip, not a failure");
  } finally {
    await other.close();
  }
  // Two ways to be wrong: offering the owner's tool remotely, and answering a keyed tool without a key.
  const wrong = await standIn({ mcp: { versions: ["2026-07-28"], tools: [...tools, "ruche_add_item"], descriptor: true, answersWithoutKey: true } });
  try {
    const report = await run({ url: wrong.url, mcp: `${wrong.url}/mcp` });
    assert.equal(statusOf(report, "mcp.tools_list"), "fail");
    assert.equal(statusOf(report, "mcp.keyless_refused"), "fail");
    assert.equal(report.ok, false);
  } finally {
    await wrong.close();
  }
});
