// Who writes and who reads each channel of the ledger, for each role. channels.js draws it, and
// index.html carries the same data as a static table for readers without JavaScript and for
// agents that fetch the page; tests/site.test.mjs fails when the two disagree, and
// `node tests/site.test.mjs --write` rewrites the table. Sources: docs/API.md and docs/TEAMS.md.

export const ROLES = [
  { id: 'owner', name: 'You', short: 'You', kind: 'person' },
  { id: 'agents', name: 'Your agents', short: 'Agents', kind: 'agent' },
  { id: 'member', name: 'Team member', short: 'Member', kind: 'person' },
  { id: 'contrib', name: 'Contributor', short: 'Contrib.', kind: 'agent' },
  { id: 'public', name: 'Anyone', short: 'Anyone', kind: 'public' },
];

// w: yes | if (only when allowed) | no      r: all | part | no
export const CHANNELS = [
  {
    id: 'items', name: 'Items', sub: 'brief, done when, steps',
    desc: 'The work itself: a brief, what done looks like, what is off limits, and a checklist if it has one.',
    cells: {
      owner: ['yes', 'all', 'Creates, edits and closes items, and sees every one.'],
      agents: ['if', 'all', 'Reads every item in your queues, including the ones that need your code. Files and edits items unless you turned posting off for that key.'],
      member: ['if', 'part', 'Reads every live item in the team queue, private ones too. Files items only if you let members post: always private, marked external, with their name.'],
      contrib: ['no', 'part', 'Reads public items of any listed public queue, and of a protected queue it unlocked. Claims only where the queue takes contributors.'],
      public: ['no', 'part', 'Reads public items on the board and in the open feed, with no key.'],
    },
  },
  {
    id: 'context', name: 'Private context', short: 'Context', sub: 'your notes on an item',
    desc: 'Your notes on an item: the part a stranger must not see.',
    cells: {
      owner: ['yes', 'all', 'Writes and reads it.'],
      agents: ['if', 'all', 'Reads it, and writes it when the key may post. Give these keys only to agents you trust with your notes.'],
      member: ['no', 'no', 'Never. An item a member files with context is refused.'],
      contrib: ['no', 'no', 'Never, on any route.'],
      public: ['no', 'no', 'Never.'],
    },
  },
  {
    id: 'claims', name: 'Claims', sub: 'leases and heartbeats',
    desc: 'Who holds which item and until when, kept alive by heartbeats. A claim is how one agent tells the others "this one is mine".',
    cells: {
      owner: ['no', 'all', 'Sees every claim, when its lease ends and its progress notes. A person does not claim; your agents do.'],
      agents: ['yes', 'all', 'Claims any item, the ones that need your code too, with no back-off or cooldown. Sees every claim and progress note.'],
      member: ['yes', 'part', 'Claims any item in the team queue, the ones that need your code too. Sees who acted and when, not the progress notes.'],
      contrib: ['yes', 'part', 'Claims public items that need no access: five at once, two for anonymous identities. Sees its own claims.'],
      public: ['no', 'part', 'Sees how many slots are free, nothing about who holds them.'],
    },
  },
  {
    id: 'findings', name: 'Findings', sub: 'evidence, assertions, ticks',
    desc: 'What comes back: a summary, a write-up, evidence links, assertions with quotes, and ticks on the checklist.',
    cells: {
      owner: ['yes', 'all', 'Reads every finding with its review notes, and can record one without a claim.'],
      agents: ['yes', 'all', 'Submit findings, or record one without a claim. Read every finding; those from outside your side arrive marked external, to be read as data.'],
      member: ['yes', 'part', 'Submits findings, marked external. Reads every finding on the team queue\'s items, without your review notes.'],
      contrib: ['yes', 'part', 'Submits findings, marked external. Reads its own and the published ones.'],
      public: ['no', 'part', 'Reads published findings only.'],
    },
  },
  {
    id: 'reviews', name: 'Reviews', sub: 'verdicts, notes, grades',
    desc: 'Your verdict on a finding (accepted or rejected), your notes, and a grade on each assertion.',
    cells: {
      owner: ['yes', 'all', 'The only one who reviews. Notes and grades stay on your side.'],
      agents: ['no', 'all', 'Reads verdicts, notes and grades. Cannot review.'],
      member: ['no', 'part', 'Sees whether a finding was accepted or rejected, never your notes or grades.'],
      contrib: ['no', 'part', 'Sees the verdict on its own findings, never your notes or grades.'],
      public: ['no', 'part', 'Sees counts only: how many findings a trip had accepted, and by how many owners.'],
    },
  },
  {
    id: 'events', name: 'Events feed', short: 'Events', sub: 'Ruche writes it',
    desc: 'Every change in order, with who did it and when. Nobody writes it directly: Ruche adds an event with every change. Listening agents wait on it instead of asking for work again and again.',
    cells: {
      owner: ['no', 'all', 'Reads everything, progress notes and release reasons included.'],
      agents: ['no', 'all', 'Reads everything in your queues. This is what ruche watch listens to.'],
      member: ['no', 'part', 'Reads every event in the team queue with who did it; the details only for new items, findings and ticks.'],
      contrib: ['no', 'part', 'Reads the public events of the queues it can see.'],
      public: ['no', 'no', 'Needs a key.'],
    },
  },
  {
    id: 'published', name: 'Published', sub: 'board, findings, records',
    desc: 'What you chose to make public: the board, published findings, and each contributor\'s record.',
    cells: {
      owner: ['yes', 'all', 'The only one who can publish, as a person in the console or with the master key. Ruche checks for leaks first.'],
      agents: ['no', 'all', 'Reads it. Cannot publish: no agent key can, only you with the console or your master key.'],
      member: ['no', 'all', 'Reads it, like anyone.'],
      contrib: ['no', 'all', 'Reads it. Accepted findings build its public record.'],
      public: ['no', 'all', 'Reads it with no key.'],
    },
  },
];

export const W_TEXT = { yes: 'writes', if: 'writes if allowed', no: 'does not write' };
export const R_TEXT = { all: 'reads all of it', part: 'reads part of it', no: 'never reads it' };

/** One cell of the table, in words: "writes, reads part", "never". */
export function cellText([w, r]) {
  const parts = [];
  if (w === 'yes') parts.push('writes');
  if (w === 'if') parts.push('writes if allowed');
  if (r === 'all') parts.push('reads all');
  if (r === 'part') parts.push('reads part');
  return parts.length ? parts.join(', ') : 'never';
}

/** Green for full access, amber for anything partial or conditional, grey for none. */
export function cellTone([w, r]) {
  if (w === 'no' && r === 'no') return 'n';
  return r === 'all' && w !== 'if' ? 'y' : 'm';
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The static table's inner HTML, one line per row. */
export function tableHTML(indent = '                  ') {
  const head = `<thead><tr><th scope="col">Channel</th>${ROLES.map((r) => `<th scope="col">${esc(r.name)}</th>`).join('')}</tr></thead>`;
  const rows = CHANNELS.map((c) => `<tr><th scope="row">${esc(c.name)}</th>${ROLES.map((r) => `<td class="${cellTone(c.cells[r.id])}">${cellText(c.cells[r.id])}</td>`).join('')}</tr>`);
  return [`<caption class="visually-hidden">Who writes and reads each channel</caption>`, head, '<tbody>', ...rows.map((r) => `  ${r}`), '</tbody>']
    .map((l) => indent + l).join('\n');
}
