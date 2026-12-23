// 逐门禁真实触发矩阵：真实插件钩子 + 真实 shell/临时 git 仓库；不在 canal 仓库写任何探针。
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'canal-gates-matrix-home.'))
process.env.DSH_HOME = HOME
const restoreCanalGate = protectCanalGate()   // 真实 canal 既是夹具又是用户项目：备份 .gate，结束时还原
import { CANAL, protectCanalGate } from './canal-gate-guard.mjs'
const mod = await import(new URL('../index.mjs', import.meta.url).href)
import { PRESETS, installCanalPresetInto } from './canal-preset.mjs'
import { PSTACK_RULES, PSTACK_INVARIANTS, PSTACK_TURN_GATE } from '../pstack-layer.mjs'
// canal 项目实际生效 = pstack 通用层 + canal 预设（同 id 预设覆盖）
const EFFECTIVE_RULES = [...new Map([...PSTACK_RULES, ...PRESETS.canal.rules].map((r) => [r.id, r])).values()]
const EFFECTIVE_INVS = [...new Map([...PSTACK_INVARIANTS, ...PRESETS.canal.invariants].map((r) => [r.id, r])).values()]
const temps = [HOME]
let pass = 0

const later = (dir) => { temps.push(dir); return dir }
const anchor = (dir) => `^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
const write = (root, path, content) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content) }
const agentAt = (cwd) => ({ session: { header: { cwd } }, steered: [], steer(m) { this.steered.push(m.content[0].text) } })
const rig = (config, cwd, { preReadPstack = true } = {}) => {
  const listeners = {}
  const ctx = {
    logger: () => ({ info() {}, warn() {}, debug() {} }),
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    on(event, fn) { (listeners[event] ??= []).push(fn); return () => {} },
  }
  // 与线上同路径：配置写进 <cwd>/.gate/config.json（cwd=CANAL 时会在真实仓库建 .gate，finally 统一删除）
  mkdirSync(join(cwd, '.gate'), { recursive: true })
  writeFileSync(join(cwd, '.gate', 'config.json'), JSON.stringify(config, null, 2) + '\n')
  mod.apply(ctx, mod.Config({}))
  const agent = agentAt(cwd)
  // 夹具项目装了 pstack：先替它满足 pstack-first 前置（本矩阵测的是各条规则本身）
  if (preReadPstack && (cwd === CANAL || existsSync(join(cwd, '.agents/skills/pstack/SKILL.md')))) listeners['tools/result']?.[0]?.({ name: 'read', args: { file_path: join(cwd, '.agents/skills/pstack/SKILL.md') }, agent }, { value: null })
  return {
    agent,
    pre: (name, args, next = async () => ({ kind: 'allow' })) => listeners['tools/pre-execute'][0]({ name, args, agent }, next),
    ok: (name, args) => listeners['tools/result'][0]({ name, args, agent }, { value: null }),
    stop: (turn = 1) => listeners['agent/turn-stopping'][0]({ agent, turn }),
  }
}
const assert = (condition, message) => { if (!condition) throw new Error(message) }
const baseRepo = () => {
  const root = later(mkdtempSync(join(tmpdir(), 'canal-gates-matrix-repo.')))
  write(root, 'go.mod', 'module github.com/mycalf/canal\n\ngo 1.27\n')
  write(root, 'main.go', 'package main\n')
  write(root, 'dev/tmpl/tmpl.go.tmpl', 'package main\n')
  write(root, 'sys/orm/a.go', 'package orm\n')
  write(root, 'sys/helper/h.go', 'package helper\n')
  write(root, 'sys/manifest/m.go', 'package manifest\n')
  write(root, 'sys/x.go', 'package sys\n')
  write(root, 'sys/x.go.md', '# x\n')
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: root })
  return root
}

try {
  // 每条预设工具门禁都用它自己的原始规则对象驱动真实 tools/pre-execute；next 被调用才算会执行。
  const ruleCases = {
    'orm-readonly': ['write', { file_path: `${CANAL}/sys/orm/probe.go`, content: 'package orm\n' }],
    'tmpl-keep-patch': ['apply_patch', { input: `*** Begin Patch\n*** Delete File: ${CANAL}/dev/tmpl/tmpl.go.tmpl\n*** End Patch` }],
    'tmpl-keep-rm': ['bash', { command: `rm -f ${CANAL}/dev/tmpl/tmpl.go.tmpl` }],
    'no-test-files': ['write', { file_path: `${CANAL}/sys/probe_test.go`, content: 'package sys\n' }],
    'no-raw-dml': ['edit', { file_path: `${CANAL}/sys/x.go`, old_string: 'x := helper.Now()', new_string: 'x := meta.Raw("now()")' }],
    'no-redundant-identity': ['write', { file_path: `${CANAL}/docs/design/probe.sql`, content: 'CREATE TABLE x (context_id bigint);\n' }],
    'pstack-first': ['write', { file_path: `${CANAL}/sys/probe.go`, content: 'package sys\n' }],
    'no-fixture-in-repo': ['write', { file_path: `${CANAL}/events/verify/probe.go`, content: 'package verify\n' }],
    'verify-before-commit': ['bash', { command: 'git commit -m probe' }],
    'commit-needs-consent': ['bash', { command: 'git add -A' }],
    'read-before-patch': ['apply_patch', { input: `*** Begin Patch\n*** Update File: ${CANAL}/README.md\n@@\n-a\n+b\n*** End Patch` }],
  }
  const expectedRules = EFFECTIVE_RULES.map((r) => r.id)
  assert(JSON.stringify(Object.keys(ruleCases).sort()) === JSON.stringify([...expectedRules].sort()), '工具门禁矩阵与 presets.mjs 不一致')
  for (const rule of EFFECTIVE_RULES) {
    const [name, args] = ruleCases[rule.id]
    // pstack-first 本身要测「没读时拦」：这条关掉预读；其余规则测自身，先替它读 pstack 与目标文件
    const t = rig({ preset: 'none', rules: [rule], turnGate: { enabled: false } }, CANAL, { preReadPstack: rule.id !== 'pstack-first' })
    // pstack 通用层的 read-before-pstack 会先拦已存在的目标文件：矩阵测的是规则本身，先替它读目标（新建文件豁免）
    const tgt = name === 'apply_patch' ? (/: (.+)$/m.exec(args.input)?.[1] ?? '') : (args.file_path ?? '')
    // read-before-patch 本身要测「没读时拦」：这条不替它读目标
    if (rule.id !== 'read-before-patch' && tgt && existsSync(tgt)) t.ok('read', { file_path: tgt })
    let executed = false
    const raw = await t.pre(name, args, async () => { executed = true; return { kind: 'allow' } })
    assert(raw.kind === rule.action && raw.reason.includes(`[canal-gates:${rule.id}]`), `${rule.id} 未按预期触发：${raw.kind} ${raw.reason ?? ''}`)
    assert(executed === false, `${rule.id} 的 next 不应执行`)
    const safe = await t.pre('read', { file_path: '/tmp/canal-gates-safe.md' })
    assert(safe.kind === 'allow', `${rule.id} 误伤安全 read`)
    pass++
    console.log(`PASS rule ${rule.id} → ${raw.kind}；安全 read → allow；执行前返回`)
  }

  const invCases = {
    'inv-orm-untouched': {
      violate(root) { appendFileSync(join(root, 'sys/orm/a.go'), 'var Touched = 1\n') },
      repair(root) { write(root, 'sys/orm/a.go', 'package orm\n') },
    },
    'inv-tmpl-exists': {
      violate(root) { rmSync(join(root, 'dev/tmpl/tmpl.go.tmpl')) },
      repair(root) { write(root, 'dev/tmpl/tmpl.go.tmpl', 'package main\n') },
    },
    'inv-no-test-files': {
      violate(root) { write(root, 'sys/z_test.go', 'package sys\n') },
      repair(root) { rmSync(join(root, 'sys/z_test.go')) },
    },
    'inv-no-redundant-identity': {
      violate(root) { write(root, 'sys/core/flow/y.go', 'package flow\n\ntype Inst struct{ ParentID int64 }\n') },
      repair(root) { rmSync(join(root, 'sys/core/flow'), { recursive: true, force: true }) },
    },
    'inv-go-md-twin': {
      violate(root) { write(root, 'sys/y.go', 'package sys\n') },
      repair(root) { write(root, 'sys/y.go.md', '# y\n') },
    },
    'inv-gocache-clean': {
      command: 'GOCACHE=/tmp/canal-go.matrix go version',
      violate() { mkdirSync('/tmp/canal-go.matrix', { recursive: true }) },
      repair() { rmSync('/tmp/canal-go.matrix', { recursive: true, force: true }) },
    },
    'inv-import-boundary': {
      violate(root) { write(root, 'sys/helper/h3.go', 'package helper\n\nimport "github.com/mycalf/canal/sys/manifest"\n') },
      repair(root) { rmSync(join(root, 'sys/helper/h3.go')) },
    },
    'inv-repo-layout': {
      violate(root) { write(root, 'Makefile', 'all:\n') },
      repair(root) { rmSync(join(root, 'Makefile')) },
    },
    'inv-no-ddl-in-go': {
      violate(root) { write(root, 'sys/ddl.go', 'package sys\n\nvar _ = "CREATE TABLE forbidden (id int)"\n') },
      repair(root) { rmSync(join(root, 'sys/ddl.go')) },
    },
    'inv-no-raw-dml': {
      violate(root) { write(root, 'sys/raw.go', 'package sys\n\nimport "github.com/mycalf/canal/sys/orm/expr"\n\nvar _ = expr.Raw("now()")\n') },
      repair(root) { rmSync(join(root, 'sys/raw.go')) },
    },
  }
  const expectedInvs = EFFECTIVE_INVS.map((inv) => inv.id)
  assert(JSON.stringify(Object.keys(invCases).sort()) === JSON.stringify([...expectedInvs].sort()), '回合末门禁矩阵与 presets.mjs 不一致')
  for (const original of EFFECTIVE_INVS) {   // 通用层 3 条 + canal 预设 7 条：每条都要在真实 turn-stopping 中触发
    const root = baseRepo()
    // 预设里的 {{preset}} 指向预设目录：预设是项目自带的，临时仓库装一份，占位符展开到它
    installCanalPresetInto(root)
    const inv = { ...original, cwdPattern: anchor(root), run: String(original.run).split('{{preset}}').join(join(root, '.gate/presets/canal') + '/') }
    const t = rig({ preset: 'none', invariants: [inv], turnGate: { ...PSTACK_TURN_GATE, enabled: true } }, root)
    const command = invCases[inv.id].command ?? 'ls'
    await t.pre('bash', { command }); t.ok('bash', { command })
    invCases[inv.id].violate(root)
    await t.stop(1)
    assert(t.agent.steered.length === 1 && t.agent.steered[0].includes(inv.id), `${inv.id} 未在真实 turn-stopping 中点名：${t.agent.steered.join('\n')}`)
    invCases[inv.id].repair(root)
    await t.stop(1)
    assert(t.agent.steered.length === 1, `${inv.id} 修复后仍续步`)
    pass++
    console.log(`PASS ${inv.id} → 真实 shell/turn-stopping 触发；修复后不续步`)
  }

  // 回合门禁：真实修改 + vet/echo 不算 + 真正 go run 进程成功后才停续。
  {
    const root = baseRepo()
    const t = rig({ preset: 'none', turnGate: { ...PSTACK_TURN_GATE, maxSteersPerTurn: 5 } }, root)   // 回合门禁参数现在来自 pstack 通用层
    appendFileSync(join(root, 'sys/x.go'), '// matrix\n'); appendFileSync(join(root, 'sys/x.go.md'), 'matrix\n')
    t.ok('write', { file_path: join(root, 'sys/x.go') })
    await t.stop(1)
    assert(t.agent.steered.length === 1, 'Go 修改未触发回合门禁')
    t.ok('bash', { command: 'go vet ./...' }); await t.stop(1)
    assert(t.agent.steered.length === 2, 'go vet 被误当验收')
    t.ok('bash', { command: 'echo "go run /tmp/probe.go"' }); await t.stop(1)
    assert(t.agent.steered.length === 3, 'echo go run 被误当验收')
    const probeDir = later(mkdtempSync(join(tmpdir(), 'canal-gates-go-probe.')))
    const cache = later(mkdtempSync(join(tmpdir(), 'canal-go.matrix-run.')))
    write(probeDir, 'main.go', 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("canal-gates-go-run-ok") }\n')
    const command = `cd ${probeDir} && GOCACHE=${cache} GOFLAGS=-p=1 ~/sdk/go/bin/go run main.go`
    const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
    assert(output.includes('canal-gates-go-run-ok'), `真实 go run 输出不正确：${output}`)
    // 真实验证后清掉本轮 GOCACHE（pstack §5：跑完删除；否则 pstack 通用层 inv-gocache-clean 会续步）
    rmSync(cache, { recursive: true, force: true })
    t.ok('bash', { command }); await t.stop(1)
    const sj = t.agent.steered.at(-1) ?? ''
    assert(t.agent.steered.length === 3, `真实 go run 后仍续步：${sj.split('\n')[1] ?? ''}`)
    pass++
    console.log(`PASS turn-gate → 未验证/vet/echo 均续步；真实 go run 输出 ${output.trim()} 后不续步`)
  }

  const audit = readFileSync(join(HOME, 'canal-gates.log'), 'utf8')
  for (const id of [...expectedRules, ...expectedInvs]) assert(audit.includes(id), `审计日志缺 ${id}`)
  console.log(`\n${pass} PASS / 0 FAIL（11 条工具门禁 + 10 条回合末门禁 + 回合门禁；审计 id 齐全）`)
} catch (error) {
  console.error(`FAIL ${error?.stack ?? error}`)
  process.exitCode = 1
} finally {
  rmSync('/tmp/canal-go.matrix', { recursive: true, force: true })
  for (const dir of temps.reverse()) if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  restoreCanalGate()
}
