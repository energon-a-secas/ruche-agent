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
// whenever you like, and an edited line counts as a new one. A line whose filing was cut short is
// not filed again: the log and the next answer name it, for a person to look.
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
  console.error(`could not finish ${item.ref}: ${e.refusal ?? (e.lost ? "no answer" : (e.code ?? "error"))}`);
  process.exit(1);
});

const cli = process.env.RUCHE_CLI || "ruche";
// The codes that mean the service wrote nothing. Those in the first list are about the queue, the
// key or the moment, not about one line: the lines after it would meet the same.
const STOPS = ["limit_reached", "rate_limited", "unauthorized", "forbidden", "not_found", "not_a_route", "conflict", "busy", "not_configured"];
const REFUSALS = [...STOPS, "lease_lost", "bad_request", "bad_field", "too_large", "looks_like_secret"];
// The command's answer, or an error that says why there is none, in a word and without its text:
//   refusal   a code of the service, "usage" when the command itself refused what it was given,
//             "not_started" when there is no such command, or the system's code when it could not
//             be started with these arguments. Nothing was written.
//   lost      no answer that can be read: what was asked may have been done all the same
function ruche(...args) {
  try {
    return execFileSync(cli, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const said = String(e.stderr ?? "");
    const code = [...said.matchAll(/^([a-z_]+): /gm)].map((m) => m[1]).find((c) => REFUSALS.includes(c));
    const ran = typeof e.status === "number" || e.signal || ["ENOBUFS", "ETIMEDOUT"].includes(e.code);
    const refusal = code ?? (!ran ? (["ENOENT", "EACCES"].includes(e.code) ? "not_started" : (e.code ?? "error")) : e.status === 1 && !/^network: /m.test(said) ? "usage" : undefined);
    throw Object.assign(new Error("ruche failed"), refusal ? { refusal } : { lost: true });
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
      if (!Object.values(value).every((n) => typeof n === "number")) throw new Error('its field "budget" holds something that is not a number');
      for (const [part, n] of Object.entries(value)) args.push(`--budget-${part}=${n}`);
      continue;
    }
    if (field === "needsAccess" && typeof value !== "boolean") throw new Error('its field "needsAccess" is not true or false');
    if (!Object.hasOwn(FLAGS, field)) throw new Error(`it has the field ${JSON.stringify(field)}, which is not one this script files`);
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v === "object") throw new Error(`its field ${JSON.stringify(field)} is not text, a number or a list of them`);
      args.push(`--${FLAGS[field]}=${v}`);
    }
  }
  return args;
}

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
  // One mark per line: "?id" before it is filed, then "id" once it is, or "!id" when it was refused
  // after all. A "?" with nothing after it is a run that was cut short or got no answer.
  const marks = new Map();
  for (const l of readFileSync(record, "utf8").split("\n")) if (l) /^[?!]/.test(l) ? marks.set(l.slice(1), l[0]) : marks.set(l, "");
  const id = (line) => createHash("sha256").update(line).digest("hex").slice(0, 16);
  const mark = (sign, line) => appendFileSync(record, `${sign}${id(line)}\n`);
  const all = readFileSync(path, "utf8").split("\n").map((l, i) => ({ line: l.trim(), at: i + 1 })).filter(({ line }) => line);
  const left = all.filter(({ line }) => ["!", undefined].includes(marks.get(id(line))));
  // Filed again such a line could be on the queue twice, so a person looks. Each is told once.
  const unsure = [];
  const doubt = (line, at) => {
    unsure.push({ line, at });
    console.error(`line ${at} of ${path} may or may not have been filed: no answer came. Look at the queue; if it is not there, take every ${id(line)} out of ${record}`);
  };
  for (const { line, at } of all) if (marks.get(id(line)) === "?") doubt(line, at);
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
    if (typeof it?.title !== "string" || !it.title.trim()) return skip(at, "it is not an item as JSON with a title"), [];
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
    mark("?", line);
    let made;
    try {
      made = ruche("add", queue, ...args);
    } catch (e) {
      if (e.lost) {
        doubt(line, at);
        break;
      }
      mark("!", line);
      skip(at, e.refusal);
      if (STOPS.includes(e.refusal) || e.refusal === "not_started") break;
      continue;
    }
    mark("", line);
    refs.push(JSON.parse(made).item.ref);
  }
  const maybe = unsure.length ? ` No answer came for line ${unsure.map(({ at }) => at).join(", ")} of the backlog, so it may or may not be on the queue: a person looks at it.` : "";
  const some = refused ? ` ${refused} line${refused === 1 ? "" : "s"} of the backlog could not be filed: a person looks at it.` : "";
  const told = refs.length
    ? `Filed ${refs.length}: ${refs.join(", ")}.`
    : !items.length ? "The backlog is empty: there is no more work for now."
    : refused || unsure.length ? "Nothing was filed for certain." : "The backlog has no item of those kinds.";
  answer(told + some + maybe, refused || unsure.length ? "partial" : "answered");
  for (const { line } of unsure) mark("", line);
}

// The queue made for this ask, by an earlier try whose answer was lost: this owner's, under the name
// only this ask gives, and still private. Any other queue that has the slug is not it.
function madeBefore(slug, name) {
  try {
    const { role, queue: q } = JSON.parse(ruche("overview", slug, "--json"));
    return role === "owner" && q.name === name && q.visibility === "private" && !q.protected && !q.archived;
  } catch {
    return false;
  }
}

function makeQueue() {
  if (process.env.ALLOW_QUEUES !== "1") return answer("A person decides on new queues here.", "partial");
  const slug = `${queue}-${item.number ?? String(item.ref).split("#")[1]}`.slice(-48).replace(/^-+/, "");
  const name = `Asked for in ${item.ref}`;
  try {
    // --agent: with this agent's own key, never with a master key saved on the machine.
    ruche("queue", "create", slug, `--name=${name}`, "--agent");
  } catch (e) {
    if (!(e.lost || e.refusal === "conflict") || !madeBefore(slug, name)) {
      return answer(e.lost ? `No answer came, so the queue ${slug} may or may not be there. A person looks at it.` : `The queue was not made (${e.refusal}). A person decides.`, "partial");
    }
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
