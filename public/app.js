const f = document.getElementById('f');
const out = document.getElementById('out');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

document.getElementById('sample').onclick = async () => {
  const s = await (await fetch('sample.json')).json();
  for (const [k, v] of Object.entries(s)) if (f.elements[k]) f.elements[k].value = v;
};

f.onsubmit = async (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f));
  const go = document.getElementById('go');
  go.disabled = true;
  out.innerHTML = '<p class="muted">Rules agent and evidence collectors are running, then the reviewer agent. This takes about a minute.</p>';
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
    out.innerHTML = `<p class="flag chip">error</p> <p>${esc(err.message)}</p>`;
  } finally {
    go.disabled = false;
  }
};

function render(r) {
  const items = new Map(r.checklist.items.map((i) => [i.id, i]));
  const n = (k) => r.review.verdicts.filter((x) => x.verdict === k).length;
  out.innerHTML = `
    <p class="summary">${esc(r.review.summary)}</p>
    <div class="counts"><span class="chip pass">${n('pass')} pass</span><span class="chip flag">${n('flag')} flag</span><span class="chip unknown">${n('unknown')} unknown</span></div>
    <table><thead><tr><th>Requirement</th><th>Verdict</th><th>Why</th></tr></thead><tbody>
    ${r.review.verdicts.map((x) => {
      const it = items.get(x.id) || {};
      return `<tr><td><b>${esc(x.id)}</b> ${esc(it.requirement || '')}<div class="quote">"${esc(it.quote || '')}"</div></td>
        <td><span class="chip ${x.verdict}">${x.verdict}</span></td>
        <td>${esc(x.reason)}<div class="ev">${x.evidence.map(esc).join(' ')}</div></td></tr>`;
    }).join('')}
    </tbody></table>
    <details open><summary>Evidence collected</summary><ul class="facts">${r.facts.map((x) => `<li><span class="ev">${x.id}</span> ${esc(x.text)}</li>`).join('')}</ul></details>
    ${r.guardrailNotes.length ? `<details><summary>Guardrail corrections (${r.guardrailNotes.length})</summary><ul class="facts">${r.guardrailNotes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    <p class="muted">Rules agent ${r.timings.rulesAgent} ms, evidence ${r.timings.evidence} ms, reviewer agent ${r.timings.reviewerAgent} ms.</p>`;
}
