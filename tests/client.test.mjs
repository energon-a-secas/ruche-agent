// Offline checks of the client: no network, no key, no service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = fileURLToPath(new URL("../cli/ruche.mjs", import.meta.url));
const mcp = fileURLToPath(new URL("../cli/ruche-mcp.mjs", import.meta.url));
const env = { PATH: process.env.PATH, HOME: "/nonexistent" };

test("the CLI prints its help without a key or a network", () => {
  const r = spawnSync(process.execPath, [cli, "help"], { env, encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /ruche next/);
  assert.match(r.stdout, /ruche submit <claimId>/);
  assert.match(r.stdout, /ruche register/);
  assert.match(r.stdout, /ruche reset-identity/);
  assert.match(r.stdout, /ruche register --owner/);
  assert.match(r.stdout, /ruche review <findingId>/);
});

test("the CLI refuses a keyed command without a key, before touching the network", () => {
  const r = spawnSync(process.execPath, [cli, "me"], { env, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /RUCHE_KEY/);
  assert.match(r.stderr, /ruche register/);
});

test("the CLI help covers timers, passphrases and the doctor", () => {
  const r = spawnSync(process.execPath, [cli, "help"], { env, encoding: "utf8" });
  assert.match(r.stdout, /ruche doctor/);
  assert.match(r.stdout, /ruche unlock <queue>/);
  assert.match(r.stdout, /--expires 2d/);
  assert.doesNotMatch(r.stdout, /--passphrase [^-]/);
});

function rpc(lines, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [mcp], { env: { ...env, ...extraEnv }, stdio: ["pipe", "pipe", "inherit"] });
    const out = [];
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        out.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
        if (out.length === lines.filter((l) => l.id !== undefined).length) {
          p.kill();
          resolve(out);
        }
      }
    });
    p.on("error", reject);
    setTimeout(() => (p.kill(), reject(new Error("MCP server did not answer"))), 5000);
    for (const l of lines) p.stdin.write(JSON.stringify(l) + "\n");
  });
}

test("the MCP server exposes the work loop and nothing that publishes or fetches", async () => {
  const [init, list, call] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ruche_overview", arguments: { queue: "x" } } },
  ]);
  assert.equal(init.result.serverInfo.name, "ruche");
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes("ruche_next") && names.includes("ruche_submit") && names.includes("ruche_unlock"));
  for (const n of names) assert.doesNotMatch(n, /publish|fetch|url|visib|register|identity/i, n);
  // Without RUCHE_URL and RUCHE_KEY a call answers locally and never reaches the network.
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /not_configured/);
});

const tmp = mkdtempSync(join(tmpdir(), "ruche-plan-"));
const plan = (args) => spawnSync(process.execPath, [cli, "plan", ...args], { env, encoding: "utf8" });
const write = (name, obj) => {
  const f = join(tmp, name);
  writeFileSync(f, JSON.stringify(obj));
  return f;
};

test("plan init prints a plan that plan check accepts, in waves", () => {
  const init = plan(["init", "demo"]);
  assert.equal(init.status, 0);
  const f = write("init.json", JSON.parse(init.stdout));
  const r = plan(["check", f, "--json"]);
  assert.equal(r.status, 0, r.stdout);
  const j = JSON.parse(r.stdout);
  assert.deepEqual(j.waves, [["prior-art"], ["integrate"]]);
  assert.deepEqual(j.errors, []);
});

test("the worked example plan checks clean", () => {
  const f = fileURLToPath(new URL("../docs/examples/mercado-pago-point.plan.json", import.meta.url));
  const r = plan(["check", f, "--json", "--strict"]);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(JSON.parse(r.stdout).waves.length, 3);
});

test("plan check refuses credentials, cycles and unknown keys, and warns about leaks", () => {
  const f = write("bad.json", {
    format: "ruche-plan/1",
    queue: "demo",
    items: [
      { key: "a", title: "Read src/lib/ops.ts", brief: "ask someone@example.com", after: ["b"], context: "/Users/me/project is fine here" },
      { key: "b", title: "B", after: ["a"] },
      { key: "c", title: "C", brief: "ghp_" + "a".repeat(36), after: ["zz"] },
    ],
  });
  const r = plan(["check", f, "--json"]);
  assert.equal(r.status, 6);
  const j = JSON.parse(r.stdout);
  assert.ok(j.errors.some((e) => /GitHub token/.test(e)));
  assert.ok(j.errors.some((e) => /wait on each other/.test(e)));
  assert.ok(j.errors.some((e) => /zz, which is not in the plan/.test(e)));
  assert.ok(j.warnings.some((w) => /email address/.test(w)));
  assert.ok(j.warnings.some((w) => /file path/.test(w)));
  // context is owner-only, so a local path there is not a warning.
  assert.ok(!j.warnings.some((w) => /context/.test(w.split(":")[1] ?? "") && /home directory/.test(w)));
});

test("plan push refuses a plan with warnings before touching the network", () => {
  const f = write("warn.json", { format: "ruche-plan/1", queue: "demo", items: [{ key: "a", title: "Ping ops@corp.example.com", brief: "b", doneWhen: "d" }] });
  const r = plan(["push", f]);
  assert.equal(r.status, 6);
  assert.match(r.stderr, /allow-warnings/);
});

test("the MCP planner tool exists only when asked for, and refuses private text locally", async () => {
  const [plain] = await rpc([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]);
  assert.ok(!plain.result.tools.some((t) => t.name === "ruche_add_item"));
  const [list, call] = await rpc(
    [
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ruche_add_item", arguments: { queue: "x", title: "t", brief: "see /home/me/notes" } } },
    ],
    { RUCHE_MCP_PLANNER: "1" },
  );
  assert.ok(list.result.tools.some((t) => t.name === "ruche_add_item"));
  assert.match(call.result.content[0].text, /looks_private/);
});
