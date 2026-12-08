// Shared by the browser (app.js) and the tests: words and files made from a report. No network, no model.

/** A message the organizer can send to the team, built only from what the report shows. */
export const teamMessage = (r, sub) => {
  const title = (sub && sub.title) || 'your project';
  const asks = [];
  if (r.review && r.checklist) {
    const req = new Map(r.checklist.items.map((i) => [i.id, i.requirement]));
    for (const v of r.review.verdicts) {
      if (v.verdict === 'flag') asks.push(`${req.get(v.id) || v.id}: ${v.reason}`);
      else if (v.verdict === 'unknown') asks.push(`We could not confirm this from your links: ${req.get(v.id) || v.id}.`);
    }
  } else {
    const text = new Map(r.facts.map((x) => [x.id, x.text]));
    for (const id of r.problems || []) asks.push(text.get(id));
  }
  if (!asks.length) return `Hi ${title} team,\n\nWe checked your entry against the rules before judging. Nothing needs to change from the checks we ran. Thank you for a complete submission.`;
  return [
    `Hi ${title} team,`,
    '',
    'We checked your entry against the rules before judging. Please look at the following:',
    ...asks.map((a) => `- ${a}`),
    '',
    'If something here is wrong, reply with the right link and we will check again. Thank you.',
  ].join('\n');
};

/** Three outcomes per batch row; "not run" is kept apart from "no problems". */
export const batchStatus = (row) => {
  if (row.error) return 'error';
  if (row.problems.length || row.flag) return 'needs a look';
  if (row.pass === null) return 'no code problems, AI verdicts not run';
  return 'ready for judging';
};

const cell = (v) => {
  const s = v === null || v === undefined ? 'not run' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const judgingCsv = (rows) =>
  [
    'title,repo,video,demo,facts,problems,pass,flag,unknown,status',
    ...rows.map((x) =>
      [x.title, x.repoUrl || '', x.videoUrl || '', x.demoUrl || '', x.facts, x.problems.join(' | '), x.pass, x.flag, x.unknown, batchStatus(x)].map(cell).join(',')
    ),
  ].join('\n') + '\n';
