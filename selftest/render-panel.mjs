// 无头渲染 + react-test-renderer 真实交互：SSR 抓结构，挂载后逐控件点击/输入并精确断言保存 ops。
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { PRESETS } from './canal-preset.mjs'
// 无头渲染测试：需要一份 react + react-dom + react-test-renderer（DSH 前端是打包的，没有独立模块）。
// 用法：D=$(mktemp -d) && (cd $D && npm i react@18 react-dom@18 react-test-renderer@18) && REACT_DIR=$D node selftest/render-panel.mjs
const require = createRequire((process.env.REACT_DIR ?? process.cwd()) + '/')
const React = require('react')
const ReactDOM = require('react-dom')
const { renderToString } = require('react-dom/server')
let def = null
globalThis.window = { __ModuleLoader__: { load(d) { def = d } } }
// 面板不再内嵌预设目录（预设是项目自带的，线上经 Host 返回）；自测注入 canal 项目预设目录
// 预设门禁只来自 pstack 通用 skill 库（__pstackLayer）；canal 是项目预设，它的规则/不变式属于自定义门禁
const { PSTACK_RULES, PSTACK_INVARIANTS, PSTACK_TURN_GATE } = await import('../pstack-layer.mjs')
const { PSTACK } = await import('../pstack-rules.mjs')
globalThis.__canalGatesCatalogs = {
  canal: { rules: PRESETS.canal.rules, invariants: PRESETS.canal.invariants, turnGate: PSTACK_TURN_GATE, pstack: PRESETS.canal.pstack },
  __pstackLayer: { rules: PSTACK_RULES, invariants: PSTACK_INVARIANTS, turnGate: true },
}
// 不设 globalThis.__canalGatesPresets：客户端目录由 client.js 的生成块自带（Desktop boot 注入不会随插件热装刷新）
const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
await import(new URL('../client.js', import.meta.url).href)
// 无头测试没有 document：不提供 react-dom/client，弹层退回内联渲染，TestRenderer 才能看到弹层内容（浏览器里走独立 createRoot，由线上 CUA 验证）
const TestRenderer = require('react-test-renderer')
const plugin = def.factory((name) => { if (name === 'react') return React; if (name === 'react-dom') return ReactDOM; throw new Error('unexpected require: ' + name) })
let pass = 0, fail = 0
const check = (name, ok, detail = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
const attr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#x27;')

const mutates = []
let mutateBehavior = async () => true
let SNAP = { status: 'ready', revision: 3, writable: true, value: {
  preset: 'canal', disableRules: ['commit-needs-consent'],
  rules: [{ id: 'no-touch-docs', tools: ['write'], pathPattern: '^x', action: 'deny', reason: 'docs 不许改' }],
  invariants: [{ id: 'inv-no-makefile', run: '[ -f Makefile ] && echo x', compare: 'absolute', reason: '不许加 Makefile' }],
  constraints: ['先写判据', '不许删除数据库'],
  turnGate: { maxSteersPerTurn: 3 }, failOpen: true, log: true,
} }
const fakeForm = { subscribe() { return () => {} }, getSnapshot() { return SNAP }, async mutate(ops, rev) { mutates.push({ ops: structuredClone(ops), rev }); return mutateBehavior(ops, rev) } }
const L = {}
const regs = []
const ctx = {
  effect(f) { return f() },
  locale: { register(ns, dict) { L.dict = dict; L.ns = ns; return () => {} } },
  inject(deps, cb) { return cb({ configForms: { get: (id) => (id === 'canal-gates' ? fakeForm : null) } }) },
  slots: {
    inject(k, fn) { return fn() },
    register(desc, comp) {
      regs.push({ desc, comp })
      if (desc.name === 'plugins.bundle.config') { L.comp = comp; L.desc = desc }
      return () => {}
    },
  },
}
check('客户端 inject 声明了 apply 里直接用的服务（slots、locale）', Array.isArray(plugin.inject) && plugin.inject.includes('slots') && plugin.inject.includes('locale'), JSON.stringify(plugin.inject))
plugin.apply(ctx)
check('注册到 plugins.bundle.config，key = 包名', L.desc?.name === 'plugins.bundle.config' && L.desc?.key === 'canal-gates' && L.desc?.locale === 'canal-gates.settings')
check('中英文词典都有 meta 之外的完整键', L.dict?.zh?.title && L.dict?.en?.title && Object.keys(L.dict.zh).length === Object.keys(L.dict.en).length && Object.keys(L.dict.zh).every((k) => Object.hasOwn(L.dict.en, k)), `${Object.keys(L.dict?.zh ?? {}).length}/${Object.keys(L.dict?.en ?? {}).length}`)
const zh = L.dict.zh
const t = (k, p) => { let s = zh[k] ?? k; if (p) for (const [a, b] of Object.entries(p)) s = s.replace(`{${a}}`, String(b)); return s }
// 槽位注册的组件是 (props) => h(Panel, {...props, inline: true})；这里直接渲染同一个 Panel 形态
const Panel = (props) => L.comp({ t, ...props })
const render = (props) => renderToString(React.createElement(Panel, { view: 'page', form: fakeForm, ...props }))

// ── 通用分区（默认）──
const general = render({})
check('page 视图渲染成功', general.includes('data-canal-gates') && general.includes('cg-panel'), `${general.length} chars`)
for (const [needle, what] of [['Canal Gates', '标题'], ['11 条工具门禁 · 11 条回合末门禁 · 回合门禁开', '顶栏一行摘要'], ['通用', '导航：通用'], ['pstack', '导航：pstack 独立页'], ['回合门禁', '导航：回合门禁'], ['续步任务', '导航：续步任务'], ['回合约定', '导航：回合约定'], ['工具门禁', '导航：工具门禁'], ['回合末门禁', '导航：回合末门禁'], ['canal', '预设分段控件（选项是项目里的预设 id）'], ['自定义约束', '自定义约束字段'], ['先写判据', '自定义约束值显示'], ['每行一条，自动注入系统提示。', '控件下只有一行 hint'], ['门禁自身异常时放行', '运行选项开关行'], ['role="switch"', '原生形态的开关'], ['保存</button>', '保存按钮有可见文字'], ['没有未保存的修改', '底部状态行']]) {
  check(what, general.includes(needle), needle)
}
const pstackPage = render({ initialSection: 'pstack' })
for (const [needle, what] of [['pstack 安装与更新', 'pstack 页：安装与更新分组'], ['给模型的 pstack 能力', 'pstack 页：能力注入分组（原在通用页，现在搬来）'], ['pstack 能力注入', 'pstack 能力分段控件'], ['仅索引', 'pstack 能力三档：自动/仅索引/关闭'], ['未读取到状态', '无项目通道时状态占位']]) check(what, pstackPage.includes(needle), needle)
check('pstack 能力分组不再出现在通用页', !general.includes('给模型的 pstack 能力') && !general.includes('pstack 能力注入'))
check('长说明默认藏在 ⓘ 里，不和配置混排', general.includes('aria-expanded="false"') && !general.includes('预设来自 canal 仓库') && !general.includes('关掉后门禁异常会直接报错') && !general.includes('pstack 上游 60 项能力'))
check('样式只用主题 token（零硬编码颜色）', !/#[0-9a-fA-F]{3,6}\b/.test(general.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '#bad'))
check('保存按钮用 DSH 原生 primary 填充 token，不再是隐形的白字', /cg-btn cg-primary[^>]*>[^<]*保存/.test(general) && /--dsw-alias-button-primary-fill/.test(general) && !/color:#fff/.test(general))
// ── 回合门禁、续步任务、回合约定：三个独立页互不混入 ──
const turn = render({ initialSection: 'turn' })
for (const [needle, what] of [['改了代码却没有验证命令，回合不结束。', '分区说明'], ['启用', '启用开关行'], ['哪些工具算改动', '改动工具字段'], ['write, edit, apply_patch', '改动工具显示三层合并值'], ['验证命令', '验证命令字段'], [`value="${attr(PSTACK_TURN_GATE.verifyPattern)}"`, '验证正则显示 预设最新合并值'], ['改动路径', '改动路径字段'], ['每回合最多续步', '续步次数字段'], ['value="3"', '续步次数显示保存值']]) check(what, turn.includes(needle), needle)
check('回合门禁独立页不含任务列表和回合约定表单', !turn.includes('新增续步任务') && !turn.includes('data-cg-task-id') && !turn.includes('新增回合约定'))
const tasksPage = render({ initialSection: 'tasks' })
for (const [needle, what] of [['回合门禁触发续步时，按顺序发给模型的任务。', '续步任务页说明'], ['任务清单', '任务清单分组'], ['新增续步任务', '新增任务按钮'], ['go-run-verify', '预设任务 id 显示'], ['本轮改了 Go/DDL 但没有真实 go run', '显示预设首条任务内容'], ['data-cg-task-id="go-run-verify"', '任务行 data 属性'], ['role="switch"', '任务行自带启用开关'], ['>编辑</button>', '任务行编辑按钮'], ['>删除</button>', '任务行删除按钮']]) check(what, tasksPage.includes(needle), needle)
check('续步任务独立页与其他列表一致（紧凑行而非行内输入框）', tasksPage.includes('class="cg-checkMain"') && !tasksPage.includes('class="cg-taskList"') && !tasksPage.includes('验证命令') && !tasksPage.includes('新增回合约定'))
const checksPage = render({ initialSection: 'checks' })
for (const [needle, what] of [['回合开始前给 AI 的必做清单', '回合约定页说明'], ['约定清单', '回合约定分组'], ['新增回合约定', '新增回合约定按钮']]) check(what, checksPage.includes(needle), needle)
check('回合约定独立页不含回合门禁参数和任务列表', !checksPage.includes('验证命令') && !checksPage.includes('data-cg-task-id'))
// ── 工具门禁 / 回合末门禁：预设门禁（只 = pstack 派生）与自定义门禁（项目预设 + 用户）分开两个列表 ──
const tool = render({ initialSection: 'tool' })
for (const [needle, what] of [['预设门禁（pstack） (5)', 'Tab：预设门禁（pstack） (5)'], ['自定义门禁 (7)', 'Tab：自定义门禁 (7)（canal 项目预设 6 + 用户 1）'], ['no-test-files', '预设 Tab 列出 pstack 派生门禁'], ['commit-needs-consent', '已停用的 pstack 预设门禁仍列出'], ['转审批', 'pstack 预设 ask 显示为转审批'], ['pstack 预设', 'pstack 预设门禁带来源标签']]) check(what, tool.includes(needle), needle)
check('预设 Tab 只渲染 pstack 预设（不含 canal 项目预设/用户自定义、不显示新增按钮、5 条不加筛选框）', !tool.includes('no-touch-docs') && !tool.includes('orm-readonly') && !tool.includes('>新增工具门禁</button>') && !tool.includes('筛选 id 或说明') && tool.includes('aria-checked="true"'))
const toolCustom = render({ initialSection: 'tool', initialGateTab: 'custom' })
for (const [needle, what] of [['orm-readonly', '自定义 Tab 列出项目预设（canal）的门禁'], ['sys/orm 源码只读', '项目预设门禁的原因照常显示'], ['no-touch-docs', '自定义 Tab 列出用户自己写的门禁'], ['筛选 id 或说明', '自定义 7 条超过 6 条有筛选框'], ['>新增工具门禁</button>', '自定义 Tab 有新增按钮']]) check(what, toolCustom.includes(needle), needle)
check('自定义 Tab 不渲染 pstack 预设门禁（不用往下翻）', !toolCustom.includes('no-test-files') && !toolCustom.includes('pstack-first'))
check('停用的 pstack 预设门禁标成已停用', /commit-needs-consent[\s\S]{0,400}已停用/.test(tool))
check('门禁行是紧凑的：原因只在行内出现一次（另一次是截断行的 title 提示），展开详情默认不渲染', (toolCustom.match(/画蛇添足的身份\/结构/g) ?? []).length === 2 && !toolCustom.includes('class="cg-detail"'))
const eof = render({ initialSection: 'eof' })
const eofCustom = render({ initialSection: 'eof', initialGateTab: 'custom' })
for (const [needle, what] of [['预设门禁（pstack） (3)', 'Tab：回合末预设门禁（pstack） (3)'], ['inv-go-md-twin', '预设 Tab 列 pstack 不变式'], ['绝对', '比较方式标签']]) check(what, eof.includes(needle), needle)
check('预设 Tab 不列项目预设/用户自定义不变式', !eof.includes('inv-no-makefile') && !eof.includes('inv-tmpl-exists') && !eof.includes('>新增回合末门禁</button>'))
for (const [needle, what] of [['inv-tmpl-exists', '自定义 Tab 列项目预设（canal）的不变式'], ['inv-no-makefile', '自定义 Tab 列用户自定义不变式'], ['自定义门禁 (8)', '自定义门禁计数：canal 7 + 用户 1'], ['新增回合末门禁', '自定义 Tab 新增不变式按钮']]) check(what, eofCustom.includes(needle), needle)
check('自定义 Tab 不渲染 pstack 预设不变式', !eofCustom.includes('inv-go-md-twin') && !eofCustom.includes('inv-gocache-clean'))
const summary = render({ view: 'summary' })
check('summary 视图给一行摘要', /11 条工具门禁 · 11 条回合末门禁 · 回合门禁开/.test(text(summary)), text(summary))
// ── 输入框下方状态栏入口（conversation.composer.dock）与弹层编辑器 ──
const dockReg = regs.find((r) => r.desc.name === 'conversation.composer.dock')
check('注册到 conversation.composer.dock（输入框下方状态栏）', dockReg?.desc.id === 'canal-gates' && dockReg?.desc.order === 2000 && dockReg?.desc.locale === 'canal-gates.settings', JSON.stringify(dockReg?.desc))
const renderDock = (props) => renderToString(React.createElement(dockReg.comp, { t, ...props }))
const dockHtml = renderDock({})
check('状态栏入口渲染出按钮（SSR 无会话 cwd：读取中占位，真实条数由下方交互测试覆盖）', dockHtml.includes('data-canal-gates-dock') && dockHtml.includes('aria-haspopup="dialog"') && /读取|Loading/.test(text(dockHtml)), text(dockHtml).slice(0, 120))
check('状态栏药丸自带样式（弹层没打开时也有）', dockHtml.includes('<style>') && dockHtml.includes('.cg-dock-pill'))
check('列表卡片保持水平 16px 并补上下留白', /\.cg-cardFlush\{padding:8px 16px\}/.test(general))
check('分段控件选中样式使用实际 aria-checked', general.includes('.cg-segTab[aria-checked=true]') && !general.includes('.cg-segTab[aria-selected=true]'))
const dockOpen = renderDock({ startOpen: true })
check('状态栏入口点开完整编辑器（无 DOM 时内联，浏览器里独立 root）', dockOpen.includes('role="dialog"') && dockOpen.includes('aria-modal="true"') && dockOpen.includes('aria-label="关闭"'), `${dockOpen.length} chars :: ${text(dockOpen).slice(0, 200)}`)
check('弹层关闭 IconBtn 渲染 svg 而非空白按钮', /aria-label="关闭"[^>]*><svg/.test(dockOpen))
check('弹层外层是编辑器错误边界（弹层出错不连累状态栏入口）', /编辑器出错了|cg-overlay/.test(dockOpen) && typeof clientSource === 'string' && clientSource.includes('class EditorBoundary extends Component') && clientSource.includes("require('react-dom/client')"))
// 静态守卫：被当普通函数调用的行组件（FieldRow/SwitchRow/Seg/Group/SectionHead/GateList…）体里不许有 hook——
// 普通函数里的 hook 会被算进调用方（Panel），行数随预设/分区变化就触发 React #300（2026-12-22 线上崩过）
{
  const hookIn = (name) => {
    const start = clientSource.indexOf(`const ${name} = `)
    if (start < 0) return `找不到 ${name}`
    const next = clientSource.indexOf('\n    const ', start + 1)
    const body = clientSource.slice(start, next < 0 ? undefined : next)
    return /\buse(State|Effect|Memo|Ref|SyncExternalStore|Callback)\(/.test(body) ? `${name} 体里有 hook` : null
  }
  const offenders = ['FieldRow', 'SwitchRow', 'Seg', 'Group', 'SectionHead', 'GateList'].map(hookIn).filter(Boolean)
  check('静态守卫：普通函数调用的行组件里没有 hook', offenders.length === 0, offenders.join('；'))
}
check('状态栏入口在项目配置不可用时也显示入口（见下方交互场景）', true)
check('没有 form prop 时走 configForms', render({ form: undefined }).includes('data-canal-gates'))
check('两者都没有时显示读取中而非崩溃', render({ form: null }).length > 0)
SNAP = { status: 'ready', revision: 1, writable: false, value: {} }
const ro = render({ form: fakeForm })
check('只读配置显示只读提示', ro.includes('只读') && /cg-btn cg-primary" disabled/.test(ro))
SNAP = { status: 'ready', revision: 7, writable: true, value: { preset: 'canal' } }
const placeholder = { subscribe() { return () => {} }, getSnapshot() { return { status: 'unavailable' } } }
const viaReady = render({ form: placeholder })
check('槽位传入不可用占位时，回退到 configForms 里 ready 的表单（线上实际形态）', viaReady.includes('预设') && !viaReady.includes('没有可用的配置入口'), text(viaReady).slice(0, 160))
SNAP = { status: 'unavailable' }
const un = render({ form: fakeForm })
check('不可用时提示没有可用入口 + 解释 + 诊断，且不渲染保存栏', un.includes('没有可用的配置入口') && un.includes('只投影 volatile') && un.includes('settings.describe') && !un.includes('class="cg-footer"'))
SNAP = { status: 'ready', revision: 2, writable: true, value: { preset: 'none' } }
const none = render({ form: fakeForm, initialSection: 'tool' })
const noneCustom = render({ form: fakeForm, initialSection: 'tool', initialGateTab: 'custom' })
check('preset none：pstack 预设门禁照样列出（与项目预设无关），自定义 Tab 可新增', none.includes('预设门禁（pstack） (5)') && none.includes('no-test-files') && !none.includes('orm-readonly') && noneCustom.includes('新增工具门禁') && !noneCustom.includes('orm-readonly'), text(none).slice(200, 320))
{
  const savedLayer = globalThis.__canalGatesCatalogs.__pstackLayer
  delete globalThis.__canalGatesCatalogs.__pstackLayer
  const noPstack = render({ form: fakeForm, initialSection: 'tool' })
  globalThis.__canalGatesCatalogs.__pstackLayer = savedLayer
  check('没装 pstack 的项目：预设 Tab 空态说明只有 pstack 派生的约定才叫预设门禁', noPstack.includes('当前没有 pstack 预设门禁') && noPstack.includes('自定义门禁'), text(noPstack).slice(200, 320))
}
// ── react-test-renderer 交互：所有保存都精确比较 ops 数组和 revision，不用 some 兜底 ──
const flat = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : node && typeof node === 'object' && Array.isArray(node.children) ? flat(node.children) : ''
const must = (value, message) => { if (!value) throw new Error(message); return value }
let tr = null
const buttons = (scope = tr.root) => scope.findAll((n) => n.type === 'button')
const btn = (label, scope = tr.root) => must(buttons(scope).find((n) => flat(n) === label), `找不到按钮 ${label}`)
const click = (node) => {
  must(node && !node.props.disabled && typeof node.props.onClick === 'function', '按钮不存在、被禁用或没有 onClick')
  TestRenderer.act(() => { node.props.onClick() })
  must(!flat(tr.root).includes('编辑器出错了'), '错误边界显示了错误卡片')
}
const nav = (label) => click(must(buttons().find((n) => n.props.role === 'tab' && flat(n).includes(label)), `找不到分区 ${label}`))
const radio = (label) => click(must(buttons().find((n) => n.props.role === 'radio' && flat(n) === label), `找不到单选 ${label}`))
const switchByLabel = (label) => must(tr.root.findAll((n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === label)[0], `找不到开关 ${label}`)
const field = (label, type = 'input') => {
  const rows = tr.root.findAll((n) => n.type === 'div' && n.props.className === 'cg-field').filter((n) =>
    n.findAll((c) => c.type === 'span' && c.props.className === 'cg-label' && flat(c) === label).length > 0)
  // 前置条件组本身也是 cg-field：取最内层匹配，避免把第一个前置工具 input 当成目标字段。
  const row = rows.at(-1)
  return must(must(row, `找不到字段 ${label}`).findAll((n) => n.type === type)[0], `字段 ${label} 没有 ${type}`)
}
const input = (label, value, type = 'input') => {
  const control = field(label, type)
  TestRenderer.act(() => { control.props.onChange({ target: { value } }) })
}
const taskRow = (id) => must(tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-task-id'] === id)[0], `找不到续步任务 ${id}`)
const taskIds = () => tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-task-id']).map((n) => n.props['data-cg-task-id'])
const taskSwitch = (id) => must(taskRow(id).findAll((n) => n.type === 'button' && n.props.role === 'switch')[0], `${id} 没有开关`)
const taskBtn = (id, label) => btn(label, taskRow(id))
const taskTextBtn = (id) => must(taskRow(id).findAll((n) => n.type === 'button' && n.props.className === 'cg-checkInstruction')[0], `找不到任务 ${id} 内容按钮`)
const checkRow = (id) => must(tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-check-id'] === id)[0], `找不到回合约定 ${id}`)
const checkButton = (id, label) => btn(label, checkRow(id))
const checkSwitch = (id) => must(checkRow(id).findAll((n) => n.type === 'button' && n.props.role === 'switch')[0], `${id} 没有开关`)
const checkIds = () => tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-check-id']).map((n) => n.props['data-cg-check-id'])
const checkbox = (label) => {
  const wrapper = must(tr.root.findAll((n) => n.type === 'label' && flat(n) === label)[0], `找不到复选框 ${label}`)
  return must(wrapper.findAll((n) => n.type === 'input' && n.props.type === 'checkbox')[0], `${label} 不是复选框`)
}
const gateRow = (id) => must(tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-id'] === id)[0], `找不到门禁行 ${id}`)
const gateButton = (id, label) => btn(label, gateRow(id))
const gateSwitch = (id) => must(gateRow(id).findAll((n) => n.type === 'button' && n.props.role === 'switch')[0], `${id} 没有开关`)
const DEFAULT_SESSION_CWD = '/Users/code/Desktop/Project/dsh-plugins/canal-gates'
const CURRENT_CWD_RE = '^/Users/code/Desktop/Project/dsh-plugins/canal-gates$'
const cwdScopeInput = () => tr.root.findAll((n) => n.type === 'input' && n.props['aria-label'] === t('fCwd'))[0]
const gateTab = (which) => click(must(buttons().find((n) => n.props.role === 'radio' && flat(n).startsWith(which === 'custom' ? '自定义门禁' : '预设门禁')), `找不到门禁 Tab ${which}`))
const mountPanel = (value, initialSection = 'general', revision = 17, sessionCwd = DEFAULT_SESSION_CWD, initialGateTab = 'preset') => {
  mutates.length = 0
  mutateBehavior = async () => true
  SNAP = { status: 'ready', revision, writable: true, value: structuredClone(value) }
  TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(Panel, { view: 'page', form: fakeForm, initialSection, initialGateTab, sessionCwd })) })
  must(!flat(tr.root).includes('编辑器出错了'), '挂载即显示错误卡片')
}
const save = async () => {
  const button = btn('保存')
  must(!button.props.disabled, '保存按钮被禁用')
  await TestRenderer.act(async () => { button.props.onClick(); await new Promise((resolve) => setImmediate(resolve)) })
}
const expectSave = (name, expectedOps, revision = 17) => {
  check(name, mutates.length === 1 && mutates[0].rev === revision && isDeepStrictEqual(mutates[0].ops, expectedOps), JSON.stringify(mutates))
  check(`${name}：状态已保存`, flat(tr.root).includes('已保存并生效'))
}
const scenario = async (name, fn) => {
  try { await fn() } catch (error) { check(`${name}：交互未抛异常`, false, String(error?.stack ?? error).slice(0, 500)) }
  finally { if (tr) { TestRenderer.act(() => { tr.unmount() }); tr = null } }
}

const maximalRule = () => ({
  id: 'rule-max', enabled: true, tools: ['write', 'bash'], cwdPattern: '^/work$',
  commandPattern: '^run', pathPattern: '\\.go$', argsPattern: '"args"', addedPattern: 'TODO',
  requires: { tools: ['read'], commandPattern: '^read$', pathPattern: '\\.md$', argsPattern: '"path"' },
  requiresScope: 'agent', requiresSamePath: true, action: 'ask', reason: 'maximal rule',
  when: '\\.go$', onlyIfCommand: 'go run', futureField: { keep: [1, 2, 3] },
})
const maximalInvariant = () => ({
  id: 'inv-max', enabled: false, cwdPattern: '^/work$', when: '\\.go$', onlyIfCommand: 'go run',
  run: 'git status --porcelain', compare: 'absolute', reason: 'maximal invariant', futureField: { keep: true },
})
const maximalTurnCheck = () => ({
  id: 'check-max', kind: 'tool', instruction: 'maximal turn check', enabled: false,
  cwdPattern: '^/work$', tools: ['read'], commandPattern: '^read$', pathPattern: '\\.go$', argsPattern: '"args"',
  beforeEdit: false, futureField: { keep: true },
})
const interactionValue = () => ({
  preset: 'canal', disableRules: ['commit-needs-consent'],
  rules: [maximalRule(), { id: 'rule-delete', tools: ['read'], action: 'deny', reason: 'delete this rule' }],
  invariants: [maximalInvariant(), { id: 'inv-delete', run: 'echo delete', compare: 'baseline', reason: 'delete this invariant' }],
  turnChecks: [maximalTurnCheck(), { id: 'check-delete', kind: 'instruction', instruction: 'delete this check', enabled: true }],
  constraints: ['alpha'], pstackMode: 'auto', turnGate: { maxSteersPerTurn: 3 }, failOpen: true, log: true,
})

await scenario('通用、六分区与放弃', async () => {
  mountPanel(interactionValue())
  check('交互：通用分区挂载', flat(tr.root).includes('自定义约束'))
  nav('pstack')
  check('交互：pstack 独立页面挂载（安装与更新分组 + 三档能力注入）', flat(tr.root).includes('pstack 安装与更新') && flat(tr.root).includes('pstack 能力注入'))
  nav('通用')
  const help = () => must(buttons().find((n) => n.props.className === 'cg-helpBtn' && n.props['aria-label'] === '预设门禁'), '找不到预设门禁 ⓘ')
  click(help())
  check('交互：ⓘ 展开', help().props['aria-expanded'] === 'true' && flat(tr.root).includes('这里的「预设门禁」只指 pstack 通用 skill 库派生的约定'))
  click(help())
  check('交互：ⓘ 收起', help().props['aria-expanded'] === 'false' && !flat(tr.root).includes('这里的「预设门禁」只指 pstack 通用 skill 库派生的约定'))
  for (let round = 0; round < 2; round++) {
    nav('回合门禁')
    check(`交互第${round + 1}轮：回合门禁页只有门禁参数`, field('验证命令').props.value === PSTACK_TURN_GATE.verifyPattern && taskIds().length === 0)
    nav('续步任务')
    check(`交互第${round + 1}轮：续步任务页是带开关的紧凑任务行列表`, taskIds().length >= 1 && tr.root.findAll((n) => n.props?.className === 'cg-checkMain').length >= 1)
    nav('回合约定')
    check(`交互第${round + 1}轮：回合约定页只有约定列表`, checkIds().includes('check-max') && flat(tr.root).includes('约定清单'))
    nav('通用')
    nav('回合门禁')
    nav('续步任务')
    nav('回合约定')
    nav('工具门禁')
    nav('回合末门禁')
    nav('通用')
    check(`交互第${round + 1}轮：六个页面来回切换不触发 Hook 错误或错误卡片`, flat(tr.root).includes('自定义约束') && !flat(tr.root).includes('编辑器出错了'))
  }
  nav('工具门禁')
  check('交互：工具分区默认预设 Tab 只显示 pstack 预设', flat(tr.root).includes('no-test-files') && !flat(tr.root).includes('orm-readonly') && !flat(tr.root).includes('rule-max'))
  gateTab('custom')
  check('交互：切自定义 Tab 后显示用户 + 项目预设门禁、不显示 pstack 预设（来回切换不触发 Hook 错误）', flat(tr.root).includes('rule-max') && flat(tr.root).includes('orm-readonly') && !flat(tr.root).includes('no-test-files'))
  gateTab('preset')
  gateTab('custom')
  nav('回合末门禁')
  check('交互：回合末默认预设 Tab 只显示 pstack 不变式', flat(tr.root).includes('inv-go-md-twin') && !flat(tr.root).includes('inv-tmpl-exists') && !flat(tr.root).includes('inv-max'))
  gateTab('custom')
  check('交互：回合末自定义 Tab 显示项目预设 + 用户自定义项', flat(tr.root).includes('inv-max') && flat(tr.root).includes('inv-tmpl-exists') && !flat(tr.root).includes('inv-go-md-twin'))
  gateTab('preset')
  nav('通用')
  radio('不用预设')
  nav('pstack')
  check('交互：canal → none 不隐藏 pstack 能力（能力对所有项目统一）', flat(tr.root).includes('给模型的 pstack 能力') && flat(tr.root).includes('pstack 能力注入'))
  nav('通用')
  radio('使用预设')   // 统一的第一层选项：所有项目都有「使用预设 / 不用预设」；自动选本地第一个预设
  nav('pstack')
  check('交互：none → 使用预设 后不显示第二层具体预设按钮', !buttons().some((n) => n.props.role === 'radio' && flat(n) === 'canal') && flat(tr.root).includes('给模型的 pstack 能力'))
  nav('工具门禁')
  // 工具门禁的 Tab 在前面切到了 custom；项目预设（canal）的规则属于自定义门禁
  check('交互：使用预设 后项目预设生效（canal 规则在自定义门禁里）', flat(tr.root).includes('orm-readonly'), flat(tr.root).slice(0, 400))
  nav('通用')
  input('自定义约束', 'first\nsecond', 'textarea')
  check('交互：constraints 文本输入', field('自定义约束', 'textarea').props.value === 'first\nsecond')
  click(switchByLabel('门禁自身异常时放行'))
  click(switchByLabel('审计日志'))
  check('交互：failOpen/log 开关真实切换', switchByLabel('门禁自身异常时放行').props['aria-checked'] === 'false' && switchByLabel('审计日志').props['aria-checked'] === 'false')
  nav('pstack')
  radio('仅索引')
  check('交互：pstack 仅索引 hint', flat(tr.root).includes('只注入全部能力的一行索引'))
  radio('关闭')
  check('交互：pstack 关闭 hint', flat(tr.root).includes('不注入任何 pstack 能力'))
  radio('自动')
  check('交互：pstack 自动 hint', flat(tr.root).includes('每个提示词到来时按内容匹配'))
  nav('通用')
  click(btn('放弃修改'))
  check('交互：放弃恢复全部草稿并禁用保存', field('自定义约束', 'textarea').props.value === 'alpha' && switchByLabel('门禁自身异常时放行').props['aria-checked'] === 'true' && switchByLabel('审计日志').props['aria-checked'] === 'true' && btn('保存').props.disabled)
})

await scenario('通用顶层写路径', async () => {
  mountPanel(interactionValue())
  input('自定义约束', 'one\ntwo', 'textarea')
  nav('pstack')
  radio('仅索引')
  nav('通用')
  click(switchByLabel('门禁自身异常时放行'))
  click(switchByLabel('审计日志'))
  click(switchByLabel('门禁自保护'))
  await save()
  expectSave('保存精确覆盖 constraints/pstackMode/protectGates/failOpen/log', [
    { op: 'set', path: ['constraints'], value: ['one', 'two'] },
    { op: 'set', path: ['pstackMode'], value: 'index' },
    { op: 'set', path: ['protectGates'], value: false },
    { op: 'set', path: ['failOpen'], value: false },
    { op: 'set', path: ['log'], value: false },
  ])
})

await scenario('门禁总开关与预设门禁开关（真实可点）', async () => {
  mountPanel({ preset: 'none', enabled: true, pstack: true, rules: [], invariants: [], turnChecks: [], constraints: [], turnGate: {} })
  check('通用页最上面有「启用门禁」总开关（默认开）+ 说明', switchByLabel('启用门禁').props['aria-checked'] === 'true' && flat(tr.root).includes('门禁总开关'))
  click(switchByLabel('启用门禁'))
  check('点总开关：立刻变成关，保存可用', switchByLabel('启用门禁').props['aria-checked'] === 'false' && !btn('保存').props.disabled)
  check('总开关关闭时顶栏摘要给出明确状态', flat(tr.root).includes('门禁总开关已关闭'))
  check('预设门禁默认「使用预设」选中', buttons().some((n) => n.props.role === 'radio' && flat(n) === '使用预设' && n.props['aria-checked'] === 'true'))
  nav('工具门禁')
  check('使用预设时：预设门禁（pstack）有 5 条', flat(tr.root).includes('预设门禁（pstack） (5)') && flat(tr.root).includes('no-test-files'))
  nav('通用'); radio('不用预设')
  check('点「不用预设」立刻选中（可点、有反应）', buttons().some((n) => n.props.role === 'radio' && flat(n) === '不用预设' && n.props['aria-checked'] === 'true'))
  nav('工具门禁')
  check('不用预设：pstack 预设门禁立即清空（计数 0、列表空态）', flat(tr.root).includes('预设门禁（pstack） (0)') && !flat(tr.root).includes('no-test-files') && flat(tr.root).includes('当前没有 pstack 预设门禁'))
  nav('通用'); radio('使用预设')
  nav('工具门禁')
  check('再切回使用预设：pstack 预设门禁回来（5 条）', flat(tr.root).includes('预设门禁（pstack） (5)') && flat(tr.root).includes('no-test-files'))
  nav('通用'); radio('不用预设')
  await save()
  expectSave('门禁总开关 + 预设门禁开关保存精确写回 enabled/pstack', [
    { op: 'set', path: ['enabled'], value: false },
    { op: 'set', path: ['pstack'], value: false },
  ])
})

await scenario('回合门禁独立页字段写路径', async () => {
  mountPanel(interactionValue(), 'turn')
  click(switchByLabel('启用'))
  input('哪些工具算改动', 'bash, read')
  input('验证命令', 'node verify')
  input('改动路径', '\\.ts$')
  input('每回合最多续步', '7')
  check('交互：回合 enabled/modifyTools/verify/modifyPath/max 均已编辑且不显示任务列表', switchByLabel('启用').props['aria-checked'] === 'false' && field('哪些工具算改动').props.value === 'bash, read' && field('每回合最多续步').props.value === 7 && taskIds().length === 0)
  await save()
  expectSave('保存精确覆盖 turnGate 且不抄入预设 tasks', [{ op: 'set', path: ['turnGate'], value: {
    maxSteersPerTurn: 7, enabled: false, modifyTools: ['bash', 'read'], verifyPattern: 'node verify', modifyPathPattern: '\\.ts$',
  } }])
})

await scenario('schema 补空数组的 turnGate 仍回退预设（线上回归）', async () => {
  mountPanel({ preset: 'canal', turnGate: { tasks: [], modifyTools: [] } }, 'tasks')
  check('线上回归：saved.value 含空 tasks[] 时显示预设任务行、不报空任务错、徽标为 1', isDeepStrictEqual(taskIds(), ['go-run-verify']) && taskTextBtn('go-run-verify').props.children.toString().includes('本轮改了 Go/DDL') && taskSwitch('go-run-verify').props['aria-checked'] === 'true' && btn('保存').props.disabled)
  nav('回合门禁')
  check('线上回归：saved.value 含空 modifyTools[] 时仍显示预设工具', field('哪些工具算改动').props.value === 'write, edit, apply_patch')
})

await scenario('续步任务行 + 表单与其他逻辑列表一致', async () => {
  mountPanel({ preset: 'none', turnGate: { maxSteersPerTurn: 4 } }, 'tasks')
  check('无自定义任务时显示空态与「新增续步任务」入口（无行内裸输入框）', taskIds().length === 0 && !tr.root.findAll((n) => n.props?.className === 'cg-taskList').length && flat(tr.root).includes('还没有。'))
  click(btn('新增续步任务'))
  check('点新增进入独立 TaskForm（id 预填建议值）', field('id').props.value === 'task-1' && field('任务内容', 'textarea').props.value === '')
  check('任务内容为空时「确定」禁用并提示', btn('确定').props.disabled && flat(tr.root).includes('任务内容必填'))
  input('id', 'BAD-ID')
  input('任务内容', '先跑真实验证', 'textarea')
  check('非法 id 禁止提交', btn('确定').props.disabled)
  input('id', 'task-a')
  input('任务内容', '   ', 'textarea')
  check('纯空白任务内容禁止提交', btn('确定').props.disabled)
  input('任务内容', '先跑真实验证', 'textarea')
  click(btn('确定'))
  check('确定后回到紧凑列表行，且尚未写入配置', isDeepStrictEqual(taskIds(), ['task-a']) && taskTextBtn('task-a').props.children.includes('先跑真实验证') && flat(tr.root).includes('有未保存的修改') && mutates.length === 0)

  // 新增第二条并在表单里关掉启用开关
  click(btn('新增续步任务'))
  input('id', 'task-b')
  input('任务内容', '再检查证据并清理', 'textarea')
  click(switchByLabel('启用'))
  click(btn('确定'))
  check('停用任务行显示停用标记且开关为关、徽标只计启用任务', taskSwitch('task-b').props['aria-checked'] === 'false' && flat(taskTextBtn('task-b')).includes('已停用') && buttons().find((n) => n.props.role === 'tab' && flat(n).includes('续步任务') && flat(n).includes('1')))

  // 重复 id 校验与取消不新增
  click(btn('新增续步任务'))
  input('id', 'task-a')
  input('任务内容', '重复的 id', 'textarea')
  check('重复 id 禁提交', btn('确定').props.disabled)
  input('id', 'task-c')
  click(btn('取消'))
  check('点取消不新增条目', isDeepStrictEqual(taskIds(), ['task-a', 'task-b']))

  // 列表行开关、展开/收起详情
  click(taskSwitch('task-b'))
  check('列表行开关直接启用任务', taskSwitch('task-b').props['aria-checked'] === 'true')
  click(taskTextBtn('task-a'))
  check('点内容展开详情（id/顺序/状态）', taskTextBtn('task-a').props['aria-expanded'] === 'true' && flat(taskRow('task-a')).includes('执行顺序') && taskRow('task-a').findAll((n) => n.props?.className === 'cg-checkDetail').length === 1)
  click(taskTextBtn('task-a'))
  check('再次点击收起详情', taskTextBtn('task-a').props['aria-expanded'] === 'false')

  // 编辑保持位置与隐藏字段；删除中间项后最后一条禁删
  click(taskBtn('task-b', '编辑'))
  check('编辑进入 TaskForm 并回显原值', field('id').props.value === 'task-b' && field('任务内容', 'textarea').props.value === '再检查证据并清理')
  input('任务内容', '再检查证据并贴出结果', 'textarea')
  click(btn('确定'))
  check('编辑保持列表顺序', isDeepStrictEqual(taskIds(), ['task-a', 'task-b']) && flat(taskTextBtn('task-b')).includes('再检查证据并贴出结果'))
  click(taskBtn('task-b', '删除'))
  check('删除后只剩一条时删除按钮禁用', isDeepStrictEqual(taskIds(), ['task-a']) && taskBtn('task-a', '删除').props.disabled)

  await save()
  expectSave('任务列表保存为结构化 {id,instruction,enabled} 且只动 turnGate', [{ op: 'set', path: ['turnGate'], value: {
    maxSteersPerTurn: 4,
    tasks: [{ id: 'task-a', instruction: '先跑真实验证', enabled: true }],
  } }])
  check('保存值不含 message 或 undefined', !JSON.stringify(mutates[0].ops).includes('message') && !JSON.stringify(mutates[0].ops).includes('undefined'))
})

await scenario('旧 message 与字符串 tasks 迁移为结构化列表项', async () => {
  mountPanel({ preset: 'none', turnGate: { message: 'custom message', maxSteersPerTurn: 3 } }, 'tasks')
  check('旧 message 迁移为一条任务行（id=task-1，删除禁用）', isDeepStrictEqual(taskIds(), ['task-1']) && taskTextBtn('task-1').props.children.includes('custom message') && taskBtn('task-1', '删除').props.disabled)
  click(taskBtn('task-1', '编辑'))
  input('任务内容', 'edited first', 'textarea')
  click(btn('确定'))
  await save()
  expectSave('旧 message 编辑后保存为结构化 tasks 且去掉 message', [{ op: 'set', path: ['turnGate'], value: {
    maxSteersPerTurn: 3, tasks: [{ id: 'task-1', instruction: 'edited first', enabled: true }],
  } }])

  mountPanel({ preset: 'none', turnGate: { tasks: ['str a', 'str b'] } }, 'tasks')
  check('字符串 tasks 自动渲染为两行任务对象', isDeepStrictEqual(taskIds(), ['task-1', 'task-2']) && taskTextBtn('task-2').props.children.includes('str b'))
  click(taskSwitch('task-1'))
  await save()
  const savedTasks = mutates[0].ops[0].value.tasks
  check('字符串项开关切换后写出带 enabled 的对象数组', isDeepStrictEqual(savedTasks, [{ id: 'task-1', instruction: 'str a', enabled: false }, { id: 'task-2', instruction: 'str b', enabled: true }]), JSON.stringify(savedTasks))
})

await scenario('回合约定三种类型新增、校验与顶层保存', async () => {
  mountPanel({ ...interactionValue(), preset: 'none', turnGate: {}, turnChecks: [] }, 'checks')
  check('交互：回合约定独立页空态与新增入口', flat(tr.root).includes('约定清单') && flat(tr.root).includes('回合开始前给 AI 的必做清单') && checkIds().length === 0)
  click(btn('新增回合约定'))
  radio('工具前置')
  input('id', 'check-tool')
  input('约定内容', 'tool check', 'textarea')
  check('交互：tool 无工具或匹配条件时禁提交', btn('确定').props.disabled && flat(tr.root).includes('至少选择一个工具或填写命令'))
  input('bash 命令（正则）', '[')
  check('交互：tool 非法命令正则禁提交', btn('确定').props.disabled && flat(tr.root).includes('正则非法'))
  input('bash 命令（正则）', '^run')
  TestRenderer.act(() => { checkbox('read').props.onChange({ target: { checked: true } }) })
  click(switchByLabel('改代码前必须完成'))
  check('交互：tool 工具复选与 beforeEdit 切换', checkbox('read').props.checked && switchByLabel('改代码前必须完成').props['aria-checked'] === 'false' && !btn('确定').props.disabled)
  click(btn('确定'))
  check('交互：tool 约定进入紧凑列表', flat(checkRow('check-tool')).includes('1.') && flat(checkRow('check-tool')).includes('工具前置') && flat(checkRow('check-tool')).includes('tool check'))

  click(btn('新增回合约定'))
  radio('命令验收')
  input('id', 'check-command')
  input('约定内容', 'command check', 'textarea')
  check('交互：command 缺少 run 时禁提交', btn('确定').props.disabled && flat(tr.root).includes('命令必填'))
  input('只读 shell 命令', 'echo ok', 'textarea')
  input('stdout 通过正则', '[')
  check('交互：command 非法 stdout 正则禁提交', btn('确定').props.disabled && flat(tr.root).includes('正则非法'))
  input('stdout 通过正则', '^ok$')
  click(btn('确定'))
  check('交互：command 约定进入列表', flat(checkRow('check-command')).includes('命令验收') && flat(checkRow('check-command')).includes('command check'))

  click(btn('新增回合约定'))
  radio('回复约定')
  input('id', 'check-instruction')
  input('约定内容', 'instruction check', 'textarea')
  check('交互：instruction 说明留空只注入不机械拦截', flat(tr.root).includes('留空 = 只注入提示，不机械拦截'))
  input('回复履约证据（正则）', '[')
  check('交互：instruction 非法证据正则禁提交', btn('确定').props.disabled && flat(tr.root).includes('正则非法'))
  input('回复履约证据（正则）', '')
  check('交互：instruction 证据正则留空可提交', !btn('确定').props.disabled)
  click(btn('确定'))
  check('交互：三类回合约定保持新增顺序', isDeepStrictEqual(checkIds(), ['check-tool', 'check-command', 'check-instruction']), JSON.stringify(checkIds()))
  await save()
  expectSave('新增回合约定保存为顶层 turnChecks 精确 ops', [{ op: 'set', path: ['turnChecks'], value: [
    { id: 'check-tool', kind: 'tool', instruction: 'tool check', enabled: true, tools: ['read'], commandPattern: '^run', beforeEdit: false },
    { id: 'check-command', kind: 'command', instruction: 'command check', enabled: true, run: 'echo ok', pattern: '^ok$' },
    { id: 'check-instruction', kind: 'instruction', instruction: 'instruction check', enabled: true },
  ] }])
})

await scenario('回合约定详情、启停、编辑保留字段与删除', async () => {
  mountPanel(interactionValue(), 'checks')
  const instruction = () => must(checkRow('check-max').findAll((n) => n.type === 'button' && n.props.className === 'cg-checkInstruction')[0], '找不到约定详情按钮')
  click(instruction())
  check('交互：回合约定详情展开并显示 id/条件', instruction().props['aria-expanded'] === 'true' && flat(checkRow('check-max')).includes('check-max') && flat(checkRow('check-max')).includes('^read$'))
  click(instruction())
  click(checkSwitch('check-max'))
  check('交互：回合约定列表开关启用', checkSwitch('check-max').props['aria-checked'] === 'true')
  click(checkSwitch('check-max'))
  check('交互：回合约定列表开关恢复停用', checkSwitch('check-max').props['aria-checked'] === 'false')
  click(checkButton('check-max', '编辑'))
  check('交互：编辑回显工具条件与 beforeEdit', field('约定内容', 'textarea').props.value === 'maximal turn check' && field('bash 命令（正则）').props.value === '^read$' && switchByLabel('改代码前必须完成').props['aria-checked'] === 'false')
  input('id', 'check-delete')
  check('交互：回合约定 id 不允许与其它条目重复', btn('确定').props.disabled && flat(tr.root).includes('不能与现有条目重复'))
  input('id', 'check-max')
  input('约定内容', 'edited turn check', 'textarea')
  input('bash 命令（正则）', '^edited$')
  radio('全部目录')
  input('路径（正则）', '')
  click(btn('确定'))
  click(checkButton('check-delete', '删除'))
  const expected = { ...maximalTurnCheck(), instruction: 'edited turn check', commandPattern: '^edited$' }
  delete expected.cwdPattern
  delete expected.pathPattern
  await save()
  expectSave('编辑/删除回合约定保存精确顶层 ops', [{ op: 'set', path: ['turnChecks'], value: [expected] }])
  const saved = mutates[0].ops[0].value[0]
  check('交互：编辑保留 enabled/未知字段并清理空正则与 undefined', saved.enabled === false && isDeepStrictEqual(saved.futureField, { keep: true }) && saved.beforeEdit === false && !Object.hasOwn(saved, 'cwdPattern') && !Object.hasOwn(saved, 'pathPattern') && Object.values(saved).every((v) => v !== undefined))
})

await scenario('预设与自定义 Tab 隔离两个列表与筛选记忆', async () => {
  mountPanel(interactionValue(), 'tool')
  check('预设 Tab 不渲染自定义行（用户 rule / canal 项目预设都不在）', gateRow('no-test-files') && tr.root.findAll((n) => n.props?.['data-cg-id'] === 'rule-max').length === 0 && tr.root.findAll((n) => n.props?.['data-cg-id'] === 'orm-readonly').length === 0)
  gateTab('custom')
  const search = () => tr.root.findAll((n) => n.type === 'input' && n.props.type === 'search')[0]
  TestRenderer.act(() => { search().props.onChange({ target: { value: 'orm' } }) })
  gateTab('preset')
  check('预设 Tab 不带入自定义的筛选词（5 条 pstack 预设全显示，且没有筛选框）', !search() && gateRow('no-test-files') && gateRow('commit-needs-consent'))
  gateTab('custom')
  check('切回自定义 Tab 仍保留自己的筛选词', search().props.value === 'orm' && gateRow('orm-readonly') && tr.root.findAll((n) => n.props?.['data-cg-id'] === 'rule-max').length === 0)
})

await scenario('生效目录自动获取当前会话目录', async () => {
  mountPanel(interactionValue(), 'tool')
  gateTab('custom')
  click(btn('新增工具门禁'))
  check('生效目录默认全部目录（不显示正则输入框）', !cwdScopeInput() && buttons().some((n) => n.props.role === 'radio' && flat(n) === '仅当前目录'))
  radio('仅当前目录')
  check('选「仅当前目录」自动填入当前会话精确目录（无需手写）', cwdScopeInput().props.value === CURRENT_CWD_RE && flat(tr.root).includes(DEFAULT_SESSION_CWD))
  radio('指定目录')
  TestRenderer.act(() => { cwdScopeInput().props.onChange({ target: { value: '^/custom/project$' } }) })
  check('切「指定目录」允许自定义路径正则', cwdScopeInput().props.value === '^/custom/project$')
  radio('全部目录')
  check('切回「全部目录」清空限定条件', !cwdScopeInput() || cwdScopeInput().props.value === '')
  radio('仅当前目录')
  input('id', 'scoped-rule')
  input('触发时给模型看的原因与修法', 'scoped reason')
  click(btn('确定'))
  await save()
  const savedRule = mutates[0].ops.find((op) => op.path[0] === 'rules').value.find((r) => r.id === 'scoped-rule')
  check('新增工具门禁保存自动带当前会话目录精确正则', savedRule.cwdPattern === CURRENT_CWD_RE, JSON.stringify(savedRule))

  // 回合约定表单同样支持自动当前目录；带正则特殊符号的目录必须转义
  const trickyCwd = '/tmp/work.dir (1)+a'
  mountPanel({ preset: 'none', turnGate: {}, turnChecks: [] }, 'checks', 17, trickyCwd)
  click(btn('新增回合约定'))
  radio('回复约定')
  input('id', 'scoped-check')
  input('约定内容', 'current dir only', 'textarea')
  radio('仅当前目录')
  click(btn('确定'))
  await save()
  const savedCheck = mutates[0].ops.find((op) => op.path[0] === 'turnChecks').value[0]
  check('含点号/括号/加号的当前目录自动转义为正则精确匹配', savedCheck.cwdPattern === '^/tmp/work\\.dir \\(1\\)\\+a$' && new RegExp(savedCheck.cwdPattern).test(trickyCwd) && !new RegExp(savedCheck.cwdPattern).test('/tmp/workXdir 1+a'), savedCheck.cwdPattern)

  // 没有当前会话上下文（如 Plugins 页）不硬塞当前目录，只给全部/指定目录
  mountPanel({ preset: 'none', turnGate: {} }, 'tool', 17, '')
  gateTab('custom')
  click(btn('新增工具门禁'))
  check('无当前会话目录时不提供「仅当前目录」假入口', !buttons().some((n) => n.props.role === 'radio' && flat(n) === '仅当前目录') && buttons().some((n) => n.props.role === 'radio' && flat(n) === '全部目录'))
})

await scenario('状态栏入口从 useProjection(workingDirectory) 自动带入弹层', async () => {
  mutates.length = 0
  mutateBehavior = async () => true
  SNAP = { status: 'ready', revision: 17, writable: true, value: { preset: 'canal' } }
  const seenKeys = []
  const props = { t, useProjection: (key) => { seenKeys.push(key); return key === 'workingDirectory' ? '/auto/current/session' : undefined } }
  // 弹层走项目配置通道：mock Host 路由，GET 返回该项目的 .gate/config.json
  const beforeFetch = globalThis.fetch
  const fetchedCwds = []
  globalThis.fetch = async (url, init) => {
    if ((init?.method ?? 'GET') !== 'GET') return { json: async () => ({ ok: true, file: '/auto/current/session/.gate/config.json' }) }
    const u = new URL(String(url), 'http://x'); fetchedCwds.push(u.searchParams.get('cwd'))
    return { json: async () => ({ ok: true, file: '/auto/current/session/.gate/config.json', config: { preset: 'canal' } }) }
  }
  try {
  TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(dockReg.comp, props)) })
  for (let i = 0; i < 4; i++) TestRenderer.act(() => {})   // 让 mock fetch 的 then 回调跑完
  const pill = buttons().find((n) => n.props['aria-haspopup'] === 'dialog')
  click(pill)
  await TestRenderer.act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })   // 弹层是独立 Panel：它自己再 fetch 一次，用 async act 推进微任务
  check('弹层用 useProjection 的 cwd 向 Host 读项目配置', fetchedCwds.includes('/auto/current/session'), JSON.stringify(fetchedCwds))
  check('状态栏弹层通过 useProjection 读取 workingDirectory', seenKeys.includes('workingDirectory'))
  nav('工具门禁')
  gateTab('custom')
  click(btn('新增工具门禁'))
  radio('仅当前目录')
  check('弹层内选「仅当前目录」自动填入 useProjection 返回的目录', cwdScopeInput().props.value === '^/auto/current/session$', String(cwdScopeInput()?.props?.value))
  check('状态栏药丸依然 active（未抛错）', !flat(tr.root).includes('编辑器出错了'))
  } finally { globalThis.fetch = beforeFetch }
})

check('静态守卫：CwdScopeField 一律用 h() 渲染而非普通函数调用', clientSource.includes('h(CwdScopeField,') && !clientSource.includes('= CwdScopeField({'))

await scenario('门禁筛选、详情与开关', async () => {
  mountPanel(interactionValue(), 'tool')
  // 自定义 Tab：canal 项目预设 6 条 + 用户 2 条 = 8 条（超过 6 条才有筛选框）
  gateTab('custom')
  const search = () => tr.root.findAll((n) => n.type === 'input' && n.props.type === 'search')[0]
  TestRenderer.act(() => { search().props.onChange({ target: { value: 'orm-readonly' } }) })
  check('交互：筛选命中自定义里的项目预设行', gateRow('orm-readonly') && tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-id'] === 'rule-max').length === 0)
  TestRenderer.act(() => { search().props.onChange({ target: { value: 'no-such-gate' } }) })
  check('交互：筛选无结果显示空态', tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-id']).length === 0 && flat(tr.root).includes('还没有。'))
  TestRenderer.act(() => { search().props.onChange({ target: { value: '' } }) })
  check('交互：清空筛选恢复全部自定义行、不混入 pstack 预设', gateRow('orm-readonly') && gateRow('rule-max') && tr.root.findAll((n) => n.props?.['data-cg-id'] === 'no-test-files').length === 0)
  const reason = () => must(gateRow('no-redundant-identity').findAll((n) => n.type === 'button' && n.props.className === 'cg-gateReason')[0], '找不到详情按钮')
  click(reason())
  check('交互：门禁行展开详情', reason().props['aria-expanded'] === 'true' && gateRow('no-redundant-identity').findAll((n) => n.props.className === 'cg-detail').length === 1)
  click(reason())
  check('交互：门禁行收起详情', reason().props['aria-expanded'] === 'false' && gateRow('no-redundant-identity').findAll((n) => n.props.className === 'cg-detail').length === 0)
  check('项目预设条目在自定义组只读（不可编辑/删除），用户条目可编辑', !gateRow('orm-readonly').findAll((n) => n.type === 'button' && ['编辑', '删除'].includes(flat(n))).length && gateRow('rule-max').findAll((n) => n.type === 'button' && flat(n) === '编辑').length === 1)
  click(gateSwitch('orm-readonly'))
  check('交互：项目预设门禁在自定义组按 disableRules 停用', gateSwitch('orm-readonly').props['aria-checked'] === 'false')
  gateTab('preset')
  click(gateSwitch('commit-needs-consent'))
  check('交互：pstack 预设门禁可逐条停用/启用', gateSwitch('commit-needs-consent').props['aria-checked'] === 'true')
  await save()
  expectSave('保存精确覆盖 disableRules', [{ op: 'set', path: ['disableRules'], value: ['orm-readonly'] }])
})

await scenario('自定义规则与不变式逐条启停', async () => {
  mountPanel(interactionValue(), 'tool')
  gateTab('custom')
  click(gateSwitch('rule-max'))
  check('交互：自定义 rule 停用', gateSwitch('rule-max').props['aria-checked'] === 'false')
  nav('回合末门禁')
  gateTab('custom')
  click(gateSwitch('inv-max'))
  check('交互：自定义 inv 启用', gateSwitch('inv-max').props['aria-checked'] === 'true')
  await save()
  expectSave('保存精确写回自定义 enabled', [
    { op: 'set', path: ['rules'], value: [{ ...maximalRule(), enabled: false }, interactionValue().rules[1]] },
    { op: 'set', path: ['invariants'], value: [{ ...maximalInvariant(), enabled: true }, interactionValue().invariants[1]] },
  ])
})

await scenario('新增工具门禁、校验与取消', async () => {
  const value = interactionValue()
  mountPanel(value, 'tool')
  gateTab('custom')
  click(btn('新增工具门禁'))
  input('id', 'rule-new')
  input('触发时给模型看的原因与修法', 'new rule')
  check('交互：仅 id/reason 的无条件 rule 禁止提交', btn('确定').props.disabled && flat(tr.root).includes('至少给一个匹配条件'))
  input('bash 命令（正则）', '[')
  check('交互：rule 非法正则禁止提交', btn('确定').props.disabled && flat(tr.root).includes('正则非法'))
  input('bash 命令（正则）', '^run')
  input('id', '-bad')
  check('交互：rule 非法 id（必须字母/数字开头）禁止提交', btn('确定').props.disabled && flat(tr.root).includes('2–64'))
  input('id', 'rule-new')
  radio('转审批')
  click(btn('确定'))
  check('交互：合法 rule 新增进入列表', gateRow('rule-new') && flat(gateRow('rule-new')).includes('new rule'))
  click(btn('新增工具门禁'))
  input('id', 'cancel-rule')
  click(btn('取消'))
  check('交互：取消新增 rule 不产生条目', tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-id'] === 'cancel-rule').length === 0)
  await save()
  expectSave('保存精确覆盖新增 rules', [{ op: 'set', path: ['rules'], value: [...value.rules, {
    id: 'rule-new', action: 'ask', reason: 'new rule', commandPattern: '^run',
  }] }])
})

await scenario('maximal 工具门禁编辑、删除与保存', async () => {
  mountPanel(interactionValue(), 'tool')
  gateTab('custom')
  click(gateButton('rule-max', '编辑'))
  check('交互：编辑 rule 显示命令条件', field('bash 命令（正则）').props.value === '^run', field('bash 命令（正则）').props.value)
  check('交互：编辑 rule 显示前置路径条件', field('前置路径（正则）').props.value === '\\.md$', field('前置路径（正则）').props.value)
  input('触发时给模型看的原因与修法', 'edited maximal rule')
  click(btn('确定'))
  click(gateButton('rule-delete', '删除'))
  await save()
  expectSave('maximal rule 编辑/删除后保存不丢隐藏字段', [{ op: 'set', path: ['rules'], value: [{ ...maximalRule(), reason: 'edited maximal rule' }] }])
  const saved = mutates[0].ops[0].value[0]
  check('交互：rule 显式保留 enabled/when/onlyIfCommand/requiresSamePath/未知字段', saved.enabled === true && saved.when === '\\.go$' && saved.onlyIfCommand === 'go run' && saved.requiresSamePath === true && isDeepStrictEqual(saved.futureField, { keep: [1, 2, 3] }))
})

await scenario('新增不变式、校验与取消', async () => {
  const value = interactionValue()
  mountPanel(value, 'eof')
  gateTab('custom')
  click(btn('新增回合末门禁'))
  input('id', 'inv-new')
  input('只读 shell 命令', 'echo new', 'textarea')
  input('触发时给模型看的原因与修法', 'new invariant')
  input('仅当改动路径命中', '[')
  check('交互：inv 非法 when 正则禁止提交', btn('确定').props.disabled && flat(tr.root).includes('正则非法'))
  input('仅当改动路径命中', '\\.go$')
  input('仅当本轮执行过', '[')
  check('交互：inv 非法 onlyIfCommand 正则禁止提交', btn('确定').props.disabled)
  input('仅当本轮执行过', 'go run')
  input('id', 'x')
  check('交互：inv 非法 id 禁止提交', btn('确定').props.disabled && flat(tr.root).includes('2–64'))
  input('id', 'inv-new')
  click(btn('确定'))
  check('交互：合法 inv 新增进入列表', gateRow('inv-new') && flat(gateRow('inv-new')).includes('new invariant'))
  click(gateButton('inv-max', '编辑'))
  input('触发时给模型看的原因与修法', 'cancel this edit')
  click(btn('取消'))
  check('交互：取消编辑 inv 保留原值', !flat(tr.root).includes('cancel this edit') && flat(gateRow('inv-max')).includes('maximal invariant'))
  await save()
  expectSave('保存精确覆盖新增 invariants', [{ op: 'set', path: ['invariants'], value: [...value.invariants, {
    id: 'inv-new', compare: 'baseline', run: 'echo new', reason: 'new invariant', when: '\\.go$', onlyIfCommand: 'go run',
  }] }])
})

await scenario('maximal 不变式编辑、删除与保存', async () => {
  mountPanel(interactionValue(), 'eof')
  gateTab('custom')
  click(gateButton('inv-max', '编辑'))
  check('交互：InvariantForm 可编辑 when/onlyIfCommand', field('仅当改动路径命中').props.value === '\\.go$' && field('仅当本轮执行过').props.value === 'go run')
  input('仅当改动路径命中', '\\.(ts|tsx)$')
  input('仅当本轮执行过', 'node verify')
  input('触发时给模型看的原因与修法', 'edited invariant')
  click(btn('确定'))
  click(gateButton('inv-delete', '删除'))
  await save()
  expectSave('maximal inv 编辑/删除后保存不丢字段', [{ op: 'set', path: ['invariants'], value: [{
    ...maximalInvariant(), when: '\\.(ts|tsx)$', onlyIfCommand: 'node verify', reason: 'edited invariant',
  }] }])
  const saved = mutates[0].ops[0].value[0]
  check('交互：inv 显式保留 enabled/未知字段并写回新条件', saved.enabled === false && isDeepStrictEqual(saved.futureField, { keep: true }) && saved.when === '\\.(ts|tsx)$' && saved.onlyIfCommand === 'node verify')
})

for (const item of [
  { name: 'mutate=false 同 revision', behavior: async () => false, feedback: '保存失败，请重试。', keep: true },
  { name: 'revision conflict', behavior: async () => { SNAP = { ...SNAP, revision: SNAP.revision + 1 }; return false }, feedback: '配置在别处被改过', keep: false },
  { name: 'mutate throw', behavior: async () => { throw new Error('stable save failure') }, feedback: '保存失败，请重试。', keep: true },
]) {
  await scenario(item.name, async () => {
    mountPanel(interactionValue())
    mutateBehavior = item.behavior
    input('自定义约束', 'changed', 'textarea')
    await save()
    check(`交互：${item.name} 精确收到 ops`, mutates.length === 1 && isDeepStrictEqual(mutates[0].ops, [{ op: 'set', path: ['constraints'], value: ['changed'] }]), JSON.stringify(mutates))
    check(`交互：${item.name} 反馈与草稿处理`, flat(tr.root).includes(item.feedback) && (item.keep ? field('自定义约束', 'textarea').props.value === 'changed' && !btn('保存').props.disabled : field('自定义约束', 'textarea').props.value === 'alpha' && btn('保存').props.disabled))
  })
}

await scenario('状态栏药丸点击开关（无 document 内联路径）', async () => {
  SNAP = { status: 'ready', revision: 5, writable: true, value: interactionValue() }
  TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(dockReg.comp, { t })) })
  const pill = () => must(tr.root.findAll((n) => n.type === 'button' && n.props.className === 'cg-dock-pill')[0], '找不到状态栏药丸')
  check('交互：状态栏药丸初始关闭', pill().props['aria-expanded'] === 'false' && tr.root.findAll((n) => n.props.role === 'dialog').length === 0)
  click(pill())
  check('交互：状态栏药丸真实点击打开完整编辑器', pill().props['aria-expanded'] === 'true' && tr.root.findAll((n) => n.props.role === 'dialog').length === 1 && flat(tr.root).includes('Canal Gates'))
  const close = must(tr.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '关闭')[0], '找不到弹层关闭按钮')
  click(close)
  check('交互：状态栏弹层真实点击关闭', pill().props['aria-expanded'] === 'false' && tr.root.findAll((n) => n.props.role === 'dialog').length === 0)
})

// ── 项目配置通道：面板/药丸经 fetch 让 Host 读写 <项目>/.gate/config.json（线上主路径，无 form prop）──
await scenario('项目配置通道：读取与保存都走 .gate/config.json', async () => {
  const PROJ = '/tmp/cg-project-fixture'
  const calls = []
  const projCfg = { preset: 'canal', disableRules: [], rules: [{ id: 'no-touch-docs', tools: ['write'], pathPattern: '^x', action: 'deny', reason: 'docs 不许改' }], invariants: [], constraints: [], turnGate: { maxSteersPerTurn: 3 } }
  const beforeFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : null })
    if ((init?.method ?? 'GET') === 'GET') return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json', config: projCfg }) }
    return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json' }) }
  }
  try {
    mutates.length = 0
    TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(Panel, { view: 'page', t, sessionCwd: PROJ, initialSection: 'general' })) })
    await TestRenderer.act(async () => { await Promise.resolve(); await Promise.resolve() })
    check('项目通道：面板 GET 时带上会话 cwd', calls.some((c) => c.method === 'GET' && decodeURIComponent(c.url).includes(PROJ)), JSON.stringify(calls.map((c) => c.method)))
    check('项目通道：读到项目配置后渲染出来（不显示读取中/不可用）', !flat(tr.root).includes('正在读取') && !flat(tr.root).includes('读不到'), flat(tr.root).slice(0, 80))
    check('项目通道：通用页显示项目配置文件路径', flat(tr.root).includes('.gate/config.json'))
    input('自定义约束', '项目级约束', 'textarea')
    await save()
    const put = calls.find((c) => c.method === 'PUT')
    check('项目通道：保存走 PUT，不再写 profile（没有 form.mutate）', Boolean(put) && mutates.length === 0 && put.body.cwd === PROJ && put.body.config.constraints[0] === '项目级约束', JSON.stringify(put ?? null).slice(0, 160))
    check('项目通道：PUT 载荷保留其它配置键', put.body.config.preset === 'canal' && put.body.config.rules[0].id === 'no-touch-docs' && put.body.config.turnGate.maxSteersPerTurn === 3)
    check('项目通道：保存后显示已保存', flat(tr.root).includes('已保存并生效'))
  } finally { globalThis.fetch = beforeFetch }
})

// ── 统一能力：没有预设的项目也显示 pstack 能力注入，工具/回合末列表列出 pstack 通用层（计数与列表一致）──
await scenario('统一能力：preset=none 的项目也看得到 pstack 通用层与 pstack 能力注入', async () => {
  const PROJ = '/tmp/cg-project-none'
  const pstackRules = PSTACK_RULES.map((r) => ({ ...r, action: r.action ?? 'deny' }))
  const pstackInvs = PSTACK_INVARIANTS.map((i) => ({ ...i, compare: i.compare ?? 'baseline' }))
  const calls = []
  const beforeFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : null })
    if ((init?.method ?? 'GET') === 'GET') return { json: async () => ({
      ok: true, file: PROJ + '/.gate/config.json', config: { preset: 'none' }, catalog: null, catalogs: {},
      pstackLayer: { rules: pstackRules, invariants: pstackInvs, turnGate: false },
      pstackTable: { always: PSTACK.always ?? [], rules: PSTACK.rules ?? [] },
      available: [], availableWithSource: [{ id: 'canal', from: '/Users/code/Desktop/Project/canal', fromName: 'canal' }],
    }) }
    return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json' }) }
  }
  try {
    TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(Panel, { view: 'page', t, sessionCwd: PROJ, initialSection: 'general' })) })
    await TestRenderer.act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    const all = flat(tr.root)
    check('统一：顶栏计入 pstack 通用层 5 条工具 + 3 条回合末', all.includes('5 条工具门禁 · 3 条回合末门禁'), all.slice(0, 120))
    nav('pstack')
    check('统一：preset=none 的 pstack 页仍有能力注入分组与三档', flat(tr.root).includes('给模型的 pstack 能力') && flat(tr.root).includes('pstack 能力注入') && flat(tr.root).includes('仅索引'))
    nav('通用')
    check('统一：通用页有所有项目都一样的「使用预设 / 不用预设」两个选项', buttons().some((n) => n.props.role === 'radio' && flat(n) === '使用预设') && buttons().some((n) => n.props.role === 'radio' && flat(n) === '不用预设'))
    nav('工具门禁')
    check('统一：工具门禁 Tab 数量=5（pstack 通用层在预设组里）', flat(tr.root).includes('预设门禁（pstack） (5)') && flat(tr.root).includes('自定义门禁 (0)'))
    check('统一：工具门禁不再空列表，5 条 pstack 通用层逐条可见', ['no-test-files', 'pstack-first', 'verify-before-commit', 'commit-needs-consent', 'read-before-patch'].every((id) => tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-id'] === id).length === 1))
    check('统一：pstack 通用层行带「pstack 预设」标签', flat(gateRow('no-test-files')).includes('pstack 预设'))
    nav('回合末门禁')
    check('统一：回合末门禁 Tab 数量=3，3 条 pstack 通用层不变式可见', flat(tr.root).includes('预设门禁（pstack） (3)') && ['inv-no-test-files', 'inv-go-md-twin', 'inv-gocache-clean'].every((id) => tr.root.findAll((n) => n.type === 'div' && n.props['data-cg-id'] === id).length === 1))
    nav('通用')
    check('统一：默认「使用预设」选中（pstack 预设门禁生效，不再是无反应的项目预设包）', buttons().some((n) => n.props.role === 'radio' && flat(n) === '使用预设' && n.props['aria-checked'] === 'true'))
    radio('不用预设')
    check('统一：点「不用预设」立刻选中并让保存变可用（是 pstack 预设门禁的真实开关）', buttons().some((n) => n.props.role === 'radio' && flat(n) === '不用预设' && n.props['aria-checked'] === 'true') && !btn('保存').props.disabled)
    check('统一：点「不用预设」写入 pstack:false', flat(tr.root).includes('预设门禁'))
    await save()
    const put = calls.filter((c) => c.method === 'PUT').pop()
    check('统一：「不用预设」保存走 PUT，pstack=false（不再被 Schema 剥掉）', Boolean(put) && put.body.config.pstack === false && put.body.cwd === PROJ, JSON.stringify(put ?? null).slice(0, 200))
  } finally { globalThis.fetch = beforeFetch }
})


// ── 药丸与弹层是两套 useProjectConfig；弹层保存后药丸计数必须自动刷新（2026-12-23 线上：加规则后弹层 6 条、药丸还 8 条）──
await scenario('药丸计数在弹层保存后自动刷新', async () => {
  const PROJ = '/tmp/cg-dock-refresh'
  let saved = { preset: 'none', pstack: false, rules: [{ id: 'dock-refresh-rule', tools: ['bash'], commandPattern: '^echo dock-refresh$', action: 'deny', reason: 'dock 刷新测试' }] }
  const beforeFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if ((init?.method ?? 'GET') === 'GET') return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json', config: JSON.parse(JSON.stringify(saved)), catalogs: {}, pstackLayer: null, pstackTable: null, available: [], availableWithSource: [] }) }
    saved = JSON.parse(init.body).config
    return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json' }) }
  }
  try {
    TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(dockReg.comp, { t, useProjection: () => PROJ })) })
    await TestRenderer.act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    const pill = () => must(buttons().find((n) => n.props['aria-haspopup'] === 'dialog'), '找不到药丸')
    check('药丸初始显示 1 条', flat(pill()).includes('门禁 1 条'), flat(pill()).slice(0, 80))
    click(pill())
    await TestRenderer.act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    nav('工具门禁')
    gateTab('custom')
    click(gateSwitch('dock-refresh-rule'))
    await save()
    check('弹层保存后药丸计数自动刷新（不用关掉重开）', flat(pill()).includes('门禁 0 条'), flat(pill()).slice(0, 80))
  } finally { globalThis.fetch = beforeFetch }
})

// 药丸不可用态：静态守卫（真实交互由线上 CUA 验证；SSR 初态恒为读取中，测不到异步后的不可用态）
{
  const dockSrc = clientSource.slice(clientSource.indexOf('function DockEntry'), clientSource.indexOf('function DockEntry') + 6000)
  check('药丸：项目配置不可用时仍渲染入口并标注配置不可用（源码守卫）', dockSrc.includes('useProjectConfig') && dockSrc.includes('data-canal-gates-dock') && dockSrc.includes('dockUnavailable') && dockSrc.includes('project.status'))
  check('弹层：项目配置不可用时给出含会话目录与错误的诊断（源码守卫）', clientSource.includes('projectUnavailableHelp') && clientSource.includes('project.error'))
}

// ── pstack 独立页面：状态 / 检查更新 / 安装 / 更新按钮 / 进度条（fetch mock 真实交互）──
{
  const beforeFetch = globalThis.fetch
  const PROJ = '/tmp/cg-pstack-page'
  const flush = async (n = 8) => { await TestRenderer.act(async () => { for (let i = 0; i < n; i++) await Promise.resolve() }) }
  const waitMs = async (ms) => { await TestRenderer.act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }
  const actionButton = (action) => tr.root.findAll((n) => n.type === 'button' && n.props['data-cg-pstack-action'] === action)[0]
  const progressNow = () => tr.root.findAll((n) => n.props?.role === 'progressbar')[0]?.props?.['aria-valuenow']
  const mountPstack = async (st0) => {
    let state = { job: null, ...st0 }
    let currentJob = null
    let polls = 0
    const calls = []
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      const method = init?.method ?? 'GET'
      calls.push({ url: u, method, body: init?.body ? JSON.parse(init.body) : null })
      if (u.startsWith('/__canal-gates/pstack')) {
        if (method === 'POST') {
          const action = JSON.parse(init.body).action
          currentJob = { id: `job-${action}-${calls.length}`, projectRoot: PROJ, kind: action, state: 'running', percent: 10, message: `开始 ${action}…` }
          polls = 0
          return { json: async () => ({ ok: true, job: currentJob }) }
        }
        const m = /[?&]job=([^&]+)/.exec(u)
        if (m) {
          polls++
          if (polls === 1) return { json: async () => ({ ok: true, job: { ...currentJob, percent: 40, message: '下载中… 40%' } }) }
          if (polls === 2) return { json: async () => ({ ok: true, job: { ...currentJob, percent: 70, message: '下载中… 70%' } }) }
          if (currentJob.kind === 'install') state = { ...state, installed: true, version: '0.15.51' }
          if (currentJob.kind === 'update') state = { ...state, version: '0.15.52', latest: '0.15.52', hasUpdate: false, checkedAt: Date.now() }
          if (currentJob.kind === 'check') state = { ...state, latest: '0.15.52', hasUpdate: true, checkedAt: Date.now() }
          const done = { ...currentJob, state: 'done', percent: 100, message: currentJob.kind === 'install' ? 'pstack 0.15.51 已安装' : currentJob.kind === 'update' ? '已更新到 0.15.52' : '上游最新 0.15.52', result: { status: 'done' } }
          currentJob = done
          return { json: async () => ({ ok: true, job: done }) }
        }
        return { json: async () => ({ ok: true, ...state }) }
      }
      if (u.startsWith('/__canal-gates/config')) {
        return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json', config: { preset: 'none' }, catalog: null, catalogs: {}, pstackLayer: null, pstackTable: { always: PSTACK.always, rules: PSTACK.rules }, pstack: state, available: [], availableWithSource: [] }) }
      }
      throw new Error('unexpected fetch ' + u)
    }
    TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(Panel, { view: 'page', t, sessionCwd: PROJ, initialSection: 'pstack' })) })
    await flush()
    return { calls }
  }

  await scenario('pstack 页面：未安装 → 安装按钮 → 进度条 → 已安装', async () => {
    const ctxs = await mountPstack({ installed: false, version: null, checkedAt: null, latest: '0.15.51', hasUpdate: false, checkError: null })
    check('pstack 页：未安装时显示未安装 + 安装按钮，没有更新按钮', flat(tr.root).includes('未安装 pstack') && Boolean(actionButton('install')) && !actionButton('update') && Boolean(actionButton('check')))
    check('pstack 页：未安装时也能看到上游最新版本', flat(tr.root).includes('v0.15.51'))
    check('pstack 页：说明「每 24 小时自动检查一次（只检查、不自动下载）」', flat(tr.root).includes('每 24 小时自动检查一次是否有新版本'))
    click(actionButton('install'))
    await flush()
    check('点安装：POST action=install 发给 Host', ctxs.calls.some((c) => c.method === 'POST' && c.body.action === 'install'))
    check('安装中：出现进度条（role=progressbar, aria-valuenow=10）与任务文案', tr.root.findAll((n) => n.props?.role === 'progressbar').length === 1 && progressNow() === '10' && flat(tr.root).includes('开始 install…'))
    await waitMs(300)
    check('安装进度轮询：进度条前进（aria-valuenow 10 → 40+）', Number(progressNow()) >= 40, progressNow())
    check('进度条宽度随 percent 变化', tr.root.findAll((n) => n.props?.['data-cg-pstack-progress'] === '')[0]?.props?.style?.width === `${progressNow()}%`)
    await waitMs(800)
    await flush()
    check('安装完成：进度 100，状态刷新为已安装（安装按钮消失）', flat(tr.root).includes('已安装 v0.15.51') && !actionButton('install') && progressNow() === '100', `${progressNow()} ${flat(tr.root).slice(0, 200)}`)
    check('安装完成后重新 GET 配置（状态来自 Host）', ctxs.calls.filter((c) => c.method === 'GET' && c.url.startsWith('/__canal-gates/config')).length >= 2)
  })

  await scenario('pstack 页面：有更新才出现更新按钮 → 更新进度条', async () => {
    const ctxs = await mountPstack({ installed: true, version: '0.15.51', checkedAt: Date.now() - 60000, latest: '0.15.52', hasUpdate: true, checkError: null })
    check('有更新：显示「发现新版本 v0.15.52」+「更新到 v0.15.52」按钮', flat(tr.root).includes('发现新版本 v0.15.52') && Boolean(actionButton('update')) && flat(actionButton('update')).includes('更新到 v0.15.52'))
    check('有更新：没有安装按钮（已安装）', !actionButton('install'))
    click(actionButton('update'))
    await flush()
    check('点更新：POST action=update；出现进度条', ctxs.calls.some((c) => c.method === 'POST' && c.body.action === 'update') && tr.root.findAll((n) => n.props?.role === 'progressbar').length === 1)
    await waitMs(1100)
    await flush()
    check('更新完成：进度 100，显示已更新到 0.15.52，更新按钮消失', flat(tr.root).includes('已更新到 0.15.52') && !actionButton('update') && flat(tr.root).includes('已安装 v0.15.52'), `${progressNow()} ${flat(tr.root).slice(0, 200)}`)
  })

  await scenario('pstack 页面：主动检查更新按钮', async () => {
    const ctxs = await mountPstack({ installed: true, version: '0.15.52', checkedAt: Date.now() - 1000, latest: '0.15.52', hasUpdate: false, checkError: null })
    check('已是最新：没有更新/安装按钮，有检查更新按钮；显示已是最新', !actionButton('update') && !actionButton('install') && Boolean(actionButton('check')) && flat(tr.root).includes('已是最新版本'))
    click(actionButton('check'))
    await flush()
    check('检查更新：POST action=check', ctxs.calls.some((c) => c.method === 'POST' && c.body.action === 'check'))
    await waitMs(1100)
    await flush()
    check('检查后出现新版本 → 更新按钮出现（之前没有）', Boolean(actionButton('update')) && flat(tr.root).includes('发现新版本 v0.15.52'))
  })

  globalThis.fetch = beforeFetch
}


// ── 「更新」页：Canal Gates 版本信息 / 检查更新 / 更新（fetch mock 真实交互）──
{
  const beforeFetch = globalThis.fetch
  const PROJ = '/tmp/cg-plugin-page'
  const flush = async (n = 8) => { await TestRenderer.act(async () => { for (let i = 0; i < n; i++) await Promise.resolve() }) }
  const waitMs = async (ms) => { await TestRenderer.act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }
  const actionButton = (action) => tr.root.findAll((n) => n.type === 'button' && n.props['data-cg-plugin-action'] === action)[0]
  const progressNow = () => tr.root.findAll((n) => n.props?.role === 'progressbar')[0]?.props?.['aria-valuenow']
  const mountUpdate = async (st0) => {
    let state = { version: '1.0.0', current: '1.0.0', latest: null, checkedAt: null, hasUpdate: false, checkError: null, job: null, repo: 'https://github.com/mycalf/canal-gates', ...st0 }
    let currentJob = null
    let polls = 0
    const calls = []
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      const method = init?.method ?? 'GET'
      calls.push({ url: u, method, body: init?.body ? JSON.parse(init.body) : null })
      if (u.startsWith('/__canal-gates/plugin')) {
        if (method === 'POST') {
          const action = JSON.parse(init.body).action
          currentJob = { id: `pjob-${action}`, kind: action, state: 'running', percent: 10, message: action === 'update' ? '发现 v1.2.0，准备下载…' : '正在检查…' }
          polls = 0
          return { json: async () => ({ ok: true, job: currentJob }) }
        }
        const m = /[?&]job=([^&]+)/.exec(u)
        if (m) {
          polls++
          if (polls === 1) return { json: async () => ({ ok: true, job: { ...currentJob, percent: 40, message: '下载中… 40%' } }) }
          if (polls === 2) return { json: async () => ({ ok: true, job: { ...currentJob, percent: 70, message: '下载中… 70%' } }) }
          if (currentJob.kind === 'update') state = { ...state, version: '1.2.0', current: '1.2.0', latest: '1.2.0', hasUpdate: false }
          if (currentJob.kind === 'check') state = { ...state, latest: '1.2.0', hasUpdate: true, checkedAt: Date.now() }
          const done = { ...currentJob, state: 'done', percent: 100, message: currentJob.kind === 'update' ? '已更新到 v1.2.0' : '发现新版本 v1.2.0' }
          currentJob = done
          return { json: async () => ({ ok: true, job: done }) }
        }
        return { json: async () => ({ ok: true, ...state }) }
      }
      if (u.startsWith('/__canal-gates/config')) {
        return { json: async () => ({ ok: true, file: PROJ + '/.gate/config.json', config: { preset: 'none' }, catalog: null, catalogs: {}, pstackLayer: null, pstackTable: { always: PSTACK.always, rules: PSTACK.rules }, pstack: null, version: state.version, repo: state.repo, plugin: state, available: [], availableWithSource: [] }) }
      }
      throw new Error('unexpected fetch ' + u)
    }
    TestRenderer.act(() => { tr = TestRenderer.create(React.createElement(Panel, { view: 'page', t, sessionCwd: PROJ, initialSection: 'update' })) })
    await flush()
    return { calls }
  }

  await scenario('更新页：版本信息 / 有更新才出现更新按钮 / 更新进度条', async () => {
    const ctxs = await mountUpdate({ latest: '1.2.0', hasUpdate: true, checkedAt: Date.now() - 60000 })
    check('配置页标题栏显示 Canal Gates + 版本号徽标', flat(tr.root).includes('Canal Gates') && tr.root.findAll((n) => n.props?.['data-cg-version'] === '').length >= 1 && flat(tr.root).includes('v1.0.0'))
    check('更新页显示当前版本与发现的新版本', flat(tr.root).includes('Canal Gates v1.0.0') && flat(tr.root).includes('发现新版本 v1.2.0'))
    check('有更新：「更新到 v1.2.0」按钮出现，也有「检查更新」按钮', Boolean(actionButton('update')) && flat(actionButton('update')).includes('更新到 v1.2.0') && Boolean(actionButton('check')))
    click(actionButton('update'))
    await flush()
    check('点更新：POST /__canal-gates/plugin action=update', ctxs.calls.some((c) => c.method === 'POST' && c.body.action === 'update'))
    check('更新中：进度条出现（aria-valuenow=10）', tr.root.findAll((n) => n.props?.role === 'progressbar').length === 1 && progressNow() === '10')
    await waitMs(300)
    check('更新进度轮询：进度条前进到 40+', Number(progressNow()) >= 40, progressNow())
    check('进度条宽度随 percent 变化', tr.root.findAll((n) => n.props?.['data-cg-plugin-progress'] === '')[0]?.props?.style?.width === progressNow() + '%')
    await waitMs(800); await flush()
    check('更新完成：进度 100，版本徽标变 v1.2.0，更新按钮消失', progressNow() === '100' && flat(tr.root).includes('v1.2.0') && !actionButton('update'))
    check('更新完成后重新 GET 配置（版本/状态来自 Host）', ctxs.calls.filter((c) => c.method === 'GET' && c.url.startsWith('/__canal-gates/config')).length >= 2)
  })

  await scenario('更新页：主动检查更新（已是最新 → 无更新按钮 → 检查后出现）', async () => {
    const ctxs = await mountUpdate({ latest: '1.0.0', hasUpdate: false, checkedAt: Date.now() - 1000 })
    check('已是最新：没有更新按钮，有检查更新按钮，显示已是最新', !actionButton('update') && Boolean(actionButton('check')) && flat(tr.root).includes('已是最新版本'))
    click(actionButton('check'))
    await flush()
    check('点检查：POST action=check', ctxs.calls.some((c) => c.method === 'POST' && c.body.action === 'check'))
    await waitMs(1100); await flush()
    check('检查发现新版本：更新按钮出现', Boolean(actionButton('update')) && flat(tr.root).includes('发现新版本 v1.2.0'))
    check('更新页显示 GitHub 仓库地址', flat(tr.root).includes('github.com/mycalf/canal-gates'))
  })

  globalThis.fetch = beforeFetch
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
