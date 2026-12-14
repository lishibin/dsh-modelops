export const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const pct = (v) => (v * 100).toFixed(1) + '%'
const color = { publishable: 'positive', retain: 'neutral', insufficient: 'pending' }

export function html(r, v) {
  const max = Math.max(...Object.values(r.stats).map((x) => x.costPerSuccess ?? 0))
  const a = r.audit
  const cards = [
    ['静态对照', v.preferred, '满足约束的最低成本方案'],
    ['动态节省率', v.main?.delta ?? '—', '区间 ' + (v.main?.range ?? '未确认')],
    ['费用覆盖', a.billed + ' / ' + a.allocated, '全量实验分配，包含校准集'],
  ]
  const document =
    `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${esc(r.project)} · DSH ModelOps</title>
${reportStyles}</head><body>
<header><nav><strong class="brand"><span class="symbol" aria-hidden="true"><i></i><i></i><i></i></span>DSH ModelOps</strong><span>${esc(v.status)} · 只读报告</span></nav></header>
<main><section class="hero"><div class="label">${esc(r.experimentId)} / ${esc(r.version.slice(0, 10))}</div>
<div class="flex"><h1>${esc(r.project)} 模型性价比报告</h1><span class="pill ${color[r.gate.verdict]}">${v.heading}</span></div>
<p>${esc(v.explain)}</p><small>${esc(v.notice)}</small></section>
<div class="metrics">${cards.map(([k, value, hint]) => `<div><small>${k}</small><strong class="num">${esc(value)}</strong><small>${esc(hint)}</small></div>`).join('')}</div>
<section class="panel"><h2>留出集策略对比</h2><div class="scroll"><table><thead><tr><th>方案</th><th>通过数 / 分配数</th><th>加权通过率</th><th>每成功任务成本</th><th>P95</th><th>质量与延迟</th></tr></thead>
<tbody>${v.rows
      .map(
        (
          row,
        ) => `<tr class="${row.key === r.gate.bestStatic ? 'focused' : ''}"><td>${row.label}</td><td>${row.ok} / ${row.n}</td><td>${row.pass}</td>
<td class="cost">${row.cost}${row.cost === '—' ? '' : `<span class="track"><span style="width:${max ? pct(r.stats[row.key].costPerSuccess / max) : '0%'}"></span></span>`}</td>
<td>${row.latency}</td><td class="${row.state === '达标' ? 'ok' : 'bad'}">${row.state}</td></tr>`,
      )
      .join('')}</tbody></table></div>
<aside>通过率至少 ${pct(r.gates.minPass)}，P95 不超过 ${r.gates.maxP95Ms} ms，节省率下界至少 ${pct(r.gates.minSavings)}。${esc(v.footer)}</aside></section>
<section class="panel"><h2>按任务核对固定分流</h2><div class="scroll"><table><thead><tr><th>任务</th><th>独立组</th><th>候选</th><th>固定通过</th><th>轻档通过率</th><th>强档通过率</th><th>动态通过率</th></tr></thead>
<tbody>${v.tasks.map((t) => `<tr><td>${esc(t.name)}${t.critical ? ' · 关键' : ''}</td><td>${t.groups}</td><td>${t.fixed}</td><td>${t.ok} / ${t.n}</td><td>${t.cheap}</td><td>${t.reference}</td><td>${t.adaptive}</td></tr>`).join('')}</tbody></table></div>
<small>根据两条路线的配对记录做离线回放。普通会话不会被加入实验。未知类别回退测试共 ${r.unknown.count} 项。</small></section>
<details open><summary>节省率与不确定性</summary><div class="scroll"><table><thead><tr><th>静态对照</th><th>动态节省率</th><th>节省区间</th><th>对照通过率区间</th></tr></thead><tbody>
${v.rows
  .slice(0, 3)
  .map(
    (x) =>
      `<tr><td>${x.label}</td><td class="delta">${x.delta}</td><td>${x.range}</td><td>${x.passRange}</td></tr>`,
  )
  .join('')}</tbody></table></div>
<small>${r.ci ? `按原始需求组配对重采样 ${r.ci.resamples} 次，联合置信度 ${pct(r.ci.confidence)}。` : '当前证据不足。'}横线表示无法比较。</small></details>
<details ${v.gaps.length ? 'open' : ''}><summary>核对证据与复测</summary><p>${v.gaps.length ? esc(v.gaps.join(' · ')) : '未发现账本缺口。'}</p>
<p class="small">验收器 ${esc(r.package.verifierVersion)} · 报价 ${esc(r.package.pricingVersion)} · 有效期至 ${esc(r.expiresAt)}</p>
<p>在实验目录中运行 <code>dsh-modelops report .${r.change === 'same' ? '' : ' --current CURRENT_DESIGN.json'}</code> 复算。</p>
<a href="findings.json">核对异常</a>　<a href="policy.diff">配置差异</a>　<a href="policy.json">策略草案</a>　<a href="report.json">完整指标</a>　<a href="report.md">Markdown</a></details>
<footer>清单 ${esc(r.manifestId)}<br>状态 ${r.package.state} · 报告不写入 DSH 配置。</footer>
</main></body></html>` + '\n'
  return responsiveTables(document)
}

export const reportStyles = `<style>
*{box-sizing:border-box}body{margin:0;color:#122d33;background:#f4f6f6;font:15px/1.65 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main,nav{max-width:1120px;padding:0 28px;margin:auto}header{background:#112c32;color:white}nav,.flex{display:flex;gap:14px;align-items:center;justify-content:space-between}nav{height:64px}nav span{color:#afcec9;font-size:13px}.brand{letter-spacing:.3px;display:flex;align-items:center;gap:10px}.symbol{display:flex;align-items:end;gap:3px;transform:skewX(-14deg)}i{width:5px;display:inline-block;background:#7be1c8}i:first-child{height:11px}i:nth-child(2){height:21px}i:last-child{height:16px}
h1{font-size:clamp(23px,4vw,33px);line-height:1.3;letter-spacing:-.8px;margin:8px 0 12px;overflow-wrap:anywhere}h2,summary{font-weight:650;font-size:18px;margin:0 0 14px}p{margin:0 0 8px}small,footer,th,.small{font-size:13px;color:#4d656e}small{display:block}strong{font-weight:650}.hero{padding:32px 0 23px}.pill,badge{display:inline-block;border-radius:5px;padding:5px 11px;font-size:14px;font-weight:650;white-space:nowrap}.positive{background:#cbf1e5;color:#006044}.neutral{background:#dbe9f9;color:#164575}.pending{background:#ffedc9;color:#774408}
.panel,details,.metrics{background:white;border:1px solid #dbe4e4;border-radius:13px;margin:0 0 18px;overflow:hidden}.panel,details{padding:21px 24px}.metrics{display:grid;grid-template-columns:repeat(3,1fr)}.metrics>div{padding:18px 24px;min-width:0}.metrics>div+div{border-left:1px solid #e2e8e8}.num{font-size:24px;letter-spacing:-.5px;display:block;margin:3px 0}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;text-align:right;font-size:14px;white-space:nowrap}th{font-weight:500;background:#f2f6f6}td,th{padding:12px 13px}td{border-bottom:1px solid #e3eaea}tr:last-child td{border:0}td:first-child,th:first-child{text-align:left}.focused{background:#effaf7}.cost{min-width:148px}.track{width:100%;height:5px;background:#dbe6e5;border-radius:9px;display:block;margin-top:6px}.track span{display:block;height:100%;border-radius:inherit;background:#608087}.focused .track span{background:#007961}.focused td:first-child{color:#006d58;font-weight:700}
.delta{font-weight:650}.bad{color:#9b4520}.ok{color:#006a55}aside{padding:10px 14px 10px 15px;border-left:3px solid #247f74;margin:15px 0 0;background:#eef6f5;font-size:14px}summary{cursor:pointer;margin:0}summary+*{margin-top:16px}a{color:#006554;text-decoration:underline;text-underline-offset:3px}footer{padding:5px 0 38px;overflow-wrap:anywhere}.label{font-size:12px;letter-spacing:1px;font-weight:600;color:#537077}code{overflow-wrap:anywhere}
@media(max-width:680px){main,nav{padding:0 14px}nav span{font-size:11px}.hero{padding:22px 0 14px}.hero .flex{align-items:flex-start;flex-wrap:wrap;gap:0}.hero p{margin-top:10px}.panel,details{padding:15px 13px}.metrics{display:block}.metrics>div{padding:11px 14px}.metrics>div+div{border-left:0;border-top:1px solid #e2e8e8}.num{font-size:21px;float:right;margin:-20px 0 0}td,th{padding:10px}.pill{font-size:13px}}
@media print{body{background:white;font-size:11pt}.scroll{overflow:visible}main{padding:0}header{color:#122d33;background:white}.panel,.metrics,details{break-inside:avoid}td,th{padding:5px;font-size:9pt}.cost{min-width:80px}a{display:none}nav span{color:#122d33}}
@media screen and (max-width:740px){
  .scroll{overflow:visible}table,tbody,tr{display:block;width:100%}thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px 12px;padding:13px 10px;border-top:1px solid #dbe4e4}
  td,th{white-space:normal;overflow-wrap:anywhere;text-align:left;padding:0;border:none}
  td:first-child{grid-column:1/-1;font-weight:650;font-size:15px}.cost{min-width:0}.track{margin:3px 0 2px}
  td:not(:first-child)::before{display:block;content:attr(data-label);font-size:12px;font-weight:400;color:#4d656e}
  .num{font-size:19px;max-width:55%;text-align:right;overflow-wrap:anywhere}.metrics>div{display:flow-root}
}
</style>`

export function responsiveTables(document) {
  // Reuse the header text as mobile field labels, with no client-side script.
  return document.replace(/<table\b[^>]*>[\s\S]*?<\/table>/g, (table) => {
    const headers = [...table.matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1])
    let index = 0
    return table.replace(
      /<td(?=[ >])/g,
      () => '<td data-label="' + headers[index++ % headers.length] + '"',
    )
  })
}
