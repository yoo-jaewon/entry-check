#!/usr/bin/env bash
# Breaks each guardrail on purpose and checks that the tests turn red, then restores the file.
# Run: bash scripts/mutation-check.sh   (a mutation that still passes is printed as SURVIVED)
set -u
F=src/pipeline.ts
cp "$F" "$F.bak"
run() {
  name="$1"; from="$2"; to="$3"
  grep -qF -- "$from" "$F" || { echo "MISSING  $name"; return; }
  python3 - "$F" "$from" "$to" <<'PY'
import sys; p,a,b=sys.argv[1:]; s=open(p).read(); open(p,'w').write(s.replace(a,b,1))
PY
  if npm test --silent >/dev/null 2>&1; then echo "SURVIVED $name"; else echo "KILLED   $name"; fi
  cp "$F.bak" "$F"
}
run "pass/flag without evidence stays as is" "if (v.verdict !== 'unknown' && real.length === 0) {" "if (false) {"
run "invented evidence ids are kept"          "const real = v.evidence.filter((e) => factIds.has(e));" "const real = v.evidence;"
run "missing verdicts are not filled in"      "byId.set(id, { id, verdict: 'unknown', reason: 'Not reviewed.', evidence: [] });" ""
run "follow-up round never runs"              "if (asks.length && unknowns) {" "if (false) {"
mv "$F.bak" "$F"
