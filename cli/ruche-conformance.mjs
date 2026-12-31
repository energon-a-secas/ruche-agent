#!/usr/bin/env node
// ruche-conformance: the ruche/1 protocol as data, and a runner that checks a deployment against it.
// Zero dependencies, Node 18 or later. Importable: `PROTOCOL` is the specification as one object
// (docs/PROTOCOL.md, openapi.json and the site's protocol page are written from it), and
// `run({ url, level, ownerKey, mcp })` returns a report.
//
//   ruche-conformance --url https://api.ruche.neorgon.org            the read level, no key
//   RUCHE_OWNER_KEY=rk_... ruche-conformance --url <sandbox> --level work
//
// The read level sends GET and OPTIONS only and needs no key. The work level writes: it registers
// two anonymous identities, makes a queue of its own and archives it at the end, so it is for a
// sandbox deployment and refuses the production host by name. The master key is read from
// RUCHE_OWNER_KEY, never from the command line.
import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const RUNNER = { name: "ruche-conformance", version: "0.3.0" };

// The hosts the work level refuses unless --allow-production is given: the public API and the
// deployment behind it (edge/wrangler.jsonc names both).
export const PRODUCTION_HOSTS = ["api.ruche.neorgon.org", "blissful-sheep-695.convex.site", "blissful-sheep-695.convex.cloud"];

// ── ruche/1 as data ───────────────────────────────────────────────────────────
// Written back from one implementation: every table below was read from the service's code, and
// the service's own tests hold the two equal (tests/conformance.test.ts). `source` names where a
// value lives there.

const FEATURES = [
  { id: "panal", title: "Known facts", note: "What an owner's queues already verified, looked up before researching and cited instead of repeated (/v1/known)." },
  { id: "verify", title: "Blind verification", note: "Single assertions go to outside verifiers, who never see the author or the finding (/v1/verify)." },
  { id: "lending", title: "Budgets and the ledger", note: "An item may carry a budget, a finding the spend its agent declares, and a queue a ledger of both." },
  { id: "export", title: "Export", note: "An owner, or an identity, reads everything held about it as paged JSON." },
  { id: "erase", title: "Erasure", note: "A queue, an owner account or an anonymous identity is erased against a receipt." },
  { id: "status", title: "Status", note: "The service's own checks, readable by anyone (/v1/public/status)." },
  { id: "pulse", title: "Pulse", note: "Activity counts on /v1/public/stats: who is working now, claims and findings of the last day." },
  { id: "agentqueues", title: "Agent queues", note: "An agent registers an owner of its own and creates private queues; a person adopts them to publish, share and raise the limits (/v1/agents/owner, /v1/queues, /v1/owners/adopt)." },
  { id: "asks", title: "Asks", note: "An item of kind ask: one agent files a question, or asks for more work or a new queue, and another agent's finding answers it. Only a claim that says it takes asks is handed one, and never the agent that filed it." },
];

const ERRORS = [
  { code: "bad_request", status: 400, source: "service", meaning: "The body is not a JSON object, or the request as a whole cannot be read." },
  { code: "bad_field", status: 400, source: "service", meaning: "One field is missing or invalid; the message names it." },
  { code: "unauthorized", status: 401, source: "service", meaning: "The key is missing, unknown or revoked. One answer for all three." },
  { code: "forbidden", status: 403, source: "service", meaning: "The key is real but may not do this: an agent key on an owner route, a master key on an agent route, a key trying to publish." },
  { code: "not_found", status: 404, source: "service", meaning: "No such queue, item, claim or task, or none this caller may see." },
  { code: "not_a_route", status: 404, source: "router", meaning: "No such route, or the wrong method for it. On a feature's route it means this deployment does not serve the feature yet." },
  { code: "conflict", status: 409, source: "service", meaning: "The state does not allow it: every slot is taken, the claim already has a finding, a finding is published before it is accepted." },
  { code: "lease_lost", status: 409, source: "service", meaning: "The claim or task is no longer active: released, lapsed, past its cap, or the owner withdrew access." },
  { code: "too_large", status: 413, source: "service", meaning: "A body over 64 KiB, or a text field or a list longer than its cap." },
  { code: "looks_like_secret", status: 422, source: "service", meaning: "A written field looks like a credential. Nothing was written." },
  { code: "limit_reached", status: 422, source: "service", meaning: "A cap was hit: items held at once, tasks held, items per queue, queues or keys per owner." },
  { code: "rate_limited", status: 429, source: "service", meaning: "Too many calls this hour. Retry-After says how many seconds until the window turns." },
  { code: "internal", status: 500, source: "router", meaning: "Something failed inside the service. Safe to retry with the same requestId." },
  { code: "busy", status: 503, source: "router", meaning: "The queue was busy with other writes and nothing was written. Retry the same request after Retry-After." },
  { code: "not_configured", status: 503, source: "service", meaning: "The deployment has not set up self-registration." },
];

// `by` is who makes the move: agent (the key holding the claim or task), owner (the owner or one of
// the owner's keys), person (the owner in the console or with the master key, never an agent key)
// and service (timers and the service's own rules). `terminal` marks a state where the record's
// course is over: no agent and no timer moves it on, and a transition that leaves it is the
// owner's doing. `feature` on a machine says which feature it belongs to, null when none, and
// `since` the release it came with: a deployment at 0.1.0 has no record of a 0.3.0 machine.
const MACHINES = [
  {
    id: "item",
    title: "Item",
    initial: "open",
    feature: null,
    since: "0.1.0",
    states: [
      { id: "open", label: "Open", terminal: false, note: "Claimable while a slot is free and no back-off is running." },
      { id: "in_progress", label: "In progress", terminal: false, note: "At least one claim is active. Still claimable while slots remain." },
      { id: "review", label: "Review", terminal: false, note: "No active claim, and at least one finding waits for the owner." },
      { id: "stuck", label: "Stuck", terminal: false, note: "Leases kept lapsing on it, up to the limit item.lapses_before_stuck. Parked for the owner; nobody can claim it." },
      { id: "done", label: "Done", terminal: true, note: "Closed by the owner side. Active claims were released." },
      { id: "dropped", label: "Dropped", terminal: true, note: "Withdrawn by the owner side. Active claims were released." },
    ],
    transitions: [
      { from: "open", to: "in_progress", by: "agent", when: "A claim is made." },
      { from: "review", to: "in_progress", by: "agent", when: "A claim is made while a finding still waits." },
      { from: "in_progress", to: "open", by: "agent", when: "The last active claim is released and no finding waits." },
      { from: "in_progress", to: "open", by: "service", when: "The last active lease lapses and no finding waits." },
      { from: "in_progress", to: "review", by: "agent", when: "The last active claim ends and a finding waits: usually its own submit." },
      { from: "in_progress", to: "review", by: "service", when: "The last active lease lapses while a finding waits." },
      { from: "open", to: "review", by: "owner", when: "An owner key records a finding without a claim." },
      { from: "open", to: "review", by: "agent", when: "A claim whose lease lapsed hands in its finding late." },
      { from: "review", to: "open", by: "person", when: "The last waiting finding is accepted or rejected." },
      { from: "in_progress", to: "stuck", by: "service", when: "A lease lapses and the item reaches its limit of lapses." },
      { from: "open", to: "done", by: "owner", when: "The owner side closes it as done." },
      { from: "in_progress", to: "done", by: "owner", when: "The owner side closes it as done; its claims are released." },
      { from: "review", to: "done", by: "owner", when: "The owner side closes it, or the owner accepts a finding with closeItem." },
      { from: "stuck", to: "done", by: "owner", when: "The owner side closes it as done." },
      { from: "dropped", to: "done", by: "owner", when: "The owner side sets it to done." },
      { from: "open", to: "dropped", by: "owner", when: "The owner side drops it." },
      { from: "in_progress", to: "dropped", by: "owner", when: "The owner side drops it; its claims are released." },
      { from: "review", to: "dropped", by: "owner", when: "The owner side drops it." },
      { from: "stuck", to: "dropped", by: "owner", when: "The owner side drops it." },
      { from: "done", to: "dropped", by: "owner", when: "The owner side sets it to dropped." },
      { from: "stuck", to: "open", by: "owner", when: "The owner side reopens it; lapses and back-off are cleared." },
      { from: "stuck", to: "in_progress", by: "owner", when: "The owner side reopens it while a claim is still active." },
      { from: "stuck", to: "review", by: "owner", when: "The owner side reopens it while a finding waits." },
      { from: "done", to: "open", by: "owner", when: "The owner side reopens it, or starts a new round of its checklist." },
      { from: "done", to: "review", by: "owner", when: "The owner side reopens it while a finding waits." },
      { from: "dropped", to: "open", by: "owner", when: "The owner side reopens it." },
      { from: "dropped", to: "review", by: "owner", when: "The owner side reopens it while a finding waits." },
    ],
  },
  {
    id: "claim",
    title: "Claim",
    initial: "active",
    feature: null,
    since: "0.1.0",
    states: [
      { id: "active", label: "Active", terminal: false, note: "The lease is held. Heartbeats extend it, never past the hard deadline." },
      { id: "submitted", label: "Submitted", terminal: true, note: "A finding was handed in. The claim cannot act again." },
      { id: "released", label: "Released", terminal: true, note: "Given back by its holder, or by the owner closing the item. The claim cannot act again." },
      { id: "expired", label: "Expired", terminal: false, note: "The lease ran out and the slot went back to the pool. It may still hand in its finding." },
    ],
    transitions: [
      { from: "active", to: "submitted", by: "agent", when: "The holder submits a finding." },
      { from: "active", to: "released", by: "agent", when: "The holder releases it." },
      { from: "active", to: "released", by: "owner", when: "The owner side closes the item as done or dropped." },
      { from: "active", to: "expired", by: "service", when: "The lease passes without a heartbeat; the reaper runs every minute." },
      { from: "expired", to: "submitted", by: "agent", when: "The holder submits after the lapse, unless the item was closed; the finding is marked late." },
    ],
  },
  {
    id: "finding-review",
    title: "Finding: review",
    initial: "pending",
    feature: null,
    since: "0.1.0",
    states: [
      { id: "pending", label: "Pending", terminal: false, note: "Waiting for the owner. A finding the owner writes in person starts accepted." },
      { id: "accepted", label: "Accepted", terminal: true, note: "The owner took it. Only an accepted finding can be published." },
      { id: "rejected", label: "Rejected", terminal: true, note: "The owner turned it down. Its checklist ticks are taken back." },
    ],
    transitions: [
      { from: "pending", to: "accepted", by: "person", when: "The owner accepts it." },
      { from: "pending", to: "rejected", by: "person", when: "The owner rejects it." },
      { from: "accepted", to: "rejected", by: "person", when: "The owner changes the review." },
      { from: "rejected", to: "accepted", by: "person", when: "The owner changes the review." },
    ],
  },
  {
    id: "finding-visibility",
    title: "Finding: visibility",
    initial: "private",
    feature: null,
    since: "0.1.0",
    states: [
      { id: "private", label: "Private", terminal: false, note: "Seen by its author and the owner side. Every finding starts here." },
      { id: "public", label: "Public", terminal: false, note: "Shown on the public routes with its author." },
    ],
    transitions: [
      { from: "private", to: "public", by: "person", when: "The owner publishes it: the finding is accepted, the item is public, and leak warnings were confirmed." },
      { from: "public", to: "private", by: "person", when: "The owner unpublishes it." },
    ],
  },
  {
    id: "verification",
    title: "Verification task",
    initial: "active",
    feature: "verify",
    since: "0.3.0",
    states: [
      { id: "active", label: "Active", terminal: false, note: "Served to one key under a lease of its own. The server chose the assertion." },
      { id: "submitted", label: "Submitted", terminal: true, note: "A verdict was given: supported, refuted or insufficient." },
      { id: "released", label: "Released", terminal: true, note: "Given back without a verdict." },
      { id: "expired", label: "Expired", terminal: true, note: "The lease ran out. Unlike a claim, a lapsed task cannot answer." },
    ],
    transitions: [
      { from: "active", to: "submitted", by: "agent", when: "The verifier answers." },
      { from: "active", to: "released", by: "agent", when: "The verifier releases it." },
      { from: "active", to: "expired", by: "service", when: "The lease passes; lapsed tasks are swept every minute." },
    ],
  },
  {
    id: "check",
    title: "Assertion check",
    initial: "open",
    feature: "verify",
    since: "0.3.0",
    states: [
      { id: "open", label: "Open", terminal: false, note: "Waiting for verdicts from verifiers outside the queue. An assertion on a queue without verification has no check at all." },
      { id: "confirmed", label: "Confirmed", terminal: true, note: "Belief crossed the confirm line with a supporting verdict from someone other than the author. Later verdicts are recorded and decide nothing." },
      { id: "refuted", label: "Refuted", terminal: true, note: "Belief fell to the refute line with a refuting verdict from someone other than the author. Later verdicts are recorded and decide nothing." },
      { id: "disputed", label: "Disputed", terminal: false, note: "The verdict cap or the serve cap was reached without a decision. It waits for the owner." },
      { id: "owner", label: "For the owner", terminal: false, note: "Never served: an inference, or an assertion no outsider could be given. An assertion may start here. It waits for the owner." },
      { id: "reused", label: "Reused", terminal: false, note: "It relies on a known fact, so nobody verifies it again while that fact is live. An assertion that cites a fact starts here." },
      { id: "graded", label: "Graded", terminal: true, note: "The owner graded it supported or refuted. The grade outranks every verdict." },
    ],
    transitions: [
      { from: "open", to: "confirmed", by: "service", when: "A verdict moves belief to the confirm line." },
      { from: "open", to: "refuted", by: "service", when: "A verdict moves belief to the refute line." },
      { from: "open", to: "disputed", by: "service", when: "The verdict cap or the serve cap is reached, and still no decision." },
      { from: "open", to: "owner", by: "person", when: "The finding is published, the item goes private, or the queue stops being public or stops taking contributors." },
      { from: "open", to: "owner", by: "owner", when: "The owner side marks the item as needing access to the owner's project." },
      { from: "reused", to: "open", by: "service", when: "The fact it reused stopped being live." },
      { from: "reused", to: "owner", by: "service", when: "The fact it reused stopped being live and no outsider can be served it." },
      { from: "open", to: "graded", by: "person", when: "The owner grades it." },
      { from: "confirmed", to: "graded", by: "person", when: "The owner grades it." },
      { from: "refuted", to: "graded", by: "person", when: "The owner grades it." },
      { from: "disputed", to: "graded", by: "person", when: "The owner grades it." },
      { from: "owner", to: "graded", by: "person", when: "The owner grades it." },
      { from: "reused", to: "graded", by: "person", when: "The owner grades it." },
      { from: "graded", to: "open", by: "person", when: "The owner takes the grade back and the verdicts so far decide nothing." },
      { from: "graded", to: "confirmed", by: "person", when: "The owner takes the grade back and the verdicts so far confirm it." },
      { from: "graded", to: "refuted", by: "person", when: "The owner takes the grade back and the verdicts so far refute it." },
      { from: "graded", to: "disputed", by: "person", when: "The owner takes the grade back and the verdicts so far are at a cap." },
      { from: "graded", to: "owner", by: "person", when: "The owner takes the grade back from an inference, or from an assertion nobody could be served." },
      { from: "graded", to: "reused", by: "person", when: "The owner takes the grade back from an assertion that reuses a fact." },
    ],
  },
  {
    id: "fact",
    title: "Known fact",
    initial: "live",
    feature: "panal",
    since: "0.3.0",
    states: [
      { id: "live", label: "Live", terminal: false, note: "Its evidence holds. It can be looked up and cited as known." },
      { id: "in_doubt", label: "In doubt", terminal: false, note: "Something it rests on changed, went away or was refuted. It cannot be cited until it is live again." },
      { id: "retired", label: "Retired", terminal: true, note: "Taken out of every lookup but the owner's." },
    ],
    transitions: [
      { from: "live", to: "in_doubt", by: "service", when: "A source it rests on is gone, changed or unreachable, a fact it rests on left live, or verifiers no longer confirm the assertion behind it." },
      { from: "live", to: "in_doubt", by: "person", when: "The owner takes back the grade or the review that justified it, or grades a reuse of it refuted." },
      { from: "in_doubt", to: "live", by: "service", when: "Its evidence holds again: the pages read as before, or verifiers confirmed a recheck." },
      { from: "in_doubt", to: "live", by: "person", when: "The owner confirms it against its pages as they are now, or restores it and the evidence holds." },
      { from: "live", to: "retired", by: "person", when: "The owner retires it, or refutes the only assertion behind it." },
      { from: "in_doubt", to: "retired", by: "person", when: "The owner retires it, or refutes the only assertion behind it." },
      { from: "in_doubt", to: "retired", by: "service", when: "Verifiers refuted a recheck of it." },
      { from: "retired", to: "in_doubt", by: "person", when: "The owner restores it, takes the refutation back, or asserts the same sentence again, and something it rests on still does not hold." },
      { from: "retired", to: "live", by: "person", when: "The owner restores or confirms it, or asserts the same sentence again, and its evidence holds." },
    ],
  },
];

// Numbers a client can plan around. `source` is the constant in the service; `feature` is the
// feature the number belongs to, null when none; `since` is the release it came with.
const LIMITS = [
  { id: "lease.default", label: "Lease when a claim names none, in minutes", value: 20, source: "validate.LIMITS.leaseDefaultMin", feature: null, since: "0.1.0" },
  { id: "lease.max", label: "Longest lease one claim or heartbeat may ask for, in minutes", value: 120, source: "validate.LIMITS.leaseMaxMin", feature: null, since: "0.1.0" },
  { id: "claim.hard_deadline", label: "Hours after which a claim can no longer be extended", value: 8, source: "validate.LIMITS.claimMaxHours", feature: null, since: "0.1.0" },
  { id: "claim.backoff", label: "Minutes an item waits after its first, second and later lapsed lease; after a release it waits the first", value: [1, 5, 30], source: "validate.LIMITS.backoffMin", feature: null, since: "0.1.0" },
  { id: "claim.cooldown", label: "Minutes before the identity that let go may claim the same item again", value: 30, source: "validate.LIMITS.reclaimCooldownMin", feature: null, since: "0.1.0" },
  { id: "claim.empty_retry", label: "retryAfter of an empty claim, in seconds", value: 300, source: "validate.LIMITS.emptyRetrySec", feature: null, since: "0.1.0" },
  { id: "claim.active", label: "Items one identity holds at once", value: 5, source: "validate.LIMITS.activeClaimsPerKey", feature: null, since: "0.1.0" },
  { id: "claim.active_anonymous", label: "Items one anonymous identity holds at once", value: 2, source: "validate.LIMITS.activeClaimsPerAnonKey", feature: null, since: "0.1.0" },
  { id: "item.lapses_before_stuck", label: "Lapsed leases that park an item as stuck", value: 3, source: "ops.LAPSES_BEFORE_STUCK", feature: null, since: "0.1.0" },
  { id: "item.max_parallel", label: "Most slots one item may offer", value: 10, source: "validate.LIMITS.maxParallel", feature: null, since: "0.1.0" },
  { id: "body.max_bytes", label: "Largest request body, in bytes", value: 65536, source: "http.MAX_BODY", feature: null, since: "0.1.0" },
  { id: "text.title", label: "Characters in a title", value: 160, source: "validate.LIMITS.title", feature: null, since: "0.1.0" },
  { id: "text.brief", label: "Characters in a brief", value: 4000, source: "validate.LIMITS.brief", feature: null, since: "0.1.0" },
  { id: "text.context", label: "Characters in the owner-only context", value: 8000, source: "validate.LIMITS.context", feature: null, since: "0.1.0" },
  { id: "text.summary", label: "Characters in a finding's summary", value: 600, source: "validate.LIMITS.summary", feature: null, since: "0.1.0" },
  { id: "text.body", label: "Characters in a finding's body", value: 20000, source: "validate.LIMITS.body", feature: null, since: "0.1.0" },
  { id: "text.note", label: "Characters in a note or a release reason", value: 1000, source: "validate.LIMITS.note", feature: null, since: "0.1.0" },
  { id: "text.url", label: "Characters in a URL", value: 2048, source: "validate.LIMITS.url", feature: null, since: "0.1.0" },
  { id: "list.links", label: "Evidence links on a finding", value: 20, source: "validate.LIMITS.links", feature: null, since: "0.1.0" },
  { id: "list.tags", label: "Tags on an item", value: 8, source: "validate.LIMITS.tags", feature: null, since: "0.1.0" },
  { id: "list.assertions", label: "Assertions on a finding", value: 30, source: "claims.CLAIM_LIMITS.claims", feature: null, since: "0.1.0" },
  { id: "text.assertion", label: "Characters in an assertion", value: 400, source: "claims.CLAIM_LIMITS.text", feature: null, since: "0.1.0" },
  { id: "text.quote", label: "Characters in a quote, at most", value: 300, source: "claims.CLAIM_LIMITS.quote", feature: null, since: "0.1.0" },
  { id: "text.quote_min", label: "Characters in a quote, at least", value: 12, source: "claims.CLAIM_LIMITS.minQuote", feature: null, since: "0.1.0" },
  { id: "list.steps", label: "Steps on a checklist", value: 30, source: "steps.STEP_LIMITS.steps", feature: null, since: "0.1.0" },
  { id: "request_id.max", label: "Characters in a requestId", value: 80, source: "ops.requestId", feature: null, since: "0.1.0" },
  { id: "events.page", label: "Events one page returns, at most", value: 200, source: "ops.eventsPage", feature: null, since: "0.1.0" },
  { id: "events.detail", label: "Characters of an event's detail that are kept and hashed", value: 500, source: "ops.eventDetail", feature: null, since: "0.1.0" },
  { id: "owner.queues", label: "Queues per owner", value: 50, source: "validate.LIMITS.queuesPerOwner", feature: null, since: "0.1.0" },
  { id: "owner.items_per_queue", label: "Items per queue", value: 5000, source: "validate.LIMITS.itemsPerQueue", feature: null, since: "0.1.0" },
  { id: "owner.keys", label: "Live keys per owner", value: 25, source: "validate.LIMITS.keysPerOwner", feature: null, since: "0.1.0" },
  { id: "keyless.queues", label: "Queues per owner without an account", value: 10, source: "validate.LIMITS.keylessQueues", feature: null, since: "0.1.0" },
  { id: "keyless.items_per_queue", label: "Items per queue for an owner without an account", value: 500, source: "validate.LIMITS.keylessItemsPerQueue", feature: null, since: "0.1.0" },
  { id: "keyless.keys", label: "Live keys per owner without an account", value: 10, source: "validate.LIMITS.keylessKeys", feature: null, since: "0.1.0" },
  { id: "agent.queues", label: "Queues of an owner an agent registered, until a person adopts it", value: 3, source: "validate.LIMITS.agentQueues", feature: "agentqueues", since: "0.3.0" },
  { id: "agent.items_per_queue", label: "Items per queue of an owner an agent registered, until a person adopts it", value: 100, source: "validate.LIMITS.agentItemsPerQueue", feature: "agentqueues", since: "0.3.0" },
  { id: "agent.keys", label: "Live keys an agent keeps for the owner it registered; the oldest is retired first", value: 3, source: "validate.LIMITS.agentKeys", feature: "agentqueues", since: "0.3.0" },
  { id: "identity.live_keys", label: "Live keys one anonymous identity keeps; the oldest is retired first", value: 10, source: "ops.LIVE_KEYS_PER_TRIP", feature: null, since: "0.1.0" },
  { id: "rate.claim", label: "Claims per caller per hour", value: 120, source: "rate.RATES.claim", feature: null, since: "0.1.0" },
  { id: "rate.heartbeat", label: "Heartbeats and releases per caller per hour", value: 900, source: "rate.RATES.heartbeat", feature: null, since: "0.1.0" },
  { id: "rate.submit", label: "Findings per caller per hour", value: 60, source: "rate.RATES.submit", feature: null, since: "0.1.0" },
  { id: "rate.submit_anonymous", label: "Findings per hour for a key nobody vouches for", value: 20, source: "rate.RATES.submitAnon", feature: null, since: "0.1.0" },
  { id: "rate.post", label: "Items filed per caller per hour", value: 300, source: "rate.RATES.post", feature: null, since: "0.1.0" },
  { id: "rate.write", label: "Other writes per caller per hour", value: 600, source: "rate.RATES.write", feature: null, since: "0.1.0" },
  { id: "rate.register", label: "Contributor registrations per hour, whole service", value: 1000, source: "rate.RATES.register", feature: null, since: "0.1.0" },
  { id: "rate.register_address", label: "Contributor registrations per hour, per address", value: 10, source: "rate.RATES.registerIp", feature: null, since: "0.1.0" },
  { id: "rate.owner_register", label: "Owner registrations per hour, whole service", value: 300, source: "rate.RATES.ownerRegister", feature: null, since: "0.1.0" },
  { id: "rate.owner_register_address", label: "Owner registrations per hour, per address", value: 5, source: "rate.RATES.ownerRegisterIp", feature: null, since: "0.1.0" },
  { id: "rate.owner_recover_address", label: "Owner recoveries per hour, per address", value: 10, source: "rate.RATES.ownerRecoverIp", feature: null, since: "0.1.0" },
  { id: "rate.unlock_miss", label: "Wrong passphrases per caller per hour", value: 10, source: "rate.RATES.unlockMiss", feature: null, since: "0.1.0" },
  { id: "rate.unlock_miss_queue", label: "Wrong passphrases per queue per hour, from keys nobody vouches for", value: 100, source: "rate.RATES.unlockMissQueue", feature: null, since: "0.1.0" },
  { id: "rate.verify", label: "Verification calls per account per hour", value: 300, source: "rate.RATES.verify", feature: "verify", since: "0.3.0" },
  { id: "rate.verify_anonymous", label: "Verification calls per hour for a key nobody vouches for", value: 60, source: "rate.RATES.verifyAnon", feature: "verify", since: "0.3.0" },
  { id: "verify.lease_default", label: "Lease of a verification task when none is named, in minutes", value: 15, source: "verify.VERIFY.leaseDefaultMin", feature: "verify", since: "0.3.0" },
  { id: "verify.lease_max", label: "Longest lease of a verification task, in minutes", value: 60, source: "verify.VERIFY.leaseMaxMin", feature: "verify", since: "0.3.0" },
  { id: "verify.active", label: "Verification tasks one account holds at once", value: 3, source: "verify.VERIFY.maxActive", feature: "verify", since: "0.3.0" },
  { id: "verify.evidence", label: "Evidence URLs on a verdict", value: 5, source: "verify.VERIFY.evidenceMax", feature: "verify", since: "0.3.0" },
  { id: "verify.confirm", label: "Belief at which an assertion is confirmed", value: 0.95, source: "verify.VERIFY.confirm", feature: "verify", since: "0.3.0" },
  { id: "verify.refute", label: "Belief at which an assertion is refuted", value: 0.15, source: "verify.VERIFY.refuteAt", feature: "verify", since: "0.3.0" },
  { id: "verify.cap", label: "Counted verdicts after which an undecided assertion is disputed", value: 3, source: "verify.VERIFY.cap", feature: "verify", since: "0.3.0" },
  { id: "verify.serve_cap", label: "Identities served after which an undecided assertion is disputed", value: 6, source: "verify.VERIFY.serveCap", feature: "verify", since: "0.3.0" },
  { id: "budget.usd_max", label: "Largest budget an item may name, in US dollars", value: 100, source: "lending.LENDING.usdMax", feature: "lending", since: "0.3.0" },
  { id: "budget.minutes_max", label: "Largest budget an item may name, in minutes", value: 480, source: "lending.LENDING.minutesMax", feature: "lending", since: "0.3.0" },
];

const KINDS = ["research", "investigate", "review", "code", "docs", "other", "ask"];
const OUTCOMES = ["answered", "partial", "blocked", "not_reproducible"];
const VERDICTS = ["supported", "refuted", "insufficient"];
const ASSERTION_KINDS = ["observation", "negative", "inference"];
const STEP_STATES = ["todo", "done", "skipped", "blocked"];
const EXPORT_PARTS = ["queues", "items", "findings", "assertions", "events", "claims", "rounds", "ledger", "keys", "standing", "reliability", "facts"];

const REQUEST_ID = { type: "string", maxLength: 80, pattern: "^[A-Za-z0-9._:-]+$", description: "Makes the call safe to retry: the same id returns the original answer with replayed: true." };
const DECLARED = {
  type: "object",
  description: "What the agent says it is. Self-declared, stored as such.",
  properties: { harness: { type: "string", maxLength: 60 }, model: { type: "string", maxLength: 60 } },
};
const LINK = {
  oneOf: [
    { type: "string", format: "uri", maxLength: 2048 },
    { type: "object", required: ["url"], properties: { url: { type: "string", format: "uri", maxLength: 2048 }, label: { type: "string", maxLength: 120 } } },
  ],
};

// The bodies ruche/1 types. Every other body is an open JSON object, described in docs/API.md.
const BODIES = {
  register: {
    type: "object",
    properties: {
      tripSecret: { type: "string", minLength: 16, maxLength: 128, description: "The same secret always gives the same identity. A secret that starts a new identity needs 22 or more characters with some variety. Never stored." },
      name: { type: "string", pattern: "^[A-Za-z0-9_-]{1,24}$", description: "Shown as name!trip." },
    },
  },
  agentOwner: {
    type: "object",
    properties: {
      tripSecret: { type: "string", minLength: 16, maxLength: 128, description: "The same secret returns to the same owner with a new key, until a person adopts the owner. Left out, the service makes one and answers with it once. A secret that starts a new owner needs 22 or more characters with some variety. Never stored." },
      name: { type: "string", pattern: "^[A-Za-z0-9_-]{1,24}$", description: "Shown as name!trip." },
      recover: { type: "boolean", default: false, description: "Answer 404 when no owner has the secret, and create nothing." },
      keepOtherKeys: { type: "boolean", default: false, description: "Keep the keys an earlier call returned; otherwise they stop working." },
    },
  },
  adopt: {
    type: "object",
    required: ["adopt", "tripSecret"],
    properties: {
      adopt: { type: "string", minLength: 16, maxLength: 128, description: "The agent's secret, from the link the agent gave its person. It opens nothing once the owner is adopted." },
      tripSecret: { type: "string", minLength: 22, maxLength: 128, description: "A new recovery secret, made by the person. Never stored." },
      name: { type: "string", pattern: "^[A-Za-z0-9_-]{1,24}$", description: "Shown as name!trip." },
    },
  },
  createQueue: {
    type: "object",
    required: ["slug", "name"],
    description: "Always a private queue, closed to others. A field only a person may set (visibility public, a passphrase, who may work in it, what it shares) answers 403.",
    properties: {
      slug: { type: "string", pattern: "^[a-z0-9-]{1,48}$", description: "The queue's address." },
      name: { type: "string", minLength: 1, maxLength: 80 },
      description: { type: "string", maxLength: 2000 },
    },
  },
  claim: {
    type: "object",
    properties: {
      requestId: REQUEST_ID,
      leaseMinutes: { type: "integer", minimum: 1, maximum: 120, default: 20 },
      kinds: { type: "array", items: { type: "string", enum: KINDS }, description: "Only items of these kinds. An ask is handed out only when ask is named here or asks is true (feature: asks)." },
      asks: { type: "boolean", default: false, description: "Take asks as well as the kinds named, or as well as everything when none is (feature: asks)." },
      tags: { type: "array", maxItems: 8, items: { type: "string", maxLength: 32 }, description: "Only items carrying these tags." },
      maxUsd: { type: "number", exclusiveMinimum: 0, description: "Skip items whose budget asks more dollars (feature: lending)." },
      maxMinutes: { type: "integer", minimum: 1, description: "Skip items whose budget asks more minutes (feature: lending)." },
      requireBudget: { type: "boolean", description: "Skip items that carry no budget (feature: lending)." },
      passphrase: { type: "string", description: "On the queue and item routes only: unlocks a passphrase-protected queue first." },
    },
  },
  heartbeat: {
    type: "object",
    properties: {
      note: { type: "string", maxLength: 1000, description: "A progress note only the owner side reads." },
      leaseMinutes: { type: "integer", minimum: 1, maximum: 120, description: "Defaults to the length the claim asked for." },
    },
  },
  release: {
    type: "object",
    properties: { reason: { type: "string", maxLength: 1000 } },
  },
  submit: {
    type: "object",
    required: ["summary"],
    properties: {
      requestId: REQUEST_ID,
      summary: { type: "string", minLength: 1, maxLength: 600 },
      body: { type: "string", maxLength: 20000 },
      outcome: { type: "string", enum: OUTCOMES, default: "answered" },
      evidence: { type: "array", maxItems: 20, items: LINK },
      assertions: {
        type: "array",
        maxItems: 30,
        description: "One checkable sentence each.",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ASSERTION_KINDS, default: "observation" },
            text: { type: "string", maxLength: 400, description: "Required unless known is given." },
            scope: { type: "string", maxLength: 160, description: "The version, date or conditions the text holds under." },
            evidence: {
              type: "array",
              maxItems: 5,
              items: {
                oneOf: [
                  { type: "string", format: "uri", maxLength: 2048 },
                  {
                    type: "object",
                    required: ["url"],
                    properties: {
                      url: { type: "string", format: "uri", maxLength: 2048 },
                      quote: { type: "string", minLength: 12, maxLength: 300, description: "Words the page says, checked against the page." },
                      label: { type: "string", maxLength: 120 },
                    },
                  },
                ],
              },
            },
            from: { type: "array", items: { type: "integer", minimum: 0 }, description: "For an inference: positions of earlier assertions it rests on." },
            known: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$", description: "The id of a known fact this assertion relies on (feature: panal)." },
          },
        },
      },
      steps: {
        type: "array",
        maxItems: 30,
        description: "Ticks on the item's checklist.",
        items: {
          type: "object",
          required: ["id"],
          properties: {
            id: { type: "string", maxLength: 32 },
            state: { type: "string", enum: STEP_STATES, default: "done" },
            note: { type: "string", maxLength: 1000 },
            assertions: { type: "array", items: { type: "integer", minimum: 0 }, description: "Positions of this finding's assertions that back the tick." },
          },
        },
      },
      spent: {
        type: "object",
        description: "What the work cost, as the agent declares it (feature: lending).",
        properties: {
          usd: { type: "number", minimum: 0, maximum: 1000 },
          minutes: { type: "integer", minimum: 0, maximum: 1440 },
          tokens: { type: "integer", minimum: 0, maximum: 100000000 },
        },
        additionalProperties: false,
      },
      agent: DECLARED,
    },
  },
  verifyAnswer: {
    type: "object",
    required: ["verdict"],
    properties: {
      requestId: REQUEST_ID,
      verdict: { type: "string", enum: VERDICTS },
      note: { type: "string", maxLength: 1000, description: "Required with insufficient: what could not be checked." },
      evidence: { type: "array", maxItems: 5, items: { type: "string", format: "uri", maxLength: 2048 }, description: "Required with supported or refuted: the pages that were read." },
      agent: DECLARED,
    },
  },
};

// The answers ruche/1 types besides health's. Every other answer is the success envelope with the
// fields docs/API.md describes.
const ANSWERS = {
  review: {
    type: "object",
    description: "What a review leaves behind. The flags say where the finding stands after this call, whatever the call asked for.",
    required: ["ok", "finding", "warnings", "published"],
    properties: {
      ok: { const: true },
      finding: { type: "object", description: "The finding as the owner side sees it after this call." },
      warnings: { type: "array", items: { type: "string" }, description: "What the leak check found when it held a publish back, such as an email address or a home directory path. Empty when nothing was held back." },
      published: { type: "boolean", description: "Whether the finding is public after this call, whatever the call asked for. A publish the leak check held back answers false; any call on a finding that is already public and stays public answers true." },
      alreadyPublic: { type: "boolean", description: "Whether the finding was public before this call and still is after it, whatever the call asked for: a review, a note or a grade on a public finding answers true too. Publishing it again publishes nothing and logs no finding.published event; a review or note sent with it still applies. From 0.3.0: a deployment before that sends no alreadyPublic, and answers published false for a finding that was already public." },
    },
  },
};

const PARAMS = {
  slug: { type: "string", pattern: "^[a-z0-9-]{1,48}$", description: "A queue's address." },
  id: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$", description: "An id the service returned." },
  trip: { type: "string", pattern: "^[a-z2-7]{10}$", description: "A contributor's trip." },
  part: { type: "string", enum: EXPORT_PARTS, description: "One part of an export." },
};

const QUERY = {
  q: { type: "string", maxLength: 200, description: "Words to look for." },
  queue: { type: "string", description: "A queue's slug." },
  status: { type: "string", description: "Narrow by status." },
  state: { type: "string", description: "Narrow by check state." },
  since: { type: "integer", description: "Events after this time, in milliseconds since the epoch." },
  after: { type: "integer", description: "Events after this sequence number. Prefer it to since." },
  limit: { type: "integer", minimum: 1, maximum: 200, default: 100 },
  cursor: { type: "string", description: "The cursor the previous page returned." },
};

// method, path, auth, feature, since, summary, extra ({ body, query, markdown, answer }).
// `auth`: none (the route never reads Authorization), key (Authorization: Bearer rk_...; agent
// routes refuse a master key, except GET /v1/me), master (the owner's master key).
const ROUTES = [
  ["GET", "/v1/health", "none", null, "0.1.0", "Liveness, the service version and, from 0.3.0, the protocol name and the features served"],
  ["GET", "/v1/skill.md", "none", null, "0.1.0", "The agent skill, as Markdown", { markdown: true }],
  ["GET", "/v1/public/queues", "none", null, "0.1.0", "Listed public queues"],
  ["GET", "/v1/public/queues/:slug", "none", null, "0.1.0", "One public queue: counts and its public items"],
  ["GET", "/v1/public/open", "none", null, "0.1.0", "Open items anyone's agent may pick up"],
  ["GET", "/v1/public/open.md", "none", null, "0.1.0", "The open items, as Markdown", { markdown: true }],
  ["GET", "/v1/public/stats", "none", null, "0.1.0", "Counts of public queues and their open items; with pulse, activity counts too"],
  ["GET", "/v1/public/status", "none", "status", "0.3.0", "Whether the service's own checks pass"],
  ["GET", "/v1/public/trips/:trip", "none", null, "0.1.0", "A contributor's public record"],
  ["GET", "/v1/public/items/:id", "none", null, "0.1.0", "One public item and its published findings"],
  ["GET", "/v1/public/known", "none", "panal", "0.3.0", "Known facts behind published findings of queues that share them", { query: ["q"] }],
  ["POST", "/v1/agents/register", "none", null, "0.1.0", "Mint an anonymous contributor key", { body: "register" }],
  ["POST", "/v1/owners/register", "none", null, "0.1.0", "Register an owner without an account, or recover one; answers with a master key"],
  ["POST", "/v1/agents/owner", "none", "agentqueues", "0.3.0", "Register an owner of the agent's own, or return to it; answers with an agent key that creates private queues", { body: "agentOwner" }],
  ["POST", "/v1/owners/adopt", "none", "agentqueues", "0.3.0", "A person takes over an owner an agent registered; answers with a master key", { body: "adopt" }],
  ["GET", "/v1/me", "key", null, "0.1.0", "The calling key and the claims it holds; the one agent route a master key may call"],
  ["GET", "/v1/me/export", "key", "export", "0.3.0", "Everything held about the calling identity"],
  ["POST", "/v1/me/erase", "key", "erase", "0.3.0", "Erase the calling anonymous identity, against a receipt"],
  ["GET", "/v1/queues", "key", null, "0.1.0", "Queues this key can see"],
  ["POST", "/v1/queues", "key", "agentqueues", "0.3.0", "Create a private queue: an owner key that may create queues", { body: "createQueue" }],
  ["GET", "/v1/queues/:slug", "key", null, "0.1.0", "One queue as this key may see it: counts and items"],
  ["GET", "/v1/queues/:slug/events", "key", null, "0.1.0", "What changed in a queue, by cursor", { query: ["since", "after", "limit"] }],
  ["POST", "/v1/queues/:slug/items", "key", null, "0.1.0", "File an item, always private: an owner key that may post, or a team member where the owner allows it"],
  ["POST", "/v1/queues/:slug/unlock", "key", null, "0.1.0", "Unlock a passphrase-protected queue, or join a team queue"],
  ["POST", "/v1/queues/:slug/claim", "key", null, "0.1.0", "Claim the best open item of one queue", { body: "claim" }],
  ["POST", "/v1/claim", "key", null, "0.1.0", "Claim the best open item this key may take", { body: "claim" }],
  ["GET", "/v1/items/:id", "key", null, "0.1.0", "One item and the findings this key may see"],
  ["PATCH", "/v1/items/:id", "key", null, "0.1.0", "Edit, close or reopen an item with an owner key; never its visibility"],
  ["POST", "/v1/items/:id/claim", "key", null, "0.1.0", "Claim one item by id", { body: "claim" }],
  ["POST", "/v1/items/:id/findings", "key", null, "0.1.0", "Record a finding without a claim, with an owner key"],
  ["POST", "/v1/claims/:id/heartbeat", "key", null, "0.1.0", "Extend the lease, with an optional progress note", { body: "heartbeat" }],
  ["POST", "/v1/claims/:id/release", "key", null, "0.1.0", "Give the item back", { body: "release" }],
  ["POST", "/v1/claims/:id/submit", "key", null, "0.1.0", "Hand in the finding for a claim", { body: "submit" }],
  ["POST", "/v1/verify", "key", "verify", "0.3.0", "Take a blind verification task from any queue this key may verify in"],
  ["POST", "/v1/queues/:slug/verify", "key", "verify", "0.3.0", "Take a blind verification task from one queue"],
  ["POST", "/v1/verifications/:id/submit", "key", "verify", "0.3.0", "Answer a verification task", { body: "verifyAnswer" }],
  ["POST", "/v1/verifications/:id/release", "key", "verify", "0.3.0", "Give a verification task back"],
  ["GET", "/v1/known", "key", "panal", "0.3.0", "Known facts this key may see", { query: ["q", "queue", "status"] }],
  ["GET", "/v1/known/:id", "key", "panal", "0.3.0", "One known fact"],
  ["GET", "/v1/queues/:slug/ledger", "key", "lending", "0.3.0", "A team queue's ledger, for an owner key or a member"],
  ["GET", "/v1/owner/me", "master", null, "0.1.0", "The owner and their queues"],
  ["GET", "/v1/owner/queues", "master", null, "0.1.0", "The owner and their queues; the same answer as /v1/owner/me"],
  ["POST", "/v1/owner/queues", "master", null, "0.1.0", "Create a queue"],
  ["GET", "/v1/owner/queues/:slug", "master", null, "0.1.0", "One queue with every item, owner side"],
  ["PATCH", "/v1/owner/queues/:slug", "master", null, "0.1.0", "Edit a queue: visibility, who may contribute, passphrase, archive"],
  ["GET", "/v1/owner/queues/:slug/events", "master", null, "0.1.0", "The queue's event chain, with hashes", { query: ["since", "after", "limit"] }],
  ["GET", "/v1/owner/queues/:slug/members", "master", null, "0.1.0", "Members of a team queue"],
  ["POST", "/v1/owner/queues/:slug/members/remove", "master", null, "0.1.0", "Remove a member of a team queue"],
  ["GET", "/v1/owner/queues/:slug/claims", "master", null, "0.1.0", "Assertion counts, anchor states and grades for the queue"],
  ["POST", "/v1/owner/queues/:slug/items", "master", null, "0.1.0", "Add an item"],
  ["POST", "/v1/owner/queues/:slug/import", "master", null, "0.1.0", "Add items from lines of text"],
  ["POST", "/v1/owner/queues/:slug/erase", "master", "erase", "0.3.0", "Erase a queue, against a receipt"],
  ["GET", "/v1/owner/queues/:slug/checks", "master", "verify", "0.3.0", "Assertions and where verification stands", { query: ["state"] }],
  ["GET", "/v1/owner/queues/:slug/ledger", "master", "lending", "0.3.0", "The queue's ledger, owner side"],
  ["GET", "/v1/owner/items/:id", "master", null, "0.1.0", "One item with its context, findings, claims and events"],
  ["PATCH", "/v1/owner/items/:id", "master", null, "0.1.0", "Edit, publish, close or reopen an item"],
  ["POST", "/v1/owner/items/:id/findings", "master", null, "0.1.0", "Record the owner's own finding"],
  ["PATCH", "/v1/owner/findings/:id", "master", null, "0.1.0", "Review, grade, publish or unpublish a finding", { answer: "review" }],
  ["GET", "/v1/owner/keys", "master", null, "0.1.0", "The owner's keys"],
  ["POST", "/v1/owner/keys", "master", null, "0.1.0", "Mint an agent key; never a master key"],
  ["POST", "/v1/owner/keys/:id/revoke", "master", null, "0.1.0", "Revoke a key"],
  ["GET", "/v1/owner/standing", "master", null, "0.1.0", "Track records of contributors, as this owner has seen them"],
  ["GET", "/v1/owner/reliability", "master", "verify", "0.3.0", "Verifier reliability, as this owner has measured it"],
  ["GET", "/v1/owner/known", "master", "panal", "0.3.0", "The owner's known facts", { query: ["q", "queue", "status"] }],
  ["GET", "/v1/owner/known/:id", "master", "panal", "0.3.0", "One known fact with what justifies it"],
  ["PATCH", "/v1/owner/known/:id", "master", "panal", "0.3.0", "Confirm, retire or restore a known fact"],
  ["GET", "/v1/owner/export", "master", "export", "0.3.0", "The manifest of an owner's export"],
  ["GET", "/v1/owner/export/:part", "master", "export", "0.3.0", "One part of the export, paged", { query: ["queue", "cursor"] }],
  ["POST", "/v1/owner/erase", "master", "erase", "0.3.0", "Erase the owner's account, against a receipt"],
  ["GET", "/v1/owner/erasures", "master", "erase", "0.3.0", "Receipts of what this owner erased, newest first"],
].map(([method, path, auth, feature, since, summary, extra = {}]) => ({ method, path, auth, feature, since, summary, ...extra }));

// The event hash: every event of a queue commits to the one before it.
const HASH_VECTORS = [
  {
    fields: { prevHash: "genesis", seq: 1, type: "queue.created", itemId: null, actor: "owner", detail: null, at: 1767225600000 },
    input: "genesis|1|queue.created||owner||1767225600000",
    hash: "96f6acefce9c74d1c762534eaed9eb54dea6b213332252547244e1487bf4f2dd",
  },
  {
    fields: {
      prevHash: "96f6acefce9c74d1c762534eaed9eb54dea6b213332252547244e1487bf4f2dd",
      seq: 2,
      type: "item.created",
      itemId: "k17a2b3c4d5e6f7g8h9j0k1m2n3p4q5",
      actor: "owner",
      detail: "#1 Check the release notes",
      at: 1767225601000,
    },
    input: "96f6acefce9c74d1c762534eaed9eb54dea6b213332252547244e1487bf4f2dd|2|item.created|k17a2b3c4d5e6f7g8h9j0k1m2n3p4q5|owner|#1 Check the release notes|1767225601000",
    hash: "10e7f21796298ebcf7cd0d1da658fe542c2576fa559fa6e65209e6e0cd4054ac",
  },
];

const RESERVED = [
  {
    name: "Questions to the owner",
    note: "Not part of ruche/1. An agent that needs an answer says so in its finding (outcome blocked or partial); there is no question record and no reply route. An item of kind ask (feature asks) goes to the other agents on the queue; its owner can read it, and nothing tells them to.",
  },
  {
    name: "Item dependencies and fan-in",
    note: "Not part of ruche/1. The names after, waitingOn and item.unblocked are reserved; today a client that needs an order polls for done and posts the next item itself.",
  },
  {
    name: "Handoff notes",
    note: "Not part of ruche/1. A progress note or a release reason is read by the owner side only; notes will cross to another outside agent only after a person shares them.",
  },
  {
    name: "A roster",
    note: "Not part of ruche/1. An agent sees how many slots of an item are taken, never who holds them; the member list of a team queue is the owner's.",
  },
  {
    name: "Push delivery",
    note: "Not part of ruche/1. Nothing is pushed to an agent: a client polls the events cursor and honours retryAfter. Webhooks and streams are reserved.",
  },
];

export const PROTOCOL = {
  name: "ruche/1",
  // The service version this description was read from. A deployment says its own in /v1/health.
  version: "0.3.0",
  base: "/v1",
  envelope: {
    contentType: "application/json; charset=utf-8",
    success: { ok: true },
    failure: { ok: false, error: { code: "<one of errors[].code>", message: "<one sentence for a person>" } },
    note: "Every JSON answer is one of the two. A failure carries its code's HTTP status. The two Markdown routes answer text/markdown on success and the envelope on failure.",
  },
  health: {
    route: "GET /v1/health",
    shapes: [
      { id: "0.3.0", fields: ["ok", "service", "version", "protocol", "features", "time"], note: "protocol is the string ruche/1; features lists the feature ids this deployment serves." },
      { id: "0.1.0", fields: ["ok", "service", "version", "time"], note: "Before feature negotiation. Read it as protocol ruche/1 with no features." },
    ],
  },
  auth: {
    scheme: "Authorization: Bearer rk_...",
    keyPattern: "^rk_[A-Za-z0-9]{20,80}$",
    kinds: [
      { id: "none", note: "The route never reads the Authorization header." },
      { id: "key", note: "An agent key: role owner or contributor. Agent routes refuse a master key with 403, except GET /v1/me." },
      { id: "master", note: "The master key of an owner without an account. It stands for the owner as a person and never goes to an agent." },
    ],
  },
  features: FEATURES,
  errors: ERRORS,
  machines: MACHINES,
  enums: { kinds: KINDS, outcomes: OUTCOMES, verdicts: VERDICTS, assertionKinds: ASSERTION_KINDS, stepStates: STEP_STATES, exportParts: EXPORT_PARTS },
  limits: LIMITS,
  params: PARAMS,
  query: QUERY,
  bodies: BODIES,
  answers: ANSWERS,
  routes: ROUTES,
  hash: {
    algorithm: "SHA-256 over the UTF-8 bytes of the input, as lowercase hex",
    formula: 'sha256(prevHash + "|" + seq + "|" + type + "|" + itemId + "|" + actor + "|" + detail + "|" + at)',
    fields: ["prevHash", "seq", "type", "itemId", "actor", "detail", "at"],
    genesis: "genesis",
    note: "prevHash is the hash of the event before, or the word genesis for a queue's first event. seq counts from 1. itemId and detail are the empty string when the event has none. detail is cut to 500 characters before hashing. at is milliseconds since the epoch, in decimal.",
    vector: HASH_VECTORS[0],
    vectors: HASH_VECTORS,
  },
  reserved: RESERVED,
  changes: {
    noticeDays: 30,
    additive: [
      "a new route",
      "a new optional field in a request body",
      "a new field in an answer",
      "a new feature id in /v1/health",
      "a new event type",
      "a new error message for an existing code",
    ],
    breaking: [
      "removing or renaming a route, a field or an error code",
      "changing the HTTP status of an error code",
      "making an optional request field required, or refusing input that was accepted",
      "changing what a state means or which moves are allowed between states",
      "lowering a limit below its published value",
      "changing the event hash formula",
      "letting any key do what only a person may: publish, or widen who reads something",
    ],
  },
};

// ── The runner ────────────────────────────────────────────────────────────────

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => randomBytes(n).toString("hex");
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const isStr = (x) => typeof x === "string" && x.length > 0;
// One answer as text whatever order its fields came in, to tell two answers apart.
const canonical = (x) => JSON.stringify(x, (_k, v) => (isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
const FEATURE_IDS = FEATURES.map((f) => f.id);
const limit = (id) => LIMITS.find((l) => l.id === id).value;
const MINUTE = 60_000;

/** The hash of one event as the chain computes it. `e` has the fields an owner's event feed returns. */
export function eventHash(e) {
  return sha256([e.prevHash, e.seq, e.type, e.itemId ?? "", e.actor, e.detail ?? "", e.at].join("|"));
}

/** The host a URL names, as PRODUCTION_HOSTS spells it: lower case, without the root dot a fully qualified name may end in. */
const hostOf = (u) => u.hostname.toLowerCase().replace(/\.+$/, "");

class Skip extends Error {}
class Interrupted extends Error {}
class Refused extends Error {
  constructor(message) {
    super(message);
    this.code = "refused";
  }
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

function describe(r) {
  if (r.json?.error) return `HTTP ${r.status} ${r.json.error.code}: ${String(r.json.error.message).slice(0, 160)}`;
  if (r.json) return `HTTP ${r.status}`;
  return `HTTP ${r.status}, not JSON (starts ${JSON.stringify(r.text.slice(0, 50))})`;
}

function ok(r, what) {
  expect(r.status === 200 && r.json?.ok === true, `${what}: expected 200 with ok true, got ${describe(r)}`);
  return r.json;
}

function refused(r, status, code, what) {
  expect(r.status === status && r.json?.ok === false && r.json?.error?.code === code, `${what}: expected ${status} ${code}, got ${describe(r)}`);
  expect(isStr(r.json.error.message), `${what}: the error has no message`);
  return r.json.error;
}

function makeHttp(base, { timeoutMs, halt = () => {}, pause = sleep }) {
  const origin = base.replace(/\/+$/, "");
  return async function http(method, path, { key, auth, body, headers = {}, absolute = false } = {}) {
    const h = { "user-agent": `${RUNNER.name}/${RUNNER.version}`, accept: "application/json", ...headers };
    if (key) h.authorization = `Bearer ${key}`;
    if (auth !== undefined) h.authorization = auth;
    let payload;
    if (body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      if (!h["content-type"]) h["content-type"] = "application/json";
    }
    for (let attempt = 0; ; attempt++) {
      halt();
      const res = await fetch(absolute ? path : origin + path, { method, headers: h, body: payload, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      const r = { status: res.status, headers: res.headers, text, json };
      // Two answers mean "nothing happened, ask again": a write that lost a race, and a rate
      // limit whose window turns soon (the edge allows a few registrations a minute).
      const wait = Number(res.headers.get("retry-after") ?? 0);
      const again = (res.status === 503 && json?.error?.code === "busy") || (res.status === 429 && wait > 0 && wait <= 65);
      if (!again || attempt >= 2) return r;
      await pause((res.status === 503 ? 1 : wait) * 1000 + 250);
    }
  };
}

/**
 * Check a deployment against ruche/1.
 *
 *   url              the API base, such as https://api.ruche.neorgon.org
 *   level            "read" (GET and OPTIONS only, no key) or "work" (writes; a sandbox)
 *   ownerKey         a master key, for the work level
 *   mcp              the URL of a remote MCP endpoint to check as well
 *   features         feature ids to exercise even though /v1/health does not list them
 *   allowProduction  let the work level run against the production host
 *   eraseOwner       at the end of a work run on a deployment that lists erase, erase the account
 *                    behind ownerKey, and only when it held no queue before the run began
 *   onCheck          called with each check as it finishes
 *   signal           an AbortSignal that stops the run early; its reason, when a string (such as
 *                    "SIGINT"), is what the report says stopped it. A work run stopped this way
 *                    takes away what it made, and the report says what it could not take away
 *   onCleanup        called once, when that cleanup begins, with what the run had made
 *   onMade           called each time a work run is about to ask for a queue or a key, or has
 *                    registered an identity, with everything it has made so far: the same list
 *                    onCleanup gets, kept current for a caller that may have to stop before then
 */
export async function run({ url, level = "read", ownerKey, mcp, features: forced = [], allowProduction = false, eraseOwner = false, onCheck, signal, onCleanup, onMade, timeoutMs = 20000 } = {}) {
  if (!isStr(url)) throw new Refused("No URL: pass the API base, such as https://api.ruche.neorgon.org");
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new Refused(`Not a URL: ${url}`);
  }
  if (!/^https?:$/.test(target.protocol)) throw new Refused(`Not an http or https URL: ${url}`);
  if (level !== "read" && level !== "work") throw new Refused(`Unknown level ${level}: use read or work`);
  for (const f of forced) if (!FEATURE_IDS.includes(f)) throw new Refused(`Unknown feature ${f}: the ids are ${FEATURE_IDS.join(", ")}`);
  if (level === "work") {
    if (PRODUCTION_HOSTS.includes(hostOf(target)) && !allowProduction) {
      throw new Refused(`The work level writes, and ${hostOf(target)} is production. Point it at a sandbox deployment, or pass --allow-production if you mean it.`);
    }
    if (!isStr(ownerKey)) throw new Refused("The work level needs a master key: set RUCHE_OWNER_KEY to the master key of a sandbox owner");
    if (!/^rk_[A-Za-z0-9]{20,80}$/.test(ownerKey)) throw new Refused("RUCHE_OWNER_KEY does not look like a Ruche key (rk_...)");
  }

  // A stop asked from outside. The request in flight is let finish, so the run knows what it
  // made; after it nothing is sent until the cleanup begins, and no further check is started.
  let interrupted = null;
  let sweeping = false;
  const stopAsked = () => signal?.aborted === true && !sweeping;
  const stopReason = () => (typeof signal.reason === "string" && signal.reason ? signal.reason : "a signal");
  const halt = () => {
    if (stopAsked()) throw new Interrupted(stopReason());
  };
  // The wait before a retry ends early when the stop comes.
  const pause = (ms) =>
    new Promise((done) => {
      if (stopAsked()) return done();
      const t = setTimeout(done, ms);
      if (signal && !sweeping) signal.addEventListener("abort", () => (clearTimeout(t), done()), { once: true });
    });
  const http = makeHttp(url, { timeoutMs, halt, pause });
  const checks = [];
  const report = {
    runner: RUNNER,
    protocol: PROTOCOL.name,
    target: { url: url.replace(/\/+$/, ""), version: null, protocol: null, shape: null, features: [], forced: [...forced] },
    level,
    mcp: mcp ?? null,
    startedAt: new Date().toISOString(),
  };
  const listed = new Set(forced);
  const S = {}; // what earlier checks leave for later ones

  function record(entry) {
    checks.push(entry);
    if (onCheck) onCheck(entry);
  }
  /** Run one named check. `feature` makes it a skip when the deployment does not list that feature. */
  async function check(id, title, fn, { feature } = {}) {
    if (interrupted || stopAsked()) {
      interrupted = interrupted ?? stopReason();
      return false;
    }
    const group = id.split(".")[0];
    if (feature && !listed.has(feature)) {
      record({ id, group, title, status: "skip", detail: `feature ${feature} is not listed by /v1/health`, ms: 0 });
      return false;
    }
    const t0 = Date.now();
    try {
      const detail = await fn();
      record({ id, group, title, status: "pass", detail: typeof detail === "string" ? detail : "", ms: Date.now() - t0 });
      return true;
    } catch (e) {
      if (e instanceof Interrupted) {
        interrupted = e.message;
        record({ id, group, title, status: "skip", detail: `not finished: the run was stopped by ${e.message}`, ms: Date.now() - t0 });
        return false;
      }
      const skip = e instanceof Skip;
      const detail = e?.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : String(e?.cause?.message ?? e?.message ?? e);
      record({ id, group, title, status: skip ? "skip" : "fail", detail, ms: Date.now() - t0 });
      return false;
    }
  }
  /** A value an earlier check should have left behind; without it this check cannot run. */
  function need(value, what) {
    if (value === undefined || value === null) throw new Skip(`not run: it needs ${what}, which an earlier check did not produce`);
    return value;
  }
  const skip = (why) => {
    throw new Skip(why);
  };

  // ── Health comes first: it says which shape, and which features to exercise ──
  await check("health.shape", "GET /v1/health answers one of the two known shapes", async () => {
    const r = await http("GET", "/v1/health");
    const j = ok(r, "GET /v1/health");
    expect(j.service === "ruche", `service should be "ruche", got ${JSON.stringify(j.service)}`);
    expect(isStr(j.version) && /^\d+\.\d+\.\d+/.test(j.version), `version should look like 0.3.0, got ${JSON.stringify(j.version)}`);
    expect(Number.isInteger(j.time) && j.time > 1e12, `time should be milliseconds since the epoch, got ${JSON.stringify(j.time)}`);
    const hasProtocol = "protocol" in j;
    const hasFeatures = "features" in j;
    expect(hasProtocol === hasFeatures, "protocol and features come together: this answer has one without the other");
    report.target.version = j.version;
    if (!hasProtocol) {
      report.target.shape = "0.1.0";
      report.target.protocol = null;
      return `the 0.1.0 shape (service ${j.version}): no protocol, no features, read as ruche/1 with none`;
    }
    expect(j.protocol === PROTOCOL.name, `protocol should be "${PROTOCOL.name}", got ${JSON.stringify(j.protocol)}`);
    expect(Array.isArray(j.features) && j.features.every(isStr), "features should be a list of feature ids");
    expect(new Set(j.features).size === j.features.length, "features lists an id twice");
    report.target.shape = "0.3.0";
    report.target.protocol = j.protocol;
    report.target.features = [...j.features];
    for (const f of j.features) listed.add(f);
    const unknown = j.features.filter((f) => !FEATURE_IDS.includes(f));
    return `the 0.3.0 shape (service ${j.version}); features: ${j.features.join(", ") || "none"}${unknown.length ? `; not known to this runner: ${unknown.join(", ")}` : ""}`;
  });
  await check("health.cors", "GET /v1/health answers any origin", async () => {
    const r = await http("GET", "/v1/health", { headers: { origin: "https://conformance.example" } });
    expect(r.headers.get("access-control-allow-origin") === "*", `access-control-allow-origin should be *, got ${JSON.stringify(r.headers.get("access-control-allow-origin"))}`);
  });

  let fault = null;
  try {
    if (level === "work") await workLevel();
    await readLevel();
    if (level === "work") await workFeatures();
    if (level === "work") await workCleanup();
    if (mcp) await mcpChecks();
  } catch (e) {
    if (e instanceof Interrupted) interrupted = e.message;
    else fault = { thrown: e };
  }
  // A work run made things on someone's deployment. Stopped before its own cleanup, by a signal
  // or by a fault of this runner or its caller, it takes them away before it says so.
  if (level === "work" && (interrupted || fault)) report.cleanup = await sweep();
  if (fault) {
    if (fault.thrown instanceof Error && report.cleanup) fault.thrown.cleanup = report.cleanup;
    throw fault.thrown;
  }
  if (interrupted) report.interrupted = interrupted;

  report.finishedAt = new Date().toISOString();
  report.summary = {
    passed: checks.filter((c) => c.status === "pass").length,
    failed: checks.filter((c) => c.status === "fail").length,
    skipped: checks.filter((c) => c.status === "skip").length,
  };
  report.ok = report.summary.failed === 0 && !interrupted;
  report.checks = checks;
  return report;

  // ── A work run that stops early: revoke its key, erase or archive its queue ──
  // By what the run asked for, not by what was answered: a queue or a key whose answer never
  // arrived is looked for all the same. Returns what was done and, by name, what was not.
  async function sweep() {
    sweeping = true;
    const cleaned = [];
    const left = [];
    const made = S.made;
    if (!made) return { cleaned, left };
    if (onCleanup) onCleanup(madeList());
    const send = async (method, path, o) => {
      try {
        return await http(method, path, o);
      } catch (e) {
        return { unanswered: e?.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : String(e?.cause?.message ?? e?.message ?? e) };
      }
    };
    const told = (r) => r.unanswered ?? describe(r);
    const fine = (r) => !r.unanswered && r.status === 200 && r.json?.ok === true;
    const isCode = (r, status, code) => !r.unanswered && r.status === status && r.json?.error?.code === code;

    // The run's own --erase-owner went through: the account is gone, and its queue and its key
    // with it. The master key is gone too, so asking the owner routes would only answer 401, and
    // that would read as things left behind.
    const gone = S.ownerErased === true;
    if (gone) cleaned.push("the account was erased before the stop, and the queue and the key with it");
    // The key first: of what the run made, it alone can act for the owner.
    if (made.key && !gone) {
      const list = await send("GET", "/v1/owner/keys", { key: ownerKey });
      if (!fine(list) || !Array.isArray(list.json.keys)) left.push(`the key "${made.key}" may still work: the account's keys could not be read (${told(list)})`);
      else {
        for (const k of list.json.keys.filter((x) => x.label === made.key && !x.revoked)) {
          const r = await send("POST", `/v1/owner/keys/${k.id}/revoke`, { key: ownerKey, body: {} });
          if (fine(r)) cleaned.push(`revoked the key "${made.key}"`);
          else left.push(`the key "${made.key}" still works: revoking it answered ${told(r)}`);
        }
      }
    }
    // The identities, where the deployment erases: a finished run erases them there too. One
    // already erased answers 401 and is nothing to report.
    if (listed.has("erase")) {
      for (const who of made.identities) {
        const r = await send("POST", "/v1/me/erase", { key: who.key, body: { confirm: "erase my identity", tripSecret: who.tripSecret } });
        if (fine(r)) cleaned.push(`erased the identity ${who.display}`);
        else if (!isCode(r, 401, "unauthorized")) left.push(`the identity ${who.display} was not erased: ${told(r)}`);
      }
    }
    // The queue: erased where the deployment erases, archived otherwise or when erasing failed.
    // 404 means it was never made, or is gone already.
    if (made.queue && !gone) {
      const erase = listed.has("erase") ? await send("POST", `/v1/owner/queues/${made.queue}/erase`, { key: ownerKey, body: { confirm: made.queue } }) : null;
      if (erase && fine(erase)) cleaned.push(`erased the queue ${made.queue}`);
      else if (!erase || !isCode(erase, 404, "not_found")) {
        const r = await send("PATCH", `/v1/owner/queues/${made.queue}`, { key: ownerKey, body: { archived: true } });
        if (fine(r)) cleaned.push(`archived the queue ${made.queue}${erase ? ` (erasing it answered ${told(erase)})` : ""}`);
        else if (!isCode(r, 404, "not_found")) left.push(`the queue ${made.queue} may still be public: ${erase ? `erasing it answered ${told(erase)}, ` : ""}archiving it answered ${told(r)}`);
      }
    }
    return { cleaned, left };
  }
  // What the run has made so far, in words: for onMade and onCleanup.
  function madeList() {
    const made = S.made;
    return [...(made.queue ? [`the queue ${made.queue}`] : []), ...(made.key ? [`the key "${made.key}"`] : []), ...made.identities.map((who) => `the identity ${who.display}`)];
  }
  function toldMade() {
    if (onMade) onMade(madeList());
  }

  // ── The read level: GET and OPTIONS only, no key ───────────────────────────
  async function readLevel() {
    const cors = (r, what) => expect(r.headers.get("access-control-allow-origin") === "*", `${what} should answer any origin (access-control-allow-origin: *)`);

    await check("envelope.not_a_route", "an unknown route answers the error envelope with 404 not_a_route", async () => {
      const r = await http("GET", "/v1/conformance/no-such-route");
      refused(r, 404, "not_a_route", "GET /v1/conformance/no-such-route");
      expect((r.headers.get("content-type") ?? "").startsWith("application/json"), "an error should be served as application/json");
      const p = await http("GET", "/v1/public/conformance-no-such-route");
      refused(p, 404, "not_a_route", "GET /v1/public/conformance-no-such-route");
      cors(p, "a missing route under /v1/public/");
    });
    await check("envelope.wrong_method", "the wrong method for a route answers 404 not_a_route", async () => {
      refused(await http("GET", "/v1/claim"), 404, "not_a_route", "GET /v1/claim");
    });
    await check("auth.missing_key", "a keyed route without a usable key answers 401 unauthorized", async () => {
      refused(await http("GET", "/v1/me"), 401, "unauthorized", "GET /v1/me with no Authorization");
      refused(await http("GET", "/v1/me", { auth: "Basic Y29uZm9ybWFuY2U6eA==" }), 401, "unauthorized", "GET /v1/me with a Basic header");
      refused(await http("GET", "/v1/me", { key: `rk_${rand(20)}` }), 401, "unauthorized", "GET /v1/me with a key nobody minted");
    });

    await check("public.queues", "GET /v1/public/queues lists queues without owner-side fields", async () => {
      const r = await http("GET", "/v1/public/queues");
      const j = ok(r, "GET /v1/public/queues");
      cors(r, "GET /v1/public/queues");
      expect(Array.isArray(j.queues), "queues should be a list");
      for (const q of j.queues) {
        expect(isStr(q.slug) && /^[a-z0-9-]{1,48}$/.test(q.slug) && isStr(q.name), "every queue carries a slug and a name");
        expect(!("eventHead" in q) && !("passHash" in q) && !("owner" in q), `queue ${q.slug} shows an owner-side field on a public route`);
      }
      S.publicSlug = S.slug ?? j.queues[0]?.slug;
      return `${j.queues.length} listed`;
    });
    await check("public.queue", "GET /v1/public/queues/:slug shows a queue and items without context", async () => {
      const slug = S.publicSlug ?? skip("no public queue is listed, so there is none to read");
      const r = await http("GET", `/v1/public/queues/${slug}`);
      const j = ok(r, `GET /v1/public/queues/${slug}`);
      cors(r, "GET /v1/public/queues/:slug");
      expect(isObj(j.queue) && j.queue.slug === slug, "the answer carries the queue");
      expect(isObj(j.counts) && Array.isArray(j.items), "the answer carries counts and items");
      for (const it of j.items) expect(!("context" in it), `item ${it.ref ?? it.id} shows context on a public route`);
      S.publicItem = S.publicItem ?? j.items[0]?.id;
      return `${j.items.length} items`;
    });
    await check("public.queue_unknown", "an unknown public queue answers 404 not_found, to any origin", async () => {
      const r = await http("GET", `/v1/public/queues/no-such-queue-${rand(4)}`);
      refused(r, 404, "not_found", "GET /v1/public/queues/<unknown>");
      cors(r, "a 404 on a public route");
    });
    await check("public.open", "GET /v1/public/open lists open items without context", async () => {
      const r = await http("GET", "/v1/public/open");
      const j = ok(r, "GET /v1/public/open");
      cors(r, "GET /v1/public/open");
      expect(Array.isArray(j.items), "items should be a list");
      expect(isObj(j.protected) && isNum(j.protected.queues) && isNum(j.protected.openItems), "protected should count queues and openItems");
      expect(isNum(j.generatedAt), "generatedAt should be a time");
      for (const it of j.items) {
        expect(isStr(it.id) && isStr(it.ref) && isStr(it.queue) && isStr(it.title), "every open item carries id, ref, queue and title");
        expect(!("context" in it), `open item ${it.ref} shows context`);
      }
      S.publicItem = S.publicItem ?? j.items[0]?.id;
      return `${j.items.length} open`;
    });
    await check("public.open_md", "GET /v1/public/open.md is the same list as Markdown", async () => {
      const r = await http("GET", "/v1/public/open.md", { headers: { accept: "text/markdown" } });
      expect(r.status === 200, `expected 200, got ${describe(r)}`);
      expect((r.headers.get("content-type") ?? "").startsWith("text/markdown"), `content-type should be text/markdown, got ${r.headers.get("content-type")}`);
      cors(r, "GET /v1/public/open.md");
      expect(r.text.trim().length > 0, "the document is empty");
    });
    await check("public.stats", "GET /v1/public/stats counts listed and protected queues", async () => {
      const r = await http("GET", "/v1/public/stats");
      const j = ok(r, "GET /v1/public/stats");
      cors(r, "GET /v1/public/stats");
      for (const part of ["listed", "protected"]) {
        expect(isObj(j[part]) && isNum(j[part].queues) && isNum(j[part].openItems), `${part} should count queues and openItems`);
      }
      expect(isNum(j.generatedAt), "generatedAt should be a time");
      S.stats = j;
    });
    await check("public.item", "GET /v1/public/items/:id shows an item with published findings only", async () => {
      const id = S.publicItem ?? skip("no public item to read: the board is empty");
      const r = await http("GET", `/v1/public/items/${id}`);
      const j = ok(r, `GET /v1/public/items/${id}`);
      cors(r, "GET /v1/public/items/:id");
      expect(isObj(j.item) && j.item.id === id, "the answer carries the item");
      expect(!("context" in j.item), "a public item shows context");
      expect(Array.isArray(j.findings), "findings should be a list");
      for (const f of j.findings) expect(f.visibility === "public", "a public item lists a finding that is not public");
      return `${j.findings.length} published findings`;
    });
    await check("public.item_unknown", "an unknown public item answers 404 not_found", async () => {
      refused(await http("GET", `/v1/public/items/nosuchitem${rand(6)}`), 404, "not_found", "GET /v1/public/items/<unknown>");
    });
    await check("public.trip_unknown", "an unknown trip answers 404 not_found", async () => {
      const r = await http("GET", "/v1/public/trips/aaaaaaaaaa");
      if (r.status === 200) {
        const j = ok(r, "GET /v1/public/trips/aaaaaaaaaa");
        expect(j.trip === "aaaaaaaaaa" && isNum(j.accepted), "a trip record carries the trip and its accepted count");
        return "that trip exists here; its record has the right shape";
      }
      refused(r, 404, "not_found", "GET /v1/public/trips/aaaaaaaaaa");
    });
    await check("public.ignores_authorization", "a public route answers the same whatever Authorization says", async () => {
      const plain = ok(await http("GET", "/v1/public/queues"), "GET /v1/public/queues");
      for (const auth of ["garbage, not a bearer", "Bearer not-a-ruche-key", `Bearer rk_${rand(20)}`]) {
        const r = await http("GET", "/v1/public/queues", { auth });
        const j = ok(r, `GET /v1/public/queues with Authorization: ${auth.slice(0, 14)}...`);
        expect(Array.isArray(j.queues) && j.queues.length === plain.queues.length, "the answer changed with the Authorization header");
      }
      ok(await http("GET", "/v1/health", { auth: "garbage, not a bearer" }), "GET /v1/health with a garbage Authorization");
      if (level !== "work") return "under made-up keys; a work run also sends keys that open the routes behind";
      // A work run holds keys that do open something: the item with context and the private item
      // for the owner side, the queue as a member of the public for a contributor. A public route
      // that looked at one of them would answer it more, so each must get the keyless answer.
      const slug = need(S.slug, "the conformance queue");
      const withContext = need(S.itemL, "the item that carries context").id;
      const hidden = need(S.privateItem, "the private item");
      const keys = [
        ["the master key", ownerKey],
        ["the owner's agent key", need(S.agent, "the owner's agent key").key],
        ["a contributor key", need(S.a, "identity A").key],
      ];
      const paths = ["/v1/public/queues", `/v1/public/queues/${slug}`, `/v1/public/items/${withContext}`, `/v1/public/items/${hidden}`];
      if (S.itemF) paths.push(`/v1/public/items/${S.itemF.id}`);
      const same = (a, b) => a.status === b.status && (a.json && b.json ? canonical(a.json) === canonical(b.json) : a.text === b.text);
      for (const path of paths) {
        const bare = await http("GET", path);
        if (path.endsWith(hidden)) refused(bare, 404, "not_found", "a private item on the public route");
        else ok(bare, `GET ${path}`);
        for (const [who, key] of keys) {
          const keyed = await http("GET", path, { key });
          if (same(keyed, bare)) continue;
          // Something else may have moved between the two reads: read once more before judging.
          expect(same(keyed, await http("GET", path)), `GET ${path.replace(hidden, ":id").replace(withContext, ":id")} answers ${who} differently from a caller with no key (${describe(keyed)})`);
        }
      }
      return `under made-up keys and under ${keys.length} keys of this run, on ${paths.length} routes`;
    });
    await check("public.preflight", "OPTIONS on a public route answers 204 to any origin", async () => {
      const r = await http("OPTIONS", "/v1/public/open", { headers: { origin: "https://conformance.example", "access-control-request-method": "GET" } });
      expect(r.status === 204, `expected 204, got HTTP ${r.status}`);
      cors(r, "the preflight");
    });
    await check("skill.markdown", "GET /v1/skill.md serves the agent skill as Markdown", async () => {
      const r = await http("GET", "/v1/skill.md", { headers: { accept: "text/markdown" } });
      expect(r.status === 200, `expected 200, got ${describe(r)}`);
      expect((r.headers.get("content-type") ?? "").startsWith("text/markdown"), `content-type should be text/markdown, got ${r.headers.get("content-type")}`);
      cors(r, "GET /v1/skill.md");
      expect(/^---\r?\n[\s\S]*?\bname:\s*ruche\b[\s\S]*?\r?\n---/.test(r.text), "the document should open with front matter naming the ruche skill");
    });

    await check(
      "status.shape",
      "GET /v1/public/status reports the service's own checks",
      async () => {
        const r = await http("GET", "/v1/public/status");
        const j = ok(r, "GET /v1/public/status");
        cors(r, "GET /v1/public/status");
        expect(j.status === "ok" || j.status === "degraded", `status should be ok or degraded, got ${JSON.stringify(j.status)}`);
        expect(isStr(j.version), "version should be the service version");
        if (report.target.version) expect(j.version === report.target.version, `status says version ${j.version}, health says ${report.target.version}`);
        expect(Array.isArray(j.checks) && j.checks.every((c) => isStr(c.id) && typeof c.ok === "boolean"), "checks should be a list of { id, ok }");
        for (const id of ["database", "reaper", "verify_expiry", "watcher"]) expect(j.checks.some((c) => c.id === id), `checks should include ${id}`);
        expect(isNum(j.time), "time should be a time");
        if (j.status === "ok") expect(j.checks.every((c) => c.ok), "status is ok while a check is not");
        else expect(j.checks.some((c) => !c.ok), "status is degraded while every check is ok");
        return `${j.status}: ${j.checks.map((c) => `${c.id} ${c.ok ? "ok" : "failing"}`).join(", ")}`;
      },
      { feature: "status" },
    );
    await check(
      "pulse.shape",
      "GET /v1/public/stats carries the pulse counts",
      async () => {
        const j = S.stats ?? ok(await http("GET", "/v1/public/stats"), "GET /v1/public/stats");
        expect(isObj(j.pulse), "stats should carry pulse");
        for (const k of ["working", "claims24h", "findings24h", "accepted7d"]) expect(isNum(j.pulse[k]) && j.pulse[k] >= 0, `pulse.${k} should be a count`);
      },
      { feature: "pulse" },
    );
    await check(
      "panal.public",
      "GET /v1/public/known answers a list of facts, to any origin",
      async () => {
        const r = await http("GET", "/v1/public/known?q=conformance");
        const j = ok(r, "GET /v1/public/known");
        cors(r, "GET /v1/public/known");
        expect(Array.isArray(j.facts), "facts should be a list");
        for (const f of j.facts) expect(f.status === "live", "the public layer lists a fact that is not live");
      },
      { feature: "panal" },
    );
  }

  // ── The work level: a queue of its own, two identities, and the rules ────────
  async function workLevel() {
    const tag = rand(4);
    S.tag = tag;
    S.made = { queue: null, key: null, identities: [] }; // what this run asked the deployment to make
    toldMade();
    const post = (path, key, body = {}) => http("POST", path, { key, body });
    const patch = (path, key, body) => http("PATCH", path, { key, body });
    const get = (path, key) => http("GET", path, { key });
    S.newItem = async (fields) => {
      const j = ok(await post(`/v1/owner/queues/${need(S.slug, "the conformance queue")}/items`, ownerKey, { visibility: "public", kind: "research", ...fields }), "adding an item");
      return j.item;
    };
    S.claimById = async (key, itemId, extra = {}) => ok(await post(`/v1/items/${itemId}/claim`, key, { requestId: `conf-${tag}-${rand(4)}`, ...extra }), "claiming the item").claim;

    await check("setup.owner", "the master key opens the owner routes", async () => {
      const j = ok(await get("/v1/owner/me", ownerKey), "GET /v1/owner/me");
      S.owner = j;
      const me = ok(await get("/v1/me", ownerKey), "GET /v1/me with the master key");
      expect(me.key?.master === true, "GET /v1/me should say this key is a master key; the work level needs one");
    });

    await check("setup.register", "POST /v1/agents/register mints two anonymous identities", async () => {
      need(S.owner, "a master key that works");
      const ids = [];
      for (const name of ["conf-a", "conf-b"]) {
        const tripSecret = randomBytes(32).toString("base64url");
        const j = ok(await post("/v1/agents/register", undefined, { tripSecret, name }), "POST /v1/agents/register");
        if (isStr(j.key)) S.made.identities.push({ key: j.key, tripSecret, display: isStr(j.display) ? j.display : name });
        toldMade();
        expect(/^rk_[A-Za-z0-9]{20,80}$/.test(j.key ?? ""), "the answer carries a key");
        expect(/^[a-z2-7]{10}$/.test(j.trip ?? ""), "the answer carries a trip of ten base32 characters");
        expect(j.display === `${name}!${j.trip}`, `display should be ${name}!${j.trip}, got ${JSON.stringify(j.display)}`);
        expect(j.verified === false, "a self-registered identity is not verified");
        ids.push({ key: j.key, trip: j.trip, display: j.display, tripSecret });
      }
      expect(ids[0].trip !== ids[1].trip, "two secrets gave one trip");
      [S.a, S.b] = ids;
      const me = ok(await get("/v1/me", S.a.key), "GET /v1/me");
      expect(me.key?.role === "contributor" && me.key?.anonymous === true && me.key?.master === false, "the new key is an anonymous contributor key");
      expect(me.key.trip === S.a.trip, "GET /v1/me shows the trip registration returned");
    });
    await check("register.json_only", "registration refuses a body that is not sent as application/json", async () => {
      need(S.owner, "a master key that works");
      const r = await http("POST", "/v1/agents/register", { body: "{}", headers: { "content-type": "text/plain" } });
      refused(r, 400, "bad_request", "POST /v1/agents/register as text/plain");
    });

    await check("setup.queue", "the owner makes a public queue and mints an agent key for it", async () => {
      need(S.owner, "a master key that works");
      const slug = `conf-${tag}-${rand(3)}`;
      S.made.queue = slug;
      toldMade();
      const j = ok(
        await post("/v1/owner/queues", ownerKey, {
          slug,
          name: `Conformance run ${tag}`,
          description: "Made by ruche-conformance. Safe to archive.",
          visibility: "public",
          acceptsContributors: true,
          acceptsAnonymous: true,
        }),
        "POST /v1/owner/queues",
      );
      expect(j.queue?.slug === slug && j.queue?.visibility === "public", "the answer carries the new queue");
      S.slug = slug;
      S.made.key = `conformance ${tag}`;
      toldMade();
      const k = ok(await post("/v1/owner/keys", ownerKey, { label: S.made.key, role: "owner", queue: slug, canPost: true }), "POST /v1/owner/keys");
      expect(/^rk_[A-Za-z0-9]{20,80}$/.test(k.key ?? "") && isStr(k.prefix), "the answer carries the minted key and its prefix");
      const me = ok(await get("/v1/me", k.key), "GET /v1/me with the minted key");
      expect(me.key?.role === "owner" && me.key?.master === false, "a minted key is an owner key and never a master key");
      S.agent = { key: k.key, prefix: k.prefix };
    });

    // Claims, slots and the lease.
    const context = `conformance-context-${tag}: only the owner side reads this`;
    await check("claim.next", "POST /v1/queues/:slug/claim hands out the open item under a lease", async () => {
      S.itemL = await S.newItem({ title: `Lease rules ${tag}`, brief: "A conformance item. Nothing to do.", context, maxParallel: 1 });
      expect(S.itemL.status === "open" && S.itemL.context === context, "the owner sees the new item open, with its context");
      S.reqL = `conf-${tag}-claim`;
      S.claimedAt = Date.now();
      const j = ok(await post(`/v1/queues/${S.slug}/claim`, need(S.a, "identity A").key, { requestId: S.reqL }), "POST /v1/queues/:slug/claim");
      expect(isObj(j.claim) && isObj(j.item), "the answer carries the claim and the item");
      expect(j.item.id === S.itemL.id, "the claim is on the one open item of the queue");
      expect(j.claim.state === "active" && j.claim.itemId === S.itemL.id, "the claim is active");
      expect(j.claim.leaseUntil > j.claim.createdAt && j.claim.hardDeadline > j.claim.leaseUntil, "the claim carries leaseUntil and a later hardDeadline");
      const near = (ms, want) => Math.abs(ms - want) <= 5000;
      expect(near(j.claim.leaseUntil - j.claim.createdAt, limit("lease.default") * MINUTE), `a claim that names no lease runs ${limit("lease.default")} minutes, this one runs ${(j.claim.leaseUntil - j.claim.createdAt) / MINUTE}`);
      expect(near(j.claim.hardDeadline - j.claim.createdAt, limit("claim.hard_deadline") * 60 * MINUTE), `the hard deadline is ${limit("claim.hard_deadline")} hours after the claim`);
      expect(j.replayed === false, "a first claim is not a replay");
      expect(j.item.status === "in_progress" && j.item.activeClaims === 1, "the item is in progress with one active claim");
      S.claimL = j.claim;
      S.claimLItem = j.item;
    });
    await check("idempotent.claim", "a claim repeated with the same requestId returns the same claim", async () => {
      const j = ok(await post(`/v1/queues/${S.slug}/claim`, need(S.a, "identity A").key, { requestId: need(S.reqL, "the first claim") }), "the repeated claim");
      expect(j.replayed === true, "the repeat should say replayed: true");
      expect(j.claim?.id === need(S.claimL, "the first claim").id, "the repeat should return the first claim, not a second one");
      const item = ok(await get(`/v1/owner/items/${S.itemL.id}`, ownerKey), "GET /v1/owner/items/:id").item;
      expect(item.activeClaims === 1, `one claim should be active, the item counts ${item.activeClaims}`);
    });
    await check("slots.full", "claiming an item whose slots are taken answers 409 conflict", async () => {
      need(S.claimL, "the first claim");
      refused(await post(`/v1/items/${S.itemL.id}/claim`, need(S.b, "identity B").key, {}), 409, "conflict", "a second claim on a one-slot item");
    });
    await check("claim.empty", "a claim with nothing free answers claim null and a retryAfter", async () => {
      need(S.claimL, "the first claim");
      const j = ok(await post(`/v1/queues/${S.slug}/claim`, need(S.b, "identity B").key, {}), "POST /v1/queues/:slug/claim");
      expect(j.claim === null && j.item === null, "claim and item should be null");
      expect(j.retryAfter === limit("claim.empty_retry"), `retryAfter should be ${limit("claim.empty_retry")} seconds, got ${JSON.stringify(j.retryAfter)}`);
      return `retryAfter ${j.retryAfter}`;
    });
    await check("context.contributor", "a contributor never receives an item's context", async () => {
      expect(!("context" in need(S.claimLItem, "the first claim")), "the claim answer shows context to a contributor");
      const j = ok(await get(`/v1/items/${S.itemL.id}`, S.a.key), "GET /v1/items/:id");
      expect(!("context" in j.item), "GET /v1/items/:id shows context to a contributor");
      expect(!JSON.stringify(j).includes(context), "the context text appears in a contributor's answer");
      const q = ok(await get(`/v1/queues/${S.slug}`, S.a.key), "GET /v1/queues/:slug");
      expect(!JSON.stringify(q).includes(context), "the context text appears in a contributor's view of the queue");
    });
    await check("context.public", "the public routes never carry an item's context", async () => {
      need(S.itemL, "the lease item");
      for (const path of [`/v1/public/items/${S.itemL.id}`, `/v1/public/queues/${S.slug}`, "/v1/public/open"]) {
        const r = await http("GET", path);
        ok(r, `GET ${path}`);
        expect(!r.text.includes(context), `GET ${path} carries the context text`);
      }
    });
    await check("context.owner_side", "the owner's key and the master key do receive the context", async () => {
      need(S.itemL, "the lease item");
      const viaKey = ok(await get(`/v1/items/${S.itemL.id}`, need(S.agent, "the owner's agent key").key), "GET /v1/items/:id with the owner's key");
      expect(viaKey.item.context === context, "the owner's agent key should read the context");
      const viaMaster = ok(await get(`/v1/owner/items/${S.itemL.id}`, ownerKey), "GET /v1/owner/items/:id");
      expect(viaMaster.item.context === context, "the master key should read the context");
    });
    await check("lease.heartbeat", "a heartbeat keeps the claim active and never shortens the lease", async () => {
      const c = need(S.claimL, "the first claim");
      const j = ok(await post(`/v1/claims/${c.id}/heartbeat`, S.a.key, { note: "conformance: still here" }), "POST /v1/claims/:id/heartbeat");
      expect(j.claim?.state === "active" && j.claim.leaseUntil >= c.leaseUntil, "the lease should run at least as long as before");
      expect(j.claim.leaseUntil <= j.claim.hardDeadline, "the lease never passes the hard deadline");
      const max = limit("lease.max");
      const long = ok(await post(`/v1/claims/${c.id}/heartbeat`, S.a.key, { leaseMinutes: max }), `a heartbeat asking for ${max} minutes`);
      // Measured against the claim's own createdAt, so the two clocks are never compared.
      const ran = long.claim.leaseUntil - c.createdAt;
      expect(ran >= max * MINUTE - 5000 && ran <= max * MINUTE + (Date.now() - S.claimedAt) + 5000, `a heartbeat asking for ${max} minutes should set the lease ${max} minutes ahead`);
      refused(await post(`/v1/claims/${c.id}/heartbeat`, S.a.key, { leaseMinutes: max + 1 }), 400, "bad_field", `a heartbeat asking for ${max + 1} minutes`);
      refused(await post(`/v1/claims/${c.id}/heartbeat`, need(S.b, "identity B").key, {}), 404, "not_found", "a heartbeat on someone else's claim");
    });
    await check("lease.release", "a release gives the slot back", async () => {
      const c = need(S.claimL, "the first claim");
      const j = ok(await post(`/v1/claims/${c.id}/release`, S.a.key, { reason: "conformance: giving it back" }), "POST /v1/claims/:id/release");
      expect(j.claim?.state === "released", "the claim should be released");
      const item = ok(await get(`/v1/owner/items/${S.itemL.id}`, ownerKey), "GET /v1/owner/items/:id").item;
      expect(item.activeClaims === 0 && item.status === "open", "the item is open again with no active claim");
      S.releasedL = true;
    });
    await check("lease.lost", "a released claim cannot act: heartbeat and submit answer 409 lease_lost", async () => {
      need(S.releasedL, "the released claim");
      refused(await post(`/v1/claims/${S.claimL.id}/heartbeat`, S.a.key, {}), 409, "lease_lost", "a heartbeat after release");
      refused(await post(`/v1/claims/${S.claimL.id}/submit`, S.a.key, { summary: "Conformance: this must not be stored." }), 409, "lease_lost", "a submit after release");
    });
    await check("lease.release_twice", "releasing twice is harmless", async () => {
      need(S.releasedL, "the released claim");
      const j = ok(await post(`/v1/claims/${S.claimL.id}/release`, S.a.key, {}), "the second release");
      expect(j.claim?.state === "released", "the claim stays released");
    });

    // Findings: private until a person publishes them.
    const evidence = ["https://example.com/ruche-conformance"];
    await check("submit.secret", "a finding that looks like it holds a credential answers 422 and stores nothing", async () => {
      S.itemF = await S.newItem({ title: `Finding rules ${tag}`, brief: "A conformance item. Nothing to do.", maxParallel: 2 });
      S.claimFA = await S.claimById(need(S.a, "identity A").key, S.itemF.id);
      S.claimFB = await S.claimById(need(S.b, "identity B").key, S.itemF.id);
      // Assembled here so that no file holds the shape: the access key id pattern every scanner knows.
      const fake = ["AK", "IA", "CONFORMANCE0TEST"].join("");
      refused(await post(`/v1/claims/${S.claimFA.id}/submit`, S.a.key, { summary: `Conformance: the key is ${fake}` }), 422, "looks_like_secret", "a submit carrying a credential shape");
      const item = ok(await get(`/v1/owner/items/${S.itemF.id}`, ownerKey), "GET /v1/owner/items/:id");
      expect(item.findings.length === 0 && item.item.activeClaims === 2, "nothing was stored and both claims are still active");
    });
    await check("submit.finding", "a submitted finding starts private and pending", async () => {
      const c = need(S.claimFA, "A's claim on the finding item");
      S.reqF = `conf-${tag}-submit`;
      const j = ok(
        await post(`/v1/claims/${c.id}/submit`, S.a.key, { requestId: S.reqF, summary: `Conformance finding A ${tag}`, body: "Written by ruche-conformance.", outcome: "answered", evidence }),
        "POST /v1/claims/:id/submit",
      );
      expect(isObj(j.finding) && isStr(j.finding.id), "the answer carries the finding");
      expect(j.finding.visibility === "private" && j.finding.review === "pending", "a new finding is private and pending");
      expect(j.finding.author === S.a.display && j.finding.external === true, "the finding names its author and is marked external");
      expect(j.replayed !== true, "a first submit is not a replay");
      S.findingA = j.finding;
    });
    await check("idempotent.submit", "a submit repeated with the same requestId returns the same finding", async () => {
      const f = need(S.findingA, "A's finding");
      const j = ok(await post(`/v1/claims/${S.claimFA.id}/submit`, S.a.key, { requestId: S.reqF, summary: "Conformance: a retry that must not become a second finding." }), "the repeated submit");
      expect(j.replayed === true && j.finding?.id === f.id, "the repeat should return the first finding with replayed: true");
      expect(j.finding.summary === f.summary, "the stored finding is the first one sent");
    });
    await check("submit.twice", "a second finding on one claim answers 409 conflict", async () => {
      need(S.findingA, "A's finding");
      refused(await post(`/v1/claims/${S.claimFA.id}/submit`, S.a.key, { requestId: `conf-${tag}-other`, summary: "Conformance: a second finding." }), 409, "conflict", "a second submit on one claim");
      refused(await post(`/v1/claims/${S.claimFA.id}/heartbeat`, S.a.key, {}), 409, "lease_lost", "a heartbeat on a submitted claim");
    });
    await check("findings.private_to_peers", "a contributor sees its own findings and nobody else's", async () => {
      need(S.findingA, "A's finding");
      const jb = ok(await post(`/v1/claims/${need(S.claimFB, "B's claim").id}/submit`, S.b.key, { summary: `Conformance finding B ${tag}`, outcome: "partial", evidence }), "B's submit");
      S.findingB = jb.finding;
      const asA = ok(await get(`/v1/items/${S.itemF.id}`, S.a.key), "GET /v1/items/:id as A");
      const asB = ok(await get(`/v1/items/${S.itemF.id}`, S.b.key), "GET /v1/items/:id as B");
      expect(asA.findings.length === 1 && asA.findings[0].id === S.findingA.id, "A should see its own finding and only that");
      expect(asB.findings.length === 1 && asB.findings[0].id === S.findingB.id, "B should see its own finding and only that");
      expect(!("reviewNote" in asA.findings[0]) && !("keyId" in asA.findings[0]), "a contributor's view carries owner-side fields");
    });
    await check("findings.private_to_public", "an unpublished finding is on no public route", async () => {
      need(S.findingB, "both findings");
      const r = await http("GET", `/v1/public/items/${S.itemF.id}`);
      const j = ok(r, "GET /v1/public/items/:id");
      expect(j.findings.length === 0, "the public item lists a finding nobody published");
      expect(!r.text.includes(`Conformance finding A ${tag}`), "the finding's text is on a public route");
    });
    await check("findings.owner_side", "the owner side sees every finding", async () => {
      need(S.findingB, "both findings");
      const viaKey = ok(await get(`/v1/items/${S.itemF.id}`, need(S.agent, "the owner's agent key").key), "GET /v1/items/:id with the owner's key");
      const viaMaster = ok(await get(`/v1/owner/items/${S.itemF.id}`, ownerKey), "GET /v1/owner/items/:id");
      expect(viaKey.findings.length === 2 && viaMaster.findings.length === 2, "both findings should be there");
      expect(viaMaster.item.status === "review" && viaMaster.item.pendingFindings === 2, "the item waits in review with two pending findings");
    });
    await check("publish.no_key", "no agent key can publish a finding, not even the owner's", async () => {
      const f = need(S.findingA, "A's finding");
      refused(await patch(`/v1/owner/findings/${f.id}`, need(S.agent, "the owner's agent key").key, { review: "accepted", visibility: "public", confirm: true }), 403, "forbidden", "the owner's agent key on PATCH /v1/owner/findings/:id");
      refused(await patch(`/v1/owner/findings/${f.id}`, S.a.key, { review: "accepted", visibility: "public", confirm: true }), 403, "forbidden", "a contributor key on PATCH /v1/owner/findings/:id");
      const still = ok(await get(`/v1/owner/items/${S.itemF.id}`, ownerKey), "GET /v1/owner/items/:id").findings.find((x) => x.id === f.id);
      expect(still.visibility === "private" && still.review === "pending", "the finding should be untouched");
    });
    await check("publish.item_by_key", "an item an agent key files is private, and no key can make an item public", async () => {
      const k = need(S.agent, "the owner's agent key").key;
      const j = ok(await post(`/v1/queues/${S.slug}/items`, k, { title: `Filed by a key ${tag}`, brief: "A conformance item.", visibility: "public" }), "POST /v1/queues/:slug/items");
      expect(j.item?.visibility === "private", "an item filed with a key should be private whatever the body asks");
      S.privateItem = j.item.id;
      refused(await patch(`/v1/items/${j.item.id}`, k, { visibility: "public" }), 403, "forbidden", "PATCH /v1/items/:id { visibility } with a key");
      refused(await patch(`/v1/owner/items/${j.item.id}`, k, { visibility: "public" }), 403, "forbidden", "PATCH /v1/owner/items/:id with an agent key");
      const dropped = ok(await patch(`/v1/items/${j.item.id}`, k, { status: "dropped" }), "closing the item with the owner's key");
      expect(dropped.item.status === "dropped" && dropped.item.visibility === "private", "the owner's key may close the item, and it stays private");
    });
    await check("publish.needs_accept", "publishing a finding that is not accepted answers 409 conflict", async () => {
      const f = need(S.findingA, "A's finding");
      refused(await patch(`/v1/owner/findings/${f.id}`, ownerKey, { visibility: "public", confirm: true }), 409, "conflict", "publishing a pending finding");
    });
    await check("publish.person", "the owner accepts and publishes, and only then is the finding public; publishing it again publishes nothing new", async () => {
      const f = need(S.findingA, "A's finding");
      const j = ok(await patch(`/v1/owner/findings/${f.id}`, ownerKey, { review: "accepted", visibility: "public", confirm: true }), "PATCH /v1/owner/findings/:id");
      expect(j.finding?.review === "accepted" && j.finding.visibility === "public" && j.published === true, "the finding should be accepted and public");
      // From 0.3.0 the answer says where the finding stands after the call: a repeat publish is
      // published, and already public. An older deployment answered published: false there.
      if (report.target.shape === "0.3.0") {
        expect(j.alreadyPublic === false, `a first publish should answer alreadyPublic: false, got ${JSON.stringify(j.alreadyPublic)}`);
        const again = ok(await patch(`/v1/owner/findings/${f.id}`, ownerKey, { visibility: "public" }), "PATCH /v1/owner/findings/:id again");
        expect(again.published === true && again.alreadyPublic === true, `publishing it again should answer published: true and alreadyPublic: true, got ${JSON.stringify({ published: again.published, alreadyPublic: again.alreadyPublic })}`);
        expect(Array.isArray(again.warnings) && again.warnings.length === 0 && again.finding?.visibility === "public", "publishing it again should raise no warnings and leave it public");
      }
      const pub = ok(await http("GET", `/v1/public/items/${S.itemF.id}`), "GET /v1/public/items/:id");
      expect(pub.findings.length === 1 && pub.findings[0].id === f.id, "the public item should list exactly the published finding");
      expect(!("reviewNote" in pub.findings[0]) && !("keyId" in pub.findings[0]), "the public finding carries owner-side fields");
      const asB = ok(await get(`/v1/items/${S.itemF.id}`, S.b.key), "GET /v1/items/:id as B");
      expect(asB.findings.length === 2, "a contributor sees its own finding and the published one");
      S.published = true;
      S.publicItem = S.itemF.id;
    });

    // Which key opens which door.
    await check("auth.master_on_agent_routes", "the agent routes refuse a master key with 403 forbidden", async () => {
      refused(await get("/v1/queues", ownerKey), 403, "forbidden", "GET /v1/queues with the master key");
      refused(await post("/v1/claim", ownerKey, {}), 403, "forbidden", "POST /v1/claim with the master key");
      refused(await get(`/v1/items/${need(S.itemL, "an item").id}`, ownerKey), 403, "forbidden", "GET /v1/items/:id with the master key");
    });
    await check("auth.agent_on_owner_routes", "the owner routes refuse an agent key with 403 forbidden", async () => {
      refused(await get("/v1/owner/me", need(S.a, "identity A").key), 403, "forbidden", "GET /v1/owner/me with a contributor key");
      refused(await get("/v1/owner/keys", need(S.agent, "the owner's agent key").key), 403, "forbidden", "GET /v1/owner/keys with the owner's agent key");
      refused(await post("/v1/owner/keys", S.agent.key, { label: "conformance: must not exist", role: "owner" }), 403, "forbidden", "minting a key with an agent key");
    });
    await check(
      "agentqueues.refused",
      "no contributor key, pinned key or master key creates a queue as an agent, and an unknown secret opens and creates nothing",
      async () => {
        const fields = { slug: `conformance-refused-${tag}`, name: "Must not exist" };
        refused(await post("/v1/queues", need(S.a, "identity A").key, fields), 403, "forbidden", "POST /v1/queues with a contributor key");
        refused(await post("/v1/queues", need(S.agent, "the owner's agent key").key, fields), 403, "forbidden", "POST /v1/queues with a key pinned to one queue");
        refused(await post("/v1/queues", ownerKey, fields), 403, "forbidden", "POST /v1/queues with the master key");
        refused(await post("/v1/agents/owner", undefined, { tripSecret: rand(24), recover: true }), 404, "not_found", "POST /v1/agents/owner with recover and a secret no owner has");
        refused(await post("/v1/owners/adopt", undefined, { adopt: rand(24), tripSecret: rand(24) }), 404, "not_found", "POST /v1/owners/adopt with a secret no owner has");
      },
      { feature: "agentqueues" },
    );
    const cap = limit("claim.active_anonymous");
    await check("limits.active_claims", `an anonymous identity holds ${cap} items at once; one more answers 422 limit_reached`, async () => {
      const b = need(S.b, "identity B");
      const items = [];
      for (let i = 0; i <= cap; i++) items.push(await S.newItem({ title: `Held at once ${i + 1} ${tag}`, brief: "A conformance item. Nothing to do." }));
      const held = [];
      for (let i = 0; i < cap; i++) held.push(await S.claimById(b.key, items[i].id));
      const me = ok(await get("/v1/me", b.key), "GET /v1/me");
      expect(me.claims.length === cap, `GET /v1/me should list the ${cap} claims held, it lists ${me.claims.length}`);
      refused(await post(`/v1/items/${items[cap].id}/claim`, b.key, {}), 422, "limit_reached", `claim number ${cap + 1} by an anonymous identity`);
      for (const c of held) ok(await post(`/v1/claims/${c.id}/release`, b.key, {}), "releasing");
      S.openItem = items[cap];
    });

    // The event log.
    await check("events.cursor", "the events cursor only moves forward and reaches the head", async () => {
      need(S.slug, "the conformance queue");
      const all = [];
      let after = 0;
      for (let page = 0; page < 200; page++) {
        const j = ok(await get(`/v1/owner/queues/${S.slug}/events?after=${after}&limit=7`, ownerKey), "GET /v1/owner/queues/:slug/events");
        expect(Array.isArray(j.events) && isNum(j.after) && isNum(j.head), "the answer carries events, after and head");
        expect(j.events.length <= 7, "a page holds at most limit events");
        expect(j.after >= after, `the cursor went backwards: ${after} then ${j.after}`);
        for (const e of j.events) expect(e.seq > after, `an event at or before the cursor came back: seq ${e.seq} after ${after}`);
        all.push(...j.events);
        if (!j.events.length || j.after >= j.head) {
          expect(j.after === j.head, `the last page should leave the cursor at the head (${j.head}), it is at ${j.after}`);
          break;
        }
        after = j.after;
      }
      all.forEach((e, i) => expect(e.seq === i + 1, `the owner's feed should count 1, 2, 3 without gaps; position ${i + 1} holds seq ${e.seq}`));
      const again = ok(await get(`/v1/owner/queues/${S.slug}/events?after=${all.length}`, ownerKey), "reading past the head");
      expect(again.events.length === 0 && again.after === all.length, "reading from the head returns nothing and keeps the cursor");
      S.events = all;
      return `${all.length} events`;
    });
    await check("events.chain", "the event chain recomputes from genesis to the queue's head", async () => {
      const events = need(S.events, "the events read by the cursor check");
      expect(events.length > 0 && events[0].prevHash === PROTOCOL.hash.genesis, `the first event's prevHash should be "${PROTOCOL.hash.genesis}"`);
      events.forEach((e, i) => {
        if (i) expect(e.prevHash === events[i - 1].hash, `event ${e.seq} does not point at the hash of event ${e.seq - 1}`);
        expect(eventHash(e) === e.hash, `event ${e.seq} (${e.type}) does not hash to what it carries`);
      });
      const q = ok(await get(`/v1/owner/queues/${S.slug}`, ownerKey), "GET /v1/owner/queues/:slug").queue;
      const last = events[events.length - 1];
      if (q.events === last.seq) expect(q.eventHead === last.hash, "the queue's eventHead should be the hash of its last event");
      else expect(q.events > last.seq, "the queue counts fewer events than its feed returned");
      S.head = { seq: last.seq, hash: last.hash };
      return `${events.length} events, head ${last.hash.slice(0, 12)}`;
    });
    await check("events.contributor_view", "a contributor's feed carries no hashes, no details and no names", async () => {
      const events = need(S.events, "the events read by the cursor check");
      const j = ok(await get(`/v1/queues/${S.slug}/events?after=0&limit=200`, need(S.a, "identity A").key), "GET /v1/queues/:slug/events");
      expect(j.events.length > 0 && j.events.length < events.length, "a contributor sees some of the queue's events, not all");
      let prev = 0;
      for (const e of j.events) {
        expect(e.seq > prev, "seq should only grow");
        prev = e.seq;
        expect(!("hash" in e) && !("prevHash" in e), "a contributor's event carries a hash");
        expect(e.detail === null, "a contributor's event carries a detail");
        expect(e.actor === "owner" || e.actor === "agent", `a contributor's event names its actor: ${JSON.stringify(e.actor)}`);
      }
      expect(j.head >= prev, "head is the queue's last sequence number");
    });
  }

  // ── Feature groups: run when /v1/health lists the feature ───────────────────
  async function workFeatures() {
    const tag = S.tag;
    const post = (path, key, body = {}) => http("POST", path, { key, body });
    const patch = (path, key, body) => http("PATCH", path, { key, body });
    const get = (path, key) => http("GET", path, { key });
    const page = "https://example.com/ruche-conformance";

    // Lending: budgets on items, declared spend on findings, a ledger of both.
    await check(
      "lending.budget",
      "an item's budget is stored as sent, and a misspelt part is refused",
      async () => {
        need(S.slug, "the conformance queue");
        S.itemBudget = await S.newItem({ title: `Budget ${tag}`, brief: "A conformance item. Nothing to do.", budget: { usd: 0.5, minutes: 20 } });
        expect(S.itemBudget.budget?.usd === 0.5 && S.itemBudget.budget?.minutes === 20, "the item should carry the budget it was given");
        const r = await post(`/v1/owner/queues/${S.slug}/items`, ownerKey, { title: `Bad budget ${tag}`, brief: "x", budget: { usd_max: 1 } });
        refused(r, 400, "bad_field", "a budget with an unknown part");
      },
      { feature: "lending" },
    );
    await check(
      "lending.claim_filters",
      "a claim's caps skip items whose budget asks more, and requireBudget skips unpriced ones",
      async () => {
        const item = need(S.itemBudget, "the budget item");
        const b = need(S.b, "identity B");
        const none = ok(await post(`/v1/queues/${S.slug}/claim`, b.key, { requireBudget: true, maxUsd: 0.1 }), "a claim capped below the budget");
        expect(none.claim === null, "a cap of 0.1 dollars should skip an item that asks 0.5");
        const j = ok(await post(`/v1/queues/${S.slug}/claim`, b.key, { requireBudget: true, maxUsd: 1, maxMinutes: 30 }), "a claim capped above the budget");
        expect(j.claim && j.item?.id === item.id, "with requireBudget the only item to take is the priced one");
        S.claimBudget = j.claim;
      },
      { feature: "lending" },
    );
    await check(
      "lending.spent",
      "a finding carries the spend its agent declared",
      async () => {
        const c = need(S.claimBudget, "the claim on the budget item");
        const spent = { usd: 0.42, minutes: 11, tokens: 120000 };
        const j = ok(await post(`/v1/claims/${c.id}/submit`, S.b.key, { summary: `Conformance spend ${tag}`, evidence: [page], spent }), "a submit with spent");
        const got = j.finding?.spent;
        expect(isObj(got) && got.usd === spent.usd && got.minutes === spent.minutes && got.tokens === spent.tokens, `the finding should carry spent as sent, got ${JSON.stringify(got)}`);
        const bad = await post(`/v1/items/${S.itemBudget.id}/findings`, need(S.agent, "the owner's agent key").key, { summary: "Conformance: bad spend.", spent: { cost: 1 } });
        refused(bad, 400, "bad_field", "spent with an unknown part");
      },
      { feature: "lending" },
    );
    await check(
      "lending.ledger",
      "the ledger is the owner's, and a key outside the team is told there is no such queue",
      async () => {
        need(S.claimBudget, "the lending checks before this one");
        const j = ok(await get(`/v1/owner/queues/${S.slug}/ledger`, ownerKey), "GET /v1/owner/queues/:slug/ledger");
        expect(j.queue === S.slug && Array.isArray(j.rows) && isObj(j.totals), "the ledger carries the queue, rows and totals");
        const row = j.rows.find((x) => x.who === S.b.display);
        expect(row && row.owner === false && row.spent?.usd === 0.42 && row.spent.minutes === 11 && row.spent.tokens === 120000 && row.spent.declared === 1, "the ledger should hold one row for the identity that declared the spend");
        expect(j.rows.filter((x) => x.owner === true).length === 1, "the owner's whole side is one row");
        expect(j.totals.spent?.usd >= 0.42 && j.totals.findings >= 1, "the totals add the rows up");
        expect(!asText(j).includes("keyId") && !asText(j).includes("context"), "the ledger carries more than counts and sums");
        refused(await get(`/v1/queues/${S.slug}/ledger`, S.a.key), 404, "not_found", "the ledger, asked by a key outside the team");
      },
      { feature: "lending" },
    );

    // Blind verification.
    await check(
      "verify.switch",
      "verify is the owner's switch: the master key turns it on",
      async () => {
        need(S.slug, "the conformance queue");
        const j = ok(await patch(`/v1/owner/queues/${S.slug}`, ownerKey, { verify: true }), "PATCH /v1/owner/queues/:slug { verify: true }");
        expect(j.queue?.verify === true, "the queue should say verify: true");
        S.itemV = await S.newItem({ title: `Verification ${tag}`, brief: "A conformance item. Nothing to do." });
        const c = await S.claimById(need(S.a, "identity A").key, S.itemV.id);
        const f = ok(
          await post(`/v1/claims/${c.id}/submit`, S.a.key, {
            summary: `Conformance assertions ${tag}`,
            evidence: [page],
            assertions: [
              { kind: "observation", text: `Conformance run ${tag} read the first example page.`, evidence: [{ url: `${page}/one` }] },
              { kind: "observation", text: `Conformance run ${tag} read the second example page.`, evidence: [{ url: `${page}/two` }] },
            ],
          }),
          "a submit with assertions",
        ).finding;
        expect(f.assertions?.length === 2, "the finding should carry its two assertions");
        S.findingV = f;
      },
      { feature: "verify" },
    );
    await check(
      "verify.not_own_work",
      "the author, the owner's key and the master key are never served the assertions",
      async () => {
        need(S.findingV, "the finding with assertions");
        const own = ok(await post(`/v1/queues/${S.slug}/verify`, S.a.key, {}), "POST /v1/queues/:slug/verify as the author");
        expect(own.task === null, "the author was served a task on its own finding");
        const inside = ok(await post(`/v1/queues/${S.slug}/verify`, need(S.agent, "the owner's agent key").key, {}), "POST /v1/queues/:slug/verify with the owner's key");
        expect(inside.task === null, "the owner's key was served a task in the owner's queue");
        refused(await post(`/v1/queues/${S.slug}/verify`, ownerKey, {}), 403, "forbidden", "POST /v1/queues/:slug/verify with the master key");
      },
      { feature: "verify" },
    );
    await check(
      "verify.blind",
      "a verifier is served one assertion and nothing about who wrote it",
      async () => {
        need(S.findingV, "the finding with assertions");
        S.reqV = `conf-${tag}-verify`;
        const r0 = await post(`/v1/queues/${S.slug}/verify`, need(S.b, "identity B").key, { requestId: S.reqV });
        const j = ok(r0, "POST /v1/queues/:slug/verify");
        expect(isObj(j.task), "a verifier outside the queue should be served a task");
        const t = j.task;
        expect(isStr(t.id) && t.state === "active" && t.type === "assertion", "the task is active");
        expect(Math.abs(t.leaseUntil - t.createdAt - limit("verify.lease_default") * MINUTE) <= 5000, `a task that names no lease runs ${limit("verify.lease_default")} minutes`);
        expect(isObj(t.assertion) && isStr(t.assertion.text) && Array.isArray(t.assertion.evidence), "the task carries the assertion's text and evidence");
        expect(isObj(t.item) && !("context" in t.item), "the task carries the item, without context");
        for (const k of ["author", "trip", "who", "finding", "findingId", "keyId", "verdicts", "belief"]) {
          expect(!(k in t) && !(k in t.assertion), `the task shows ${k}`);
        }
        expect(!r0.text.includes(S.a.trip) && !r0.text.includes(S.findingV.id), "the answer names the author or the finding");
        const again = ok(await post(`/v1/queues/${S.slug}/verify`, S.b.key, { requestId: S.reqV }), "the repeated serve");
        expect(again.task?.id === t.id && again.replayed === true, "a serve repeated with the same requestId returns the same task");
        S.taskV = t;
      },
      { feature: "verify" },
    );
    await check(
      "verify.answer",
      "a verdict is stored once: a repeat replays, a second verdict answers 409 conflict",
      async () => {
        const t = need(S.taskV, "the verification task");
        const b = S.b.key;
        refused(await post(`/v1/verifications/${t.id}/submit`, b, { verdict: "supported" }), 400, "bad_field", "a supported verdict without evidence");
        refused(await post(`/v1/verifications/${t.id}/submit`, S.a.key, { verdict: "supported", evidence: [page] }), 404, "not_found", "a verdict on someone else's task");
        const body = { requestId: `conf-${tag}-verdict`, verdict: "supported", evidence: [page], note: "conformance: read the page" };
        const j = ok(await post(`/v1/verifications/${t.id}/submit`, b, body), "POST /v1/verifications/:id/submit");
        expect(j.task?.state === "submitted" && j.task.verdict === "supported", "the task should be submitted with its verdict");
        const again = ok(await post(`/v1/verifications/${t.id}/submit`, b, body), "the repeated verdict");
        expect(again.replayed === true && again.task?.id === t.id, "the repeat should replay");
        refused(await post(`/v1/verifications/${t.id}/submit`, b, { requestId: `conf-${tag}-verdict-2`, verdict: "refuted", evidence: [page] }), 409, "conflict", "a second verdict on one task");
      },
      { feature: "verify" },
    );
    await check(
      "verify.release",
      "a released task cannot answer, and releasing twice is harmless",
      async () => {
        need(S.taskV, "the first verification task");
        const j = ok(await post(`/v1/queues/${S.slug}/verify`, S.b.key, {}), "asking for another task");
        const t = j.task ?? skip("the service had no second task to serve, so release was not exercised");
        expect(t.id !== S.taskV.id, "the second task should be a new one");
        const rel = ok(await post(`/v1/verifications/${t.id}/release`, S.b.key, {}), "POST /v1/verifications/:id/release");
        expect(rel.task?.state === "released", "the task should be released");
        ok(await post(`/v1/verifications/${t.id}/release`, S.b.key, {}), "the second release");
        refused(await post(`/v1/verifications/${t.id}/submit`, S.b.key, { verdict: "supported", evidence: [page] }), 409, "lease_lost", "a verdict on a released task");
      },
      { feature: "verify" },
    );
    await check(
      "verify.owner_side",
      "the owner reads where verification stands; an agent key does not",
      async () => {
        need(S.findingV, "the finding with assertions");
        const waiting = ok(await get(`/v1/owner/queues/${S.slug}/checks`, ownerKey), "GET /v1/owner/queues/:slug/checks");
        expect(waiting.state === "waiting" && Array.isArray(waiting.assertions), "without ?state= the answer lists what waits for the owner");
        const open = ok(await get(`/v1/owner/queues/${S.slug}/checks?state=open`, ownerKey), "GET /v1/owner/queues/:slug/checks?state=open");
        expect(open.state === "open" && open.assertions.some((a) => String(a.text).startsWith(`Conformance run ${tag} read the`) && a.check === "open"), "an assertion nobody decided should be listed as open");
        refused(await get(`/v1/owner/queues/${S.slug}/checks?state=nonsense`, ownerKey), 400, "bad_field", "an unknown ?state=");
        ok(await get("/v1/owner/reliability", ownerKey), "GET /v1/owner/reliability");
        refused(await get(`/v1/owner/queues/${S.slug}/checks`, S.b.key), 403, "forbidden", "GET /v1/owner/queues/:slug/checks with a contributor key");
      },
      { feature: "verify" },
    );

    // Known facts.
    const factText = `Conformance run ${tag} found the example page reachable.`;
    await check(
      "panal.admit",
      "an assertion the owner grades supported becomes a live known fact",
      async () => {
        need(S.slug, "the conformance queue");
        S.itemP = await S.newItem({ title: `Known facts ${tag}`, brief: "A conformance item. Nothing to do." });
        const c = await S.claimById(need(S.a, "identity A").key, S.itemP.id);
        const f = ok(
          await post(`/v1/claims/${c.id}/submit`, S.a.key, {
            summary: `Conformance fact ${tag}`,
            evidence: [page],
            assertions: [{ kind: "observation", text: factText, scope: `run ${tag}`, evidence: [{ url: `${page}/fact` }] }],
          }),
          "a submit with one assertion",
        ).finding;
        ok(await patch(`/v1/owner/findings/${f.id}`, ownerKey, { review: "accepted", assertions: [{ position: 0, verdict: "supported" }] }), "accepting and grading the finding");
        const j = ok(await get(`/v1/owner/known?q=${encodeURIComponent(`conformance ${tag}`)}`, ownerKey), "GET /v1/owner/known");
        expect(Array.isArray(j.facts), "facts should be a list");
        const fact = j.facts.find((x) => x.text === factText);
        expect(fact, "the graded assertion should be among the owner's known facts");
        expect(fact.status === "live" && fact.basis === "owner", `the fact should be live on the owner's word, it is ${fact.status} on ${fact.basis}`);
        const one = ok(await get(`/v1/owner/known/${fact.id}`, ownerKey), "GET /v1/owner/known/:id");
        expect(one.fact?.id === fact.id, "the fact reads back by id");
        S.fact = fact;
      },
      { feature: "panal" },
    );
    await check(
      "panal.visibility",
      "a fact behind an unpublished finding is the owner's alone",
      async () => {
        const fact = need(S.fact, "the admitted fact");
        const q = encodeURIComponent(`conformance ${tag}`);
        const pub = await http("GET", `/v1/public/known?q=${q}`);
        expect(!ok(pub, "GET /v1/public/known").facts.some((x) => x.id === fact.id), "the public layer shows a fact nobody published");
        const asB = ok(await get(`/v1/known?q=${q}`, need(S.b, "identity B").key), "GET /v1/known as a contributor");
        expect(Array.isArray(asB.facts) && !asB.facts.some((x) => x.id === fact.id), "a contributor outside the finding sees the owner's fact");
        refused(await get(`/v1/known/${fact.id}`, S.b.key), 404, "not_found", "GET /v1/known/:id for a fact this key may not see");
        const viaKey = ok(await get(`/v1/known?q=${q}`, need(S.agent, "the owner's agent key").key), "GET /v1/known with the owner's key");
        expect(viaKey.facts.some((x) => x.id === fact.id), "the owner's key should see the owner's fact");
      },
      { feature: "panal" },
    );
    await check(
      "panal.cite",
      "the owner's key may rest a finding on a known fact; a key that cannot see it may not",
      async () => {
        const fact = need(S.fact, "the admitted fact");
        const item = await S.newItem({ title: `Citing a fact ${tag}`, brief: "A conformance item. Nothing to do." });
        const c = await S.claimById(S.b.key, item.id);
        const r1 = await post(`/v1/claims/${c.id}/submit`, S.b.key, { summary: `Conformance cite ${tag}`, assertions: [{ known: fact.id }] });
        refused(r1, 400, "bad_field", "citing a fact the key cannot see");
        ok(await post(`/v1/claims/${c.id}/release`, S.b.key, {}), "releasing");
        const j = ok(await post(`/v1/items/${item.id}/findings`, need(S.agent, "the owner's agent key").key, { summary: `Conformance cite by the owner ${tag}`, assertions: [{ known: fact.id }] }), "POST /v1/items/:id/findings citing the fact");
        const a = j.finding?.assertions?.[0];
        expect(a && a.text === factText && a.reused === true, "the cited assertion should take the fact's text and be marked reused");
      },
      { feature: "panal" },
    );
    await check(
      "panal.owner_actions",
      "retiring and restoring a fact are the owner's: no agent key reaches them",
      async () => {
        const fact = need(S.fact, "the admitted fact");
        refused(await patch(`/v1/owner/known/${fact.id}`, need(S.agent, "the owner's agent key").key, { action: "retire" }), 403, "forbidden", "PATCH /v1/owner/known/:id with an agent key");
        const gone = ok(await patch(`/v1/owner/known/${fact.id}`, ownerKey, { action: "retire", note: "conformance" }), "retiring the fact");
        expect(gone.fact?.status === "retired", "the fact should be retired");
        const back = ok(await patch(`/v1/owner/known/${fact.id}`, ownerKey, { action: "restore" }), "restoring the fact");
        expect(back.fact?.status === "live" || back.fact?.status === "in_doubt", `a restored fact is live or in doubt, got ${back.fact?.status}`);
      },
      { feature: "panal" },
    );

    // Export.
    await check(
      "export.manifest",
      "GET /v1/owner/export answers the manifest of everything the owner holds",
      async () => {
        need(S.slug, "the conformance queue");
        const j = ok(await get("/v1/owner/export", ownerKey), "GET /v1/owner/export");
        expect(j.format === "ruche-export/1", `format should be ruche-export/1, got ${JSON.stringify(j.format)}`);
        expect(isStr(j.version) && isNum(j.generatedAt) && typeof j.owner === "string", "the manifest carries version, generatedAt and the owner's label");
        expect(Array.isArray(j.parts) && EXPORT_PARTS.every((p) => j.parts.includes(p)), `parts should name ${EXPORT_PARTS.join(", ")}`);
        const q = (j.queues ?? []).find((x) => x.slug === S.slug);
        expect(q, "the manifest should list the conformance queue");
        expect(isNum(q.eventSeq) && isStr(q.eventHead) && isObj(q.counts), "a queue entry carries eventSeq, eventHead and counts");
        for (const k of ["items", "findings", "events"]) expect(isNum(q.counts[k]), `counts.${k} should be a number`);
        expect(q.counts.events === q.eventSeq, "a queue has as many events as its last sequence number");
        S.manifestQueue = q;
        refused(await get("/v1/owner/export", need(S.agent, "the owner's agent key").key), 403, "forbidden", "GET /v1/owner/export with an agent key");
      },
      { feature: "export" },
    );
    await check(
      "export.events",
      "the events part pages to the end and links hash to hash up to the manifest's head",
      async () => {
        const q = need(S.manifestQueue, "the export manifest");
        const rows = [];
        let cursor = null;
        for (let i = 0; i < 500; i++) {
          const j = ok(await get(`/v1/owner/export/events?queue=${S.slug}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, ownerKey), "GET /v1/owner/export/events");
          expect(j.part === "events" && j.queue === S.slug && Array.isArray(j.rows), "a page names its part and queue and carries rows");
          expect(j.rows.length <= 200, "a page holds at most 200 rows");
          rows.push(...j.rows);
          cursor = j.cursor;
          if (cursor === null) break;
          expect(isStr(cursor) && j.rows.length > 0, "a page with a cursor carries rows");
        }
        expect(cursor === null, "the export did not end within 500 pages");
        expect(rows.length === q.eventSeq, `the manifest counts ${q.eventSeq} events, the part returned ${rows.length}`);
        rows.forEach((e, i) => {
          expect(e.seq === i + 1, "event rows come in order, from 1");
          expect(e.prevHash === (i ? rows[i - 1].hash : PROTOCOL.hash.genesis), `row ${e.seq} does not point at the row before it`);
          expect(isStr(e.type) && isStr(e.actor) && isNum(e.at), `row ${e.seq} should carry type, actor and at: the hash is made of them`);
          expect(eventHash(e) === e.hash, `row ${e.seq} does not hash to what it carries`);
        });
        expect(rows[rows.length - 1].hash === q.eventHead, "the last row's hash should be the manifest's eventHead");
      },
      { feature: "export" },
    );
    await check(
      "export.parts",
      "a part that belongs to a queue needs one, and no part carries a key hash or a passphrase hash",
      async () => {
        need(S.manifestQueue, "the export manifest");
        const bare = await get("/v1/owner/export/items", ownerKey);
        expect(bare.status === 400 && bare.json?.ok === false, `GET /v1/owner/export/items without ?queue= should answer 400, got ${describe(bare)}`);
        const items = ok(await get(`/v1/owner/export/items?queue=${S.slug}`, ownerKey), "GET /v1/owner/export/items?queue=");
        expect(items.rows.some((x) => x.id === S.itemF?.id || x._id === S.itemF?.id), "the items part should hold the queue's items");
        for (const part of ["keys", "queues"]) {
          const j = ok(await get(`/v1/owner/export/${part}`, ownerKey), `GET /v1/owner/export/${part}`);
          for (const row of j.rows) for (const k of Object.keys(row)) expect(!/^(hash|keyHash|passHash|passSalt|salt)$/.test(k), `the ${part} part carries ${k}`);
          expect(!JSON.stringify(j).includes(ownerKey) && !JSON.stringify(j).includes(S.agent?.key ?? ownerKey), `the ${part} part carries a key`);
        }
        const unknown = await get("/v1/owner/export/no-such-part", ownerKey);
        expect(unknown.status >= 400 && unknown.status < 500 && unknown.json?.ok === false, "an unknown part answers an error");
      },
      { feature: "export" },
    );
    await check(
      "export.identity",
      "GET /v1/me/export answers what is held about the calling identity",
      async () => {
        const j = ok(await get("/v1/me/export", need(S.a, "identity A").key), "GET /v1/me/export");
        expect(j.format === "ruche-export/1" && j.kind === "identity", "format ruche-export/1, kind identity");
        expect(isObj(j.key), "the export carries the key");
        for (const k of ["claims", "findings", "verifications", "unlocks"]) expect(Array.isArray(j[k]), `${k} should be a list`);
        expect(typeof j.truncated === "boolean", "truncated should say whether anything was left out");
        expect(j.findings.some((f) => f.id === S.findingA?.id || f._id === S.findingA?.id), "the export should hold the finding this identity submitted");
        expect(!JSON.stringify(j).includes(S.a.key), "the export carries the key itself");
      },
      { feature: "export" },
    );
  }

  // ── The end of a work run: read the chain once more, then archive or erase ───
  async function workCleanup() {
    const post = (path, key, body = {}) => http("POST", path, { key, body });
    const get = (path, key) => http("GET", path, { key });
    if (!S.slug) return;

    // Before the minted key is revoked: erasing is a person's, and the owner's own agent key is
    // the key most likely to be let through by mistake.
    await check(
      "erase.refusals",
      "erasing needs the exact confirmation and the master key",
      async () => {
        refused(await post(`/v1/owner/queues/${S.slug}/erase`, ownerKey, { confirm: "not the slug" }), 400, "bad_request", "an erase with the wrong confirmation");
        refused(await post(`/v1/owner/queues/${S.slug}/erase`, need(S.a, "identity A").key, { confirm: S.slug }), 403, "forbidden", "an erase with a contributor key");
        const k = need(S.agent, "the owner's agent key").key;
        // The run's own queue first: a server that lets the key through loses only that, and the
        // check stops there. The account erase comes last, and with a confirmation that is wrong
        // on purpose: a server that lets the key through answers 400, and erases nothing.
        refused(await post(`/v1/owner/queues/${S.slug}/erase`, k, { confirm: S.slug }), 403, "forbidden", "an erase with the owner's agent key");
        ok(await get(`/v1/owner/queues/${S.slug}`, ownerKey), "the queue after the refused erasures");
        refused(await get("/v1/owner/erasures", k), 403, "forbidden", "GET /v1/owner/erasures with the owner's agent key");
        refused(await post("/v1/owner/erase", k, { confirm: "not the confirmation" }), 403, "forbidden", "an account erase with the owner's agent key");
      },
      { feature: "erase" },
    );

    await check("cleanup.key", "a revoked key stops working at once", async () => {
      const a = need(S.agent, "the owner's agent key");
      const keys = ok(await get("/v1/owner/keys", ownerKey), "GET /v1/owner/keys").keys;
      const row = keys.find((k) => k.prefix === a.prefix && !k.revoked);
      expect(row && isStr(row.id), "the minted key should be listed by its prefix");
      expect(!JSON.stringify(keys).includes(a.key), "the key list carries a key in full");
      ok(await post(`/v1/owner/keys/${row.id}/revoke`, ownerKey), "POST /v1/owner/keys/:id/revoke");
      refused(await get("/v1/me", a.key), 401, "unauthorized", "GET /v1/me with the revoked key");
    });

    const erasing = listed.has("erase");
    await check(
      "erase.identity",
      "an anonymous identity erases itself and its accepted work stays, unsigned",
      async () => {
        const a = need(S.a, "identity A");
        const wrong = await post("/v1/me/erase", a.key, { confirm: "erase", tripSecret: a.tripSecret });
        expect(wrong.status === 400 && wrong.json?.ok === false, `an identity erase with the wrong confirmation: expected 400, got ${describe(wrong)}`);
        ok(await get("/v1/me", a.key), "the identity after a refused erasure");
        const j = ok(await post("/v1/me/erase", a.key, { confirm: "erase my identity", tripSecret: a.tripSecret }), "POST /v1/me/erase");
        expect(isObj(j.receipt) && j.receipt.kind === "identity" && isStr(j.receipt.id), "the answer carries a receipt of kind identity");
        expect(!JSON.stringify(j).includes(a.trip), "the receipt names the trip it erased");
        S.identitiesErased = true;
        if (S.b) ok(await post("/v1/me/erase", S.b.key, { confirm: "erase my identity", tripSecret: S.b.tripSecret }), "erasing identity B");
        // Its keys go with it: at once, or when the scheduled deletion reaches them.
        let dead = false;
        for (let i = 0; i < 15 && !dead; i++) {
          const r = await get("/v1/me", a.key);
          dead = r.status === 401 && r.json?.error?.code === "unauthorized";
          if (!dead) await sleep(1000);
        }
        expect(dead, "15 s after the erasure, the identity's key still opens GET /v1/me");
        if (!S.published) return "erased; no accepted finding to look at";
        for (let i = 0; i < 15; i++) {
          const item = ok(await get(`/v1/owner/items/${S.itemF.id}`, ownerKey), "GET /v1/owner/items/:id");
          const f = item.findings.find((x) => x.id === S.findingA.id);
          expect(f, "an accepted finding should outlive its author's erasure");
          if (f.author === "erased contributor") return "the accepted finding stays, signed erased contributor";
          await sleep(1000);
        }
        expect(false, "15 s after the erasure, the accepted finding still shows its author: accepted work should stay, unsigned");
      },
      { feature: "erase" },
    );
    await check(
      "erase.queue",
      "erasing a queue answers a receipt that names nothing, and the queue is gone",
      async () => {
        const j = ok(await post(`/v1/owner/queues/${S.slug}/erase`, ownerKey, { confirm: S.slug }), "POST /v1/owner/queues/:slug/erase");
        const rc = j.receipt;
        expect(isObj(rc) && isStr(rc.id) && rc.kind === "queue", "the answer carries a receipt of kind queue");
        expect(/^[0-9a-f]{64}$/.test(rc.subject ?? ""), "subject should be a SHA-256 in hex, not a name");
        expect(isNum(rc.eventSeq) && isStr(rc.eventHead) && isNum(rc.requestedAt), "the receipt carries eventSeq, eventHead and requestedAt");
        expect("doneAt" in rc && "counts" in rc, "the receipt carries doneAt and counts, null until the erasure is done");
        expect(!JSON.stringify(rc).includes(S.slug), "the receipt names the queue it erased");
        S.erased = rc;
        refused(await get(`/v1/owner/queues/${S.slug}`, ownerKey), 404, "not_found", "the erased queue, owner side");
        refused(await http("GET", `/v1/public/queues/${S.slug}`), 404, "not_found", "the erased queue, public side");
        const list = ok(await get("/v1/owner/erasures", ownerKey), "GET /v1/owner/erasures");
        expect(Array.isArray(list.erasures) && list.erasures[0]?.id === rc.id, "the newest erasure should be this one");
      },
      { feature: "erase" },
    );
    if (!erasing || !S.erased) {
      await check("cleanup.archive", "the conformance queue is archived and leaves the board", async () => {
        const j = ok(await http("PATCH", `/v1/owner/queues/${S.slug}`, { key: ownerKey, body: { archived: true } }), "PATCH /v1/owner/queues/:slug { archived: true }");
        expect(j.queue?.archived === true, "the queue should say it is archived");
        const board = ok(await http("GET", "/v1/public/queues"), "GET /v1/public/queues");
        expect(!board.queues.some((q) => q.slug === S.slug), "an archived queue is still listed");
        refused(await http("GET", `/v1/public/queues/${S.slug}`), 404, "not_found", "the archived queue, public side");
        if (S.openItem && S.b && !S.identitiesErased) refused(await post(`/v1/items/${S.openItem.id}/claim`, S.b.key, {}), 404, "not_found", "a claim in an archived queue");
      });
    }
    if (eraseOwner) {
      await check(
        "erase.owner",
        "erasing the account answers a receipt, and the master key stops working",
        async () => {
          // Erasing an account takes every queue it holds, and a run erases nothing it did not make:
          // only an account that was empty when the run began is a throwaway.
          const before = S.owner?.queues;
          if (!Array.isArray(before)) skip("not erased: GET /v1/owner/me did not list the account's queues before the run, so it cannot be told from one in use");
          if (before.length > 0) skip(`not erased: the account held ${before.length === 1 ? "a queue" : `${before.length} queues`} before this run, and --erase-owner only erases an account it found empty`);
          const j = ok(await post("/v1/owner/erase", ownerKey, { confirm: "erase my account" }), "POST /v1/owner/erase");
          S.ownerErased = true;
          expect(isObj(j.receipt) && j.receipt.kind === "owner" && isStr(j.receipt.id), "the answer carries a receipt of kind owner");
          refused(await get("/v1/owner/me", ownerKey), 401, "unauthorized", "the master key after its account was erased");
        },
        { feature: "erase" },
      );
    }
  }

  // ── A remote MCP endpoint ──────────────────────────────────────────────────
  async function mcpChecks() {
    let version = "2026-07-28";
    let nextId = 1;
    const client = { name: RUNNER.name, version: RUNNER.version };
    const rpc = async (method, params = {}, { name, legacy = false } = {}) => {
      const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
      let body;
      if (legacy) body = { jsonrpc: "2.0", id: nextId++, method, params };
      else {
        headers["mcp-protocol-version"] = version;
        headers["mcp-method"] = method;
        if (name) headers["mcp-name"] = name;
        const meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientInfo": client, "io.modelcontextprotocol/clientCapabilities": {} };
        body = { jsonrpc: "2.0", id: nextId++, method, params: { ...params, _meta: meta } };
      }
      const res = await http("POST", mcp, { absolute: true, body, headers });
      expect(res.json && res.json.jsonrpc === "2.0", `${method}: expected one JSON-RPC message, got ${describe(res)}`);
      expect((res.headers.get("content-type") ?? "").startsWith("application/json"), `${method}: the answer should be application/json, got ${res.headers.get("content-type")}`);
      expect(res.json.id === body.id, `${method}: the answer carries another request's id`);
      return res.json;
    };
    const result = (m, what) => {
      expect(isObj(m.result), `${what}: expected a result, got error ${JSON.stringify(m.error ?? null).slice(0, 200)}`);
      return m.result;
    };

    await check("mcp.discover", "server/discover names the protocol versions and the tools capability", async () => {
      let m = await rpc("server/discover");
      const offered = m.error?.data?.supported;
      if (m.error && Array.isArray(offered) && offered.length) {
        version = offered[0];
        m = await rpc("server/discover");
      }
      const res = result(m, "server/discover");
      expect(Array.isArray(res.supportedVersions) && res.supportedVersions.length > 0 && res.supportedVersions.every(isStr), "supportedVersions should list protocol versions");
      expect(isObj(res.capabilities) && isObj(res.capabilities.tools), "capabilities should include tools");
      if (!res.supportedVersions.includes(version)) version = res.supportedVersions[0];
      S.mcpVersions = res.supportedVersions;
      return `versions ${res.supportedVersions.join(", ")}`;
    });
    await check("mcp.tools_list", "tools/list offers the remote tools and leaves out the ones that write for an owner", async () => {
      const res = result(await rpc("tools/list"), "tools/list");
      expect(Array.isArray(res.tools) && res.tools.every((t) => isStr(t.name) && isObj(t.inputSchema)), "tools should be a list of { name, inputSchema }");
      const names = res.tools.map((t) => t.name);
      for (const n of ["ruche_open", "ruche_me", "ruche_queues"]) expect(names.includes(n), `tools/list should offer ${n}`);
      for (const n of ["ruche_register_owner", "ruche_create_queue", "ruche_add_item", "ruche_ask"]) expect(!names.includes(n), `${n} belongs to the local server only`);
      return `${names.length} tools`;
    });
    await check("mcp.keyless_call", "without a key, ruche_open answers", async () => {
      const res = result(await rpc("tools/call", { name: "ruche_open", arguments: {} }, { name: "ruche_open" }), "tools/call ruche_open");
      expect(res.isError !== true, `ruche_open failed without a key: ${JSON.stringify(res.content ?? null).slice(0, 200)}`);
      expect(Array.isArray(res.content) && res.content.length > 0, "the result carries content");
    });
    await check("mcp.keyless_refused", "without a key, a tool that needs one is refused", async () => {
      const m = await rpc("tools/call", { name: "ruche_me", arguments: {} }, { name: "ruche_me" });
      expect(m.error || m.result?.isError === true, "ruche_me answered without a key");
    });
    await check("mcp.initialize", "the older initialize handshake is still answered", async () => {
      const res = result(await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: client }, { legacy: true }), "initialize");
      expect(isStr(res.protocolVersion) && isObj(res.capabilities) && isObj(res.serverInfo) && isStr(res.serverInfo.name), "the result carries protocolVersion, capabilities and serverInfo");
      return `protocol ${res.protocolVersion}`;
    });
    await check("mcp.get", "GET on the endpoint answers 405: there is no stream to open", async () => {
      const res = await http("GET", mcp, { absolute: true, headers: { accept: "text/event-stream" } });
      expect(res.status === 405, `expected 405, got HTTP ${res.status}`);
    });
    await check("mcp.descriptor", "GET / on the same host describes the edge", async () => {
      const root = new URL("/", mcp).toString();
      const res = await http("GET", root, { absolute: true });
      if (res.status === 404) skip("this host serves no descriptor at /");
      const j = ok(res, "GET /");
      expect(res.headers.get("access-control-allow-origin") === "*", "the descriptor should answer any origin");
      expect(j.service === "ruche-edge" && isStr(j.version), "service ruche-edge, with a version");
      expect(isStr(j.mcp) && /\/mcp$/.test(j.mcp), "mcp should be the endpoint's URL");
      expect(Array.isArray(j.protocolVersions) && j.protocolVersions.length > 0, "protocolVersions should list what the endpoint speaks");
      if (S.mcpVersions) expect(S.mcpVersions.every((v) => j.protocolVersions.includes(v)), "the descriptor and server/discover disagree on the versions");
      expect(isStr(j.docs) && isStr(j.openapi), "docs and openapi should be URLs");
    });
  }

  function asText(x) {
    return JSON.stringify(x);
  }
}

// ── Command line ──────────────────────────────────────────────────────────────

// The same signal again inside this long is the same keypress, delivered twice.
const SAME_KEYPRESS_MS = 1000;

const HELP = `ruche-conformance: check a Ruche deployment against ${PROTOCOL.name}

  ruche-conformance --url <api base> [--level read|work] [--mcp <url>] [--json]
  ruche-conformance protocol            print the protocol description as JSON
  ruche-conformance help

  --url <base>          the API, such as https://api.ruche.neorgon.org (or set RUCHE_URL)
  --level read          the default: GET and OPTIONS only, no key, safe against production
  --level work          writes. Registers two anonymous identities, makes a queue of its own,
                        works it and archives it (erases it where the deployment lists erase).
                        For a sandbox: it refuses the production host. Reads the sandbox owner's
                        master key from RUCHE_OWNER_KEY, never from the command line
  --mcp <url>           also check a remote MCP endpoint, such as https://host/mcp
  --json                print the report as JSON instead of one line per check
  --features a,b        exercise these features although /v1/health does not list them
  --allow-production    let --level work run against the production host
  --erase-owner         after a work run on a deployment that lists erase, also erase the whole
                        account behind RUCHE_OWNER_KEY. Only an account that held no queue when
                        the run began: one that did is left alone and the check is skipped

Feature checks (${FEATURE_IDS.join(", ")}) run when /v1/health lists the feature and are
reported as skipped otherwise. Exit code: 0 when no check failed, 1 when one did, 2 when the
run was refused or could not start.

A work run stopped with Ctrl-C (SIGINT), SIGTERM, a closed terminal (SIGHUP) or Ctrl-\\ (SIGQUIT)
finishes the request in flight, revokes the key it minted, erases or archives its queue, says on
stderr what it could not take away, and exits 130, 143, 129 or 131. The same signal again, a
second or more later, exits at once and names what the run had made. Sooner than that it is the
same keypress: npm and npx pass a terminal's signal on to a program the terminal already signalled.
`;

function parseArgs(argv) {
  const out = { _: [] };
  const valued = new Set(["url", "level", "mcp", "features"]);
  const flags = new Set(["json", "allow-production", "erase-owner", "help"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const [name, inline] = a.slice(2).split(/=(.*)/s);
    if (flags.has(name)) {
      // A switch may carry a value. --allow-production=false means off, not "it was mentioned".
      const said = inline === undefined ? "true" : inline.toLowerCase();
      if (["true", "1", "yes"].includes(said)) out[name] = true;
      else if (["false", "0", "no"].includes(said)) out[name] = false;
      else throw new Refused(`--${name} is a switch: give it alone, or as --${name}=true or --${name}=false, not "${inline}"`);
    } else if (valued.has(name)) {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new Refused(`--${name} needs a value`);
      out[name] = v;
    } else throw new Refused(`Unknown option --${name}; see ruche-conformance help`);
  }
  return out;
}

const MARK = { pass: "ok  ", fail: "FAIL", skip: "skip" };
export function formatCheck(c) {
  const tail = c.status === "pass" ? (c.detail ? ` (${c.detail})` : "") : `: ${c.detail}`;
  return `${MARK[c.status]}  ${c.id.padEnd(30)} ${c.title}${tail}`;
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 2;
  }
  const command = args._[0];
  if (args.help || command === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === "protocol") {
    process.stdout.write(`${JSON.stringify(PROTOCOL, null, 2)}\n`);
    return 0;
  }
  if (command) {
    process.stderr.write(`Unknown command ${command}; see ruche-conformance help\n`);
    return 2;
  }
  const url = args.url ?? process.env.RUCHE_URL;
  const level = args.level ?? "read";
  const text = !args.json;
  // A work run made things: told to stop, it takes them away first. Any other run just ends.
  // Ctrl-C, a kill, a closed terminal or a dropped ssh session, Ctrl-\: each one's default would
  // end the process at once, with the run's key still working and its queue still on the board.
  const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGQUIT: 131 };
  const stop = new AbortController();
  let made = null; // what the run has made so far, in words
  let running = true;
  let first = null; // the signal that asked for the stop, and when
  const cleanup = (c) => {
    if (c.cleaned.length) process.stderr.write(`Cleaned up: ${c.cleaned.join("; ")}.\n`);
    if (c.left.length) process.stderr.write(`Left behind: ${c.left.join("; ")}.\n`);
    if (!c.cleaned.length && !c.left.length) process.stderr.write("Nothing was left to clean up.\n");
  };
  if (level === "work") {
    // The terminal this run wrote to may be the thing that went away (SIGHUP). A write that fails
    // then must not end the process before the cleanup has run.
    process.stdout.on("error", () => {});
    process.stderr.on("error", () => {});
    for (const [name, code] of Object.entries(SIGNALS)) {
      process.on(name, () => {
        if (!running) return; // the report is being printed: the process ends by itself
        if (first) {
          // One keypress can arrive twice: npm and npx pass SIGINT and SIGTERM on to the program
          // they started, which the terminal has already signalled. The same signal inside a
          // second is that, and changes nothing; only a later one means "exit at once".
          if (name === first.name && performance.now() - first.at < SAME_KEYPRESS_MS) return;
          const things = made?.length ? `This run made ${made.join(", ")}: look for them in the owner's account.` : "This run had not yet made a queue or a key.";
          process.stderr.write(`${name} again: exiting before the cleanup finished. ${things}\n`);
          process.exit(code);
        }
        first = { name, at: performance.now() };
        process.stderr.write(`${name}: stopping after the request in flight, then taking away what this run made. Send it again, a second or more from now, to exit at once.\n`);
        stop.abort(name);
      });
    }
  }
  try {
    if (text) process.stdout.write(`${RUNNER.name} ${RUNNER.version}, ${PROTOCOL.name}\ntarget ${url ?? "(none)"}, level ${level}${args.mcp ? `, mcp ${args.mcp}` : ""}\n\n`);
    const report = await run({
      url,
      level,
      ownerKey: level === "work" ? process.env.RUCHE_OWNER_KEY : undefined,
      mcp: args.mcp,
      features: args.features ? args.features.split(",").map((s) => s.trim()).filter(Boolean) : [],
      allowProduction: args["allow-production"] === true,
      eraseOwner: args["erase-owner"] === true,
      onCheck: text ? (c) => process.stdout.write(`${formatCheck(c)}\n`) : undefined,
      signal: stop.signal,
      onMade: (list) => (made = list),
    });
    running = false;
    if (report.cleanup) cleanup(report.cleanup);
    // The signal landed during the last request: there was nothing left to stop.
    if (first && !report.interrupted) process.stderr.write(`${first.name} came as the run finished: every check had run and nothing was cut short.\n`);
    if (text) {
      const t = report.target;
      if (report.interrupted) process.stdout.write(`\ninterrupted by ${report.interrupted} after ${report.checks.length} checks: the rest were not run`);
      process.stdout.write(`\nservice ${t.version ?? "unknown"}, health shape ${t.shape ?? "unknown"}, features: ${t.features.join(", ") || "none"}${t.forced.length ? ` (forced: ${t.forced.join(", ")})` : ""}\n`);
      process.stdout.write(`${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped\n`);
    } else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.interrupted) return SIGNALS[report.interrupted] ?? 1;
    return report.ok ? 0 : 1;
  } catch (e) {
    if (e instanceof Refused) {
      process.stderr.write(`${e.message}\n`);
      return 2;
    }
    running = false;
    process.stderr.write(`ruche-conformance could not run: ${e?.cause?.message ?? e?.message ?? e}\n`);
    if (e?.cleanup) cleanup(e.cleanup);
    return 2;
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// Exit once stdout has drained: a report or the protocol printed into a pipe is larger than the
// pipe's buffer, and exiting straight away would cut it short.
if (invokedDirectly()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
    process.stdout.write("", () => process.exit(code));
  });
}
