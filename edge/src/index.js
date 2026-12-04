// ruche-api: the public edge in front of the Ruche service.
// Proxies /v1/* to the Convex HTTP API with a per-IP rate limit. It holds no secrets,
// passes Authorization through untouched and never logs it. Anything outside /v1/ is 404.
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
    return fetch(new Request(upstream, request));
  },
};
