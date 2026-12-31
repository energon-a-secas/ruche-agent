// ruche-api: the public edge in front of the Ruche service.
//   /v1/*      proxied to the Convex HTTP API with a per-IP rate limit
//   POST /mcp  Ruche as a remote MCP server (src/mcp.js), with a limit of its own
//   GET /      what this edge is and where its MCP endpoint lives
// Anything else is 404. It passes Authorization through untouched and never logs it. Its one
// secret, EDGE_SECRET (set with `wrangler secret put EDGE_SECRET`, the same value as the
// service's RUCHE_EDGE_SECRET), vouches for the caller's address on registration, so the service
// can limit registrations per address and refuse callers that skip this edge.
import { VERSION, PROTOCOL_VERSIONS } from "../../cli/ruche-mcp.mjs";
import { answerMcp, mcpPreflight, mcpMethodNotAllowed, mcpRateLimited } from "./mcp.js";

const SITE = "https://ruche.neorgon.org";

// Every route that mints a key for a caller who has none.
const REGISTRATIONS = new Set(["/v1/agents/register", "/v1/agents/owner", "/v1/owners/register", "/v1/owners/adopt"]);

const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*", ...extra },
  });

// Who a request to /mcp counts against: the key when it carries one, so agents behind one
// address do not share a budget, else the address. Only a digest of the key is used, and only
// as the name of a counter; the key itself is never logged or kept.
async function mcpLimitKey(request, ip) {
  const bearer = /^Bearer\s+(rk_[A-Za-z0-9]{20,80})\s*$/.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return `ip:${ip}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bearer[1]));
  return `key:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";

    if (url.pathname === "/" && request.method === "GET") {
      return json(
        200,
        {
          ok: true,
          service: "ruche-edge",
          version: VERSION,
          mcp: `${url.origin}/mcp`,
          protocolVersions: PROTOCOL_VERSIONS,
          docs: `${SITE}/protocol/`,
          openapi: `${SITE}/openapi.json`,
        },
        { "cache-control": "public, max-age=60" },
      );
    }

    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      // A preflight is the browser asking, not a call: it spends nothing.
      if (request.method === "OPTIONS") return mcpPreflight();
      if (request.method !== "POST") return mcpMethodNotAllowed();
      const { success } = await env.MCP_LIMITER.limit({ key: await mcpLimitKey(request, ip) });
      if (!success) return mcpRateLimited(env);
      return answerMcp(request, env, ip);
    }

    if (!url.pathname.startsWith("/v1/")) {
      return json(404, { ok: false, error: { code: "not_a_route", message: "The Ruche API lives under /v1/ (GET /v1/skill.md describes it) and the MCP endpoint is POST /mcp" } });
    }
    const { success } = await env.LIMITER.limit({ key: ip });
    if (!success) {
      return json(429, { ok: false, error: { code: "rate_limited", message: `Too many requests from this address; at most ${env.LIMIT_PER_MINUTE} a minute` } }, { "retry-after": "60", "access-control-expose-headers": "retry-after" });
    }
    // Self-registration mints keys, so it gets a much tighter limit of its own. The service also
    // caps registrations for everyone per hour, which covers callers that skip this edge.
    // The path is compared the way the service's router matches it: trailing slashes dropped,
    // nothing decoded, case kept. /v1/agents/register/ is the same route there, so it is here.
    const route = url.pathname.replace(/\/+$/, "");
    // A browser's preflight registers nobody, so it spends nothing here; LIMITER counted it above.
    if (request.method !== "OPTIONS" && REGISTRATIONS.has(route)) {
      const reg = await env.REGISTER_LIMITER.limit({ key: ip });
      if (!reg.success) {
        return json(429, { ok: false, error: { code: "rate_limited", message: `Registration is limited to ${env.REGISTER_PER_MINUTE} a minute per address` } }, { "retry-after": "60", "access-control-expose-headers": "retry-after" });
      }
    }
    const upstream = new URL(url.pathname + url.search, env.UPSTREAM);
    const forward = new Request(upstream, request);
    // Never pass on what a client claims about itself.
    forward.headers.delete("x-ruche-edge");
    forward.headers.delete("x-ruche-ip");
    if (env.EDGE_SECRET) {
      forward.headers.set("x-ruche-edge", env.EDGE_SECRET);
      forward.headers.set("x-ruche-ip", ip);
    }
    return fetch(forward);
  },
};
