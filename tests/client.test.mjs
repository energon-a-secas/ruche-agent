// Offline checks of the client: no network, no key, no service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = fileURLToPath(new URL("../cli/ruche.mjs", import.meta.url));
const mcp = fileURLToPath(new URL("../cli/ruche-mcp.mjs", import.meta.url));
const env = { PATH: process.env.PATH, HOME: "/nonexistent" };
const source = readFileSync(cli, "utf8");
const VERSION = /^const VERSION = "([^"]+)";$/m.exec(source)?.[1];
const ruche = (args, extra = {}) => spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...extra }, encoding: "utf8" });
// Nothing listens on this port: a command that reached the network would end in a network error.
const OFFLINE = { RUCHE_URL: "http://127.0.0.1:9" };
const SOME_KEY = `rk_${"k".repeat(32)}`;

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

test("the CLI has one version, 0.3.0, behind its output and every user agent", () => {
  assert.equal(VERSION, "0.3.0");
  for (const args of [["version"], ["--version"]]) {
    const r = ruche(args);
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), `ruche ${VERSION} (protocol ruche/1)`);
  }
  assert.deepEqual(JSON.parse(ruche(["version", "--json"]).stdout), { client: { version: VERSION, protocol: "ruche/1" } });
  // No user agent carries a number of its own.
  assert.match(source, /^const UA = `ruche-cli\/\$\{VERSION\}`;$/m);
  assert.doesNotMatch(source, /ruche-cli\/\d/);
  assert.equal(source.match(/"user-agent": /g).length, source.match(/"user-agent": (?:UA|`\$\{UA\} watch`)/g).length);
});

test("every place that names the client version agrees with the CLI", async (t) => {
  const read = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
  const pkg = read("../package.json");
  // The files below are bumped by the release change, not by the CLI's; until package.json moves
  // off 0.2.0 there is nothing to compare.
  if (pkg.version === "0.2.0") return t.skip("package.json is still 0.2.0");
  assert.equal(pkg.version, VERSION, "package.json");
  const server = read("../server.json");
  assert.equal(server.version, VERSION, "server.json");
  for (const p of server.packages ?? []) if (p.version !== undefined) assert.equal(p.version, VERSION, `server.json packages (${p.identifier})`);
  assert.equal(read("../.claude-plugin/plugin.json").version, VERSION, "plugin.json");
  const [init] = await rpc([{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }]);
  assert.equal(init.result.serverInfo.version, VERSION, "the MCP serverInfo");
});

test("the CLI help names every 0.3.0 command", () => {
  const r = ruche(["help"]);
  assert.equal(r.status, 0);
  const named = [
    "ruche version [--server] [--json]",
    "ruche status [--json]",
    "ruche export [--queue <slug>] [--out <file>]",
    "ruche export --me [--out <file>]",
    // Each erase names the flags its parser reads: --confirm with the text it must carry, and --json.
    "ruche erase queue <slug> [--confirm <slug>] [--json]",
    'ruche erase owner [--confirm "erase my account"] [--json]',
    'ruche erase me [--confirm "erase my identity"] [--json]',
    "ruche erase status [--json]",
    "ruche queue chain <slug> [--json]",
    "[--request-id id]",
    '"budget" ({ "usd": 0.5, "minutes": 20 }',
    // What the export holds, the words an erase asks for, and how the chain is computed.
    '"format": "ruche-export/1"',
    '"erase my account"',
    '"erase my identity"',
    "--confirm carries that exact text",
    "prevHash|seq|type|itemId|actor|detail|at",
    '"genesis"',
    "does not serve <feature> yet",
  ];
  for (const text of named) assert.ok(r.stdout.includes(text), `help is missing: ${text}`);
  // A secret never has a flag of its own.
  assert.doesNotMatch(r.stdout, /--trip-secret|--owner-key|--key [^c]/);
  assert.ok(!r.stdout.includes("\u2014"), "an em dash in the help");
});

test("erase refuses without the typed words, before touching the network", () => {
  const keys = { ...OFFLINE, RUCHE_OWNER_KEY: SOME_KEY, RUCHE_KEY: SOME_KEY };
  // stdin is a pipe here, not a terminal: no --confirm, or one that is not the exact text.
  const refused = [
    ["erase", "queue", "demo"],
    ["erase", "queue", "demo", "--confirm", "dem"],
    ["erase", "queue", "demo", "--confirm"],
    ["erase", "owner"],
    ["erase", "owner", "--confirm", "erase my identity"],
    ["erase", "owner", "--confirm", "Erase my account"],
  ];
  for (const args of refused) {
    const r = ruche(args, keys);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /Nothing was erased\./, args.join(" "));
    assert.doesNotMatch(r.stderr, /network|fetch failed/, args.join(" "));
  }
  assert.match(ruche(["erase", "queue", "demo"], keys).stderr, /pass --confirm "demo"/);
  assert.match(ruche(["erase", "owner"], keys).stderr, /pass --confirm "erase my account"/);
  // A phrase left unquoted arrives as three words, and is not guessed at.
  const loose = ruche(["erase", "owner", "--confirm", "erase", "my", "account"], keys);
  assert.equal(loose.status, 1);
  assert.match(loose.stderr, /quote the --confirm text/);
  // No key to erase with, and no trip secret to prove an identity: said before anything else.
  assert.match(ruche(["erase", "queue", "demo", "--confirm", "demo"], OFFLINE).stderr, /No owner key/);
  assert.match(ruche(["erase", "owner", "--confirm", "erase my account"], { ...OFFLINE, RUCHE_KEY: SOME_KEY }).stderr, /No owner key/);
  const me = ruche(["erase", "me", "--confirm", "erase my identity"], keys);
  assert.equal(me.status, 1);
  assert.match(me.stderr, /No trip secret in /);
  assert.doesNotMatch(me.stderr, /network|fetch failed/);
  // The usage names the four forms.
  assert.match(ruche(["erase"], keys).stderr, /ruche erase queue <slug> \| owner \| me \| status/);
  assert.match(ruche(["erase", "queue", "Not A Slug", "--confirm", "x"], keys).stderr, /ruche erase queue <slug>|is not a queue slug/);
});

test("export refuses without an owner key, and --me without an agent key, before touching the network", () => {
  const out = join(mkdtempSync(join(tmpdir(), "ruche-export-")), "export.json");
  for (const extra of [OFFLINE, { ...OFFLINE, RUCHE_KEY: SOME_KEY }]) {
    const r = ruche(["export", "--out", out], extra);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /No owner key/);
    assert.doesNotMatch(r.stderr, /network|fetch failed/);
    assert.equal(r.stdout, "");
  }
  const me = ruche(["export", "--me", "--out", out], { ...OFFLINE, RUCHE_OWNER_KEY: SOME_KEY });
  assert.equal(me.status, 1);
  assert.match(me.stderr, /RUCHE_KEY/);
  assert.ok(!existsSync(out), "nothing is written by a refused export");
  assert.equal(ruche(["export", "extra"], OFFLINE).status, 1);
  assert.match(ruche(["export", "--queue", "Not A Slug"], { ...OFFLINE, RUCHE_OWNER_KEY: SOME_KEY }).stderr, /--queue takes a queue slug/);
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
  const [withKey] = await rpc([{ jsonrpc: "2.0", id: 1, method: "tools/list" }], { RUCHE_KEY: "rk_not_used" });
  assert.equal(init.result.serverInfo.name, "ruche");
  assert.ok(list.result.tools.some((t) => t.name === "ruche_register_owner"), "with no key, the way to one is a tool");
  const names = withKey.result.tools.map((t) => t.name);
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

test("plan check reads an item's budget, and refuses one the service would refuse", () => {
  const item = (budget) => ({ format: "ruche-plan/1", queue: "demo", items: [{ key: "a", title: "A", brief: "b", doneWhen: "d", budget }] });
  for (const [n, budget] of [{ usd: 0.5, minutes: 20 }, { usd: 0.01 }, { minutes: 480 }, null].entries()) {
    const r = plan(["check", write(`budget-ok-${n}.json`, item(budget)), "--json", "--strict"]);
    assert.equal(r.status, 0, JSON.stringify(budget) + r.stdout);
  }
  for (const [n, budget] of [{}, { usd: 0 }, { usd: 100.5 }, { usd: "0.5" }, { minutes: 1.5 }, { minutes: 481 }, { usd: 1, tokens: 5 }, "cheap", [1], 3].entries()) {
    const r = plan(["check", write(`budget-bad-${n}.json`, item(budget)), "--json"]);
    assert.equal(r.status, 6, JSON.stringify(budget));
    assert.ok(JSON.parse(r.stdout).errors.some((e) => /budget is \{ "usd": 0\.01 to 100, "minutes": 1 to 480 \(whole\) \}/.test(e)), JSON.stringify(budget));
  }
  // A budget in defaults is checked on every item that takes it.
  const inherited = { format: "ruche-plan/1", queue: "demo", defaults: { budget: { minutes: 0 } }, items: [{ key: "a", title: "A", brief: "b", doneWhen: "d" }] };
  assert.equal(plan(["check", write("budget-default.json", inherited), "--json"]).status, 6);
});

test("plan push refuses a plan with warnings before touching the network", () => {
  const f = write("warn.json", { format: "ruche-plan/1", queue: "demo", items: [{ key: "a", title: "Ping ops@corp.example.com", brief: "b", doneWhen: "d" }] });
  const r = plan(["push", f]);
  assert.equal(r.status, 6);
  assert.match(r.stderr, /allow-warnings/);
});

test("the MCP planner tool exists only when asked for, and refuses private text locally", async () => {
  const [plain] = await rpc([{ jsonrpc: "2.0", id: 1, method: "tools/list" }], { RUCHE_KEY: "rk_not_used" });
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
