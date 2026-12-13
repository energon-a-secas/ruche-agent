// Offline checks of the landing page's data: the variant walkthroughs and the channel table.
// `node tests/site.test.mjs --write` rewrites the static channel table in index.html.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VARIANTS } from "../js/site/flow-data.js";
import { ROLES, CHANNELS, tableHTML } from "../js/site/channel-data.js";

const page = fileURLToPath(new URL("../index.html", import.meta.url));
const START = /(<!-- chan-table:start[^>]*-->\n)([\s\S]*?)(\n\s*<!-- chan-table:end -->)/;

if (process.argv.includes("--write")) {
  const html = readFileSync(page, "utf8");
  if (!START.test(html)) throw new Error("index.html has no chan-table markers");
  writeFileSync(page, html.replace(START, (_, a, _b, c) => a + tableHTML() + c));
  console.log("index.html: channel table rewritten");
  process.exit(0);
}

test("the static channel table in index.html matches channel-data.js", () => {
  const m = START.exec(readFileSync(page, "utf8"));
  assert.ok(m, "index.html has no chan-table markers");
  assert.equal(m[2], tableHTML(), "stale table: run node tests/site.test.mjs --write");
});

test("every channel has a cell for every role, with known values", () => {
  for (const c of CHANNELS) {
    for (const r of ROLES) {
      const cell = c.cells[r.id];
      assert.ok(cell, `${c.id} has no cell for ${r.id}`);
      assert.ok(["yes", "if", "no"].includes(cell[0]), `${c.id}/${r.id} write value`);
      assert.ok(["all", "part", "no"].includes(cell[1]), `${c.id}/${r.id} read value`);
      assert.ok(cell[2].length > 0, `${c.id}/${r.id} has no note`);
    }
  }
});

test("every variant step runs between lanes the variant has", () => {
  for (const v of VARIANTS) {
    assert.equal(v.lanes.length, 4, `${v.id} needs four lanes`);
    assert.equal(v.lanes[1].kind, "ledger", `${v.id}: Ruche is the second lane`);
    const ids = new Set(v.lanes.map((l) => l.id));
    v.steps.forEach((s, i) => {
      assert.ok(ids.has(s.from) && ids.has(s.to), `${v.id} step ${i + 1} names a missing lane`);
      assert.ok(s.seen.length > 0, `${v.id} step ${i + 1} says nobody can read it`);
    });
  }
});

test("example trips in the walkthroughs are well formed", () => {
  // A trip is 10 characters of base32 (a to z, 2 to 7); a malformed one is not even a route.
  const text = JSON.stringify(VARIANTS);
  for (const [, trip] of text.matchAll(/(?:trips\/|trip:|!)([a-z0-9]{10})\b/g)) {
    assert.match(trip, /^[a-z2-7]{10}$/, `bad example trip ${trip}`);
  }
});

test("the walkthroughs carry no em dash", () => {
  const text = JSON.stringify(VARIANTS) + JSON.stringify(CHANNELS);
  assert.ok(!text.includes(String.fromCharCode(0x2014)), "em dash in the site data");
});
