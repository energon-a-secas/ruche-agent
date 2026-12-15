#!/usr/bin/env node
// The gate: every check that is not a test, in one command. CI runs it after `npm test`
// (.github/workflows/test.yml); run it before a commit that touches generated files, the
// twins or copy.
//
//   node scripts/check.mjs            run everything, exit 1 when something fails
//   node scripts/check.mjs --sync     first copy cli/ and skill/ from the service checkout
//   node scripts/check.mjs --json     the same report as JSON
//
// What it checks:
//   1. Generated files are fresh: every generator below that exists is run with --check.
//      A generator that is not in this checkout is reported as skipped, not as a failure.
//   2. The static channel table in index.html matches js/site/channel-data.js.
//   3. cli/ and skill/ are byte-identical to their twins in ruche-service, when that checkout
//      sits beside this one (the folder name with ruche-agent replaced by ruche-service, or
//      RUCHE_SERVICE_DIR). The service copy is the one that is edited; --sync copies it here.
//   4. No em dash character in any text file git tracks or would track (vendored neorgon-*
//      kit files are exempt, as they were in the CI step this replaces).
//   5. Every module parses (node --check): each .mjs file, and each .js file under js/ and
//      edge/src, which a browser or the Worker loads as a module and no test imports in full
//      (vendored neorgon-* files are exempt here too).
//
// Zero dependencies, Node 18 or later.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const args = new Set(process.argv.slice(2));
const SYNC = args.has("--sync");
const JSON_OUT = args.has("--json");
if (args.has("--help") || args.has("-h")) {
  console.log("node scripts/check.mjs [--sync] [--json]\n\nRuns the generators in --check mode, the channel table check, the twin comparison with\nruche-service, the em dash scan and node --check on every .mjs and on every .js under js/ and\nedge/src. --sync copies cli/ and skill/ from the service checkout before comparing.");
  process.exit(0);
}

// Each writes files that are committed; `--check` exits non-zero when one is stale. The third
// entry is what the generator takes to write: two of them refuse to run without a mode, so the
// hint a failure prints has to carry it.
const GENERATORS = [
  ["contract", "scripts/build-contract.mjs", "--write"],
  ["changelog", "scripts/build-changelog.mjs", ""],
  ["discovery", "scripts/build-discovery.mjs", ""],
  ["cookbook", "scripts/cookbook.mjs", "--write"],
];
const TWINS = ["cli", "skill"];
const EM_DASH = Buffer.from([0xe2, 0x80, 0x94]); // U+2014 in UTF-8, spelled as bytes so this file passes its own scan

const results = [];
const record = (id, state, detail, lines = []) => results.push({ id, state, detail, lines });
const rel = (p) => relative(root, p).split(sep).join("/");
const tail = (text, n = 12) => String(text ?? "").trim().split("\n").filter(Boolean).slice(-n);

function node(argv, cwd = root, input) {
  const r = spawnSync(process.execPath, argv, { cwd, encoding: "utf8", timeout: 120000, ...(input === undefined ? {} : { input }) });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}` };
}

// ── 1. Generators ─────────────────────────────────────────────────────────────────────────────

for (const [name, script, write] of GENERATORS) {
  const id = `generator ${name}`;
  if (!existsSync(join(root, script))) {
    record(id, "skipped", `${script} is not in this checkout yet`);
    continue;
  }
  const r = node([script, "--check"]);
  if (r.ok) record(id, "ok", `${script} --check`);
  else record(id, "failed", `${script} --check failed: run node ${[script, write].filter(Boolean).join(" ")} and commit what it writes`, tail(r.out));
}

// ── 2. The channel table ──────────────────────────────────────────────────────────────────────

{
  const id = "channel table";
  const page = join(root, "index.html");
  const data = join(root, "js/site/channel-data.js");
  const marked = /(<!-- chan-table:start[^>]*-->\n)([\s\S]*?)(\n\s*<!-- chan-table:end -->)/;
  const html = existsSync(page) ? readFileSync(page, "utf8") : "";
  const found = marked.exec(html);
  if (!existsSync(data) || !found) {
    record(id, "skipped", !existsSync(data) ? "js/site/channel-data.js is not in this checkout" : "index.html has no chan-table markers");
  } else {
    try {
      const { tableHTML } = await import(pathToFileURL(data).href);
      if (typeof tableHTML !== "function") record(id, "skipped", "js/site/channel-data.js exports no tableHTML()");
      else if (found[2] === tableHTML()) record(id, "ok", "index.html matches js/site/channel-data.js");
      else record(id, "failed", "the table in index.html is stale: run node tests/site.test.mjs --write");
    } catch (e) {
      record(id, "failed", `js/site/channel-data.js did not load: ${e.message}`);
    }
  }
}

// ── 3. Twins ──────────────────────────────────────────────────────────────────────────────────

function serviceDir() {
  const name = basename(root);
  const sibling = name.includes("ruche-agent") ? join(dirname(root), name.replace("ruche-agent", "ruche-service")) : null;
  return [process.env.RUCHE_SERVICE_DIR, sibling].filter(Boolean).map((d) => resolve(d)).find((d) => d !== root && TWINS.every((t) => existsSync(join(d, t)))) ?? null;
}

function filesUnder(dir) {
  const out = [];
  const walk = (at) => {
    for (const d of readdirSync(at, { withFileTypes: true })) {
      if (d.name === ".DS_Store") continue;
      const full = join(at, d.name);
      if (d.isDirectory()) walk(full);
      else out.push(relative(dir, full).split(sep).join("/"));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

{
  const id = "twins";
  const service = serviceDir();
  if (!service) {
    record(id, SYNC ? "failed" : "skipped", `no ruche-service checkout beside this one${SYNC ? ", so there is nothing to sync from" : ""} (set RUCHE_SERVICE_DIR to name it)`);
  } else {
    const where = relative(root, service).split(sep).join("/");
    const lines = [];
    let copied = 0;
    for (const twin of TWINS) {
      const here = join(root, twin);
      const there = join(service, twin);
      const mine = new Set(filesUnder(here));
      const theirs = filesUnder(there);
      for (const f of theirs) {
        const same = mine.has(f) && readFileSync(join(here, f)).equals(readFileSync(join(there, f)));
        mine.delete(f);
        if (same) continue;
        if (SYNC) {
          mkdirSync(dirname(join(here, f)), { recursive: true });
          copyFileSync(join(there, f), join(here, f));
          chmodSync(join(here, f), statSync(join(there, f)).mode & 0o777);
          copied++;
        } else {
          lines.push(`${twin}/${f} differs from ${where}/${twin}/${f}`);
        }
      }
      // A file that exists only here is never deleted by --sync: it may be work nobody copied yet.
      for (const f of mine) lines.push(`${twin}/${f} is only in this repository: copy it to ${where}/${twin}/ or remove it`);
    }
    if (lines.length) record(id, "failed", `cli/ and skill/ are not identical to ${where}${SYNC ? "" : " (edit the service copy, then node scripts/check.mjs --sync)"}`, lines);
    else record(id, "ok", `cli/ and skill/ are byte-identical to ${where}${copied ? ` (${copied} file${copied === 1 ? "" : "s"} copied from it)` : ""}`);

    // The service embeds skill/ruche/SKILL.md into /v1/skill.md through a generated file.
    const build = join(service, "scripts/build-skill.mjs");
    if (existsSync(build)) {
      const r = node([build, "--check"], service);
      if (r.ok) record("service skill text", "ok", `${where}/convex/skillText.ts matches skill/ruche/SKILL.md`);
      else record("service skill text", "failed", `${where}/convex/skillText.ts is stale: run node scripts/build-skill.mjs there`, tail(r.out, 4));
    }
  }
}

// ── 4 and 5. Every file git tracks or would track ────────────────────────────────────────────

function repoFiles() {
  const git = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (git.status === 0 && git.stdout) return git.stdout.split("\0").filter(Boolean);
  // Not a git checkout (an unpacked archive): walk the tree and leave out what .gitignore names.
  const skip = new Set(["node_modules", ".git", "dist", ".wrangler", ".shots"]);
  const out = [];
  const walk = (at) => {
    for (const d of readdirSync(at, { withFileTypes: true })) {
      if (skip.has(d.name)) continue;
      const full = join(at, d.name);
      if (d.isDirectory()) walk(full);
      else out.push(rel(full));
    }
  };
  walk(root);
  return out;
}

const files = repoFiles().filter((f) => {
  try {
    return lstatSync(join(root, f)).isFile(); // tracked but deleted, or a link: nothing to read
  } catch {
    return false;
  }
});

{
  const lines = [];
  let scanned = 0;
  for (const f of files) {
    if (basename(f).startsWith("neorgon-")) continue; // vendored fleet kit files
    const buf = readFileSync(join(root, f));
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    scanned++;
    if (!buf.includes(EM_DASH)) continue;
    const text = buf.toString("utf8").split("\n");
    const at = text.flatMap((line, i) => (line.includes(EM_DASH.toString("utf8")) ? [i + 1] : []));
    lines.push(`${f}: line${at.length === 1 ? "" : "s"} ${at.slice(0, 8).join(", ")}${at.length > 8 ? ", ..." : ""}`);
  }
  if (lines.length) record("em dash", "failed", `U+2014 found in ${lines.length} file${lines.length === 1 ? "" : "s"}: use a colon, a comma, a full stop or parentheses`, lines);
  else record("em dash", "ok", `${scanned} text files, none carries U+2014`);
}

{
  // A .mjs file is a module by its name. The site's scripts (js/) and the edge Worker (edge/src)
  // are .js files that only ever load as modules, so they are read on stdin and parsed as one
  // whatever a package.json near them says. The entry modules of the pages are imported by no
  // test, which makes this the only thing between a stray brace and a deploy.
  const named = files.filter((f) => f.endsWith(".mjs"));
  const scripts = files.filter((f) => f.endsWith(".js") && /^(?:js|edge\/src)\//.test(f) && !basename(f).startsWith("neorgon-"));
  const lines = [];
  for (const f of [...named, ...scripts]) {
    const r = f.endsWith(".mjs") ? node(["--check", f]) : node(["--input-type=module", "--check"], root, readFileSync(join(root, f), "utf8"));
    if (!r.ok) lines.push(`${f}: ${tail(r.out, 40).find((line) => /Error/.test(line)) ?? tail(r.out, 1)[0] ?? "does not parse"}`);
  }
  const what = `${named.length} .mjs files and ${scripts.length} .js modules under js/ and edge/src`;
  if (lines.length) record("syntax", "failed", `${lines.length} of ${what} do not parse`, lines);
  else record("syntax", "ok", `${what} parse`);
}

// ── Report ────────────────────────────────────────────────────────────────────────────────────

const count = (state) => results.filter((r) => r.state === state).length;
const failed = count("failed");
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: failed === 0, checks: results }, null, 2));
} else {
  const wide = Math.max(...results.map((r) => r.id.length));
  for (const r of results) {
    console.log(`${(r.state === "failed" ? "FAILED" : r.state).padEnd(8)} ${r.id.padEnd(wide)}  ${r.detail}`);
    for (const line of r.lines) console.log(`${" ".repeat(9)}${line}`);
  }
  console.log(`\ncheck: ${count("ok")} ok, ${count("skipped")} skipped, ${failed} failed`);
}
process.exit(failed ? 1 : 0);
