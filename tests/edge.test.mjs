// The edge Worker, run here with stub rate limiters and a stub global fetch in place of the
// service. No network: every upstream request is recorded and answered locally.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Node 18 has Web Crypto but not yet under its global name; the Workers runtime always does.
globalThis.crypto ??= webcrypto;

const { default: worker } = await import("../edge/src/index.js");
const { forgetFeatures, MAX_BODY } = await import("../edge/src/mcp.js");
const { VERSION, PROTOCOL_VERSIONS, META, FEATURE_META } = await import("../cli/ruche-mcp.mjs");

const EDGE = "https://api.ruche.neorgon.org";
const UPSTREAM = "https://service.example";
const MODERN = "2026-07-28";
const KEY = `rk_${"k".repeat(30)}`;
const BEARER = `Bearer ${KEY}`;
const ALL = ["panal", "verify", "lending", "export", "erase", "status", "pulse", "agentqueues", "asks"];

// ── Stubs ─────────────────────────────────────────────────────────────────────
const realFetch = globalThis.fetch;
let calls; // every request the Worker made upstream
let health; // what GET /v1/health answers: a body, or a function returning a Response
let respond; // what any other upstream request answers
globalThis.fetch = async (input, init = {}) => {
  const req = input instanceof Request ? input : null;
  const url = req ? req.url : String(input);
  const headers = Object.fromEntries(new Headers(req ? req.headers : init.headers));
  const body = req ? (req.body ? await req.text() : undefined) : init.body;
  const call = { url, method: req ? req.method : (init.method ?? "GET"), headers, body: body ? JSON.parse(body) : undefined };
  calls.push(call);
  if (url === `${UPSTREAM}/v1/health`) return typeof health === "function" ? health() : Response.json(health);
  return respond(call);
};
after(() => {
  globalThis.fetch = realFetch;
});

const limiter = (allow = true) => {
  const keys = [];
  return { keys, limit: async ({ key }) => (keys.push(key), { success: allow }) };
};
let env;
beforeEach(() => {
  calls = [];
  health = { ok: true, service: "ruche", version: "0.3.0", protocol: "ruche/1", features: ALL, time: 1 };
  respond = () => Response.json({ ok: true });
  forgetFeatures();
  env = { UPSTREAM, LIMIT_PER_MINUTE: "120", REGISTER_PER_MINUTE: "3", MCP_PER_MINUTE: "120", LIMITER: limiter(), REGISTER_LIMITER: limiter(), MCP_LIMITER: limiter(), EDGE_SECRET: "edge-secret" };
});

const upstreamCalls = () => calls.filter((c) => c.url !== `${UPSTREAM}/v1/health`);
const get = (path, init = {}) => worker.fetch(new Request(EDGE + path, init), env);

const modernMeta = { [META.protocolVersion]: MODERN, [META.clientCapabilities]: {}, [META.clientInfo]: { name: "edge-test", version: "1" } };
/** POST one message to /mcp. A message with _meta gets the headers 2026-07-28 asks for. */
function post(message, { key, headers = {}, ip = "203.0.113.7", raw } = {}) {
  const h = { "content-type": "application/json", accept: "application/json, text/event-stream", "cf-connecting-ip": ip };
  if (message?.params?._meta) {
    h["mcp-protocol-version"] = MODERN;
    h["mcp-method"] = message.method;
    if (message.method === "tools/call") h["mcp-name"] = message.params.name;
  }
  if (key) h.authorization = key;
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) delete h[k];
    else h[k] = v;
  }
  return worker.fetch(new Request(`${EDGE}/mcp`, { method: "POST", headers: h, body: raw ?? JSON.stringify(message) }), env);
}
const rpc = (method, params = {}, id = 1) => ({ jsonrpc: "2.0", id, method, params: { ...params, _meta: modernMeta } });
const callTool = (name, args = {}, opts) => post(rpc("tools/call", { name, arguments: args }), opts);
const envelope = (body) => JSON.parse(body.result.content[0].text);

// ── Routing ───────────────────────────────────────────────────────────────────

test("anything outside /v1, /mcp and / is a 404 that reaches neither a limiter nor the service", async () => {
  for (const [path, init] of [["/nope"], ["/v2/items"], ["/mcpx"], ["/mcp/extra"], ["/v1"], ["/", { method: "POST" }], ["/", { method: "DELETE" }]]) {
    const res = await get(path, init);
    assert.equal(res.status, 404, path);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "not_a_route");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  }
  assert.equal(calls.length, 0);
  assert.equal(env.LIMITER.keys.length + env.MCP_LIMITER.keys.length + env.REGISTER_LIMITER.keys.length, 0);
});

test("GET / says what this edge is and where its MCP endpoint lives", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await res.json(), {
    ok: true,
    service: "ruche-edge",
    version: "0.3.0",
    mcp: "https://api.ruche.neorgon.org/mcp",
    protocolVersions: ["2026-07-28", "2025-11-25", "2025-06-18"],
    docs: "https://ruche.neorgon.org/protocol/",
    openapi: "https://ruche.neorgon.org/openapi.json",
  });
  // Keyless and local: it reads no header, spends no limiter and asks the service nothing.
  await get("/", { headers: { authorization: BEARER } });
  assert.equal(calls.length, 0);
  assert.equal(env.LIMITER.keys.length + env.MCP_LIMITER.keys.length, 0);
});

// ── The /v1 proxy, as before ──────────────────────────────────────────────────

test("/v1 is proxied with the bearer unchanged and the client's own x-ruche headers replaced", async () => {
  const res = await get("/v1/queues/demo/events?after=4", {
    headers: { authorization: BEARER, "cf-connecting-ip": "203.0.113.7", "x-ruche-edge": "forged", "x-ruche-ip": "10.0.0.1", "x-other": "kept" },
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${UPSTREAM}/v1/queues/demo/events?after=4`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.authorization, BEARER);
  assert.equal(calls[0].headers["x-ruche-edge"], "edge-secret");
  assert.equal(calls[0].headers["x-ruche-ip"], "203.0.113.7");
  assert.equal(calls[0].headers["x-other"], "kept");
  assert.deepEqual(env.LIMITER.keys, ["203.0.113.7"]);
  assert.equal(env.MCP_LIMITER.keys.length, 0, "the MCP budget is its own");

  // With no secret configured nothing vouches, and what the client claimed is still dropped.
  calls = [];
  delete env.EDGE_SECRET;
  await get("/v1/me", { headers: { "x-ruche-edge": "forged", "x-ruche-ip": "10.0.0.1" } });
  assert.equal(calls[0].headers["x-ruche-edge"], undefined);
  assert.equal(calls[0].headers["x-ruche-ip"], undefined);
});

test("/v1 answers 429 when its limiter refuses, and registration has a tighter one", async () => {
  env.LIMITER = limiter(false);
  const res = await get("/v1/me", { headers: { "cf-connecting-ip": "203.0.113.7" } });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
  assert.equal((await res.json()).error.code, "rate_limited");

  env.LIMITER = limiter();
  env.REGISTER_LIMITER = limiter(false);
  const reg = await get("/v1/agents/register", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" }, body: "{}" });
  assert.equal(reg.status, 429);
  assert.match((await reg.json()).error.message, /3 a minute/);
  assert.deepEqual(env.REGISTER_LIMITER.keys, ["203.0.113.7"]);
  assert.equal(calls.length, 0, "a refused request never reaches the service");
});

test("the registration limiter counts every spelling the service routes to registration", async () => {
  // The service drops trailing slashes before it matches a path (convex/http.ts), so these are
  // the registration routes too. The URL parser has already folded dot segments away by here.
  const register = (path) => get(path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" }, body: "{}" });
  const spellings = ["/v1/agents/register", "/v1/agents/register/", "/v1/agents/register//", "/v1/agents/register/.", "/v1/agents/x/../register/", "/v1/owners/register", "/v1/owners/register/", "/v1/owners/register///", "/v1/agents/register/?x=1", "/v1/agents/owner", "/v1/agents/owner/", "/v1/owners/adopt", "/v1/owners/adopt/"];
  env.REGISTER_LIMITER = limiter(false);
  for (const path of spellings) {
    const res = await register(path);
    assert.equal(res.status, 429, path);
    assert.match((await res.json()).error.message, /Registration is limited to 3 a minute/, path);
  }
  assert.equal(env.REGISTER_LIMITER.keys.length, spellings.length, "each one was counted");
  assert.equal(calls.length, 0, "and none reached the service");

  // Allowed, the request goes on as it was spelt: the edge counts it, the service routes it.
  env.REGISTER_LIMITER = limiter();
  assert.equal((await register("/v1/agents/register/")).status, 200);
  assert.deepEqual(env.REGISTER_LIMITER.keys, ["203.0.113.7"]);
  assert.equal(calls[0].url, `${UPSTREAM}/v1/agents/register/`);
  assert.equal(calls[0].headers["x-ruche-ip"], "203.0.113.7");

  // A page asks before it sends: that preflight registers nobody and leaves the budget alone.
  env.REGISTER_LIMITER = limiter(false);
  assert.equal((await get("/v1/owners/adopt", { method: "OPTIONS", headers: { origin: "https://ruche.neorgon.org", "access-control-request-method": "POST", "cf-connecting-ip": "203.0.113.7" } })).status, 200);
  assert.deepEqual(env.REGISTER_LIMITER.keys, []);

  // What the service does not route to registration spends none of that budget.
  calls = [];
  env.REGISTER_LIMITER = limiter(false);
  for (const path of ["/v1/agents/registered", "/v1/agents/register/extra", "/v1/agents/%72egister", "/v1/agents/register%2F", "/v1/Agents/register", "/v1//agents/register", "/v1/agents", "/v1/owners/adopted", "/v1/agents/owner/x", "/v1/me/"]) {
    assert.equal((await register(path)).status, 200, path);
  }
  assert.deepEqual(env.REGISTER_LIMITER.keys, []);
});

// ── /mcp: the transport ───────────────────────────────────────────────────────

test("/mcp counts by a digest of the key when there is one, else by address, and 429s on its own limiter", async () => {
  await callTool("ruche_me", {}, { key: BEARER });
  await callTool("ruche_open", {}, { ip: "198.51.100.9" });
  await callTool("ruche_me", {}, { key: "Bearer not-a-ruche-key", ip: "198.51.100.9" });
  const digest = createHash("sha256").update(KEY).digest("hex");
  assert.deepEqual(env.MCP_LIMITER.keys, [`key:${digest}`, "ip:198.51.100.9", "ip:198.51.100.9"]);
  assert.ok(!env.MCP_LIMITER.keys.join(" ").includes(KEY), "the key itself names no counter");
  assert.equal(env.LIMITER.keys.length, 0, "the /v1 budget is its own");

  env.MCP_LIMITER = limiter(false);
  calls = [];
  const res = await callTool("ruche_me", {}, { key: BEARER });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const body = await res.json();
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.error.data.code, "rate_limited");
  assert.match(body.error.message, /120 a minute/);
  assert.equal(calls.length, 0);
});

test("a preflight answers any origin with the headers the transport names, and spends nothing", async () => {
  for (const origin of ["https://app.example", "http://localhost:5173", "null"]) {
    const res = await get("/mcp", { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name" } });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.match(res.headers.get("access-control-allow-methods"), /\bPOST\b/);
    const allowed = res.headers.get("access-control-allow-headers").toLowerCase().split(/,\s*/);
    for (const h of ["authorization", "content-type", "accept", "mcp-protocol-version", "mcp-method", "mcp-name", "mcp-session-id", "last-event-id"]) assert.ok(allowed.includes(h), h);
    assert.equal(await res.text(), "");
  }
  assert.equal(env.MCP_LIMITER.keys.length, 0);
  assert.equal(calls.length, 0);
});

test("GET and DELETE on /mcp are 405: there is no stream to open and no session to end", async () => {
  for (const method of ["GET", "DELETE", "PUT"]) {
    const res = await get("/mcp", { method, headers: { accept: "text/event-stream", "mcp-session-id": "abc" } });
    assert.equal(res.status, 405, method);
    assert.match(res.headers.get("allow"), /POST/);
    assert.equal((await res.json()).error.data.code, "method_not_allowed");
  }
  assert.equal(env.MCP_LIMITER.keys.length, 0);
  assert.equal(calls.length, 0);
});

test("a notification is accepted with 202 and no body", async () => {
  for (const message of [{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } }]) {
    const res = await post(message, { key: BEARER });
    assert.equal(res.status, 202);
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  }
  assert.equal(calls.length, 0);
});

test("server/discover and the older initialize both answer over HTTP", async () => {
  const discover = await post(rpc("server/discover"));
  assert.equal(discover.status, 200);
  assert.match(discover.headers.get("content-type"), /^application\/json/);
  assert.equal(discover.headers.get("mcp-session-id"), null, "no session is ever minted");
  const d = (await discover.json()).result;
  assert.equal(d.resultType, "complete");
  assert.deepEqual(d.supportedVersions, PROTOCOL_VERSIONS);
  assert.equal(d._meta[META.serverInfo].version, VERSION);
  assert.equal(d.ttlMs, 60000);

  // initialize names its version in the body and has no header to check.
  for (const version of ["2025-11-25", "2025-06-18"]) {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "old", version: "1" } } });
    assert.equal(init.status, 200);
    assert.equal(init.headers.get("mcp-session-id"), null);
    const body = await init.json();
    assert.equal(body.result.protocolVersion, version);
    assert.equal(body.result.serverInfo.version, VERSION);
    // What follows carries the version in a header, with no session to remember it by.
    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { headers: { "mcp-protocol-version": version, "mcp-session-id": "ignored" } });
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys((await list.json()).result), ["tools"]);
    const ping = await post({ jsonrpc: "2.0", id: 3, method: "ping" }, { headers: { "mcp-protocol-version": version } });
    assert.deepEqual((await ping.json()).result, {});
  }
  assert.equal(upstreamCalls().length, 0);
});

test("a version the body and the header disagree on, or one this server does not speak, is a 400 that lists what it does", async () => {
  const cases = [
    // [message, header overrides, status, code]
    [rpc("tools/list"), { "mcp-protocol-version": "2025-11-25" }, 400, -32020],
    [rpc("tools/list"), { "mcp-protocol-version": null }, 400, -32020],
    [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, {}, 400, -32020],
    [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "2024-11-05" }, 400, -32022],
    [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { ...modernMeta, [META.protocolVersion]: "2099-01-01" } } }, { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" }, 400, -32022],
    // The header says 2026-07-28 and the body carries none of what that revision requires.
    [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" }, 400, -32602],
    [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { [META.protocolVersion]: MODERN } } }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" }, 400, -32602],
    // The method and the tool are named in headers too, and must agree with the body.
    [rpc("tools/list"), { "mcp-method": null }, 400, -32020],
    [rpc("tools/list"), { "mcp-method": "tools/call" }, 400, -32020],
    [rpc("tools/call", { name: "ruche_me", arguments: {} }), { "mcp-name": null }, 400, -32020],
    [rpc("tools/call", { name: "ruche_me", arguments: {} }), { "mcp-name": "ruche_open" }, 400, -32020],
    [rpc("tools/call", { name: "ruche_me", arguments: {} }), { "mcp-name": "=?base64?!!!?=" }, 400, -32020],
    // A method this server does not have: 404 in 2026-07-28, an ordinary JSON-RPC error before it.
    [rpc("resources/list"), {}, 404, -32601],
    [rpc("ping"), {}, 404, -32601],
    [{ jsonrpc: "2.0", id: 1, method: "resources/list" }, { "mcp-protocol-version": "2025-11-25" }, 200, -32601],
  ];
  for (const [message, headers, status, code] of cases) {
    const res = await post(message, { key: BEARER, headers });
    const body = await res.json();
    const label = `${message.method} ${JSON.stringify(headers)}`;
    assert.equal(res.status, status, label);
    assert.equal(body.error.code, code, label);
    assert.equal(body.id, 1, label);
    if (code === -32022) assert.deepEqual(body.error.data.supported, PROTOCOL_VERSIONS, label);
    if (code === -32020) assert.match(body.error.message, /^Header mismatch: /, label);
    assert.notEqual(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), null);
  }
  assert.equal(calls.length, 0, "none of these reached the service");
  // A tool name that does not fit a plain header value arrives as Base64 and is compared decoded.
  const encoded = await post(rpc("tools/call", { name: "ruche_me", arguments: {} }), { key: BEARER, headers: { "mcp-name": `=?base64?${Buffer.from("ruche_me").toString("base64")}?=` } });
  assert.equal(encoded.status, 200);
  assert.equal((await encoded.json()).result.isError, false);
});

test("what is not one JSON-RPC message in JSON is refused before anything else happens", async () => {
  const cases = [
    [{ raw: "{not json" }, 400, -32700],
    [{ raw: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]) }, 400, -32600],
    [{ raw: JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }) }, 400, -32600],
    [{ raw: JSON.stringify({ id: 1, method: "tools/list" }) }, 400, -32600],
    [{ raw: "" }, 400, -32700],
    [{ headers: { "content-type": "text/plain" } }, 415, 415],
    [{ headers: { "content-type": null } }, 415, 415],
    [{ raw: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(MAX_BODY) } }) }, 413, 413],
    [{ headers: { origin: "not an origin" } }, 403, 403],
    [{ headers: { origin: "https://app.example/path" } }, 403, 403],
  ];
  for (const [opts, status, code] of cases) {
    const res = await post(rpc("tools/list"), { key: BEARER, ...opts });
    assert.equal(res.status, status, JSON.stringify(opts).slice(0, 80));
    assert.equal((await res.json()).error.code, code);
  }
  assert.equal(calls.length, 0);
  // Any origin that is one may call: a page, an extension, a desktop shell, a sandboxed frame.
  for (const origin of ["https://app.example", "http://localhost:5173", "chrome-extension://abcdefgh", "vscode-webview://1234", "null"]) {
    const res = await post(rpc("server/discover"), { headers: { origin } });
    assert.equal(res.status, 200, origin);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  }
});

// ── /mcp: the tools ───────────────────────────────────────────────────────────

function stdioTools(extraEnv = {}) {
  const file = fileURLToPath(new URL("../cli/ruche-mcp.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [file], { env: { PATH: process.env.PATH, HOME: "/nonexistent", ...extraEnv }, encoding: "utf8", input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n" });
  return JSON.parse(r.stdout).result.tools;
}

test("tools/list over HTTP is the stdio list, minus the planner tool and what the service does not serve", async () => {
  const local = ["ruche_register_owner", "ruche_create_queue", "ruche_add_item", "ruche_ask"];
  const stdio = stdioTools();
  for (const name of local) assert.ok(stdio.some((t) => t.name === name), name);
  const expected = stdio.filter((t) => !local.includes(t.name));
  assert.deepEqual(expected, stdioTools({ RUCHE_KEY: "rk_not_used" }), "which is the stdio list of a server that has a key");

  // A service that lists every feature: the same tools, word for word, in the same order.
  const res = await post(rpc("tools/list"));
  assert.equal(res.status, 200);
  const full = (await res.json()).result;
  assert.equal(full.resultType, "complete");
  assert.equal(full.cacheScope, "public");
  assert.equal(full.ttlMs, 60000);
  assert.deepEqual(full.tools, expected);
  // The older shape lists the same tools.
  const legacy = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { headers: { "mcp-protocol-version": "2025-11-25" } });
  assert.deepEqual((await legacy.json()).result.tools, expected);
  // The list does not depend on who asks.
  assert.deepEqual((await (await post(rpc("tools/list"), { key: BEARER })).json()).result.tools, expected);

  // Each feature the service does not list takes its tools with it.
  for (const features of [["verify"], ["panal"], ["status", "pulse"], []]) {
    forgetFeatures();
    health = { ok: true, service: "ruche", version: "0.3.0", features, time: 1 };
    const tools = (await (await post(rpc("tools/list"))).json()).result.tools;
    assert.deepEqual(tools.map((t) => t.name), expected.filter((t) => !t._meta || features.includes(t._meta[FEATURE_META])).map((t) => t.name), features.join());
  }

  // Production today: service 0.1.0, whose health has no features field at all.
  forgetFeatures();
  health = { ok: true, service: "ruche", version: "0.1.0", time: 1 };
  const today = (await (await post(rpc("tools/list"))).json()).result.tools;
  assert.deepEqual(today.map((t) => t.name), expected.filter((t) => !t._meta).map((t) => t.name));
  assert.ok(!today.some((t) => /verify|known/.test(t.name)));
  assert.equal(today.find((t) => t.name === "ruche_next").inputSchema.properties.maxUsd, undefined);
  // Nothing that is listed names a tool or an argument the service does not serve.
  assert.equal(today.find((t) => t.name === "ruche_submit").inputSchema.properties.assertions.items.properties.known, undefined);
  assert.doesNotMatch(JSON.stringify(today), /ruche_known|ruche_verify|maxUsd|maxMinutes|requireBudget|"spent"|"known"|"asks"/);
  for (const t of today) assert.doesNotMatch(t.name, /publish|fetch|url|visib|register|identity|erase|add_item/i);
});

test("the service's features are read once a minute, and an unreadable health hides the tagged tools", async () => {
  await post(rpc("tools/list"));
  await post(rpc("tools/list"));
  await callTool("ruche_open");
  assert.equal(calls.filter((c) => c.url === `${UPSTREAM}/v1/health`).length, 1);
  assert.equal(calls[0].headers.authorization, undefined);
  // discover and the handshake need no health at all.
  forgetFeatures();
  calls = [];
  await post(rpc("server/discover"));
  assert.equal(calls.length, 0);

  for (const broken of [() => new Response("<html>bad gateway</html>", { status: 502 }), () => Response.json({ ok: false, error: { code: "internal", message: "x" } }, { status: 500 }), () => { throw new Error("no route to host"); }]) {
    forgetFeatures();
    health = broken;
    const res = await post(rpc("tools/list"));
    assert.equal(res.status, 200);
    const tools = (await res.json()).result.tools;
    assert.ok(tools.length > 0 && !tools.some((t) => t._meta), "only untagged tools");
  }
});

// name, arguments, then the request the service must receive.
const ROUTES = [
  ["ruche_me", {}, "GET", "/v1/me"],
  ["ruche_queues", {}, "GET", "/v1/queues"],
  ["ruche_unlock", { queue: "demo", passphrase: "open sesame" }, "POST", "/v1/queues/demo/unlock", { passphrase: "open sesame" }],
  ["ruche_overview", { queue: "demo" }, "GET", "/v1/queues/demo"],
  ["ruche_events", { queue: "demo", after: 12 }, "GET", "/v1/queues/demo/events?after=12"],
  ["ruche_next", { queue: "demo", kinds: ["research"], requireBudget: true }, "POST", "/v1/queues/demo/claim", { kinds: ["research"], requireBudget: true }],
  ["ruche_next", {}, "POST", "/v1/claim", {}],
  ["ruche_claim_item", { itemId: "i1" }, "POST", "/v1/items/i1/claim", {}],
  ["ruche_show", { itemId: "i1" }, "GET", "/v1/items/i1"],
  ["ruche_heartbeat", { claimId: "c1", note: "halfway" }, "POST", "/v1/claims/c1/heartbeat", { note: "halfway" }],
  ["ruche_release", { claimId: "c1", reason: "stuck" }, "POST", "/v1/claims/c1/release", { reason: "stuck" }],
  ["ruche_submit", { claimId: "c1", outcome: "answered", summary: "s", model: "m-1" }, "POST", "/v1/claims/c1/submit", { outcome: "answered", summary: "s", agent: { harness: "edge-test", model: "m-1" } }],
  ["ruche_verify_next", { queue: "proof", model: "m-1" }, "POST", "/v1/queues/proof/verify", { agent: { harness: "edge-test", model: "m-1" } }],
  ["ruche_verify_answer", { taskId: "t1", verdict: "refuted", evidence: ["https://e.example"] }, "POST", "/v1/verifications/t1/submit", { verdict: "refuted", evidence: ["https://e.example"] }],
  ["ruche_verify_release", { taskId: "t1" }, "POST", "/v1/verifications/t1/release", {}],
  ["ruche_known", { q: "tls", status: "live" }, "GET", "/v1/known?q=tls&status=live"],
  ["ruche_known_show", { factId: "f1" }, "GET", "/v1/known/f1"],
];

test("each tools/call becomes one request to the service, with the caller's own Authorization", async () => {
  const listed = (await (await post(rpc("tools/list"))).json()).result.tools.map((t) => t.name);
  assert.deepEqual([...new Set(ROUTES.map((r) => r[0])), "ruche_open"].sort(), [...listed].sort(), "every served tool is exercised");
  // Odd spacing and all: what the caller sent is what the service gets.
  const sent = `Bearer   ${KEY}`;
  for (const [name, args, method, path, fields] of ROUTES) {
    calls = [];
    const res = await callTool(name, args, { key: sent });
    assert.equal(res.status, 200, name);
    const body = await res.json();
    assert.equal(body.result.isError, false, name);
    assert.deepEqual(envelope(body), { ok: true }, name);
    const up = upstreamCalls();
    assert.equal(up.length, 1, `${name} makes one request`);
    assert.equal(`${up[0].method} ${up[0].url}`, `${method} ${UPSTREAM}${path}`, name);
    assert.equal(up[0].headers.authorization, sent, name);
    assert.equal(up[0].headers["x-ruche-edge"], "edge-secret", name);
    assert.equal(up[0].headers["x-ruche-ip"], "203.0.113.7", name);
    assert.equal(up[0].headers["user-agent"], `ruche-mcp/${VERSION}`, name);
    if (method === "GET") assert.equal(up[0].body, undefined, name);
    else {
      const { requestId, ...rest } = up[0].body;
      assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, name);
      assert.deepEqual(rest, fields, name);
    }
  }
});

test("without a key ruche_open works, and no other tool reaches the service", async () => {
  const open = await callTool("ruche_open");
  assert.equal((await open.json()).result.isError, false);
  const [up] = upstreamCalls();
  assert.equal(`${up.method} ${up.url}`, `GET ${UPSTREAM}/v1/public/open`);
  assert.equal(up.headers.authorization, undefined);
  // With a key, the public tool still sends none.
  calls = [];
  await callTool("ruche_open", {}, { key: BEARER });
  assert.equal(upstreamCalls()[0].headers.authorization, undefined);

  calls = [];
  for (const [name, args] of ROUTES) {
    const res = await callTool(name, args);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get("www-authenticate"), null, name);
    const body = await res.json();
    assert.equal(body.result.isError, true, name);
    assert.equal(envelope(body).error.code, "not_configured", name);
    assert.match(envelope(body).error.message, /Authorization: Bearer rk_.*only ruche_open works.*no OAuth/, name);
  }
  assert.deepEqual(upstreamCalls(), [], "a keyless ruche_next never calls upstream, nor does any other keyed tool");
});

test("on /mcp the service gets only the headers the edge wrote: no forged vouching, no cookie, nothing of the client's", async () => {
  const forged = { "x-ruche-edge": "forged", "x-ruche-ip": "10.0.0.1", cookie: "session=1", "x-forwarded-for": "10.0.0.2", "user-agent": "someone/1", "x-other": "dropped" };
  await callTool("ruche_me", {}, { key: BEARER, headers: forged });
  await callTool("ruche_open", {}, { headers: forged });
  // The health read, made on behalf of a request that carried a key, says nothing about the caller.
  const healthReads = calls.filter((c) => c.url === `${UPSTREAM}/v1/health`);
  assert.equal(healthReads.length, 1);
  assert.deepEqual(healthReads[0].headers, { accept: "application/json", "user-agent": `ruche-mcp/${VERSION}` });
  const [me, open] = upstreamCalls();
  const written = { "content-type": "application/json", "user-agent": `ruche-mcp/${VERSION}`, "x-ruche-edge": "edge-secret", "x-ruche-ip": "203.0.113.7" };
  assert.deepEqual(me.headers, { ...written, authorization: BEARER });
  assert.deepEqual(open.headers, written);

  // With no secret configured nothing vouches, and what the client claimed is still dropped.
  calls = [];
  delete env.EDGE_SECRET;
  await callTool("ruche_me", {}, { key: BEARER, headers: forged });
  await callTool("ruche_open", {}, { headers: forged });
  assert.deepEqual(upstreamCalls().map((c) => c.headers), [
    { authorization: BEARER, "content-type": "application/json", "user-agent": `ruche-mcp/${VERSION}` },
    { "content-type": "application/json", "user-agent": `ruche-mcp/${VERSION}` },
  ]);
});

test("the key never comes back: not in a body, not in a header, whatever the answer", async () => {
  const outs = [];
  const collect = async (res) => outs.push(`${res.status} ${JSON.stringify([...res.headers])} ${await res.text()}`);
  await collect(await callTool("ruche_me", {}, { key: BEARER }));
  await collect(await callTool("ruche_me", {}, { key: BEARER, headers: { "mcp-name": "other" } }));
  await collect(await callTool("ruche_nope", {}, { key: BEARER }));
  await collect(await callTool("ruche_show", { itemId: ".." }, { key: BEARER }));
  await collect(await post(rpc("tools/list"), { key: BEARER, headers: { "mcp-protocol-version": "1999-01-01" } }));
  await collect(await post(rpc("tools/list"), { key: BEARER, raw: "{not json" }));
  await collect(await post(rpc("resources/list"), { key: BEARER }));
  await collect(await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }, { key: BEARER }));
  respond = () => Response.json({ ok: false, error: { code: "unauthorized", message: "Missing or unknown key" } }, { status: 401 });
  await collect(await callTool("ruche_me", {}, { key: BEARER }));
  respond = () => {
    throw new Error("connect ECONNREFUSED");
  };
  await collect(await callTool("ruche_me", {}, { key: BEARER }));
  env.MCP_LIMITER = limiter(false);
  await collect(await callTool("ruche_me", {}, { key: BEARER }));
  await collect(await get("/", { headers: { authorization: BEARER } }));
  await collect(await get("/nope", { headers: { authorization: BEARER } }));
  assert.deepEqual(outs.map((o) => Number(o.slice(0, 3))), [200, 400, 200, 200, 400, 400, 404, 200, 200, 200, 429, 200, 404]);
  for (const out of outs) assert.ok(!out.includes(KEY) && !out.toLowerCase().includes("bearer rk_"), out.slice(0, 160));
});

test("the service's own refusals come back as tool errors, never as 401 or a login challenge", async () => {
  respond = () => Response.json({ ok: false, error: { code: "unauthorized", message: "Unknown key" } }, { status: 401, headers: { "www-authenticate": "Bearer" } });
  const res = await callTool("ruche_me", {}, { key: BEARER });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("www-authenticate"), null);
  const body = await res.json();
  assert.equal(body.result.isError, true);
  assert.deepEqual(envelope(body), { ok: false, error: { code: "unauthorized", message: "Unknown key" } });

  // A service that answers something else entirely, twice: one retry, then a plain answer.
  calls = [];
  respond = () => new Response("<html>bad gateway</html>", { status: 502 });
  const down = await (await callTool("ruche_me", {}, { key: BEARER })).json();
  assert.equal(envelope(down).error.code, "not_ruche");
  assert.equal(upstreamCalls().length, 2);
});

test("what the service does not serve is refused at the edge, and the planner tool does not exist here", async () => {
  health = { ok: true, service: "ruche", version: "0.1.0", time: 1 };
  const known = await (await callTool("ruche_known", { q: "x" }, { key: BEARER })).json();
  assert.equal(known.result.isError, true);
  assert.equal(envelope(known).error.code, "not_a_route");
  const lend = await (await callTool("ruche_next", { maxUsd: 1 }, { key: BEARER })).json();
  assert.equal(envelope(lend).error.code, "bad_field");

  const planner = await callTool("ruche_add_item", { queue: "demo", title: "T" }, { key: BEARER });
  assert.equal(planner.status, 200);
  const refused = await planner.json();
  assert.equal(refused.error.code, -32602);
  assert.equal(refused.error.message, "Unknown tool: ruche_add_item");
  assert.deepEqual(upstreamCalls(), []);
});

test("an id that is half a character is a tool error in a 200, with or without a key, and never a 500", async () => {
  // A lone surrogate cannot be percent-encoded. It used to throw inside the tool, and anyone
  // could make the public endpoint answer HTTP 500 with it.
  for (const [name, args, key] of [
    ["ruche_overview", { queue: "\ud800" }, BEARER],
    ["ruche_show", { itemId: "\udfff" }, BEARER],
    ["ruche_claim_item", { itemId: "x\ud800y" }, BEARER],
    ["ruche_overview", { queue: "\ud800" }, undefined],
  ]) {
    const res = await callTool(name, args, { key });
    assert.equal(res.status, 200, name);
    const body = await res.json();
    assert.equal(body.error, undefined, name);
    assert.equal(body.result.isError, true, name);
    assert.equal(envelope(body).error.code, "bad_field", name);
  }
  assert.deepEqual(upstreamCalls(), [], "nothing was sent to the service");
});

// Everything a JSON document can hold where a tool expects something else. The endpoint is public:
// none of it may make the Worker throw or answer 5xx.
const HOSTILE = {
  null: null,
  zero: 0,
  "a whole number": 42,
  "a fraction": 1.5,
  "a negative number": -1,
  "a number too big to hold": JSON.parse("1e400"),
  true: true,
  false: false,
  "an empty string": "",
  "a dot": ".",
  "two dots": "..",
  "a space": " ",
  "half a character": "\ud800",
  "half a character inside a string": "a\udfffb",
  "a long string": "x".repeat(50000),
  "a NUL": "a\u0000b",
  "a slash": "a/b",
  "a query": "a?b=c#d",
  "a newline": "a\nb",
  "an empty list": [],
  "a list of numbers": [1, 2],
  "nested lists": [[["x"]]],
  "a list of objects": [{ a: 1 }],
  "a list of null": [null],
  "a mixed list": [null, 1, "a", {}, []],
  "an empty object": {},
  "a nested object": { a: { b: { c: [1, { d: null }] } } },
  "an object whose toString is not a function": { toString: 1 },
  "an object with no way to a primitive": { toString: null, valueOf: null },
  "an object whose valueOf is not a function": { valueOf: 1, toString: 2 },
  "a list holding such an object": [{ toString: 1 }],
  "an object with __proto__ and constructor keys": JSON.parse('{"__proto__":{"x":1},"constructor":{"prototype":1}}'),
  "an object with a length": { length: 3 },
  "an object shaped like a list": { 0: "a", length: 1 },
  "lists 500 deep": JSON.parse("[".repeat(500) + "]".repeat(500)),
};
const fits = (type, value) =>
  ({
    string: typeof value === "string",
    integer: Number.isInteger(value),
    number: typeof value === "number" && Number.isFinite(value),
    boolean: typeof value === "boolean",
    array: Array.isArray(value),
    object: value !== null && typeof value === "object" && !Array.isArray(value),
  })[type];
const FILLED = { claimId: "c1234567", itemId: "i1234567", queue: "q", taskId: "t1234567", factId: "f1234567", summary: "s", outcome: "answered", verdict: "supported", passphrase: "p" };
// POST to /mcp and read the answer; a throw out of the Worker is reported, not raised.
async function answered(send) {
  try {
    const res = await send();
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  } catch (e) {
    return { thrown: `${e?.name}: ${e?.message}` };
  }
}

test("no argument of any tool, of any JSON type or shape, makes the Worker throw or answer 5xx; a wrong type is a bad_field tool error", async () => {
  const listed = (await (await post(rpc("tools/list"), { key: BEARER })).json()).result.tools;
  assert.ok(listed.length >= 15);
  let sent = 0;
  let refused = 0;
  for (const key of [BEARER, undefined]) {
    for (const tool of listed) {
      const required = Object.fromEntries((tool.inputSchema.required ?? []).map((name) => [name, FILLED[name]]));
      for (const name of [...Object.keys(tool.inputSchema.properties), "notAnArgument"]) {
        for (const [what, written] of Object.entries(HOSTILE)) {
          const label = `${key ? "with a key" : "without a key"}, ${tool.name}: ${name} given ${what}`;
          // What arrives is what JSON carries: a number too big to hold is written as null.
          const value = JSON.parse(JSON.stringify(written));
          calls.length = 0;
          // Both eras: the older one names no tool in a header, 2026-07-28 does.
          const legacy = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool.name, arguments: { ...required, [name]: value } } };
          for (const send of [() => post(legacy, { key, headers: { "mcp-protocol-version": "2025-11-25" } }), () => callTool(tool.name, { ...required, [name]: value }, { key })]) {
            const r = await answered(send);
            sent++;
            assert.equal(r.thrown, undefined, `${label}: thrown out of the Worker: ${r.thrown}`);
            assert.equal(r.status, 200, `${label}: HTTP ${r.status} ${JSON.stringify(r.body?.error)}`);
            assert.equal(r.body.error, undefined, `${label}: JSON-RPC ${r.body.error?.code} ${r.body.error?.message}`);
            const result = envelope(r.body);
            const type = tool.inputSchema.properties[name]?.type;
            if (type && value !== null && !fits(type, value)) {
              refused++;
              assert.equal(result.error?.code, "bad_field", `${label}: ${result.error?.code ?? "sent"}`);
              assert.ok(result.error.message.startsWith(`${name} must be `), `${label}: ${result.error.message}`);
              assert.deepEqual(upstreamCalls(), [], `${label}: the service was asked`);
            }
          }
          // Without a key nothing but ruche_open reaches the service, whatever the arguments.
          if (!key && tool.name !== "ruche_open") assert.deepEqual(upstreamCalls(), [], `${label}: the service was asked`);
        }
      }
    }
  }
  assert.ok(sent > 8000 && refused > 4000, `${sent} calls, ${refused} of the wrong type`);
});

test("a value too deep to write is refused as a tool error, and a message whose own fields are the wrong shape is a 4xx or a 200", async () => {
  // Too deep for JSON.stringify to follow, so each body is written by hand; the headers come from
  // a message of the same shape.
  const deep = "[".repeat(50000) + "]".repeat(50000);
  assert.ok(deep.length + 400 < MAX_BODY);
  const raw = (name, args) => `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${name}","arguments":${args},"_meta":${JSON.stringify(modernMeta)}}}`;
  // name, arguments, then the refusal without a key. A list where a list belongs is only found too
  // deep when the body is written, which a call without a key never gets to.
  for (const [name, args, keyless] of [
    ["ruche_submit", `{"claimId":"c1","summary":"s","outcome":"answered","evidence":${deep}}`, "not_configured"],
    ["ruche_next", `{"kinds":${deep}}`, "not_configured"],
    ["ruche_next", `{"tags":[${deep}]}`, "not_configured"],
    ["ruche_overview", `{"queue":${deep}}`, "bad_field"],
    ["ruche_heartbeat", `{"claimId":${deep}}`, "bad_field"],
    // 1e400 is JSON, and no number a program can hold.
    ["ruche_next", `{"leaseMinutes":1e400}`, "bad_field"],
    ["ruche_events", `{"queue":"demo","after":1e400}`, "bad_field"],
  ]) {
    for (const key of [BEARER, undefined]) {
      calls.length = 0;
      const r = await answered(() => post(rpc("tools/call", { name, arguments: {} }), { key, raw: raw(name, args) }));
      const label = `${name} ${args.slice(0, 30)}, ${key ? "with a key" : "without a key"}`;
      assert.equal(r.thrown, undefined, `${label}: ${r.thrown}`);
      assert.equal(r.status, 200, `${label}: HTTP ${r.status} ${JSON.stringify(r.body?.error)}`);
      assert.equal(r.body.result.isError, true, label);
      assert.equal(envelope(r.body).error.code, key ? "bad_field" : keyless, label);
      assert.deepEqual(upstreamCalls(), [], `${label}: the service was asked`);
    }
  }

  const odd = { toString: 1 };
  const modernCall = { "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "ruche_open" };
  const legacy = { "mcp-protocol-version": "2025-11-25" };
  const shapes = [
    ["the body's version an object", { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { [META.protocolVersion]: odd } } }, legacy, 400],
    ["the body's version a number", { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { [META.protocolVersion]: 5 } } }, legacy, 400],
    ["2026-07-28, name an object", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: odd, arguments: {}, _meta: modernMeta } }, modernCall, 400],
    ["2026-07-28, name null", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: null, arguments: {}, _meta: modernMeta } }, modernCall, 400],
    ["2026-07-28, name a list", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: ["ruche_open"], arguments: {}, _meta: modernMeta } }, modernCall, 400],
    ["2025-11-25, name an object", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: odd, arguments: {} } }, legacy, 200],
    ["2025-11-25, name a list", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: ["ruche_open"], arguments: {} } }, legacy, 200],
    ["2025-11-25, arguments a list", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ruche_open", arguments: [] } }, legacy, 200],
    ["initialize, version and client name objects", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: odd, clientInfo: { name: odd } } }, {}, 200],
    ["params a string", { jsonrpc: "2.0", id: 1, method: "tools/call", params: "x" }, legacy, 200],
    ["params a list", { jsonrpc: "2.0", id: 1, method: "tools/call", params: [1] }, legacy, 200],
    ["id an object", { jsonrpc: "2.0", id: odd, method: "tools/list" }, legacy, 400],
    ["method an object", { jsonrpc: "2.0", id: 1, method: odd }, legacy, 400],
  ];
  for (const [what, message, headers, status] of shapes) {
    for (const key of [BEARER, undefined]) {
      const r = await answered(() => post({ method: "x" }, { key, headers, raw: JSON.stringify(message) }));
      assert.equal(r.thrown, undefined, `${what}: thrown out of the Worker: ${r.thrown}`);
      assert.equal(r.status, status, `${what}: ${JSON.stringify(r.body)}`);
    }
  }
  // A deep name, or a deep version in the body, written by hand for the same reason.
  for (const [what, body, headers] of [
    ["2025-11-25, name a deep list", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":${deep},"arguments":{}}}`, legacy],
    ["2026-07-28, name a deep list", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":${deep},"arguments":{},"_meta":${JSON.stringify(modernMeta)}}}`, modernCall],
    ["the body's version a deep list", `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"${META.protocolVersion}":${deep}}}}`, legacy],
  ]) {
    const r = await answered(() => post({ method: "x" }, { headers, raw: body }));
    assert.equal(r.thrown, undefined, `${what}: thrown out of the Worker: ${r.thrown}`);
    assert.ok(r.status === 200 || r.status === 400, `${what}: HTTP ${r.status}`);
    assert.ok(JSON.stringify(r.body).length < 2000, `${what}: the answer repeats the value`);
  }
  // What a mismatch says about a value that is not a string: its JSON, cut short.
  const said = await answered(() => post({ method: "x" }, { headers: modernCall, raw: JSON.stringify(shapes[2][1]) }));
  assert.equal(said.body.error.message, `Header mismatch: Mcp-Name header value 'ruche_open' does not match body value '{"toString":1}'`);
  assert.deepEqual(upstreamCalls(), []);
});

test("the harness is the calling client's name, and nothing about one request reaches the next", async () => {
  await callTool("ruche_submit", { claimId: "c1", outcome: "answered", summary: "s", model: "m-1" }, { key: BEARER });
  assert.equal(upstreamCalls()[0].body.agent.harness, "edge-test");
  // The older shape has no client name on a later request, and the edge keeps no session.
  calls = [];
  await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "someone-else", version: "1" } } });
  await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ruche_submit", arguments: { claimId: "c1", outcome: "answered", summary: "s", model: "m-1" } } }, { key: BEARER, headers: { "mcp-protocol-version": "2025-11-25" } });
  assert.equal(upstreamCalls()[0].body.agent.harness, "mcp");
});

test("the edge writes no log line and its source names no console", async () => {
  const seen = [];
  const original = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    original[level] = console[level];
    console[level] = (...args) => seen.push(args.join(" "));
  }
  try {
    await callTool("ruche_me", {}, { key: BEARER });
    await callTool("ruche_me", {}, { key: BEARER, headers: { "mcp-name": "other" } });
    await get("/v1/me", { headers: { authorization: BEARER } });
    env.MCP_LIMITER = limiter(false);
    await callTool("ruche_me", {}, { key: BEARER });
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(seen, []);
  for (const name of ["index.js", "mcp.js"]) {
    const source = readFileSync(fileURLToPath(new URL(`../edge/src/${name}`, import.meta.url)), "utf8");
    assert.doesNotMatch(source, /console\./, name);
    assert.doesNotMatch(source, /\u2014/, `${name}: no em dash`);
    assert.doesNotMatch(source, /from "node:|require\(/, `${name}: nothing from node`);
  }
});

test("wrangler.jsonc declares every binding the Worker uses, and no longer claims there is no secret", () => {
  const text = readFileSync(fileURLToPath(new URL("../edge/wrangler.jsonc", import.meta.url)), "utf8");
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  const limits = Object.fromEntries(config.ratelimits.map((r) => [r.name, r]));
  assert.deepEqual(Object.keys(limits).sort(), ["LIMITER", "MCP_LIMITER", "REGISTER_LIMITER"]);
  assert.equal(new Set(config.ratelimits.map((r) => r.namespace_id)).size, 3, "each limiter counts in its own namespace");
  for (const r of config.ratelimits) {
    assert.equal(typeof r.namespace_id, "string");
    assert.ok([10, 60].includes(r.simple.period), r.name);
  }
  // The number a 429 names is the number the binding enforces.
  assert.equal(config.vars.MCP_PER_MINUTE, String(limits.MCP_LIMITER.simple.limit));
  assert.equal(config.vars.LIMIT_PER_MINUTE, String(limits.LIMITER.simple.limit));
  assert.equal(config.vars.REGISTER_PER_MINUTE, String(limits.REGISTER_LIMITER.simple.limit));
  const source = ["index.js", "mcp.js"].map((n) => readFileSync(fileURLToPath(new URL(`../edge/src/${n}`, import.meta.url)), "utf8")).join("\n");
  for (const name of new Set([...source.matchAll(/\benv\.([A-Z][A-Z_]+)/g)].map((m) => m[1]))) {
    const optional = ["EDGE_SECRET", "FEATURES_TTL_SECONDS"].includes(name);
    assert.ok(optional || name in config.vars || name in limits, `env.${name} is not in wrangler.jsonc`);
  }
  assert.doesNotMatch(text, /No secrets/i);
  assert.match(text, /secret put EDGE_SECRET/);
  assert.doesNotMatch(text, /\u2014/);
  assert.ok(!("EDGE_SECRET" in config.vars), "the secret is never written in the file");
});

// What the edge deploy needs that the file cannot check by itself, said in the release runbook:
// a wrangler new enough for rate limit bindings (the version the file names), and a namespace_id
// for MCP_LIMITER that no other Worker in the Cloudflare account uses, since two bindings on one
// namespace_id count together, whichever Worker they belong to.
test("the runbook's edge deploy names the wrangler the bindings need and the MCP limiter's namespace", () => {
  const text = readFileSync(fileURLToPath(new URL("../edge/wrangler.jsonc", import.meta.url)), "utf8");
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  const wrangler = /bindings need wrangler (\d+\.\d+) or\b/.exec(text)?.[1];
  assert.ok(wrangler, "edge/wrangler.jsonc names the wrangler its rate limit bindings need");
  const launch = readFileSync(fileURLToPath(new URL("../docs/LAUNCH.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
  assert.ok(launch.includes(`wrangler ${wrangler} or newer`), `docs/LAUNCH.md does not say the edge needs wrangler ${wrangler} or newer`);
  const mcp = config.ratelimits.find((r) => r.name === "MCP_LIMITER");
  assert.ok(launch.includes(`\`MCP_LIMITER\` binding counts in \`namespace_id\` \`${mcp.namespace_id}\``), `docs/LAUNCH.md does not name MCP_LIMITER's namespace_id ${mcp.namespace_id}`);
  assert.match(launch, /must not already be used by another Worker in the Cloudflare account/);
});
