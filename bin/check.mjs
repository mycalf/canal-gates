#!/usr/bin/env node
// canal-gates check —— 在 agent 之外跑项目的回合末不变式（CI 兜底）。
// 读 <项目根>/.gate/config.json：预设不变式 + pstack 通用层 + 自定义，去掉 disableRules，展开 {{project}}/{{preset}}，
// 在项目根执行每条的 run；有输出即违规。退出码：0 全过 / 1 有违规 / 2 用法或配置错误。
// 与引擎同一套语义（三层合并、占位符展开、静音规则），只是独立进程、直接 import 预设（不需要预热）。
import { existsSync, readFileSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { PSTACK_MARKER, PSTACK_INVARIANTS } from '../pstack-layer.mjs'

const usage = `用法：canal-gates check [项目根]
  在 agent 之外跑项目的回合末不变式（CI 兜底）。缺省项目根 = 当前目录。
  退出码：0 全过 / 1 有违规 / 2 配置或用法错误。
选项：
  --json     输出 JSON（CI 可解析）：{ ok, project, results:[{id, ok, lines, reason}] }
  --list     只列出会检查哪些不变式，不执行`

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const project = args.find((a) => !a.startsWith('--')) ? args.find((a) => !a.startsWith('--')) : process.cwd()
if (flags.has('--help') || flags.has('-h')) { console.log(usage); process.exit(0) }
const json = flags.has('--json')
const fail = (msg) => { if (json) console.log(JSON.stringify({ ok: false, error: msg })); else console.error(msg); process.exit(2) }

const gateDir = (() => {
  let d = project
  while (true) {
    if (existsSync(join(d, '.gate', 'config.json'))) return join(d, '.gate')
    const parent = dirname(d); if (parent === d) return null; d = parent
  }
})()
if (!gateDir) fail(`找不到 .gate/config.json（从 ${project} 向上找）。先让 canal-gates 在这个项目里初始化，或手写一份。`)
const root = dirname(gateDir)
let cfg
try { cfg = JSON.parse(readFileSync(join(gateDir, 'config.json'), 'utf8')) } catch (e) { fail(`读配置失败：${e.message}`) }
if (cfg.pstack === false) { /* 项目显式拒绝 pstack：通用层不参与 */ }
const disabled = new Set(Array.isArray(cfg.disableRules) ? cfg.disableRules : [])
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const expandProject = (obj) => JSON.parse(JSON.stringify(obj, (_k, v) => (typeof v === 'string' ? v.split('{{project}}').join(escapeRe(root)) : v)))

// 三层：pstack 通用层 ← 预设 ← 用户（同 id 后者覆盖），与引擎 derive 一致
const layers = []
if (cfg.pstack !== false && existsSync(join(root, PSTACK_MARKER))) layers.push(...PSTACK_INVARIANTS.map(expandProject))
let presetDir = ''
if (typeof cfg.preset === 'string' && cfg.preset !== 'none') {
  presetDir = join(gateDir, 'presets', cfg.preset)
  const entry = join(presetDir, 'preset.mjs')
  if (!existsSync(entry)) fail(`配置引用了预设 ${cfg.preset}，但 ${entry} 不存在。用 /gates preset add ${cfg.preset} 安装，或在面板里换预设。`)
  const mod = (await import(`file://${entry}?cli=${statSync(entry).mtimeMs}`)).default
  const expandPreset = (obj) => JSON.parse(JSON.stringify(expandProject(obj), (_k, v) => (typeof v === 'string' ? v.split('{{preset}}').join(presetDir + '/') : v)))
  layers.push(...(mod.invariants ?? []).map(expandPreset))
}
layers.push(...(Array.isArray(cfg.invariants) ? cfg.invariants : []).map(expandProject))
const byId = [...new Map(layers.filter((i) => i && i.id).map((i) => [i.id, i])).values()]
const list = byId.filter((i) => i.enabled !== false && !disabled.has(i.id))

if (flags.has('--list')) {
  if (json) console.log(JSON.stringify({ ok: true, project: root, ids: list.map((i) => i.id) }, null, 2))
  else { console.log(`${root}：${list.length} 条不变式`); for (const i of list) console.log(`- ${i.id}${i.compare === 'absolute' ? ' [绝对]' : ''}：${i.reason}`) }
  process.exit(0)
}

const results = []
for (const inv of list) {
  let out = ''
  try { out = execFileSync('/bin/sh', ['-c', inv.run], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  catch (e) { out = (e.stdout ?? '') + (e.status !== undefined && e.status > 1 ? '' : ''); if (!out && e.stderr && e.status > 1) out = `(命令退出码 ${e.status}) ${(e.stderr ?? '').toString().trim()}` }
  const lines = out.split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean)
  results.push({ id: inv.id, ok: lines.length === 0, lines, reason: inv.reason })
}
const bad = results.filter((r) => !r.ok)
if (json) console.log(JSON.stringify({ ok: bad.length === 0, project: root, results }, null, 2))
else {
  for (const r of results) {
    if (r.ok) { console.log(`✅ ${r.id}`); continue }
    console.log(`❌ ${r.id}：${r.reason}（${r.lines.length} 处）`)
    for (const l of r.lines.slice(0, 5)) console.log(`     ${l}`)
    if (r.lines.length > 5) console.log(`     … 还有 ${r.lines.length - 5} 处`)
  }
  console.log(bad.length ? `\n${bad.length}/${results.length} 条不变式未通过` : `\n全部 ${results.length} 条不变式通过`)
}
process.exit(bad.length ? 1 : 0)
