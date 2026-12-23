// pstack 全部 skill 的自动匹配逐项验收：直接调用独立模块 pstack-capability.mjs 的 capsText（不经插件壳）。
// 对每一个 skill 都有一条能触发它的提示词，断言该 skill 的全文被注入（##### <name>）；另有负例断言不误触发。
// 用法：node selftest/pstack-all-skills.mjs
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PSTACK } from '../pstack-rules.mjs'
import { createPstackCapabilitySource, matchPstackCapabilities } from '../pstack-capability.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const skillsDir = join(root, '.agents', 'skills', 'pstack', 'upstream', 'skills')
let pass = 0, fail = 0
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

// 每条提示词都触发一个 skill；多条规则同时命中是允许的（断言只要求目标 skill 被注入）。
const TRIGGERS = {
  // ── 12 条必用原则（每条提示词都注入全文）──
  'principle-redesign-from-first-principles': '你好',
  'principle-attack-the-premise': '这个报错需要调试',
  'principle-subtract-before-you-add': '请审查并精简这段代码',
  'principle-laziness-protocol': '请审查并精简这段代码',
  'principle-model-the-domain': '你好',
  'principle-foundational-thinking': '你好',
  'principle-type-system-discipline': '你好',
  'principle-boundary-discipline': '你好',
  'principle-minimize-reader-load': '写 README 文档说明',
  'principle-encode-lessons-in-structure': '这个错误又犯了，再次纠正',
  'principle-prove-it-works': '测试与验收',
  'principle-sequence-verifiable-units': '你好',
  // ── 原有 12 条规则覆盖的 skill ──
  'architect': '设计登录架构',
  'principle-exhaust-the-design-space': '设计登录架构',
  'figure-it-out': '这是一次大改动，需要分阶段规划路线',
  'principle-outcome-oriented-execution': '这是一次大改动，需要分阶段规划路线',
  'principle-fix-root-causes': '这个报错需要调试',
  'correct': '这个错误又犯了，再次纠正',
  'no-prose': '请审查并精简这段代码',
  'principle-separate-before-serializing-shared-state': '并发竞态需要幂等',
  'principle-make-operations-idempotent': '并发竞态需要幂等',
  'benchmark-checklist': '性能压测与 latency 测量',
  'principle-explain-the-number': '性能压测与 latency 测量',
  'blast-radius': '评估影响面，是否会破坏别的模块',
  'principle-test-behavior-not-implementation': '测试与验收',
  'principle-guard-the-context-window': '上下文太长需要压缩',
  'technical-writing': '写 README 文档说明',
  'swarm': '并行子代理分发',
  // ── 新增 32 条规则覆盖的 skill ──
  'bro': '说人话，别用术语解释一下',
  'in-your-own-words': '用你自己的话复述一下我的目标',
  'ketchup': 'ketchup，现在进展到哪了',
  'ketchup-video': 'ketchup-video 做一个短视频回顾',
  'interrogate': '帮我 interrogate 这个设计，找盲点',
  'how': '这个模块是怎么工作的？',
  'why': '为什么这样设计？',
  'teach': '教我理解一下这个算法',
  'tdd': '用 TDD 先写测试',
  'typescript-best-practices': '这个 TypeScript 类型怎么写',
  'unslop': '帮我去掉 AI 味',
  'no-comments': '帮我清理代码注释',
  'arena': 'arena this，给我几个候选方案',
  'automate-me': 'automate me：把我的风格固化成 skill',
  'principle-never-block-on-the-human': '这点小事不用问我，你自己决定就行',
  'principle-experience-first': '这个功能的用户体验和功能取舍怎么定',
  'principle-migrate-callers-then-delete-legacy-apis': 'migrate all callers then delete the old API',
  'principle-build-the-lever': 'build the lever，写个 codemod 批量改',
  'reframe': '该用什么专业术语来描述这个问题',
  'sharpen': 'sharpen this prompt，让它 deeper not bigger',
  'show-me-your-work': 'show me your work，留下决策日志',
  'recall': 'recall my work on this repo',
  'reflect': 'reflect 一下这次对话，把教训沉淀',
  'setup-pstack': 'setup-pstack，配置 pstack 的模型预算',
  'poteto-help': 'poteto-help，pstack 怎么用',
  'statechart': '用 TLA+ 写个 statechart',
  'create-verification-skill': 'create-verification-skill 生成一个验证 skill',
  'maintain-formal-verification-skill': 'maintain-formal-verification-skill：形式化模型是否还和代码一致',
  'maintain-verification-skill': 'maintain-verification-skill 审计 verify skill',
  'make-bot-ui': 'make-bot-ui 做一个 webhook 面板',
  'create-formal-verification-skill': 'create-formal-verification-skill 证明这个不变量',
  'poteto-mode': '用 poteto-mode 风格干活',
}

// 负例：这些提示词不该触发目标 skill（可以合法触发别的 skill；只断言目标 skill 没被注入）。
const NEGATIVES = [
  ['create-formal-verification-skill', '帮这个模块补一段使用说明'],
  ['create-verification-skill', '把这个按钮的文字改成提交'],
  ['ketchup', '把首页标题字号调大一点'],
  ['maintain-verification-skill', '给登录流程补一个空密码校验'],
  ['poteto-help', '把登录页面的配色改成深色'],
  ['poteto-mode', '给这个按钮加一个 loading 图标'],
  ['setup-pstack', '把接口超时时间改成 30 秒'],
  ['statechart', '给这个函数加一个空值判断'],
  ['tdd', '把数据库连接重试次数改成 3 次'],
  ['typescript-best-practices', '把这段文案改得更简洁'],
  ['unslop', '优化一下这个排序算法'],
  ['arena', '把这两个数组排序一下'],
]

const skillNames = readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(skillsDir, e.name, 'SKILL.md'))).map((e) => e.name).sort()
check('pstack 上游 skill 目录存在且（当前）为 60 个', skillNames.length === 60, `实际 ${skillNames.length} 个：${skillsDir}`)
check('每个 skill 都有触发提示词（测试表覆盖全部 skill）', skillNames.every((n) => typeof TRIGGERS[n] === 'string' && TRIGGERS[n].trim()) && Object.keys(TRIGGERS).every((n) => skillNames.includes(n)), `缺：${skillNames.filter((n) => !TRIGGERS[n]).join(',')}；多余：${Object.keys(TRIGGERS).filter((n) => !skillNames.includes(n)).join(',')}`)

// 覆盖率：always ∪ rules.skills 必须覆盖全部 skill，且不能引用不存在的 skill
const always = new Set(PSTACK.always)
const listed = new Set([...PSTACK.always, ...PSTACK.rules.flatMap((r) => r.skills)])
check('自动匹配覆盖 60/60：always ∪ rules.skills = 上游全部 skill', skillNames.every((n) => listed.has(n)) && [...listed].every((n) => skillNames.includes(n)), `覆盖 ${skillNames.filter((n) => listed.has(n)).length}/${skillNames.length}；未覆盖：${skillNames.filter((n) => !listed.has(n)).join(',') || '无'}`)
check('每条 rule 的 pattern 都是合法 JS 正则', PSTACK.rules.every((r) => { try { new RegExp(r.pattern); return true } catch { return false } }))
check('每条 rule 的 skills 都是上游存在的 skill（防改名后静默漏匹配）', PSTACK.rules.every((r) => r.skills.every((n) => skillNames.includes(n))), PSTACK.rules.filter((r) => r.skills.some((n) => !skillNames.includes(n))).map((r) => r.label).join('；'))
check('所有 rule 的 label/skills 非空', PSTACK.rules.every((r) => typeof r.label === 'string' && r.label.trim() && Array.isArray(r.skills) && r.skills.length > 0))

// 直接对独立模块跑 capsText（真实读项目 .agents/skills/pstack 里的 60 个 SKILL.md）
const src = createPstackCapabilitySource()
const cwd = root
const state = { pstackMode: 'auto', pstack: PSTACK, skills: { index: [], texts: {} }, preset: null }
const reports = []
for (const name of skillNames) {
  const prompt = TRIGGERS[name]
  const out = src.capsText(state, cwd, prompt)
  const heading = `##### ${name}\n`
  const injected = out.includes(heading)
  const body = src.readSkill(name, cwd, state)
  const bodyOk = body.length > 20 && out.includes(body.slice(0, Math.min(80, body.length)))
  const viaRule = (always.has(name) ? true : out.includes(`${name} ←`))
  const ok = injected && bodyOk && viaRule
  if (!ok) reports.push(`${name}: injected=${injected} bodyOs=${bodyOk} viaRule=${viaRule} prompt=${prompt}`)
  check(`skill 自动注入：${name}`, ok, ok ? '' : `prompt=${prompt} injected=${injected} body=${bodyOk} viaRule=${viaRule}`)
}
check('60 个 skill 的全文都能通过 readSkill 读到（非空、且去掉了 frontmatter）', skillNames.every((n) => { const b = src.readSkill(n, cwd, state); return b.length > 20 && !b.startsWith('---') }))
check('每个 skill 的全文只注入一次（always 命中不重复命中）', skillNames.every((n) => { const out = src.capsText(state, cwd, TRIGGERS[n]); return (out.split(`##### ${n}\n`).length - 1) === 1 }))

// 负例（只断言目标 skill 没被注入；超长文本里可能出现别的 skill，不管）
for (const [name, prompt] of NEGATIVES) {
  if (always.has(name)) continue
  const out = src.capsText(state, cwd, prompt)
  check(`误匹配反例：${name} 不应被「${prompt}」触发`, !out.includes(`##### ${name}\n`))
}

// index / off 两种模式仍正常
{
  const idx = src.capsText({ ...state, pstackMode: 'index' }, cwd, '设计登录架构')
  check('index 模式：只注入索引，不注入任何 SKILL.md 全文', idx.includes('全部能力索引') && !idx.includes('##### '), idx.slice(0, 80))
  const off = src.capsText({ ...state, pstackMode: 'off' }, cwd, '设计登录架构')
  check('off 模式：不注入任何 pstack 能力', off === '')
  const indexNames = src.projectSkillIndex(cwd).map((x) => x.name)
  check('projectSkillIndex 扫到全部 60 个 skill 且有 description', indexNames.length === 60 && src.projectSkillIndex(cwd).every((x) => x.description), `${indexNames.length} 个`)
}

// matchPstackCapabilities 是纯函数（独立可用）：没有文件系统也能工作
{
  const hits = matchPstackCapabilities([{ label: 'L', pattern: 'foo', skills: ['a', 'b'] }, { label: 'M', pattern: 'foo', skills: ['b'] }], 'xx foo yy')
  check('matchPstackCapabilities 纯函数：按规则顺序命中并去重', JSON.stringify(hits) === JSON.stringify([{ name: 'a', label: 'L' }, { name: 'b', label: 'L' }]), JSON.stringify(hits))
  check('matchPstackCapabilities：空提示词返回空', matchPstackCapabilities(PSTACK.rules, '').length === 0)
  const bad = matchPstackCapabilities([{ label: 'bad', pattern: '(', skills: ['x'] }, { label: 'ok', pattern: 'hit', skills: ['y'] }], 'hit')
  check('matchPstackCapabilities：非法正则被跳过不中断其它规则', bad.length === 1 && bad[0].name === 'y')
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
if (reports.length) console.log('未通过明细：\n' + reports.join('\n'))
process.exitCode = fail ? 1 : 0
