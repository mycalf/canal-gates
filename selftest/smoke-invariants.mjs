// canal-gates 烟囱测试（第二批）：addedPattern 精确匹配、pstack-first、no-fixture-in-repo、回合末不变式
// 用假 ctx 驱动真实引擎；不变式在临时 git 夹具仓库和真实 canal 仓库上跑真实 shell。不碰 canal 仓库文件。
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'canal-gates-smoke-home.'))   // 调用方应显式给临时目录；DSH 预置的 $DSH_HOME 指向真实 ~/.dsh
const restoreCanalGate = protectCanalGate()   // 真实 canal 既是夹具又是用户项目：备份 .gate，结束时还原
process.on('exit', () => {
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
  restoreCanalGate()
})
import { CANAL, protectCanalGate } from './canal-gate-guard.mjs'
const mod = await import(new URL('../index.mjs', import.meta.url).href)
import { PRESETS, installCanalPresetInto, prewarmPreset } from './canal-preset.mjs'

function makeCtx() {
  const L = {}
  const ctx = {
    logger: () => ({ info() {}, warn() {}, debug() {} }),
    effect(f) { const d = f(); return typeof d === 'function' ? d : () => {} },
    on(e, f) { (L[e] ??= []).push(f); return () => {} },
    inject(deps, cb) { cb({ effect: ctx.effect, commands: { register(c) { L.__command = c; return () => {} } } }) },
  }
  return { ctx, L }
}
const mkAgent = (cwd) => ({ session: { header: { cwd } }, steered: [], steer(m) { this.steered.push(m.content[0].text) } })
const anchor = (dir) => `^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
/** 和线上同一条路径：把配置写进 <cwd>/.gate/config.json，引擎按会话 cwd 找到它（不走 profile、不开后门） */
const projectApply = async (ctx, cfg, cwd) => {
  mkdirSync(join(cwd, '.gate'), { recursive: true })
  writeFileSync(join(cwd, '.gate', 'config.json'), JSON.stringify(cfg, null, 2) + '\n')
  // 选了 canal 预设的夹具项目要带上 canal 仓库的标志文件，否则引擎按「非 canal 项目」拒绝加载预设（presets.mjs requiresMarker）
  if (cfg.preset === 'canal') {
    if (cwd !== CANAL) {
      if (!existsSync(join(cwd, '.agents/skills/pstack/SKILL.md'))) { mkdirSync(join(cwd, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(cwd, '.agents/skills/pstack/SKILL.md'), '# pstack\n') }
      // 预设是项目自带的：复制一份 canal 预设包进去
      if (!existsSync(join(cwd, '.gate/presets/canal/preset.mjs'))) installCanalPresetInto(cwd)
    }
    // 真实 canal 仓库自带预设包；两种情况都要把模块预热进引擎缓存（ESM 只能异步 import，断言等不了引擎的异步预热）
    await prewarmPreset(cwd, 'canal')
  }
  mod.apply(ctx, mod.Config({}))
}
const rig = async (config, cwd, { preReadPstack = true } = {}) => {
  const { ctx, L } = makeCtx(); const agent = mkAgent(cwd)
  // 预设里的 {{project}} 在匹配时展开为 .gate 所在目录：同一份预设在哪个项目就管哪个项目。
  // 夹具语义：cwd 是真实 canal 仓库时默认带 canal 预设（与线上自动初始化的种子一致）；其它目录默认无预设。
  // 这些用例测的就是预设不变式在「当前项目」里的行为：{{project}} 展开到夹具目录，预设原样生效。
  // 专门测「不在项目里/别的项目不生效」的用例自己显式传 preset: none。
  const cfg = config.preset !== undefined ? config : { ...config, preset: 'canal' }
  // 夹具目录一律临时：不在真实仓库里留 .gate（线上初始化由专门的步骤做）。
  // 测真实 canal 仓库时，agent 的 cwd 必须就是仓库（规则路径要匹配），所以配置写进仓库的 .gate，测完由 finally 删除。
  await projectApply(ctx, cfg, cwd)
  if (preReadPstack && existsSync(join(cwd, '.agents/skills/pstack/SKILL.md'))) L['tools/result'][0]({ name: 'read', args: { file_path: join(cwd, '.agents/skills/pstack/SKILL.md') }, agent }, { value: null })   // 满足 pstack-first 前置
  return {
    agent, L,
    pre: (name, args) => L['tools/pre-execute'][0]({ name, args, agent }, async () => ({ kind: 'allow' })),
    ok: (name, args) => L['tools/result'][0]({ name, args, agent }, { value: null }),
    stop: (turn) => L['agent/turn-stopping'][0]({ agent, turn }),
  }
}
let pass = 0, fail = 0
const check = (name, ok, detail = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }
const denyBy = (r, id) => r.kind === 'deny' && r.reason.includes(`[canal-gates:${id}]`)

// ── E) addedPattern：只看新增的代码行 ──
{
  const t = await rig({}, CANAL)
  t.ok('skill', { name: 'pstack' })
  t.ok('read', { file_path: `${CANAL}/sys/ectx/ectx.go` })
  let r = await t.pre('edit', { file_path: `${CANAL}/sys/ectx/ectx.go`, old_string: '// 说明：Context 不持有数据库连接，不另建表、不加 context_id、不序列化。', new_string: '// 说明：Context 不持有数据库连接，不另建表、不序列化。' })
  check('addedPattern：上下文(old_string)里出现 context_id 不误伤', !denyBy(r, 'no-redundant-identity'), r.reason?.slice(0, 50))
  r = await t.pre('edit', { file_path: `${CANAL}/sys/core/flow/x.go`, old_string: 'type Row struct {', new_string: 'type Row struct {\n\tContextID int64 `json:"contextId"`' })
  check('addedPattern：新增代码行写 ContextID → 拒', denyBy(r, 'no-redundant-identity'))
  r = await t.pre('apply_patch', { input: `*** Begin Patch\n*** Update File: ${CANAL}/sys/core/flow/x.go\n@@\n-a\n+// 实例不加 context_id\n+b\n*** End Patch` })
  check('addedPattern：新增的注释行提到 context_id 不误伤', !denyBy(r, 'no-redundant-identity'), r.reason?.slice(0, 50))
  r = await t.pre('edit', { file_path: `${CANAL}/sys/efa/a.go`, old_string: 'x := expr.Raw("now()")', new_string: 'x := helper.Now()' })
  check('no-raw-dml：旧代码里的 expr.Raw 被替换掉 → 不误伤', !denyBy(r, 'no-raw-dml'), r.reason?.slice(0, 50))
  r = await t.pre('edit', { file_path: `${CANAL}/sys/efa/a.go`, old_string: 'x := helper.Now()', new_string: 'x := expr.Raw("now()")' })
  check('no-raw-dml：新增 expr.Raw( → 拒', denyBy(r, 'no-raw-dml'))
  r = await t.pre('edit', { file_path: `${CANAL}/sys/efa/a.go`, old_string: 'x := helper.Now()', new_string: 'x := meta.Raw("now()")' })
  check('no-raw-dml：新增 meta.Raw( → 拒', denyBy(r, 'no-raw-dml'))
  t.ok('read', { file_path: `${CANAL}/docs/design/system-tables.sql` })   // 满足 read-before-patch，单测 no-redundant-identity
  r = await t.pre('apply_patch', { input: `*** Begin Patch\n*** Update File: ${CANAL}/docs/design/system-tables.sql\n@@\n+x\n+  context_id bigint,\n*** End Patch` })
  check('no-redundant-identity：DDL 里新增 context_id 列 → 拒', denyBy(r, 'no-redundant-identity'))
}

// ── F) pstack-first ──
{
  const t = await rig({}, CANAL, { preReadPstack: false })
  const PATCH = `*** Begin Patch\n*** Update File: ${CANAL}/sys/x.go\n@@\n-a\n+b\n*** End Patch`
  t.ok('read', { file_path: `${CANAL}/sys/x.go` })
  let r = await t.pre('apply_patch', { input: PATCH })
  check('pstack-first：没读 pstack 就改 .go → 拒', denyBy(r, 'pstack-first'), r.reason?.slice(0, 60))
  r = await t.pre('apply_patch', { input: `*** Begin Patch\n*** Update File: ${CANAL}/README.md\n@@\n-a\n+b\n*** End Patch` })
  check('pstack-first：改 README.md 不受影响', !denyBy(r, 'pstack-first'))
  t.ok('skill', { name: 'pstack' })
  r = await t.pre('apply_patch', { input: PATCH })
  check('pstack-first：skill 加载 pstack 后放行', r.kind === 'allow', r.reason)
  const t2 = await rig({ preset: 'none' }, '/tmp/other')
  r = await t2.pre('write', { file_path: '/tmp/x.go', content: 'package x' })
  check('pstack-first：非 canal 仓库不受影响', r.kind === 'allow')
  const t3 = await rig({}, CANAL)
  t3.ok('read', { file_path: `${CANAL}/.agents/skills/pstack/SKILL.md` })
  r = await t3.pre('write', { file_path: `${CANAL}/sys/y_test.go`, content: 'package sys' })
  check('read SKILL.md 也算读过 pstack（这条是被 no-test-files 拒的）', denyBy(r, 'no-test-files'))
  const t4 = await rig({}, CANAL, { preReadPstack: false })
  t4.ok('read', { file_path: `${CANAL}/.agents/skills/pstack/upstream/skills/architect/SKILL.md` })
  r = await t4.pre('write', { file_path: `${CANAL}/sys/y.go`, content: 'package sys' })
  check('pstack-first：只读 upstream 能力不等于读过入口 SKILL.md', denyBy(r, 'pstack-first'))
  t4.ok('read', { file_path: `${CANAL}/.agents/skills/pstack/SKILL.md` })
  t4.ok('read', { file_path: `${CANAL}/README.md` })
  const wrongThenRight = `*** Begin Patch\n*** Update File: ${CANAL}/GLOSSARY.md\n@@\n-a\n+b\n*** End Patch`
  r = await t4.pre('apply_patch', { input: wrongThenRight })
  check('read-before-patch：读过 A 不能改已存在的 B', denyBy(r, 'read-before-patch'))
  t4.ok('read', { file_path: `${CANAL}/GLOSSARY.md` })
  r = await t4.pre('apply_patch', { input: wrongThenRight })
  check('read-before-patch：读过目标文件后放行', r.kind === 'allow', r.reason)
}

// ── G) no-fixture-in-repo ──
{
  const t = await rig({}, CANAL)
  t.ok('skill', { name: 'pstack' })
  for (const p of ['events/verify/ticket.go', 'models/verify/row.go', 'sys/webservice/verify_handler.go', 'apps/flow/probe_x.go']) {
    t.ok('read', { file_path: `${CANAL}/${p}` })
    const r = await t.pre('write', { file_path: `${CANAL}/${p}`, content: 'package x' })
    check(`no-fixture-in-repo：${p} → 拒`, denyBy(r, 'no-fixture-in-repo'), r.reason?.slice(0, 50))
  }
  t.ok('read', { file_path: `${CANAL}/docs/verification/2026-12-20-kernel/ctx-probe.go.txt` })
  const r = await t.pre('write', { file_path: `${CANAL}/docs/verification/2026-12-20-kernel/ctx-probe.go.txt`, content: 'archive' })
  check('no-fixture-in-repo：docs/verification 下的归档不误伤', r.kind === 'allow', r.reason)
  const outside = await t.pre('write', { file_path: '/tmp/cg-outside-probe/sys/efa/probe_x.go', content: 'package efa' })
  check('no-fixture-in-repo：/tmp 外部探针不误伤', outside.kind === 'allow', outside.reason)
}

// ── H) 回合末不变式：临时 git 夹具仓库 ──
const FX = mkdtempSync(join(tmpdir(), 'canal-gates-fx.'))
try {
  const sh = (c) => execFileSync('/bin/sh', ['-c', c], { cwd: FX, encoding: 'utf8' })
  mkdirSync(join(FX, 'dev/tmpl'), { recursive: true }); mkdirSync(join(FX, 'sys/orm'), { recursive: true }); mkdirSync(join(FX, 'sys/core/flow'), { recursive: true })
  writeFileSync(join(FX, 'dev/tmpl/tmpl.go.tmpl'), 'package main\n')
  writeFileSync(join(FX, 'sys/orm/a.go'), 'package orm\n')
  writeFileSync(join(FX, 'sys/x.go'), 'package sys\n// 不加 context_id\n')
  writeFileSync(join(FX, 'sys/x.go.md'), '# x\n')
  writeFileSync(join(FX, 'README.md'), '# fx\n')
  writeFileSync(join(FX, 'go.mod'), 'module github.com/mycalf/canal\n\ngo 1.27\n')   // 回合门禁的通用层只对 Go 项目（有 go.mod）启用
  sh('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -qm init')
  const t = await rig({ turnGate: { modifyPathPattern: `^${FX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/` } }, FX)
  const first = async () => { await t.pre('bash', { command: 'ls' }); t.ok('bash', { command: 'ls' }) }   // 回合内第一次调用 → 采集基线
  const edit = (p) => t.ok('write', { file_path: join(FX, p), content: 'x' })
  const verify = () => t.ok('bash', { command: 'go run /tmp/probe/main.go' })   // 回合门禁现在只认真实 go run

  // 回合 1：验证过、仓库干净 → 不续步
  await first(); edit('README.md'); verify(); await t.stop(1)
  check('不变式：仓库干净 → 不续步', t.agent.steered.length === 0)

  // 回合 2：bash 改了 sys/orm（工具参数里完全看不出）→ 续步；恢复后不再续
  await first(); appendFileSync(join(FX, 'sys/orm/a.go'), 'var Touched = 1\n'); edit('README.md'); verify(); await t.stop(2)
  check('不变式：sys/orm 被改（模拟 bash）→ 续步并点名 inv-orm-untouched', t.agent.steered.length === 1 && /inv-orm-untouched/.test(t.agent.steered[0]), t.agent.steered[0]?.split('\n')[1])
  writeFileSync(join(FX, 'sys/orm/a.go'), 'package orm\n'); await t.stop(2)
  check('不变式：恢复 sys/orm 后同一回合不再续步', t.agent.steered.length === 1)

  // 回合 3：新增 .go 没有同名 .md → 续步；补上 .md 后放行
  await first(); writeFileSync(join(FX, 'sys/core/flow/y.go'), 'package flow\n'); edit('README.md'); verify(); await t.stop(3)
  const s3 = t.agent.steered.at(-1) ?? ''
  check('不变式：新 .go 缺同名 .md → 续步并点名文件', t.agent.steered.length === 2 && /inv-go-md-twin/.test(s3) && /缺 sys\/core\/flow\/y\.go\.md/.test(s3), s3.split('\n')[1])
  writeFileSync(join(FX, 'sys/core/flow/y.go.md'), '# y\n'); await t.stop(3)
  check('不变式：补上 .md 后放行', t.agent.steered.length === 2)

  // 回合 4：注释里的 context_id 不算（.go 与 .md 同步改）；flow 里新增 ParentID（模拟 bash）算；修掉后留下 _test.go 仍算
  await first()
  appendFileSync(join(FX, 'sys/x.go'), '// 只是注释提到 context_id\n'); appendFileSync(join(FX, 'sys/x.go.md'), 'note\n')
  edit('sys/core/flow/y.go'); verify(); await t.stop(4)
  check('不变式：注释里的 context_id 不算违规（.go 与 .md 同步改动）', t.agent.steered.length === 2, t.agent.steered.at(-1)?.split('\n')[1])
  await first()
  appendFileSync(join(FX, 'sys/core/flow/y.go'), 'type Inst struct{ ParentID int64 }\n'); edit('sys/core/flow/y.go'); verify(); await t.stop(4)
  const s4 = t.agent.steered.at(-1) ?? ''
  check('不变式：flow 里新增 ParentID → 续步并点名 inv-no-redundant-identity', t.agent.steered.length === 3 && /inv-no-redundant-identity/.test(s4) && /ParentID/.test(s4), s4.split('\n')[1])
  writeFileSync(join(FX, 'sys/core/flow/y.go'), 'package flow\n'); writeFileSync(join(FX, 'sys/core/flow/z_test.go'), 'package flow\n'); await t.stop(4)
  const s4b = t.agent.steered.at(-1) ?? ''
  check('不变式：修掉 ParentID 但留下 _test.go → 续步点名 inv-no-test-files', t.agent.steered.length === 4 && /inv-no-test-files/.test(s4b), s4b.split('\n')[1])
  rmSync(join(FX, 'sys/core/flow/z_test.go'))   // 模型按提醒清理后，下一回合不再被 absolute 不变式拦

  // 回合 5：静音一条不变式
  t.L.__command.handler({ rawInput: 'off inv-orm-untouched' })
  await first(); appendFileSync(join(FX, 'sys/orm/a.go'), 'var Touched = 2\n'); edit('README.md'); verify(); await t.stop(5)
  check('不变式：/gates off <id> 后该条不再检查', t.agent.steered.length === 4)
  writeFileSync(join(FX, 'sys/orm/a.go'), 'package orm\n')

  // 回合 6：ectx 里 bash 写入 ContextID（第一条 grep 覆盖的范围）
  mkdirSync(join(FX, 'sys/ectx'), { recursive: true })
  await first(); writeFileSync(join(FX, 'sys/ectx/e.go'), 'package ectx\nvar ContextID int\n'); edit('sys/ectx/e.md'); verify(); await t.stop(6)
  const s6 = t.agent.steered.at(-1) ?? ''
  check('不变式：ectx 里新增 ContextID → 续步并点名', t.agent.steered.length === 5 && /inv-no-redundant-identity/.test(s6) && /ContextID/.test(s6), s6.split('\n')[1])
  const rep = t.L.__command.handler({ rawInput: '', cwd: FX }).text
  check('/gates 报告列出不变式与上次检查', /回合末不变式 10 条/.test(rep) && /inv-go-md-twin/.test(rep) && /不变式违反 \d+/.test(rep), rep.split('\n').find((l) => /回合末不变式/.test(l)))
  rmSync(join(FX, 'sys/ectx'), { recursive: true, force: true })

  // 回合 7：写进仓库又删掉的探针不算改动 → 不要求验证、不续步（2026-12-22 线上真实发生：探针文件写进 canal 又删掉，门禁仍逼着验证）
  await first()
  mkdirSync(join(FX, 'docs'), { recursive: true })
  const probe = join(FX, 'docs/.probe.tmp')
  writeFileSync(probe, 'x'); t.ok('write', { file_path: probe }); rmSync(probe)   // 写了又删，没有 go vet
  await t.stop(7)
  check('回合门禁：写进仓库又删掉的探针不算改动（不要求验证）', t.agent.steered.length === 5, t.agent.steered.at(-1)?.split('\n')[1])

  // 回合 8：只用 bash（heredoc 模拟）改了 sys/orm，工具记录里没有任何写入 → 不变式仍会跑
  t.L.__command.handler({ rawInput: 'on inv-orm-untouched' })
  await first()
  appendFileSync(join(FX, 'sys/orm/a.go'), 'var ViaBash = 1\n'); t.ok('bash', { command: "cat > sys/orm/a.go <<'EOF'\npackage orm\nEOF" })
  await t.stop(8)
  const s8 = t.agent.steered.at(-1) ?? ''
  check('不变式：只有 bash 调用、无写入记录，仍检查并抓到 sys/orm 被改', t.agent.steered.length === 6 && /inv-orm-untouched/.test(s8), s8.split('\n')[1])
  writeFileSync(join(FX, 'sys/orm/a.go'), 'package orm\n')
  rmSync(join(FX, 'sys/ectx'), { recursive: true, force: true })

  // 回合 9：/tmp 全机器共享——别的会话新建了 canal-go 缓存而本轮没碰 GOCACHE → 不算；本轮碰过且基线后有新残留 → 算
  const fakeCache = '/tmp/canal-go.cg-selftest-probe'
  const fakeBuild = `${tmpdir()}/go-build-cg-selftest-probe`
  await first(); mkdirSync(fakeCache, { recursive: true }); edit('README.md'); verify(); await t.stop(9)
  check('不变式：别的会话的 GOCACHE 残留不算本轮（onlyIfCommand 归因）', t.agent.steered.length === 6, t.agent.steered.at(-1)?.split('\n')[1])
  rmSync(fakeCache, { recursive: true, force: true })
  await first(); mkdirSync(fakeCache, { recursive: true }); edit('README.md'); t.ok('bash', { command: 'export GOCACHE=/tmp/canal-go.mine; go vet ./...' }); await t.stop(9)
  const s9 = t.agent.steered.at(-1) ?? ''
  check('不变式：本轮碰过 GOCACHE 且基线后有新残留 → 续步点名 inv-gocache-clean', t.agent.steered.length === 7 && /inv-gocache-clean/.test(s9), s9.split('\n')[1])
  rmSync(fakeCache, { recursive: true, force: true })
  await first(); mkdirSync(fakeBuild, { recursive: true }); edit('README.md'); t.ok('bash', { command: 'export GOCACHE=/tmp/canal-go.mine; go vet ./...' }); await t.stop(9)
  const s9b = t.agent.steered.at(-1) ?? ''
  check('不变式：go-build 临时目录残留也点名 inv-gocache-clean', t.agent.steered.length === 8 && /inv-gocache-clean/.test(s9b) && s9b.includes('go-build-cg-selftest-probe'), s9b.split('\n')[1])
  rmSync(fakeBuild, { recursive: true, force: true })
} finally {
  rmSync(FX, { recursive: true, force: true })
  rmSync('/tmp/canal-go.cg-selftest-probe', { recursive: true, force: true })
  rmSync(`${tmpdir()}/go-build-cg-selftest-probe`, { recursive: true, force: true })
}

// ── I) 真实 canal 仓库：现状全部在基线内 → 修改+验证后不续步 ──
{
  const before = execFileSync('git', ['status', '--porcelain'], { cwd: CANAL, encoding: 'utf8' })
  const t = await rig({}, CANAL)
  await t.pre('bash', { command: 'ls' }); t.ok('bash', { command: 'ls' })
  t.ok('write', { file_path: `${CANAL}/README.md`, content: 'simulated' })   // 只记录，不真写
  t.ok('bash', { command: 'go vet ./...' })
  const t0 = Date.now()
  await t.stop(1)
  const ms = Date.now() - t0
  if (t.agent.steered.length === 0) check(`真实 canal 仓库：${PRESETS.canal.invariants.length} 条预设不变式评估完成且不续步（${ms}ms）`, true)
  else {
    // canal 仓库可能正被别的会话并发修改：基线采样与回合末采样之间出现真实变更时，续步是正确行为——核对命令此刻确实有输出
    const s = t.agent.steered[0]
    const inv = /inv-[a-z-]+/.exec(s)?.[0] ?? '(非不变式)'
    const direct = execFileSync('/bin/sh', ['-c', PRESETS.canal.invariants.find((i) => i.id === inv)?.run ?? ''], { cwd: CANAL, encoding: 'utf8' })
    check(`真实 canal 仓库：不变式 ${inv} 触发，命令此刻确有输出（另一会话并发改动），非误报`, direct.trim().length > 0, s.split('\n')[1])
  }
  const after = execFileSync('git', ['status', '--porcelain'], { cwd: CANAL, encoding: 'utf8' })
  check('真实 canal 仓库未被测试改动', before === after)
}

// ── J) pstack/AGENTS 约束落成的四条不变式：命令在夹具上的正反例 + 引擎整回合 ──
{
  const FX = mkdtempSync(join(tmpdir(), 'canal-gates-fx-j.'))
  try {
    const w = (p, c) => { mkdirSync(dirname(join(FX, p)), { recursive: true }); writeFileSync(join(FX, p), c) }
    // 预设原文里的 {{preset}} 要展开成夹具项目里的预设目录（引擎加载时会做，这里直接跑 shell 得自己做）
    installCanalPresetInto(FX)   // 这段是手工建的夹具（没走 rig）：预设是项目自带的，要复制一份进来，{{preset}} 才解析得到脚本
    const inv = Object.fromEntries(PRESETS.canal.invariants.map((i) => [i.id, i.run.split('{{preset}}').join(join(FX, '.gate/presets/canal') + '/')]))
    const run = (id) => { try { return execFileSync('/bin/sh', ['-c', inv[id]], { cwd: FX, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch (e) { return (e.stdout ?? '').trim() } }
    w('go.mod', 'module github.com/mycalf/canal\n\ngo 1.27\n')
    w('dev/tmpl/tmpl.go.tmpl', 'package main\n')   // absolute 不变式要求模板存在
    check('模板：存在时 inv-tmpl-exists 无输出', run('inv-tmpl-exists') === '')
    rmSync(join(FX, 'dev/tmpl/tmpl.go.tmpl'))
    check('模板：删除后 inv-tmpl-exists 报 missing', run('inv-tmpl-exists') === 'missing')
    w('dev/tmpl/tmpl.go.tmpl', 'package main\n')
    check('模板：恢复后 inv-tmpl-exists 重新无输出', run('inv-tmpl-exists') === '')
    w('sys/helper/h.go', 'package helper\n\nimport (\n\t"github.com/mycalf/canal/sys/orm"\n)\n')
    w('sys/orm/o.go', 'package orm\n')
    w('sys/manifest/m.go', 'package manifest\n\nimport (\n\t"github.com/mycalf/canal/sys/efap"\n\t"github.com/mycalf/canal/sys/helper"\n)\n')
    w('sys/efap/p.go', 'package efap\n')
    w('sys/webservice/service.go', 'package webservice\n\nimport (\n\t"github.com/mycalf/canal/sys/webservice/web"\n)\n')
    w('sys/webservice/web/w.go', 'package web\n\nimport (\n\t"github.com/mycalf/canal/sys/core/flow"\n)\n')
    w('sys/core/flow/f.go', 'package flow\n')
    w('sys/webservice/jsonapi/j.go', 'package jsonapi\n\nimport (\n\t"github.com/mycalf/canal/sys/webservice/web"\n)\n')
    w('apps/flow/c.go', 'package flow\n\nimport (\n\t"github.com/mycalf/canal/sys/webservice/kernelapi"\n)\n')
    w('sys/webservice/kernelapi/k.go', 'package kernelapi\n')
    check('分层：合规快照（父子/兄弟、apps→kernelapi）无输出', run('inv-import-boundary') === '', run('inv-import-boundary'))
    w('sys/helper/h.go', 'package helper\n\nimport (\n\t"github.com/mycalf/canal/sys/manifest"\n\t"github.com/mycalf/canal/models"\n)\n')
    w('sys/webservice/web/w.go', 'package web\n\nimport (\n\t"github.com/mycalf/canal/sys/webservice/jsonapi"\n)\n')
    w('apps/flow/c.go', 'package flow\n\nimport (\n\t"github.com/mycalf/canal/models"\n)\n')
    const lay = run('inv-import-boundary')
    check('分层：helper→manifest（向上）、sys→models、web→jsonapi（向上）、apps→models 全部抓到', (lay.match(/\n/g) ?? []).length + 1 === 4 && /sys 不得 import apps\/events\/models/.test(lay) && /apps 绝不直接使用 models/.test(lay) && /依赖方向/.test(lay), lay.replace(/\n/g, ' | ').slice(0, 220))
    w('sys/x/t.go', 'package x\n\nfunc f() { _ = "CREATE TABLE t (id int)" }\n')
    check('DDL-in-Go：框架代码里出现 CREATE TABLE → 有输出', /CREATE TABLE/.test(run('inv-no-ddl-in-go')))
    w('sys/x/t.go', 'package x\n\nfunc f() { _ = "create index ix on t(id)"; _ = "CREATE UNIQUE INDEX ux ON t(id)" }\n')
    check('DDL-in-Go：CREATE INDEX / UNIQUE INDEX 与大小写 → 有输出', /create index/.test(run('inv-no-ddl-in-go')) && /CREATE UNIQUE INDEX/.test(run('inv-no-ddl-in-go')))
    w('sys/x/t.go', 'package x\n\n// CREATE TABLE 只是注释，不是建表\n')
    check('DDL-in-Go：注释里的 CREATE TABLE 不误报', run('inv-no-ddl-in-go') === '')
    rmSync(join(FX, 'sys/x/t.go'))
    check('DDL-in-Go：移除后重新无输出', run('inv-no-ddl-in-go') === '')
    w('sys/x/r.go', 'package x\n\nimport "github.com/mycalf/canal/sys/orm/expr"\n\nvar _ = expr.Raw("now()")\n')
    check('Raw：磁盘上出现 expr.Raw( → 有输出', /expr\.Raw\(/.test(run('inv-no-raw-dml')))
    w('sys/x/r.go', 'package x\n\nimport "github.com/mycalf/canal/sys/orm/meta"\n\nvar _ = meta.Raw("now()")\n')
    check('Raw：磁盘上出现 meta.Raw( → 有输出', /meta\.Raw\(/.test(run('inv-no-raw-dml')))
    w('sys/x/r.go', 'package x\n\n// expr.Raw( 只是注释\n')
    check('Raw：整行注释里的 Raw 不误报', run('inv-no-raw-dml') === '')
    rmSync(join(FX, 'sys/x/r.go'))
    check('Raw：移除后重新无输出', run('inv-no-raw-dml') === '')
    const layout0 = run('inv-repo-layout')
    check('布局：干净仓库 → 无输出（不变式输出里不能有信息行，否则被当违规）', layout0 === '', layout0.replace(/\n/g, ' | ').slice(0, 120))
    w('main.go', 'package main\n')
    w('fresh/f.go', 'package fresh\n')
    const layoutNew = run('inv-repo-layout')
    check('布局：main.go 入口不算平级包；根目录其它 Go 文件 → 点名 root:', layoutNew === '', layoutNew.replace(/\n/g, ' | ').slice(0, 160))
    w('cmd_extra.go', 'package main\n')
    const layoutRoot = run('inv-repo-layout')
    check('布局：根目录非 main.go 的 Go 文件 → root: 点名', /root: cmd_extra\.go/.test(layoutRoot), layoutRoot.replace(/\n/g, ' | ').slice(0, 160))
    rmSync(join(FX, 'cmd_extra.go'))
    rmSync(join(FX, 'main.go')); rmSync(join(FX, 'fresh'), { recursive: true, force: true })
    w('Makefile', 'all:\n')
    check('布局：新增 Makefile → 有输出', /Makefile/.test(run('inv-repo-layout')))
    // pstack §5「不乱加包装 go 命令的脚本」：根目录/bin 下的 .sh 直接调 go run/build/test/vet 算；普通脚本不算
    mkdirSync(join(FX, 'bin'), { recursive: true }); w('bin/launch.sh', 'cd "$(dirname "$0")/.." && go run ./...\n')
    check('布局：bin/ 下包装 go run 的脚本 → 点名 go-wrapper', /go-wrapper: .*bin\/launch\.sh/.test(run('inv-repo-layout')), run('inv-repo-layout').replace(/\n/g, ' | ').slice(0, 160))
    w('bin/launch.sh', 'echo "go is not wrapped here"\n')
    check('布局：只是提到 go、不包装命令的脚本 → 不算', !/go-wrapper/.test(run('inv-repo-layout')))
    w('scripts/launch.sh', 'go run ./...\n')
    check('布局：scripts/ 的项目脚本不被根/bin 专用检查误伤', !/go-wrapper/.test(run('inv-repo-layout')))
    rmSync(join(FX, 'scripts'), { recursive: true, force: true })
    rmSync(join(FX, 'bin'), { recursive: true, force: true })
    rmSync(join(FX, 'Makefile'))
    check('布局：移除 Makefile 与包装脚本后恢复干净', !/Makefile|go-wrapper/.test(run('inv-repo-layout')))
    // 引擎整回合：在夹具 cwd 下跑（这几条没有 cwdPattern），只改文档不算改动，所以只记录 bash 调用
    const t = await rig({ turnGate: { enabled: false } }, FX)   // J 段测不变式：夹具有 go.mod 会开回合门禁（要求 go run），这里关掉，不混进来
    await t.pre('bash', { command: 'ls' }); t.ok('bash', { command: 'ls' })       // 基线：此时违规已存在 → 都在基线里
    t.ok('bash', { command: 'cat > sys/helper/h2.go <<EOF\npackage helper\nEOF' }); t.ok('bash', { command: 'go run /tmp/p.go' }); await t.stop(1)
    check('引擎：违规已在基线内 → 不续步', t.agent.steered.length === 0, t.agent.steered.at(-1)?.split('\n')[1])
    // 回合正常关闭会清掉基线；新回合的第一次工具调用重采基线（真实 DSH 每回合都有工具调用，这里要补上）
    await t.pre('bash', { command: 'ls' }); t.ok('bash', { command: 'ls' })
    w('sys/helper/h3.go', 'package helper\n\nimport (\n\t"github.com/mycalf/canal/sys/manifest"\n)\n'); t.ok('bash', { command: 'cat > sys/helper/h3.go' }); t.ok('bash', { command: 'go run /tmp/p.go' }); await t.stop(2)
    const sj = t.agent.steered.at(-1) ?? ''
    check('引擎：bash 新增了向上依赖 → 续步点名 inv-import-boundary', t.agent.steered.length === 1 && /inv-import-boundary/.test(sj) && /h3\.go/.test(sj), `steers=${t.agent.steered.length} ` + sj.replace(/\n/g, ' | ').slice(0, 420))
  } finally { rmSync(FX, { recursive: true, force: true }) }
}

// ── K) 插件在本轮中途重载（如面板保存配置）：新出现的不变式没有基线 → 本轮跳过，不误报 ──
{
  const FX = mkdtempSync(join(tmpdir(), 'canal-gates-fx-k.'))
  try {
    mkdirSync(join(FX, 'dev/tmpl'), { recursive: true }); mkdirSync(join(FX, 'sys'), { recursive: true })
    writeFileSync(join(FX, 'dev/tmpl/tmpl.go.tmpl'), 'x\n'); writeFileSync(join(FX, 'sys/x.go'), 'package sys\n'); writeFileSync(join(FX, 'sys/x.go.md'), '# x\n')
    execFileSync('git', ['init', '-q'], { cwd: FX }); execFileSync('git', ['add', '-A'], { cwd: FX }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: FX })
    const t = await rig({ disableRules: ['inv-no-raw-dml'], turnGate: { enabled: false } }, FX)   // 测不变式基线，不混回合门禁          // 旧实例：还没有 inv-no-raw-dml
    await t.pre('bash', { command: 'ls' }); t.ok('bash', { command: 'ls' })   // 基线采集于旧实例
    writeFileSync(join(FX, 'sys/r.go'), 'package sys\n\nimport "github.com/mycalf/canal/sys/orm/expr"\n\nvar _ = expr.Raw("now()")\n'); writeFileSync(join(FX, 'sys/r.go.md'), '# r\n')   // 磁盘上确有违规（配好 .md，不碰配对不变式）
    t.ok('write', { file_path: join(FX, 'sys/r.go') }); t.ok('bash', { command: 'go run /tmp/p.go' })
    const { L: L2 } = await rig({ turnGate: { modifyPathPattern: `^${FX}/`, enabled: false } }, FX)   // 新实例：多了 inv-no-raw-dml（同样把预设搬到夹具目录）
    await L2['agent/turn-stopping'][0]({ agent: t.agent, turn: 1 })
    check('插件中途重载：没有基线的新不变式本轮跳过，不误报', t.agent.steered.length === 0, t.agent.steered.at(-1)?.split('\n')[1])
    await t.pre('bash', { command: 'ls' }); t.ok('bash', { command: 'ls' }); t.ok('write', { file_path: join(FX, 'sys/x.go') }); t.ok('bash', { command: 'go run /tmp/p.go' })   // 下一回合：基线已含该违规
    await L2['agent/turn-stopping'][0]({ agent: t.agent, turn: 2 })
    check('下一回合：已有违规在基线内 → 不续步', t.agent.steered.length === 0, t.agent.steered.at(-1)?.split('\n')[1])
    await L2['tools/pre-execute'][0]({ name: 'bash', args: { command: 'ls' }, agent: t.agent }, async () => ({ kind: 'allow' })); L2['tools/result'][0]({ name: 'bash', args: { command: 'ls' }, agent: t.agent }, { value: null })   // 新回合第一次调用（由新实例处理）：重采基线，含 r.go 的旧违规
    writeFileSync(join(FX, 'sys/r2.go'), 'package sys\n\nimport "github.com/mycalf/canal/sys/orm/expr"\n\nvar _ = expr.Raw("now()")\n'); writeFileSync(join(FX, 'sys/r2.go.md'), '# r2\n')
    L2['tools/result'][0]({ name: 'bash', args: { command: 'cat > sys/r2.go' }, agent: t.agent }, { value: null }); L2['tools/result'][0]({ name: 'bash', args: { command: 'go run /tmp/p.go' }, agent: t.agent }, { value: null }); await L2['agent/turn-stopping'][0]({ agent: t.agent, turn: 2 })
    const sk = t.agent.steered.at(-1) ?? ''
    check('下一回合：真正新增的违规 → 续步点名 inv-no-raw-dml', t.agent.steered.length === 1 && /inv-no-raw-dml/.test(sk) && /r2\.go/.test(sk), sk.split('\n')[1]?.slice(0, 120))
  } finally { rmSync(FX, { recursive: true, force: true }) }
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
