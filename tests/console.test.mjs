// The owner console, rendered in Node against a stubbed API (key mode, so every call is a fetch).
// No network and no dependencies: tests/dom-shim.mjs stands in for the browser. One test runs the
// CLI beside the console, against a fake of the service on this machine's loopback address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import { installDom, settle } from "./dom-shim.mjs";

// neo-convex-url: the console starts only when a backend is configured (js/backend.js). With a
// master key in the tab it never connects there: every owner call is a fetch to ruche-api-url.
const env = installDom({ meta: { "ruche-api-url": "https://api.ruche.test", "ruche-version": "0.3.0", "neo-convex-url": "https://ruche-console-test.convex.cloud" } });
sessionStorage.setItem("ruche:master", `rk_${"a".repeat(24)}`);

// What the shared shim does not have, patched here and only here (tests/dom-shim.mjs is frozen).
// crypto: every browser has it, and Node has it as a global only from 19. Getting an owner key
// makes its recovery secret in the page (js/ownerkey.js), so on Node 18 it threw without this.
globalThis.crypto ??= webcrypto;
// prepend: the Activity sheet puts new events on top without moving the rows already drawn.
Element.prototype.prepend = function prepend(...nodes) {
  const rest = [...this.childNodes];
  this.replaceChildren(...nodes, ...rest);
};
// The export is saved through an object URL: keep the blobs so a test can read the file.
const savedFiles = [];
URL.createObjectURL = (blob) => {
  savedFiles.push(blob);
  return `blob:ruche-test/${savedFiles.length}`;
};
URL.revokeObjectURL = () => {};
// A form: its named controls, FormData over them, and the browser's reset, which puts a text
// field back to what its markup says (the value attribute), not to what a script once assigned.
// Checkboxes and selects are left as they are by this reset: no test changes one before a reset.
const controlsOf = (form) => form.querySelectorAll("input, select, textarea, button");
Object.defineProperty(Element.prototype, "elements", {
  configurable: true,
  get() {
    const named = {};
    for (const c of controlsOf(this)) {
      const name = c.getAttribute("name");
      if (name && !Object.hasOwn(named, name)) named[name] = c;
    }
    return named;
  },
});
Object.defineProperty(Element.prototype, "defaultValue", {
  configurable: true,
  get() { return this.localName === "textarea" ? this.textContent : this.getAttribute("value") ?? ""; },
  set(v) {
    if (this.localName === "textarea") this.textContent = String(v);
    else this.setAttribute("value", String(v));
  },
});
Element.prototype.reset = function reset() {
  for (const c of controlsOf(this)) {
    if (c.localName === "textarea" || (c.localName === "input" && c.getAttribute("type") !== "checkbox")) c.value = c.defaultValue;
  }
};
globalThis.FormData = class FormData {
  constructor(form) {
    this.controls = controlsOf(form).filter((c) => c.localName !== "button" && c.hasAttribute("name") && !c.disabled
      && (c.getAttribute("type") !== "checkbox" || c.checked));
  }
  has(name) { return this.controls.some((c) => c.getAttribute("name") === name); }
  get(name) {
    const c = this.controls.find((x) => x.getAttribute("name") === name);
    return c ? String(c.value) : null;
  }
};
// A select's value is its selected option's, and setting it selects that option.
// What the markup says and what the owner has since chosen are two things in a browser: an
// option's `selected` attribute is its defaultSelected, a checkbox's `checked` attribute its
// defaultChecked, and choosing changes neither attribute.
const chosen = (node, attribute, property, fallback) => {
  let now = null;
  Object.defineProperty(node, property, { configurable: true, get() { return now ?? this.hasAttribute(attribute); }, set(v) { now = Boolean(v); } });
  Object.defineProperty(node, fallback, { configurable: true, get() { return this.hasAttribute(attribute); } });
};
const createElement = document.createElement.bind(document);
document.createElement = (tag) => {
  const node = createElement(tag);
  const name = String(tag).toLowerCase();
  if (name === "select") {
    Object.defineProperty(node, "value", {
      get() {
        const options = this.querySelectorAll("option");
        return (options.find((o) => o.selected) ?? options[0])?.getAttribute("value") ?? "";
      },
      set(v) { for (const o of this.querySelectorAll("option")) o.selected = o.getAttribute("value") === String(v); },
    });
  }
  if (name === "option") chosen(node, "selected", "selected", "defaultSelected");
  if (name === "input") chosen(node, "checked", "checked", "defaultChecked");
  return node;
};
// What the whole console touches outside the document: the address bar (Forget key reloads the
// page), cookies and a MutationObserver (the sign-in kit reads both when it starts).
const page = { reloads: 0, intervals: [] };
globalThis.location = { hostname: "localhost", hash: "", search: "", reload() { page.reloads += 1; } };
document.cookie = "";
globalThis.MutationObserver = class MutationObserver { observe() {} disconnect() {} };

env.add([
  ["queueName", "h2"], ["queueMeta"], ["countsSlot"], ["itemsSlot"], ["queueStatus", "p"], ["refreshBtn", "button"],
  ["checksSheet", "details"], ["statsSheet", "details"], ["statsSlot", "div", "statsSheet"],
  ["itemPanel", "dialog"], ["factPanel", "dialog"], ["factPanelTitle", "h2", "factPanel"], ["factPanelBody", "div", "factPanel"],
  ["knownSlot"], ["addItemSlot"], ["pasteSlot"], ["settingsSlot"], ["ledgerSheet", "details"], ["ledgerSlot", "div", "ledgerSheet"],
  ["activitySheet", "details"], ["activitySlot", "div", "activitySheet"], ["dataNext", "p"], ["dataSlot"], ["knownNav", "li"],
]);
// The parts console.html marks as needing a feature of the deployment.
for (const [id, feature] of [["checksSheet", "verify"], ["ledgerSheet", "lending"], ["knownNav", "panal"]]) {
  document.getElementById(id).setAttribute("data-needs", feature);
}
document.getElementById("activitySheet").append(document.createElement("summary"));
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
const data = await import("../js/console/data.js");
const activity = await import("../js/console/activity.js");
const adoptlink = await import("../js/adopt-link.js");
const ownerkey = await import("../js/ownerkey.js");
const twostep = await import("../js/console/twostep.js");

// The clock the two-step controls read is the test's own: time passes when a test says so, and a
// second press counts as a second decision only once `pass` has let enough of it go by.
const clock = { at: 100000 };
twostep.quiet.now = () => clock.at;
const pass = (ms) => { clock.at += ms; };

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

// ── 0.3.0: what the deployment serves, export, delete for good, activity, recovery ──────────────

// GET /v1/health as production answers today, and as a 0.3.0 deployment does.
const HEALTH_TODAY = { ok: true, service: "ruche", version: "0.1.0", time: 1 };
const HEALTH_030 = {
  ok: true, service: "ruche", version: "0.3.0", protocol: "ruche/1",
  features: ["panal", "verify", "lending", "export", "erase", "status", "pulse", "agentqueues", "asks"], time: 1,
};
const RECEIPT = {
  id: "er_1", kind: "queue", subject: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  eventSeq: 3, eventHead: "c3".repeat(32), requestedAt: 1797000000000, doneAt: null, counts: null,
};
const EVENTS = [
  { seq: 1, at: 1797000000000, type: "item.created", itemId: "item1", actor: "owner", detail: "#3 Check the flag", hash: "a1".repeat(32), prevHash: "genesis" },
  { seq: 2, at: 1797000060000, type: "item.claimed", itemId: "item1", actor: "agent:scout!abcdefghij", detail: null, hash: "b2".repeat(32), prevHash: "a1".repeat(32) },
  { seq: 3, at: 1797000120000, type: "item.progress", itemId: "item1", actor: "agent:scout!abcdefghij", detail: "reading <b>the spec</b>", hash: "c3".repeat(32), prevHash: "b2".repeat(32) },
];
const ITEM = {
  id: "item1", ref: "q1#3", title: "Check the flag", status: "in_progress", kind: "research", priority: 1, visibility: "private",
  activeClaims: 1, maxParallel: 1, findings: 0, pendingFindings: 0, updatedAt: 1,
};
// One deployment for the tests below: its health, one queue with one item, and whatever `more` adds.
const world = { health: HEALTH_TODAY, events: 3, eventHead: "c3".repeat(32), more: () => undefined };
function useWorld(patch = {}) {
  Object.assign(world, { health: HEALTH_TODAY, events: 3, eventHead: "c3".repeat(32), more: () => undefined }, patch);
  env.routes = (path, init) => {
    if (path === "/v1/health") return world.health;
    if (path === "/v1/owner/queues/q1") {
      return { ok: true, queue: { ...queue, verify: false, events: world.events, eventHead: world.eventHead }, counts: {}, items: [ITEM], total: 1, updatedAt: 1 };
    }
    if (path === "/v1/owner/queues/q1/claims") return { ok: true, quorum: { enabled: false, waiting: 0 } };
    return world.more(path, init);
  };
}
async function open(patch) {
  useWorld(patch);
  state.me = { label: "maintainer!abcdefghij", keyless: true, queues: [queue] };
  await data.loadFeatures({ fresh: true });
  data.applyFeatures();
  await showQueue();
}
async function showYourData() {
  state.view = "data";
  await data.showData();
  await settle();
}
const button = (root, text) => root.querySelectorAll("button").find((b) => b.textContent === text) ?? null;
const type = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const callsTo = (prefix) => env.calls.filter((c) => c.path.startsWith(prefix));
const CONTROLS = [["settingsSlot", "Export this queue"], ["settingsSlot", "Delete for good"], ["dataSlot", "Export everything"], ["dataSlot", "Delete my owner account"]];

test("against today's production the four controls and the erasures list are absent, and nothing asks for them", async () => {
  const before = env.calls.length;
  await open({ health: HEALTH_TODAY });
  await showYourData();
  for (const [slot, label] of CONTROLS) assert.equal(button($(slot), label), null, `no ${label}`);
  assert.equal($("dataSlot").querySelector("table"), null, "no erasures list");
  assert.equal($("dataSlot").querySelector(".danger-zone"), null);
  assert.equal($("settingsSlot").querySelector(".danger-zone"), null);
  const asked = env.calls.slice(before).map((c) => c.path);
  assert.ok(asked.includes("/v1/health"));
  assert.ok(!asked.some((p) => /\/export|\/erase|\/erasures/.test(p)), "no export or erase route is called");
  // The page says so in words, and names the versions on both sides.
  assert.equal($("dataNext").hidden, false);
  assert.match($("dataNext").textContent, /not served by this deployment yet/);
  assert.match($("dataSlot").textContent, /This console is version 0\.3\.0/);
  assert.match($("dataSlot").textContent, /The service answers as version 0\.1\.0/);
  // What the console already had and this deployment does not serve goes out of sight too.
  for (const id of ["checksSheet", "ledgerSheet", "knownNav"]) assert.equal($(id).hidden, true, `${id} is hidden`);
  assert.doesNotMatch($("settingsSlot").textContent, /Blind verification|Share known facts/);
});

test("with the 0.3.0 health the four controls and the erasures list are there", async () => {
  await open({ health: HEALTH_030, more: (path) => (path === "/v1/owner/erasures" ? { ok: true, erasures: [RECEIPT] } : undefined) });
  await showYourData();
  for (const [slot, label] of CONTROLS) assert.ok(button($(slot), label), `${label} is offered`);
  assert.equal($("dataNext").hidden, true);
  for (const id of ["checksSheet", "ledgerSheet", "knownNav"]) assert.equal($(id).hidden, false, `${id} shows`);
  assert.match($("settingsSlot").textContent, /Blind verification/);
  // The erasures list: one receipt, still running, shown as hashes and numbers.
  const table = $("dataSlot").querySelector("table");
  assert.ok(table, "the erasures list");
  assert.match(table.textContent, /A queue/);
  assert.match(table.textContent, /9f86d081884c\.\.\./);
  assert.match(table.textContent, /#3 c3c3c3c3c3c3\.\.\./);
  assert.match(table.textContent, /Deleting/);
  assert.equal(callsTo("/v1/owner/erasures").at(-1).method, "GET");
  // While a deletion is still running the console's timer keeps its receipt current; once every
  // receipt is finished it stops asking.
  const asked = () => callsTo("/v1/owner/erasures").length;
  let n = asked();
  await data.refreshData({ poll: true });
  assert.equal(asked(), n + 1);
  useWorld({ health: HEALTH_030, more: (path) => (path === "/v1/owner/erasures" ? { ok: true, erasures: [{ ...RECEIPT, doneAt: 1797000042000, counts: { items: 1, events: 3 } }] } : undefined) });
  await data.refreshData({ poll: true });
  assert.match($("dataSlot").querySelector("table").textContent, /1 items, 3 events/);
  assert.doesNotMatch($("dataSlot").querySelector("table").textContent, /Deleting/);
  n = asked();
  await data.refreshData({ poll: true });
  assert.equal(asked(), n);
  // Dangerous actions sit in their own marked group and start switched off.
  for (const slot of ["settingsSlot", "dataSlot"]) {
    const zone = $(slot).querySelector(".danger-zone");
    assert.equal(zone.getAttribute("role"), "group");
    assert.equal(zone.querySelectorAll("button").find((b) => /Delete/.test(b.textContent)).disabled, true);
    assert.match(zone.textContent, /cannot be undone/);
  }
});

test("a health check that cannot be read hides nothing the console had, and offers nothing new", async () => {
  await open({ health: { ok: false, error: { code: "internal", message: "down" } } });
  assert.equal(state.health.reachable, false);
  for (const id of ["checksSheet", "ledgerSheet", "knownNav"]) assert.equal($(id).hidden, false);
  for (const label of ["Export this queue", "Delete for good"]) assert.equal(button($("settingsSlot"), label), null);
  await showYourData();
  assert.match($("dataNext").textContent, /could not be read/);
});

// The export of a deployment with two queues, served in pages as GET /v1/owner/export/:part does.
const MANIFEST = {
  ok: true, format: "ruche-export/1", version: "0.3.0", generatedAt: 1797000000000, owner: "maintainer!abcdefghij",
  queues: [
    { slug: "q1", name: "Q1", eventSeq: 3, eventHead: "c3".repeat(32), counts: { items: 3, findings: 1, events: 3 } },
    { slug: "q2", name: "Q2", eventSeq: 1, eventHead: "d4".repeat(32), counts: { items: 1, findings: 0, events: 1 } },
  ],
  parts: ["queues", "items", "findings", "assertions", "events", "claims", "rounds", "ledger", "keys", "standing", "reliability", "facts"],
};
const PAGES = {
  "/v1/owner/export/queues": { rows: [{ slug: "q1", name: "Q1", description: "first" }, { slug: "q2", name: "Q2", description: "second" }], cursor: null },
  "/v1/owner/export/items?queue=q1": { rows: [{ ref: "q1#1", title: "one", context: "private note" }, { ref: "q1#2", title: "two" }], cursor: "page2" },
  "/v1/owner/export/items?queue=q1&cursor=page2": { rows: [{ ref: "q1#3", title: "three" }], cursor: null },
  "/v1/owner/export/items?queue=q2": { rows: [{ ref: "q2#1", title: "other", queue: "q2" }], cursor: null },
  "/v1/owner/export/findings?queue=q1": { rows: [{ item: "q1#1", summary: "it holds", reviewNote: "good" }], cursor: null },
  "/v1/owner/export/events?queue=q1": { rows: EVENTS, cursor: null },
  "/v1/owner/export/keys": { rows: [{ label: "laptop", prefix: "rk_abcdef" }], cursor: null },
};
const PER_QUEUE = ["items", "findings", "assertions", "events", "claims", "rounds", "ledger"];
function exportRoutes(path) {
  // A fresh object each time, as a real response is: the client strips `ok` from what it gets.
  if (path === "/v1/owner/export") return { ...MANIFEST };
  if (!path.startsWith("/v1/owner/export/")) return path === "/v1/owner/erasures" ? { ok: true, erasures: [] } : undefined;
  const [, part, queueSlug] = /^\/v1\/owner\/export\/([a-z-]+)(?:\?queue=([a-z0-9-]+))?/.exec(path);
  // As the service does: a part that belongs to a queue is refused without one.
  if (PER_QUEUE.includes(part) && !queueSlug) return { ok: false, error: { code: "bad_request", message: `The ${part} part belongs to one queue: add ?queue=<slug>` } };
  const page = PAGES[path] ?? { rows: [], cursor: null };
  return { ok: true, part, queue: queueSlug ?? null, ...page };
}
// The document `ruche export` writes (cli/ruche.mjs, "The export document" in its help): the
// manifest's four fields, then scope and client, then the queues and the parts.
const LAYOUT = ["format", "version", "generatedAt", "owner", "scope", "client", "queues", "parts"];
const { ok: _ok, ...MANIFEST_BODY } = MANIFEST;
// File names carry the day the export was generated, in UTC.
const DAY = new Date(MANIFEST.generatedAt).toISOString().slice(0, 10);
async function lastFile() {
  return JSON.parse(await savedFiles.at(-1).text());
}

test("Export this queue pages the parts and saves one ruche-export/1 file in the layout the CLI writes", async () => {
  await open({ health: HEALTH_030, more: exportRoutes });
  const before = { calls: env.calls.length, files: savedFiles.length };
  button($("settingsSlot"), "Export this queue").click();
  await settle();
  assert.equal(savedFiles.length, before.files + 1, "one file");
  const file = await lastFile();
  assert.deepEqual(Object.keys(file), LAYOUT);
  assert.deepEqual([file.format, file.version, file.generatedAt, file.owner], ["ruche-export/1", "0.3.0", 1797000000000, "maintainer!abcdefghij"]);
  // One queue alone, and which client put the file together.
  assert.deepEqual([file.scope, file.client], ["queue", "ruche-console/0.3.0"]);
  assert.deepEqual(file.queues, [MANIFEST_BODY.queues[0]]);
  // Only this queue: its row of the account-wide "queues" part and its own seven parts.
  assert.deepEqual(Object.keys(file.parts), ["queues", ...PER_QUEUE]);
  assert.deepEqual(file.parts.queues, [{ slug: "q1", name: "Q1", description: "first" }]);
  // A part that belongs to a queue is kept under the queue's slug, as the CLI keeps it.
  for (const part of PER_QUEUE) assert.deepEqual(Object.keys(file.parts[part]), ["q1"], part);
  // Both pages of items, in order, as the service sent them, with the private context the owner put in.
  assert.deepEqual(file.parts.items.q1, [...PAGES["/v1/owner/export/items?queue=q1"].rows, ...PAGES["/v1/owner/export/items?queue=q1&cursor=page2"].rows]);
  assert.equal(file.parts.items.q1[0].context, "private note");
  assert.equal(file.parts.findings.q1[0].reviewNote, "good");
  // The event chain travels with the export: every row exactly as it was served, nothing added.
  assert.deepEqual(file.parts.events.q1, EVENTS);
  const asked = env.calls.slice(before.calls);
  assert.ok(asked.every((c) => c.method === "GET"), "export only reads");
  assert.ok(asked.some((c) => c.path === "/v1/owner/export/items?queue=q1&cursor=page2"), "the second page was asked for with the cursor");
  assert.ok(!asked.some((c) => /queue=q2|\/keys|\/standing|\/facts/.test(c.path)), "nothing of another queue, nothing account wide");
  // Saved through a download link that stays on the page.
  const link = $("settingsSlot").querySelector("a");
  assert.equal(link.getAttribute("download"), `ruche-export-q1-${DAY}.json`);
  assert.match(link.href, /^blob:/);
  assert.equal(savedFiles.at(-1).type, "application/json");
});

test("Export everything writes every queue and every part into the same layout", async () => {
  await open({ health: HEALTH_030, more: exportRoutes });
  await showYourData();
  button($("dataSlot"), "Export everything").click();
  await settle();
  const file = await lastFile();
  assert.deepEqual(Object.keys(file), LAYOUT);
  assert.deepEqual([file.scope, file.client], ["account", "ruche-console/0.3.0"]);
  assert.deepEqual(file.queues, MANIFEST_BODY.queues);
  assert.deepEqual(Object.keys(file.parts), MANIFEST.parts);
  // Per queue by slug, or one list for the account: the two shapes a part has in the document.
  for (const part of PER_QUEUE) assert.deepEqual(Object.keys(file.parts[part]), ["q1", "q2"], part);
  for (const part of ["queues", "keys", "standing", "reliability", "facts"]) assert.ok(Array.isArray(file.parts[part]), part);
  assert.deepEqual(file.parts.items.q1.map((i) => i.ref), ["q1#1", "q1#2", "q1#3"]);
  assert.deepEqual(file.parts.items.q2, PAGES["/v1/owner/export/items?queue=q2"].rows);
  assert.deepEqual(file.parts.findings.q2, []);
  assert.deepEqual(file.parts.keys, [{ label: "laptop", prefix: "rk_abcdef" }]);
  assert.equal($("dataSlot").querySelector("a").getAttribute("download"), `ruche-export-all-${DAY}.json`);
  // What the page says it saved counts every row once: 2 queues, 4 items, 1 finding, 3 events, 1 key.
  assert.match($("dataSlot").textContent, /Ready: 11 rows from 2 queues/);
});

test("a part newer than this page is kept per queue when the service wants a queue, and a list with no parts saves nothing", async () => {
  // Two parts this page has never heard of: one the service answers for the account, one per queue.
  const newer = (path) => {
    if (path === "/v1/owner/export") return { ...MANIFEST, parts: [...MANIFEST.parts, "notes", "threads"] };
    if (path === "/v1/owner/export/notes") return { ok: true, part: "notes", queue: null, rows: [{ id: "n1" }], cursor: null };
    if (path === "/v1/owner/export/threads") return { ok: false, error: { code: "bad_request", message: "The threads part belongs to one queue: add ?queue=<slug>" } };
    if (path === "/v1/owner/export/threads?queue=q1") return { ok: true, part: "threads", queue: "q1", rows: [{ id: "t1" }], cursor: null };
    return exportRoutes(path);
  };
  await open({ health: HEALTH_030, more: newer });
  const all = await data.collectExport();
  assert.deepEqual(Object.keys(all.parts), [...MANIFEST.parts, "notes", "threads"]);
  assert.deepEqual(all.parts.notes, [{ id: "n1" }]);
  assert.deepEqual(all.parts.threads, { q1: [{ id: "t1" }], q2: [] });
  // One queue alone: the newer per-queue part goes with it, the newer account-wide one stays out.
  const one = await data.collectExport({ slug: "q1" });
  assert.deepEqual(Object.keys(one.parts), ["queues", ...PER_QUEUE, "threads"]);
  assert.deepEqual(one.parts.threads, { q1: [{ id: "t1" }] });

  // A manifest that lost its parts would make a file that looks whole and holds nothing.
  const files = savedFiles.length;
  useWorld({ health: HEALTH_030, more: (path) => (path === "/v1/owner/export" ? { ...MANIFEST, parts: undefined } : exportRoutes(path)) });
  button($("settingsSlot"), "Export this queue").click();
  await settle();
  assert.equal(savedFiles.length, files);
  assert.match($("settingsSlot").textContent, /without its list of queues or of parts; nothing was saved/);
});

// `ruche export` arrives with the 0.3.0 client, in another change than the console's. Once
// cli/ruche.mjs in this checkout has it, both writers read one fake of the service and their
// documents are compared whole; until then this test skips itself.
const cliFile = fileURLToPath(new URL("../cli/ruche.mjs", import.meta.url));
const cliExports = readFileSync(cliFile, "utf8").includes("ruche-export/1");

test("the console's file is the document `ruche export` writes from the same service", { skip: cliExports ? false : "cli/ruche.mjs in this checkout has no export command yet" }, async () => {
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://fake");
    // The stub's pages are keyed by path, then queue, then cursor.
    const [q, c] = [u.searchParams.get("queue"), u.searchParams.get("cursor")];
    const path = `${u.pathname}${q ? `?queue=${q}` : ""}${c ? `${q ? "&" : "?"}cursor=${c}` : ""}`;
    const body = path === "/v1/health" ? HEALTH_030 : exportRoutes(path) ?? { ok: false, error: { code: "not_a_route", message: "No such route" } };
    res.writeHead(body.ok ? 200 : body.error.code === "bad_request" ? 400 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const dir = mkdtempSync(join(tmpdir(), "ruche-console-"));
  const childEnv = { PATH: process.env.PATH, HOME: dir, RUCHE_URL: `http://127.0.0.1:${server.address().port}`, RUCHE_OWNER_KEY: `rk_${"M".repeat(32)}` };
  const cli = (args) => new Promise((resolve) => {
    const child = execFile(process.execPath, [cliFile, ...args], { env: childEnv }, (_err, stdout, stderr) => resolve({ stdout, stderr }));
    child.stdin.end();
  });
  try {
    await open({ health: HEALTH_030, more: exportRoutes });
    for (const [slug, args] of [[null, []], ["q1", ["--queue", "q1"]]]) {
      const out = join(dir, `${slug ?? "all"}.json`);
      // The fixture's hashes are not real ones: the CLI says so about the chain and still writes.
      const ran = await cli(["export", ...args, "--out", out]);
      assert.ok(existsSync(out), `ruche export wrote no document: ${ran.stderr}`);
      const theirs = JSON.parse(readFileSync(out, "utf8"));
      const ours = JSON.parse(JSON.stringify(await data.collectExport({ slug })));
      assert.deepEqual(Object.keys(ours), Object.keys(theirs), "the same fields in the same order");
      assert.deepEqual(Object.keys(ours.parts), Object.keys(theirs.parts), "the same parts in the same order");
      assert.match(theirs.client, /^ruche-cli\//);
      assert.match(ours.client, /^ruche-console\//);
      // Everything but the name of the client that wrote it.
      assert.deepEqual({ ...ours, client: null }, { ...theirs, client: null });
    }
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an export that cannot finish saves nothing and says why", async () => {
  // A part that keeps sending the same cursor would page for ever.
  await open({
    health: HEALTH_030,
    more: (path) => (path.startsWith("/v1/owner/export/items") ? { ok: true, part: "items", queue: "q1", rows: [{ ref: "q1#1" }], cursor: "again" } : exportRoutes(path)),
  });
  const files = savedFiles.length;
  button($("settingsSlot"), "Export this queue").click();
  await settle();
  assert.equal(savedFiles.length, files);
  assert.equal($("settingsSlot").querySelector("a"), null);
  assert.match($("settingsSlot").textContent, /same page twice; nothing was saved/);
  // A deployment that stopped serving the route answers 404 not_a_route.
  useWorld({ health: HEALTH_030, more: () => ({ ok: false, error: { code: "not_a_route", message: "No such route" } }) });
  button($("settingsSlot"), "Export this queue").click();
  await settle();
  assert.equal(savedFiles.length, files);
  assert.match($("settingsSlot").textContent, /does not serve export yet/);
});

test("an export the edge slows down waits and carries on from the same page", async () => {
  const waits = [];
  const sleep = data.pace.sleep;
  data.pace.sleep = async (seconds) => { waits.push(seconds); };
  try {
    // The edge refuses the second page of items once, as it does past its per-minute limit.
    let refused = 0;
    await open({
      health: HEALTH_030,
      more: (path) => {
        if (path === "/v1/owner/export/items?queue=q1&cursor=page2" && !refused++) {
          return { ok: false, error: { code: "rate_limited", message: "Too many requests from this address; at most 120 a minute" } };
        }
        return exportRoutes(path);
      },
    });
    // The call log is shared by every test in this file, so count from here.
    const asked = () => callsTo("/v1/owner/export/items?queue=q1&cursor=page2").length;
    const before = asked();
    button($("settingsSlot"), "Export this queue").click();
    await settle();
    assert.deepEqual(waits, [data.pace.waits[0]]);
    assert.deepEqual((await lastFile()).parts.items.q1.map((i) => i.ref), ["q1#1", "q1#2", "q1#3"]);
    assert.equal(asked() - before, 2, "the refused page was asked for again");
  } finally {
    data.pace.sleep = sleep;
  }
});

test("Delete for good needs the slug typed and two presses, sends the confirm body, and shows the receipt", async () => {
  const erased = [];
  data.initData({
    queueErased: async (q, receipt) => {
      erased.push([q.slug, receipt.id]);
      await showYourData();
    },
  });
  await open({
    health: HEALTH_030,
    more: (path, init) => {
      if (path === "/v1/owner/queues/q1/erase" && init.method === "POST") return { ok: true, receipt: RECEIPT };
      if (path === "/v1/owner/erasures") return { ok: true, erasures: [RECEIPT] };
      return undefined;
    },
  });
  const zone = $("settingsSlot").querySelector(".danger-zone");
  const input = zone.querySelector("input");
  const fire = button(zone, "Delete for good");
  const erases = () => callsTo("/v1/owner/queues/q1/erase");
  // What it deletes, that it cannot be undone, and what stays.
  assert.match(zone.textContent, /Deletes Q1 and its 1 item/);
  assert.match(zone.textContent, /This cannot be undone/);
  assert.match(zone.textContent, /What stays is a receipt/);

  // Not armed by a press alone, nor by the wrong text.
  assert.equal(fire.disabled, true);
  fire.click();
  type(input, "q2");
  assert.equal(fire.disabled, true);
  fire.click();
  fire.click();
  await settle();
  assert.equal(erases().length, 0);

  // The slug typed: the first press arms and sends nothing.
  type(input, "q1");
  assert.equal(fire.disabled, false);
  fire.click();
  await settle();
  assert.equal(erases().length, 0);
  assert.equal(fire.textContent, "Confirm: delete q1 for good");
  assert.match(fire.className, /btn--danger( |$)/);
  assert.match(zone.textContent, /Press again to delete q1 and everything in it\. This cannot be undone\./);
  assert.equal(button(zone, "Cancel").hidden, false);

  // Typing again disarms, and so does Cancel.
  type(input, "q1x");
  assert.equal(fire.textContent, "Delete for good");
  assert.equal(fire.disabled, true);
  type(input, "q1");
  fire.click();
  button(zone, "Cancel").click();
  assert.equal(fire.textContent, "Delete for good");
  assert.equal(input.value, "");
  assert.equal(erases().length, 0);

  // The second click of a double click is not a second decision.
  type(input, "q1");
  fire.click();
  const second = new Event("click", { bubbles: true });
  second.detail = 2;
  fire.dispatchEvent(second);
  await settle();
  assert.equal(erases().length, 0);
  assert.equal(fire.textContent, "Confirm: delete q1 for good");

  // Typed, armed, pressed again a moment later: one POST with the slug as the confirmation.
  pass(600);
  fire.click();
  await settle();
  assert.deepEqual(erases().map((c) => [c.method, c.body]), [["POST", { confirm: "q1" }]]);
  assert.deepEqual(erased, [["q1", "er_1"]]);
  // The receipt, in full, where the owner lands.
  const notice = $("erasedNotice");
  assert.match(notice.textContent, /The queue q1 is deleted for good/);
  assert.match(notice.textContent, /er_1/);
  assert.match(notice.textContent, new RegExp(RECEIPT.subject));
  assert.match(notice.textContent, /event 3, head c3c3/);
  assert.match(notice.textContent, /Not yet: the rows are being removed in the background/);
  assert.equal(document.activeElement, notice);
  state.erased = null;
});

test("a refused deletion changes nothing on the page but the message, and is disarmed", async () => {
  const erased = [];
  data.initData({ queueErased: async () => { erased.push(1); } });
  await open({
    health: HEALTH_030,
    more: (path) => (path === "/v1/owner/queues/q1/erase" ? { ok: false, error: { code: "bad_request", message: "confirm must be the queue's slug." } } : undefined),
  });
  const zone = $("settingsSlot").querySelector(".danger-zone");
  type(zone.querySelector("input"), "q1");
  const fire = button(zone, "Delete for good");
  fire.click();
  pass(600);
  fire.click();
  await settle();
  assert.deepEqual(erased, []);
  assert.match(zone.textContent, /confirm must be the queue's slug\. Nothing was deleted\./);
  assert.equal(fire.textContent, "Delete for good");
  assert.equal(fire.disabled, false);
});

test("a refusal the service wrote without a full stop still reads as two sentences", async () => {
  // The service's own refusals end without one: "No such queue", and the one that quotes the
  // confirmation it wants.
  for (const [message, reads] of [
    ["No such queue", /No such queue\. Nothing was deleted\.$/],
    ["Erasing a queue cannot be undone. To go ahead, send {\"confirm\":\"q1\"}", /send \{"confirm":"q1"\}\. Nothing was deleted\.$/],
    ["Wait a moment and try again! ", /try again! Nothing was deleted\.$/],
  ]) {
    await open({
      health: HEALTH_030,
      more: (path) => (path === "/v1/owner/queues/q1/erase" ? { ok: false, error: { code: "bad_request", message } } : undefined),
    });
    const zone = $("settingsSlot").querySelector(".danger-zone");
    type(zone.querySelector("input"), "q1");
    const fire = button(zone, "Delete for good");
    fire.click();
    pass(600);
    fire.click();
    await settle();
    const line = zone.querySelector(".status-line").textContent;
    assert.match(line, reads);
    assert.doesNotMatch(line, /\.\. | {2}/);
  }
});

test("a deletion says nothing was deleted only when the service refused it", async () => {
  const armAndFire = async () => {
    const zone = $("settingsSlot").querySelector(".danger-zone");
    type(zone.querySelector("input"), "q1");
    const fire = button(zone, "Delete for good");
    fire.click();
    pass(600);
    fire.click();
    await settle();
    return { zone, fire };
  };
  try {
    // No answer at all: the request may have reached the service, so the page does not say it did not.
    data.initData({ queueErased: async () => {} });
    await open({
      health: HEALTH_030,
      more: (path) => {
        if (path === "/v1/owner/queues/q1/erase") throw new TypeError("fetch failed");
        return undefined;
      },
    });
    const lost = await armAndFire();
    assert.match(lost.zone.textContent, /cannot tell whether the deletion went through/);
    assert.doesNotMatch(lost.zone.textContent, /Nothing was deleted/);
    assert.equal(lost.fire.textContent, "Delete for good", "disarmed");

    // The service said yes and the page then failed to move on: the receipt is shown where the
    // owner is, the controls stay off, and nothing says that nothing was deleted.
    data.initData({ queueErased: async () => { throw new Error("the view could not be drawn"); } });
    await open({ health: HEALTH_030, more: (path) => (path === "/v1/owner/queues/q1/erase" ? { ok: true, receipt: RECEIPT } : undefined) });
    const gone = await armAndFire();
    assert.match(gone.zone.textContent, /Deleted for good/);
    assert.doesNotMatch(gone.zone.textContent, /Nothing was deleted/);
    assert.match(gone.zone.querySelector(".receipt").textContent, /er_1/);
    assert.equal(gone.fire.disabled, true);
    assert.equal(gone.zone.querySelector("input").disabled, true);
  } finally {
    data.initData({ queueErased: async () => {} });
    state.erased = null;
  }
});

test("while a deletion is on its way nothing disarms it or says that nothing was deleted", async () => {
  const landed = [];
  data.initData({ queueErased: async (q, receipt) => { landed.push(receipt.id); } });
  let answer;
  try {
    await open({
      health: HEALTH_030,
      // The service takes its time: the answer comes when the test lets it.
      more: (path) => (path === "/v1/owner/queues/q1/erase" ? new Promise((resolve) => { answer = () => resolve({ ok: true, receipt: RECEIPT }); }) : undefined),
    });
    const zone = $("settingsSlot").querySelector(".danger-zone");
    const input = zone.querySelector("input");
    type(input, "q1");
    const fire = button(zone, "Delete for good");
    // The call log is shared by every test in this file, so count from here.
    const before = callsTo("/v1/owner/queues/q1/erase").length;
    fire.click();
    pass(600);
    fire.click();
    await settle();
    assert.match(zone.textContent, /Deleting\./);
    // Escape, Cancel, more typing and another press: none of them is heard now.
    const escape = new Event("keydown", { bubbles: true });
    escape.key = "Escape";
    fire.dispatchEvent(escape);
    button(zone, "Cancel").click();
    type(input, "q1x");
    fire.click();
    await settle();
    assert.match(zone.textContent, /Deleting\./);
    assert.doesNotMatch(zone.textContent, /Nothing was deleted|Cancelled|Disarmed/);
    assert.equal(fire.textContent, "Confirm: delete q1 for good");
    assert.equal(callsTo("/v1/owner/queues/q1/erase").length - before, 1, "one request, however many presses");
    answer();
    await settle();
    assert.deepEqual(landed, ["er_1"]);
  } finally {
    answer?.();
    data.initData({ queueErased: async () => {} });
    state.erased = null;
  }
});

test("the item count on Delete for good never understates what the overview could not list", async () => {
  await open({ health: HEALTH_030 });
  // The overview lists 500 items at most and counts those: at that number there may be more.
  state.overview.total = 500;
  overview.renderOverview();
  assert.match($("settingsSlot").querySelector(".danger-zone").textContent, /Deletes Q1 and its 500 or more items,/);
  state.overview.total = 499;
  overview.renderOverview();
  assert.match($("settingsSlot").querySelector(".danger-zone").textContent, /Deletes Q1 and its 499 items,/);
});

test("Delete my owner account needs the phrase typed and two presses, and closes on a receipt that can be saved", async () => {
  const closed = [];
  data.initData({ accountErased: (receipt) => closed.push(receipt) });
  const ownerReceipt = { ...RECEIPT, id: "er_2", kind: "owner" };
  await open({
    health: HEALTH_030,
    more: (path, init) => {
      if (path === "/v1/owner/erase" && init.method === "POST") return { ok: true, receipt: ownerReceipt };
      if (path === "/v1/owner/erasures") return { ok: true, erasures: [] };
      return undefined;
    },
  });
  await showYourData();
  assert.match($("dataSlot").textContent, /Nothing has been deleted from this account/);
  const zone = $("dataSlot").querySelector(".danger-zone");
  const input = zone.querySelector("input");
  const fire = button(zone, "Delete my owner account");
  assert.match(zone.textContent, /The master key in this tab stops working/);
  type(input, "erase my acount");
  assert.equal(fire.disabled, true);
  type(input, "erase my account");
  fire.click();
  await settle();
  assert.equal(callsTo("/v1/owner/erase").length, 0);
  assert.equal(fire.textContent, "Confirm: delete my owner account for good");
  pass(600);
  fire.click();
  await settle();
  assert.deepEqual(callsTo("/v1/owner/erase").map((c) => [c.path, c.method, c.body]), [["/v1/owner/erase", "POST", { confirm: "erase my account" }]]);
  assert.deepEqual(closed.map((r) => r.id), ["er_2"]);

  // The page the console closes on: the receipt, and a file of it, since the key no longer opens anything.
  const page = data.accountErasedPage(ownerReceipt, { hadKey: true });
  assert.match(page.textContent, /Your owner account is deleted for good/);
  assert.match(page.textContent, /no longer works and has been forgotten/);
  assert.match(page.textContent, /The owner account/);
  const link = page.querySelector("a");
  assert.equal(link.getAttribute("download"), `ruche-erasure-${DAY}.json`);
  // The file is the service's own answer, { receipt }, with no format name of the console's making.
  assert.deepEqual(JSON.parse(await savedFiles.at(-1).text()), { receipt: ownerReceipt });
});

// ── Two-step controls: the 600 ms after arming ────────────────────────────────
// A control that arms on the first press and acts on the second ignores every press, of any kind,
// that comes less than 600 ms after it was armed. Nobody has read "Confirm" in 40 ms.

// One press of each kind on a button that is switched on, as a browser delivers it.
const PRESS = {
  "a click": (b) => mouseClick(b),
  Enter: (b) => { b.focus(); pressEnter(); },
  Space: (b) => { b.focus(); pressSpace(); },
};
// What may follow the arming press without being a second decision.
const SLIPS = {
  ...PRESS,
  "the second click of a double click": (b) => mouseClick(b, 2),
  "the third click of a triple click": (b) => mouseClick(b, 3),
  "a held Enter repeating": (b) => { b.focus(); pressEnter({ repeat: true }); },
  "a held Space repeating": (b) => { b.focus(); pressSpace({ repeat: true }); },
};
/**
 * Drive one two-step control. `fresh()` readies it unarmed and answers { arm(kind), button(),
 * armed(), sent() }: how to make the arming press, the button that takes the second press,
 * whether it is armed, and how many times the service was asked to act.
 */
async function quietAfterArming(name, fresh) {
  assert.equal(twostep.quiet.ms, 600);
  for (const first of Object.keys(PRESS)) {
    const c = await fresh();
    const before = c.sent();
    await c.arm(first);
    assert.equal(c.armed(), true, `${name}: ${first} arms it`);
    assert.equal(c.sent(), before, `${name}: arming asks for nothing`);
    let since = 0;
    for (const gap of [0, 40, 599]) {
      pass(gap - since);
      since = gap;
      for (const [slip, make] of Object.entries(SLIPS)) {
        make(c.button());
        await settle();
        assert.equal(c.sent(), before, `${name}: armed by ${first}, then ${slip} ${gap} ms later asks for nothing`);
        assert.equal(c.armed(), true, `${name}: ${slip} ${gap} ms after arming leaves it armed`);
      }
    }
    // The same owner, by the mouse alone or the keyboard alone, 600 ms after arming: once.
    pass(600 - since);
    PRESS[first](c.button());
    await settle();
    assert.equal(c.sent(), before + 1, `${name}: armed by ${first}, then ${first} again 600 ms later acts once`);
  }
}

test("Delete for good and Delete my owner account ignore every press in the 600 ms after they are armed", async () => {
  data.initData({ queueErased: async () => {}, accountErased: () => {} });
  const erased = { ok: true, receipt: RECEIPT };
  const more = (path, init) => {
    if (init.method === "POST" && (path === "/v1/owner/queues/q1/erase" || path === "/v1/owner/erase")) return erased;
    return path === "/v1/owner/erasures" ? { ok: true, erasures: [] } : undefined;
  };
  try {
    await quietAfterArming("Delete for good", async () => {
      await open({ health: HEALTH_030, more });
      const zone = $("settingsSlot").querySelector(".danger-zone");
      type(zone.querySelector("input"), "q1");
      const fire = button(zone, "Delete for good");
      return { arm: (kind) => PRESS[kind](fire), button: () => fire, armed: () => fire.dataset.armed === "1" && fire.textContent === "Confirm: delete q1 for good", sent: () => callsTo("/v1/owner/queues/q1/erase").length };
    });
    await quietAfterArming("Delete my owner account", async () => {
      await open({ health: HEALTH_030, more });
      await showYourData();
      const zone = $("dataSlot").querySelector(".danger-zone");
      type(zone.querySelector("input"), "erase my account");
      const fire = button(zone, "Delete my owner account");
      return { arm: (kind) => PRESS[kind](fire), button: () => fire, armed: () => fire.dataset.armed === "1" && fire.textContent === "Confirm: delete my owner account for good", sent: () => callsTo("/v1/owner/erase").length };
    });
  } finally {
    data.initData({ queueErased: async () => {}, accountErased: () => {} });
    state.erased = null;
  }
});

test("the gate reads a press's own time when the page was busy, and only a time from the page's clock", () => {
  const gate = twostep.twoStep(document.createElement("button"));
  assert.equal(gate.armed, false);
  assert.equal(gate.confirms({ detail: 1 }), false, "nothing confirms what is not armed");
  gate.arm();
  const armedAt = clock.at;
  // The page was busy for 700 ms, and the click made 40 ms after arming is only heard now.
  pass(700);
  assert.equal(gate.confirms({ detail: 1, timeStamp: armedAt + 40 }), false);
  assert.equal(gate.confirms({ detail: 0, timeStamp: armedAt + 599 }), false);
  assert.equal(gate.confirms({ detail: 1, timeStamp: armedAt + 600 }), true);
  // A press queued before the control was armed is not a second decision either.
  assert.equal(gate.confirms({ detail: 1, timeStamp: armedAt - 5 }), false);
  // A time that cannot be this page's clock (none, zero, ahead of now, far behind it) reads as now.
  for (const timeStamp of [undefined, 0, -1, armedAt + 5000, 1797000000000, armedAt - 60000, "soon"]) {
    assert.equal(gate.confirms({ detail: 1, timeStamp }), true, `timeStamp ${timeStamp}`);
  }
  // A click count above one is never a second decision, however late.
  assert.equal(gate.confirms({ detail: 2 }), false);
  gate.disarm();
  assert.equal(gate.confirms({ detail: 1 }), false);
});

test("the account deletion says what stays, and claims nothing that is untrue while rows are still being removed", async () => {
  await open({ health: HEALTH_030, more: (path) => (path === "/v1/owner/erasures" ? { ok: true, erasures: [] } : undefined) });
  await showYourData();
  const zone = $("dataSlot").querySelector(".danger-zone").textContent;
  // No copy of the queues: that much is true. "Of anything" was not: the receipt stays, and so
  // does what the account's keys left with other owners.
  assert.doesNotMatch(zone, /no copy of anything/);
  assert.match(zone, /stop answering at once and their rows are removed in the background\. Ruche keeps no copy of them: export everything first/);
  assert.match(zone, /What stays is a receipt of hashes, numbers and dates, kept with no end date, and what your keys left with other owners\./);
  assert.match(zone, /Lines already written in another owner's event log keep the name they were written with, and any progress note, until that owner erases the queue\./);
  assert.match(zone, /Findings another owner already accepted stay with that owner under "erased contributor"\./);
  assert.match(zone, /Items your keys filed in another owner's team queue stay with their text under no name\./);
  // Closed rounds and checklist ticks are not among what stays.
  assert.doesNotMatch(zone.slice(zone.indexOf("What stays")), /round|tick/i);
  // The queue's own block keeps its sentence: a queue takes every finding on it along.
  await open({ health: HEALTH_030 });
  const queueZone = $("settingsSlot").querySelector(".danger-zone").textContent;
  assert.match(queueZone, /its rows are removed in the background\. Ruche keeps no copy: export the queue first/);
  assert.match(queueZone, /What stays is a receipt: a hash of the queue's id/);
  // A key pinned to the queue is not deleted with it: the block says where it is left, in the
  // words every page uses (docs/DESIGN.md of the service, "What stays").
  assert.match(queueZone, /No text and no ids\. A key that was pinned to this queue stays in your key list, revoked and naming no queue, until the account goes\.To arm, type the queue's address/);

  // The page a signed-in owner lands on: the rows are still going, and the receipt stays.
  const signedIn = data.accountErasedPage({ ...RECEIPT, id: "er_3", kind: "owner" }, { hadKey: false }).textContent;
  assert.doesNotMatch(signedIn, /holds nothing/);
  assert.match(signedIn, /their rows are being removed in the background\. Your Neorgon sign-in is untouched; once the removal finishes, Ruche keeps only the receipt under it\./);
  // With a key, the page says nothing about what Ruche holds: only that the key is gone.
  const withKey = data.accountErasedPage({ ...RECEIPT, id: "er_3", kind: "owner" }, { hadKey: true }).textContent;
  assert.doesNotMatch(withKey, /holds nothing|keeps only|no copy/);
});

test("the receipt shown after a queue is deleted follows the list under it once the deletion finishes", async () => {
  const issued = { ...RECEIPT, id: "er_7", doneAt: null, counts: null };
  const finished = { ...issued, doneAt: 1797000300000, counts: { events: 3, items: 2, queues: 1 } };
  let listed = [issued];
  await open({ health: HEALTH_030, more: (path) => (path === "/v1/owner/erasures" ? { ok: true, erasures: listed } : undefined) });
  state.erased = { what: "The queue q1", receipt: issued };
  await showYourData();
  const notice = () => $("erasedNotice");
  const card = () => notice().querySelector(".receipt").textContent;
  assert.match(notice().textContent, /Its rows are being removed in the background; this is the receipt\./);
  assert.match(card(), /Not yet: the rows are being removed in the background\./);
  assert.match(card(), /Counted when it finishes\./);
  assert.match($("erasuresSlot").textContent, /Deleting/);
  // The job finishes. The console's timer reloads the list, and the card above it says the same.
  notice().focus();
  listed = [finished];
  await data.refreshData({ poll: true });
  assert.doesNotMatch($("erasuresSlot").textContent, /Deleting/);
  assert.doesNotMatch(notice().textContent, /Not yet|being removed|Counted when it finishes/);
  assert.match(notice().textContent, /The queue q1 is deleted for good\./);
  assert.match(notice().textContent, /It no longer answers anywhere and its rows are removed; this is the receipt\./);
  assert.match(card(), /Removed3 events, 2 items, 1 queues/);
  assert.match(card(), /er_7/);
  // The notice is the same element, so focus and a screen reader's place stay on it.
  assert.equal(document.activeElement, notice());

  // A small queue is finished before the page has drawn: the card never says "Not yet" then.
  state.erased = { what: "The queue q1", receipt: issued };
  await showYourData();
  assert.doesNotMatch(notice().textContent, /Not yet|being removed/);
  assert.match(card(), /Removed3 events, 2 items, 1 queues/);
  state.erased = null;
});

test("the Activity sheet shows the queue's events newest first, readable, with their place in the chain", async () => {
  const opens = [];
  activity.initActivity({ open: (id, opener) => opens.push([id, opener]) });
  const page = (after) => ({ ok: true, events: EVENTS.filter((e) => e.seq > after), after: 3, head: 3 });
  await open({ more: (path) => (path === "/v1/owner/queues/q1/events?after=0" ? page(0) : path === "/v1/owner/queues/q1/events?after=3" ? page(3) : undefined) });
  const sheet = $("activitySheet");
  const slot = $("activitySlot");
  sheet.open = true;
  sheet.dispatchEvent(new Event("toggle"));
  await settle();
  const rows = () => slot.querySelectorAll(".activity__row");
  const order = () => rows().map((r) => Number(r.dataset.seq));
  assert.deepEqual(order(), [3, 2, 1]);
  // Readable: who did what to which item, with the note an agent left.
  assert.match(rows()[0].textContent, /scout!abcdefghij reported progress on q1#3 Check the flag: reading <b>the spec<\/b>/);
  assert.match(rows()[1].textContent, /scout!abcdefghij claimed q1#3 Check the flag/);
  assert.match(rows()[2].textContent, /You added q1#3 Check the flag/);
  assert.deepEqual(rows().map((r) => r.dataset.by), ["agent", "agent", "owner"]);
  // An agent's note is text, never markup.
  assert.equal(slot.querySelector("b"), null);
  // The chain position of each row, and what the rows on screen say about the chain.
  assert.match(rows()[0].textContent, /#3 c3c3c3c3c3c3 item\.progress/);
  assert.match(rows()[0].querySelector(".activity__chain").getAttribute("title"), new RegExp(`Hash ${"c3".repeat(32)}, following ${"b2".repeat(32)}`));
  assert.match($("activityChain").textContent, /Showing 3 of 3 events, newest first\..*the 3 shown link up, ending at the queue's head c3c3c3c3c3c3\./);
  // Who is at work right now, from the overview.
  assert.match($("activityNow").textContent, /At work now: 1 claim on q1#3 Check the flag\./);
  // A row opens its item.
  rows()[0].querySelector("[data-item]").click();
  assert.equal(opens.at(-1)[0], "item1");

  // A refresh adds what happened since on top, and leaves the rows already drawn where they were.
  const submitted = { seq: 4, at: 1797000180000, type: "finding.submitted", itemId: "item1", actor: "agent:scout!abcdefghij", detail: "answered", hash: "d4".repeat(32), prevHash: "c3".repeat(32) };
  const first = rows()[0];
  first.querySelector("[data-item]").focus();
  useWorld({ events: 4, eventHead: "d4".repeat(32), more: (path) => (path === "/v1/owner/queues/q1/events?after=3" ? { ok: true, events: [submitted], after: 4, head: 4 } : undefined) });
  await overview.refreshOverview();
  await settle();
  assert.deepEqual(order(), [4, 3, 2, 1]);
  assert.equal(rows()[1], first);
  assert.equal(document.activeElement, first.querySelector("[data-item]"));
  assert.match(rows()[0].textContent, /scout!abcdefghij submitted a finding on q1#3 Check the flag: answered/);
  assert.match(slot.textContent, /1 new event\./);
  assert.match($("activityChain").textContent, /Showing 4 of 4 events/);
  // Only what came after the newest row was asked for.
  assert.equal(callsTo("/v1/owner/queues/q1/events").at(-1).path, "/v1/owner/queues/q1/events?after=3");
  sheet.open = false;
});

test("the Activity sheet starts a page behind the head and walks back on Load earlier", async () => {
  const all = Array.from({ length: 150 }, (_, i) => ({
    seq: i + 1, at: 1797000000000 + i * 1000, type: "item.progress", itemId: "item1", actor: "agent:scout!abcdefghij", detail: `note ${i + 1}`,
    hash: `h${i + 1}`, prevHash: i ? `h${i}` : "genesis",
  }));
  const asked = [];
  await open({
    events: 150, eventHead: "h150",
    more: (path) => {
      const m = /^\/v1\/owner\/queues\/q1\/events\?after=(\d+)$/.exec(path);
      if (!m) return undefined;
      asked.push(Number(m[1]));
      return { ok: true, events: all.filter((e) => e.seq > Number(m[1])).slice(0, 100), after: 0, head: 150 };
    },
  });
  const sheet = $("activitySheet");
  const slot = $("activitySlot");
  sheet.open = true;
  sheet.dispatchEvent(new Event("toggle"));
  await settle();
  const seqs = () => slot.querySelectorAll(".activity__row").map((r) => Number(r.dataset.seq));
  assert.deepEqual(asked, [50]);
  assert.equal(seqs().length, 100);
  assert.deepEqual([seqs()[0], seqs().at(-1)], [150, 51]);
  assert.match($("activityChain").textContent, /Showing 100 of 150 events/);
  const more = button(slot, "Load earlier");
  assert.equal(more.hidden, false);
  more.click();
  await settle();
  assert.deepEqual(asked, [50, 0]);
  assert.equal(seqs().length, 150);
  assert.deepEqual([seqs()[0], seqs().at(-1)], [150, 1]);
  assert.equal(more.hidden, true);
  sheet.open = false;
});

test("the chain check reads a broken link and a head that does not match", () => {
  const rows = EVENTS.map((e) => ({ ...e }));
  assert.deepEqual(activity.chainOf(rows, { events: 3, eventHead: "c3".repeat(32) }), { ok: true, count: 3, head: true });
  // The overview is older than the log: the links still hold, the head is not compared.
  assert.deepEqual(activity.chainOf(rows, { events: 2, eventHead: "b2".repeat(32) }), { ok: true, count: 3, head: false });
  assert.deepEqual(activity.chainOf(rows, { events: 3, eventHead: "ff".repeat(32) }), { ok: false, at: 3, head: true });
  rows[2].prevHash = "00".repeat(32);
  assert.deepEqual(activity.chainOf(rows, null), { ok: false, at: 3 });
  // Rows that came without their hashes prove nothing, so no link and no head is claimed for them.
  const bare = EVENTS.map(({ hash: _h, prevHash: _p, ...e }) => e);
  assert.deepEqual(activity.chainOf(bare, { events: 3, eventHead: "c3".repeat(32) }), { ok: true, count: 3, head: false, unhashed: true });
});

test("an Activity log served without hashes is listed, and nothing is said about its chain", async () => {
  const bare = EVENTS.map(({ hash: _h, prevHash: _p, ...e }) => e);
  await open({ more: (path) => (path.startsWith("/v1/owner/queues/q1/events?after=") ? { ok: true, events: bare, after: 3, head: 3 } : undefined) });
  const sheet = $("activitySheet");
  sheet.open = true;
  sheet.dispatchEvent(new Event("toggle"));
  await settle();
  assert.equal($("activitySlot").querySelectorAll(".activity__row").length, 3);
  assert.match($("activityChain").textContent, /Showing 3 of 3 events, newest first\. The service sent them without their hashes/);
  assert.doesNotMatch($("activityChain").textContent, /link up/);
  sheet.open = false;
});

test("asks are offered as a kind of item only where the service has them", async () => {
  const { itemFields } = await import("../js/console/ui.js");
  const health = state.health;
  const kinds = (item) => {
    const form = document.createElement("form");
    form.append(...itemFields(item).filter(Boolean));
    return form.querySelectorAll("option").map((o) => o.getAttribute("value")).filter((v) => v === "ask" || v === "docs");
  };
  try {
    state.health = { reachable: true, features: ["asks"] };
    assert.deepEqual(kinds(), ["docs", "ask"]);
    state.health = { reachable: true, features: [] };
    assert.deepEqual(kinds(), ["docs"]);
    state.health = null;
    assert.deepEqual(kinds(), ["docs"]);
    assert.deepEqual(kinds({ kind: "ask" }), ["docs", "ask"], "an item that is one keeps its kind");
  } finally {
    state.health = health;
  }
});

test("a link from an agent is read once, and leaves the address bar", () => {
  const before = globalThis.history;
  const seen = [];
  globalThis.history = { replaceState: (...a) => seen.push(a[2]) };
  location.pathname = "/console.html";
  try {
    for (const hash of ["", "#ways", "#adoption"]) {
      location.hash = hash;
      assert.equal(adoptlink.takeAdoptSecret(), null, hash);
    }
    assert.deepEqual(seen, []);
    // Cut short or too long: no use, and still out of the address, because part of a secret is one.
    for (const cut of ["", "short", "s".repeat(129)]) {
      location.hash = `#adopt=${cut}`;
      assert.equal(adoptlink.takeAdoptSecret(), "", cut);
    }
    assert.deepEqual(seen, Array(3).fill("/console.html"));
    // Whatever the service takes for a secret, encoded or as it is.
    const odd = "my own secret: 100% & more?";
    for (const [hash, secret] of [["s".repeat(43), "s".repeat(43)], [encodeURIComponent(odd), odd], ["a-bare-100%-percent-sign", "a-bare-100%-percent-sign"]]) {
      location.hash = `#adopt=${hash}`;
      assert.equal(adoptlink.takeAdoptSecret(), secret);
    }
    assert.equal(seen.length, 6);
    // It runs before every other script that could read the address: deferred scripts and modules
    // run in the order of the page.
    const scripts = [...PAGE_HTML.matchAll(/<script[^>]*\bsrc="([^"]+)"[^>]*>/g)];
    assert.equal(scripts[0][1], "js/adopt-link.js");
    assert.ok(scripts.every((s) => /\bdefer\b|type="module"/.test(s[0])), "none of them runs ahead of its turn");
    assert.equal(PAGE_HTML.match(/<script(?![^>]*\bsrc=)[^>]*>[^<]*location\.(hash|href)/), null);
  } finally {
    location.hash = "";
    globalThis.history = before;
  }
});

test("taking over an agent's queues asks first, sends one new recovery secret, and keeps it across a retry", async () => {
  const opens = [];
  let skipped = 0;
  const secret = "agents-own-secret-0123456789abcdef";
  const before = callsTo("/v1/owners/adopt").length;
  const panel = ownerkey.adoptPanel({ secret, onOpen: (key) => opens.push(key), onSkip: () => { skipped += 1; } });
  document.body.append(panel);
  const button = (text) => panel.querySelectorAll("button").find((b) => b.textContent === text);
  assert.match(panel.textContent, /Go on only if the link came from an agent you run/);
  assert.ok(!panel.textContent.includes(secret), "the agent's secret is not put on the page");
  // The way back is on the page before anything is sent.
  const own = panel.querySelector("#adoptRecovery").value;
  assert.match(own, /^[A-Za-z0-9_-]{43}$/);
  assert.match(panel.textContent, /Store this in a password manager first/);
  await settle();
  assert.equal(callsTo("/v1/owners/adopt").length, before, "opening the link alone changes nothing");
  button("Not now").dispatchEvent(new Event("click"));
  assert.equal(skipped, 1);

  env.routes = (path) => (path === "/v1/owners/adopt" ? { ok: false, error: { code: "not_a_route", message: "No route" } } : undefined);
  button("Make these queues mine").dispatchEvent(new Event("click"));
  await settle();
  assert.match(panel.textContent, /This deployment does not serve this yet/);
  const first = callsTo("/v1/owners/adopt").at(-1).body;
  assert.deepEqual(Object.keys(first).sort(), ["adopt", "tripSecret"]);
  assert.equal(first.adopt, secret);
  assert.equal(first.tripSecret, own);
  assert.doesNotMatch(panel.textContent, /may be yours already/, "a refusal changed nothing");

  // The answer is lost on its way: nobody knows whether it went through, and the page says so.
  // While it is under way there is no leaving.
  env.routes = (path) => {
    if (path === "/v1/owners/adopt") throw new TypeError("network");
  };
  button("Make these queues mine").dispatchEvent(new Event("click"));
  assert.ok(button("Not now").disabled && button("Make these queues mine").disabled);
  // The same link pasted again does not take the page, and the only copy of that secret, away.
  const { adoptLinkPasted } = await import("../js/console/main.js");
  const held = [globalThis.history, location.reload];
  let left = 0;
  const pasted = () => {
    location.hash = `#adopt=${secret}`;
    adoptLinkPasted();
    assert.equal(location.hash, "");
    return left;
  };
  globalThis.history = { replaceState() { location.hash = ""; } };
  location.reload = () => { left += 1; location.hash = ""; };
  try {
    assert.equal(pasted(), 0, "while it is under way");
    await settle();
    assert.match(panel.textContent, /The queues may be yours already\. Press again to find out/);
    assert.equal(panel.querySelector("#adoptRecovery").value, own);
    assert.ok(!button("Not now").disabled && !button("Make these queues mine").disabled);
    assert.equal(pasted(), 0, "after the answer was lost");
    // A refusal of the next press says nothing about the one before it.
    for (const [code, message, said, wait] of [
      ["rate_limited", "Registration is limited to 3 a minute per address", /per address\. The queues may be yours already\. Press again in a minute to/, "60"],
      ["rate_limited", "Limited to 10 an hour; try again after the hour turns", /hour turns\. The queues may be yours already\. Press again in 41 minutes to/, "2431"],
      ["rate_limited", "Limited", /Limited\. The queues may be yours already\. Press again to/],
      ["busy", "The queue is busy; nothing was written. Retry in a moment", /in a moment\. The queues may be yours already/, "1"],
    ]) {
      env.routes = (path) => (path === "/v1/owners/adopt" ? { ok: false, error: { code, message }, headers: { "retry-after": wait } } : undefined);
      button("Make these queues mine").dispatchEvent(new Event("click"));
      await settle();
      assert.match(panel.textContent, said);
    }
    // Leaving takes a second press, after a word on what would be lost.
    button("Not now").dispatchEvent(new Event("click"));
    assert.equal(skipped, 1);
    assert.match(panel.textContent, /the only way back to them\. Store it, and press Not now again/);
    assert.equal(pasted(), 0);
  } finally {
    [globalThis.history, location.reload] = held;
  }

  const key = `rk_${"c".repeat(32)}`;
  env.routes = (path) => (path === "/v1/owners/adopt"
    ? { ok: true, key, trip: "abcdefghij", display: "alpha!abcdefghij", recoverable: true, returning: false, retired: 0, queues: ["docs-sweep"] }
    : undefined);
  button("Make these queues mine").dispatchEvent(new Event("click"));
  await settle();
  assert.equal(callsTo("/v1/owners/adopt").at(-1).body.tripSecret, first.tripSecret, "a second press is a retry, not a second person");
  assert.equal(panel.querySelector("#ownerMasterKey").value, key);
  assert.equal(panel.querySelector("#ownerRecovery").value, own);
  assert.equal(panel.querySelector("#adoptRecovery"), null, "shown once, with the key");
  assert.match(panel.textContent, /Yours now: docs-sweep\./);
  assert.match(panel.textContent, /revoke its key in the console, under Keys/);
  button("Open the console with this key").dispatchEvent(new Event("click"));
  assert.deepEqual(opens, [key]);
  assert.equal(ownerkey.adoptUnsettled(), false);

  // A plain refusal leaves nothing open: no word of queues that may be yours, and one press leaves.
  const other = ownerkey.adoptPanel({ secret, onOpen() {}, onSkip: () => { skipped += 1; } });
  document.body.replaceChildren(other);
  const press = (text) => other.querySelectorAll("button").find((b) => b.textContent === text).dispatchEvent(new Event("click"));
  env.routes = (path) => (path === "/v1/owners/adopt" ? { ok: false, error: { code: "busy", message: "Nothing was written. Retry in a moment" } } : undefined);
  press("Make these queues mine");
  await settle();
  assert.doesNotMatch(other.textContent, /may be yours/);
  press("Not now");
  assert.equal(skipped, 2);
  env.routes = undefined;
});

test("recovery sends recover: true and says that it retires the earlier master keys", async () => {
  const opens = [];
  const panel = ownerkey.recoverPanel({ onOpen: (key) => opens.push(key) });
  document.body.append(panel);
  const input = panel.querySelector("#ownerRecoverSecret");
  const form = panel.querySelector("form");
  const registers = () => callsTo("/v1/owners/register");
  assert.match(panel.textContent, /Recovering retires the master keys you had before/);

  // A typo: the service answers 404 and creates nothing, and the page says so and keeps the field.
  env.routes = (path) => (path === "/v1/owners/register" ? { ok: false, error: { code: "not_found", message: "No owner has that recovery secret; nothing was created" } } : undefined);
  input.value = "a-recovery-secret-with-a-typo";
  form.dispatchEvent(new Event("submit"));
  await settle();
  assert.deepEqual(registers().at(-1).body, { tripSecret: "a-recovery-secret-with-a-typo", recover: true });
  assert.equal(registers().at(-1).method, "POST");
  assert.match(panel.textContent, /No owner has that recovery secret, and nothing was created/);
  assert.equal(panel.querySelector("#ownerMasterKey"), null, "no key is shown");
  assert.equal(input.value, "a-recovery-secret-with-a-typo");

  // The right secret: a new master key, and the truth about the old ones.
  const key = `rk_${"b".repeat(32)}`;
  env.routes = (path) => (path === "/v1/owners/register"
    ? { ok: true, key, trip: "abcdefghij", display: "maintainer!abcdefghij", recoverable: true, returning: true, retired: 1 }
    : undefined);
  input.value = "the-right-recovery-secret";
  form.dispatchEvent(new Event("submit"));
  await settle();
  assert.deepEqual(registers().at(-1).body, { tripSecret: "the-right-recovery-secret", recover: true });
  assert.equal(panel.querySelector("#ownerMasterKey").value, key);
  assert.match(panel.textContent, /The earlier master key of this owner no longer works/);
  assert.doesNotMatch(panel.textContent, /keep working/);
  assert.equal(input.value, "");

  // The page claims a retirement only on the service's own count: none to retire, and no count at all.
  const answer = (extra) => {
    env.routes = (path) => (path === "/v1/owners/register"
      ? { ok: true, key, trip: "abcdefghij", display: "maintainer!abcdefghij", recoverable: true, returning: true, ...extra }
      : undefined);
    input.value = "the-right-recovery-secret";
    form.dispatchEvent(new Event("submit"));
    return settle();
  };
  await answer({ retired: 0 });
  assert.match(panel.textContent, /had no earlier master key still working/);
  await answer({});
  assert.match(panel.textContent, /did not say that it retired the earlier ones/);
  assert.doesNotMatch(panel.textContent, /no longer work/);
  panel.remove();
});

// ── The whole console, from its entry module, in the page it ships with ───────
// Everything above drives single modules in a hand-built page. From here on the body is
// console.html's own markup, js/console-app.js is imported the way the page imports it, and the
// tests press what an owner presses. The key in the tab is a master key, so every call is a fetch.

const PAGE_HTML = readFileSync(new URL("../console.html", import.meta.url), "utf8");
const SELF_CLOSING = new Set(["path", "circle"]);

/** Replace the hand-built body with console.html's own, element for element. */
function mountConsolePage() {
  const markup = /<body>([\s\S]*)<\/body>/.exec(PAGE_HTML)[1].replace(/<!--[\s\S]*?-->/g, "");
  document.body.replaceChildren();
  document.activeElement = document.body;
  const stack = [document.body];
  const token = /<\/([a-z0-9]+)>|<([a-z0-9]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  for (let m; (m = token.exec(markup));) {
    if (m[1]) {
      assert.equal(stack.pop().localName, m[1], `console.html closes <${m[1]}> where it opened it`);
    } else if (m[2]) {
      const node = document.createElement(m[2]);
      for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) node.setAttribute(a[1], a[2] ?? "");
      stack.at(-1).append(node);
      if (!m[4] && !SELF_CLOSING.has(m[2])) stack.push(node);
    } else if (m[5].trim()) {
      stack.at(-1).append(m[5]);
    }
  }
  assert.equal(stack.length, 1, "console.html's body is balanced");
}

/** Every module file reached from `entry` through its relative imports. */
function importGraph(entry) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file.href)) return;
    seen.add(file.href);
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) walk(new URL(m[1], file));
    for (const m of source.matchAll(/^\s*import\s+['"](\.[^'"]+)['"]/gm)) walk(new URL(m[1], file));
  };
  walk(entry);
  return seen;
}

// A small deployment behind the whole console: one owner with a master key, one queue, one item
// with one finding the leak check flags, and three keys. Every answer is built fresh, as a real
// response is: the client strips `ok` from what it gets.
const MASTER_PREFIX = "rk_aaaaaa";
const svc = {};
function resetService() {
  Object.assign(svc, {
    dead: false, // the master key stopped working: every owner route answers 401
    queue: { id: "queue1", slug: "q1", name: "Q1", visibility: "private", verify: false, team: false, events: 3, eventHead: "c3".repeat(32) },
    items: [{ ...ITEM, status: "review", activeClaims: 0, findings: 1, pendingFindings: 1 }],
    finding: {
      id: "finding1", itemId: "item1", review: "pending", visibility: "private", reviewNote: null, outcome: "answered",
      author: "scout!abcdefghij", contributor: true, external: true, summary: "It reads the flag from the environment",
      body: "See /Users/somebody/project and http://localhost:3000", evidence: [], assertions: [], createdAt: 1797000000000,
    },
    keys: [
      { id: "key1", label: "laptop", display: "laptop", prefix: "rk_laptop", role: "owner", master: false, canPost: true, queueId: null, revoked: false, lastUsedAt: null, createdAt: 1 },
      { id: "key2", label: "outside scout", display: "scout!abcdefghij", prefix: "rk_scout1", role: "contributor", master: false, canPost: false, queueId: null, revoked: false, lastUsedAt: null, createdAt: 1 },
      { id: "key0", label: "maintainer!abcdefghij", display: "maintainer!abcdefghij", prefix: MASTER_PREFIX, role: "owner", master: true, canPost: true, queueId: null, revoked: false, lastUsedAt: null, createdAt: 1 },
    ],
    erasures: [],
    more: () => undefined,
  });
}
resetService();
const UNAUTHORIZED = { ok: false, error: { code: "unauthorized", message: "Missing or unknown key" } };
function consoleRoutes(path, init = {}) {
  const method = init.method || "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  const extra = svc.more(path, init, body);
  if (extra !== undefined) return extra;
  if (path === "/v1/health") return { ...HEALTH_030 };
  if (path === "/v1/owners/register") return { ok: true, key: `rk_${"n".repeat(32)}`, trip: "abcdefghij", display: "maintainer!abcdefghij", recoverable: true, returning: false };
  if (svc.dead && path.startsWith("/v1/owner/")) return structuredClone(UNAUTHORIZED);
  if (path === "/v1/owner/me") return { ok: true, label: "maintainer!abcdefghij", keyless: true, queues: [{ ...svc.queue }] };
  if (path === "/v1/owner/queues/q1") {
    const counts = Object.fromEntries(["open", "in_progress", "review", "stuck", "done", "dropped"].map((st) => [st, svc.items.filter((i) => i.status === st).length]));
    return { ok: true, queue: { ...svc.queue }, counts, items: svc.items.map((i) => ({ ...i })), total: svc.items.length, updatedAt: 1797000000000 };
  }
  if (path === "/v1/owner/queues/q1/claims") return { ok: true, quorum: { enabled: false, waiting: 0 } };
  if (path === "/v1/owner/queues/queue1/items" && method === "POST") {
    if (!(Number.isInteger(body.maxParallel) && body.maxParallel >= 1 && body.maxParallel <= 10)) return { ok: false, error: { code: "invalid", message: "maxParallel must be between 1 and 10" } };
    const number = svc.items.length + 3;
    const item = { ...ITEM, id: `item${number}`, ref: `q1#${number}`, title: body.title, status: "open", activeClaims: 0, maxParallel: body.maxParallel };
    svc.items.push(item);
    return { ok: true, item: { ...item } };
  }
  if (path === "/v1/owner/items/item1") {
    return { ok: true, item: { ...svc.items[0], brief: "", doneWhen: "", boundaries: "", context: "", refs: [], tags: [], steps: [], round: null, createdAt: 1 }, claims: [], findings: [structuredClone(svc.finding)], rounds: [], events: [] };
  }
  if (path === "/v1/owner/findings/finding1" && method === "PATCH") {
    // As the service answers: published is where the finding stands after the call, alreadyPublic
    // that it was public before it too, and the leak check runs only on a finding not yet public.
    const before = svc.finding.visibility;
    if (body.visibility === "public" && before !== "public" && !body.confirm) return { ok: true, published: false, alreadyPublic: false, warnings: ["a home directory path", "localhost"] };
    if (body.review) svc.finding.review = body.review;
    if (body.visibility) svc.finding.visibility = body.visibility;
    const published = svc.finding.visibility === "public";
    return { ok: true, published, alreadyPublic: published && before === "public", warnings: [] };
  }
  if (path === "/v1/owner/keys") return { ok: true, keys: svc.keys.map((k) => ({ ...k })) };
  const revoke = /^\/v1\/owner\/keys\/(\w+)\/revoke$/.exec(path);
  if (revoke && method === "POST") {
    const key = svc.keys.find((k) => k.id === revoke[1]);
    key.revoked = true;
    if (key.master) svc.dead = true;
    return { ok: true };
  }
  if (path === "/v1/owner/erasures") return { ok: true, erasures: svc.erasures.map((r) => ({ ...r })) };
  return undefined;
}

/** Mount the page and import its entry module once; later tests start from the open console. */
let consoleLoaded = null;
function loadConsole() {
  consoleLoaded ??= (async () => {
    mountConsolePage();
    resetService();
    env.routes = consoleRoutes;
    state.slug = null;
    state.overview = null;
    state.view = "queue";
    // The health check is read once and kept; the tests above left an older deployment's in place.
    await data.loadFeatures({ fresh: true });
    // The console's timers (the 15 s poll among them) are kept, not started: a test runs the poll
    // when it wants one, and nothing is left ticking when the file is done.
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = (fn, ms) => page.intervals.push({ fn, ms });
    try {
      await import("../js/console-app.js");
      await settle();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  })();
  return consoleLoaded;
}
const poll = async () => {
  page.intervals.find((i) => i.ms === 15000).fn();
  await settle();
};
const sideButton = (text) => $("console").querySelectorAll(".side-btn").find((b) => b.textContent.startsWith(text));

test("the page's entry module loads every console module and opens the console with the key in the tab", async () => {
  // A module that does not parse, or imports a name that is not there, rejects this import.
  await loadConsole();
  // The module the page names is the one imported here, and its graph holds every console module.
  assert.equal(document.querySelector("script[type=\"module\"]").getAttribute("src"), "js/console-app.js");
  const graph = importGraph(new URL("../js/console-app.js", import.meta.url));
  const dir = new URL("../js/console/", import.meta.url);
  const modules = readdirSync(dir).filter((name) => name.endsWith(".js"));
  assert.ok(modules.length >= 13, "js/console/ holds the console's modules");
  for (const name of modules) assert.ok(graph.has(new URL(name, dir).href), `js/console/${name} is reached from js/console-app.js`);
  for (const name of ["backend.js", "ownerkey.js", "board.js", "dialogs.js", "utils.js"]) assert.ok(graph.has(new URL(`../js/${name}`, import.meta.url).href), `js/${name} is reached too`);
  // It started: the gate is away, the queue is drawn from the page's own elements, the poll is set.
  assert.equal($("gate").hidden, true);
  assert.equal($("console").hidden, false);
  assert.equal($("queueView").hidden, false);
  assert.equal($("queueName").textContent, "Q1");
  assert.match($("queueList").textContent, /Q1/);
  assert.match($("itemsSlot").textContent, /Check the flag/);
  assert.ok(sideButton("Forget key"), "key mode offers Forget key");
  assert.deepEqual(page.intervals.map((i) => i.ms).sort((a, b) => a - b), [1000, 15000, 30000]);
  // Each account view opens from the side without an error.
  for (const view of ["keys", "standing", "known", "reliability", "data"]) {
    sideButton({ keys: "Keys", standing: "Standing", known: "Known facts", reliability: "Reliability", data: "Your data" }[view]).click();
    await settle();
    assert.equal($(`${view}View`).hidden, false, `${view} shows`);
    assert.equal(state.view, view);
  }
  assert.match($("keysSlot").textContent, /outside scout/);
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  assert.equal(state.view, "queue");
});

// What a browser does with Enter on the element that has the focus: a keydown there and, unless a
// handler prevented it, a click of that element if it is a button that is switched on. A key held
// down sends the keydown again and again with `repeat` set.
function pressEnter({ repeat = false } = {}) {
  const at = document.activeElement;
  const down = new Event("keydown", { bubbles: true });
  down.key = "Enter";
  down.repeat = repeat;
  at.dispatchEvent(down);
  if (down.defaultPrevented || at.localName !== "button" || at.disabled) return;
  const click = new Event("click", { bubbles: true });
  click.detail = 0;
  at.dispatchEvent(click);
}
// Space on a button: nothing on keydown, and a click of it when the key comes up. While the key is
// held it only repeats its keydown.
function pressSpace({ repeat = false } = {}) {
  const at = document.activeElement;
  const down = new Event("keydown", { bubbles: true });
  down.key = " ";
  down.repeat = repeat;
  at.dispatchEvent(down);
  if (repeat) return;
  const up = new Event("keyup", { bubbles: true });
  up.key = " ";
  at.dispatchEvent(up);
  if (down.defaultPrevented || up.defaultPrevented || at.localName !== "button" || at.disabled) return;
  const click = new Event("click", { bubbles: true });
  click.detail = 0;
  at.dispatchEvent(click);
}
// A mouse click, with its click count: 1 for a single click, 2 and 3 for the later clicks of a
// double and a triple click.
function mouseClick(node, count = 1) {
  if (node.disabled) return;
  const click = new Event("click", { bubbles: true });
  click.detail = count;
  node.dispatchEvent(click);
}
async function holdEnter(repeats = 3) {
  pressEnter();
  await settle();
  for (let n = 0; n < repeats; n++) {
    pressEnter({ repeat: true });
    await settle();
  }
}
// The second click of a double click: it lands on whatever is under the pointer by then, with detail 2.
async function secondClick(node) {
  if (!node.disabled) {
    const click = new Event("click", { bubbles: true });
    click.detail = 2;
    node.dispatchEvent(click);
  }
  await settle();
}
async function openItemPanel() {
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  $("itemsSlot").querySelector("[data-item]").click();
  await settle();
  return $("itemPanel");
}
const reviews = () => callsTo("/v1/owner/findings/finding1").map((c) => c.body);

test("an item with no checklist draws no stray text where the checklist would be", async () => {
  await loadConsole();
  resetService();
  await openItemPanel();
  // A section that is not there is left out, not drawn as the word "null".
  const body = $("itemPanelBody");
  assert.equal(body.childNodes.filter((n) => !(n instanceof Element)).map((n) => n.textContent).join(""), "");
  assert.doesNotMatch(body.textContent, /null/);
});

test("a held Enter or a double click on Publish never carries through the leak warning", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  const before = reviews().length;
  button(panel, "Publish").focus();
  await holdEnter();
  // One request, the one the warning answered. Nothing was sent with confirm.
  assert.deepEqual(reviews().slice(before), [{ review: "accepted", visibility: "public" }]);
  const warning = panel.querySelector(".notice--warn");
  assert.match(warning.textContent, /may leak something private.*a home directory path.*localhost/);
  // The warning itself has the focus, not a button the key still held down would press.
  assert.equal(document.activeElement, warning);
  assert.equal(warning.getAttribute("tabindex"), "-1");
  // On the confirming button a repeated key is refused, and so is the second click of a double click.
  const anyway = button(panel, "Publish anyway");
  anyway.focus();
  pressEnter({ repeat: true });
  await settle();
  await secondClick(anyway);
  assert.equal(reviews().length, before + 1);
  assert.equal(svc.finding.visibility, "private");
  // Keep it private puts the warning away and says so.
  button(panel, "Keep it private").click();
  assert.equal(panel.querySelector(".notice--warn"), null);
  assert.match(panel.textContent, /Kept private\./);

  // Two decisions publish: Publish, then one press of Publish anyway once the warning has been up a moment.
  button(panel, "Publish").click();
  await settle();
  pass(600);
  button(panel, "Publish anyway").focus();
  pressEnter();
  await settle();
  assert.deepEqual(reviews().slice(before + 1), [{ review: "accepted", visibility: "public" }, { review: "accepted", visibility: "public", confirm: true }]);
  assert.equal(svc.finding.visibility, "public");

  // Unpublish now sits where Publish was, and the other way round after it. The second click of a
  // double click lands on whichever took the place, and is not a decision either way.
  const sent = reviews().length;
  await secondClick(button(panel, "Unpublish"));
  assert.equal(reviews().length, sent);
  button(panel, "Unpublish").click();
  await settle();
  await secondClick(button(panel, "Publish"));
  assert.deepEqual(reviews().slice(sent), [{ visibility: "private" }]);
  assert.equal(svc.finding.visibility, "private");
  panel.close();
});

test("Publish on a finding made public since the panel was drawn raises no leak warning and draws Unpublish", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  // Another tab accepted and published it after this panel was drawn: the panel still offers Publish.
  svc.finding.review = "accepted";
  svc.finding.visibility = "public";
  const before = reviews().length;
  button(panel, "Publish").click();
  await settle();
  // One request. The service answers published: true and alreadyPublic: true, with no warnings:
  // nothing was held back, so there is nothing to confirm.
  assert.deepEqual(reviews().slice(before), [{ review: "accepted", visibility: "public" }]);
  assert.equal(panel.querySelector(".notice--warn"), null);
  assert.doesNotMatch(panel.textContent, /Not published yet/);
  assert.ok(button(panel, "Unpublish"), "the panel is drawn again from the finding as it stands");
  assert.equal(svc.finding.visibility, "public");
  panel.close();
});

test("a held Enter or a double click on Revoke arms it and revokes nothing; a second decision revokes once", async () => {
  await loadConsole();
  resetService();
  const keys = await import("../js/console/keys.js");
  sideButton("Keys").click();
  await settle();
  const revokes = () => env.calls.filter((c) => /^\/v1\/owner\/keys\/\w+\/revoke$/.test(c.path));
  const before = revokes().length;
  const revoke = (label) => $("keysSlot").querySelectorAll("button").find((b) => new RegExp(`evoke ${label}$`).test(b.getAttribute("aria-label") || ""));
  // Every key that is not revoked has the button, the master key of this tab among them.
  for (const label of ["laptop", "outside scout", "maintainer!abcdefghij"]) assert.ok(revoke(label), `Revoke ${label}`);

  for (const label of ["laptop", "maintainer!abcdefghij"]) {
    // Enter held down: the first keydown arms, and the key's repeats are refused.
    const b = revoke(label);
    b.focus();
    await holdEnter();
    assert.equal(revokes().length, before, `${label}: a held Enter sends nothing`);
    assert.equal(b.textContent, "Confirm revoke");
    assert.equal(b.getAttribute("aria-label"), `Confirm: revoke ${label}`);
    assert.match($("keysSlot").textContent, new RegExp(`Press again within \\d+ seconds to revoke ${label}\\.`));
    // Focus leaving the button disarms it.
    b.dispatchEvent(new Event("blur"));
    assert.equal(b.textContent, "Revoke");
    assert.equal(b.getAttribute("aria-label"), `Revoke ${label}`);
    assert.match($("keysSlot").textContent, /Disarmed\. Nothing was revoked\./);
    // A double click: the first click arms, the second is not a second decision.
    b.click();
    await secondClick(b);
    assert.equal(revokes().length, before, `${label}: a double click sends nothing`);
    assert.equal(b.textContent, "Confirm revoke");
    b.dispatchEvent(new Event("blur"));
  }

  // Left armed with nobody pressing again, it goes back by itself.
  const wait = keys.arming.ms;
  try {
    keys.arming.ms = 20;
    const b = revoke("outside scout");
    b.click();
    assert.equal(b.textContent, "Confirm revoke");
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    assert.equal(b.textContent, "Revoke");
    assert.match($("keysSlot").textContent, /Nothing was revoked\./);
    assert.equal(revokes().length, before);
  } finally {
    keys.arming.ms = wait;
  }

  // Two presses a moment apart, two decisions: one request, and the row reads Revoked.
  revoke("laptop").click();
  pass(600);
  revoke("laptop").click();
  await settle();
  assert.deepEqual(revokes().slice(before).map((c) => [c.method, c.path]), [["POST", "/v1/owner/keys/key1/revoke"]]);
  assert.equal(revoke("laptop"), undefined);
  assert.match($("keysSlot").textContent, /Revoked/);
  $("queueList").querySelector("[data-slug]").click();
  await settle();
});

test("a key may be minted that creates queues: an owner key pinned to none, where the deployment serves it", async () => {
  await loadConsole();
  resetService();
  svc.keys.push({ ...svc.keys[0], id: "key7", label: "planner", prefix: "rk_plannr", canQueue: true });
  svc.more = (path, init) => (path === "/v1/owner/keys" && init.method === "POST" ? { ok: true, key: `rk_${"k".repeat(32)}`, prefix: "rk_kkkkkk", display: "p2" } : undefined);
  sideButton("Keys").click();
  await settle();
  const form = $("keysSlot").querySelector("form");
  const el = (name) => form.querySelector(`[name="${name}"]`);
  assert.match($("keysSlot").textContent, /yes, and queues/);
  assert.equal(Boolean(el("canQueue").checked), false, "off unless a person turns it on");
  const set = (name, value) => {
    el(name).value = value;
    el(name).dispatchEvent(new Event("change", { bubbles: true }));
  };
  set("queueId", "queue1");
  assert.equal(el("canQueue").disabled, true, "not for a key pinned to a queue");
  set("queueId", "");
  set("role", "contributor");
  assert.equal(el("canQueue").disabled, true, "nor for a contributor");
  set("role", "owner");
  assert.equal(el("canQueue").disabled, false);
  el("label").value = "p2";
  el("canQueue").checked = true;
  form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  await settle();
  const sent = env.calls.filter((c) => c.path === "/v1/owner/keys" && c.body).at(-1).body;
  assert.equal(sent.canQueue, true);
  assert.equal(sent.canPost, true);
  $("queueList").querySelector("[data-slug]").click();
  await settle();
});

test("Revoke ignores every press in the 600 ms after it is armed, and says when the key is the one this tab runs on", async () => {
  await loadConsole();
  resetService();
  // The row of the master key this tab runs on: its prefix is the start of the key in the tab. An
  // owner can hold a second master key (a recovery that kept the others): that one is not this tab's.
  const own = svc.keys.find((k) => k.master);
  own.prefix = sessionStorage.getItem("ruche:master").slice(0, 9);
  svc.keys.push({ ...own, id: "key8", label: "the other master", prefix: "rk_zzzzzz" });
  for (const n of [1, 2, 3]) svc.keys.push({ ...svc.keys[0], id: `spare${n}`, label: `spare ${n}`, prefix: `rk_spare${n}` });
  sideButton("Keys").click();
  await settle();
  const revokes = () => env.calls.filter((c) => /^\/v1\/owner\/keys\/\w+\/revoke$/.test(c.path));
  const revoke = (label) => $("keysSlot").querySelectorAll("button").find((b) => new RegExp(`evoke ${label}$`).test(b.getAttribute("aria-label") || ""));
  const line = () => $("keysSlot").querySelectorAll(".status-line").at(-1);
  const disarm = (b) => b.dispatchEvent(new Event("blur"));

  // An agent key: armed by the mouse, by Enter and by Space in turn, one key each.
  let n = 0;
  await quietAfterArming("Revoke", async () => {
    n += 1;
    const b = () => revoke(`spare ${n}`);
    return { arm: (kind) => PRESS[kind](b()), button: b, armed: () => b()?.dataset.armed === "1" && b().textContent === "Confirm revoke", sent: () => revokes().length };
  });
  assert.deepEqual(revokes().slice(-3).map((c) => c.path), ["/v1/owner/keys/spare1/revoke", "/v1/owner/keys/spare2/revoke", "/v1/owner/keys/spare3/revoke"]);

  // The master key this tab runs on: the armed line says what revoking it means here.
  const before = revokes().length;
  const mine = revoke("maintainer!abcdefghij");
  mouseClick(mine);
  assert.match(line().textContent, /^Press again within 10 seconds to revoke maintainer!abcdefghij\./);
  assert.match(line().textContent, /This is the key this tab is using: the console here closes when it is revoked, and only your recovery secret gives you a new master key\.$/);
  for (const gap of [0, 40, 559]) {
    pass(gap);
    for (const [slip, make] of Object.entries(SLIPS)) {
      make(mine);
      await settle();
      assert.equal(revokes().length, before, `the tab's own key: ${slip} within 600 ms of arming revokes nothing`);
    }
  }
  assert.equal(mine.textContent, "Confirm revoke");
  assert.ok(sessionStorage.getItem("ruche:master"), "the key is still in the tab");
  disarm(mine);
  // Any other key says nothing of the kind: an agent key, and a master key that is not this tab's.
  for (const label of ["laptop", "the other master"]) {
    mouseClick(revoke(label));
    assert.match(line().textContent, new RegExp(`^Press again within 10 seconds to revoke ${label}\\. Agents using it stop at once\\.$`));
    disarm(revoke(label));
  }
  assert.equal(revokes().length, before);
  resetService();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
});

test("Publish anyway ignores every press in the 600 ms after the leak warning comes up", async () => {
  await loadConsole();
  let panel = null;
  await quietAfterArming("Publish anyway", async () => {
    if (panel?.open) panel.close();
    resetService();
    panel = await openItemPanel();
    return {
      arm: async (kind) => {
        PRESS[kind](button(panel, "Publish"));
        await settle();
      },
      button: () => button(panel, "Publish anyway"),
      armed: () => Boolean(panel.querySelector(".notice--warn")),
      sent: () => reviews().filter((body) => body.confirm === true).length,
    };
  });
  assert.equal(svc.finding.visibility, "public");
  panel.close();
  resetService();
});

test("the second click of a double click on a team member's Remove does not remove the next member", async () => {
  await loadConsole();
  resetService();
  // Remove has no second step. After it the list is drawn again, and the next member's Remove is
  // where the pressed one was.
  const members = [{ who: "trip:aaaaaaaaaa", display: "ada!aaaaaaaaaa", joinedAt: 1 }, { who: "trip:bbbbbbbbbb", display: "bob!bbbbbbbbbb", joinedAt: 1 }, { who: "trip:cccccccccc", display: "cyd!cccccccccc", joinedAt: 1 }];
  svc.queue.team = true;
  svc.more = (path, init, body) => {
    if (path === "/v1/owner/queues/queue1/members") return { ok: true, members: members.map((m) => ({ ...m })), passMisses: 0, passMaxMisses: 10, locked: false };
    if (path === "/v1/owner/queues/queue1/members/remove") {
      members.splice(members.findIndex((m) => m.who === body.who), 1);
      return { ok: true };
    }
    return undefined;
  };
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  const removes = () => $("membersSlot").querySelectorAll("button[data-who]");
  assert.equal(removes().length, 3);
  const before = callsTo("/v1/owner/queues/queue1/members/remove").length;
  removes()[0].click();
  await settle();
  assert.equal(removes().length, 2);
  await secondClick(removes()[0]);
  assert.deepEqual(callsTo("/v1/owner/queues/queue1/members/remove").slice(before).map((c) => c.body), [{ who: "trip:aaaaaaaaaa" }]);
  assert.deepEqual(members.map((m) => m.display), ["bob!bbbbbbbbbb", "cyd!cccccccccc"]);
  resetService();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
});

test("Add item works a second time: the form goes back to what it was drawn with", async () => {
  await loadConsole();
  resetService();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  const form = $("addItemSlot").querySelector("form");
  const status = form.querySelector(".status-line");
  // The stand-in keeps a value as it was assigned; a browser's input holds it as text.
  assert.equal(String(form.elements.maxParallel.value), "1");
  const before = callsTo("/v1/owner/queues/queue1/items").length;
  for (const title of ["First item", "Second item"]) {
    form.elements.title.value = title;
    form.elements.brief.value = `What ${title} is about`;
    form.dispatchEvent(new Event("submit"));
    await settle();
    assert.match(status.textContent, /^Added q1#\d+\.$/, `${title} is added`);
    // What the owner typed is cleared, and what the form came with is back.
    assert.equal(form.elements.title.value, "");
    assert.equal(form.elements.brief.value, "");
    assert.equal(String(form.elements.maxParallel.value), "1");
  }
  assert.deepEqual(callsTo("/v1/owner/queues/queue1/items").slice(before).map((c) => [c.body.title, c.body.maxParallel]), [["First item", 1], ["Second item", 1]]);
  assert.match($("itemsSlot").textContent, /First item/);
  assert.match($("itemsSlot").textContent, /Second item/);
});

test("Delete for good names the queue and counts its items as they are now, not as they were when it was opened", async () => {
  await loadConsole();
  resetService();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  const what = () => $("eraseQueueWhat").textContent;
  assert.match(what(), /^Deletes Q1 and its 1 item, with every finding/);
  // The owner types the confirmation and arms the button, then the queue changes under the page:
  // an agent files an item, and the queue is renamed from another tab.
  type($("eraseQueueConfirm"), "q1");
  const fire = button($("settingsSlot"), "Delete for good");
  fire.click();
  assert.equal(fire.textContent, "Confirm: delete q1 for good");
  svc.items.push({ ...ITEM, id: "item9", ref: "q1#9", title: "Filed while the page was open", status: "open" });
  svc.queue.name = "Q1 renamed";
  await poll();
  assert.equal($("queueName").textContent, "Q1 renamed");
  assert.match(what(), /^Deletes Q1 renamed and its 2 items, with every finding/);
  // Nothing the owner did was thrown away to say so.
  assert.equal($("eraseQueueConfirm").value, "q1");
  assert.equal(fire.isConnected, true);
  assert.equal(fire.textContent, "Confirm: delete q1 for good");
  assert.equal(fire.dataset.armed, "1");
  // A status chip draws the overview again too, and the count holds.
  $("countsSlot").querySelector("button[data-status]").click();
  assert.match(what(), /and its 2 items,/);
  $("countsSlot").querySelector("button[data-status]").click();
  button($("settingsSlot"), "Cancel").click();
});

const OTHER_MASTER = `rk_${"m".repeat(32)}`;
/** From the gate: paste a master key and open. */
async function openWithKey(key) {
  type($("ownerKeyInput"), key);
  $("ownerKeyInput").closest("form").dispatchEvent(new Event("submit"));
  await settle();
}

test("when the master key in the tab stops working, the console goes back to the gate, says so, and forgets the key", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  assert.equal(panel.open, true);
  assert.equal(state.keyMode, true);
  assert.ok(sessionStorage.getItem("ruche:master"));
  // The key is revoked from another device, or retired by a recovery there. The next owner call
  // of any kind is answered 401: here it is the console's own timer.
  svc.dead = true;
  await poll();
  assert.equal($("console").hidden, true);
  assert.equal($("gate").hidden, false);
  assert.equal(panel.open, false, "no dialog is left over the gate");
  // The key is gone from the tab, and from what the console remembers.
  assert.equal(sessionStorage.getItem("ruche:master"), null);
  assert.equal(state.keyMode, false);
  assert.equal(state.signedIn, false);
  assert.equal(state.me, null);
  assert.equal(sideButton("Forget key"), undefined);
  // One plain notice, with the focus on it, above the three ways back in.
  const note = $("keyStopped");
  assert.match(note.textContent, /^The master key that was in this tab no longer works and has been forgotten: it was revoked, retired by a recovery, or its owner account was deleted\./);
  assert.match(note.textContent, /Unless the account was deleted, your recovery secret gives you a new master key under "Lost your key\? Recover it" below\.$/);
  assert.equal(document.activeElement, note);
  assert.equal($("gate").querySelectorAll("#keyStopped").length, 1);
  for (const id of ["ownerKeyInput", "ownerName", "ownerRecoverSecret"]) assert.ok($(id), `${id} is offered`);
  assert.match($("gate").textContent, /Lost your key\? Recover it/);
  // With no key there is nothing to ask with: the timer goes quiet.
  const asked = env.calls.length;
  await poll();
  await poll();
  assert.equal(env.calls.length, asked);

  // A key that is refused the moment the console opens with it lands on the same notice, not on a
  // bare "Missing or unknown key".
  let reads = 0;
  svc.dead = false;
  svc.more = (path) => (path === "/v1/owner/me" && ++reads === 2 ? structuredClone(UNAUTHORIZED) : undefined);
  await openWithKey(OTHER_MASTER);
  assert.equal(reads, 2);
  assert.equal($("console").hidden, true);
  assert.match($("keyStopped").textContent, /no longer works and has been forgotten/);
  assert.doesNotMatch($("gate").textContent, /Missing or unknown key/);
  assert.equal(sessionStorage.getItem("ruche:master"), null);

  // A key that works opens the console again.
  svc.more = () => undefined;
  await openWithKey(OTHER_MASTER);
  assert.equal($("gate").hidden, true);
  assert.equal($("console").hidden, false);
  assert.equal(sessionStorage.getItem("ruche:master"), OTHER_MASTER);
  assert.equal(state.keyMode, true);
  assert.ok(sideButton("Forget key"));
  assert.equal($("queueName").textContent, "Q1");
  // And the timer asks again.
  const again = env.calls.length;
  await poll();
  assert.ok(env.calls.length > again);
});

test("once the console opens, the gate keeps nothing: no revealed master key, no recovery secret, no notice", async () => {
  await loadConsole();
  resetService();
  // Back at the gate, as after a key that stopped working.
  svc.dead = true;
  await poll();
  svc.dead = false;
  assert.equal($("gate").hidden, false);
  // Get an owner key: the once-only reveal shows the master key and the recovery secret made here.
  $("ownerName").closest("form").dispatchEvent(new Event("submit"));
  await settle();
  const sent = callsTo("/v1/owners/register").at(-1).body;
  const key = $("ownerMasterKey");
  const secret = $("ownerRecovery");
  assert.equal(key.value, `rk_${"n".repeat(32)}`);
  assert.equal(secret.value, sent.tripSecret);
  assert.ok(secret.value.length >= 40);
  // Neither field is offered to the browser's own memory of form values.
  for (const input of [key, secret]) assert.equal(input.getAttribute("autocomplete"), "off");
  button($("gate"), "Open the console with this key").click();
  await settle();
  assert.equal($("console").hidden, false);
  assert.equal($("gate").hidden, true);
  // The reveal said "This is the only time these are shown". The page no longer holds either.
  assert.equal($("gate").childNodes.length, 0);
  assert.equal($("ownerMasterKey"), null);
  assert.equal($("ownerRecovery"), null);
  assert.equal($("keyStopped"), null);
  const held = document.querySelectorAll("input, textarea").map((n) => String(n.value));
  assert.equal(held.some((v) => v.includes(sent.tripSecret) || v.includes(key.value)), false);
  // The key itself is where the tab keeps it, and nowhere else.
  assert.equal(sessionStorage.getItem("ruche:master"), `rk_${"n".repeat(32)}`);
});

test("when the master key stops working nothing of the session stays in the page: the hidden console is emptied", async () => {
  await loadConsole();
  resetService();
  const MARK = "CONTEXT-MARK the private angle";
  const MINTED = `rk_${"k".repeat(32)}`;
  const PASSPHRASE = "granite harbour lantern";
  const itemAnswer = () => ({
    ok: true, item: { ...svc.items[0], brief: "", doneWhen: "", boundaries: "", context: MARK, refs: [], tags: [], steps: [], round: null, createdAt: 1 },
    claims: [], findings: [structuredClone(svc.finding)], rounds: [], events: [],
  });
  svc.more = (path, init) => {
    if (path === "/v1/owner/keys" && init.method === "POST") return { ok: true, id: "key7", key: MINTED, prefix: "rk_kkkkkk" };
    if (path === "/v1/owner/items/item1" && (init.method || "GET") === "GET") return itemAnswer();
    return undefined;
  };
  // What a session leaves around: a key just minted and still on show, every account view drawn,
  // a passphrase half typed for a new queue, the queue's sheets, and an item open with its context.
  sideButton("Keys").click();
  await settle();
  const mint = $("keysSlot").querySelector("form");
  mint.elements.label.value = "second laptop";
  mint.dispatchEvent(new Event("submit"));
  await settle();
  assert.equal($("newKeyValue").value, MINTED);
  // An agent's link pasted over it: a key shown this once is not thrown away for the link.
  sideButton("Standing").click();
  await settle();
  const { adoptLinkPasted } = await import("../js/console/main.js");
  const held = [globalThis.history, location.reload];
  let left = 0;
  globalThis.history = { replaceState() { location.hash = ""; } };
  location.reload = () => { left += 1; };
  try {
    location.hash = `#adopt=${"s".repeat(43)}`;
    adoptLinkPasted();
    await settle();
    assert.equal(left, 0);
    assert.equal(location.hash, "", "the secret is out of the address all the same");
    assert.equal(state.view, "keys");
    assert.equal($("newKeyValue").value, MINTED);
  } finally {
    location.hash = "";
    [globalThis.history, location.reload] = held;
  }
  for (const view of ["Standing", "Reliability", "Your data", "Known facts"]) {
    sideButton(view).click();
    await settle();
  }
  const lookup = $("knownSlot").querySelector("form");
  type(lookup.elements.q, "words looked up");
  lookup.dispatchEvent(new Event("submit"));
  await settle();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  $("activitySheet").open = true;
  $("activitySheet").dispatchEvent(new Event("toggle"));
  await settle();
  assert.ok($("activitySlot").childNodes.length > 0);
  const newQueue = $("newQueueSlot").querySelector("form");
  type(newQueue.elements.name, "A queue being made");
  type(newQueue.elements.passphrase, PASSPHRASE);
  const panel = await openItemPanel();
  assert.match(panel.textContent, new RegExp(MARK));
  type(panelField(panel, "summary"), "Words the owner had typed");
  keyboardOff();
  svc.items[0].title = "Renamed while typing";
  await poll();
  assert.match(staleLine().textContent, /^This item has changed/);

  // The key is retired from another device. The timer's next calls are answered 401.
  svc.dead = true;
  await poll();
  assert.equal($("console").hidden, true);
  assert.equal($("gate").hidden, false);
  const slots = document.querySelectorAll("[id]").filter((n) => /Slot$/.test(n.id));
  assert.ok(slots.length >= 15, "every slot console.html has");
  for (const slot of slots.filter((n) => n.id !== "newQueueSlot")) assert.equal(slot.childNodes.length, 0, `#${slot.id} is empty`);
  for (const id of ["queueList", "queueMeta", "itemPanelBody", "factPanelBody"]) assert.equal($(id).childNodes.length, 0, `#${id} is empty`);
  for (const id of ["queueName", "queueStatus", "itemPanelTitle", "factPanelTitle", "itemPanelStale", "checksBadge"]) assert.equal($(id).textContent, "", `#${id} says nothing`);
  for (const sheet of $("console").querySelectorAll("details")) assert.equal(Boolean(sheet.open), false, `the ${sheet.id || "sheet"} is closed`);
  // The form for a new queue is a new one: nothing typed into the old one is kept.
  const again = $("newQueueSlot").querySelector("form");
  assert.notEqual(again, newQueue);
  assert.equal(again.elements.name.value, "");
  assert.equal(again.elements.passphrase.value, "");
  // Nothing of the session is left in any field, in the hidden console's text, or in what the
  // console remembers.
  assert.equal($("newKeyValue"), null);
  const fields = document.querySelectorAll("input, textarea").map((n) => String(n.value)).join("\n");
  const text = `${$("console").textContent}\n${$("itemPanel").textContent}\n${$("factPanel").textContent}`;
  for (const needle of [MINTED, MARK, PASSPHRASE, "Check the flag", "Renamed while typing", "It reads the flag", "second laptop", "outside scout", "Words the owner had typed", "A queue being made", "words looked up", "Q1"]) {
    assert.equal(fields.includes(needle), false, `no field holds "${needle}"`);
    assert.equal(text.includes(needle), false, `the hidden console does not read "${needle}"`);
  }
  for (const key of ["me", "slug", "overview", "itemId", "item", "newKey", "erased", "filter"]) assert.equal(state[key], null, `state.${key}`);

  // Opened again with a key that works, the console is drawn from what the service says now.
  svc.dead = false;
  await openWithKey(OTHER_MASTER);
  assert.equal($("console").hidden, false);
  assert.equal($("queueName").textContent, "Q1");
  assert.match($("itemsSlot").textContent, /Renamed while typing/);
  assert.equal($("newKeyValue"), null);
  // The words last looked up under Known facts were the last session's: the form starts empty.
  sideButton("Known facts").click();
  await settle();
  assert.equal($("knownSlot").querySelector("form").elements.q.value, "");

  // A read that was on its way when the key died, and a key being minted at that moment: their
  // answers come after the console was emptied, and draw and keep nothing.
  sideButton("Keys").click();
  await settle();
  const late = {};
  svc.more = (path, init) => {
    if (path === "/v1/owner/keys" && init.method === "POST") return new Promise((resolve) => { late.minted = () => resolve({ ok: true, id: "key7", key: MINTED, prefix: "rk_kkkkkk" }); });
    if (path === "/v1/owner/queues/q1" && !late.overview) return new Promise((resolve) => { late.overview = () => resolve(consoleRoutes(path, init)); });
    return undefined;
  };
  const form = $("keysSlot").querySelector("form");
  form.elements.label.value = "second laptop";
  form.dispatchEvent(new Event("submit"));
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  assert.ok(late.minted && late.overview, "both requests are on their way");
  svc.dead = true;
  await poll();
  assert.equal($("gate").hidden, false);
  svc.more = () => undefined;
  svc.dead = false;
  late.overview();
  late.minted();
  await settle();
  assert.equal(state.overview, null, "the late overview is not kept");
  assert.equal(state.newKey, null, "the key minted as the session ended is not kept");
  assert.equal($("itemsSlot").querySelector("table"), null, "the late overview is not drawn");
  assert.equal($("newKeyValue"), null);
  const after = `${$("console").textContent}\n${document.querySelectorAll("input, textarea").map((n) => String(n.value)).join("\n")}`;
  for (const needle of [MINTED, "Check the flag", "Renamed while typing", "Q1"]) assert.equal(after.includes(needle), false, `after the late answers the page does not hold "${needle}"`);

  // The key stops as a queue is being opened: the same, and no line is left under the queue's name.
  await openWithKey(OTHER_MASTER);
  svc.dead = true;
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  assert.equal($("gate").hidden, false);
  assert.equal($("queueStatus").textContent, "");
  assert.equal($("queueName").textContent, "");
  svc.dead = false;

  // The next session starts from a console with nothing in it, not from a line the last one left.
  await openWithKey(OTHER_MASTER);
  assert.equal($("console").hidden, false);
  assert.equal($("queueStatus").textContent, "");
  assert.equal($("queueName").textContent, "Q1");
  assert.equal(state.keyMode, true);
});

// Where the keyboard is after a dialog closes. The list behind an open dialog is drawn again by
// every action in it and by the console's timer, which replaces the button the dialog came from.
const rowFor = (id) => $("itemsSlot").querySelectorAll("button").find((b) => b.dataset.item === id);
const focusedRow = () => {
  const at = document.activeElement;
  return at?.isConnected && at.localName === "button" ? at.dataset.item ?? null : null;
};

test("closing the item panel puts the keyboard back on the item's row, even after the list was drawn again", async () => {
  await loadConsole();
  resetService();
  svc.items.push({ ...ITEM, id: "item2", ref: "q1#4", title: "A second item", status: "open" });
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  const panel = $("itemPanel");
  const openFromRow = async () => {
    const opener = rowFor("item1");
    opener.focus();
    opener.click();
    await settle();
    assert.equal(panel.open, true);
    return opener;
  };

  // Closed at once: the row it came from is still there, and gets the focus back.
  const first = await openFromRow();
  panel.close();
  assert.equal(document.activeElement, first);

  // Open for one turn of the timer: the table was drawn again, and the opener is gone.
  const second = await openFromRow();
  await poll();
  assert.equal(second.isConnected, false);
  panel.close();
  assert.equal(focusedRow(), "item1");
  assert.equal(document.activeElement, rowFor("item1"));

  // With the focus on a row and no dialog open, the timer's next draw keeps it on that row.
  await poll();
  assert.equal(focusedRow(), "item1");
  rowFor("item2").focus();
  await poll();
  assert.equal(focusedRow(), "item2");

  // The same after an action in the panel: Refresh draws the list the way an action does.
  const third = await openFromRow();
  $("refreshBtn").click();
  await settle();
  assert.equal(third.isConnected, false);
  panel.close();
  assert.equal(focusedRow(), "item1");

  // The item is no longer in the list when the panel closes: the queue's heading takes the focus.
  await openFromRow();
  svc.items.shift();
  await poll();
  panel.close();
  assert.equal(document.activeElement, $("queueName"));
});

test("pressing a status chip, or a turn of the timer, leaves the keyboard on that chip", async () => {
  await loadConsole();
  resetService();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  const chip = (status) => $("countsSlot").querySelectorAll("button").find((b) => b.dataset.status === status);
  // The chips are drawn again on every press: the one pressed is replaced by its pressed twin.
  const first = chip("review");
  first.focus();
  first.click();
  assert.equal(first.isConnected, false);
  assert.equal(document.activeElement, chip("review"));
  assert.equal(chip("review").getAttribute("aria-pressed"), "true");
  await poll();
  assert.equal(document.activeElement, chip("review"));
  assert.equal(document.activeElement.isConnected, true);
  chip("review").click();
  assert.equal(document.activeElement, chip("review"));
  assert.equal(chip("review").getAttribute("aria-pressed"), "false");
});

test("a turn of the timer leaves a half-written finding, and the field with the keyboard, as they are", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  const fieldOf = (name) => panel.querySelectorAll("textarea, select").find((n) => n.getAttribute("name") === name);
  // Words typed and not yet sent: the timer's reload must not draw the panel over them.
  const summary = fieldOf("summary");
  summary.focus();
  summary.value = "Half a sentence the owner is still typ";
  await poll();
  assert.equal(summary.isConnected, true, "the field the owner is typing in is still the one on the page");
  assert.equal(fieldOf("summary").value, "Half a sentence the owner is still typ");
  assert.equal(document.activeElement, summary);
  // The keyboard elsewhere, the words still unsent: the same.
  $("itemPanelTitle").focus();
  document.activeElement = document.body;
  await poll();
  assert.equal(summary.isConnected, true);
  assert.equal(fieldOf("summary").value, "Half a sentence the owner is still typ");
  // Nothing typed, the keyboard on a list in the panel: that list is not taken from under it.
  summary.value = "";
  const outcome = fieldOf("outcome");
  outcome.focus();
  await poll();
  assert.equal(outcome.isConnected, true);
  assert.equal(document.activeElement, outcome);
  // Nothing typed and the keyboard out of the fields: the timer draws the panel again, as before.
  document.activeElement = document.body;
  await poll();
  assert.equal(summary.isConnected, false, "an idle panel still follows the service");
  panel.close();
});

// The timer's reload has two duties: it never draws over what the owner is in the middle of, and
// it is never silently stale. What "drawn again" looks like here: the panel's title follows the
// item's, and a node that was in the panel's body is no longer on the page.
const staleLine = () => $("itemPanelStale");
const panelField = (panel, name) => panel.querySelectorAll("input, textarea, select").find((n) => n.getAttribute("name") === name);
const editForm = (panel) => panel.querySelectorAll("details").find((d) => d.querySelector("summary")?.textContent === "Edit item");
const toggle = (details, open) => {
  details.open = open;
  details.dispatchEvent(new Event("toggle"));
};
// Where a browser leaves the keyboard after a click on plain text in the dialog, or when the
// element that had it is removed: on nothing in the panel's body.
const keyboardOff = () => { document.activeElement = document.body; };

test("a turn of the timer leaves the leak warning up, with the keyboard where it was", async () => {
  await loadConsole();
  resetService();
  const confirmed = () => reviews().filter((body) => body.confirm === true).length;
  const before = confirmed();
  const panel = await openItemPanel();
  button(panel, "Publish").focus();
  pressEnter();
  await settle();
  const warning = panel.querySelector(".notice--warn");
  assert.equal(document.activeElement, warning);
  // The owner reads it for longer than the time left to the next poll.
  await poll();
  assert.equal(warning.isConnected, true, "the warning the owner is reading is still up");
  assert.equal(document.activeElement, warning);
  // The keyboard moved on to Publish anyway: the same.
  const anyway = button(panel, "Publish anyway");
  anyway.focus();
  await poll();
  assert.equal(anyway.isConnected, true);
  assert.equal(document.activeElement, anyway);
  // The keyboard out of the panel's body, the warning still open: it stays until it is answered.
  keyboardOff();
  await poll();
  assert.equal(warning.isConnected, true);
  assert.equal(svc.finding.visibility, "private");
  assert.equal(confirmed(), before, "nothing was published by waiting");
  // Answered: the warning is put away and the panel follows the service again.
  button(panel, "Keep it private").click();
  keyboardOff();
  svc.items[0].title = "Check the flag, renamed";
  await poll();
  assert.equal($("itemPanelTitle").textContent, "q1#3: Check the flag, renamed");
  assert.equal(staleLine().textContent, "");
  panel.close();
});

test("a changed choice holds the timer off, and an edit form closed with unsaved words does not", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  // Outcome set to another choice, the keyboard elsewhere: the choice is not put back.
  const outcome = panelField(panel, "outcome");
  outcome.value = "blocked";
  keyboardOff();
  await poll();
  assert.equal(outcome.isConnected, true, "the list the owner changed is still the one on the page");
  assert.equal(panelField(panel, "outcome").value, "blocked");
  // Back on the choice it was drawn with: nothing is held, and the panel is drawn again.
  outcome.value = "answered";
  await poll();
  assert.equal(outcome.isConnected, false, "an untouched form holds nothing");

  // Edit item open: not drawn over, typed in or not.
  const edit = editForm(panel);
  toggle(edit, true);
  keyboardOff();
  await poll();
  assert.equal(edit.isConnected, true, "an open edit form is not drawn over");
  // One character typed in Title, a box ticked, and the form closed without saving. Its fields
  // are off the screen: they hold nothing, and the panel goes on following the service.
  const title = panelField(edit, "title");
  title.value = `${title.value} x`;
  panelField(edit, "needsAccess").checked = true;
  toggle(edit, false);
  keyboardOff();
  svc.items[0].title = "Renamed from another tab";
  await poll();
  assert.equal(edit.isConnected, false, "a closed edit form holds nothing");
  assert.equal($("itemPanelTitle").textContent, "q1#3: Renamed from another tab");
  assert.equal(staleLine().textContent, "", "and nothing is said, because nothing is stale");
  panel.close();
});

test("a panel the timer held back says the item has changed, and one button draws the latest", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  const line = staleLine();
  assert.equal(line.getAttribute("role"), "status");
  assert.equal(line.closest(".panel__head") !== null, true, "the line sits in the panel's head, which stays in view");
  assert.equal(line.textContent, "");

  // Held, and the service has nothing new: nothing is said.
  const summary = panelField(panel, "summary");
  type(summary, "Half a sentence");
  keyboardOff();
  await poll();
  assert.equal(summary.isConnected, true);
  assert.equal(line.textContent, "");

  // The item changes at the service while the panel is held: one plain line, and one button.
  svc.items[0].title = "Renamed while typing";
  await poll();
  assert.equal(summary.isConnected, true, "what the owner typed is still there");
  assert.equal($("itemPanelTitle").textContent, "q1#3: Check the flag");
  const show = line.querySelector("button");
  assert.equal(line.textContent, "This item has changed since it was drawn here. Show the latest (clears what you entered)");
  assert.equal(line.querySelectorAll("button").length, 1);
  // The next turn leaves the line as it is: the same button, so the keyboard can rest on it.
  show.focus();
  await poll();
  assert.equal(line.querySelector("button"), show);
  assert.equal(document.activeElement, show);
  // The button says what it clears as things are now, not as they were when the line came up.
  type(summary, "");
  assert.equal(show.textContent, "Show the latest");
  type(summary, "Half a sentence, again");
  assert.equal(show.textContent, "Show the latest (clears what you entered)");
  // Pressed: what the timer already fetched is drawn, the line is put away, the keyboard is on the title.
  const asked = env.calls.length;
  show.click();
  assert.equal(env.calls.length, asked, "no new request: it draws the answer the panel was holding");
  assert.equal($("itemPanelTitle").textContent, "q1#3: Renamed while typing");
  assert.equal(summary.isConnected, false);
  assert.equal(line.textContent, "");
  assert.equal(document.activeElement, $("itemPanelTitle"));

  // The keyboard on a control in the panel's body and nothing typed: held, and nothing would be lost.
  const done = button(panel, "Mark done");
  done.focus();
  svc.items[0].title = "Renamed twice";
  await poll();
  assert.equal(done.isConnected, true, "the button under the keyboard is not taken away");
  assert.equal(line.querySelector("button").textContent, "Show the latest");
  // Words left in the closed Edit form, or a box ticked there, would go with a redraw: it says so.
  const edit = editForm(panel);
  panelField(edit, "needsAccess").checked = true;
  panelField(edit, "needsAccess").dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(line.querySelector("button").textContent, "Show the latest (clears what you entered)");
  panelField(edit, "needsAccess").checked = false;
  type(panelField(edit, "title"), "Check the flag x");
  assert.equal(line.querySelector("button").textContent, "Show the latest (clears what you entered)");

  // The keyboard on Close, in the panel's head, which a redraw leaves alone: nothing is held,
  // and the panel follows the service by itself, as an idle panel always did.
  panel.querySelector("[data-dialog-close]").focus();
  await poll();
  assert.equal(done.isConnected, false);
  assert.equal($("itemPanelTitle").textContent, "q1#3: Renamed twice");
  assert.equal(line.textContent, "");
  svc.items[0].title = "Renamed a third time";
  await poll();
  assert.equal($("itemPanelTitle").textContent, "q1#3: Renamed a third time");

  // An action in the panel draws it again and puts the line away; so does closing the panel.
  const hold = () => {
    type(panelField(panel, "body"), " ");
    keyboardOff();
  };
  hold();
  svc.items[0].title = "Renamed a fourth time";
  await poll();
  assert.match(line.textContent, /^This item has changed/);
  mouseClick(button(panel, "Mark done"));
  await settle();
  assert.equal(line.textContent, "");
  hold();
  svc.items[0].title = "Renamed a fifth time";
  await poll();
  assert.match(line.textContent, /^This item has changed/);
  panel.close();
  assert.equal(line.textContent, "");
});

// Closing a round of a standing checklist. The item is in its second round; every PATCH it is sent
// is kept, and `answer` says what the service makes of one: by default `close`, which keeps the
// run and starts the next, as the service does.
function checklistItem() {
  const it = { round: 2, rounds: [], patches: [], answer: null };
  const detail = () => ({
    ok: true,
    item: {
      ...svc.items[0], brief: "", doneWhen: "", boundaries: "", context: "", refs: [], tags: [], createdAt: 1, round: it.round,
      steps: [{ id: "tests", text: "Run the tests", state: "done" }, { id: "deploy", text: "Deploy the branch", state: "todo" }],
      progress: { done: 1, skipped: 0, blocked: 0, total: 2 },
    },
    claims: [], findings: [], rounds: it.rounds.map((r) => ({ ...r })), events: [],
  });
  it.close = (body) => {
    it.rounds.unshift({ round: it.round, steps: [], progress: { done: 1, skipped: 0, blocked: 0, total: 2 }, closedAt: 1797000000000, closedBy: "maintainer!abcdefghij", note: body.roundNote ?? null });
    it.round += 1;
    return detail();
  };
  svc.more = (path, init, body) => {
    if (path !== "/v1/owner/items/item1") return undefined;
    if (init.method !== "PATCH") return detail();
    it.patches.push(body);
    return (it.answer ?? it.close)(body);
  };
  return it;
}
const roundButton = (panel) => panel.querySelectorAll("button").find((b) => /^Close round \d+ and start the next$/.test(b.textContent)) ?? null;
const roundForm = (panel) => panelField(panel, "roundNote")?.closest("form") ?? null;
async function openRoundForm(panel) {
  const open = roundButton(panel);
  open.focus();
  pressEnter();
  await settle();
  return roundForm(panel);
}
// A press of a submit button as a browser makes it: a click on the button and, unless the button
// is off or a handler prevented the click, a submit of its form.
function pressSubmit(b) {
  if (b.disabled) return;
  const click = new Event("click", { bubbles: true });
  click.detail = 1;
  if (b.dispatchEvent(click)) b.closest("form").dispatchEvent(new Event("submit"));
}
function pressEscape(node) {
  const down = new Event("keydown", { bubbles: true });
  down.key = "Escape";
  node.dispatchEvent(down);
  return down;
}

test("closing a round asks in the panel: what it does, an optional note, and the keyboard on the note", async () => {
  await loadConsole();
  resetService();
  const it = checklistItem();
  const panel = await openItemPanel();
  const open = roundButton(panel);
  assert.equal(open.textContent, "Close round 2 and start the next");
  assert.equal(roundForm(panel), null, "nothing is asked before the button is pressed");

  const form = await openRoundForm(panel);
  assert.ok(form, "pressing the button draws the form in the panel");
  const note = panelField(form, "roundNote");
  assert.equal(document.activeElement, note, "the keyboard goes to the note");
  assert.match(form.textContent, /Every step goes back to "to do" and this run is kept below\./);
  assert.match(form.textContent, /optional/i);
  assert.deepEqual(buttons(form), ["Close round 2", "Cancel"]);
  assert.equal(open.hidden, true, "one button closes the round at a time: the form's");
  // The note is a textarea, no longer than the service takes (1000 characters; past that it
  // answers too_large), and what closing does is read out with it.
  assert.equal(note.localName, "textarea");
  assert.equal(note.getAttribute("maxlength"), "1000");
  const described = note.getAttribute("aria-describedby").split(" ").map((id) => $(id).textContent).join(" ");
  assert.match(described, /Every step goes back to "to do"/);
  // Enter in the note writes a new line and sends nothing.
  type(note, "Shipped the branch");
  pressEnter();
  await settle();
  assert.deepEqual(it.patches, []);
  assert.equal(note.isConnected, true);
  assert.equal(note.value, "Shipped the branch");
  panel.close();
});

test("Escape and Cancel put the round form away, send nothing, and give the keyboard back to the button", async () => {
  await loadConsole();
  resetService();
  const it = checklistItem();
  const panel = await openItemPanel();
  const open = roundButton(panel);

  let form = await openRoundForm(panel);
  type(panelField(form, "roundNote"), "Half a note");
  const escape = pressEscape(panelField(form, "roundNote"));
  assert.equal(escape.defaultPrevented, true, "the Escape is the form's: the panel around it stays open");
  assert.equal(panel.open, true);
  assert.equal(form.isConnected, false);
  assert.equal(open.hidden, false);
  assert.equal(document.activeElement, open);

  // Opened again it starts empty, and Cancel does what Escape did.
  form = await openRoundForm(panel);
  assert.equal(panelField(form, "roundNote").value, "");
  button(form, "Cancel").click();
  assert.equal(form.isConnected, false);
  assert.equal(document.activeElement, open);
  assert.deepEqual(it.patches, []);
  panel.close();
});

test("Close round sends newRound with the note once, keeps the button off while it waits, and draws the next round", async () => {
  await loadConsole();
  resetService();
  const it = checklistItem();
  let answer;
  it.answer = (body) => new Promise((resolve) => { answer = () => resolve(it.close(body)); });
  const panel = await openItemPanel();
  const form = await openRoundForm(panel);
  type(panelField(form, "roundNote"), "  Shipped 0.3.0 to production  ");
  const send = button(form, "Close round 2");
  const before = env.calls.length;
  pressSubmit(send);
  await settle();
  assert.equal(send.disabled, true, "the button is off while the service answers");
  // Pressed again, and a submit that reaches the form anyway: neither sends a second request.
  pressSubmit(send);
  form.dispatchEvent(new Event("submit"));
  await settle();
  // One read, to make sure round 2 is still the open one, and one change.
  assert.deepEqual(env.calls.slice(before).map((c) => [c.method, c.path, c.body]), [
    ["GET", "/v1/owner/items/item1", undefined],
    ["PATCH", "/v1/owner/items/item1", { newRound: true, roundNote: "Shipped 0.3.0 to production" }],
  ]);
  answer();
  await settle();
  // The panel is drawn again from the service: the next round, and the one just closed kept.
  assert.equal(form.isConnected, false);
  assert.equal(roundButton(panel).textContent, "Close round 3 and start the next");
  assert.match(panel.textContent, /Earlier rounds \(1\)/);
  assert.match(panel.textContent, /Round 2: 1 of 2 ticked, closed .* by maintainer!abcdefghij\. Shipped 0\.3\.0 to production/);

  // With no note, or only spaces, the request is newRound alone.
  it.answer = null;
  const next = await openRoundForm(panel);
  type(panelField(next, "roundNote"), "   ");
  pressSubmit(button(next, "Close round 3"));
  await settle();
  assert.deepEqual(it.patches.at(-1), { newRound: true });
  assert.equal(roundButton(panel).textContent, "Close round 4 and start the next");
  panel.close();
});

test("a round the service refuses to close keeps the note and says why in the status line", async () => {
  await loadConsole();
  resetService();
  const it = checklistItem();
  it.answer = () => ({ ok: false, error: { code: "looks_like_secret", message: "roundNote looks like it holds a secret" } });
  const panel = await openItemPanel();
  const form = await openRoundForm(panel);
  const note = panelField(form, "roundNote");
  type(note, "A note the service refuses");
  const send = button(form, "Close round 2");
  pressSubmit(send);
  await settle();
  assert.equal(it.patches.length, 1);
  assert.equal(form.isConnected, true, "the form stays");
  assert.equal(note.isConnected, true);
  assert.equal(note.value, "A note the service refuses", "with the note as typed");
  const line = form.closest("section").querySelector(".status-line");
  assert.equal(line.textContent, "roundNote looks like it holds a secret");
  assert.equal(line.dataset.tone, "error");
  assert.equal(send.disabled, false, "and it can be sent again");
  it.answer = null;
  pressSubmit(send);
  await settle();
  assert.deepEqual(it.patches.at(-1), { newRound: true, roundNote: "A note the service refuses" });
  assert.equal(form.isConnected, false);
  assert.equal(roundButton(panel).textContent, "Close round 3 and start the next");
  panel.close();
});

test("the checklist's heading names its round once", async () => {
  await loadConsole();
  resetService();
  checklistItem();
  const panel = await openItemPanel();
  // The title already says the round; the list does not say it again after the count.
  const heading = panel.querySelector(".steps").querySelector(".side-title");
  assert.equal(heading.textContent, "Round 2: 1 of 2 ticked");
  panel.close();
});

test("a round form left open after another tab closed that round sends nothing, keeps the note and says why", async () => {
  await loadConsole();
  resetService();
  const it = checklistItem();
  const panel = await openItemPanel();
  const form = await openRoundForm(panel);
  type(panelField(form, "roundNote"), "note for round 2");
  // Another tab closes round 2 while the form is open. The panel is held, so it still says round 2,
  // and closing again would close round 3 under round 2's name and with round 2's note.
  it.close({});
  const before = it.patches.length;
  pressSubmit(button(form, "Close round 2"));
  await settle();
  assert.equal(it.patches.length, before, "nothing was sent");
  assert.equal(form.isConnected, true);
  assert.equal(panelField(form, "roundNote").value, "note for round 2", "the note stays as typed");
  const line = form.closest("section").querySelector(".status-line");
  assert.equal(line.textContent, "Round 2 is already closed: this item is in round 3 now. Nothing was sent. Show the latest to see it.");
  assert.equal(line.dataset.tone, "error");
  // The line in the panel's head offers the latest, and says it clears the note.
  assert.equal(staleLine().querySelector("button").textContent, "Show the latest (clears what you entered)");
  panel.close();
});

test("after a round is closed the keyboard is on the next round's button, and a note keeps its lines", async () => {
  await loadConsole();
  resetService();
  checklistItem();
  const panel = await openItemPanel();
  const form = await openRoundForm(panel);
  type(panelField(form, "roundNote"), "line one\nline two");
  pressSubmit(button(form, "Close round 2"));
  await settle();
  assert.equal(form.isConnected, false);
  assert.equal(document.activeElement, roundButton(panel), "not a node that is gone");
  // The note is drawn in its own element, which keeps its line breaks.
  assert.equal(panel.querySelector(".round__note").textContent, "line one\nline two");
  assert.match(readFileSync(fileURLToPath(new URL("../css/ruche.css", import.meta.url)), "utf8"), /\.round__note\s*\{[^}]*white-space:\s*pre-line/);
  panel.close();
});

test("the timer never draws over an open round form, typed in or not, and follows the service once it is put away", async () => {
  await loadConsole();
  resetService();
  checklistItem();
  const panel = await openItemPanel();
  const form = await openRoundForm(panel);
  // Open with nothing typed and the keyboard elsewhere: held, as an open Edit item is.
  keyboardOff();
  svc.items[0].title = "Renamed while the round form is open";
  await poll();
  assert.equal(form.isConnected, true, "an open round form is not drawn over");
  assert.equal($("itemPanelTitle").textContent, "q1#3: Check the flag");
  assert.equal(staleLine().textContent, "This item has changed since it was drawn here. Show the latest");
  // A note typed: still held, the note as it was typed, and the line says what a redraw clears.
  type(panelField(form, "roundNote"), "Half a note");
  keyboardOff();
  await poll();
  assert.equal(form.isConnected, true);
  assert.equal(panelField(panel, "roundNote").value, "Half a note");
  assert.equal(staleLine().querySelector("button").textContent, "Show the latest (clears what you entered)");
  // Put away: nothing is held, and the panel follows the service by itself again.
  button(form, "Cancel").click();
  keyboardOff();
  await poll();
  assert.equal($("itemPanelTitle").textContent, "q1#3: Renamed while the round form is open");
  assert.equal(staleLine().textContent, "");
  panel.close();
});

test("the second click of a double click on a status button sets nothing", async () => {
  await loadConsole();
  resetService();
  const panel = await openItemPanel();
  const done = panel.querySelectorAll("button").find((b) => b.textContent === "Mark done");
  const before = env.calls.length;
  // The buttons are drawn again after a press and their widths change, so the second click of a
  // double click can land on the neighbour of the one that was pressed.
  await secondClick(done);
  assert.equal(env.calls.length, before, "a click that is the second of a pair asks the service for nothing");
  panel.close();
});

test("closing the fact panel puts the keyboard back on what opened it, even after that was drawn again", async () => {
  await loadConsole();
  resetService();
  const fact = { ...ownerView.fact, id: "fact1" };
  const facts = [{ ...fact }, { ...fact, id: "fact2", text: "A second fact" }];
  svc.finding.assertions = [{ position: 0, kind: "observation", text: "The flag defaults to off", anchor: "anchored", evidence: [], factId: "fact1", reused: true, check: "reused", verdicts: [], votes: 0, from: [] }];
  // What the list leaves out, as a status filter does once a fact's status has changed.
  const unlisted = new Set();
  svc.more = (path, init, body) => {
    if (path.startsWith("/v1/owner/known?")) return { ok: true, facts: facts.filter((f) => !unlisted.has(f.id)).map((f) => ({ ...f })) };
    const one = /^\/v1\/owner\/known\/(\w+)$/.exec(path);
    if (one && init.method === "PATCH") {
      facts.find((f) => f.id === one[1]).status = body.action === "retire" ? "retired" : "live";
      return { ok: true };
    }
    if (one) return { ok: true, fact: { ...facts.find((f) => f.id === one[1]) }, justifications: [] };
    return undefined;
  };
  const panel = $("factPanel");
  const factRow = (id) => $("knownSlot").querySelectorAll("button").find((b) => b.dataset.fact === id);

  // From the Known facts list.
  sideButton("Known facts").click();
  await settle();
  const opener = factRow("fact1");
  opener.focus();
  opener.click();
  await settle();
  assert.equal(panel.open, true);
  // Retire it: the panel reloads and the list behind it is drawn again.
  button(panel, "Retire").click();
  await settle();
  assert.equal(opener.isConnected, false);
  panel.close();
  assert.equal(document.activeElement, factRow("fact1"));
  assert.equal(document.activeElement.isConnected, true);
  // The fact is not in the list any more when the panel closes: the view's heading takes the focus.
  factRow("fact1").click();
  await settle();
  unlisted.add("fact1");
  button(panel, "Restore").click();
  await settle();
  assert.equal(factRow("fact1"), undefined);
  panel.close();
  assert.equal(document.activeElement, $("knownTitle"));
  unlisted.clear();

  // From an item's finding: the fact panel opens over the item panel.
  const item = await openItemPanel();
  const reused = () => item.querySelectorAll("button").find((b) => b.textContent === "Open the known fact it reused");
  const from = reused();
  from.focus();
  from.click();
  await settle();
  assert.equal(panel.open, true);
  // A browser moves the keyboard into the dialog that opens, off the button under it.
  panel.querySelector("[data-dialog-close]").focus();
  // One turn of the timer draws the item panel again, and the button under the fact panel is new.
  await poll();
  assert.equal(from.isConnected, false);
  panel.close();
  assert.equal(document.activeElement, reused());
  assert.equal(document.activeElement.isConnected, true);
  item.close();
});

test("Forget key forgets the address of the last queue too, and reloads the page", async () => {
  await loadConsole();
  resetService();
  $("queueList").querySelector("[data-slug]").click();
  await settle();
  // The last queue opened is kept on the device so the console opens on it next time. A private
  // or team queue's address is half of what joins it, and must not outlive the session.
  assert.equal(localStorage.getItem("ruche-site:last-queue"), "q1");
  const key = sessionStorage.getItem("ruche:master");
  const reloads = page.reloads;
  try {
    sideButton("Forget key").click();
    assert.equal(sessionStorage.getItem("ruche:master"), null);
    assert.equal(localStorage.getItem("ruche-site:last-queue") || "", "");
    assert.equal(page.reloads, reloads + 1);
  } finally {
    // A browser would now load the page afresh. The tests after this one go on with the key.
    sessionStorage.setItem("ruche:master", key);
  }
});

// Keep this test last among those that drive the whole console: it closes it for good.
test("an owner account deleted with a key closes on the key's own page, whatever a refused poll did first", async () => {
  await loadConsole();
  resetService();
  // The key dies the moment the service accepts the deletion, and the console's timer may ask
  // with it before the deletion's own answer is read. Here it does: the timer's 401 comes first.
  svc.erasures = [{ ...RECEIPT, id: "er_5", doneAt: null }];
  svc.more = (path, init) => {
    if (path === "/v1/owner/erase" && init.method === "POST") {
      svc.dead = true;
      return { ok: true, receipt: { ...RECEIPT, id: "er_9", kind: "owner" } };
    }
    return undefined;
  };
  sideButton("Your data").click();
  await settle();
  const zone = $("dataSlot").querySelector(".danger-zone");
  type(zone.querySelector("input"), "erase my account");
  const fire = button(zone, "Delete my owner account");
  fire.click();
  const answered = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const res = await realFetch(url, init);
    const path = new URL(url).pathname;
    if (path === "/v1/owner/erase") await settle(3);
    answered.push(path);
    return res;
  };
  try {
    pass(600);
    fire.click();
    page.intervals.find((i) => i.ms === 15000).fn();
    await settle();
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(answered, ["/v1/owner/erasures", "/v1/owner/erase"]);
  const closed = $("accountErased");
  assert.ok(closed, "the console closes on the receipt");
  assert.match(closed.textContent, /The master key that was in this tab no longer works and has been forgotten\./);
  assert.doesNotMatch(closed.textContent, /Neorgon sign-in/);
  assert.match(closed.textContent, /the key that could ask for it is gone/);
  assert.equal($("keyStopped"), null);
  assert.equal(document.activeElement, closed);
  assert.equal(sessionStorage.getItem("ruche:master"), null);
  // The console is closed for good in this tab, as it is in a browser until the page is loaded
  // again: this is the last test that drives it.
  assert.equal(state.closed, true);
  assert.equal($("console").hidden, true);
});

// ── The page itself ───────────────────────────────────────────────────────────

test("console.html carries the version, the storage line and what the page loads, and offers nothing by itself", () => {
  const html = readFileSync(new URL("../console.html", import.meta.url), "utf8");
  assert.match(html, /<meta name="ruche-version" content="0\.3\.0">/);
  assert.match(html, /<meta name="neo-version" content="0\.3\.0">/);
  const stored = "Ruche stores the references, text and findings people post, key hashes (never keys), and hashed registration addresses, in a Convex database behind a Cloudflare edge. Rate counters are swept after about two hours; everything else stays until its owner erases it.";
  assert.ok(html.includes(stored), "the storage paragraph");
  for (const name of ["Cloudflare Web Analytics", "GoatCounter", "Clerk", "jsDelivr"]) assert.ok(html.includes(name), `names ${name}`);
  // Each origin the copy names is one the page's own policy admits, and the other way round for analytics.
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  for (const origin of ["static.cloudflareinsights.com", "gc.zgo.at", "clerk.neorgon.com", "cdn.jsdelivr.net"]) assert.ok(csp.includes(origin), `the policy admits ${origin}`);
  // Export and deletion are drawn by script from the health check; the static page never says they are there.
  for (const label of ["Export this queue", "Export everything", "Delete for good", "Delete my owner account"]) assert.ok(!html.includes(label), `no static ${label}`);
  assert.match(html, /id="dataNext">[^<]*not served by this deployment yet/);
  // The views and sheets the modules fill.
  for (const id of ["activitySheet", "activitySlot", "dataView", "dataTitle", "dataSlot"]) assert.ok(html.includes(`id="${id}"`), `#${id}`);
  assert.match(html, /data-view="data"/);
  assert.ok(!html.includes("\u2014"), "no em dash");
});

test("a long name with no spaces wraps inside its heading and inside the delete block", () => {
  // Layout is checked in a browser (a 60 character name at 390 px). This holds the two rules that
  // make it fit: a queue's name is free text and may be one unbroken run of characters.
  const rule = (file, selector) => {
    const css = readFileSync(new URL(`../css/${file}`, import.meta.url), "utf8");
    const at = css.indexOf(`\n${selector} {`);
    assert.ok(at >= 0, `${file} has ${selector}`);
    return css.slice(at, css.indexOf("}", at));
  };
  assert.match(rule("style.css", ".section__title"), /overflow-wrap:\s*anywhere/);
  assert.match(rule("ruche.css", ".danger-zone"), /overflow-wrap:\s*anywhere/);
});
