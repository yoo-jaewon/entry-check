const f = document.getElementById('f');
const out = document.getElementById('out');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

document.getElementById('sample').onclick = async () => {
  const s = await (await fetch('sample.json')).json();
  for (const [k, v] of Object.entries(s)) if (f.elements[k]) f.elements[k].value = v;
};

const fill = (sub, rules) => {
  f.elements.rules.value = rules;
  for (const k of ['title', 'description', 'repoUrl', 'videoUrl', 'demoUrl']) f.elements[k].value = sub[k] || '';
};
for (const b of document.querySelectorAll('button.ex')) {
  b.onclick = async () => {
    const r = await (await fetch(b.dataset.ex)).json();
    fill(r.input.submission, r.input.rules);
    render(r, `Saved report from a real run on ${r.savedAt}.`);
  };
}
fetch('/api/config').then((r) => r.json()).then((c) => {
  if (!c.live) document.getElementById('notice').innerHTML = '<p class="note">Live checks are paused on this deployment. The saved reports below came from real runs of the same agents.</p>';
}).catch(() => {});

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

function render(r, note) {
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
    <details><summary>Evidence collected (${r.facts.length})</summary><ul class="facts">${r.facts.map((x) => `<li><span class="cite">${x.id}</span><span>${esc(x.text)}</span></li>`).join('')}</ul></details>
    ${r.guardrailNotes.length ? `<details><summary>Guardrail corrections (${r.guardrailNotes.length})</summary><ul class="facts">${r.guardrailNotes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    <p class="muted foot">Rules agent ${r.timings.rulesAgent} ms · evidence ${r.timings.evidence} ms · reviewer agent ${r.timings.reviewerAgent} ms</p>`;
}
