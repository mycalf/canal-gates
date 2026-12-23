// canal-gates 烟囱测试：用假 ctx 跑规则引擎、回合门禁与 /gates 开关（不安装、不碰仓库）
// 一律用临时 DSH_HOME：DSH 在 shell 里预置的 $DSH_HOME 指向真实 ~/.dsh，测试不能写真实审计日志/状态
import { execFileSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'canal-gates-smoke-home.'))
process.env.CANAL_GATES_PSTACK_AUTO = '0'   // 单测里不启动后台 pstack 版本检查（网络/定时器）；需要时由对应用例单独打开
// 真实 canal 仓库既是夹具又是用户在用的项目：备份它的 .gate，结束时原样还原（见 canal-gate-guard.mjs）
const restoreCanalGate = protectCanalGate()
process.on('exit', () => {
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
  restoreCanalGate()
})
import { CANAL, protectCanalGate } from './canal-gate-guard.mjs'
import { installCanalPresetInto, prewarmPreset } from './canal-preset.mjs'
const mod = await import(new URL('../index.mjs', import.meta.url).href)
function makeCtx() {
  const L = {}
  const sections = []
  const contexts = []
  L.logs = []
  L.contexts = contexts
  const ctx = {
    logger: () => ({ info(m) { L.logs.push(m) }, warn(m) { L.logs.push(m) }, debug(m) { L.logs.push(m) } }),
    effect(f) { const d = f(); return typeof d === 'function' ? d : () => {} },
    on(e, f) { (L[e] ??= []).push(f); return () => {} },
    inject(deps, cb) {
      const o = { sections, effect: ctx.effect }
      if (deps.includes('systemPrompt')) o.systemPrompt = { section(s) { sections.push(s); return () => {} }, context(c) { contexts.push(c); return () => {} } }
      if (deps.includes('commands')) o.commands = { register(c) { L.__command = c; return () => {} } }
      if (deps.includes('webServer')) o.webServer = { tapIndex(fn) { L.__tapIndex = fn; return () => {} } }
      cb(o)
    },
  }
  ctx.__L = L   // 让 mount 能触发这次 apply 注册的监听（满足 pstack-first 前置）
  return { ctx, L, sections }
}
const mkAgent = (cwd = '/Users/code/Desktop/Project/canal') => ({ session: { header: { cwd } }, steered: [], steer(m) { this.steered.push(m.content[0].text) } })
/** 把配置写进 <cwd>/.gate/config.json 再 apply（线上同路径）。cwd 是真实 canal 时默认带 canal 预设，其它目录默认无预设 */
/** 同步版：不需要预设（preset 缺省或 none）的用例用 */
const mountSync = (ctx, cfg, cwd = CANAL) => {
  const full = cfg.preset !== undefined ? cfg : { ...cfg, preset: cwd === CANAL ? 'canal' : 'none' }
  mkdirSync(join(cwd, '.gate'), { recursive: true })
  writeFileSync(join(cwd, '.gate', 'config.json'), JSON.stringify(full, null, 2) + '\n')
  // 选了 canal 预设的夹具项目：预设是项目自带的（.gate/presets/canal/），要复制一份进去；
  // 还要带上 canal 仓库的标志文件，否则引擎按「非 canal 项目」拒绝加载预设（requiresMarker）
  if (full.preset === 'canal' && !existsSync(join(cwd, '.agents/skills/pstack/SKILL.md'))) {
    mkdirSync(join(cwd, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(cwd, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
  }
  if (full.preset === 'canal' && cwd !== CANAL && !existsSync(join(cwd, '.gate/presets/canal/preset.mjs'))) installCanalPresetInto(cwd)
  return { full, cwd }
}
/** 异步版：引用了预设的用例用（预设模块是 ESM，必须 await 预热进引擎缓存，否则断言跑在预热前） */
/** 真实 canal 仓库装了 pstack：pstack 通用层的 pstack-first 会先拦。测 canal 预设规则的用例先替它满足这个前置。 */
const readPstack = (L, agent, cwd = CANAL) => L['tools/result'][0]({ name: 'read', args: { file_path: join(cwd, '.agents/skills/pstack/SKILL.md') }, agent }, { value: null })
const mount = async (ctx, cfg, cwd = CANAL) => {
  const { full } = mountSync(ctx, cfg, cwd)
  if (full.preset && full.preset !== 'none') await prewarmPreset(cwd, full.preset)
  mod.apply(ctx, mod.Config({}))
}
const COMMIT = ['git', 'commit', '-m', 'x'].join(' ')
const ADD = ['git', 'add', '-A'].join(' ')
const RM_TMPL = ['r' + 'm', `${CANAL}/dev/tmpl/tmpl.go.tmpl`].join(' ')

let pass = 0, fail = 0
const check = (name, ok, detail = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

// ── A) 默认配置（内置 canal 预设）──
{
  const { ctx, L, sections } = makeCtx(); const agent = mkAgent()
  await mount(ctx, {})
  const pre = L['tools/pre-execute'][0], result = L['tools/result'][0], stopping = L['agent/turn-stopping'][0]
  readPstack(L, agent)
  const call = (name, args, a = agent) => pre({ name, args, agent: a }, async () => ({ kind: 'allow' }))
  let r = await call('apply_patch', { input: `*** Begin Patch\n*** Update File: ${CANAL}/sys/orm/chain.go\n@@\n-x\n+y\n*** End Patch` })
  check('预设 orm-readonly 拦 apply_patch', r.kind === 'deny' && /orm-readonly/.test(r.reason))
  r = await call('bash', { command: RM_TMPL })
  check('预设 tmpl-keep-rm 拦 bash 删模板', r.kind === 'deny' && /tmpl-keep-rm/.test(r.reason))
  result({ name: 'read', args: { file_path: `${CANAL}/dev/tmpl/tmpl.go.tmpl` }, agent }, { value: null })   // 满足 pstack 通用层 read-before-patch，单测 tmpl-keep-patch
  r = await call('apply_patch', { input: `*** Begin Patch\n*** Delete File: ${CANAL}/dev/tmpl/tmpl.go.tmpl\n*** End Patch` })
  check('预设 tmpl-keep-patch 拦 patch 删模板', r.kind === 'deny' && /tmpl-keep-patch/.test(r.reason))
  r = await call('apply_patch', { input: `*** Begin Patch\n*** Update File: ${CANAL}/README.md\n@@\n-a\n+b: ${RM_TMPL}\n*** End Patch` })
  check('patch 正文只是提到 rm 模板不误伤', r.kind === 'deny' && /read-before-patch/.test(r.reason), r.reason?.slice(0, 40))
  r = await call('write', { file_path: `${CANAL}/sys/x_test.go`, content: 'package sys' })
  check('预设 no-test-files 拦 _test.go', r.kind === 'deny')
  r = await call('bash', { command: COMMIT })
  check('未验证 commit 被拒', r.kind === 'deny' && /verify-before-commit/.test(r.reason))
  result({ name: 'bash', args: { command: 'go vet ./...' }, agent }, { value: null })
  r = await call('bash', { command: COMMIT })
  check('只有 go vet 仍拒 commit（vet 不算验收）', r.kind === 'deny' && /verify-before-commit/.test(r.reason))
  result({ name: 'bash', args: { command: 'go run /tmp/x.go' }, agent }, { value: null })
  r = await call('bash', { command: COMMIT })
  check('go run 后 commit 转审批(ask)', r.kind === 'ask' && /commit-needs-consent/.test(r.reason))
  r = await call('bash', { command: ADD })
  check('go run 后 git add 仍转审批', r.kind === 'ask' && /commit-needs-consent/.test(r.reason))
  r = await call('bash', { command: ['git', 'push'].join(' ') })
  check('go run 后 git push 仍转审批', r.kind === 'ask' && /commit-needs-consent/.test(r.reason))
  const other = mkAgent('/tmp/other')
  r = await call('bash', { command: COMMIT }, other)
  check('非 canal 仓库不受 canal 规则影响', r.kind === 'allow')
  // 回合门禁在临时 git 夹具上真写：canal 仓库不能真写文件，而"模拟写一个不存在的文件"会被回合末核对判为未改动（设计如此）
  const FX = mkdtempSync(join(tmpdir(), 'canal-gates-fx-a.'))
  try {
    mkdirSync(join(FX, 'dev/tmpl'), { recursive: true })
    mkdirSync(join(FX, 'sys'), { recursive: true })
    writeFileSync(join(FX, 'README.md'), '# fx\n');
    writeFileSync(join(FX, 'go.mod'), 'module github.com/mycalf/canal\n\ngo 1.27\n')   // 回合门禁的通用层只对 Go 项目（有 go.mod）启用
    writeFileSync(join(FX, 'dev/tmpl/tmpl.go.tmpl'), 'package main\n'); writeFileSync(join(FX, 'sys/x.go'), 'package sys\n'); writeFileSync(join(FX, 'sys/x.go.md'), '# x\n')
    execFileSync('git', ['init', '-q'], { cwd: FX }); execFileSync('git', ['add', '-A'], { cwd: FX })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: FX })
    const { ctx: fctx, L: FL } = makeCtx(); const fa = mkAgent(FX)
    await mount(fctx, { preset: 'canal', turnGate: { modifyPathPattern: `^${FX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/.*\\.(go|go\\.mod|sql)$`, maxSteersPerTurn: 5 } }, FX)   // 与预设一致：只有 Go/DDL 改动算"改了代码"
    const fstop = FL['agent/turn-stopping'][0], fok = FL['tools/result'][0]
    appendFileSync(join(FX, 'README.md'), 'changed\n')
    fok({ name: 'write', args: { file_path: join(FX, 'README.md') }, agent: fa }, { value: null })
    await fstop({ agent: fa, turn: 1 })
    check('只改文档 → 不要求验证（prove-it-works 只针对 Go/DDL 改动）', fa.steered.length === 0)
    const TG_HEAD = (await import('../pstack-layer.mjs')).PSTACK_TURN_GATE.tasks[0].instruction.slice(0, 12)   // 回合门禁续步文案来自 pstack 通用层
    appendFileSync(join(FX, 'sys/x.go'), '// changed\n'); appendFileSync(join(FX, 'sys/x.go.md'), 'changed\n')   // .md 同步改，配对不变式保持安静
    fok({ name: 'write', args: { file_path: join(FX, 'sys/x.go') }, agent: fa }, { value: null })
    await fstop({ agent: fa, turn: 1 })
    check('改了 Go 没验证 → 回合门禁续步（预设文案，不是不变式）', fa.steered.length === 1 && fa.steered[0].includes(TG_HEAD), fa.steered[0]?.slice(14, 60))
    fok({ name: 'bash', args: { command: 'go vet ./...' }, agent: fa }, { value: null })
    await fstop({ agent: fa, turn: 1 })
    check('go vet 不算验收（ERR-026～031）→ 仍续步', fa.steered.length === 2 && fa.steered[1].includes(TG_HEAD), `steers=${fa.steered.length} last=${fa.steered.at(-1)?.split('\n')[0]?.slice(0, 80)}`)
    fok({ name: 'bash', args: { command: 'echo "go run /tmp/probe/main.go"' }, agent: fa }, { value: null })
    await fstop({ agent: fa, turn: 1 })
    check('echo 文本里的 go run 不算真实验证 → 仍续步', fa.steered.length === 3)
    await fstop({ agent: fa, turn: 1 }); await fstop({ agent: fa, turn: 1 })
    check('续步达到 maxSteersPerTurn=5', fa.steered.length === 5)
    await fstop({ agent: fa, turn: 1 })
    check('达到续步上限后不死循环', fa.steered.length === 5)
    fok({ name: 'bash', args: { command: 'cd /tmp && GOCACHE=$(mktemp -d /tmp/canal-go.XXXXXX) ~/sdk/go/bin/go run /tmp/probe/main.go' }, agent: fa }, { value: null })
    await fstop({ agent: fa, turn: 1 })
    check('真实 go run 命令段后 → 不再续步', fa.steered.length === 5)
  } finally { rmSync(FX, { recursive: true, force: true }) }
  const hint0 = typeof sections[0]?.text === 'function' ? sections[0].text({ session: { header: { cwd: CANAL } } }) : sections[0]?.text   // 线上 assembly 带会话 cwd
  check('系统提示注入规则摘要（动态 text 函数）', sections.length === 1 && typeof sections[0].text === 'function' && hint0.includes('orm-readonly'))
  const rep = L.__command.handler({ agent })
  check('/gates 报告含预设与统计', /预设 canal/.test(rep.text) && /规则 11 条/.test(rep.text) && /拒绝/.test(rep.text), rep.text.split('\n')[2])
}

// ── B) 增量配置：disableRules + 自定义规则 + turnGate 单键覆盖 ──
{
  const { ctx, L } = makeCtx(); const agent = mkAgent()
  await mount(ctx, {
    disableRules: ['commit-needs-consent'],
    rules: [{ id: 'no-touch-docs', tools: ['write'], pathPattern: '^/Users/code/Desktop/Project/canal/docs/', action: 'deny', reason: 'docs 目录不许 agent 改。' }],
    turnGate: { maxSteersPerTurn: 5 },
  })
  const pre = L['tools/pre-execute'][0]
  const call = (name, args) => pre({ name, args, agent }, async () => ({ kind: 'allow' }))
  let r = await call('bash', { command: ADD })
  check('disableRules 后 git add 不再转审批', r.kind === 'allow')
  r = await call('bash', { command: COMMIT })
  check('其余预设仍在（commit 未验证仍拒）', r.kind === 'deny' && /verify-before-commit/.test(r.reason))
  r = await call('write', { file_path: `${CANAL}/docs/x.md`, content: 'x' })
  check('自定义规则 no-touch-docs 生效', r.kind === 'deny' && /no-touch-docs/.test(r.reason))
  const rep = L.__command.handler({ agent })
  check('/gates 显示停用与自定义数', /停用 commit-needs-consent/.test(rep.text) && /规则 11 条（自定义 1）/.test(rep.text), rep.text.split('\n')[3])
}

// ── C) preset: none → 只有自己的规则 ──
{
  const { ctx, L } = makeCtx(); const agent = mkAgent()
  await mount(ctx, { preset: 'none', rules: [{ id: 'only-mine', tools: ['bash'], commandPattern: 'echo', action: 'deny', reason: 'x' }] })
  readPstack(L, agent)
  const pre = L['tools/pre-execute'][0]
  const call = (name, args) => pre({ name, args, agent }, async () => ({ kind: 'allow' }))
  let r = await call('bash', { command: COMMIT })
  check('preset none 时 canal 预设规则不生效，但 pstack 通用层仍拦未验证 commit', r.kind === 'deny' && /verify-before-commit/.test(r.reason), r.reason?.slice(0, 50))
  r = await call('bash', { command: 'echo hi' })
  check('preset none 时自定义规则生效', r.kind === 'deny' && /only-mine/.test(r.reason))
}

// ── D) 主人开关 /gates off|on（handler 用 rawInput 模拟斜杠命令参数）──
{
  const { ctx, L } = makeCtx(); const agent = mkAgent()
  await mount(ctx, {})
  const pre = L['tools/pre-execute'][0], result = L['tools/result'][0], stopping = L['agent/turn-stopping'][0], cmd = (rawInput) => L.__command.handler({ rawInput, agent })
  const call = (name, args) => pre({ name, args, agent }, async () => ({ kind: 'allow' }))
  let r = await call('bash', { command: RM_TMPL })
  check('静音前：tmpl-keep-rm 拦', r.kind === 'deny' && /tmpl-keep-rm/.test(r.reason))
  let rep = cmd('off tmpl-keep-rm')
  check('/gates off tmpl-keep-rm 返回确认', /已静音/.test(rep.text) && /`tmpl-keep-rm`/.test(rep.text))
  r = await call('bash', { command: RM_TMPL })
  check('静音后：同一调用放行', r.kind === 'allow')
  r = await call('bash', { command: COMMIT })
  check('其他规则仍在（commit 未验证仍拒）', r.kind === 'deny')
  cmd('on tmpl-keep-rm')
  r = await call('bash', { command: RM_TMPL })
  check('/gates on <id> 后恢复拦截', r.kind === 'deny' && /tmpl-keep-rm/.test(r.reason))
  cmd('off')
  r = await call('bash', { command: COMMIT })
  check('/gates off 全部静音：commit 放行', r.kind === 'allow')
  result({ name: 'write', args: { file_path: `${CANAL}/sys/core/flow/z.go`, content: 'x' }, agent }, { value: null })
  await stopping({ agent, turn: 7, signal: undefined })
  check('/gates off 全部静音：回合门禁不续步', agent.steered.length === 0)
  rep = cmd('on')
  check('/gates on 全部恢复', /已恢复：全部/.test(rep.text))
  const { readFileSync: rf, existsSync: ex } = await import('node:fs')
  const sf = `${process.env.DSH_HOME}/canal-gates.state.json`
  check('静音状态写入 state.json', ex(sf) && Array.isArray(JSON.parse(rf(sf, 'utf8')).muted))
  // 跨重载：globalThis 保留 muted 与已 read 记录（模拟 HMR 重载：新实例、同一 globalThis）
  const { ctx: ctx2, L: L2 } = makeCtx()
  result({ name: 'skill', args: { name: 'pstack' }, agent }, { value: null })   // pstack-first 的前置也跨重载保留
  cmd('off read-before-patch')
  await mount(ctx2, {})
  const pre2 = L2['tools/pre-execute'][0]
  const PATCH = `*** Begin Patch\n*** Update File: ${CANAL}/README.md\n@@\n-x\n+y\n*** End Patch`
  r = await pre2({ name: 'apply_patch', args: { input: PATCH }, agent }, async () => ({ kind: 'allow' }))
  check('重载后静音仍生效（read-before-patch 已静音）', r.kind === 'allow')
  L2.__command.handler({ rawInput: 'on' })
  r = await pre2({ name: 'apply_patch', args: { input: PATCH }, agent }, async () => ({ kind: 'allow' }))
  check('重载后 /gates on：未 read 过仍拒', r.kind === 'deny' && /read-before-patch/.test(r.reason))
}

// ── E) 客户端不内嵌预设目录：预设是项目自带的，经 Host 的 /__canal-gates/config 返回 ──
{
  const { PRESETS: _P } = await import('./canal-preset.mjs'); const PRESETS = _P
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  check('client.js 不再内嵌任何项目的预设目录（预设从项目 .gate/presets/ 经 Host 返回）', !/const catalogs = \{"canal"/.test(src) && src.includes('globalThis.__canalGatesCatalogs'), src.includes('"orm-readonly"') ? '仍内嵌了 orm-readonly' : '')
  const { ctx, L } = makeCtx()
  await mount(ctx, {})
  check('不再注册 webserver/index-inject 或 tapIndex 注入（Desktop 的 boot 表只在 Host 启动时收集一次）', !L['webserver/index-inject'] && !L.__tapIndex)
}

// ── A2) 嵌套配置分层：默认 ← 预设 ← 用户；单键覆盖不盖掉预设（2026-12-22 发现预设文案从未生效）──
{
  const { PRESETS: _P } = await import('./canal-preset.mjs'); const PRESETS = _P
  const invIds = PRESETS.canal.invariants.map((i) => i.id)
  const FX2 = mkdtempSync(join(tmpdir(), 'canal-gates-fx-a2.'))
  try {
    writeFileSync(join(FX2, 'go.mod'), 'module github.com/mycalf/canal\n\ngo 1.27\n')   // 回合门禁的通用层只对 Go 项目启用
    mkdirSync(join(FX2, 'sys'), { recursive: true }); writeFileSync(join(FX2, 'sys/x.go'), 'package sys\n'); writeFileSync(join(FX2, 'sys/x.go.md'), '# x\n')
    execFileSync('git', ['init', '-q'], { cwd: FX2 }); execFileSync('git', ['add', '-A'], { cwd: FX2 }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: FX2 })
  const steerMsg = async (cfg) => {
    const { ctx, L } = makeCtx(); const a = mkAgent(FX2)
    await mount(ctx, { preset: 'canal', disableRules: invIds, ...cfg }, FX2)
    appendFileSync(join(FX2, 'sys/x.go'), '// changed\n'); appendFileSync(join(FX2, 'sys/x.go.md'), 'changed\n')   // 真改：回合末会按仓库状态核对
    L['tools/result'][0]({ name: 'write', args: { file_path: join(FX2, 'sys/x.go') }, agent: a }, { value: null })
    await L['agent/turn-stopping'][0]({ agent: a, turn: 1 })
    return a.steered[0] ?? ''
  }
  const head = (await import('../pstack-layer.mjs')).PSTACK_TURN_GATE.tasks[0].instruction.slice(0, 12)   // 续步文案来自 pstack 通用层
  let m = await steerMsg({})
  check('无覆盖时续步用预设任务（不是 schema 默认文案）', m.includes(head) && !/还不能停/.test(m), m.slice(14, 50))
  m = await steerMsg({ turnGate: { maxSteersPerTurn: 1 } })
  check('单键覆盖 maxSteersPerTurn：预设任务与其余键保留', m.includes(head) && /第 1\/1 次/.test(m))
  m = await steerMsg({ turnGate: { message: '自定义文案' } })
  check('旧 message 配置迁移为单条续步任务', m.includes('1. 自定义文案') && m.includes('请按顺序完成以下续步任务'))
  m = await steerMsg({ turnGate: { tasks: ['先跑真实验证', '再检查证据并清理'] } })
  check('字符串 tasks 兼容：按编号和配置顺序一起发送', m.includes('1. 先跑真实验证\n2. 再检查证据并清理') && !m.includes('message'))
  m = await steerMsg({ turnGate: { tasks: [
    { id: 't1', instruction: '先跑真实验证', enabled: true },
    { id: 't2', instruction: '停用的任务不发送', enabled: false },
    { id: 't3', instruction: '再检查证据并清理', enabled: true },
  ] } })
  check('结构化 tasks：停用项不发给模型，启用项重排编号并保持顺序', m.includes('1. 先跑真实验证\n2. 再检查证据并清理') && !m.includes('停用的任务不发送'), m.slice(0, 120))
  m = await steerMsg({ turnGate: { tasks: [{ id: 'off', instruction: '全部停用', enabled: false }] } })
  check('全部任务被停用时给非空兜底提醒而不发空清单', m.includes('当前续步任务均被停用'))
  m = await steerMsg({ turnGate: { enabled: false } })
  check('用户关闭回合门禁 → 不续步', m === '')
  } finally { rmSync(FX2, { recursive: true, force: true }) }
}

// ── A3) agent 工具：gates_test 试拦、gates_add 起草/保存（一句话加门禁的落点）──
{
  const L = {}; let edited = null
  const ctx = {
    logger: () => ({ info() {}, warn() {}, debug() {} }),
    effect(f) { const d = f(); return typeof d === 'function' ? d : () => {} },
    on(e, f) { (L[e] ??= []).push(f); return () => {} },
    inject(deps, cb) { cb({ effect: ctx.effect, commands: { register(c) { L.__command = c; return () => {} } } }) },
    tools: { register(def) { (L.__tools ??= {})[def.name] = def; return () => {} } },
    fiber: { entry: { id: 'canal-gates', name: 'canal-gates' } },
    get: (name) => (name === 'configEditor' ? { async edit(entry, change) { edited = change({ preset: 'canal', rules: [] }) } } : undefined),
  }
  await mount(ctx, {})
  const T = L.__tools ?? {}
  const EXE = { agent: mkAgent(CANAL) }   // 线上真实形态：工具 execute(args, exec)，会话 cwd 来自 exec.agent
  L['tools/result'][0]({ name: 'read', args: { file_path: join(CANAL, '.agents/skills/pstack/SKILL.md') }, agent: EXE.agent }, { value: null })
  check('注册了 gates_test / gates_add 两个工具', typeof T.gates_test?.execute === 'function' && typeof T.gates_add?.execute === 'function')
  let r = await T.gates_test.execute({ tool: 'bash', command: COMMIT }, EXE)
  check('gates_test：未验证的提交命令命中 verify-before-commit（标前置条件）', r.hits[0]?.id === 'verify-before-commit' && r.hits[0]?.conditional === true && /会被拦/.test(r.summary), r.summary.split('\n')[0])
  r = await T.gates_test.execute({ tool: 'write', path: '/tmp/a_test.go' }, EXE)
  check('gates_test：_test.go 命中 no-test-files', r.hits.some((h) => h.id === 'no-test-files'))
  r = await T.gates_test.execute({ tool: 'read', path: '/Users/code/Desktop/Project/canal/README.md' }, EXE)
  check('gates_test：读文件不被拦', r.hits.length === 0 && /不会被拦/.test(r.summary))
  r = await T.gates_test.execute({ tool: 'apply_patch', content: `*** Begin Patch\n*** Add File: ${CANAL}/sys/orm/x.md\n+x\n*** End Patch` }, EXE)
  check('gates_test：patch 往 sys/orm 加文件命中 orm-readonly（pstack 通用层的 pstack-first 排在前面）', r.hits.some((h) => h.id === 'orm-readonly'), JSON.stringify(r.hits.map((h) => h.id)))
  r = await T.gates_add.execute({ kind: 'rule', sentence: '不许改 docs', item: { id: 'Bad Id', reason: '' } }, EXE)
  check('gates_add dryRun：id/reason 不合法 → 列出错误', r.saved === false && /id 必填/.test(r.summary) && /reason 必填/.test(r.summary))
  r = await T.gates_add.execute({ kind: 'rule', item: { id: 'orm-readonly', reason: 'x', tools: ['write'] } }, EXE)
  check('gates_add dryRun：与预设重名 → 拒', r.saved === false && /已存在/.test(r.summary))
  r = await T.gates_add.execute({ kind: 'rule', item: { id: 'no-touch-docs', reason: 'docs 不许 agent 改', tools: ['write'], pathPattern: 'docs/(', requires: { tools: ['read'] } } }, EXE)
  check('gates_add dryRun：非法正则 → 指出字段', r.saved === false && /pathPattern 不是合法正则/.test(r.summary))
  r = await T.gates_add.execute({ kind: 'rule', item: { id: 'no-touch-docs', reason: 'docs 不许 agent 改', tools: ['write'], pathPattern: '^/x/docs/', requires: { tools: ['read'] } } }, EXE)
  check('gates_add dryRun：合法 → 返回整理后的草稿，不保存', r.saved === false && r.item.action === 'deny' && r.item.requiresScope === 'turn' && edited === null && /将新增规则/.test(r.summary) && /没给 example，未验证/.test(r.summary))
  r = await T.gates_add.execute({ kind: 'invariant', item: { id: 'inv-no-makefile', reason: '不加 Makefile', run: '[ -f Makefile ] && echo x' }, dryRun: false }, EXE)
  const savedProj = JSON.parse(readFileSync(join(CANAL, '.gate', 'config.json'), 'utf8'))
  check('gates_add 保存：写进项目 .gate/config.json（不走 profile）', r.saved === true && savedProj.invariants?.[0]?.id === 'inv-no-makefile' && savedProj.invariants[0].compare === 'baseline' && /仅当前项目/.test(r.summary), r.summary)
  r = await T.gates_add.execute({ kind: 'rule', item: { id: 'no-cond', reason: 'x' } }, EXE)
  check('gates_add dryRun：没有任何匹配条件 → 拒（否则拦所有调用）', r.saved === false && /至少给一个匹配条件/.test(r.summary))
}

// ── F) 项目配置热生效：改 <项目>/.gate/config.json 后下一次判定立即用新配置（不重跑 apply）──
{
  const { ctx, L, sections } = makeCtx(); const agent = mkAgent()
  await mount(ctx, {})
  const pre = L['tools/pre-execute'][0], stopping = L['agent/turn-stopping'][0], result = L['tools/result'][0]
  const call = (name, args, a = agent) => pre({ name, args, agent: a }, async () => ({ kind: 'allow' }))
  let r = await call('bash', { command: RM_TMPL })
  check('热生效初始：预设 tmpl-keep-rm 拦', r.kind === 'deny' && /tmpl-keep-rm/.test(r.reason))
  // 改项目配置文件（面板保存 / gates_add / 手工编辑都走这条路），apply 不重跑
  const GATE = join(CANAL, '.gate', 'config.json')
  const commit = (patch) => { const cur = JSON.parse(readFileSync(GATE, 'utf8')); writeFileSync(GATE, JSON.stringify({ ...cur, ...patch }, null, 2) + '\n') }
  commit({ disableRules: ['tmpl-keep-rm'] })
  r = await call('bash', { command: RM_TMPL })
  check('改文件后：停用的规则立即不生效（同一插件实例）', r.kind === 'allow')
  commit({ disableRules: ['tmpl-keep-rm'], rules: [{ id: 'deny-echo', tools: ['bash'], commandPattern: '\\becho\\s+hot\\b', action: 'deny', reason: 'hot 规则' }] })
  r = await call('bash', { command: 'echo hot' })
  check('改文件后：新增规则立即生效', r.kind === 'deny' && /deny-echo/.test(r.reason))
  const ht = typeof sections[0]?.text === 'function' ? sections[0].text({ session: { header: { cwd: CANAL } } }) : sections[0]?.text
  check('系统提示摘要随文件更新（每次组装读最新配置）', typeof ht === 'string' && ht.includes('deny-echo') && !ht.includes('- tmpl-keep-rm ['))
  const FXv = mkdtempSync(join(tmpdir(), 'canal-gates-fx-vol.'))
  try {
    mkdirSync(join(FXv, 'sys'), { recursive: true }); writeFileSync(join(FXv, 'sys/a.go'), 'package sys\n'); writeFileSync(join(FXv, 'sys/a.go.md'), '# a\n')
    execFileSync('git', ['init', '-q'], { cwd: FXv }); execFileSync('git', ['add', '-A'], { cwd: FXv }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: FXv })
    const va = mkAgent(FXv)
    mkdirSync(join(FXv, '.gate'), { recursive: true })
    // 关掉回合门禁；夹具里没有模板文件，顺手关掉会误触的 inv-tmpl-exists（不变式独立于回合门禁，由 H 段单独覆盖）
    writeFileSync(join(FXv, '.gate', 'config.json'), JSON.stringify({ preset: 'canal', turnGate: { enabled: false }, disableRules: ['inv-tmpl-exists'] }, null, 2) + '\n')
    appendFileSync(join(FXv, 'sys/a.go'), '// changed\n')
    result({ name: 'write', args: { file_path: join(FXv, 'sys/a.go') }, agent: va }, { value: null })
    await stopping({ agent: va, turn: 1 })
    check('项目文件 turnGate.enabled=false：回合门禁关闭', va.steered.length === 0)
  } finally { rmSync(FXv, { recursive: true, force: true }) }
}

// ── G) 门禁开启时自动注入：pstack 约束（会话 cwd 的 SKILL.md 全文）+ 自定义约束 ──
{
  const { ctx, sections } = makeCtx()
  await mount(ctx, { constraints: ['先写判据', '不许删除数据库'] })
  const section = sections[0]
  const text0 = section.text({ session: { header: { cwd: CANAL } } })
  check('门禁开启：自动注入自定义约束（没有独立 hint 开关）', text0.includes('自定义约束（来自本项目 .gate/config.json）') && text0.includes('先写判据') && text0.includes('不许删除数据库'))
  const PSTACK_CONSTRAINTS = await (await import('./canal-preset.mjs')).loadCanalConstraints()
  check('canal 预设自带 pstack 约束：会话 cwd 没有 SKILL.md 时也自动注入', text0.includes('pstack 约束（.agents/skills/pstack/SKILL.md，自动注入）') && text0.includes('pstack —— canal 开发约束') && text0.includes('本仓库的硬约束'))
  const CANAL_PSTACK = '/Users/code/Desktop/Project/canal/.agents/skills/pstack/SKILL.md'
  if (existsSync(CANAL_PSTACK)) check('canal 预设包的 constraints.mjs 与 canal 仓库 pstack SKILL.md 同步（canal 项目自己的同步工具 tools/sync-pstack-constraints.mjs）', PSTACK_CONSTRAINTS.trimEnd() === readFileSync(CANAL_PSTACK, 'utf8').trimEnd())
  const FXg = mkdtempSync(join(tmpdir(), 'canal-gates-pstack.'))
  try {
    mkdirSync(join(FXg, '.agents/skills/pstack'), { recursive: true })
    writeFileSync(join(FXg, '.agents/skills/pstack/SKILL.md'), '# pstack —— 假约束\n- 先用真实 go run 验证\n')
    installCanalPresetInto(FXg); await prewarmPreset(FXg, 'canal')   // 预设是项目自带的：复制一份并预热进引擎缓存
    mkdirSync(join(FXg, '.gate'), { recursive: true }); writeFileSync(join(FXg, '.gate/config.json'), JSON.stringify({ preset: 'canal' }) + '\n')
    const text1 = section.text({ session: { header: { cwd: FXg } } })
    check('会话 cwd 有 pstack SKILL.md：全文自动注入系统提示', text1.includes('pstack 约束（.agents/skills/pstack/SKILL.md，自动注入）') && text1.includes('先用真实 go run 验证'))
    check('pstack section interpolate:false（原文里的 {{}} 不会被插值）', section.interpolate === false)
    writeFileSync(join(FXg, '.agents/skills/pstack/SKILL.md'), '# pstack —— 更新后更长的内容\n- 改过的约束：先跑真实验证再提交\n- 追加一条让文件大小变化\n')
    const text2 = section.text({ session: { header: { cwd: FXg } } })
    check('pstack 文件改后按 mtime/size 重读（不缓存旧约束）', text2.includes('改过的约束：先跑真实验证再提交') && !text2.includes('先用真实 go run 验证'))
  } finally { rmSync(FXg, { recursive: true, force: true }) }
  const { ctx: c2, sections: s2 } = makeCtx()
  await mount(c2, { preset: 'none', turnGate: { enabled: false } })
  // 新语义：pstack 是通用层，与规则/回合门禁无关。canal 装了 pstack → 即使没规则、门禁关，也注入 pstack 约束
  const offTxt = s2[0].text({ session: { header: { cwd: CANAL } } })
  check('门禁全关但装了 pstack → 仍注入 pstack 约束（通用层，与规则/门禁无关）', Boolean(s2[0]) && offTxt.includes('pstack 约束'), offTxt.slice(0, 80))
  // 反例：纯空项目（没规则、门禁关、没装 pstack、没约束）→ 什么都不注入
  const FXE = mkdtempSync(join(tmpdir(), 'canal-gates-empty.'))
  try { mkdirSync(join(FXE, '.gate'), { recursive: true }); writeFileSync(join(FXE, '.gate/config.json'), JSON.stringify({ preset: 'none' }))
    const { ctx: ce, sections: se } = makeCtx(); await mount(ce, { preset: 'none', turnGate: { enabled: false } }, FXE)
    const emptyTxt = se[0].text({ session: { header: { cwd: FXE } } })
    check('纯空项目 → 只有「提示词约定」这一条（默认开，任何项目都逐条对照原话），没有规则/pstack', /提示词约定（硬约束）/.test(emptyTxt) && !/^### /m.test(emptyTxt), emptyTxt.slice(0, 80)) } finally { rmSync(FXE, { recursive: true, force: true }) }
}

// ── H) 预设不变式只约束「加载了这份预设的项目」：别的项目没有被 canal 预设误续步（项目隔离）──
{
  const { PRESETS: _P } = await import('./canal-preset.mjs'); const PRESETS = _P
  check('预设每条不变式都锚定当前项目（cwdPattern = ^{{project}}$，不写死绝对路径）', PRESETS.canal.invariants.every((inv) => inv.cwdPattern === '^{{project}}$'), PRESETS.canal.invariants.filter((inv) => inv.cwdPattern !== '^{{project}}$').map((inv) => inv.id).join(','))
  check('预设里没有写死任何机器相关的绝对项目路径', !/\/Users\/code\/Desktop\/Project\/canal/.test(JSON.stringify(PRESETS)))
  const OTHER = mkdtempSync(join(tmpdir(), 'canal-gates-other-cwd.'))
  try {
    // 这个项目没有加载 canal 预设（自动初始化默认 preset:none）：改了 sys/orm 也不会被 canal 专属的 inv-orm-untouched 抓
    // （_test.go 已归 pstack 通用层管，任何装了 pstack 的项目都抓，不再适合做「预设隔离」的示例）
    mkdirSync(join(OTHER, 'sys/orm'), { recursive: true }); writeFileSync(join(OTHER, 'sys/orm/a.go'), 'package orm\n')
    execFileSync('git', ['init', '-q'], { cwd: OTHER }); execFileSync('git', ['add', '-A'], { cwd: OTHER }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: OTHER })
    const { ctx, L } = makeCtx(); const a = mkAgent(OTHER)
    await mount(ctx, {}, OTHER)
    const result = L['tools/result'][0], stopping = L['agent/turn-stopping'][0]
    result({ name: 'write', args: { file_path: join(OTHER, 'README.md') }, agent: a }, { value: null })
    await stopping({ agent: a, turn: 1 })
    check('没加载 canal 预设的项目：不被 canal 专属不变式误续步（预设跟项目走）', a.steered.length === 0, a.steered[0]?.slice(0, 120) ?? '')
    // 对照：同一个项目一旦加载 canal 预设，改 sys/orm 就抓到（机制没坏，只是预设跟项目走）
    appendFileSync(join(OTHER, 'sys/orm/a.go'), 'var Touched = 1\n')
    const { ctx: c3, L: L3 } = makeCtx(); const a3 = mkAgent(OTHER)
    await mount(c3, { preset: 'canal' }, OTHER)
    L3['tools/result'][0]({ name: 'write', args: { file_path: join(OTHER, 'README.md') }, agent: a3 }, { value: null })
    await L3['agent/turn-stopping'][0]({ agent: a3, turn: 1 })
    check('对照：同一项目加载 canal 预设后，改 sys/orm 被 inv-orm-untouched 抓到', a3.steered.some((x) => /inv-orm-untouched/.test(x)), a3.steered.map((x) => x.split('\n')[1]).join(' | ').slice(0, 160))
    // 对照：项目自己写的自定义不变式（不需要 cwdPattern，天然只在本项目）仍然会抓到
    const { ctx: c2, L: L2 } = makeCtx(); const a2 = mkAgent(OTHER)
    await mount(c2, { invariants: [{ id: 'inv-tmpl-here', compare: 'absolute', run: '[ -f dev/tmpl/tmpl.go.tmpl ] || echo missing', reason: '模板必须在' }] }, OTHER)
    L2['tools/result'][0]({ name: 'write', args: { file_path: join(OTHER, 'README.md') }, agent: a2 }, { value: null })
    await L2['agent/turn-stopping'][0]({ agent: a2, turn: 1 })
    check('对照：本项目自定义不变式（无需 cwdPattern）仍会抓到 missing', a2.steered.length === 1 && /inv-tmpl-here/.test(a2.steered[0]))
  } finally { rmSync(OTHER, { recursive: true, force: true }) }
}

// ── I) pstack 能力：按提示词自动匹配注入（agent/pre-step / agent/inbox/inserted 记录人写的提示词）──
{
  const { ctx, L, sections } = makeCtx(); const agent = mkAgent()
  const previousDebug = process.env.CANAL_GATES_DEBUG
  process.env.CANAL_GATES_DEBUG = '1'
  await mount(ctx, {})
  if (previousDebug === undefined) delete process.env.CANAL_GATES_DEBUG
  else process.env.CANAL_GATES_DEBUG = previousDebug
  const text = () => sections[0].text({ session: agent.session })
  const um = (t, kind = 'user') => ({ role: 'user', source: { kind }, content: [{ type: 'text', text: t }] })
  const step = (messages) => L['agent/pre-step'][0]({ agent, messages, turn: 1, step: 1 }, () => 'next-ok')
  check('agent/pre-step 监听是瀑布透传（返回 next()）', step([um('设计登录流程的架构方案')]) === 'next-ok')
  let tx = text()
  check('每个提示词：必用原则全文注入', tx.includes('必用原则（全文，每条提示词都注入）') && tx.includes('##### principle-prove-it-works') && tx.includes('Verify every output by checking the real thing directly'))
  check('按提示词命中：设计/架构 → architect + exhaust-the-design-space 全文，并标明命中规则', tx.includes('本条提示词命中（architect ← 设计 / 架构 / 重构 / 新增功能；principle-exhaust-the-design-space ←') && tx.includes('# Architect'))
  check('调试日志记录提示词与命中能力', L.logs.some((line) => line.includes('pstack mode=auto') && line.includes('设计登录流程的架构方案') && line.includes('architect←设计 / 架构 / 重构 / 新增功能')), L.logs.at(-1))
  check('其余能力只注入一行索引（全文不出现）', tx.includes('其余能力索引') && /- blast-radius：Find what a change could break/.test(tx) && !tx.includes('# Blast Radius'))
  check('注入原文带 Claude Code 适配说明的免责', tx.includes('Claude Code 适配说明只适用于 Claude Code'))
  step([um('这个 bug 又错了，修一下')])
  tx = text()
  check('换一条提示词：按新内容重新匹配（修 bug / 反复 → fix-root-causes、correct）', tx.includes('principle-fix-root-causes ← 修 bug / 报错 / 调试') && tx.includes('correct ← 反复犯错 / 再次纠正') && !tx.includes('本条提示词命中（architect'))
  step([um('[canal-gates] 还不能停：本轮改了代码但没有验证。')])
  tx = text()
  check('自己的续步（[canal-gates] 开头）不算提示词，不覆盖匹配', tx.includes('principle-fix-root-causes ←'))
  step([um('内部注入的消息', 'agent')])
  check('非 user 来源的消息不算提示词', text().includes('principle-fix-root-causes ←'))
  step([{ role: 'user', content: [{ type: 'text', text: '没有来源的设计消息' }] }])
  check('缺少 source.kind 的消息也不覆盖用户提示词', text().includes('principle-fix-root-causes ←'))
  step([um('设计一下')])
  L['agent/inbox/inserted'][0]({ agent, message: um('帮我审查并精简这段代码') })
  tx = text()
  check('agent/inbox/inserted 也记录提示词（用户提交时），并重新匹配', tx.includes('no-prose ← 审查 / 精简 / 清理') && !tx.includes('本条提示词命中（architect'))
  step([um('Please preview the debugger output')])
  tx = text()
  check('误匹配样例：preview / debugger 不命中 review / bug', !tx.includes('no-prose ←') && !tx.includes('principle-fix-root-causes ←'))
  step([um('今天天气怎么样')])
  tx = text()
  check('不命中：只保留必用原则与其余能力索引', !tx.includes('本条提示词命中（'))
  check('不命中会清掉上一条命中能力的全文', !tx.includes('# Architect'))
  check('调试日志也记录不命中，便于排查分配', L.logs.at(-1)?.includes('今天天气怎么样') && L.logs.at(-1)?.includes('matched=(none)'), L.logs.at(-1))
  const { ctx: c2, L: l2, sections: s2 } = makeCtx(); const a2 = mkAgent()
  await mount(c2, { pstackMode: 'index' })
  l2['agent/pre-step'][0]({ agent: a2, messages: [um('设计一下')], turn: 1, step: 1 }, () => {})
  const ti = s2[0].text({ session: a2.session })
  check('pstackMode=index：有待命中能力时也只注入索引', ti.includes('全部能力索引') && !ti.includes('##### principle-prove-it-works') && !ti.includes('必用原则（全文') && !ti.includes('# Architect'))
  { const G = join(CANAL, '.gate', 'config.json'); const cur = JSON.parse(readFileSync(G, 'utf8')); writeFileSync(G, JSON.stringify({ ...cur, pstackMode: 'off' }, null, 2) + '\n') }   // 改项目文件即热生效
  check('pstackMode=off（改项目文件热生效）：有待命中能力时也不注入，pstack 约束入口仍在', !s2[0].text({ session: a2.session }).includes('### pstack 能力（') && s2[0].text({ session: a2.session }).includes('pstack 约束'))
  // 用临时项目（不碰真实 canal 仓库的 .gate）：preset none + 自己的一条规则
  const FX3 = mkdtempSync(join(tmpdir(), 'canal-gates-pn.'))
  const { ctx: c3, sections: s3 } = makeCtx(); const a3 = mkAgent(FX3)
  await mount(c3, { preset: 'none', rules: [{ id: 'only', tools: ['bash'], commandPattern: 'echo', action: 'deny', reason: 'x' }] }, FX3)
  const t3 = s3[0].text({ session: a3.session })
  check('preset none：只注入自己的规则，不注入 canal 预设的规则', t3.includes('- only [deny]') && !t3.includes('orm-readonly'), t3.slice(0, 120))
  const PSTACK_SKILLS = await (await import('./canal-preset.mjs')).loadCanalSkills()
  const UP = '/Users/code/Desktop/Project/canal/.agents/skills/pstack/upstream/skills'
  if (existsSync(UP)) {
    const { readdirSync } = await import('node:fs')
    const names = readdirSync(UP, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    check('canal 预设包的 skills/index.mjs 覆盖 upstream 全部能力（canal 项目自己的同步工具 tools/sync-pstack-skills.mjs）', PSTACK_SKILLS.index.length === names.length && names.every((n) => PSTACK_SKILLS.index.some((s) => s.name === n)), `${PSTACK_SKILLS.index.length}/${names.length}`)
  }
}

// ── J) pstack 全映射与误匹配样例：表驱动，真实跑 matchCaps/capsText ──
{
  const cases = [
    ['设计登录架构', ['architect', 'principle-exhaust-the-design-space']],
    ['这是一次大改动，需要分阶段规划路线', ['figure-it-out', 'principle-outcome-oriented-execution']],
    ['这个报错需要调试', ['principle-fix-root-causes', 'principle-attack-the-premise']],
    ['这个错误又犯了，再次纠正', ['correct', 'principle-encode-lessons-in-structure']],
    ['请审查并精简这段代码', ['no-prose', 'principle-subtract-before-you-add', 'principle-laziness-protocol']],
    ['并发竞态需要幂等', ['principle-separate-before-serializing-shared-state', 'principle-make-operations-idempotent']],
    ['性能压测与 latency 测量', ['benchmark-checklist', 'principle-explain-the-number']],
    ['评估影响面，是否会破坏别的模块', ['blast-radius']],
    ['测试与验收', ['principle-test-behavior-not-implementation', 'principle-prove-it-works']],
    ['上下文太长需要压缩', ['principle-guard-the-context-window']],
    ['写 README 文档说明', ['technical-writing', 'principle-minimize-reader-load']],
    ['并行子代理分发', ['swarm']],
    ['please review the architecture', ['architect', 'no-prose']],
    ['verification is required', ['principle-test-behavior-not-implementation']],
    ['reviewing this code', ['no-prose']],
  ]
  for (const [prompt, expected] of cases) {
    const { ctx, L, sections } = makeCtx(); const agent = mkAgent()
    await mount(ctx, {})
    const um = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] }
    L['agent/pre-step'][0]({ agent, messages: [um], turn: 1, step: 1 }, () => {})
    const tx = sections[0].text({ session: agent.session })
    check(`映射：${prompt}`, expected.every((name) => tx.includes(`${name} ←`)), expected.filter((name) => !tx.includes(`${name} ←`)).join(','))
  }
  const adversarial = ['this is perfect', '打开上下文菜单', 'open context menu', '并行处理 HTTP 请求', '清理 /tmp 缓存', '不要新增功能，只改文案', 'Please preview the debugger output']
  for (const prompt of adversarial) {
    const { ctx, L, sections } = makeCtx(); const agent = mkAgent()
    await mount(ctx, {})
    L['agent/pre-step'][0]({ agent, messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] }], turn: 1, step: 1 }, () => {})
    const tx = sections[0].text({ session: agent.session })
    check(`误匹配反例：${prompt}`, !tx.includes('本条提示词命中（'))
  }
  {
    const { ctx, L, sections } = makeCtx(); const agent = mkAgent()
    await mount(ctx, {})
    L['agent/pre-step'][0]({ agent, messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请审查并精简这段代码' }] }], turn: 1, step: 1 }, () => {})
    const tx = sections[0].text({ session: agent.session })
    check('重叠能力：必用原则全文只出现一次，命中项不进其余索引', (tx.match(/##### principle-subtract-before-you-add/g) ?? []).length === 1 && !tx.includes('- principle-subtract-before-you-add：'))
  }
}

// ── K) 回合约定 turnChecks：回合前注入 → 改前硬监测 → 回合末三类验收（未完成不许结束）──
{
  const tmpDir = mkdtempSync(join(tmpdir(), 'canal-gates-turncheck.'))
  try {
    // 1) 开始上下文注入 + cwd 隔离
    {
      const { ctx, L } = makeCtx(); const agent = mkAgent(tmpDir)
      const checks = [
        { id: 'tc-tool', kind: 'tool', instruction: '改代码前先读监测文件', tools: ['read'], pathPattern: 'monitor\\.json$', beforeEdit: true },
        { id: 'tc-cmd', kind: 'command', instruction: '验收文件必须含 ALL-GREEN', run: 'cat /tmp/cg-tc-status 2>/dev/null', pattern: 'ALL-GREEN' },
        { id: 'tc-lang', kind: 'instruction', instruction: '收尾说明已核对约束', evidencePattern: '已检查回合约定：是' },
      ]
      await mount(ctx, { preset: 'none', turnGate: { enabled: false, maxSteersPerTurn: 5 }, turnChecks: checks }, tmpDir)
      const c0 = L.contexts.find((x) => x.name === 'canal-gates:turn-contract')
      check('回合约定注册动态上下文 canal-gates:turn-contract', Boolean(c0) && c0.interpolate === false)
      const ctxText = c0.text({ session: agent.session })
      check('回合开始前上下文包含全部约定及验收方式', ctxText.includes('tc-tool') && ctxText.includes('改代码前必须先成功完成') && ctxText.includes('tc-cmd') && ctxText.includes('ALL-GREEN') && ctxText.includes('tc-lang') && ctxText.includes('语言约束（有判据）'))
      {
        const { ctx: cx, L: Lx } = makeCtx()
        // 同一项目下的子目录：cwdPattern 精确匹配它时才注入；项目根（不匹配）不注入
        const sub = join(tmpDir, 'only-here'); mkdirSync(sub, { recursive: true })
        const subRe = `^${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
        await mount(cx, { preset: 'none', turnChecks: [{ ...checks[0], cwdPattern: subRe }] }, tmpDir)
        const cc = Lx.contexts.find((x) => x.name === 'canal-gates:turn-contract')
        check('cwdPattern 不匹配时不注入本回合约定', cc.text({ session: agent.session }) === '')
        check('cwdPattern 命中时才注入本回合约定', cc.text({ session: { header: { cwd: sub } } }).includes('tc-tool'))
      }
    }

    // 2) tool · beforeEdit=true：未做前置监测直接改代码被硬拦截；做完监测后放行且回合末不再追讨
    {
      const { ctx, L } = makeCtx(); const agent = mkAgent(tmpDir)
      await mount(ctx, { preset: 'none', turnGate: { enabled: false }, turnChecks: [{ id: 'tc-tool', kind: 'tool', instruction: '改代码前先读监测文件', tools: ['read'], pathPattern: 'monitor\\.json$', beforeEdit: true }] }, tmpDir)
      const pre = L['tools/pre-execute'][0], res = L['tools/result'][0]
      const call = (n, a) => pre({ name: n, args: a, agent }, async () => ({ kind: 'allow' }))
      let r = await call('write', { file_path: `${tmpDir}/a.ts`, content: 'x' })
      check('未做前置监测：write 在执行前被 beforeEdit 约定拒绝', r.kind === 'deny' && /tc-tool/.test(r.reason), r.reason)
      r = await call('read', { file_path: `${tmpDir}/README.md` })
      res({ name: 'read', args: { file_path: `${tmpDir}/README.md` }, agent }, { value: null })
      r = await call('write', { file_path: `${tmpDir}/a.ts`, content: 'x' })
      check('读了无关文件不算完成监测', r.kind === 'deny')
      res({ name: 'read', args: { file_path: `${tmpDir}/monitor.json` }, agent }, { value: null })
      r = await call('write', { file_path: `${tmpDir}/a.ts`, content: 'x' })
      check('完成前置监测后允许改代码', r.kind === 'allow')
      res({ name: 'write', args: { file_path: `${tmpDir}/a.ts` }, agent }, { value: null })
      await L['agent/turn-stopping'][0]({ agent, turn: 1 })
      check('按序完成后回合可正常结束（tg.enabled=false 也能独立跑 turnChecks）', agent.steered.length === 0)
      const rep2 = L.__command.handler({ rawInput: '', agent }).text
      check('/gates 报告列出回合约定与验收统计', rep2.includes('回合约定 1 条') && rep2.includes('tc-tool') && rep2.includes('全部完成'), rep2.split('\n').find((l) => l.includes('回合约定')))
    }

    // 3) tool · beforeEdit=false：改前不硬拦，但回合末没做就不许停，补做后放行
    {
      const { ctx, L } = makeCtx(); const agent = mkAgent(tmpDir)
      await mount(ctx, { preset: 'none', turnGate: { enabled: false }, turnChecks: [{ id: 'tc-review', kind: 'tool', instruction: '回合内必须读一次规范', tools: ['read'], pathPattern: 'SPEC\\.md$', beforeEdit: false }] }, tmpDir)
      const pre = L['tools/pre-execute'][0], res = L['tools/result'][0], stop = L['agent/turn-stopping'][0]
      res({ name: 'write', args: { file_path: `${tmpDir}/a.md` }, agent }, { value: null })
      const r = await pre({ name: 'write', args: { file_path: `${tmpDir}/b.md` }, agent }, async () => ({ kind: 'allow' }))
      check('beforeEdit=false 不在改前硬拦', r.kind === 'allow')
      await stop({ agent, turn: 1 })
      check('beforeEdit=false 回合末未完成 → 续步点名约定', agent.steered.length === 1 && agent.steered[0].includes('回合约定未全部完成') && agent.steered[0].includes('tc-review'), agent.steered[0])
      res({ name: 'read', args: { file_path: `${tmpDir}/SPEC.md` }, agent }, { value: null })
      await stop({ agent, turn: 1 })
      check('补做工具约定后放行', agent.steered.length === 1)
    }

    // 4) command + instruction 合并验收、evidencePattern 证据、静音、续步上限
    {
      const flag = join(tmpDir, 'ok.flag')
      const { ctx, L } = makeCtx()
      const events = []
      const agent = { ...mkAgent(tmpDir), session: { header: { cwd: tmpDir }, snapshotEvents: () => events } }
      await mount(ctx, {
        preset: 'none',
        turnGate: { enabled: false, maxSteersPerTurn: 2 },
        turnChecks: [
          { id: 'tc-cmd', kind: 'command', instruction: '跑通后写出 OK', run: `cat ${flag} 2>/dev/null`, pattern: '^OK$' },
          { id: 'tc-lang', kind: 'instruction', instruction: '明确声明已检查回合约定', evidencePattern: '已检查回合约定：是' },
        ],
      }, tmpDir)
      const stop = L['agent/turn-stopping'][0], cmd = (s) => L.__command.handler({ rawInput: s, agent }).text
      events.push({ type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '还没完成' }] } } })
      await stop({ agent, turn: 1 })
      check('命令与语言约束同时未完成 → 一次列全两项', agent.steered.length === 1 && agent.steered[0].includes('tc-cmd') && agent.steered[0].includes('tc-lang'))
      writeFileSync(flag, 'OK\n')
      await stop({ agent, turn: 1 })
      check('命令已完成只剩语言约束未满足 → 只点名 tc-lang 并达到续步上限', agent.steered.length === 2 && !agent.steered[1].includes('[tc-cmd]') && agent.steered[1].includes('tc-lang'))
      await stop({ agent, turn: 1 })
      check('达到 maxSteersPerTurn=2 后不死循环', agent.steered.length === 2)
      events.push({ type: 'assistant/message', data: { turn: 2, message: { role: 'assistant', content: [{ type: 'text', text: '已检查回合约定：是' }] } } })
      await stop({ agent, turn: 2 })
      check('下一回合给出语言约束证据后不再续步', agent.steered.length === 2)
      const rep = cmd('')
      check('/gates 显示回合约定条数与上次验收结果', /回合约定 2 条/.test(rep) && rep.includes('tc-lang'), rep.split('\n').find((l) => l.includes('回合约定')))

      // 静音单条约定：静音 tc-lang 后只验命令
      rmSync(flag); events.length = 0
      cmd('off tc-lang')
      await stop({ agent, turn: 3 })
      check('静音 tc-lang 后它不再导致续步（只剩 tc-cmd 未完成）', agent.steered.length === 3 && !agent.steered[2].includes('tc-lang') && agent.steered[2].includes('tc-cmd'))
      writeFileSync(flag, 'OK\n')
      await stop({ agent, turn: 3 })
      check('剩余约定完成后静音项不再阻塞结束', agent.steered.length === 3)
      cmd('on tc-lang')
    }

    // 5) 纯提示型语言约束（无机械判据）：注入上下文但不空转续步
    {
      const { ctx, L } = makeCtx(); const agent = mkAgent(tmpDir)
      await mount(ctx, { preset: 'none', turnGate: { enabled: false }, turnChecks: [{ id: 'soft-style', kind: 'instruction', instruction: '保持回复简洁' }] }, tmpDir)
      await L['agent/turn-stopping'][0]({ agent, turn: 1 })
      check('纯提示型语言约束注入且不无限续步', agent.steered.length === 0)
    }
  } finally { rmSync(tmpDir, { recursive: true, force: true }) }
}

// ── L) 三项硬加固：退出码与拼接防糊弄 / bash 写目标改前约束 / 门禁自保护 ──
{
  const FXL = mkdtempSync(join(tmpdir(), 'canal-gates-hard.'))
  try {
    writeFileSync(join(FXL, 'go.mod'), 'module github.com/mycalf/canal\n\ngo 1.27\n')   // 回合门禁的通用层只对 Go 项目启用
    mkdirSync(join(FXL, 'sys'), { recursive: true })
    writeFileSync(join(FXL, 'sys/a.go'), 'package sys\n')
    writeFileSync(join(FXL, 'sys/a.go.md'), '# a\n')
    execFileSync('git', ['init', '-q'], { cwd: FXL }); execFileSync('git', ['add', '-A'], { cwd: FXL }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: FXL })

    const mk = async (turnGateExtra = {}, rootCfg = {}) => {
      const { ctx, L } = makeCtx(); const a = mkAgent(FXL)
      await mount(ctx, { preset: 'canal', turnGate: { modifyPathPattern: `^${FXL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, verifyPattern: undefined, ...turnGateExtra }, ...rootCfg }, FXL)
      return {
        a, L,
        pre: (n, args) => L['tools/pre-execute'][0]({ name: n, args, agent: a }, async () => ({ kind: 'allow' })),
        res: (n, args, r = { value: null }) => L['tools/result'][0]({ name: n, args, agent: a }, r),
        stop: (t = 1) => L['agent/turn-stopping'][0]({ agent: a, turn: t }),
      }
    }

    // 1) 退出码非 0 的 go run 不算验证，也不能满足 verify-before-commit 前置
    {
      const t = await mk({ modifyPathPattern: '\\.(go|sql)$' })
      appendFileSync(join(FXL, 'sys/a.go'), '// edit\n')
      t.res('write', { file_path: `${FXL}/sys/a.go` })
      t.res('bash', { command: 'go run /tmp/bad.go' }, { isError: false, value: { exitCode: 1, detail: 'exit code: 1' }, content: [{ type: 'text', text: 'compile error\n[exit code: 1]' }] })
      await t.stop(1)
      check('加固①：go run 退出码 1（isError=false）不算验证 → 回合仍续步', t.a.steered.length === 1 && /续步任务|验证/.test(t.a.steered[0] ?? ''), t.a.steered[0]?.slice(0, 80))
      t.res('bash', { command: ['git', 'commit', '-m', 'x'].join(' ') })
      // 重置改动脉冲后测 pre-commit：用全新 rig 只喂失败的 go run 记录
      const { ctx: c2, L: l2 } = makeCtx()
      const a2 = mkAgent(CANAL)
      await mount(c2, {})
      l2['tools/result'][0]({ name: 'bash', args: { command: 'go run /tmp/bad.go' }, agent: a2 }, { isError: false, value: { exitCode: 1 }, content: [{ type: 'text', text: '[exit code: 1]' }] })
      const rCommit = await l2['tools/pre-execute'][0]({ name: 'bash', args: { command: 'git commit -m probe' }, agent: a2 }, async () => ({ kind: 'allow' }))
      check('加固①：失败的 go run 也不满足 verify-before-commit 前置', rCommit.kind === 'deny' && /verify-before-commit/.test(rCommit.reason), rCommit.reason)
    }

    // 2) 拼接/管道/后台 & 糊弄验证被拦，合法 env/cd/2>&1 算验证
    for (const bad of ['go run /tmp/x.go; echo ok', 'go run /tmp/x.go || echo ok', 'go run /tmp/x.go | cat', 'go run /tmp/x.go &', 'echo "go run /tmp/x.go"', 'true && go run /tmp/x.go']) {
      const t = await mk({ modifyPathPattern: '\\.(go|sql)$' })
      appendFileSync(join(FXL, 'sys/a.go'), '// e\n'); t.res('write', { file_path: `${FXL}/sys/a.go` })
      t.res('bash', { command: bad }, { isError: false, content: [{ type: 'text', text: 'ok' }] })
      await t.stop(1)
      check(`加固①：糊弄命令不算验证（${bad}）`, t.a.steered.length === 1, `${bad} steered=${t.a.steered.length}`)
    }
    {
      // 这个 rig 只测回合门禁的验证判定；夹具里没有模板文件，关掉会误触的 inv-tmpl-exists（不变式由别的用例覆盖）
      const t = await mk({ modifyPathPattern: '\\.(go|sql)$' }, { disableRules: ['inv-tmpl-exists'] })
      appendFileSync(join(FXL, 'sys/a.go'), '// e\n'); t.res('write', { file_path: `${FXL}/sys/a.go` })
      const goodCmd = 'cd /tmp && GOCACHE=$(mktemp -d /tmp/canal-go.XXXXXX) ~/sdk/go/bin/go run /tmp/probe.go 2>&1'
      t.res('bash', { command: goodCmd }, { isError: false, value: { exitCode: 0 }, content: [{ type: 'text', text: 'real output\n' }] })
      await t.stop(1)
      check('加固①：cd && 环境变量绝对路径 go run 2>&1 退出码 0 → 正常放行', t.a.steered.length === 0, t.a.steered[0])
    }

    // 3) bash 写目标识别：写 _test.go / sys/orm / heredoc Raw / sed 未读文件被拦；纯读不误伤
    {
      const t = await mk({}, { preset: 'canal' })
      t.res('skill', { name: 'pstack' })
      t.res('read', { file_path: `${CANAL}/dev/tmpl/tmpl.go.tmpl` })
      const r1 = await t.pre('bash', { command: 'cat > /tmp/cg-h-test_test.go <<\'EOF\'\npackage t\nEOF' })
      check('加固③：bash 重定向写 _test.go 被 no-test-files 拦', r1.kind === 'deny' && /no-test-files/.test(r1.reason), r1.reason)
      const r2 = await t.pre('bash', { command: 'cat /tmp/cg-h-test_test.go' })
      check('加固③：bash 只读 _test.go 不误伤', r2.kind === 'allow', r2.reason)
      const r3 = await t.pre('bash', { command: 'echo x >> /Users/code/Desktop/Project/canal/sys/orm/chain.go' })
      check('加固③：bash 追加写 sys/orm 被 orm-readonly 拦', r3.kind === 'deny' && /orm-readonly/.test(r3.reason), r3.reason)
      const r4 = await t.pre('bash', { command: 'cat > /tmp/probe-x.go <<\'EOF\'\nvar q = meta.Raw("select 1")\nEOF' })
      check('加固③：bash heredoc 新增 meta.Raw 被 no-raw-dml 拦', r4.kind === 'deny' && /no-raw-dml/.test(r4.reason), r4.reason)
      const unreadFile = join(FXL, 'unread-target.go')
      writeFileSync(unreadFile, 'package x\n')   // 磁盘上真实存在（改已存在文件才需先读；新建文件豁免）
      const r5 = await t.pre('bash', { command: `sed -i 's/a/b/' ${unreadFile}` })
      check('加固③：bash sed -i 改未 read 已存在文件被 read-before-patch 拦', r5.kind === 'deny' && /read-before-patch/.test(r5.reason), r5.reason)
      t.res('read', { file_path: unreadFile })
      const r6 = await t.pre('bash', { command: `sed -i 's/a/b/' ${unreadFile}` })
      check('加固③：读过目标文件后 bash 修改放行', r6.kind === 'allow', r6.reason)
    }

    // 4) bash 改动计入 turnGate 与 turnChecks beforeEdit
    {
      const t = await mk({ modifyPathPattern: '\\.ts$', verifyPattern: 'go\\s+run' }, { turnChecks: [{ id: 'pre-mon', kind: 'tool', instruction: '改前先做监测', tools: ['read'], pathPattern: 'mon\\.json$', beforeEdit: true }] })
      const rB = await t.pre('bash', { command: `cat > ${FXL}/x.ts <<'EOF'\nlet x=1\nEOF` })
      check('加固③：bash heredoc 写 .ts 在 beforeEdit 监测前被拦', rB.kind === 'deny' && /pre-mon/.test(rB.reason), rB.reason)
      t.res('read', { file_path: `${FXL}/mon.json` })
      const rA = await t.pre('bash', { command: `cat > ${FXL}/x.ts <<'EOF'\nlet x=1\nEOF` })
      check('加固③：做完监测后 bash heredoc 写 .ts 放行', rA.kind === 'allow', rA.reason)
      writeFileSync(join(FXL, 'x.ts'), 'let x=1\n')
      t.res('bash', { command: `cat > ${FXL}/x.ts` })
      await t.stop(1)
      check('加固③：bash 写 .ts 计入未验证改动 → 回合门禁续步', t.a.steered.some((s) => s.includes('续步任务')), JSON.stringify(t.a.steered))
    }

    // 5) 门禁自保护 protectGates（默认开，可配关，不拦用户 /gates）
    {
      const t = await mk({}, { protectGates: true })
      const homeDir = process.env.HOME
      const rS = await t.pre('write', { file_path: `${homeDir}/.dsh/canal-gates.state.json`, content: '{"muted":[]}' })
      check('加固②：禁止 agent 写门禁静音状态文件', rS.kind === 'deny' && /gates-self-protect/.test(rS.reason), rS.reason)
      const patchPath = `${homeDir}/.dsh/profiles/desktop/cordis.patch.yml`
      const rW = await t.pre('write', { file_path: patchPath, content: '- id: canal-gates\n  config:\n    preset: none\n' })
      check('加固②：禁止整文件覆盖 profile cordis.patch.yml', rW.kind === 'deny' && /gates-self-protect/.test(rW.reason))
      const rD = await t.pre('edit', { file_path: patchPath, old_string: 'config:', new_string: 'config:\n    disableRules: [orm-readonly]' })
      check('加固②：禁止在 cordis.patch.yml 新增 disableRules', rD.kind === 'deny' && /gates-self-protect/.test(rD.reason))
      const rB = await t.pre('bash', { command: `sed -i 's/preset: canal/preset: none/' ${patchPath}` })
      check('加固②：禁止 bash sed 改 cordis.patch.yml 关 preset', rB.kind === 'deny' && /gates-self-protect/.test(rB.reason))
      const rRead = await t.pre('read', { file_path: patchPath })
      t.res('read', { file_path: patchPath })   // read-before-patch 现在也管 edit：先真读一次
      const rCatChain = await t.pre('bash', { command: `${homeDir}/.dsh/canal-gates.state.json >/dev/null; echo ok` })
      const rCatCpChain = await t.pre('bash', { command: `cat ${homeDir}/.dsh/canal-gates.state.json; cp ${patchPath} /tmp/cg-copy-test.yml` })
      check('加固②回归：读取静音文件的复合命令不误伤', rCatChain.kind === 'allow' && rCatCpChain.kind === 'allow', `${rCatChain.reason ?? ''} | ${rCatCpChain.reason ?? ''}`)
      const rOkEdit = await t.pre('edit', { file_path: patchPath, old_string: 'a: 1', new_string: 'a: 2' })
      check('加固②：正常读取 patch 与非门禁 edit 不误伤', rRead.kind === 'allow' && rOkEdit.kind === 'allow')
      const tOff = await mk({}, { protectGates: false })
      const rAllow = await tOff.pre('write', { file_path: `${homeDir}/.dsh/canal-gates.state.json`, content: '{}' })
      check('加固②：protectGates=false 可显式关闭自保护', rAllow.kind === 'allow', rAllow.reason)
      t.L.__command.handler({ rawInput: 'off commit-needs-consent', agent: t.a })
      check('加固②：用户 /gates off 命令不受自保护影响', true)
      t.L.__command.handler({ rawInput: 'on', agent: t.a })
    }
  } finally { rmSync(FXL, { recursive: true, force: true }) }
}


// ── M) 项目级配置：自动初始化种子 / 旧 profile 迁移 / 项目隔离 / 改文件热生效 ──
{
  const FXM = mkdtempSync(join(tmpdir(), 'canal-gates-proj.'))
  const FXN = mkdtempSync(join(tmpdir(), 'canal-gates-proj-none.'))
  const FXL2 = mkdtempSync(join(tmpdir(), 'canal-gates-proj-legacy.'))
  try {
    // 种子：所有新项目都种 preset:none（不替用户选预设）——面板对所有项目都列出「使用预设」入口
    mkdirSync(join(FXM, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXM, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    mkdirSync(join(FXL2, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXL2, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    const { ctx: cm, L: Lm } = makeCtx(); mod.apply(cm, mod.Config({}))
    Lm.__command.handler({ cwd: FXM })
    const cm1 = JSON.parse(readFileSync(join(FXM, '.gate/config.json'), 'utf8'))
    check('项目初始化：有 pstack 的项目也种 preset:none（不替用户选预设）', cm1.preset === 'none', JSON.stringify(cm1))
    const { ctx: cn, L: Ln } = makeCtx(); mod.apply(cn, mod.Config({}))
    Ln.__command.handler({ cwd: FXN })
    const cn1 = JSON.parse(readFileSync(join(FXN, '.gate/config.json'), 'utf8'))
    check('项目初始化：普通项目种 preset:none（空门禁，不逼新项目跑 go run）', cn1.preset === 'none' && cn1.rules === undefined && cn1.turnGate === undefined, JSON.stringify(cn1))
    check('项目初始化：种子文件干净（无空数组/空对象噪声）', !JSON.stringify(cm1).match(/\[\\]|\{\}/), JSON.stringify(cm1))

    // 隔离：A 项目的规则不约束 B 项目
    writeFileSync(join(FXM, '.gate/config.json'), JSON.stringify({ preset: 'none', rules: [{ id: 'only-a', tools: ['bash'], commandPattern: '^echo isolated$', action: 'deny', reason: '只在 A' }] }))
    const am = mkAgent(FXM), an = mkAgent(FXN)
    const rm = await Lm['tools/pre-execute'][0]({ name: 'bash', args: { command: 'echo isolated' }, agent: am }, async () => ({ kind: 'allow' }))
    const rn = await Ln['tools/pre-execute'][0]({ name: 'bash', args: { command: 'echo isolated' }, agent: an }, async () => ({ kind: 'allow' }))
    check('项目隔离：A 项目的规则在 A 生效', rm.kind === 'deny' && /only-a/.test(rm.reason), rm.reason)
    check('项目隔离：同一条命令在 B 项目不被 A 的规则约束', rn.kind === 'allow', rn.reason)

    // 热生效：改文件后下一次判定立即用新配置（不重跑 apply）
    const cur = JSON.parse(readFileSync(join(FXM, '.gate/config.json'), 'utf8'))
    writeFileSync(join(FXM, '.gate/config.json'), JSON.stringify({ ...cur, rules: [] }))
    const rm2 = await Lm['tools/pre-execute'][0]({ name: 'bash', args: { command: 'echo isolated' }, agent: am }, async () => ({ kind: 'allow' }))
    check('改文件热生效：删掉规则后同一调用立即放行', rm2.kind === 'allow', rm2.reason)

    // 迁移：profile 里残留的旧配置搬进项目；Schema 默认值不算用户配置，不覆盖正确的种子
    const legacy = mod.Config({ rules: [{ id: 'legacy-rule', tools: ['bash'], commandPattern: '^echo legacy$', action: 'deny', reason: '旧规则' }], failOpen: false }).get()
    const { ctx: cl, L: Ll } = makeCtx(); mod.apply(cl, { get: () => legacy })
    Ll.__command.handler({ cwd: FXL2 })
    const cl1 = JSON.parse(readFileSync(join(FXL2, '.gate/config.json'), 'utf8'))
    check('旧配置迁移：自定义规则与 failOpen:false 搬进项目文件', cl1.rules?.[0]?.id === 'legacy-rule' && cl1.failOpen === false, JSON.stringify(cl1))
    check('旧配置迁移：Schema 默认值不覆盖种子（preset 仍是 none）', cl1.preset === 'none', cl1.preset)

    // 文件被删（目录还在）：补写种子，项目不会悄悄失去配置
    rmSync(join(FXM, '.gate/config.json'))
    Lm.__command.handler({ cwd: FXM })
    check('.gate 目录在、文件没了 → 补写种子', existsSync(join(FXM, '.gate/config.json')))
  } finally { for (const d of [FXM, FXN, FXL2]) rmSync(d, { recursive: true, force: true }) }
}

// ── N) 预设标志：canal 预设装到非 canal 项目（没有 .agents/skills/pstack）时整套装不上，不会误续步 ──
{
  const FXC = mkdtempSync(join(tmpdir(), 'canal-gates-notcanal.'))
  const FXR = mkdtempSync(join(tmpdir(), 'canal-gates-iscanal.'))
  try {
    mkdirSync(join(FXR, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXR, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    for (const [dir, withMarker] of [[FXC, false], [FXR, true]]) {
      mkdirSync(join(dir, '.gate'), { recursive: true })
      writeFileSync(join(dir, '.gate/config.json'), JSON.stringify({ preset: 'canal', rules: [{ id: 'mine', tools: ['bash'], commandPattern: '^echo mine$', action: 'deny', reason: '自己的规则' }] }))
    }
    // 预设是项目自带的：真 canal 夹具（FXR）要有预设包并预热；非 canal 夹具（FXC）故意不给——它本就不该让 canal 预设生效
    installCanalPresetInto(FXR); await prewarmPreset(FXR, 'canal')
    const { ctx: cc, L: Lc } = makeCtx(); mod.apply(cc, mod.Config({}))
    const { ctx: cr, L: Lr } = makeCtx(); mod.apply(cr, mod.Config({}))
    const ac = mkAgent(FXC), ar = mkAgent(FXR)
    const pre = (L, a, cmd) => L['tools/pre-execute'][0]({ name: 'bash', args: { command: cmd }, agent: a }, async () => ({ kind: 'allow' }))
    // 非 canal 项目：预设的 tmpl-keep-rm 不生效，但项目自己的规则照常
    const rc1 = await pre(Lc, ac, 'rm -f dev/tmpl/tmpl.go.tmpl')
    const rc2 = await pre(Lc, ac, 'echo mine')
    check('非 canal 项目误选 canal 预设：预设规则不生效（缺标志文件）', rc1.kind === 'allow', rc1.reason)
    check('非 canal 项目：自己的自定义规则照常生效', rc2.kind === 'deny' && /mine/.test(rc2.reason), rc2.reason)
    // 真 canal 项目：预设规则生效
    const rr1 = await pre(Lr, ar, 'rm -f dev/tmpl/tmpl.go.tmpl')
    check('真 canal 项目（有标志）：canal 预设规则生效', rr1.kind === 'deny' && /tmpl-keep-rm/.test(rr1.reason), rr1.reason)
    // 回合末：非 canal 项目不会被 canal 不变式（inv-tmpl-exists 等）误续步
    writeFileSync(join(FXC, 'README.md'), 'x\n')
    Lc['tools/result'][0]({ name: 'write', args: { file_path: join(FXC, 'README.md') }, agent: ac }, { value: null })
    await Lc['agent/turn-stopping'][0]({ agent: ac, turn: 1 })
    check('非 canal 项目误选 canal 预设：回合末不被 canal 不变式误续步', ac.steered.length === 0, ac.steered[0]?.slice(0, 100))
  } finally { for (const d of [FXC, FXR]) rmSync(d, { recursive: true, force: true }) }
}

// ── P) FileSystem 层守卫：换个工具（run_code / MCP 文件工具）写文件，不经过 write/edit 也要被同一条规则拦下 ──
// 背景：tools/pre-execute 只看工具名，换个工具写 sys/orm 就绕过了 orm-readonly。
// 覆盖边界（2026-12-22 线上实测）：fs/*-intent 只拦走 DSH FileSystem（writeText/editText）的写入——write/edit/apply_patch、MCP 文件工具等；
// run_code 是沙箱里的原生 Node 进程，直接调系统调用，不经过 FileSystem 服务，审计日志 0 条 fs-intent 事件。
// 那条路由回合末不变式兜底（inv-orm-untouched 看磁盘真实状态，不管谁写的），见 smoke-invariants 的「只有 bash 调用、无写入记录」用例。
{
  const FXP = mkdtempSync(join(tmpdir(), 'canal-gates-fsintent.'))
  try {
    mkdirSync(join(FXP, 'sys/orm'), { recursive: true }); writeFileSync(join(FXP, 'sys/orm/chain.go'), 'package orm\n')
    writeFileSync(join(FXP, 'README.md'), '# x\n')
    const { ctx, L } = makeCtx(); const agent = mkAgent(FXP)
    await mount(ctx, { preset: 'canal' }, FXP)   // 这个夹具项目启用 canal 预设（mount 会一并种上 pstack 标志文件）
    readPstack(L, agent, FXP)
    const onWrite = L['fs/write-intent']?.[0], onEdit = L['fs/edit-intent']?.[0]
    check('注册了 fs/write-intent 与 fs/edit-intent 守卫', typeof onWrite === 'function' && typeof onEdit === 'function')
    const next = async () => ({ kind: 'createIfAbsent' })
    const actor = { agent }   // DSH 把工具执行上下文当 actor 传入，agent 在里面
    L['tools/result'][0]({ name: 'read', args: { file_path: join(FXP, 'sys/orm/chain.go') }, agent }, { value: null })   // read-before-patch 现在也管 fs 层写入：先读，单测 orm-readonly
    // 非工具通道（如 run_code 直接 writeFile）写 sys/orm：FileSystem 层拦下，且不调用 next()
    let nextCalled = false
    let denied = null
    try { await onWrite({ displayPath: join(FXP, 'sys/orm/evil.go') }, actor, async () => { nextCalled = true; return next() }) } catch (e) { denied = e }
    check('fs/write-intent：往 sys/orm 写文件被 orm-readonly 拦（不经过 write 工具）', denied && /orm-readonly/.test(denied.message) && !nextCalled, denied?.message?.slice(0, 80))
    check('fs 拒绝带结构化标记（canalGates.layer=fs-intent）', denied?.canalGates?.layer === 'fs-intent' && denied?.canalGates?.path?.endsWith('sys/orm/evil.go'))
    // edit 同理
    denied = null
    try { await onEdit({ displayPath: join(FXP, 'sys/orm/chain.go') }, actor, async () => ({ version: 'v1' })) } catch (e) { denied = e }
    check('fs/edit-intent：改 sys/orm 既有文件同样被拦', denied && /orm-readonly/.test(denied.message), denied?.message?.slice(0, 60))
    // 正常路径放行并委托 next()（README.md 已存在：read-before-patch 要先读；新建文件没有这个要求）
    L['tools/result'][0]({ name: 'read', args: { file_path: join(FXP, 'README.md') }, agent }, { value: null })
    let delegated = null
    const r = await onWrite({ displayPath: join(FXP, 'README.md') }, actor, async () => { delegated = true; return { kind: 'createIfAbsent' } })
    check('fs/write-intent：正常路径放行并委托 next()', delegated === true && r?.kind === 'createIfAbsent')
    // 自保护也在 fs 层生效：直接写静音状态文件
    const home = process.env.DSH_HOME
    denied = null
    try { await onWrite({ displayPath: join(home, 'canal-gates.state.json') }, actor, next) } catch (e) { denied = e }
    check('fs/write-intent：写门禁静音状态文件被自保护拦', denied && /gates-self-protect/.test(denied.message), denied?.message?.slice(0, 60))
    // /gates off all 时 fs 层也放行（人的开关对两层一致）
    L.__command.handler({ rawInput: 'off all', agent })
    delegated = null
    await onWrite({ displayPath: join(FXP, 'sys/orm/evil.go') }, actor, async () => { delegated = true; return next() })
    check('/gates off all：fs 层守卫同步放行', delegated === true)
    L.__command.handler({ rawInput: 'on', agent })
    // 拿不到会话 cwd：不猜，放行给下游
    delegated = null
    await onWrite({ displayPath: join(FXP, 'sys/orm/evil.go') }, {}, async () => { delegated = true; return next() })
    check('fs 守卫拿不到会话 cwd 时不猜项目，放行下游', delegated === true)
    // 无 displayPath 的异常 target：放行下游，不崩
    delegated = null
    await onWrite({}, actor, async () => { delegated = true; return next() })
    check('fs 守卫遇到无路径 target 放行下游', delegated === true)
  } finally { rmSync(FXP, { recursive: true, force: true }) }
}

// ── Q) requiresMarker 变化要触发重算：补上/删掉标志文件 = 该不该用预设变了（2026-12-22 线上实测：补标志后不重算，预设一直不生效）──
{
  const FXQ = mkdtempSync(join(tmpdir(), 'canal-gates-marker.'))
  try {
    const { ctx, L } = makeCtx()
    await mount(ctx, { preset: 'canal' }, FXQ)   // mount 会复制预设包并种标志；本用例要自己控制标志，所以先删掉
    rmSync(join(FXQ, '.agents'), { recursive: true, force: true })
    const a = mkAgent(FXQ)
    const call = () => L['tools/pre-execute'][0]({ name: 'write', args: { file_path: join(FXQ, 'sys/orm/x.go'), content: '' }, agent: a }, async () => ({ kind: 'allow' }))
    let r = await call()
    check('缺标志：预设不生效', r.kind === 'allow', r.reason)
    mkdirSync(join(FXQ, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXQ, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    r = await call()
    check('补上标志文件：不用重载，下一次判定预设立即生效（pstack 通用层同步激活，pstack-first 先命中也算）', r.kind === 'deny' && /orm-readonly|pstack-first/.test(r.reason ?? ''), r.reason ?? '')
    rmSync(join(FXQ, '.agents'), { recursive: true, force: true })
    r = await call()
    check('删掉标志文件：预设立即失效', r.kind === 'allow', r.reason)
  } finally { rmSync(FXQ, { recursive: true, force: true }) }
}

// ── R) beforeEdit 只管改代码：无预设/无 modifyPathPattern 时，bash 写非代码文件（.json/.txt）不该被前置监测拦（2026-12-22 线上：echo > monitor.json 被误拦）──
{
  const FXR = mkdtempSync(join(tmpdir(), 'canal-gates-before-edit.'))
  try {
    const { ctx, L } = makeCtx(); const a = mkAgent(FXR)
    await mount(ctx, { preset: 'none', turnChecks: [{ id: 'tc-mon', kind: 'tool', instruction: '先读监测', tools: ['read'], pathPattern: 'monitor\\.json$', beforeEdit: true }] }, FXR)
    const pre = (name, args) => L['tools/pre-execute'][0]({ name, args, agent: a }, async () => ({ kind: 'allow' }))
    check('无预设：bash 写 .json 不被 beforeEdit 拦（它不是代码）', (await pre('bash', { command: 'echo {} > /tmp/x.json' })).kind === 'allow')
    check('无预设：write 工具写 .go 仍被 beforeEdit 拦（未做监测）', /tc-mon/.test((await pre('write', { file_path: join(FXR, 'a.go'), content: 'package x' })).reason ?? ''))
    // 对照：有预设（modifyPathPattern=\.go$）时，bash sed 改 .go 算改代码，被拦
    const { ctx: c2, L: L2 } = makeCtx(); const a2 = mkAgent(FXR)
    await mount(c2, { preset: 'none', turnGate: { modifyPathPattern: '\\.go$' }, turnChecks: [{ id: 'tc-mon', kind: 'tool', instruction: '先读监测', tools: ['read'], pathPattern: 'monitor\\.json$', beforeEdit: true }] }, FXR)
    const pre2 = (name, args) => L2['tools/pre-execute'][0]({ name, args, agent: a2 }, async () => ({ kind: 'allow' }))
    writeFileSync(join(FXR, 'b.go'), 'package x\n')
    check('有 modifyPathPattern：bash sed 改 .go 被 beforeEdit 拦', /tc-mon/.test((await pre2('bash', { command: `sed -i 's/x/y/' ${join(FXR, 'b.go')}` })).reason ?? ''))
    check('有 modifyPathPattern：bash 写 .json 仍不被拦', (await pre2('bash', { command: 'echo {} > /tmp/y.json' })).kind === 'allow')
  } finally { rmSync(FXR, { recursive: true, force: true }) }
}

// ── S) pstack 是通用层（与预设/规则无关）+ /gates preset 脚手架 ──
{
  const FXS = mkdtempSync(join(tmpdir(), 'canal-gates-universal.'))
  try {
    // ① preset:none 的项目只要装了 pstack 就注入约束与能力索引
    mkdirSync(join(FXS, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXS, '.agents/skills/pstack/SKILL.md'), '# pstack\n- 必须先写验收判据\n')
    mkdirSync(join(FXS, '.agents/skills/pstack/upstream/skills/architect'), { recursive: true }); writeFileSync(join(FXS, '.agents/skills/pstack/upstream/skills/architect/SKILL.md'), '---\nname: architect\ndescription: Sketch types before code\n---\n# 全文\n')
    const { ctx, sections } = makeCtx()
    await mount(ctx, { preset: 'none' }, FXS)
    const t = sections[0].text({ session: { header: { cwd: FXS } } })
    check('pstack 通用层：preset none 也注入项目自带的 pstack 约束', t.includes('必须先写验收判据'))
    check('pstack 通用层：preset none 也注入能力索引（扫项目 pstack/upstream/skills）', t.includes('architect：Sketch types before code'))
    check('pstack 通用层：没有预设规则时不出现 canal 规则', !t.includes('orm-readonly'))
    // ② /gates preset 脚手架：空项目 → 列出可安装 → 安装 → 选中 → 告知 requiresMarker
    const FXN = mkdtempSync(join(tmpdir(), 'canal-gates-newproj.'))
    try {
      mkdirSync(join(FXN, '.gate'), { recursive: true }); writeFileSync(join(FXN, '.gate/config.json'), JSON.stringify({ preset: 'none' }))
      const { ctx: cn, L: Ln } = makeCtx(); mod.apply(cn, mod.Config({}))
      const list = Ln.__command.handler({ rawInput: 'preset', cwd: FXN }).text
      check('/gates preset：列出本项目(0)与可安装(canal)', list.includes('本项目预设（0）') && list.includes('canal'))
      const add = Ln.__command.handler({ rawInput: 'preset add canal', cwd: FXN }).text
      check('/gates preset add：复制预设包并选中', add.includes('已安装预设 `canal`') && JSON.parse(readFileSync(join(FXN, '.gate/config.json'), 'utf8')).preset === 'canal' && existsSync(join(FXN, '.gate/presets/canal/preset.mjs')))
      check('/gates preset add：缺 requiresMarker 时明确告知不会生效', add.includes('requiresMarker') && add.includes('不会生效'))
      const bad = Ln.__command.handler({ rawInput: 'preset add ../evil', cwd: FXN }).text
      check('/gates preset add：拒绝非法 id', bad.includes('用法'))
      const miss = Ln.__command.handler({ rawInput: 'preset add nope', cwd: FXN }).text
      check('/gates preset add：源不存在时报错', miss.includes('源预设不存在'))
    } finally { rmSync(FXN, { recursive: true, force: true }) }
  } finally { rmSync(FXS, { recursive: true, force: true }) }
}

// ── T) gates_add 语义自检：草稿必须真能拦住「用户说的那件事」（example），否则报错并给修正建议 ──
// 背景：接口一直在，但审计里 4 次调用全是手动测试，没有一次来自真实对话——模型常写出「看着对、其实拦不住」的规则（如 bash 的 rm 配 pathPattern）。
{
  const FXT = mkdtempSync(join(tmpdir(), 'canal-gates-add.'))
  try {
    const { ctx, L } = makeCtx()
    ctx.tools = { register(def) { (L.__tools ??= {})[def.name] = def; return () => {} } }   // gates_add/gates_test 直接注册在 ctx.tools
    await mount(ctx, { preset: 'none' }, FXT)
    const T = L.__tools ?? {}
    const EXE = { agent: mkAgent(FXT) }
    const sentence = '以后不允许删除 migrations 目录下的 sql 文件'
    const bad = { action: 'deny', id: 'no-del-mig', pathPattern: 'migrations?/.*\\.sql$', reason: '迁移只读', tools: ['bash'] }
    const example = { tool: 'bash', command: 'rm -f migrations/001_init.sql' }
    const r1 = await T.gates_add.execute({ kind: 'rule', sentence, item: bad, dryRun: true, example }, EXE)
    check('gates_add 语义自检：坏草稿（bash 的 rm 配 pathPattern）拦不住示例 → 报错', r1.saved === false && r1.summary.includes('拦不住你说的那件事'))
    check('gates_add 语义自检：给出具体修正建议（bash 要用 commandPattern）', r1.summary.includes('commandPattern'))
    const good = { action: 'deny', id: 'no-del-mig', commandPattern: '\\brm\\s+[^&|;\\n]*migrations?/[^\\s]*\\.sql', reason: '迁移只读', tools: ['bash'] }
    const r2 = await T.gates_add.execute({ kind: 'rule', sentence, item: good, dryRun: true, example }, EXE)
    check('gates_add 语义自检：好草稿 → 起草并标注「已验证能拦住示例」', r2.saved === false && r2.summary.includes('已验证：草稿能拦住示例'))
    const r3 = await T.gates_add.execute({ kind: 'rule', sentence, item: good, dryRun: true }, EXE)
    check('gates_add 没给 example → 明确提示未验证', r3.summary.includes('没给 example，未验证'))
    const wrongTool = { action: 'deny', id: 'no-del-mig', pathPattern: '\\.sql$', reason: 'x', tools: ['write'] }
    const r4 = await T.gates_add.execute({ kind: 'rule', item: wrongTool, dryRun: true, example }, EXE)
    check('gates_add 语义自检：tools 不含示例工具 → 报错并指出 tools 限定', r4.summary.includes('拦不住') && r4.summary.includes('tools='))
    const r5 = await T.gates_add.execute({ kind: 'rule', sentence, item: good, dryRun: false, example }, EXE)
    check('gates_add 保存成功回显也带验证结论', r5.saved === true && r5.summary.includes('已验证'))
    const saved = JSON.parse(readFileSync(join(FXT, '.gate/config.json'), 'utf8'))
    check('gates_add 保存写进项目文件', saved.rules?.[0]?.id === 'no-del-mig')
  } finally { rmSync(FXT, { recursive: true, force: true }) }
}

// ── U) gates_edit：list / update / remove —— 对话里改规则、删规则的闭环 ──
{
  const FXU = mkdtempSync(join(tmpdir(), 'canal-gates-edit.'))
  try {
    const { ctx, L } = makeCtx()
    ctx.tools = { register(def) { (L.__tools ??= {})[def.name] = def; return () => {} } }
    await mount(ctx, { preset: 'none', rules: [{ id: 'r1', tools: ['bash'], commandPattern: '^echo old$', action: 'deny', reason: '旧规则' }] }, FXU)
    const T = L.__tools; const EXE = { agent: mkAgent(FXU) }
    const cfg = () => JSON.parse(readFileSync(join(FXU, '.gate/config.json'), 'utf8'))
    const list = await T.gates_edit.execute({ action: 'list', kind: 'rule' }, EXE)
    check('gates_edit list：列出自定义规则并说明预设只能停用', list.summary.includes('- r1 [deny]（自定义）：旧规则') && list.summary.includes('预设规则不能改/删'))
    // update：只传要改的字段，其余保持
    const up = await T.gates_edit.execute({ action: 'update', kind: 'rule', id: 'r1', item: { commandPattern: '^echo new$', reason: '新规则' }, example: { tool: 'bash', command: 'echo new' } }, EXE)
    check('gates_edit update dryRun：展示修改前后 + 验证结论', up.saved === false && up.summary.includes('修改前') && up.summary.includes('修改后') && up.summary.includes('已验证：草稿能拦住示例'))
    const up2 = await T.gates_edit.execute({ action: 'update', kind: 'rule', id: 'r1', item: { commandPattern: '^echo new$', reason: '新规则' }, example: { tool: 'bash', command: 'echo new' }, dryRun: false }, EXE)
    const r1 = cfg().rules[0]
    check('gates_edit update 保存：只改传入字段，tools/id 保持不变', up2.saved === true && r1.commandPattern === '^echo new$' && r1.reason === '新规则' && JSON.stringify(r1.tools) === '["bash"]' && r1.id === 'r1')
    const pre = () => L['tools/pre-execute'][0]({ name: 'bash', args: { command: 'echo new' }, agent: EXE.agent }, async () => ({ kind: 'allow' }))
    check('gates_edit update 后新命令立即被拦（热生效）', /r1/.test((await pre()).reason ?? ''))
    // update 语义自检：改成拦不住的
    const bad = await T.gates_edit.execute({ action: 'update', kind: 'rule', id: 'r1', item: { commandPattern: '^never$' }, example: { tool: 'bash', command: 'echo new' } }, EXE)
    check('gates_edit update 语义自检：改坏后拦不住示例 → 拒绝', bad.saved === false && bad.summary.includes('拦不住'))
    // update/remove 预设：要用带预设的夹具（本夹具 preset:none 没有预设，「找不到自定义」才是对的）
    const FXP = mkdtempSync(join(tmpdir(), 'canal-gates-edit-preset.'))
    try {
      const { ctx: cp, L: Lp } = makeCtx(); cp.tools = { register(def) { (Lp.__tools ??= {})[def.name] = def; return () => {} } }
      await mount(cp, { preset: 'canal' }, FXP)
      const TP = Lp.__tools; const EXEP = { agent: mkAgent(FXP) }
      const upPreset = await TP.gates_edit.execute({ action: 'update', kind: 'rule', id: 'orm-readonly', item: { reason: 'x' } }, EXEP)
      check('gates_edit update 预设规则 → 拒绝并指引', upPreset.saved === false && /预设规则，不能直接改/.test(upPreset.summary), upPreset.summary.slice(0, 80))
      const rmPreset = await TP.gates_edit.execute({ action: 'remove', kind: 'rule', id: 'orm-readonly', dryRun: false }, EXEP)
      check('gates_edit remove 预设规则 → 拒绝并指引 disableRules', rmPreset.saved === false && /不能删除/.test(rmPreset.summary) && /disableRules/.test(rmPreset.summary), rmPreset.summary.slice(0, 80))
      const lstP = await TP.gates_edit.execute({ action: 'list', kind: 'rule' }, EXEP)
      check('gates_edit list 带预设：预设规则标为「预设」', /orm-readonly \[deny\]（预设）/.test(lstP.summary))
    } finally { rmSync(FXP, { recursive: true, force: true }) }
    // remove
    const rmDry = await T.gates_edit.execute({ action: 'remove', kind: 'rule', id: 'r1' }, EXE)
    check('gates_edit remove dryRun：展示将删内容', rmDry.saved === false && rmDry.summary.includes('将删除规则') && rmDry.summary.includes('新规则'))
    const rm = await T.gates_edit.execute({ action: 'remove', kind: 'rule', id: 'r1', dryRun: false }, EXE)
    check('gates_edit remove 保存：规则消失，调用放行', rm.saved === true && (cfg().rules ?? []).length === 0 && (await pre()).kind === 'allow')
    const rmMiss = await T.gates_edit.execute({ action: 'remove', kind: 'rule', id: 'nope', dryRun: false }, EXE)
    check('gates_edit remove 不存在的 id → 报错', rmMiss.saved === false && rmMiss.summary.includes('找不到'))
    // 别名兼容
    const alias = await T.gates_add.execute({ kind: 'rule', item: { id: 'via-alias', tools: ['bash'], commandPattern: '^alias$', action: 'deny', reason: 'x' } }, EXE)
    check('gates_add 别名仍可用（等同 action=add）', alias.saved === false && alias.summary.includes('将新增规则'))
  } finally { rmSync(FXU, { recursive: true, force: true }) }
}

// ── V) pstack 不静默安装：新项目只有 .gate 种子；用户点「安装 pstack」按钮（POST /__canal-gates/pstack）才复制内置模板 ──
{
  const { ctx, L } = makeCtx(); mod.apply(ctx, mod.Config({}))
  const FXV = mkdtempSync(join(tmpdir(), 'canal-gates-fresh.'))
  try {
    check('全新项目：装前没有 .gate 也没有 pstack', !existsSync(join(FXV, '.gate')) && !existsSync(join(FXV, '.agents/skills/pstack/SKILL.md')))
    const first = L.__command.handler({ cwd: FXV }).text   // 引擎第一次看到这个项目
    check('新项目只初始化 .gate/config.json，不静默安装 pstack（主动权给用户）', existsSync(join(FXV, '.gate/config.json')) && !existsSync(join(FXV, '.agents/skills/pstack/SKILL.md')))
    check('没装 pstack：规则 0 条', /规则 0 条/.test(first), first.split('\n')[2])
    const route = L['webserver/request'][0]
    const streamReq = (method, url, body) => { const req = { method, url, destroy() {}, on(ev, cb) { if (ev === 'data' && body !== undefined) cb(Buffer.from(JSON.stringify(body))); if (ev === 'end') cb(); return req } }; return req }
    const call = async (method, url, body) => { const res = { statusCode: 0, setHeader() {}, end(b) { this.body = JSON.parse(b) } }; await route(streamReq(method, url, body), res, () => { throw new Error('route next') }); return res }
    const waitJob = async (jobId) => { let res; for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 20)); res = await call('GET', '/__canal-gates/pstack?cwd=' + encodeURIComponent(FXV) + '&job=' + encodeURIComponent(jobId)); if (res.body.job?.state !== 'running') break } return res }
    let res = await call('POST', '/__canal-gates/pstack', { cwd: FXV, action: 'install' })
    check('安装按钮：POST action=install 返回任务（带进度字段 percent/message）', res.statusCode === 200 && res.body.job?.state === 'running' && typeof res.body.job.percent === 'number' && typeof res.body.job.message === 'string', JSON.stringify(res.body.job))
    res = await waitJob(res.body.job.id)
    check('安装任务完成：percent=100、state=done、60 个 upstream skill 已就位', res.body.job?.state === 'done' && res.body.job.percent === 100 && existsSync(join(FXV, '.agents/skills/pstack/SKILL.md')) && readdirSync(join(FXV, '.agents/skills/pstack/upstream/skills')).length === 60, JSON.stringify(res.body.job).slice(0, 200))
    check('安装的 SKILL.md 是通用入口（12 条必用原则），不含 canal 业务约束', !readFileSync(join(FXV, '.agents/skills/pstack/SKILL.md'), 'utf8').includes('canal 开发约束'))
    check('安装后写入回执（之后才能识别用户改动/自动更新）', existsSync(join(FXV, '.agents/skills/pstack/.canal-gates-pstack.json')))
    res = await call('GET', '/__canal-gates/pstack?cwd=' + encodeURIComponent(FXV))
    check('GET 状态：installed=true / version=0.15.51 / 最近任务 done', res.body.installed === true && res.body.version === '0.15.51' && res.body.job?.state === 'done', JSON.stringify(res.body).slice(0, 200))
    const rep = L.__command.handler({ cwd: FXV }).text
    check('装上即生效：pstack 通用层 5 条规则立即注入', /规则 5 条/.test(rep), rep.split('\n')[2])
    check('非 Go 项目（没有 go.mod）：回合门禁不开，不逼 go run', /回合门禁 关/.test(rep), rep.split('\n')[3])
    // 已有项目不重复装、不覆盖用户改动
    writeFileSync(join(FXV, '.agents/skills/pstack/SKILL.md'), '# 我自己改过的 pstack\n')
    res = await call('POST', '/__canal-gates/pstack', { cwd: FXV, action: 'install' })
    res = await waitJob(res.body.job.id)
    check('已装项目再点安装：不重复安装、不覆盖用户改动', res.body.job?.result?.status === 'already-installed' && readFileSync(join(FXV, '.agents/skills/pstack/SKILL.md'), 'utf8').startsWith('# 我自己改过'), JSON.stringify(res.body.job).slice(0, 200))
    // 非法 action → 400；浏览器/其它调用方不能触发未知任务
    res = await call('POST', '/__canal-gates/pstack', { cwd: FXV, action: 'rm-rf' })
    check('非法 action → 400', res.statusCode === 400)
  } finally { rmSync(FXV, { recursive: true, force: true }) }
  const FXD = mkdtempSync(join(tmpdir(), 'canal-gates-declined.'))
  try {
    mkdirSync(join(FXD, '.gate'), { recursive: true }); writeFileSync(join(FXD, '.gate/config.json'), JSON.stringify({ preset: 'none', pstack: false }))
    L.__command.handler({ cwd: FXD })
    check('pstack:false（项目显式拒绝）：不装', !existsSync(join(FXD, '.agents/skills/pstack/SKILL.md')))
    check('pstack:false：规则 0 条', /规则 0 条/.test(L.__command.handler({ cwd: FXD }).text))
    // 标志文件在但 pstack:false：也不注入（逃生口对已装项目同样有效）
    mkdirSync(join(FXD, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXD, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    check('pstack:false 对已装 pstack 的项目同样生效（标志在也不注入）', /规则 0 条/.test(L.__command.handler({ cwd: FXD }).text))
  } finally { rmSync(FXD, { recursive: true, force: true }) }
  const FXG = mkdtempSync(join(tmpdir(), 'canal-gates-gomod.'))
  try {
    mkdirSync(join(FXG, '.gate'), { recursive: true }); writeFileSync(join(FXG, '.gate/config.json'), JSON.stringify({ preset: 'none' }))
    mkdirSync(join(FXG, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FXG, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    check('有 pstack 没 go.mod：回合门禁关', /回合门禁 关/.test(L.__command.handler({ cwd: FXG }).text))
    writeFileSync(join(FXG, 'go.mod'), 'module x\n')
    check('补上 go.mod：回合门禁开（verifyPattern = go run）', /回合门禁 开/.test(L.__command.handler({ cwd: FXG }).text))
  } finally { rmSync(FXG, { recursive: true, force: true }) }
}

// ── W) warn 级：只记录 + 下一轮提示，不拦（mstar 的 off/warn/ask/hard；用于灰度观察新规则再收紧）──
{
  const { ctx, L, sections } = makeCtx()
  ctx.tools = { register(def) { (L.__tools ??= {})[def.name] = def; return () => {} } }   // gates_edit 在这个夹具里也要注册
  const FXW = mkdtempSync(join(tmpdir(), 'canal-gates-warn.'))
  try {
    mkdirSync(join(FXW, '.gate'), { recursive: true })
    const WARN_RULES = [
      { id: 'w-console', tools: ['bash'], commandPattern: 'console\\.log', action: 'warn', reason: '别用 console.log 调试' },
      { id: 'd-rm', tools: ['bash'], commandPattern: '\\brm\\b', action: 'deny', reason: '不许 rm' },
      { id: 'bogus', tools: ['bash'], commandPattern: '\\bhalt\\b', action: 'maybe', reason: '非法 action 按 deny' },
    ]
    mkdirSync(join(FXW, '.gate'), { recursive: true })   // mount 会写 config.json：规则经 mount 传，不在这里写
    await mount(ctx, { preset: 'none', pstack: false, rules: WARN_RULES }, FXW)
    const agent = mkAgent(FXW)
    const pre = L['tools/pre-execute'][0]
    const next = async () => ({ kind: 'allow' })
    const r1 = await pre({ name: 'bash', args: { command: 'node -e "console.log(1)"' }, agent }, next)
    check('warn 命中 → 放行（next 执行，返回 allow）', r1.kind === 'allow', JSON.stringify(r1))
    const r2 = await pre({ name: 'bash', args: { command: 'rm -rf x' }, agent }, next)
    check('同一项目里 deny 规则照拦', r2.kind === 'deny' && /d-rm/.test(r2.reason), r2.reason)
    const r3 = await pre({ name: 'bash', args: { command: 'halt' }, agent }, next)
    check('非法 action（maybe）按 deny（fail-closed）', r3.kind === 'deny' && /bogus/.test(r3.reason), r3.reason)
    const t = sections[0].text({ session: { header: { cwd: FXW } } })
    check('系统提示：规则标 [warn]，并解释 warn 只记录不拦', /w-console \[warn\]/.test(t) && /\[warn\] 的规则只记录不拦/.test(t))
    check('系统提示：「上一轮触发的 warn」列出命中条目与原因', /上一轮触发的 warn/.test(t) && /- w-console：别用 console\.log 调试/.test(t))
    // 审计里 warn 是独立事件（灰度观察靠它统计）
    const log = readFileSync(join(process.env.DSH_HOME, 'canal-gates.log'), 'utf8')
    check('审计记录 ev:warn（可统计灰度命中率）', /"ev":"warn","rule":"w-console"/.test(log))
    // gates_edit 起草 warn 规则
    const ge = L.__tools?.gates_edit
    if (ge) {
      const ex = { agent }
      const r = await ge.execute({ action: 'add', kind: 'rule', item: { id: 'w-new', tools: ['bash'], commandPattern: '^echo warn$', action: 'warn', reason: '试运行' }, example: { tool: 'bash', command: 'echo warn' }, dryRun: true }, ex)
      check('gates_edit 接受 action:warn，语义自检照样验证能命中', r.summary.includes('已验证：草稿能拦住示例'), r.summary.slice(0, 80))
    }
  } finally { rmSync(FXW, { recursive: true, force: true }) }
}

// ── X) 修复逃生：目标已非法时，修复路径不能被门禁自己卡死（mstar：repair 放行；hard 下只记咨询）──
// 每条规则成对断言：「修复 → 放行」+「真违规 → 仍拦」。只测修复不测违规等于没测。
{
  const FXX = mkdtempSync(join(tmpdir(), 'canal-gates-repair.'))
  try {
    // 造一个「已非法」的仓库：sys/orm 被改、有 _test.go、模板被删、代码里有 context_id
    mkdirSync(join(FXX, 'sys/orm'), { recursive: true }); mkdirSync(join(FXX, 'events'), { recursive: true }); mkdirSync(join(FXX, 'dev/tmpl'), { recursive: true })
    writeFileSync(join(FXX, 'go.mod'), 'module github.com/mycalf/canal\n\ngo 1.27\n')
    writeFileSync(join(FXX, 'sys/orm/chain.go'), 'package orm\n')
    writeFileSync(join(FXX, 'dev/tmpl/tmpl.go.tmpl'), 'package main\n')
    writeFileSync(join(FXX, 'sys/ok.go'), 'package sys\n')
    execFileSync('git', ['init', '-q'], { cwd: FXX }); execFileSync('git', ['add', '-A'], { cwd: FXX }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: FXX })
    appendFileSync(join(FXX, 'sys/orm/chain.go'), 'var Broken = 1\n')   // sys/orm 被改（非法）
    writeFileSync(join(FXX, 'events/x_test.go'), 'package events\n')   // _test.go 存在（非法）
    rmSync(join(FXX, 'dev/tmpl/tmpl.go.tmpl'))                         // 模板被删（非法）
    writeFileSync(join(FXX, 'sys/bad.go'), 'package sys\n\nvar ContextID int\n'); writeFileSync(join(FXX, 'sys/bad.go.md'), '# bad\n')   // 冗余身份列（非法）
    const { ctx, L } = makeCtx(); ctx.tools = { register(def) { (L.__tools ??= {})[def.name] = def; return () => {} } }
    await mount(ctx, { preset: 'canal' }, FXX)
    const a = mkAgent(FXX)
    const pre = L['tools/pre-execute'][0], res = L['tools/result'][0]
    res({ name: 'read', args: { file_path: join(FXX, '.agents/skills/pstack/SKILL.md') }, agent: a }, { value: null })
    const run = async (n, args) => pre({ name: n, args, agent: a }, async () => ({ kind: 'allow' }))
    const bad = (r) => r?.kind === 'deny'
    const fix = (r) => r == null || r.kind === 'allow'

    // ① sys/orm 已非法：用 git 还原（修复）vs 继续改（违规）
    check('逃生① git checkout 还原 sys/orm → 放行', fix(await run('bash', { command: 'git checkout -- sys/orm/chain.go' })))
    check('逃生① git restore/stash 整体还原 → 放行', fix(await run('bash', { command: 'git checkout -- . && git clean -fd sys/orm' })))
    check('逃生① 对照：继续往 sys/orm 写 → 仍拦 orm-readonly', bad(await run('bash', { command: 'echo x > sys/orm/chain.go' })))
    // ② _test.go 已非法：删掉它（修复）vs 新建（违规）
    check('逃生② rm 删掉 _test.go → 放行', fix(await run('bash', { command: 'rm events/x_test.go' })))
    check('逃生② 对照：新建 _test.go → 仍拦 no-test-files', bad(await run('write', { file_path: join(FXX, 'events/y_test.go'), content: 'package events' })))
    // ③ 模板已非法（被删）：恢复它（修复）vs 删它（违规，此时文件不存在所以用 patch 语法测规则本身）
    check('逃生③ write 恢复模板 → 放行', fix(await run('write', { file_path: join(FXX, 'dev/tmpl/tmpl.go.tmpl'), content: 'package main\n' })))
    check('逃生③ 对照：patch 删模板 → 仍拦 tmpl-keep-patch', bad(await run('apply_patch', { input: `*** Begin Patch\n*** Delete File: ${FXX}/dev/tmpl/tmpl.go.tmpl\n*** End Patch` })))
    // ④ 代码里有 context_id（非法）：删掉那行（修复）vs 加一行（违规）
    res({ name: 'read', args: { file_path: join(FXX, 'sys/bad.go') }, agent: a }, { value: null })
    check('逃生④ edit 删掉 ContextID 行 → 放行（addedPattern 只看新增行）', fix(await run('edit', { file_path: join(FXX, 'sys/bad.go'), old_string: '\nvar ContextID int\n', new_string: '\n' })))
    check('逃生④ 对照：再加 ContextID → 仍拦 no-redundant-identity', bad(await run('edit', { file_path: join(FXX, 'sys/bad.go'), old_string: 'package sys\n', new_string: 'package sys\nvar ContextID int\n' })))
    // ⑤ 流程规则：deny 的 reason 必须指出路（读了就能改），不是死胡同
    const a2 = mkAgent(FXX)
    const r5 = await pre({ name: 'edit', args: { file_path: join(FXX, 'sys/bad.go'), old_string: 'x', new_string: '' }, agent: a2 }, async () => ({ kind: 'allow' }))
    check('逃生⑤ 新会话改 .go 被拦，但 reason 指出路（先读 pstack）', bad(r5) && /pstack/.test(r5.reason), r5.reason?.slice(0, 60))
    res({ name: 'read', args: { file_path: join(FXX, '.agents/skills/pstack/SKILL.md') }, agent: a2 }, { value: null })
    const r5b = await pre({ name: 'edit', args: { file_path: join(FXX, 'sys/bad.go'), old_string: 'x', new_string: '' }, agent: a2 }, async () => ({ kind: 'allow' }))
    check('逃生⑤ 读了 pstack 后：read-before-patch 接着指出路（先读目标）', bad(r5b) && /read/.test(r5b.reason), r5b.reason?.slice(0, 60))
    res({ name: 'read', args: { file_path: join(FXX, 'sys/bad.go') }, agent: a2 }, { value: null })
    check('逃生⑤ 两步都做了 → 放行', fix(await pre({ name: 'edit', args: { file_path: join(FXX, 'sys/bad.go'), old_string: 'x', new_string: '' }, agent: a2 }, async () => ({ kind: 'allow' }))))
    // ⑥ read-before-patch 覆盖 edit/write（之前只管 apply_patch，用 edit 就绕过去了）
    res({ name: 'read', args: { file_path: join(FXX, '.agents/skills/pstack/SKILL.md') }, agent: mkAgent(FXX) }, { value: null })
    const a3 = mkAgent(FXX)
    res({ name: 'read', args: { file_path: join(FXX, '.agents/skills/pstack/SKILL.md') }, agent: a3 }, { value: null })
    check('逃生⑥ edit 已存在文件没读 → 拦（补漏）', bad(await pre({ name: 'edit', args: { file_path: join(FXX, 'sys/ok.go'), old_string: 'x', new_string: 'y' }, agent: a3 }, async () => ({ kind: 'allow' }))))
    check('逃生⑥ write 覆盖已存在文件没读 → 拦（补漏）', bad(await pre({ name: 'write', args: { file_path: join(FXX, 'sys/ok.go'), content: 'x' }, agent: a3 }, async () => ({ kind: 'allow' }))))
    check('逃生⑥ write 新建文件 → 放行（新建豁免）', fix(await pre({ name: 'write', args: { file_path: join(FXX, 'sys/new_file.md'), content: 'x' }, agent: a3 }, async () => ({ kind: 'allow' }))))
    // ⑦ warn 提醒随规则删除而清掉
    const ge = L.__tools.gates_edit
    await ge.execute({ action: 'add', kind: 'rule', item: { id: 'w-tmp', tools: ['bash'], commandPattern: '^echo warn-tmp$', action: 'warn', reason: 'tmp' }, example: { tool: 'bash', command: 'echo warn-tmp' }, dryRun: false }, { agent: a })
    await pre({ name: 'bash', args: { command: 'echo warn-tmp' }, agent: a }, async () => ({ kind: 'allow' }))
    check('逃生⑦ warn 触发后系统提示列出', (globalThis.__canalGates.warns?.get(FXX) ?? []).some((w) => w.rule === 'w-tmp'))
    await ge.execute({ action: 'remove', kind: 'rule', id: 'w-tmp', dryRun: false }, { agent: a })
    check('逃生⑦ 删掉规则后 warn 提醒一起清掉', !(globalThis.__canalGates.warns?.get(FXX) ?? []).some((w) => w.rule === 'w-tmp'))
  } finally { rmSync(FXX, { recursive: true, force: true }) }
}

// ── Y) fs/delete-intent：非工具通道的删除也纳入路径类规则，但不违反修复逃生 ──
// DSH 提供 fs/delete-intent（之前没注册，run_code 里 unlink 删模板没人管）。
// 语义：只让「专门拦删除」的规则命中——argsPattern 认 Delete File（tmpl-keep-patch）或 applyToDelete:true（orm-readonly）；
// 纯 pathPattern 规则不管删除，否则 no-test-files 会把「删掉 _test.go」这个修复动作也拦住。
{
  const FXY = mkdtempSync(join(tmpdir(), 'canal-gates-fsdel.'))
  try {
    mkdirSync(join(FXY, 'sys/orm'), { recursive: true }); mkdirSync(join(FXY, 'dev/tmpl'), { recursive: true }); mkdirSync(join(FXY, 'events'), { recursive: true })
    writeFileSync(join(FXY, 'sys/orm/chain.go'), 'package orm\n'); writeFileSync(join(FXY, 'dev/tmpl/tmpl.go.tmpl'), 'package main\n')
    writeFileSync(join(FXY, 'events/x_test.go'), 'package events\n'); writeFileSync(join(FXY, 'README.md'), '# x\n')
    const { ctx, L } = makeCtx()
    await mount(ctx, { preset: 'canal' }, FXY)
    const a = mkAgent(FXY)
    const onDel = L['fs/delete-intent']?.[0]
    check('注册了 fs/delete-intent 守卫', typeof onDel === 'function')
    const del = async (p) => { try { await onDel({ displayPath: p }, { agent: a }, async () => ({ version: 'v1' })); return { kind: 'allow' } } catch (e) { return { kind: 'deny', reason: e.message, tag: e.canalGates } } }
    let r = await del(join(FXY, 'dev/tmpl/tmpl.go.tmpl'))
    check('fs/delete 删模板 → 拦 tmpl-keep-patch（argsPattern 认 Delete File）', r.kind === 'deny' && /tmpl-keep-patch/.test(r.reason), r.reason?.slice(0, 60))
    check('fs/delete 拒绝带结构化标记 layer=fs-intent', r.tag?.layer === 'fs-intent' && r.tag?.path?.endsWith('tmpl.go.tmpl'))
    r = await del(join(FXY, 'sys/orm/chain.go'))
    check('fs/delete 删 sys/orm → 拦 orm-readonly（applyToDelete:true）', r.kind === 'deny' && /orm-readonly/.test(r.reason), r.reason?.slice(0, 60))
    r = await del(join(FXY, 'events/x_test.go'))
    check('fs/delete 删 _test.go → 放行（修复逃生：路径规则不管删除）', r.kind === 'allow', r.reason)
    r = await del(join(FXY, 'README.md'))
    check('fs/delete 删普通文件 → 放行', r.kind === 'allow', r.reason)
    // write-intent 不受 deleteMode 影响：写 sys/orm 仍拦，写 _test.go 仍拦
    const onW = L['fs/write-intent'][0]
    let w = null; try { await onW({ displayPath: join(FXY, 'events/y_test.go') }, { agent: a }, async () => ({ kind: 'ok' })) } catch (e) { w = e }
    check('fs/write 写 _test.go → 仍拦 no-test-files（write 不受 deleteMode 影响）', w && /no-test-files/.test(w.message))
  } finally { rmSync(FXY, { recursive: true, force: true }) }
}

// ── Z) 稳定违规码 + 结构化 verdict：每条审计都带同一套 v 字段（审计/统计/回放共用）──
{
  const { ctx, L } = makeCtx()
  const FXZ = mkdtempSync(join(tmpdir(), 'canal-gates-verdict.'))
  try {
    const RULES = [
      { id: 'd-x', tools: ['bash'], commandPattern: '^deny-me$', action: 'deny', reason: 'x' },
      { id: 'w-x', tools: ['bash'], commandPattern: '^warn-me$', action: 'warn', reason: 'x' },
      { id: 'a-x', tools: ['bash'], commandPattern: '^ask-me$', action: 'ask', reason: 'x' },
    ]
    await mount(ctx, { preset: 'none', pstack: false, rules: RULES }, FXZ)
    const a = mkAgent(FXZ)
    const pre = L['tools/pre-execute'][0]
    for (const c of ['deny-me', 'warn-me', 'ask-me']) { try { await pre({ name: 'bash', args: { command: c }, agent: a }, async () => ({ kind: 'allow' })) } catch {} }
    const lines = readFileSync(join(process.env.DSH_HOME, 'canal-gates.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.v)
    const byCode = Object.fromEntries(lines.map((l) => [l.v.code, l.v]))
    check('verdict：deny 的稳定码 deny.<ruleId>，mode=tool', byCode['deny.d-x']?.decision === 'deny' && byCode['deny.d-x']?.tool === 'bash' && byCode['deny.d-x']?.mode === 'tool', JSON.stringify(byCode['deny.d-x']))
    check('verdict：warn 的稳定码 warn.<ruleId>', byCode['warn.w-x']?.decision === 'warn' && byCode['warn.w-x']?.ruleId === 'w-x')
    check('verdict：ask 的稳定码 ask.<ruleId>', byCode['ask.a-x']?.decision === 'ask')
    check('verdict：原有 ev 字段保留（向后兼容）', lines.every((l) => typeof l.ev === 'string' && typeof l.t === 'number'))
    // 判定事件（有 ruleId）必须带 mode/cwd；非判定事件（config-init、pstack-autoinstall 等）没有 mode 是对的
    const judged = lines.filter((l) => ['d-x', 'w-x', 'a-x'].includes(l.v.ruleId))   // 日志跨用例累积：只看本用例的三条
    check('verdict：判定事件都有 code/decision/mode/cwd（非判定事件不要求 mode）', judged.length >= 3 && judged.every((l) => l.v.code && l.v.decision && l.v.mode && l.v.cwd), JSON.stringify(judged.map((l) => l.v)))
    // 可按码聚合（灰度统计靠它）：同一码出现多次能数出来
    const count = lines.filter((l) => l.v.code === 'deny.d-x').length
    check('verdict：可按稳定码聚合（统计命中率）', count >= 1, `deny.d-x ×${count}`)
  } finally { rmSync(FXZ, { recursive: true, force: true }) }
}

// ── Q) canal-gates check CLI：不变式在 agent 之外也能跑（CI 兜底），退出码即结论 ──
{
  const FXQ = mkdtempSync(join(tmpdir(), 'canal-gates-cli.'))
  const CLI = new URL('../bin/check.mjs', import.meta.url).pathname
  try {
    mkdirSync(join(FXQ, '.gate'), { recursive: true }); writeFileSync(join(FXQ, '.gate/config.json'), JSON.stringify({ preset: 'none', pstack: false, invariants: [
      { id: 'inv-clean', run: '[ -f Makefile ] && echo has-makefile', compare: 'absolute', reason: '不许 Makefile' },
      { id: 'inv-must-exist', run: '[ -f go.mod ] || echo "missing go.mod"', compare: 'absolute', reason: 'go.mod 必须存在' },
      { id: 'inv-off', run: 'echo always', compare: 'absolute', enabled: false, reason: '关掉的不跑' },
    ], disableRules: [] }))
    writeFileSync(join(FXQ, 'go.mod'), 'module x\n')
    const run = (...args) => { try { return { code: 0, out: execFileSync('node', [CLI, ...args], { encoding: 'utf8' }) } } catch (e) { return { code: e.status, out: (e.stdout ?? '') + (e.stderr ?? '') } } }
    let r = run(FXQ)
    check('CLI：干净项目 → 退出码 0', r.code === 0 && /全部 2 条不变式通过/.test(r.out), r.out.slice(0, 80))
    check('CLI：enabled:false 的不变式不跑', !/inv-off/.test(r.out))
    writeFileSync(join(FXQ, 'Makefile'), 'all:\n')
    r = run(FXQ)
    check('CLI：违规 → 退出码 1，点名不变式与输出行', r.code === 1 && /❌ inv-clean/.test(r.out) && /has-makefile/.test(r.out), r.out.slice(0, 100))
    r = run('--json', FXQ)
    let j = null; try { j = JSON.parse(r.out) } catch {}
    check('CLI：--json 输出可解析的结构（CI 用），ok=false', j && j.ok === false && j.results.find((x) => x.id === 'inv-clean')?.lines?.[0] === 'has-makefile', r.out.slice(0, 100))
    r = run('--list', FXQ)
    check('CLI：--list 只列不跑', r.code === 0 && /2 条不变式/.test(r.out) && /inv-clean/.test(r.out) && /inv-must-exist/.test(r.out))
    rmSync(join(FXQ, 'Makefile'))
    r = run(FXQ)
    check('CLI：修好 → 退出码 0', r.code === 0)
    r = run('--json', FXQ)
    try { j = JSON.parse(r.out) } catch {}
    check('CLI：--json ok=true 且每条带 ok/lines', j?.ok === true && j.results.every((x) => typeof x.ok === 'boolean' && Array.isArray(x.lines)))
    // 子目录也能找到项目根（向上找 .gate）
    mkdirSync(join(FXQ, 'sub/dir'), { recursive: true })
    r = run(join(FXQ, 'sub/dir'))
    check('CLI：从子目录向上找 .gate', r.code === 0 && /全部 2 条/.test(r.out))
    // 没有配置的项目 → 退出码 2（用法/配置错误），不冒充「全过」
    const FXN = mkdtempSync(join(tmpdir(), 'canal-gates-cli-none.'))
    try { r = run(FXN); check('CLI：没有 .gate/config.json → 退出码 2（配置错误，不是 0）', r.code === 2, String(r.code) + ' ' + r.out.slice(0, 60)) } finally { rmSync(FXN, { recursive: true, force: true }) }
    // 真实 canal 仓库：10 条全过（CI 兜底的真实证据；它被改坏了这条就会红）
    r = run(CANAL)
    check('CLI：真实 canal 仓库 10 条不变式全过', r.code === 0 && /全部 10 条不变式通过/.test(r.out), r.out.split('\n').filter((l) => /❌/.test(l)).join(' | ').slice(0, 160))
  } finally { rmSync(FXQ, { recursive: true, force: true }) }
}

// ── PC) 提示词约定：用户原话的要求必须逐条对照，回合末验收，缺了不许结束 ──
{
  const { ctx, L, sections } = makeCtx()
  const FXP = mkdtempSync(join(tmpdir(), 'canal-gates-pcontract.'))
  try {
    mkdirSync(join(FXP, '.gate'), { recursive: true }); writeFileSync(join(FXP, '.gate/config.json'), JSON.stringify({ preset: 'none', pstack: false }))
    await mount(ctx, { preset: 'none', pstack: false }, FXP)
    const t = sections[0].text({ session: { header: { cwd: FXP } } })
    check('提示词约定：即使没有规则/预设，系统提示也注入「原话对照」要求', /提示词约定（硬约束）/.test(t) && /### 原话对照/.test(t))
    const mk = () => { const ev = []; const a = { session: { header: { id: 'pc', cwd: FXP }, snapshotEvents: () => ev }, steered: [], steer(m) { this.steered.push(m.content[0].text) } }; a.__ev = ev; return a }
    const prompt = (a, text) => L['agent/pre-step'][0]({ agent: a, messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }] }, () => {})
    const stop = (a) => L['agent/turn-stopping'][0]({ agent: a, turn: 1 }, () => {})
    const reply = (a, text) => a.__ev.push({ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text }] } } })
    const a = mk(); prompt(a, '修 X；补 Y；写 Z 的文档'); L['tools/result'][0]({ name: 'bash', args: { command: 'ls' }, agent: a }, { value: null })
    await stop(a)
    check('提示词约定：回复缺「原话对照」→ 续步，且文案给出格式', a.steered.length === 1 && /原话对照/.test(a.steered[0]) && /\[x\] 要求原文/.test(a.steered[0]), a.steered[0]?.split('\n')[1])
    reply(a, '做完了\n### 原话对照\n- [x] 修 X → 改了 a.go\n- [x] 补 Y → 加了 b\n- [ ] 写 Z 的文档 → 没时间')
    a.steered.length = 0; await stop(a)
    check('提示词约定：补了对照表（含 [ ] 未做项，诚实标注）→ 放行', a.steered.length === 0)
    const b = mk(); prompt(b, '你好'); await stop(b)
    check('提示词约定：纯聊天（无工具调用）→ 不要求', b.steered.length === 0)
    // 线上真实形态（2026-12-23）：对照表在回复中间、后面还有别的段落；流式分块也可能让标题和条目分开。条目在哪都算
    const e = mk(); prompt(e, '修 X'); L['tools/result'][0]({ name: 'bash', args: { command: 'ls' }, agent: e }, { value: null })
    reply(e, '做完了\n\n### 原话对照\n\n- [x] 修 X → 改了\n\n**两个边界**：\n\n1. 甲\n2. 乙')
    reply(e, '- [ ] 补 Y → 没做')   // 第二个 text 块（流式分片）
    await stop(e)
    check('提示词约定：对照表在中间 + 条目跨块 → 放行（不依赖标题在前/单块）', e.steered.length === 0, e.steered[0]?.split('\n')[1])
    const c = mk(); prompt(c, '做 A'); L['tools/result'][0]({ name: 'bash', args: { command: 'ls' }, agent: c }, { value: null })
    reply(c, '### 原话对照\n（见上文）')
    await stop(c)
    check('提示词约定：对照表存在但没有条目 → 续步', c.steered.length === 1, c.steered[0]?.split('\n')[1])
    const FXO = mkdtempSync(join(tmpdir(), 'canal-gates-pcontract-off.'))
    try {
      mkdirSync(join(FXO, '.gate'), { recursive: true }); writeFileSync(join(FXO, '.gate/config.json'), JSON.stringify({ preset: 'none', pstack: false, promptContract: false }))
      const { ctx: c2, L: L2, sections: s2 } = makeCtx(); await mount(c2, { preset: 'none', pstack: false, promptContract: false }, FXO)
      check('提示词约定：关掉开关 → 系统提示不注入', !/提示词约定（硬约束）/.test(s2[0].text({ session: { header: { cwd: FXO } } })))
      const d = { session: { header: { id: 'd', cwd: FXO }, snapshotEvents: () => [] }, steered: [], steer(m) { this.steered.push(m.content[0].text) } }
      L2['agent/pre-step'][0]({ agent: d, messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '做 A' }] }] }, () => {})
      L2['tools/result'][0]({ name: 'bash', args: { command: 'ls' }, agent: d }, { value: null })
      await L2['agent/turn-stopping'][0]({ agent: d, turn: 1 }, () => {})
      check('提示词约定：关掉开关 → 回合末不验收', d.steered.length === 0)
    } finally { rmSync(FXO, { recursive: true, force: true }) }
  } finally { rmSync(FXP, { recursive: true, force: true }) }
}

// ── PD) 面板 Host 路由：统一能力（pstack 层规则/能力表/可安装预设 → 保存时安装）──
{
  const base = mkdtempSync(join(tmpdir(), 'canal-gates-hostroute.'))
  const FX = join(base, 'proj'), DONOR = join(base, 'donor')
  const prevRoots = process.env.CANAL_GATES_PRESET_ROOTS
  const streamReq = (method, url, body) => {
    const req = { method, url, destroy() {}, on(ev, cb) { if (ev === 'data' && body !== undefined) cb(Buffer.from(JSON.stringify(body))); if (ev === 'end') cb(); return req } }
    return req
  }
  try {
    mkdirSync(join(FX, '.gate'), { recursive: true }); writeFileSync(join(FX, '.gate/config.json'), JSON.stringify({ preset: 'none' }))
    mkdirSync(join(FX, '.agents/skills/pstack'), { recursive: true }); writeFileSync(join(FX, '.agents/skills/pstack/SKILL.md'), '# pstack\n')
    mkdirSync(join(DONOR, '.gate/presets/testpreset'), { recursive: true })
    writeFileSync(join(DONOR, '.gate/presets/testpreset/preset.mjs'), "export default { id: 'testpreset', rules: [{ id: 'donor-rule', tools: ['write'], pathPattern: 'donor', action: 'deny', reason: 'donor rule' }], invariants: [{ id: 'donor-inv', run: 'echo x', compare: 'baseline', reason: 'donor inv' }] }\n")
    process.env.CANAL_GATES_PRESET_ROOTS = base
    const { ctx, L } = makeCtx(); mod.apply(ctx, mod.Config({}))
    const route = L['webserver/request'][0]
    const call = async (method, url, body) => { const res = { statusCode: 0, setHeader() {}, end(b) { this.body = JSON.parse(b) } }; await route(streamReq(method, url, body), res, () => { throw new Error('route next') }); return res }
    let res = await call('GET', '/__canal-gates/config?cwd=' + encodeURIComponent(FX))
    const b = res.body
    check('Host GET：preset:none 也返回 pstack 通用层 5 条规则（含完整条件）', b.pstackLayer?.rules?.length === 5 && b.pstackLayer.rules.some((r) => r.id === 'no-test-files' && r.pathPattern))
    check('Host GET：所有项目都返回 pstack 能力匹配表（always 12 条 + 规则 44 条，覆盖上游全部 60 个 skill）', b.pstackTable?.always?.length === 12 && b.pstackTable?.rules?.length === 44 && new Set([...b.pstackTable.always, ...b.pstackTable.rules.flatMap((r) => r.skills)]).size === 60)
    check('Host GET：返回 Canal Gates 版本号与更新状态（版本来自 package.json）', typeof b.version === 'string' && b.version === JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version && b.plugin?.current === b.version, JSON.stringify({ v: b.version, p: b.plugin?.current }))
    {
      const pres = await call('POST', '/__canal-gates/plugin', { action: 'bogus' })
      check('Host plugin 路由：非法 action → 400', pres.statusCode === 400)
      const pst = await call('GET', '/__canal-gates/plugin')
      check('Host plugin 路由：GET 返回版本与更新状态', pst.statusCode === 200 && pst.body.current === b.version && typeof pst.body.hasUpdate === 'boolean', JSON.stringify(pst.body).slice(0, 160))
    }
    check('Host GET：列出所有预设来源（可安装 testpreset 带 fromName）', b.availableWithSource?.some((x) => x.id === 'testpreset' && x.from !== 'this' && x.fromName === 'donor'), JSON.stringify(b.availableWithSource))
    res = await call('PUT', '/__canal-gates/config', { cwd: FX, config: { preset: 'testpreset' } })
    check('Host PUT：选可安装预设保存 → 安装进本项目并写配置', res.statusCode === 200 && existsSync(join(FX, '.gate/presets/testpreset/preset.mjs')) && JSON.parse(readFileSync(join(FX, '.gate/config.json'), 'utf8')).preset === 'testpreset')
    res = await call('GET', '/__canal-gates/config?cwd=' + encodeURIComponent(FX))
    check('Host GET：安装后本地目录有规则/不变式/完整条件（切换预览不再丢）', res.body.catalog?.rules?.[0]?.id === 'donor-rule' && res.body.catalog?.rules?.[0]?.pathPattern === 'donor' && res.body.catalog?.invariants?.[0]?.id === 'donor-inv' && Boolean(res.body.catalogs?.testpreset))
    res = await call('PUT', '/__canal-gates/config', { cwd: FX, config: { preset: 'missing-preset' } })
    check('Host PUT：不存在的预设被拒绝且不写配置', res.statusCode === 400 && JSON.parse(readFileSync(join(FX, '.gate/config.json'), 'utf8')).preset === 'testpreset')
  } finally {
    if (prevRoots === undefined) delete process.env.CANAL_GATES_PRESET_ROOTS; else process.env.CANAL_GATES_PRESET_ROOTS = prevRoots
    rmSync(base, { recursive: true, force: true })
  }
}

// ── PE) 面板保存 → 客户端 reload 的 GET 不能“吃掉”热生效（2026-12-23 线上发现：保存 disableRules 后面板计数变 4，gates_test 仍命中 no-test-files）──
{
  const FXP = mkdtempSync(join(tmpdir(), 'canal-gates-hot-after-get.'))
  try {
    mkdirSync(join(FXP, '.gate'), { recursive: true })
    writeFileSync(join(FXP, '.gate/config.json'), JSON.stringify({ preset: 'none', pstack: false, rules: [{ id: 'hot-probe', tools: ['bash'], commandPattern: '^echo hot-probe$', action: 'deny', reason: 'hot 规则' }] }))
    const L = {}
    const ctx = {
      logger: () => ({ info() {}, warn() {}, debug() {} }),
      effect(f) { const d = f(); return typeof d === 'function' ? d : () => {} },
      on(e, f) { (L[e] ??= []).push(f); return () => {} },
      inject(deps, cb) { cb({ effect: ctx.effect }) },
      tools: { register(def) { (L.__tools ??= {})[def.name] = def; return () => {} } },
      fiber: { entry: { id: 'canal-gates' } },
    }
    mod.apply(ctx, mod.Config({}))
    const EXE = { agent: mkAgent(FXP) }
    let r = await L.__tools.gates_test.execute({ tool: 'bash', command: 'echo hot-probe' }, EXE)
    check('PE 基线：自定义规则命中', r.hits.some((h) => h.id === 'hot-probe'), r.summary)
    const route = L['webserver/request'][0]
    const streamReq = (method, url, body) => {
      const req = { method, url, destroy() {}, on(ev, cb) { if (ev === 'data' && body !== undefined) cb(Buffer.from(JSON.stringify(body))); if (ev === 'end') cb(); return req } }
      return req
    }
    const call = async (method, url, body) => { const res = { statusCode: 0, setHeader() {}, end(b) { this.body = JSON.parse(b) } }; await route(streamReq(method, url, body), res, () => { throw new Error('route next') }); return res }
    let res = await call('PUT', '/__canal-gates/config', { cwd: FXP, config: { preset: 'none', pstack: false } })
    check('PE 面板保存成功（去掉 rule）', res.statusCode === 200 && !JSON.parse(readFileSync(join(FXP, '.gate/config.json'), 'utf8')).rules)
    await call('GET', '/__canal-gates/config?cwd=' + encodeURIComponent(FXP))   // 面板保存后会 reload：GET 会读一次配置
    r = await L.__tools.gates_test.execute({ tool: 'bash', command: 'echo hot-probe' }, EXE)
    check('PE 保存 → GET 读回 后，gates_test 必须立刻不再命中旧规则', r.hits.length === 0, r.summary)
    // 再次 PUT 加回规则（不 GET）：也要立即生效
    await call('PUT', '/__canal-gates/config', { cwd: FXP, config: { preset: 'none', pstack: false, rules: [{ id: 'hot-probe2', tools: ['bash'], commandPattern: '^echo hot2$', action: 'deny', reason: 'hot2' }] } })
    r = await L.__tools.gates_test.execute({ tool: 'bash', command: 'echo hot2' }, EXE)
    check('PE 再次保存（无 GET）后新规则立刻生效', r.hits.some((h) => h.id === 'hot-probe2'), r.summary)
  } finally { rmSync(FXP, { recursive: true, force: true }) }
}

// ── Z) pstack 版本命令接线：/gates pstack check|update [--dry-run] 走真实本地 HTTP 清单 ──
{
  const { createServer } = await import('node:http')
  const FXW = mkdtempSync(join(tmpdir(), 'canal-gates-pstack-wire.'))
  let hits = 0
  const server = createServer((req, res) => { hits++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ name: 'pstack', version: '9.9.9' })) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const prevUrl = process.env.CANAL_GATES_PSTACK_MANIFEST_URL
  const prevAuto = process.env.CANAL_GATES_PSTACK_AUTO
  process.env.CANAL_GATES_PSTACK_MANIFEST_URL = `http://127.0.0.1:${port}/plugin.json`
  process.env.CANAL_GATES_PSTACK_AUTO = '0'
  try {
    mkdirSync(join(FXW, '.gate'), { recursive: true }); writeFileSync(join(FXW, '.gate/config.json'), JSON.stringify({ preset: 'none' }) + '\n')
    const { ctx, L } = makeCtx()
    mod.apply(ctx, mod.Config({}))
    const out = await L.__command.handler({ rawInput: 'pstack check', cwd: FXW })
    check('pstack check：读上游清单并报告当前/上游版本（真实 HTTP 127.0.0.1）', hits === 1 && out.text.includes('上游 9.9.9') && out.text.includes('未安装'), out.text)
    const bad = await L.__command.handler({ rawInput: 'pstack wat', cwd: FXW })
    check('pstack 子命令：未知子命令给用法提示', bad.text.includes('/gates pstack check | update'), bad.text)
    const dr = await L.__command.handler({ rawInput: 'pstack update --dry-run', cwd: FXW })
    check('pstack update --dry-run：报告目标版本且不写入（没装 pstack 的项目不会擅自安装）', dr.text.includes('dry-run') && dr.text.includes('9.9.9') && JSON.parse(readFileSync(join(FXW, '.gate/config.json'), 'utf8')).preset === 'none', dr.text)
  } finally {
    if (prevUrl === undefined) delete process.env.CANAL_GATES_PSTACK_MANIFEST_URL; else process.env.CANAL_GATES_PSTACK_MANIFEST_URL = prevUrl
    if (prevAuto === undefined) delete process.env.CANAL_GATES_PSTACK_AUTO; else process.env.CANAL_GATES_PSTACK_AUTO = prevAuto
    await new Promise((r) => server.close(r))
    rmSync(FXW, { recursive: true, force: true })
  }
}


// ── Z2) 24h 后台只「检查」版本：只发 manifest 请求，绝不下 archive、不安装（更新必须用户点按钮）──
{
  const { createServer } = await import('node:http')
  const { ensurePstackReceipt } = await import('../pstack-update.mjs')
  const FXB = mkdtempSync(join(tmpdir(), 'canal-gates-pstack-bgcheck.'))
  let manifestHits = 0, archiveHits = 0
  const server = createServer((req, res) => {
    if (req.url.startsWith('/manifest')) { manifestHits++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version: '9.9.9' })) }
    else { archiveHits++; res.writeHead(200); res.end('should never happen') }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const saved = { manifest: process.env.CANAL_GATES_PSTACK_MANIFEST_URL, archive: process.env.CANAL_GATES_PSTACK_ARCHIVE_URL, auto: process.env.CANAL_GATES_PSTACK_AUTO, interval: process.env.CANAL_GATES_PSTACK_INTERVAL_MS, initial: process.env.CANAL_GATES_PSTACK_INITIAL_DELAY_MS, home: process.env.DSH_HOME }
  const home2 = mkdtempSync(join(tmpdir(), 'canal-gates-pstack-bgcheck-home.'))
  process.env.DSH_HOME = home2
  process.env.CANAL_GATES_PSTACK_MANIFEST_URL = `http://127.0.0.1:${port}/manifest.json`
  process.env.CANAL_GATES_PSTACK_ARCHIVE_URL = `http://127.0.0.1:${port}/archive.tar.gz`
  process.env.CANAL_GATES_PSTACK_AUTO = '1'
  process.env.CANAL_GATES_PSTACK_INTERVAL_MS = String(24 * 3600 * 1000)
  process.env.CANAL_GATES_PSTACK_INITIAL_DELAY_MS = '20'
  try {
    mkdirSync(join(FXB, '.gate'), { recursive: true }); writeFileSync(join(FXB, '.gate/config.json'), JSON.stringify({ preset: 'none' }) + '\n')
    const TPL = new URL('../pstack/', import.meta.url).pathname
    mkdirSync(join(FXB, '.agents/skills'), { recursive: true })
    cpSync(TPL, join(FXB, '.agents/skills/pstack'), { recursive: true })
    ensurePstackReceipt({ projectRoot: FXB, templateRoot: TPL })
    const { ctx, L } = makeCtx()
    mod.apply(ctx, mod.Config({}))
    L['agent/inbox/inserted'][0]({ agent: mkAgent(FXB), message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } })
    await new Promise((r) => setTimeout(r, 600))
    check('24h 后台自动检查：只发 manifest 请求拿到上游版本 9.9.9', manifestHits >= 1 && archiveHits === 0, `manifest=${manifestHits} archive=${archiveHits}`)
    check('后台检查不下载不安装：项目仍是 0.15.51（更新必须用户点按钮）', JSON.parse(readFileSync(join(FXB, '.agents/skills/pstack/upstream/plugin.json'), 'utf8')).version === '0.15.51' && archiveHits === 0)
    const statusFile = join(home2, 'canal-gates-pstack-status.json')
    const cached = JSON.parse(readFileSync(statusFile, 'utf8'))
    check('后台检查结果写入状态缓存（latest 9.9.9 → pstack 页面才能显示「更新到 v9.9.9」按钮）', Object.values(cached).some((v) => v.latest === '9.9.9'))
  } finally {
    if (saved.manifest === undefined) delete process.env.CANAL_GATES_PSTACK_MANIFEST_URL; else process.env.CANAL_GATES_PSTACK_MANIFEST_URL = saved.manifest
    if (saved.archive === undefined) delete process.env.CANAL_GATES_PSTACK_ARCHIVE_URL; else process.env.CANAL_GATES_PSTACK_ARCHIVE_URL = saved.archive
    if (saved.auto === undefined) delete process.env.CANAL_GATES_PSTACK_AUTO; else process.env.CANAL_GATES_PSTACK_AUTO = saved.auto
    if (saved.interval === undefined) delete process.env.CANAL_GATES_PSTACK_INTERVAL_MS; else process.env.CANAL_GATES_PSTACK_INTERVAL_MS = saved.interval
    if (saved.initial === undefined) delete process.env.CANAL_GATES_PSTACK_INITIAL_DELAY_MS; else process.env.CANAL_GATES_PSTACK_INITIAL_DELAY_MS = saved.initial
    if (saved.home !== undefined) process.env.DSH_HOME = saved.home
    await new Promise((r) => server.close(r))
    rmSync(FXB, { recursive: true, force: true }); rmSync(home2, { recursive: true, force: true })
  }
}


// ── Z3) 门禁总开关 enabled=false：工具门禁 / 回合约定 / 系统提示注入全部停；Config schema 保留 enabled / pstack（面板保存不再被剥掉）──
{
  const FXZ = mkdtempSync(join(tmpdir(), 'canal-gates-enabled.'))
  try {
    mkdirSync(join(FXZ, '.agents/skills/pstack'), { recursive: true })
    writeFileSync(join(FXZ, '.agents/skills/pstack/SKILL.md'), '# pstack\n- 约束\n')
    const cfg = { preset: 'none', enabled: false, pstack: true, pstackMode: 'auto',
      rules: [{ id: 'z-deny', tools: ['bash'], commandPattern: '^echo z-deny$', action: 'deny', reason: 'deny z' }],
      turnChecks: [{ id: 'z-check', kind: 'instruction', instruction: 'z-check', evidencePattern: 'zzz' }] }
    const { ctx, L, sections } = makeCtx(); const agent = mkAgent(FXZ)
    await mount(ctx, cfg, FXZ)
    const r = await L['tools/pre-execute'][0]({ name: 'bash', args: { command: 'echo z-deny' }, agent }, async () => ({ kind: 'allow' }))
    check('enabled=false：工具门禁不生效（本该 deny 的调用被放行）', r?.kind === 'allow', JSON.stringify(r))
    check('enabled=false：系统提示不注入规则 / pstack 约束 / 能力', sections[0].text({ session: agent.session }) === '', sections[0].text({ session: agent.session }).slice(0, 80))
    let steered = 0; agent.steer = () => { steered++ }
    L['agent/inbox/inserted'][0]({ agent, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我看看' }] } })
    await L['agent/turn-stopping'][0]({ agent, turn: 1, signal: new AbortController().signal })
    check('enabled=false：回合末不续步（回合约定 / 原话对照都不触发）', steered === 0, `steers=${steered}`)
    const sc = mod.Config({ enabled: false, pstack: false }).get()
    check('Config schema 保留 enabled 与 pstack（之前保存时会被剥掉）', sc.enabled === false && sc.pstack === false, JSON.stringify(sc))
    writeFileSync(join(FXZ, '.gate/config.json'), JSON.stringify({ ...cfg, enabled: true }, null, 2) + '\n')
    const { ctx: ctx2, L: L2 } = makeCtx(); const agent2 = mkAgent(FXZ)
    mod.apply(ctx2, mod.Config({}))
    const r2 = await L2['tools/pre-execute'][0]({ name: 'bash', args: { command: 'echo z-deny' }, agent: agent2 }, async () => ({ kind: 'allow' }))
    check('enabled=true（改 config.json 即热生效）：工具门禁恢复拦截', r2?.kind === 'deny' && /z-deny/.test(r2.reason ?? ''), JSON.stringify(r2).slice(0, 120))
  } finally { rmSync(FXZ, { recursive: true, force: true }) }
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
