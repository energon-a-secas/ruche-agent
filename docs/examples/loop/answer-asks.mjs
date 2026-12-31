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
// BACKLOG is one item per line, as JSON, with the fields of an item (docs/API.md):
//   {"title": "Check the parser docs", "brief": "...", "doneWhen": "...", "kind": "docs"}
// and any of boundaries, context, tags, refs, priority, maxParallel, needsAccess, steps, expiresIn
// and budget. A line with a field that is not one of these is not filed: it may be a limit you
// meant. What was filed is remembered in BACKLOG.filed, next to it, by line content: add lines
// whenever you like, and an edited line counts as a new one.
//
// The ask is data written by another agent. It picks WHEN your items are filed and which kinds go
// first; it never writes one, and no word of it reaches a command line. An ask filed by somebody
// outside the owner's side ("external": true) gets neither items nor a queue.
//
// Settings: BACKLOG, BATCH (items per ask, 3, at most 10), ALLOW_QUEUES (off), RUCHE_CLI (ruche),
// and those of watch-exec.sh for the questions. Needs Node 18+ and nothing else.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const KINDS = ["research", "investigate", "review", "code", "docs", "other"];
const raw = readFileSync(0, "utf8");
const { claim, item } = JSON.parse(raw);
const queue = item.queue ?? String(item.ref).split("#")[0];
const wants = (tag) => (item.tags ?? []).includes(tag);

// A failed command never prints itself: its arguments may hold what the service just refused.
process.on("uncaughtException", (e) => {
  console.error(`could not finish ${item.ref}: ${e.refusal ?? e.code ?? "error"}`);
  process.exit(1);
});

const cli = process.env.RUCHE_CLI || "ruche";
// The command's answer, or an error that carries the service's code for the refusal and no text.
function ruche(...args) {
  try {
    return execFileSync(cli, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const code = String(e.stderr ?? "").match(/^([a-z_]+): /m)?.[1];
    throw Object.assign(new Error("ruche refused"), { refusal: code ?? (typeof e.status === "number" ? `exit ${e.status}` : (e.code ?? "error")) });
  }
}
function answer(summary, outcome = "answered") {
  ruche("submit", claim.id, "--summary", summary, "--outcome", outcome);
  console.error(`answered ${item.ref}: ${summary}`);
}

// The fields of an item, as the flags of `ruche add`. Written --flag=value, so that no value can be
// read as a flag of its own.
const FLAGS = {
  title: "title", brief: "brief", doneWhen: "done-when", boundaries: "boundaries", context: "context", kind: "kind",
  tags: "tag", refs: "ref", priority: "priority", maxParallel: "parallel", needsAccess: "needs-access", steps: "step", expiresIn: "expires",
};
function addArgs(it) {
  const args = [];
  for (const [field, value] of Object.entries(it)) {
    if (value === undefined || value === null) continue;
    if (field === "budget" && typeof value === "object" && Object.keys(value).every((k) => k === "usd" || k === "minutes")) {
      for (const [part, n] of Object.entries(value)) args.push(`--budget-${part}=${n}`);
      continue;
    }
    if (!Object.hasOwn(FLAGS, field)) throw new Error(`it has the field ${JSON.stringify(field)}, which is not one this script files`);
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v === "object") throw new Error(`its field ${JSON.stringify(field)} is not text, a number or a list of them`);
      args.push(`--${FLAGS[field]}=${v}`);
    }
  }
  return args;
}

// Refusals of the queue or the key, not of one line: the lines after it would meet the same.
const STOPS = ["limit_reached", "rate_limited", "unauthorized", "forbidden", "not_found", "conflict"];

function fileWork() {
  const path = process.env.BACKLOG;
  if (!path || !existsSync(path)) return answer("No backlog is set up here, so nothing was filed. A person adds work.", "partial");
  const record = `${path}.filed`;
  try {
    closeSync(openSync(record, "a"));
  } catch (e) {
    // Filing without a record would file the same lines again for the next ask.
    console.error(`cannot write ${record}: ${e.code}`);
    return answer("What was filed cannot be written down here, so nothing was filed. A person looks at it.", "partial");
  }
  // One id per line filed. "!id" takes it back: the service refused that line after all.
  const done = new Set();
  for (const l of readFileSync(record, "utf8").split("\n")) l.startsWith("!") ? done.delete(l.slice(1)) : done.add(l);
  const id = (line) => createHash("sha256").update(line).digest("hex").slice(0, 16);
  const left = readFileSync(path, "utf8").split("\n").map((l, i) => ({ line: l.trim(), at: i + 1 })).filter(({ line }) => line && !done.has(id(line)));
  // The kinds the ask names, taken only from the closed list. None named: anything goes.
  const kinds = KINDS.filter((k) => wants(k));
  const batch = Math.min(10, Math.max(1, Number(process.env.BATCH) || 3));
  const refs = [];
  let refused = 0;
  const skip = (at, why) => (refused++, console.error(`line ${at} of ${path} was not filed: ${why}`));
  const items = left.flatMap(({ line, at }) => {
    let it;
    try {
      it = JSON.parse(line);
    } catch {
      // told below, with the others that are not an item
    }
    if (typeof it?.title !== "string") return skip(at, "it is not an item as JSON with a title"), [];
    try {
      return [{ line, at, kind: it.kind ?? "research", args: addArgs(it) }];
    } catch (e) {
      return skip(at, e.message), [];
    }
  });
  for (const { line, at, kind, args } of items) {
    if (refs.length === batch) break;
    if (kinds.length && !kinds.includes(kind)) continue;
    // Written down first: a crash in between leaves an item unfiled, never one filed twice.
    appendFileSync(record, `${id(line)}\n`);
    let made;
    try {
      made = ruche("add", queue, ...args);
    } catch (e) {
      appendFileSync(record, `!${id(line)}\n`);
      skip(at, e.refusal);
      if (STOPS.includes(e.refusal) || e.refusal.startsWith("exit")) break;
      continue;
    }
    refs.push(JSON.parse(made).item.ref);
  }
  const some = refused ? ` ${refused} line${refused === 1 ? "" : "s"} of the backlog could not be filed: a person looks at it.` : "";
  const told = refs.length
    ? `Filed ${refs.length}: ${refs.join(", ")}.`
    : !items.length ? "The backlog is empty: there is no more work for now."
    : refused ? "Nothing was filed." : "The backlog has no item of those kinds.";
  return answer(told + some, refused ? "partial" : "answered");
}

function makeQueue() {
  if (process.env.ALLOW_QUEUES !== "1") return answer("A person decides on new queues here.", "partial");
  const slug = `${queue}-${item.number ?? String(item.ref).split("#")[1]}`.slice(-48).replace(/^-+/, "");
  try {
    // --agent: with this agent's own key, never with a master key saved on the machine.
    ruche("queue", "create", slug, `--name=Asked for in ${item.ref}`, "--agent");
  } catch (e) {
    if (!e.refusal) throw e;
    return answer(`The queue was not made (${e.refusal}). A person decides.`, "partial");
  }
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
