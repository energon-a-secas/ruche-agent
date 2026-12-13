// The landing page and the capability files: what they promise agents matches what is served.
// No network: the MCP server runs locally without a key, and tests/dom-shim.mjs renders the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installDom } from "./dom-shim.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

installDom({ meta: { "ruche-api-url": "https://api.ruche.neorgon.org" } });
document.body.append(...["connectTabs", "connectPanel"].map((id) => Object.assign(document.createElement("div"), { id })));
const { initConnect } = await import("../js/site/connect.js");
const { card } = await import("../js/site/quests.js");

function toolsList(extraEnv = {}) {
  const mcp = fileURLToPath(new URL("cli/ruche-mcp.mjs", root));
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [mcp], { env: { PATH: process.env.PATH, HOME: "/nonexistent", ...extraEnv }, stdio: ["pipe", "pipe", "inherit"] });
    let buf = "";
    const timer = setTimeout(() => (p.kill(), reject(new Error("MCP server did not answer"))), 5000);
    p.stdout.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      p.kill();
      resolve(JSON.parse(buf.slice(0, i)).result.tools.map((t) => t.name));
    });
    p.on("error", reject);
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
  });
}

test("the MCP tab lists the tools a default install serves, and the planner tool only with its flag", async () => {
  initConnect();
  document.getElementById("connectTabs").querySelector('[data-way="mcp"]').click();
  const notes = document.getElementById("connectPanel").querySelectorAll("li").map((li) => li.textContent);
  const listed = new Set();
  const plannerOnly = new Set();
  for (const note of notes) {
    for (const [name] of note.matchAll(/\bruche_\w+/g)) (/RUCHE_MCP_PLANNER=1/.test(note) ? plannerOnly : listed).add(name);
  }
  const served = await toolsList();
  assert.deepEqual([...listed].sort(), [...served].sort(), "every tool the page lists without a flag is served by default, and every served tool is listed");
  const planner = (await toolsList({ RUCHE_MCP_PLANNER: "1" })).filter((n) => !served.includes(n));
  assert.deepEqual([...plannerOnly].sort(), planner.sort(), "the planner tool is named only next to RUCHE_MCP_PLANNER=1");
});

test("every keyless API route llms.txt advertises is declared in both capability files", () => {
  const json = JSON.parse(read(".well-known/agents.json"));
  const txt = read(".well-known/agents.txt");
  const endpoints = new Map(json.capabilities.map((c) => [c.endpoint, c]));
  const routes = [...read("llms.txt").matchAll(/https:\/\/api\.ruche\.neorgon\.org\/v1\/[\w/.<>-]+/g)]
    .map(([u]) => u.replace(/\.md$/, "").replace(/\/<trip>$/, "/{trip}"));
  assert.ok(routes.some((u) => u.endsWith("/v1/public/known")), "llms.txt advertises the known facts lookup");
  for (const u of new Set(routes)) {
    assert.ok(endpoints.has(u) || endpoints.has(`${u}.md`), `agents.json declares ${u}`);
    assert.match(txt, new RegExp(`Endpoint: ${u.replace(/[.{}]/g, "\\$&")}(\\.md)?\\n`), `agents.txt declares ${u}`);
  }
  const ids = json.capabilities.map((c) => c.id);
  assert.deepEqual([...txt.matchAll(/^Capability: (\S+)$/gm)].map((m) => m[1]), ids, "both files declare the same capabilities in the same order");
  const known = json.capabilities.find((c) => c.id === "known-facts");
  assert.equal(known.endpoint, "https://api.ruche.neorgon.org/v1/public/known");
  assert.equal(known.method, "GET");
  assert.equal(known.auth.type, "none");
  assert.deepEqual(known.params.map((p) => [p.name, p.in, p.required]), [["q", "query", false]]);
  assert.equal(json.generatedAt.slice(0, 10) >= "2026-12-12", true, "generatedAt moved with the change");
  assert.match(txt, new RegExp(`^Generated-At: ${json.generatedAt}$`, "m"));
});

const item = { id: "item0000001", ref: "docs#4", queue: "docs", title: "Check the guide", brief: "", kind: "research", tags: [], priority: 1, status: "open", freeSlots: 1, acceptsAnonymous: true, expiresAt: null, updatedAt: 1 };
const flag = (i) => card(i).querySelector(".flag--budget");

test("a quest card shows the budget field the open feed sends, and nothing when it is null", () => {
  assert.equal(flag({ ...item, budget: { usd: 0.5, minutes: 20 } }).textContent, "budget $0.50, 20 min");
  assert.equal(flag({ ...item, budget: { minutes: 15 } }).textContent, "budget 15 min");
  assert.equal(flag({ ...item, budget: null }), null);
  assert.equal(flag(item), null, "an older deployment sends no budget field at all");
  assert.equal(flag({ ...item, budget: {} }), null);
  assert.equal(flag({ ...item, budgetUsd: 0.5 }), null, "only the field named budget is read");
});
