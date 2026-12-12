import { fixture } from '../src/demo.mjs'
import { analyze } from '../src/analyze.mjs'
import { importRun } from '../src/importer.mjs'
import { fingerprint } from '../src/util.mjs'
import { plan, KEY } from '../src/plan.mjs'

export function build(scenario = 'publishable', n = 6) {
  const f = fixture(scenario, n)
  return { m: f.manifest, ...f.exports }
}
export function refresh(s) {
  s.m = plan(s.m.design)
  const index = new Map(s.m.allocations.map((a) => [KEY(a.caseId, a.trial, a.arm), a.runId]))
  for (const k of ['light', 'strong']) {
    const { run, proof } = s[k]
    proof.manifestId = s.m.manifestId
    proof.runDigest = fingerprint(run)
    for (const t of proof.trials) t.runId = index.get(KEY(t.caseId, t.trial, k))
  }
  return s
}
export function inputs(s) {
  return ['light', 'strong'].map((k) => importRun(s.m, k, s[k].run, s[k].proof))
}
export function report(s, options) {
  return analyze(s.m, inputs(s), options)
}
