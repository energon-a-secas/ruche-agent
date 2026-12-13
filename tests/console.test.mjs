// The owner console, rendered in Node against a stubbed API (key mode, so every call is a fetch).
// No network and no dependencies: tests/dom-shim.mjs stands in for the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installDom, settle } from "./dom-shim.mjs";

const env = installDom({ meta: { "ruche-api-url": "https://api.ruche.test" } });
sessionStorage.setItem("ruche:master", `rk_${"a".repeat(24)}`);

env.add([
  ["queueName", "h2"], ["queueMeta"], ["countsSlot"], ["itemsSlot"], ["queueStatus", "p"], ["refreshBtn", "button"],
  ["checksSheet", "details"], ["statsSheet", "details"], ["statsSlot", "div", "statsSheet"],
  ["itemPanel", "dialog"], ["factPanel", "dialog"], ["factPanelTitle", "h2", "factPanel"], ["factPanelBody", "div", "factPanel"],
  ["knownSlot"], ["addItemSlot"], ["pasteSlot"], ["settingsSlot"], ["ledgerSheet", "details"], ["ledgerSlot", "div", "ledgerSheet"],
]);
// <details id="checksSheet"><summary>Needs you <span id="checksBadge"></span></summary><div id="checksSlot"></div></details>
const summary = document.createElement("summary");
const badge = document.createElement("span");
badge.id = "checksBadge";
summary.append("Needs you ", badge);
const checksSlot = document.createElement("div");
checksSlot.id = "checksSlot";
document.getElementById("checksSheet").append(summary, checksSlot);

const { state } = await import("../js/console/state.js");
const checks = await import("../js/console/checks.js");
const overview = await import("../js/console/overview.js");
const known = await import("../js/console/known.js");

const $ = (id) => document.getElementById(id);
const buttons = (root) => root.querySelectorAll("button").map((b) => b.textContent);

// ── The "Needs you" sheet after a grade, a settings save and a poll ──────────

const queue = { id: "queue1", slug: "q1", name: "Q1", visibility: "public", verify: true, team: false };
const api = { disputed: [], owner: [], waiting: 0, verify: true };
const disputedRow = {
  position: 2, item: "q1#3", itemId: "item1", findingId: "finding1", kind: "observation",
  text: "The flag defaults to off", check: "disputed", belief: 0.6, votes: 3, served: 4,
};
env.routes = (path) => {
  if (path === "/v1/owner/queues/q1") {
    return { ok: true, queue: { ...queue, verify: api.verify }, counts: {}, items: [], total: 0, updatedAt: 1 };
  }
  if (path === "/v1/owner/queues/q1/checks?state=disputed") return { ok: true, assertions: api.disputed };
  if (path === "/v1/owner/queues/q1/checks?state=owner") return { ok: true, assertions: api.owner };
  if (path.startsWith("/v1/owner/queues/q1/checks?state=")) return { ok: true, assertions: [] };
  if (path === "/v1/owner/queues/q1/claims") return { ok: true, quorum: { enabled: api.verify, waiting: api.waiting } };
  return undefined;
};
const checkCalls = () => env.calls.filter((c) => c.path.startsWith("/v1/owner/queues/q1/checks")).length;
const opened = [];
checks.initChecks({ open: (id, opener) => { opened.push({ id, opener }); $("itemPanel").showModal(); } });
overview.initOverview({ open: () => {} });

async function showQueue() {
  state.slug = "q1";
  state.view = "queue";
  state.overview = await overview.loadOverview("q1");
  overview.renderOverview();
  await settle();
}

test("a grade takes the row off Needs you and moves the badge, with no sheet toggled", async () => {
  api.disputed = [disputedRow];
  await showQueue();
  $("checksSheet").open = true;
  $("checksSheet").dispatchEvent(new Event("toggle"));
  await settle();
  assert.match(checksSlot.textContent, /The flag defaults to off/);
  assert.equal(badge.hidden, false);
  assert.match(badge.textContent, /^1/);

  // The owner opens the finding from the row and grades it; the item panel calls refreshOverview.
  checksSlot.querySelector("[data-open-item]").click();
  assert.equal(opened.at(-1).id, "item1");
  api.disputed = [];
  await overview.refreshOverview();
  await settle();
  assert.doesNotMatch(checksSlot.textContent, /The flag defaults to off/);
  assert.match(checksSlot.textContent, /Nothing waits for you/);
  assert.equal(badge.hidden, true);

  // The row the panel came from is gone: closing the panel puts focus back on the sheet.
  $("itemPanel").close();
  assert.equal(document.activeElement, summary);
});

test("a refresh that changed nothing leaves the rows, and focus on them, alone", async () => {
  api.disputed = [disputedRow];
  await overview.refreshOverview();
  await settle();
  const button = checksSlot.querySelector("[data-open-item]");
  button.focus();
  await overview.refreshOverview();
  await settle();
  assert.equal(checksSlot.querySelector("[data-open-item]"), button);
  assert.equal(document.activeElement, button);
});

test("the owner list is named for what it holds: inferences and what nobody outside can verify", async () => {
  api.owner = [{
    position: 0, item: "q1#4", itemId: "item2", findingId: "finding2", kind: "observation",
    text: "The cache keeps entries for a day", check: "owner", belief: 0.7, votes: 0, served: 0,
  }];
  try {
    await overview.refreshOverview();
    await settle();
    assert.match(checksSlot.textContent, /For you to decide \(1\)/);
    assert.match(checksSlot.textContent, /assertions nobody outside the queue can verify/);
    assert.doesNotMatch(checksSlot.textContent, /Inferences \(/);
  } finally {
    api.owner = [];
    await overview.refreshOverview();
    await settle();
  }
});

test("the poll reloads Needs you at most once a minute, and raises the badge for new disputes", async () => {
  const realNow = Date.now;
  try {
    let now = realNow();
    Date.now = () => now;
    await overview.refreshOverview();
    await settle();
    const before = checkCalls();
    await overview.refreshOverview({ poll: true });
    await settle();
    assert.equal(checkCalls(), before, "a poll right after a load does not reload the lists");
    now += checks.POLL_CHECKS_MS + 1;
    await overview.refreshOverview({ poll: true });
    await settle();
    assert.equal(checkCalls(), before + 3, "a poll a minute later reloads the three lists");

    // Sheet closed: the poll still moves the badge, through the queue's counts.
    $("checksSheet").open = false;
    api.waiting = 2;
    now += checks.POLL_CHECKS_MS + 1;
    await overview.refreshOverview({ poll: true });
    await settle();
    assert.equal(badge.hidden, false);
    assert.match(badge.textContent, /^2/);
  } finally {
    Date.now = realNow;
  }
});

test("turning blind verification off shows in the open sheet without toggling it", async () => {
  api.disputed = [];
  api.waiting = 0;
  $("checksSheet").open = true;
  await overview.refreshOverview();
  await settle();
  assert.match(checksSlot.textContent, /appear here as the verifiers decide/);
  // Save settings reloads the overview and calls refreshChecks (main.js selectQueue).
  api.verify = false;
  state.overview = await overview.loadOverview("q1");
  overview.renderOverview({ keepSheets: true });
  checks.refreshChecks();
  await settle();
  assert.match(checksSlot.textContent, /Blind verification is off for this queue/);
  $("checksSheet").open = false;
});

// ── A known fact of another owner ─────────────────────────────────────────────

const leaf = { url: "https://example.com/spec", quote: "defaults to off", state: "ok", checkedAt: 1 };
const factBase = { kind: "observation", text: "The flag defaults to off", scope: null, status: "live", basis: "quorum", p: 0.97, reuses: 3, checkedAt: 1 };
// GET /v1/owner/known/:id as the service answers it: the owner view, and another owner's.
const ownerView = {
  fact: { id: "factA", ...factBase, disputes: 0, homeQueue: "q1", sources: 1, shared: false, held: false, rechecks: 0, createdAt: 1, updatedAt: 1 },
  justifications: [{ findingId: "finding1", item: "q1#3", queue: "q1", position: 2, rests: [], leaves: [leaf], state: "live", basis: "quorum", createdAt: 1 }],
};
const otherView = {
  fact: { id: "factB", ...factBase },
  justifications: [{ findingId: "finding9", item: "public-q#7", queue: "public-q", position: 0, rests: [], leaves: [leaf] }],
};

known.initKnown();

async function openFactView(view) {
  env.routes = (path) => (path === `/v1/owner/known/${view.fact.id}` ? { ok: true, ...view } : undefined);
  await known.openFact(view.fact.id, document.body);
  await settle();
  const body = $("factPanelBody");
  $("factPanel").close();
  return body;
}

test("another owner's public fact is not called private, and offers no hand on it", async () => {
  const body = await openFactView(otherView);
  assert.doesNotMatch(body.textContent, /Private to you/);
  assert.match(body.textContent, /Another owner's fact/);
  assert.match(body.textContent, /only they can confirm, retire or restore it/);
  for (const action of ["Confirm", "Retire", "Restore"]) assert.ok(!buttons(body).includes(action), `no ${action} button`);
  // Its justifications carry no state or basis, and the panel says so instead of leaving gaps.
  assert.match(body.textContent, /without its state or how it was graded/);
  assert.match(body.textContent, /public-q#7/);
});

test("the owner's own fact keeps its label and its Confirm, Retire and Restore", async () => {
  const body = await openFactView(ownerView);
  assert.match(body.textContent, /Private to you/);
  assert.doesNotMatch(body.textContent, /Another owner's fact/);
  assert.deepEqual(["Confirm", "Retire", "Restore"].filter((a) => buttons(body).includes(a)), ["Confirm", "Retire", "Restore"]);
  assert.match(body.textContent, /Live/);
  assert.match(body.textContent, /by blind check/);
});
