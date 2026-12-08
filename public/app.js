import { teamMessage, judgingCsv, batchStatus } from './report-text.js';

const f = document.getElementById('f');
const out = document.getElementById('out');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plural = (n, w) => `${n} ${n === 1 ? w : w.replace(/y$/, 'ie') + 's'}`;

document.getElementById('sample').onclick = async () => {
  const s = await (await fetch('sample.json')).json();
  for (const [k, v] of Object.entries(s)) if (f.elements[k]) f.elements[k].value = v;
};

const fill = (sub, rules) => {
  f.elements.rules.value = rules;
  for (const k of ['title', 'description', 'repoUrl', 'videoUrl', 'demoUrl']) f.elements[k].value = sub[k] || '';
};
let lastSub = null;
let lastRules = '';
let lastReport = null;
/** Exact time of the run, in UTC, so a saved date cannot be misread across time zones. */
const when = (r) => (r.ranAt ? `${r.ranAt.slice(0, 16).replace('T', ' ')} UTC` : r.savedAt);
const showSaved = async (url) => {
  const r = await (await fetch(url)).json();
  fill(r.input.submission, r.input.rules);
  lastSub = r.input.submission;
  lastRules = r.input.rules;
  render(r, r.mode === 'evidence-only' ? `Saved evidence from a real run on ${when(r)}. No AI verdicts in this run.` : `Saved report from a real run on ${when(r)}.`);
};

// Quick path for a judge: paste a repository, get live evidence. Keeps the rules, clears the other links.
document.getElementById('quick').onsubmit = (e) => {
  e.preventDefault();
  const url = document.getElementById('quickRepo').value.trim();
  if (!url) return;
  fill({ title: url.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, ''), description: '', repoUrl: url }, f.elements.rules.value);
  f.requestSubmit();
};
for (const b of document.querySelectorAll('button.ex')) b.onclick = () => showSaved(b.dataset.ex);

let live = true;
fetch('/api/config').then((r) => r.json()).then((c) => {
  live = c.live;
  if (!c.live) document.getElementById('notice').innerHTML = '<p class="note">Evidence collection runs live. AI verdicts need a key on the server; saved real runs are below.</p>';
}).catch(() => {});

// Open on a result, not an empty page: the first saved report, with its inputs in the form.
// A shared link carries the whole result in the address hash (never sent to the server). Otherwise open the first saved report.
const b64dec = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const shareLink = async () => {
  const z = await pipe(new TextEncoder().encode(JSON.stringify({ report: lastReport, submission: lastSub, rules: lastRules })), new CompressionStream('deflate-raw'));
  let bin = '';
  for (let i = 0; i < z.length; i += 8192) bin += String.fromCharCode(...z.subarray(i, i + 8192));
  return `${location.origin}${location.pathname}#r=${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
};
const openShared = async () => {
  const m = location.hash.match(/^#r=([\w-]+)$/);
  if (!m) return false;
  const data = JSON.parse(new TextDecoder().decode(await pipe(b64dec(m[1]), new DecompressionStream('deflate-raw'))));
  fill(data.submission || {}, data.rules || '');
  lastSub = data.submission;
  lastRules = data.rules || '';
  render(data.report, `Opened from a shared link: a result from ${when(data.report)}. Anyone can edit a link, so press Check entry to run it again yourself.`);
  return true;
};
openShared()
  .catch(() => false)
  .then((shown) => {
    const first = document.querySelector('button.ex');
    if (!shown && first) showSaved(first.dataset.ex).catch(() => {});
  });

const running = () => `
  <div class="empty"><h2>Checking</h2><p class="muted">The rules agent and the evidence collectors run in parallel, then the reviewer agent.</p>
  <ol class="steps">
    <li><span class="spin"></span><div><b>Rules agent</b><span class="muted">Reading the rules</span></div></li>
    <li><span class="spin"></span><div><b>Evidence collectors</b><span class="muted">GitHub, video, live demo</span></div></li>
    <li><span class="num">3</span><div><b>Reviewer agent and guardrails</b><span class="muted">Waiting for the first two</span></div></li>
  </ol></div>`;

f.onsubmit = async (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f));
  lastSub = { title: v.title, description: v.description, repoUrl: v.repoUrl, videoUrl: v.videoUrl, demoUrl: v.demoUrl };
  lastRules = v.rules;
  const go = document.getElementById('go');
  go.disabled = true;
  out.innerHTML = running();
  try {
    const res = await fetch('/api/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rules: v.rules, submission: { title: v.title, description: v.description, repoUrl: v.repoUrl, videoUrl: v.videoUrl, demoUrl: v.demoUrl } }),
    });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error || 'Check failed');
    render(r);
  } catch (err) {
    out.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  } finally {
    go.disabled = false;
  }
};

const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

/** Saved reports from before the trace existed carry timings and guardrail notes; rebuild the trace from those. */
const traceOf = (r) =>
  r.trace || [
    { step: 'Rules agent', input: 'rules text', output: `${r.checklist.items.length} checklist items`, ms: r.timings.rulesAgent },
    { step: 'Evidence collectors', input: 'repository, video and demo links', output: `${r.facts.length} facts`, ms: r.timings.evidence },
    { step: 'Reviewer agent', input: `${r.checklist.items.length} items, ${r.facts.length} facts`, output: `${r.review.verdicts.length} verdicts`, ms: r.timings.reviewerAgent },
    { step: 'Guardrails', input: `${r.review.verdicts.length} verdicts`, output: r.guardrailNotes.length ? 'corrected' : 'nothing to correct', ms: 0, changes: r.guardrailNotes },
  ];

const traceHtml = (r) => `<details class="trace"><summary>Run trace (${traceOf(r).length} steps)</summary>
  <table><thead><tr><th>Step</th><th>Input</th><th>Output</th><th>Time</th></tr></thead><tbody>
  ${traceOf(r).map((t) => `<tr class="${t.skipped ? 'skipped' : ''}"><td>${esc(t.step)}</td><td>${esc(t.input || '')}</td><td>${esc(t.output)}${
    t.changes ? `<div class="changes">${t.changes.length ? `Guardrails changed: ${t.changes.map(esc).join(' · ')}` : 'Guardrails changed nothing.'}</div>` : ''
  }</td><td>${t.skipped ? '' : fmtMs(t.ms ?? 0)}</td></tr>`).join('')}
  </tbody></table></details>`;

const messageHtml = (r) => {
  const msg = teamMessage(r, lastSub);
  const mail = `mailto:?subject=${encodeURIComponent(`Entry check: ${(lastSub && lastSub.title) || 'your project'}`)}&body=${encodeURIComponent(msg)}`;
  return `<details class="msg"><summary>Message to send the team</summary>
  <textarea id="teamMsg" rows="9" readonly>${esc(msg)}</textarea>
  <div class="acts"><a class="btn" id="mailMsg" href="${esc(mail)}">Open in email</a><button type="button" class="ghost" id="copyMsg">Copy message</button></div></details>
  <div class="acts share"><button type="button" class="ghost" id="shareLink">Copy link to this result</button><span class="muted" id="shareNote">The result travels inside the link; nothing is stored on the server.</span></div>`;
};
const wireMessage = () => {
  const b = document.getElementById('copyMsg');
  if (b) b.onclick = async () => {
    await navigator.clipboard.writeText(document.getElementById('teamMsg').value).catch(() => {});
    b.textContent = 'Copied';
  };
  const s = document.getElementById('shareLink');
  if (s) s.onclick = async () => {
    const url = await shareLink();
    history.replaceState(null, '', url);
    await navigator.clipboard.writeText(url).catch(() => {});
    s.textContent = 'Link copied';
    document.getElementById('shareNote').textContent = `Link is ${url.length} characters; it is also in the address bar now.`;
  };
};

const factsList = (r) => `<ul class="facts">${r.facts.map((x) => `<li><span class="cite">${x.id}</span><span>${esc(x.text)}</span></li>`).join('')}</ul>`;

function renderEvidence(r, note) {
  lastReport = r;
  const why = r.note ? r.note : 'This server has no model key, so nothing is judged.';
  const problems = r.problems || [];
  const byId = new Map(r.facts.map((x) => [x.id, x.text]));
  out.innerHTML = `
    <p class="note">${note ? esc(note) : `Collected live at ${esc(when(r))}. ${esc(why)}`} Below is the evidence that was actually gathered.</p>
    <div class="head"><div><h2>${plural(r.facts.length, 'fact')} collected</h2>
      <p class="summary">${problems.length ? `${plural(problems.length, 'fact')} that code reads as a problem. A person decides what they mean for the rules.` : 'Code found no problem facts (private repo, dead link, missing link).'}</p></div></div>
    <div class="pills"><span class="pill unknown">AI verdicts: not run</span>${problems.length ? `<span class="pill flag">${problems.length} problem fact${problems.length === 1 ? '' : 's'}</span>` : ''}</div>
    ${problems.length ? `<div class="group"><h3>Problems found by code (${problems.length})</h3>${problems.map((id) => `<div class="item"><div><span class="cite">${esc(id)}</span></div><div>${esc(byId.get(id) || '')}</div></div>`).join('')}</div>` : ''}
    <div class="group"><h3>Evidence collected (${r.facts.length})</h3>${factsList(r)}</div>
    ${messageHtml(r)}
    ${traceHtml(r)}`;
  wireMessage();
}

function render(r, note) {
  if (r.mode === 'evidence-only') return renderEvidence(r, note);
  lastReport = r;
  note = note || r.note;
  const items = new Map(r.checklist.items.map((i) => [i.id, i]));
  const facts = new Map(r.facts.map((x) => [x.id, x.text]));
  const vs = r.review.verdicts;
  const n = (k) => vs.filter((x) => x.verdict === k).length;
  const total = vs.length || 1;
  const head = n('flag') ? `${plural(n('flag'), 'rule')} need a human look` : n('unknown') ? `No flags, ${n('unknown')} not checkable` : 'Every rule passes with evidence';
  const row = (x) => {
    const it = items.get(x.id) || {};
    return `<div class="item"><div><span class="pill ${x.verdict}">${x.verdict}</span></div><div>
      <div class="req"><span class="rid">${esc(x.id)}</span>${esc(it.requirement || '')}</div>
      <div class="quote">${esc(it.quote || '')}</div>
      <div class="why">${esc(x.reason)}</div>
      ${x.evidence.length ? `<div class="cites">${x.evidence.map((id) => `<span class="cite" title="${esc(facts.get(id) || '')}">${esc(id)}</span>`).join('')}</div>` : ''}
    </div></div>`;
  };
  const group = (k, title) => (n(k) ? `<div class="group"><h3>${title} (${n(k)})</h3>${vs.filter((x) => x.verdict === k).map(row).join('')}</div>` : '');
  const w = (k) => `${(100 * n(k)) / total}%`;
  out.innerHTML = `
    ${note ? `<p class="note">${esc(note)}</p>` : ''}
    <div class="head"><div><h2>${esc(head)}</h2><p class="summary">${esc(r.review.summary)}</p></div></div>
    <div class="bar" role="img" aria-label="${n('pass')} pass, ${n('flag')} flag, ${n('unknown')} unknown"><span class="p" style="width:${w('pass')}"></span><span class="f" style="width:${w('flag')}"></span><span class="u" style="width:${w('unknown')}"></span></div>
    <div class="pills"><span class="pill pass">${n('pass')} pass</span><span class="pill flag">${n('flag')} flag</span><span class="pill unknown">${n('unknown')} unknown</span></div>
    ${group('flag', 'Needs a human look')}
    ${group('unknown', 'Could not be checked')}
    ${group('pass', 'Passes with evidence')}
    <details><summary>Evidence collected (${r.facts.length})</summary>${factsList(r)}</details>
    ${messageHtml(r)}
    ${traceHtml(r)}`;
  wireMessage();
}

// Batch: many entries as CSV, one row each in a table.
document.getElementById('batchGo').onclick = async () => {
  const btn = document.getElementById('batchGo');
  btn.disabled = true;
  out.innerHTML = '<div class="empty"><h2>Checking every row</h2><p class="muted">Each row goes through the same evidence collectors, three at a time.</p></div>';
  try {
    const res = await fetch('/api/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rules: f.elements.rules.value, csv: f.elements.csv.value }),
    });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error || 'Batch failed');
    const v = (x) => (x === null ? '<span class="muted">not run</span>' : x);
    out.innerHTML = `
      ${r.mode === 'evidence-only' ? '<p class="note">Evidence collected live for every row. AI verdicts need a model key, so those columns say not run.</p>' : ''}
      <div class="head"><div><h2>${plural(r.rows.length, 'entry')} checked</h2>
      <p class="summary">${r.rows.filter((x) => x.problems.length || x.flag).length} need a human look.</p></div></div>
      <table class="batch-t"><thead><tr><th>#</th><th>Entry</th><th>Facts</th><th>Problems found by code</th><th>Pass</th><th>Flag</th><th>Unknown</th><th>Status</th></tr></thead><tbody>
      ${r.rows.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.title)}</td><td>${x.facts}</td><td>${x.error ? `<span class="err">${esc(x.error)}</span>` : x.problems.length ? `<ul>${x.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '<span class="muted">none</span>'}</td><td>${v(x.pass)}</td><td>${v(x.flag)}</td><td>${v(x.unknown)}</td><td>${esc(batchStatus(x))}</td></tr>`).join('')}
      </tbody></table>
      <p><button type="button" class="ghost" id="dlCsv">Download judging list (CSV)</button></p>`;
    document.getElementById('dlCsv').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([judgingCsv(r.rows)], { type: 'text/csv' }));
      a.download = 'judging-list.csv';
      a.click();
    };
  } catch (err) {
    out.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  } finally {
    btn.disabled = false;
  }
};
