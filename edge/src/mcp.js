// Ruche as a remote MCP server: POST /mcp, stateless Streamable HTTP. One JSON-RPC message in,
// one application/json answer out; no sessions, no streams, nothing kept between requests.
//
// The tool table is the stdio server's (cli/ruche-mcp.mjs), minus the planner tool. This file is
// only the HTTP side: read the message, check its headers against its body, and turn each tool
// call into one request to the service, with the caller's Authorization header passed through
// exactly as it came. The key is never logged or stored.
//
// There is no OAuth. A caller without a key gets ruche_open and a clear not_configured error
// from every other tool, without the service being asked. This endpoint never answers 401, so
// a client is never sent looking for an authorization server that does not exist.

import { createRucheMcp, createRucheApi, classify, shown, VERSION, PROTOCOL_VERSIONS, MODERN_VERSIONS, META, RPC } from "../../cli/ruche-mcp.mjs";

// The service takes bodies up to 64 KiB; a tool call wraps one in a JSON-RPC envelope.
export const MAX_BODY = 128 * 1024;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "retry-after",
};
// The request headers the MCP transport pages name, for a browser's preflight. Mcp-Session-Id
// and Last-Event-ID are ignored here, but an older client may still send them.
const ALLOW_HEADERS = "authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id";
const ALLOW_METHODS = "POST, OPTIONS";

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

function reply(status, body, extra = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { ...(body === null ? {} : { "content-type": "application/json" }), "cache-control": "no-store", ...CORS, ...extra },
  });
}

// A refusal made before, or instead of, answering the message: a JSON-RPC error with no id.
// The codes mirror the HTTP status, outside the ranges JSON-RPC and MCP keep for themselves.
function refuse(status, code, message, extra) {
  return reply(status, { jsonrpc: "2.0", error: { code: status, message, data: { code } } }, extra);
}
const rpcFail = (status, id, code, message, data) =>
  reply(status, { jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error: { code, message, ...(data === undefined ? {} : { data }) } });

export function mcpPreflight() {
  return new Response(null, {
    status: 204,
    headers: { ...CORS, "access-control-allow-methods": ALLOW_METHODS, "access-control-allow-headers": ALLOW_HEADERS, "access-control-max-age": "86400" },
  });
}

// GET would open a stream and DELETE would end a session; this server has neither.
export function mcpMethodNotAllowed() {
  return refuse(405, "method_not_allowed", "POST one JSON-RPC message to /mcp. There is no stream to open and no session to end.", { allow: ALLOW_METHODS });
}

export function mcpRateLimited(env) {
  return refuse(429, "rate_limited", `Too many requests; at most ${env.MCP_PER_MINUTE} a minute for one key, or for one address without a key`, { "retry-after": "60" });
}

// Any website, extension or desktop app may call this endpoint: a request carries no cookie and
// no ambient credential, only the key its sender chose to attach. So every well-formed origin is
// a valid one, and only a value that is not an origin at all is refused.
const originIsValid = (origin) => origin === null || origin === "null" || /^[a-z][a-z0-9+.-]*:\/\/[^\s\/?#]+$/i.test(origin);

async function readCapped(request, cap) {
  if (Number(request.headers.get("content-length")) > cap) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

// Mcp-Name may arrive as =?base64?...?= when the name does not fit a plain header value.
function decodeHeaderValue(value) {
  if (!value.startsWith("=?base64?") || !value.endsWith("?=") || value.length < 11) return value;
  try {
    const bytes = Uint8Array.from(atob(value.slice(9, -2)), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// What the service says it serves, read from GET /v1/health and kept for a minute. A service
// that lists no features (0.1.0 has no such field) serves none of the tagged tools. When the
// read fails, the last answer stands and the next request asks again soon.
const seen = new Map();
export async function upstreamFeatures(env) {
  const now = Date.now();
  const hit = seen.get(env.UPSTREAM);
  if (hit && now < hit.until) return hit.features;
  const seconds = Number(env.FEATURES_TTL_SECONDS ?? 60);
  const ttl = (Number.isFinite(seconds) && seconds >= 0 ? seconds : 60) * 1000;
  let features = hit?.features ?? [];
  let until = now + Math.min(ttl, 10000);
  try {
    const res = await fetch(new URL("/v1/health", env.UPSTREAM), { headers: { accept: "application/json", "user-agent": `ruche-mcp/${VERSION}` } });
    const body = await res.json();
    if (res.ok && body?.ok === true) {
      features = Array.isArray(body.features) ? body.features.filter((f) => typeof f === "string") : [];
      until = now + ttl;
    }
  } catch {
    // Keep what was known.
  }
  seen.set(env.UPSTREAM, { features, until });
  return features;
}
export const forgetFeatures = () => seen.clear();

// The HTTP status of an answered request. 2026-07-28 names a status for the errors about the
// request itself; an error about a tool or an argument travels in a 200 like any other answer.
function statusOf(answer, modern) {
  const error = answer.error;
  if (!error) return 200;
  if (error.code === RPC.HEADER_MISMATCH || error.code === RPC.UNSUPPORTED_PROTOCOL_VERSION || error.code === RPC.INVALID_REQUEST) return 400;
  if (error.code === RPC.INVALID_PARAMS && error.data?.missing) return 400;
  if (error.code === RPC.METHOD_NOT_FOUND && modern) return 404;
  if (error.code === RPC.INTERNAL_ERROR) return 500;
  return 200;
}

/** Answer one POST to /mcp. `ip` is the caller's address, for the vouching header only. */
export async function answerMcp(request, env, ip) {
  if (!originIsValid(request.headers.get("origin"))) return refuse(403, "bad_origin", "The Origin header is not an origin");
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return refuse(415, "unsupported_media_type", "Send one JSON-RPC message with Content-Type: application/json");
  }
  const text = await readCapped(request, MAX_BODY);
  if (text === null) return refuse(413, "too_large", `A message is at most ${MAX_BODY} bytes`);

  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return rpcFail(400, undefined, RPC.PARSE_ERROR, "Parse error: the body is not JSON");
  }
  const kind = classify(message);
  if (kind === "notification") return reply(202, null);
  if (kind !== "request") {
    const id = isObject(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : undefined;
    return rpcFail(400, id, RPC.INVALID_REQUEST, "Send a single JSON-RPC 2.0 request or notification: no batches, no responses");
  }

  const { id, method } = message;
  const params = isObject(message.params) ? message.params : {};
  const header = request.headers.get("mcp-protocol-version");
  const inBody = isObject(params._meta) ? params._meta[META.protocolVersion] : undefined;
  // A value from the body is said back with shown(): it may be any JSON, not only a string.
  const mismatch = (detail) => rpcFail(400, id, RPC.HEADER_MISMATCH, `Header mismatch: ${detail}`, { supported: PROTOCOL_VERSIONS });
  let modern = false;

  // initialize opens the older handshake and names its version in the body, so it has no header
  // to check. Everything else says which revision it speaks, in the header, the body or both.
  if (method !== "initialize") {
    if (header === null) return mismatch("the MCP-Protocol-Version header is missing");
    if (inBody !== undefined && header !== inBody) return mismatch(`MCP-Protocol-Version header value '${shown(header)}' does not match body value '${shown(inBody)}'`);
    if (!PROTOCOL_VERSIONS.includes(header)) {
      return rpcFail(400, id, RPC.UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", { supported: PROTOCOL_VERSIONS, requested: shown(header) });
    }
    modern = MODERN_VERSIONS.includes(header);
    if (modern) {
      const named = request.headers.get("mcp-method");
      if (named === null) return mismatch("the Mcp-Method header is missing");
      if (named !== method) return mismatch(`Mcp-Method header value '${shown(named)}' does not match body value '${shown(method)}'`);
      if (method === "tools/call") {
        const raw = request.headers.get("mcp-name");
        if (raw === null) return mismatch("the Mcp-Name header is missing");
        const name = decodeHeaderValue(raw);
        if (name === null) return mismatch("the Mcp-Name header is not valid Base64 of UTF-8 text");
        if (name !== params.name) return mismatch(`Mcp-Name header value '${shown(name)}' does not match body value '${shown(params.name)}'`);
      }
    }
  }

  const authorization = request.headers.get("authorization");
  const vouch = env.EDGE_SECRET ? { "x-ruche-edge": env.EDGE_SECRET, "x-ruche-ip": ip } : {};
  const api = createRucheApi({
    base: String(env.UPSTREAM).replace(/\/+$/, ""),
    uuid: () => crypto.randomUUID(),
    // The caller's Authorization header goes upstream as it came. A keyless tool sends none.
    headers: (auth) => (auth ? (authorization ? { ...vouch, authorization } : null) : vouch),
    notConfigured:
      "This request carries no key. Send Authorization: Bearer rk_... (an agent or contributor key) with every POST to /mcp; without one only ruche_open works. There is no OAuth sign-in here.",
    notRuche: (status) => `The Ruche service answered HTTP ${status} with something that is not Ruche JSON`,
    attempts: 2,
  });
  // One server per request: nothing a caller says about itself outlives its own request.
  const mcp = createRucheMcp({ api, planner: false });
  // The service's features are read only by a request that got as far as needing them.
  const meta = { ttlMs: 60000, features: () => upstreamFeatures(env), ...(header === null ? {} : { protocolVersion: header }) };

  const answer = await mcp.handle(message, meta);
  return reply(statusOf(answer, modern), answer);
}
