// The site's pure formatting: budgets, declared spend, shares and check states. No DOM needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { budgetInput, budgetText, checkOf, money, ownsFact, pct, prob, ratio, spentText } from "../js/format.js";

test("budgets and declared spend read as dollars, minutes and tokens", () => {
  assert.equal(money(0.5), "$0.50");
  assert.equal(money(0.4237), "$0.4237");
  assert.equal(budgetText({ usd: 0.5, minutes: 20 }), "$0.50, 20 min");
  assert.equal(budgetText({ minutes: 20 }), "20 min");
  assert.equal(budgetText(null), "");
  assert.equal(spentText({ usd: 0.42, minutes: 11, tokens: 120000 }), "$0.42, 11 min, 120,000 tokens");
  assert.equal(spentText({ tokens: 900 }), "900 tokens");
  assert.equal(spentText({}), "");
});

test("the budget boxes leave a new item alone, clear an old one, and replace it whole", () => {
  assert.equal(budgetInput("", "", false), undefined);
  assert.equal(budgetInput(" ", "", true), null);
  assert.deepEqual(budgetInput("0.5", "", true), { usd: 0.5 });
  assert.deepEqual(budgetInput("", "20"), { minutes: 20 });
  assert.deepEqual(budgetInput("1.25", "30"), { usd: 1.25, minutes: 30 });
});

test("shares and probabilities never claim more than the numbers hold", () => {
  assert.equal(pct(0.333), "33%");
  assert.equal(pct(null), "n/a");
  assert.equal(ratio(2.333), "2.3");
  assert.equal(ratio(undefined), "n/a");
  assert.equal(prob(0.97), "0.97");
  assert.equal(prob(0.999), ">0.99");
  assert.equal(prob(0.001), "<0.01");
  assert.equal(prob(1), "1.00");
});

test("the owner side reads every check state, with P(true) on decided ones", () => {
  const confirmed = checkOf({ check: "confirmed", belief: 0.971 });
  assert.equal(confirmed.state, "confirmed");
  assert.equal(confirmed.ownerSide, true);
  assert.equal(confirmed.label, "Confirmed, P(true) 0.97");
  assert.equal(checkOf({ check: "refuted", belief: 0.08 }).label, "Refuted, P(true) 0.08");
  assert.equal(checkOf({ check: "disputed", belief: 0.6 }).label, "Disputed");
  assert.equal(checkOf({ check: "owner" }).label, "Needs you");
  assert.equal(checkOf({ check: "reused" }).label, "Reused known fact");
  assert.equal(checkOf({ check: "graded" }).label, "Graded");
  assert.equal(checkOf({ check: "open", belief: 0.7 }).p, null);
});

test("the public reads only a decision, and nothing it was not sent", () => {
  const c = checkOf({ check: { state: "confirmed", p: 0.962 } });
  assert.equal(c.ownerSide, false);
  assert.equal(c.label, "Confirmed, P(true) 0.96");
  assert.equal(checkOf({ check: { state: "refuted", p: 0.1 } }).label, "Refuted, P(true) 0.10");
  // The service never sends these to the public; if it ever did, the board would not show them.
  assert.equal(checkOf({ check: { state: "disputed", p: 0.5 } }), null);
  assert.equal(checkOf({ check: { state: "graded" } }), null);
  assert.equal(checkOf({ check: "nonsense" }), null);
  assert.equal(checkOf({ check: { state: "__proto__" } }), null);
  assert.equal(checkOf({}), null);
});

test("a known fact is the viewer's own only when it came with the owner-side fields", () => {
  // known:detail answers another owner with no shared, homeQueue, held or disputes field.
  assert.equal(ownsFact({ id: "f", status: "live", p: 0.97, reuses: 1 }), false);
  assert.equal(ownsFact({ id: "f", status: "live", shared: false, homeQueue: "q1", held: false, disputes: 0 }), true);
  assert.equal(ownsFact({ id: "f", shared: true }), true);
  // An explicit flag from the service wins either way.
  assert.equal(ownsFact({ id: "f", ownerSide: false, shared: false }), false);
  assert.equal(ownsFact({ id: "f", ownerSide: true }), true);
  assert.equal(ownsFact(null), false);
});
