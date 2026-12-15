// One product number, everywhere it is stated. Service, client and site share it, and
// package.json is the place the others are held to: bump it there and this file names every
// other place that has to follow. Offline: it reads files and runs the local CLI and MCP server
// without a key or a network.
//
// The service lives in another repository. When its checkout sits beside this one (the same
// folder name with ruche-agent replaced by ruche-service, or RUCHE_SERVICE_DIR), its number is
// held too; otherwise those two tests are skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const read = (rel, base = root) => {
  try {
    return readFileSync(join(base, rel), "utf8");
  } catch {
    return null;
  }
};
const json = (rel, base = root) => {
  try {
    return JSON.parse(read(rel, base));
  } catch {
    return null;
  }
};

const VERSION = json("package.json")?.version;
const env = { PATH: process.env.PATH, HOME: "/nonexistent" };

test("package.json states the version as three numbers", () => {
  assert.match(String(VERSION), /^\d+\.\d+\.\d+$/, "package.json has no x.y.z version");
});

test("server.json carries the version, for the server and for every package", () => {
  const server = json("server.json");
  assert.ok(server, "server.json is missing or is not JSON");
  assert.equal(server.version, VERSION, "server.json version");
  const packages = Array.isArray(server.packages) ? server.packages : [];
  assert.ok(packages.length > 0, "server.json lists no package");
  for (const p of packages) assert.equal(p.version, VERSION, `server.json packages: ${p.identifier ?? p.registryType}`);
});

test("the Claude Code plugin manifest carries the version", () => {
  const plugin = json(".claude-plugin/plugin.json");
  assert.ok(plugin, ".claude-plugin/plugin.json is missing or is not JSON");
  assert.equal(plugin.version, VERSION, ".claude-plugin/plugin.json version");
  // plugin.json wins over a marketplace entry, and `claude plugin validate` warns when both set
  // one, so the entry normally has none. If someone adds it, it may not disagree.
  for (const entry of json(".claude-plugin/marketplace.json")?.plugins ?? []) {
    if (entry.version !== undefined) assert.equal(entry.version, VERSION, `marketplace.json entry ${entry.name}`);
  }
});

function serverInfo() {
  const mcp = join(root, "cli/ruche-mcp.mjs");
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, [mcp], { env, stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => (p.kill(), fail(new Error("the MCP server did not answer initialize"))), 5000);
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      p.kill();
      try {
        done(JSON.parse(buf.slice(0, i)).result?.serverInfo ?? null);
      } catch (e) {
        fail(e);
      }
    });
    p.on("error", (e) => (clearTimeout(timer), fail(e)));
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "version-test", version: "0" } } })}\n`);
  });
}

test("the MCP server names the version in serverInfo", async () => {
  const info = await serverInfo();
  assert.ok(info, "initialize answered without serverInfo");
  assert.equal(info.version, VERSION, "cli/ruche-mcp.mjs serverInfo.version");
});

// A user agent is either written out ("ruche-cli/0.3.0") or built from a constant
// ("ruche-cli/${VERSION}"). Both forms are read; a file with neither fails.
function userAgents(rel) {
  const src = read(rel);
  if (src === null) return null;
  const found = [];
  for (const [, tool, version] of src.matchAll(/ruche-(cli|mcp)\/(\d[\d.]*)/g)) found.push({ tool, version });
  for (const [, tool, name] of src.matchAll(/ruche-(cli|mcp)\/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g)) {
    const constant = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}\\s*=\\s*["']([^"']+)["']`).exec(src);
    found.push({ tool, version: constant ? constant[1] : `\${${name}} (no string constant of that name in ${rel})` });
  }
  return found;
}

for (const [rel, tool] of [["cli/ruche.mjs", "cli"], ["cli/ruche-mcp.mjs", "mcp"]]) {
  test(`${rel} sends the version as its user agent`, () => {
    const agents = userAgents(rel);
    assert.ok(agents, `${rel} is missing`);
    const own = agents.filter((a) => a.tool === tool);
    assert.ok(own.length > 0, `${rel} sets no ruche-${tool}/<version> user agent`);
    for (const a of agents) assert.equal(a.version, VERSION, `${rel}: user agent ruche-${a.tool}/${a.version}`);
  });
}

test("ruche --version prints the version", () => {
  const r = spawnSync(process.execPath, [join(root, "cli/ruche.mjs"), "--version"], { env, encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0, `ruche --version exited ${r.status}: ${(r.stderr || "").trim().split("\n")[0]}`);
  assert.ok(r.stdout.includes(VERSION), `ruche --version printed ${JSON.stringify(r.stdout.trim().split("\n")[0])}, not ${VERSION}`);
});

// <meta name="..." content="...">, the attributes in either order.
function meta(html, name) {
  if (html === null) return null;
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (new RegExp(`\\bname=["']${name}["']`, "i").test(tag)) return /\bcontent=["']([^"']*)["']/i.exec(tag)?.[1] ?? "";
  }
  return null;
}

test("the landing page states the version in its ruche-version meta", () => {
  const html = read("index.html");
  assert.ok(html, "index.html is missing");
  assert.equal(meta(html, "ruche-version"), VERSION, 'index.html <meta name="ruche-version">');
});

test("the console states the version in a version meta", () => {
  const html = read("console.html");
  assert.ok(html, "console.html is missing");
  // The console runs on the fleet kit, whose footer stamp reads neo-version; either meta counts,
  // and one that is there may not disagree.
  const stated = ["ruche-version", "neo-version"].map((name) => [name, meta(html, name)]).filter(([, v]) => v !== null);
  assert.ok(stated.length > 0, 'console.html has neither <meta name="ruche-version"> nor <meta name="neo-version">');
  for (const [name, v] of stated) assert.equal(v, VERSION, `console.html <meta name="${name}">`);
});

test("no other page states a different version", () => {
  const pages = readdirSync(root, { withFileTypes: true }).flatMap((d) => {
    if (d.isFile() && d.name.endsWith(".html")) return [d.name];
    if (d.isDirectory() && !d.name.startsWith(".") && !["node_modules", "dist"].includes(d.name) && existsSync(join(root, d.name, "index.html"))) return [`${d.name}/index.html`];
    return [];
  });
  for (const rel of pages) {
    for (const name of ["ruche-version", "neo-version"]) {
      const v = meta(read(rel), name);
      if (v !== null) assert.equal(v, VERSION, `${rel} <meta name="${name}">`);
    }
  }
});

// The version a CHANGELOG.md names first. An entry heading has two forms, and
// scripts/build-changelog.mjs reads no other: "## 0.3.0 (upcoming, not released)" until the
// release is out, then a dated one that keeps the number in its label, such as
// "## <date> Ruche 0.3.0: ...". The date is stepped over, so the day never reads as a version.
function changelogVersion(log) {
  for (const line of log.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const heading = /^#{1,3}\s+(.*)$/.exec(line);
    if (!heading) continue;
    const label = heading[1].replace(/^\d{4}-\d{2}-\d{2}(?: to \d{4}-\d{2}-\d{2})?\s+/, "");
    const version = /(?:^|[^\d.])v?(\d+\.\d+\.\d+)(?![\d.]*\d)/.exec(label);
    if (version) return { version: version[1], heading: line.trim() };
  }
  return null;
}

test("CHANGELOG.md opens with this version", () => {
  const log = read("CHANGELOG.md");
  assert.ok(log, "CHANGELOG.md is missing");
  const top = changelogVersion(log);
  assert.ok(top, "CHANGELOG.md has no heading that names a version");
  assert.equal(top.version, VERSION, `the newest entry of CHANGELOG.md that names a version is "${top.heading}"`);
});

test("the changelog reader finds the number before and after the release is dated", () => {
  const upcoming = "# Changelog\n\n<!--\n  ## 9.9.9 (upcoming, not released)   the form, in a comment\n-->\n\n## 0.3.0 (upcoming, not released)\n\n### Added\n\n## 2026-12-07 Client 0.2.0: packaged\n";
  assert.equal(changelogVersion(upcoming)?.version, "0.3.0");
  const dated = upcoming.replace("## 0.3.0 (upcoming, not released)", "## 2027-01-02 Ruche 0.3.0: one number");
  assert.equal(changelogVersion(dated)?.version, "0.3.0", "a dated heading keeps the number in its label");
  const spanned = upcoming.replace("## 0.3.0 (upcoming, not released)", "## 2027-01-02 to 2027-01-03 Ruche 0.3.0: one number");
  assert.equal(changelogVersion(spanned)?.version, "0.3.0", "so does one that spans days");
  // A release dated without its number leaves the older entry as the newest one that names a
  // version, which is how the test above goes red instead of passing on a date.
  const unnamed = upcoming.replace("## 0.3.0 (upcoming, not released)", "## 2027-01-02 Service: export and erase");
  assert.equal(changelogVersion(unnamed)?.version, "0.2.0");
  assert.equal(changelogVersion("# Changelog\n\n## 2027-01-02 Site: a new page\n"), null);
});

// Generated or hand-kept files that restate the number. None of them has to exist (the edge may
// import the number, the contract files are generated), but one that is there may not disagree.
test("files that restate the version, where they exist, agree", async () => {
  const openapi = json("openapi.json");
  if (openapi?.info?.version !== undefined) assert.equal(openapi.info.version, VERSION, "openapi.json info.version");
  if (existsSync(join(root, "js/site/protocol-data.js"))) {
    const { PROTOCOL } = await import(new URL("../js/site/protocol-data.js", import.meta.url).href);
    if (PROTOCOL?.version !== undefined) assert.equal(PROTOCOL.version, VERSION, "js/site/protocol-data.js PROTOCOL.version");
  }
  // The conformance runner states the number twice: its own, which it sends as its user agent,
  // and the service version its description of the protocol was read from, which the two
  // contract files above are generated from. Named here so that a bump left behind points at
  // the source and not at a generated copy.
  if (existsSync(join(root, "cli/ruche-conformance.mjs"))) {
    const runner = await import(new URL("../cli/ruche-conformance.mjs", import.meta.url).href);
    if (runner.RUNNER?.version !== undefined) assert.equal(runner.RUNNER.version, VERSION, "cli/ruche-conformance.mjs RUNNER.version");
    if (runner.PROTOCOL?.version !== undefined) assert.equal(runner.PROTOCOL.version, VERSION, "cli/ruche-conformance.mjs PROTOCOL.version");
  }
  const edge = join(root, "edge/src");
  for (const name of existsSync(edge) ? readdirSync(edge).filter((n) => /\.m?js$/.test(n)) : []) {
    const src = read(`edge/src/${name}`) ?? "";
    for (const [, v] of src.matchAll(/\bversion["']?\s*[:=]\s*["'](\d+\.\d+\.\d+)["']/gi)) assert.equal(v, VERSION, `edge/src/${name} states version ${v}`);
  }
});

test("everything package.json ships or runs is in the repository", () => {
  const pkg = json("package.json");
  const missing = [...Object.values(pkg.bin ?? {}), ...(pkg.files ?? [])].filter((rel) => !existsSync(join(root, rel)));
  assert.deepEqual(missing, [], "package.json names paths that do not exist");
});

// What `npm pack` puts in the tarball: package.json, the README and the licence always, every bin
// target, and what `files` names (a folder means everything under it). Worked out from
// package.json so that the test stays offline; `npm pack --dry-run` lists the same files.
function packed(pkg) {
  const held = new Set(["package.json"]);
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (d.isFile() && /^(readme|licen[sc]e)(\.|$)/i.test(d.name)) held.add(d.name);
  }
  const add = (rel) => {
    const full = join(root, rel);
    if (!existsSync(full)) return;
    if (!statSync(full).isDirectory()) return void held.add(rel);
    for (const d of readdirSync(full, { withFileTypes: true })) if (d.name !== ".DS_Store") add(`${rel}/${d.name}`);
  };
  for (const rel of [...Object.values(pkg.bin ?? {}), ...(pkg.files ?? [])]) add(rel.replace(/\/+$/, ""));
  return held;
}

// Someone who installed from npm reads these documents from node_modules, where a relative link
// can only reach another file of the package.
test("a packaged document links only to files the package holds", () => {
  const held = packed(json("package.json"));
  const folders = new Set([...held].flatMap((f) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const docs = [...held].filter((f) => f.endsWith(".md"));
  assert.ok(docs.includes("README.md") && docs.length > 1, "the package holds no documents to check");
  const lost = [];
  for (const doc of docs) {
    for (const [, href] of (read(doc) ?? "").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) continue; // another site, or this page
      const target = posix.normalize(posix.join(posix.dirname(doc), href.split("#")[0])).replace(/\/+$/, "");
      if (!held.has(target) && !folders.has(target)) lost.push(`${doc} links ${href}`);
    }
  }
  assert.deepEqual(lost, [], "add the file to \"files\" in package.json, or link it by its full URL");
});

// The record of breaking changes is written once, in CHANGELOG.md, with the day the thirty days
// are complete. The reference and the README give the count and point there: a date copied into
// them is the copy that goes stale when the record changes.
test("the day the thirty days are complete is written in the changelog only", () => {
  for (const rel of ["README.md", "docs/API.md"]) {
    const text = (read(rel) ?? "").replace(/\s+/g, " ");
    assert.ok(/thirty days/i.test(text), `${rel} no longer mentions the thirty days: update this test`);
    const restated = /complete on \d{4}-\d{2}-\d{2}/.exec(text)?.[0] ?? null;
    assert.equal(restated, null, `${rel} restates the day the thirty days are complete`);
    assert.ok(text.includes("CHANGELOG.md#breaking-changes-and-notice"), `${rel} does not point at the record in CHANGELOG.md`);
  }
  assert.ok(/^## Breaking changes and notice$/m.test(read("CHANGELOG.md") ?? ""), "CHANGELOG.md has no section of that name for them to point at");
});

// How long a breaking change is announced before it ships is one number: changes.noticeDays of
// PROTOCOL in cli/ruche-conformance.mjs. scripts/build-contract.mjs writes it into
// docs/PROTOCOL.md, which publishes it, and scripts/build-changelog.mjs holds the rows of the
// notice table to it. The reference and the release runbook state it too, so they are held here:
// a runbook that left the length open, beside a protocol that promised one, let a release ship
// inside the period it had published.
const noticeDays = async () => (await import(new URL("../cli/ruche-conformance.mjs", import.meta.url).href)).PROTOCOL.changes.noticeDays;
const flat = (text) => (text ?? "").replace(/\s+/g, " ");

test("the notice period is one number, and the reference and the runbook state the same one", async () => {
  const days = await noticeDays();
  assert.ok(Number.isInteger(days) && days > 0, "changes.noticeDays is a whole number of days");
  assert.ok(flat(read("docs/PROTOCOL.md")).includes(`A breaking change is announced at least **${days} days** before it takes effect.`), "docs/PROTOCOL.md publishes another number: run node scripts/build-contract.mjs --write");

  // The reference: the notice comes that many days ahead, and says where the number lives.
  const api = flat(read("docs/API.md"));
  const notice = /### The notice (.*?) ### The record/.exec(api)?.[1] ?? "";
  assert.ok(notice, "docs/API.md has no section called The notice");
  assert.ok(notice.includes(`at least ${days} days`), `docs/API.md, The notice, does not say at least ${days} days`);
  assert.ok(notice.includes("`changes.noticeDays`") && notice.includes("`cli/ruche-conformance.mjs`") && notice.includes("(PROTOCOL.md#changes)"), "docs/API.md, The notice, does not name where the number lives and where it is published");
  assert.match(notice, /the earliest day the change can ship/);

  // The runbook: step 3 is that long, and shipping sooner starts with the number.
  const launch = read("docs/LAUNCH.md") ?? "";
  const step3 = /^\| 3 \| The notice period \| (.+) \|$/m.exec(launch)?.[1] ?? "";
  assert.ok(step3, "docs/LAUNCH.md has no step 3 called The notice period");
  assert.ok(step3.includes(`At least ${days} days`), `docs/LAUNCH.md step 3 does not say at least ${days} days`);
  assert.ok(step3.includes("`noticeDays`") && step3.includes("`cli/ruche-conformance.mjs`") && step3.includes("(PROTOCOL.md#changes)"), "docs/LAUNCH.md step 3 does not name where the number lives and where it is published");
  assert.match(step3, /Shipping sooner means the owner changes `noticeDays` first/);
  assert.doesNotMatch(flat(launch), /The owner chooses how long/, "docs/LAUNCH.md still leaves the length open");

  // What is written into the notice table, and when: the day the site goes live (step 2) each
  // row gets the day it was announced and the earliest day it can ship; the day the service is
  // out (step 5) the day it shipped. The words are the ones scripts/build-changelog.mjs reads.
  const text = flat(launch);
  assert.match(/^\| 2 \| (.+?) \|/m.exec(launch)?.[1] ?? "", /^Give the notice its day \(below\), then deploy the site from `main`/);
  assert.ok(text.includes("`Here, from the day this page goes live`") && text.includes("`Not shipped; earliest YYYY-MM-DD`"), "docs/LAUNCH.md does not say what to write in the two cells the day the site goes live");
  assert.ok(text.includes(`the announced day plus ${days} days`), "docs/LAUNCH.md does not say how the earliest day is counted");
  assert.doesNotMatch(text, /gets its two dates/, "docs/LAUNCH.md still dates both cells on release day; the announced day is written on the day the site goes live");
});

// A registry client starts an npm entry of server.json with `npx <identifier>`. With several
// bins, npx runs the one named after the package and stops with "could not determine executable
// to run" when there is none (docs.npmjs.com/cli/v11/commands/npx, read 2026-12-14). So the
// identifier has to be a bin of this package, and that bin has to be the MCP server.
test("the registry's npm entry starts the MCP server", () => {
  const pkg = json("package.json");
  const entries = (json("server.json")?.packages ?? []).filter((p) => p.registryType === "npm");
  assert.ok(entries.length > 0, "server.json lists no npm package");
  for (const p of entries) {
    assert.equal(p.identifier, pkg.name, "server.json names an npm package other than this one");
    const bin = pkg.bin?.[p.identifier];
    assert.ok(bin, `package.json has no bin named ${p.identifier}, so npx ${p.identifier} finds nothing to run`);
    assert.equal(bin, pkg.bin["ruche-mcp"], `the bin ${p.identifier} is not the MCP server`);
    assert.equal(bin, "cli/ruche-mcp.mjs", `the bin ${p.identifier} is not cli/ruche-mcp.mjs`);
  }
});

// ── The service, when its checkout is beside this one ─────────────────────────────────────────

function serviceDir() {
  const sibling = basename(root).includes("ruche-agent") ? join(dirname(root), basename(root).replace("ruche-agent", "ruche-service")) : null;
  return [process.env.RUCHE_SERVICE_DIR, sibling].filter(Boolean).map((d) => resolve(d)).find((d) => d !== root && existsSync(join(d, "convex"))) ?? null;
}

// The router owns the constant today (convex/http.ts); look there first, then anywhere else
// under convex/ in case it moved.
function serviceVersion(dir) {
  const files = ["convex/http.ts"];
  const walk = (rel) => {
    for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (d.isDirectory()) d.name === "_generated" || walk(`${rel}/${d.name}`);
      else if (d.name.endsWith(".ts") && !files.includes(`${rel}/${d.name}`)) files.push(`${rel}/${d.name}`);
    }
  };
  walk("convex");
  for (const rel of files) {
    const m = /\bconst\s+VERSION\s*(?::\s*string\s*)?=\s*["'](\d+\.\d+\.\d+)["']/.exec(read(rel, dir) ?? "");
    if (m) return { file: rel, version: m[1] };
  }
  return null;
}

const service = serviceDir();
const noService = service ? false : "no ruche-service checkout beside this repository (set RUCHE_SERVICE_DIR to hold it too)";

test("the service's VERSION constant is the same number", { skip: noService }, () => {
  const found = serviceVersion(service);
  assert.ok(found, `no VERSION constant under ${service}/convex`);
  assert.equal(found.version, VERSION, `${basename(service)}/${found.file} VERSION`);
});

test("the service's package.json carries the same number", { skip: noService }, () => {
  assert.equal(json("package.json", service)?.version, VERSION, `${basename(service)}/package.json version`);
});

// The service's release checklist is worked step by step by an agent, so it has to say the same
// length as the runbook, and to give the notice its day before the site goes out.
test("the service's release checklist keeps the same notice period", { skip: noService }, async () => {
  const days = await noticeDays();
  const steps = json("docs/release-plan.json", service)?.items?.[0]?.steps ?? [];
  const ids = steps.map((x) => x.id);
  const of = (id) => steps.find((x) => x.id === id)?.text ?? "";
  assert.ok(of("notice").includes(`at least ${days} days`), `the notice step does not say at least ${days} days`);
  assert.ok(of("notice").includes("noticeDays"), "the notice step does not name the number");
  assert.match(of("notice"), /To ship sooner the owner changes noticeDays first/);
  assert.doesNotMatch(steps.map((x) => x.text).join(" "), /as long as the owner chose|The length is the owner's decision/, "the checklist still leaves the length open");
  // The rows get their day before the site that shows them is deployed, and the service is merged
  // only after the period.
  assert.ok(ids.includes("notice-day"), "the checklist has no step that gives the notice its day");
  assert.ok(ids.indexOf("merge-public") < ids.indexOf("notice-day") && ids.indexOf("notice-day") < ids.indexOf("deploy-site"), "the notice gets its day after the merge and before the site is deployed");
  assert.ok(ids.indexOf("deploy-site") < ids.indexOf("notice") && ids.indexOf("notice") < ids.indexOf("merge"), "the notice period sits between the site and the service");
  assert.ok(of("notice-day").includes("Not shipped; earliest YYYY-MM-DD") && of("notice-day").includes("Announced"), "the step does not say what to write");
  assert.match(of("changelog-date"), /Shipped cell becomes the day it shipped/);
  assert.doesNotMatch(of("changelog-date"), /gets its two dates/);
});

// How long an erase's receipt is kept, in one sentence carried word for word wherever a receipt is
// said to stay: the reference twice (the Erase section and What stays) and, with the service
// beside this checkout, its README and docs/DESIGN.md. In the service nothing deletes a receipt:
// not the erase job (lib/erase.ts), not a later erase of the same account, not a scheduled job.
const RECEIPT_KEPT = "A receipt is kept with no end date: no later erase (of a queue, an account or an identity) and no scheduled job deletes it. It holds no text.";

test("the reference says how long an erase's receipt is kept, in the Erase section and in What stays", () => {
  const api = flat(read("docs/API.md"));
  const erase = /## Erase (.*?) ### A queue /.exec(api)?.[1] ?? "";
  const stays = /### What stays (.*?) ## Public counts/.exec(api)?.[1] ?? "";
  assert.ok(erase && stays, "docs/API.md has an Erase section and a What stays section");
  assert.ok(erase.includes(RECEIPT_KEPT), "docs/API.md, Erase, does not say how long the receipt is kept");
  assert.ok(stays.includes(RECEIPT_KEPT), "docs/API.md, What stays, does not say how long the receipt is kept");
});

// The console mirrors the service's limit on a round's note as the field's maxlength, by hand.
test("the console's limit on a round's note is the service's", { skip: noService }, () => {
  const console_ = /\bconst ROUND_NOTE_MAX = (\d+);/.exec(read("js/console/item.js"))?.[1];
  const limits = /\bnote:\s*(\d+)/.exec(read("convex/lib/validate.ts", service) ?? "")?.[1];
  assert.ok(console_ && limits, "ROUND_NOTE_MAX in js/console/item.js and LIMITS.note in the service's convex/lib/validate.ts");
  assert.equal(console_, limits);
});

test("the service's README and DESIGN say the same about the receipt", { skip: noService }, () => {
  const readme = /\*\*Erasure\*\*: (.*?) - \*\*Agent skill/.exec(flat(read("README.md", service)))?.[1] ?? "";
  assert.ok(readme, "the service's README has no Erasure line");
  assert.ok(readme.includes(RECEIPT_KEPT), "the service's README, Erasure, does not say how long the receipt is kept");
  const design = /\*\*What stays\.\*\* (.*?) ## API /.exec(flat(read("docs/DESIGN.md", service)))?.[1] ?? "";
  assert.ok(design, "the service's docs/DESIGN.md has no What stays");
  assert.ok(design.includes(RECEIPT_KEPT), "the service's docs/DESIGN.md, What stays, does not say how long the receipt is kept");
});
