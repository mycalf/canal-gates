// 回放：把历史会话里真实的工具调用按时间顺序喂给当前 canal-gates 的 tools/pre-execute，统计"当年会在哪一步被拦"。
// 只读；不执行任何历史命令；turnGate 关掉以聚焦工具门禁规则。
import { readFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// 回放绝不写真实审计日志：DSH 在 shell 里预置了 $DSH_HOME（指向真实 ~/.dsh），必须无条件换成临时目录，并关掉 log
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'canal-gates-replay-home.'))
const REPLAY_HOME = process.env.DSH_HOME
const mod = await import(new URL('../index.mjs', import.meta.url).href)
const rows = readFileSync(process.argv[2] ?? '/tmp/canal-gates-corpus.jsonl', 'utf8').trim().split('\n').map((l) => { const r = JSON.parse(l); try { r.a = typeof r.a === 'string' ? JSON.parse(r.a) : r.a } catch { r.a = { _unparsed: true } } return r }).filter((r) => !r.a?._unparsed)
const disabled = (process.env.DISABLE ?? '').split(',').filter(Boolean)
const sessions = new Map()
for (const r of rows) { if (!sessions.has(r.s)) sessions.set(r.s, []); sessions.get(r.s).push(r) }

const fmt = (t) => new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const brief = (n, a) => {
  if (n === 'bash') return String(a.command ?? '').replace(/\s+/g, ' ').slice(0, 110)
  if (n === 'apply_patch') return [...String(a.input ?? a.patch ?? '').matchAll(/^\*\*\* (?:Update|Add|Delete|Move to) File: (.+)$/gm)].map((m) => m[1].replace('/Users/code/Desktop/Project/canal/', '')).slice(0, 3).join(', ')
  return String(a.file_path ?? a.path ?? JSON.stringify(a)).replace('/Users/code/Desktop/Project/canal/', '').slice(0, 110)
}
const byRule = new Map()
const firstPstack = new Map()
let total = 0, denied = 0
for (const [sid, calls] of sessions) {
  const cwd = calls[0].cwd
  const L = {}
  const ctx = { logger: () => ({ info() {}, warn() {}, debug() {} }), effect(f) { const d = f(); return typeof d === 'function' ? d : () => {} }, on(e, f) { (L[e] ??= []).push(f); return () => {} }, inject(d, cb) { cb({ effect: ctx.effect }) } }
  const agent = { session: { header: { cwd } }, steered: [], steer() {} }
  mod.apply(ctx, mod.Config({ turnGate: { enabled: false }, log: false, disableRules: disabled }))
  const pre = L['tools/pre-execute'][0], ok = L['tools/result'][0]
  for (const c of calls) {
    total++
    const r = await pre({ name: c.n, args: c.a, agent }, async () => ({ kind: 'allow' }))
    ok({ name: c.n, args: c.a, agent }, { value: null })
    if (r.kind === 'allow') continue
    denied++
    const rule = (/\[canal-gates:([^\]]+)\]/.exec(r.reason ?? '') ?? [])[1] ?? 'other'
    const ex = { sid, t: c.t, tool: c.n, brief: brief(c.n, c.a), kind: r.kind }
    if (!byRule.has(rule)) byRule.set(rule, [])
    byRule.get(rule).push(ex)
    if (rule === 'pstack-first' && !firstPstack.has(sid)) firstPstack.set(sid, ex)
  }
}
console.log(`sessions=${sessions.size} calls=${total} would-have-been-denied=${denied}\n`)
const FOCUS = ['no-redundant-identity', 'no-fixture-in-repo', 'no-test-files', 'orm-readonly', 'no-raw-dml', 'pstack-first', 'tmpl-keep-patch', 'tmpl-keep-rm', 'verify-before-commit', 'commit-needs-consent', 'read-before-patch']
for (const rule of FOCUS) {
  const ex = byRule.get(rule) ?? []
  if (!ex.length) { console.log(`## ${rule}: 0`); continue }
  console.log(`## ${rule}: ${ex.length} 次（${new Set(ex.map((e) => e.sid)).size} 个会话）`)
  for (const e of ex.slice(0, 4)) console.log(`   ${fmt(e.t)}  ${e.tool.padEnd(11)} ${e.brief}`)
  if (ex.length > 4) console.log(`   … 最后一次 ${fmt(ex.at(-1).t)}  ${ex.at(-1).tool} ${ex.at(-1).brief}`)
}
console.log('\n## pstack-first：每个会话第一次"没读 pstack 就改 Go/SQL"的时刻（12-20 起，按时间）')
for (const [sid, e] of [...firstPstack].sort((a, b) => a[1].t - b[1].t).slice(0, 14)) console.log(`   ${fmt(e.t)}  ${sid.padEnd(17)} ${e.tool.padEnd(11)} ${e.brief}`)
