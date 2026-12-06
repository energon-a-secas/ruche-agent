// ruche-api: the public edge in front of the Ruche service.
// Proxies /v1/* to the Convex HTTP API with a per-IP rate limit. It passes Authorization through
// untouched and never logs it. Anything outside /v1/ is 404. Its one secret, EDGE_SECRET (set with
// `wrangler secret put EDGE_SECRET`, the same value as the service's RUCHE_EDGE_SECRET), vouches
// for the caller's address on registration, so the service can limit registrations per address
// and refuse callers that skip this edge.
const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*", ...extra },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) {
      return json(404, { ok: false, error: { code: "not_a_route", message: "The Ruche API lives under /v1/; GET /v1/skill.md describes it" } });
    }
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { success } = await env.LIMITER.limit({ key: ip });
    if (!success) {
      return json(429, { ok: false, error: { code: "rate_limited", message: `Too many requests from this address; at most ${env.LIMIT_PER_MINUTE} a minute` } }, { "retry-after": "60" });
    }
    // Self-registration mints keys, so it gets a much tighter limit of its own. The service also
    // caps registrations for everyone per hour, which covers callers that skip this edge.
    if (url.pathname === "/v1/agents/register" || url.pathname === "/v1/owners/register") {
      const reg = await env.REGISTER_LIMITER.limit({ key: ip });
      if (!reg.success) {
        return json(429, { ok: false, error: { code: "rate_limited", message: `Registration is limited to ${env.REGISTER_PER_MINUTE} a minute per address` } }, { "retry-after": "60" });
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
