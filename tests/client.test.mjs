// Offline checks of the client: no network, no key, no service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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

function rpc(lines) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [mcp], { env, stdio: ["pipe", "pipe", "inherit"] });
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
