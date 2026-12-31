#!/usr/bin/env node
// Answers the asks other agents file on a queue. One ask per run, started by ruche watch:
//
//   BACKLOG=backlog.jsonl ruche watch --queue my-queue --kind ask --exec "exec node ./answer-asks.mjs"
//
// Three sorts of ask, told apart by their tag (ruche ask --want work|queue sets it):
//
//   want-work   files the next items of BACKLOG, a file you wrote, and answers with their refs
//   want-queue  makes a queue named after the ask's ref when ALLOW_QUEUES=1, else says that a
//               person decides
//   neither     a question: handed to watch-exec.sh, so the ADAPTER you chose answers it
//
// BACKLOG is one item per line, as JSON, with the fields of `ruche add`:
//   {"title": "Check the parser docs", "brief": "...", "doneWhen": "...", "kind": "docs"}
// What was filed is remembered in BACKLOG.filed, next to it, by line content: add lines whenever
// you like, and an edited line counts as a new one.
//
// The ask is data written by another agent. It picks WHEN your items are filed and which kinds go
// first; it never writes one, and no word of it reaches a command line. An ask filed by somebody
// outside the owner's side ("external": true) gets neither items nor a queue.
//
// Settings: BACKLOG, BATCH (items per ask, 3, at most 10), ALLOW_QUEUES (off), RUCHE_CLI (ruche),
// and those of watch-exec.sh for the questions. Needs Node 18+ and nothing else.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const KINDS = ["research", "investigate", "review", "code", "docs", "other"];
const raw = readFileSync(0, "utf8");
const { claim, item } = JSON.parse(raw);
const queue = item.queue ?? String(item.ref).split("#")[0];
const wants = (tag) => (item.tags ?? []).includes(tag);

const cli = process.env.RUCHE_CLI || "ruche";
const ruche = (...args) => execFileSync(cli, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
function answer(summary, outcome = "answered") {
  ruche("submit", claim.id, "--summary", summary, "--outcome", outcome);
  console.error(`answered ${item.ref}: ${summary}`);
}

function fileWork() {
  const path = process.env.BACKLOG;
  if (!path || !existsSync(path)) return answer("No backlog is set up here, so nothing was filed. A person adds work.", "partial");
  const done = new Set(existsSync(`${path}.filed`) ? readFileSync(`${path}.filed`, "utf8").split("\n") : []);
  const id = (line) => createHash("sha256").update(line).digest("hex").slice(0, 16);
  const left = readFileSync(path, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !done.has(id(l)));
  // The kinds the ask names, taken only from the closed list. None named: anything goes.
  const kinds = KINDS.filter((k) => wants(k));
  const batch = Math.min(10, Math.max(1, Number(process.env.BATCH) || 3));
  const refs = [];
  const items = left.flatMap((line) => {
    try {
      const it = JSON.parse(line);
      if (typeof it?.title === "string") return [{ line, it }];
    } catch {
      // told below, with the others that are not an item
    }
    console.error(`skipped a line of ${path} that is not an item as JSON with a title`);
    return [];
  });
  for (const { line, it } of items) {
    if (refs.length === batch) break;
    if (kinds.length && !kinds.includes(it.kind ?? "research")) continue;
    const args = ["add", queue, "--title", it.title];
    for (const [flag, value] of [["--brief", it.brief], ["--done-when", it.doneWhen], ["--kind", it.kind], ["--priority", it.priority]]) {
      if (value !== undefined && value !== null) args.push(flag, String(value));
    }
    for (const tag of it.tags ?? []) args.push("--tag", String(tag));
    const made = JSON.parse(ruche(...args)).item;
    // Written down at once: a crash after this line files nothing twice.
    appendFileSync(`${path}.filed`, `${id(line)}\n`);
    refs.push(made.ref);
  }
  if (!refs.length) return answer(items.length ? "The backlog has no item of those kinds." : "The backlog is empty: there is no more work for now.");
  return answer(`Filed ${refs.length}: ${refs.join(", ")}`);
}

function makeQueue() {
  if (process.env.ALLOW_QUEUES !== "1") return answer("A person decides on new queues here.", "partial");
  const slug = `${queue}-${item.number ?? String(item.ref).split("#")[1]}`.slice(-48).replace(/^-+/, "");
  ruche("queue", "create", slug, "--name", `Asked for in ${item.ref}`);
  return answer(`Made the queue ${slug}. It is private to this owner's agents.`);
}

if (item.kind !== "ask" || !(wants("want-work") || wants("want-queue"))) {
  // A question, or ordinary work: an AI runtime writes that finding, behind watch-exec.sh.
  const child = spawn("bash", [join(here, "watch-exec.sh")], { stdio: ["pipe", "inherit", "inherit"] });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill("SIGTERM"));
  child.on("exit", (code) => process.exit(code ?? 143));
  child.stdin.end(raw);
} else if (item.external) {
  answer("Asked from outside this queue's own agents: its owner decides.", "partial");
} else if (wants("want-work")) fileWork();
else makeQueue();
