/**
 * canal-gates —— 可配置的 DSH 门禁。
 *
 * 两类门禁，规则全部来自配置（cordis.patch.yml），代码不含任何业务规则：
 *
 * 1. 工具门禁：挂在官方 `tools/pre-execute`（allow / deny / ask）。
 *    一条规则 = 匹配条件（工具名、cwd、路径、命令、参数正则）+ 可选前置条件
 *    （本 agent 必须先成功发生过匹配的调用）+ 动作（deny / ask）+ 给模型看的 reason。
 *
 * 2. 回合门禁：挂在官方 `agent/turn-stopping`（回合即将关闭、无待续工作时触发）。
 *    本轮改过代码且之后没有验证，就 `agent.steer()` 塞一条输入，回合不关、再跑一步。
 *    验证通过后再跑"回合末不变式"：在仓库里执行只读命令（git status / find / grep …），
 *    本轮新增了输出即违反——不依赖工具参数，bash 里的 sed/mv/git checkout 绕过路径规则也能抓到。
 *
 * 设计约束（和 dsh-code-graph 的 grep 门禁一致）：门禁自身异常一律放行（fail-open），
 * 每次判定写审计日志；非法正则的规则整体跳过并记日志。
 */
import Schema from '@deepseek-ai/schemastery'
import { execFile } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { PSTACK } from './pstack-rules.mjs'
import { PSTACK_MARKER, PSTACK_RULES, PSTACK_INVARIANTS, PSTACK_TURN_GATE } from './pstack-layer.mjs'
import { createPstackCapabilitySource, readPstackText } from './pstack-capability.mjs'
import { applySnapshot, checkAndUpdatePstack, checkUpstream, compareVersions, ensurePstackReceipt, fetchSnapshot, inspectPstackInstall } from './pstack-update.mjs'
import { applyPluginSnapshot, checkPluginUpdate, fetchPluginSnapshot, PLUGIN_REPO, readPluginVersion } from './plugin-update.mjs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'

export const name = 'canal-gates'
export const inject = ['tools']

// ── 配置 schema ───────────────────────────────────────────────────────────────
const Pat = (what) => Schema.string().description(`JS 正则；${what}。非法正则的规则会被忽略并记日志`)

const ToolsF = Schema.array(Schema.string()).description('工具名列表；缺省=任意工具')
const CwdF = Pat('只对会话工作目录（agent cwd）匹配的调用生效；缺省=不限')
const CommandF = Pat('匹配 bash 的 command 参数')
const PathF = Pat('匹配参数里的路径：file_path / path / target，以及 apply_patch 里出现的文件行')
const ArgsF = Pat('匹配整个参数的 JSON 文本（兜底）')
const AddedF = Pat('只匹配本次改动新增的代码文本：apply_patch 的 + 行、edit 的 new_string、write 的 content；不含 // 与 -- 注释行')

const Matcher = Schema.object({
  tools: ToolsF,
  cwdPattern: CwdF,
  commandPattern: CommandF,
  pathPattern: PathF,
  argsPattern: ArgsF,
  addedPattern: AddedF,
})

const Rule = Schema.object({
  id: Schema.string().required().description('规则 id，唯一'),
  enabled: Schema.boolean().default(true).description('关掉即不生效'),
  tools: ToolsF,
  cwdPattern: CwdF,
  commandPattern: CommandF,
  pathPattern: PathF,
  argsPattern: ArgsF,
  addedPattern: AddedF,
  requires: Matcher.description('前置条件：本 agent 必须先成功发生过匹配的调用，否则触发'),
  requiresScope: Schema.union(['turn', 'agent']).default('turn').description('前置条件的作用域：turn=本轮内，agent=整个会话'),
  applyToDelete: Schema.boolean().default(false).description('删除时也适用：保护「文件必须存在」的规则（如 orm-readonly）才开；默认关，因为删掉违规文件多半是修复（修复逃生）'),
  requiresSamePath: Schema.boolean().default(false).description('前置调用必须与本次改动包含同一路径；相对路径按各自会话 cwd 归一'),
  action: Schema.union(['deny', 'ask', 'warn']).default('deny').description('deny=拒绝并把 reason 给模型；ask=交给用户审批（无审批支持时等同 deny）；warn=只记录 + 下一轮提示，不拦（灰度观察）'),
  reason: Schema.string().required().description('触发时给模型/用户看的说明'),
})

const Reviewer = Schema.object({
  provider: Schema.string().required().description('审查模型的 provider id（另一个模型）'),
  model: Schema.string().required().description('审查模型的 model id'),
  prompt: Schema.string().description('（可选）给审查模型的额外审查要求；缺省按 reason 判断'),
})

const Invariant = Schema.object({
  id: Schema.string().required().description('不变式 id，唯一；disableRules 或 /gates off <id> 可关掉'),
  enabled: Schema.boolean().default(true).description('关掉即不生效'),
  cwdPattern: CwdF,
  when: Pat('本轮有改动路径命中才检查；缺省=只要本轮有改动就检查'),
  onlyIfCommand: Pat('只有本轮成功执行过命中该正则的 bash 命令才检查——共享机器上会把别人的动作算进来的检查用它归因'),
  run: Schema.string().description('在会话工作目录执行的只读 shell 命令；有输出即违反，输出首行进提醒。设了 reviewer 时可不填（改由模型审查）'),
  reviewer: Reviewer.description('指定另一个大模型做回合末审查：读取本轮写入的文件内容，按 reason 判定是否违规'),
  compare: Schema.union(['baseline', 'absolute']).default('baseline').description('baseline=只算本轮新增的输出行；absolute=有任何输出就算'),
  reason: Schema.string().required().description('违反时给模型看的原因与修法'),
})

// 回合约定：回合开始前注入清单要求 AI 先监测/遵守；可要求改代码前必须先完成；回合结束逐项验收，未完成则续步。
const TurnCheck = Schema.object({
  id: Schema.string().required().description('唯一 id'),
  kind: Schema.union(['tool', 'command', 'instruction']).default('instruction').description('tool=前置工具监测；command=回合末验收命令；instruction=语言约束'),
  instruction: Schema.string().required().description('给模型看的约定内容：要做什么、做到什么程度'),
  enabled: Schema.boolean().default(true).description('是否启用'),
  cwdPattern: Pat('只对会话工作目录匹配的会话生效；缺省=不限'),
  tools: ToolsF,
  commandPattern: Pat('tool 类型：要求成功执行的 bash 命令正则'),
  pathPattern: Pat('tool 类型：要求读/写的目标路径正则'),
  argsPattern: Pat('tool 类型：要求匹配的工具参数 JSON 正则'),
  beforeEdit: Schema.boolean().default(true).description('tool 类型：true=改代码前必须先成功完成（未完成则禁止改代码）；false=本回合内完成即可'),
  run: Schema.string().description('command 类型：回合末在会话目录执行的只读验收命令'),
  pattern: Pat('command 类型：stdout 命中此正则算通过；缺省 stdout 非空即通过'),
  evidencePattern: Pat('instruction 类型（可选）：本轮模型回复命中此正则才算履约，未命中则不许结束'),
})

// 整棵配置是 volatile：DSH settings 表单只投影 volatile 字段（普通字段不会出现在
// configForms 里，面板只会得到 "unavailable"）；改 volatile 字段时 Loader 原地更新
// 这个引用，不重跑 apply（见 cordis-plugin-loader entry.ts 的 _commitVolatile）。
export const Config = Schema.object({
  preset: Schema.string().default('none').description('预设 id：到 <项目>/.gate/presets/<id>/preset.mjs 加载（项目自带的门禁方案，可覆盖）；none=只用本项目 config.json 里自己写的规则。插件不内置任何项目的预设，但所有项目的面板都能选本地预设或别的项目里可安装的预设（保存时复制进本项目）'),
  enabled: Schema.boolean().default(true).description('门禁总开关（通用页最上面）：false=本项目全部门禁关闭——工具门禁 / 回合末门禁 / 回合门禁 / 回合约定都不生效，系统提示也不再注入规则与 pstack 约束；单条门禁的开关仍在各自列表里'),
  pstack: Schema.boolean().default(true).description('预设门禁开关（pstack 通用 skill 库派生的约定）：false=不用预设门禁（pstack 层 5 条工具规则 + 3 条回合末不变式 + pstack 回合门禁默认值都不生效）。pstack 能力注入另由 pstackMode 控制'),
  disableRules: Schema.array(Schema.string()).default([]).description('预设里不想要的规则 id'),
  rules: Schema.array(Rule).default([]).description('你自己的规则，追加在预设之后；按顺序判定，第一条触发的生效'),
  invariants: Schema.array(Invariant).default([]).description('回合末不变式，追加在预设之后；回合结束前对仓库真实状态做只读检查'),
  turnChecks: Schema.array(TurnCheck).default([]).description('回合约定：回合开始前注入给模型的监测/任务/语言约束清单，回合结束逐项验收，未完成不许结束'),
  constraints: Schema.array(Schema.string()).default([]).description('自定义约束（自由文本）。门禁开启时自动和 pstack 约束、规则清单一并注入系统提示'),
  pstackMode: Schema.union(['auto', 'index', 'off']).default('auto').description('预设 skills 注入：auto=每个提示词按预设的匹配规则追加能力全文 + always 清单全文 + 其余索引；index=只注入索引；off=不注入。没有预设 skills 时无效果'),
  // 子字段不设 .default()：schemastery 会给带默认值的字段无条件补值，合并时就会盖掉预设层
  // （2026-12-22 发现：预设的续步文案从未生效，一直是 schema 默认文案）。回退由 apply 里的默认层负责。
  turnGate: Schema.object({
    enabled: Schema.boolean().description('回合门禁开关；缺省=开'),
    modifyTools: Schema.array(Schema.string()).description('哪些工具算"改了代码"；缺省=write/edit/apply_patch'),
    modifyPathPattern: Pat('只有改动路径匹配的才算改了代码；缺省=预设值，预设也没给=所有路径'),
    verifyPattern: Pat('bash command 匹配即视为"验证过了"；缺省=预设值'),
    tasks: Schema.array(Schema.union([Schema.string(), Schema.object({
      id: Schema.string().description('任务 id（唯一，小写字母/数字/连字符）'),
      instruction: Schema.string().description('任务内容：续步时要求模型做什么'),
      enabled: Schema.boolean().default(true).description('是否启用；停用的任务不发给模型'),
    })])).description('有序续步任务列表；触发时把启用的任务按编号一起发给模型'),
    message: Schema.string().description('旧配置兼容字段：单条续步文案；新配置请用 tasks'),
    maxSteersPerTurn: Schema.number().description('每回合最多续几次，防止死循环；缺省=预设值（2）'),
  }).description('回合门禁：改了代码没验证不许停；只写要改的键，其余沿用预设'),
  protectGates: Schema.boolean().default(true).description('门禁自保护：阻止 agent 改静音状态文件、覆盖 profile 配置或用 disableRules 关闭门禁（不拦用户 /gates 命令和面板保存）'),
  failOpen: Schema.boolean().default(true).description('门禁自身异常时放行'),
  log: Schema.boolean().default(true).description('审计日志 $DSH_HOME/canal-gates.log'),
  promptContract: Schema.boolean().default(true).description('提示词约定：用户原话的要求必须逐条对照——回复末尾输出「原话对照表」，回合末验收，缺了不许结束'),
}).volatile()

// ── 小工具 ─────────────────────────────────────────────────────────────────────
/** 去掉值为 undefined 的键：合并"默认 ← 预设 ← 用户"三层配置时，用户没写的键不能把预设盖成 undefined */
const clean = (o, dropEmptyArrays = false) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && !(dropEmptyArrays && Array.isArray(v) && v.length === 0)))
const reCache = new Map()
/** 把项目根展开进正则：{{project}} → 转义后的项目根字面量 */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 规则动作三级：warn（只记录 + 下一轮提示，不拦）/ ask（转审批）/ deny（拦）。其它值按 deny（fail-closed）。 */
const normalizeAction = (a) => (a === 'warn' || a === 'ask' ? a : 'deny')
const expandProject = (pattern, project) => (project && typeof pattern === 'string' && pattern.includes('{{project}}') ? pattern.split('{{project}}').join(escapeRe(project)) : pattern)
/** 返回 RegExp；空/缺省 → null（无条件）；非法 → undefined（跳过并记日志） */
function compile(pattern, log, project) {
  pattern = expandProject(pattern, project)
  if (!pattern) return null
  if (!reCache.has(pattern)) {
    try { reCache.set(pattern, new RegExp(pattern, 'm')) }
    catch (err) { reCache.set(pattern, undefined); log?.({ ev: 'bad-regex', pattern, msg: String(err?.message ?? err) }) }
  }
  return reCache.get(pattern)
}

/** 命令正则：非多行模式，^...$ 锚定整条命令（否则 m 模式下 ^go run$ 会匹配多行命令的一行） */
const cmdReCache = new Map()
function cmdCompile(pattern, log, project) {
  pattern = expandProject(pattern, project)
  if (!pattern) return null
  if (!cmdReCache.has(pattern)) {
    try { cmdReCache.set(pattern, new RegExp(pattern)) }
    catch (err) { cmdReCache.set(pattern, undefined); log?.({ ev: 'bad-regex', pattern, msg: String(err?.message ?? err) }) }
  }
  return cmdReCache.get(pattern)
}

function argsOf(exec) {
  return (exec && (exec.args ?? exec.input ?? exec.arguments ?? exec.params)) || {}
}

/** 把 shell 命令切成带引号语义的 token（保留 >、>> 作为独立 token），只用于识别常见写入目标，不执行 shell */
function shellTokens(cmd) {
  const toks = []
  let cur = '', q = ''
  const flush = () => { if (cur) { toks.push(cur); cur = '' } }
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q) {
      if (c === q) q = ''
      else if (c === '\\' && q === '"' && cmd[i + 1]) cur += cmd[++i]
      else cur += c
      continue
    }
    if (c === "'" || c === '"') { q = c; continue }
    if (c === '\\' && cmd[i + 1]) { cur += cmd[++i]; continue }
    if (/\s/.test(c)) { flush(); continue }
    if (c === '>' ) {
      flush()
      cur = cmd[i + 1] === '>' ? (i++, '>>') : '>'
      flush()
      continue
    }
    if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')') { flush(); continue }
    cur += c
  }
  flush()
  return toks
}

/** bash 命令里的写入目标路径（重定向 >、>>、tee、sed -i 的文件参数）；读命令 cat/grep 不在其中 */
function bashWritePaths(command) {
  if (typeof command !== 'string' || !command) return []
  const toks = shellTokens(command)
  const out = []
  const pushPath = (p) => { if (p && p !== '/dev/null' && !p.startsWith('&') && !/^\d+$/.test(p)) out.push(p) }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (t === '>' || t === '>>' || /^\d*>{1,2}$/.test(t)) pushPath(toks[i + 1])
    if (t === 'tee') {
      let j = i + 1
      while (j < toks.length && toks[j].startsWith('-')) j++
      for (; j < toks.length && !['>', '>>', ';'].includes(toks[j]); j++) pushPath(toks[j])
    }
    if (t === 'sed') {
      const seg = []
      for (let k = i + 1; k < toks.length && toks[k] !== '>' && toks[k] !== '>>'; k++) seg.push(toks[k])
      if (seg.some((x) => x === '-i' || /^-i./.test(x))) {
        let scriptSeen = false
        for (let j = 0; j < seg.length; j++) {
          const s = seg[j]
          if (s === '-e' || s === '-f') { j++; continue }
          if (s.startsWith('-')) continue
          if (!scriptSeen) { scriptSeen = true; continue }
          pushPath(s)
        }
      }
    }
  }
  return [...new Set(out)]
}

/** bash 调用是否真的成功（DSH bash 非零退出码返回 isError:false，只能看 value.exitCode / [exit code: N] 文本标记） */
function bashSucceeded(result) {
  if (result?.isError === true || result?.error) return false
  const v = result?.value
  if (v && typeof v === 'object') {
    if (v.status === 'killed' || v.stopped) return false
    if (typeof v.exitCode === 'number' && v.exitCode !== 0) return false
    if (typeof v.detail === 'string' && /exit code:\s*[1-9]\d*/.test(v.detail)) return false
  }
  const txt = (Array.isArray(result?.content) ? result.content : []).filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
  const marks = [...txt.matchAll(/\[exit code:\s*(\d+)\]/g)]
  if (marks.length && Number(marks[marks.length - 1][1]) !== 0) return false
  if (/\[killed by signal:/.test(txt)) return false
  return true
}

/** 拒绝用分号、管道、换行、后台 & 把失败命令拼成“看起来验证过”的复合命令 */
function hasShellChainBreak(cmd) {
  let q = ''
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q) { if (c === q && cmd[i - 1] !== '\\') q = ''; continue }
    if (c === "'" || c === '"') { q = c; continue }
    if (c === '\\') { i++; continue }
    if (c === ';' || c === '|' || c === '\n' || c === '\r') return true
    if (c === '&') {
      if (cmd[i - 1] === '>') continue               // 2>&1 重定向
      if (cmd[i + 1] === '&') { i++; continue }      // && 顺序执行
      return true                                    // 后台 & 放行一切
    }
  }
  return Boolean(q)
}

function isVerificationCommand(command, verifyRe) {
  if (typeof command !== 'string' || !command.trim() || hasShellChainBreak(command)) return false
  return Boolean(verifyRe && verifyRe.test(command.trim()))
}

/** 参数里能当"写入/修改目标"看的路径：显式路径字段 + apply_patch 文件行 + bash 写入目标（供 pathPattern/requiresSamePath 使用） */
function pathCandidates(toolName, args) {
  const out = []
  for (const k of ['file_path', 'path', 'target']) if (typeof args?.[k] === 'string') out.push(args[k])
  if (toolName === 'apply_patch') {
    const text = typeof args?.input === 'string' ? args.input : typeof args?.patch === 'string' ? args.patch : ''
    for (const m of text.matchAll(/^\*\*\* (?:Update|Add|Delete|Move to) File: (.+)$/gm)) out.push(m[1].trim())
  }
  if (toolName === 'bash' && typeof args?.command === 'string') out.push(...bashWritePaths(args.command))
  return out
}

function absolutePathCandidates(toolName, args, cwd) {
  return pathCandidates(toolName, args).map((p) => p.startsWith('/') ? p : join(cwd || '.', p))
}

/** 本次改动新增的代码文本：apply_patch + 行、write content、edit new_string、bash heredoc 正文；去掉注释行 */
function addedText(toolName, args) {
  let text = ''
  if (toolName === 'apply_patch') {
    const patch = typeof args?.input === 'string' ? args.input : typeof args?.patch === 'string' ? args.patch : ''
    text = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n')
  } else if (toolName === 'write') text = typeof args?.content === 'string' ? args.content : ''
  else if (toolName === 'edit') text = typeof args?.new_string === 'string' ? args.new_string : (typeof args?.new_str === 'string' ? args.new_str : '')
  else if (toolName === 'bash' && typeof args?.command === 'string') {
    const cmd = args.command
    const hd = cmd.indexOf('<<')
    if (hd >= 0) {
      const nl = cmd.indexOf('\n', hd)
      text = nl >= 0 ? cmd.slice(nl + 1) : ''
    }
  }
  return text.split('\n').filter((l) => !/^\s*(\/\/|--|#)/.test(l)).join('\n')
}

/** 会话工作目录：兼容几种 agent 对象形态；拿不到返回 '' */
function agentCwd(agent) {
  const cands = [agent?.session?.header?.cwd, agent?.header?.cwd, agent?.cwd, agent?.session?.cwd]
  for (const c of cands) if (typeof c === 'string' && c.trim()) return c.trim().replace(/\/+$/, '')
  return ''
}

/**
 * 匹配器是否命中这次调用。matcher 为空 → 命中（无条件）。
 * 返回 true/false；任一正则非法 → 返回 undefined（调用方跳过该规则）。
 */
/** 匹配器是否真的写了条件（schemastery 会把缺省字段补成空对象/空数组，不能直接用真值判断） */
function hasConditions(m) {
  if (!m || typeof m !== 'object') return false
  if (Array.isArray(m.tools) && m.tools.length) return true
  return ['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern', 'addedPattern'].some((k) => typeof m[k] === 'string' && m[k] !== '')
}

function matcherHits(matcher, toolName, args, cwd, log, project = '') {
  if (!matcher) return true
  if (matcher.cwdPattern?.includes?.('{{project}}') && !project) return false   // 不在任何项目里 → 项目级规则不生效
  if (Array.isArray(matcher.tools) && matcher.tools.length && !matcher.tools.includes(toolName)) return false
  if (matcher.cwdPattern !== undefined) {
    const r = compile(matcher.cwdPattern, log, project)
    if (r === undefined) return undefined
    if (r && !(cwd && r.test(cwd))) return false
  }
  if (matcher.commandPattern !== undefined) {
    const r = cmdCompile(matcher.commandPattern, log, project)
    if (r === undefined) return undefined
    const cmd = typeof args?.command === 'string' ? args.command : ''
    if (!cmd || !r.test(cmd)) return false
  }
  if (matcher.pathPattern !== undefined) {
    const r = compile(matcher.pathPattern, log, project)
    if (r === undefined) return undefined
    const paths = pathCandidates(toolName, args)
    if (!paths.some((p) => r.test(p))) return false
  }
  if (matcher.argsPattern !== undefined) {
    const r = compile(matcher.argsPattern, log, project)
    if (r === undefined) return undefined
    let text = ''
    try { text = JSON.stringify(args ?? {}) } catch { text = String(args) }
    if (!r.test(text)) return false
  }
  if (matcher.addedPattern !== undefined) {
    const r = compile(matcher.addedPattern, log, project)
    if (r === undefined) return undefined
    if (!r.test(addedText(toolName, args))) return false
  }
  return true
}

// ── 插件 ───────────────────────────────────────────────────────────────────────
export function apply(ctx, config = {}) {
  // 配置整棵是 volatile（见 Config 末尾）：DSH settings 只投影 volatile 字段，
  // 修改后 Loader 原地更新这个引用、不会重跑 apply。所以每次判定都从当前快照派生，
  // 快照引用没变就复用上一次的结果（一次工具调用只算一遍）。
  const readConfig = (v) => ((v && typeof v.get === 'function' ? v.get() : v) ?? {})
  /**
   * 预设加载器：预设 = 项目自带的门禁方案，放在 <项目>/.gate/presets/<id>/。
   *   preset.mjs        默认导出 { requiresMarker?, rules, invariants, turnGate, turnChecks?, pstack? }
   *   constraints.mjs   可选，默认导出字符串：注入系统提示的项目约束文本
   *   skills/index.mjs  可选，默认导出 { index: [{name,description}], texts: {name: 全文} }：按提示词追加注入的能力库
   * 插件不内置任何项目的预设；别的项目复制一个预设目录改一改就是自己的。
   * {{preset}} 在预设对象的字符串值里展开为该预设目录（供不变式引用自己的脚本）。
   */
  const presetCache = (globalThis.__canalGatesPresets ??= new Map())   // key: 预设目录 → { mtime, mod }
  const expandPresetDir = (obj, dir) => JSON.parse(JSON.stringify(obj, (_k, v) => (typeof v === 'string' ? v.split('{{preset}}').join(dir) : v)))
  const loadPreset = (project, id) => {
    if (!project || !id || id === 'none' || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) return null
    const dir = join(project, '.gate', 'presets', id)
    const entry = join(dir, 'preset.mjs')
    let m = 0
    try { m = statSync(entry).mtimeMs } catch { return null }
    const hit = presetCache.get(dir)
    if (hit && hit.mtime === m) return hit.mod
    try {
      delete globalThis.__canalGatesPresetLoading
      const loaded = requirePreset(entry)
      if (!loaded) return null   // 预热中
      const mod = { ...expandPresetDir(loaded, dir + '/'), dir }
      for (const [file, key] of [['constraints.mjs', 'constraintsText'], ['skills/index.mjs', 'skills']]) {
        const p = join(dir, file)
        if (!existsSync(p)) continue
        mod[key] = requirePreset(p)
      }
      presetCache.set(dir, { mtime: m, mod })
      return mod
    } catch (err) {
      audit({ ev: 'preset-load-error', preset: id, file: entry, msg: String(err?.message ?? err) })
      return null
    }
  }
  // 钩子是同步判定的，ESM import() 是异步的：所以模块由下面的 warmPreset 异步预热进缓存，判定时只做同步读取。
  /** 同步读已预热的模块；还没预热完返回 null（不是错误：配置刚改/插件刚启动的头一两次判定就是这种状态） */
  const requirePreset = (entry) => presetModuleCache.get(`file://${entry}`) ?? null
  const presetModuleCache = (globalThis.__canalGatesPresetModules ??= new Map())
  /** 异步预热一个项目用到的预设（模块 + 两个可选资源）。文件 mtime 变了会重新 import（带 ?mtime 查询串绕过 ESM 缓存）。 */
  const warmPreset = async (project, id) => {
    if (!project || !id || id === 'none') return
    const presetDir = join(project, '.gate', 'presets', id)
    const entry = join(presetDir, 'preset.mjs')
    if (!existsSync(entry)) return
    const stamp = `?mtime=${Math.trunc(statSync(entry).mtimeMs)}`
    try {
      presetModuleCache.set(`file://${entry}`, (await import(pathToFileURL(entry).href + stamp)).default)
      for (const rel of ['constraints.mjs', 'skills/index.mjs']) {
        const p = join(presetDir, rel)
        if (!existsSync(p)) continue
        try { presetModuleCache.set(`file://${p}`, (await import(pathToFileURL(p).href + stamp)).default) }
        catch (err) { audit({ ev: 'preset-asset-error', file: p, msg: String(err?.message ?? err) }) }
      }
    } catch (err) { audit({ ev: 'preset-load-error', preset: id, file: entry, msg: String(err?.message ?? err) }) }
  }
  /** 预设要求的标志文件在项目里存在吗？canal 预设描述的是 canal 仓库的结构，装到别的项目会误报，所以缺标志就当没选预设 */
  const presetApplies = (preset, project) => {
    if (!preset?.requiresMarker) return Boolean(preset)
    return Boolean(project) && existsSync(join(project, preset.requiresMarker))
  }
  const derive = (c, project = '') => {
    // 三层（自下而上覆盖）：pstack 通用层（项目装了 pstack 就生效，与预设无关）← 预设层（项目自带）← 用户配置
    const enabled = c.enabled !== false   // 门禁总开关（通用页最上面）：false 时所有门禁与提示注入都停
    const pstackOn = c.pstack !== false && Boolean(project) && existsSync(join(project, PSTACK_MARKER))   // pstack:false 是项目的显式拒绝（面板可改），标志文件在也不注入
    // 回合门禁的验证方式是项目的事（pstack 只规定「要真实验证」，没规定用什么命令）。通用层只内置了 Go 的 go run，
    // 所以只对 Go 项目（有 go.mod）启用；其它语言的项目要门禁就在 .gate/config.json 里写自己的 verifyPattern。
    const pstackGo = pstackOn && Boolean(project) && existsSync(join(project, 'go.mod'))
    const presetName = typeof c.preset === 'string' && c.preset !== 'none' ? c.preset : null   // 预设必须显式写；没写=没有预设
    const loaded = presetName ? loadPreset(project, presetName) : null
    const preset = loaded && presetApplies(loaded, project) ? loaded : null
    const disabled = new Set(Array.isArray(c.disableRules) ? c.disableRules : [])
    const expand = (obj) => JSON.parse(JSON.stringify(obj, (_k, v) => (typeof v === 'string' && project ? v.split('{{project}}').join(escapeRe(project)) : v)))
    const pstackRules = pstackOn ? PSTACK_RULES.map(expand) : []
    const pstackInvs = pstackOn ? PSTACK_INVARIANTS.map(expand) : []
    const presetRules = (preset?.rules ?? []).filter((r) => !disabled.has(r.id))
    const userRules = Array.isArray(c.rules) ? c.rules : []
    const userInvariants = Array.isArray(c.invariants) ? c.invariants : []
    const constraints = Array.isArray(c.constraints) ? c.constraints.filter((x) => typeof x === 'string' && x.trim() !== '') : []
    const pstackMode = c.pstackMode === 'index' || c.pstackMode === 'off' ? c.pstackMode : 'auto'
    const promptContract = c.promptContract !== false
    // 同 id 时后者覆盖前者：用户 > 预设 > pstack 通用层
    const byId = (list) => [...new Map(list.filter((r) => r && r.id).map((r) => [r.id, r])).values()]
    const rules = byId([...pstackRules, ...presetRules, ...userRules]).filter((r) => r.enabled !== false && !disabled.has(r.id))
    const invariants = byId([...pstackInvs, ...(preset?.invariants ?? []), ...userInvariants])
      .filter((inv) => inv && inv.id && inv.enabled !== false && !disabled.has(inv.id))
    // 回合门禁默认开关跟着预设走：没有预设、项目也没写 turnGate 的空项目默认不启用（新项目不会被逼着跑 go run）；
    // 项目自己写了 turnGate（哪怕只写 tasks）即视为启用。预设层可以覆盖，用户层最后覆盖。
    const userWantsGate = c.turnGate !== undefined && c.turnGate !== null && typeof c.turnGate === 'object' && Object.keys(clean(c.turnGate, true)).length > 0
    const tg = {
      enabled: pstackGo || Boolean(preset) || userWantsGate, modifyTools: ['write', 'edit', 'apply_patch'], modifyPathPattern: '', verifyPattern: '',
      maxSteersPerTurn: 2,
      // 默认层 ← 预设层 ← 用户层。用户层要剥掉 undefined 和空数组：schemastery 对没写的 array 字段会补 []，
      // 不剥就会把预设的 modifyTools 盖成空，回合门禁从此不记录任何改动（2026-12-22 栽过）。
      ...clean(pstackGo ? PSTACK_TURN_GATE : {}),
      ...clean(preset?.turnGate),
      ...clean(c.turnGate, true),
    }
    // tasks 统一归一为 { id, instruction, enabled }（兼容旧字符串数组和 message）；用户旧 message 优先于预设 tasks。
    const userTurn = clean(c.turnGate, true)
    const presetTurn = clean(preset?.turnGate)
    const taskList = (v) => (Array.isArray(v) ? v.map((x, i) => {
      if (typeof x === 'string') return x.trim() ? { id: `task-${i + 1}`, instruction: x.trim(), enabled: true } : null
      if (!x || typeof x !== 'object') return null
      const instruction = String(x.instruction ?? '').trim()
      if (!instruction) return null
      return { id: String(x.id || `task-${i + 1}`).trim(), instruction, enabled: x.enabled !== false }
    }).filter(Boolean) : [])
    const userTasks = taskList(userTurn.tasks), presetTasks = taskList(presetTurn.tasks), pstackTasks = taskList(PSTACK_TURN_GATE.tasks)   // 通用层 ← 预设 ← 用户
    const userMessage = typeof userTurn.message === 'string' ? userTurn.message.trim() : ''
    const presetMessage = typeof presetTurn.message === 'string' ? presetTurn.message.trim() : ''
    const mkOne = (s) => [{ id: 'task-1', instruction: s, enabled: true }]
    tg.tasks = userTasks.length ? userTasks : userMessage ? mkOne(userMessage) : presetTasks.length ? presetTasks : presetMessage ? mkOne(presetMessage) : pstackGo && pstackTasks.length ? pstackTasks : mkOne('本轮改了代码但没有验证。先按项目规则验证并贴出结果，再结束。')
    delete tg.message
    const turnChecks = [...(preset?.turnChecks ?? []), ...(Array.isArray(c.turnChecks) ? c.turnChecks : [])]
      .filter((x) => x && x.id && x.enabled !== false && !disabled.has(x.id))
      .map((x) => ({
        ...x,
        kind: ['tool', 'command', 'instruction'].includes(x.kind) ? x.kind : 'instruction',
        instruction: String(x.instruction ?? x.reason ?? '').trim(),
        beforeEdit: x.beforeEdit !== false,
      }))
      .filter((x) => x.instruction)
    return {
      enabled, presetName, preset, disabled, userRules, userInvariants, rules, invariants, turnChecks, tg, constraints, pstackMode, promptContract,
      // pstack 匹配表是通用层（插件内置），预设可以用自己的覆盖
      pstack: preset?.pstack ?? PSTACK,
      constraintsText: preset?.constraintsText ?? '',
      skills: preset?.skills ?? { index: [], texts: {} },
      protectGates: c.protectGates !== false, failOpen: c.failOpen !== false, logging: c.log !== false,
    }
  }
  let lastRaw
  let lastState
  // ── 项目级配置存储：只读项目根目录的 .gate/config.json（profile 不再保存门禁配置，项目之间天然隔离）──
  // 查找：从会话 cwd 逐级向上找最近的 .gate 目录；找不到就在 cwd 自动初始化（带内置预设）。
  // 热生效：按 mtimeMs 缓存派生结果，文件一改下一次判定立即用新配置；解析失败时保留上一份并记审计（不静默丢门禁）。
  const G0 = (globalThis.__canalGatesStore ??= { mtime: new Map(), cache: new Map() })
  const GATE_DIR = '.gate'
  const GATE_FILE = 'config.json'
  const findGateDir = (cwd) => {
    let dir = cwd
    while (dir && dir !== '/') {
      const cand = join(dir, GATE_DIR)
      try { if (statSync(cand).isDirectory()) return cand } catch { /* 继续向上 */ }
      dir = dirname(dir)
    }
    return null
  }
  /**
   * 自动初始化时写进新项目的种子配置：preset 一律 none。新项目不替用户选预设——
   * 面板会列出本地/可安装的预设（所有项目都有这份「使用预设」入口），由用户自己选。
   */
  const seedConfig = () => ({ preset: 'none', disableRules: [], rules: [], invariants: [], turnChecks: [], constraints: [], pstackMode: 'auto', protectGates: true, failOpen: true, log: true })
  /** 写文件前收拾干净：丢空数组/空对象，避免 Schema 补默认值后文件里出现 turnGate:{modifyTools:[],tasks:[]} 这种噪声 */
  const compact = (value) => {
    const out = {}
    for (const [k, v] of Object.entries(value ?? {})) {
      if (v === undefined || v === null) continue
      if (Array.isArray(v)) { const a = v.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? compact(x) : x)); if (a.length) out[k] = a; continue }   // 数组元素也要收拾（rules 里每条规则的空 tools/requires）
      if (typeof v === 'object') { const c = compact(v); if (Object.keys(c).length) out[k] = c; continue }
      out[k] = v
    }
    return out
  }
  const writeProjectConfig = (gateDir, value) => {
    value = compact(value)
    mkdirSync(gateDir, { recursive: true })
    const tmp = join(gateDir, `.${GATE_FILE}.${process.pid}.tmp`)
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
    renameSync(tmp, join(gateDir, GATE_FILE))
  }
  /** 本进程见过的项目根（pstack 版本自动监测逐个检查；不持久化，重载后按需重新收集）。 */
  const pstackProjects = new Set()
  let pstackCheckKick = null   // 有新项目加入时让 24h 检查定时器立刻重排（effect 里赋值）
  /** 确保某个 cwd 有可用的项目配置；返回 { gateDir, config, created, error }。created=true 表示本次自动初始化。 */
  const ensureProjectConfig = (cwd) => {
    const out = { gateDir: null, config: {}, created: false, error: '' }
    if (!cwd) { out.error = 'no-cwd'; return out }
    let gateDir = findGateDir(cwd)
    if (!gateDir) {
      gateDir = join(cwd, GATE_DIR)
      try { writeProjectConfig(gateDir, seedConfig(cwd)); out.created = true }
      catch (err) { out.error = `init-failed: ${String(err?.message ?? err)}`; return out }
    }
    // 目录在、文件没了（手工删/合并冲突）：补写种子，不让项目悄悄失去配置
    if (!out.created && !existsSync(join(gateDir, GATE_FILE))) {
      try { writeProjectConfig(gateDir, seedConfig(dirname(gateDir))); out.created = true }
      catch (err) { out.error = `init-failed: ${String(err?.message ?? err)}`; return out }
    }
    out.gateDir = gateDir
    pstackProjects.add(dirname(gateDir))
    try { pstackCheckKick?.() } catch { /* ignore */ }
    // 注意：这里**不**再静默安装 pstack（2026-12-24 用户要求把主动权交给用户：新项目不自动下载/安装，
    // pstack 页面点「安装 pstack」按钮才会复制内置模板；24h 后台只检查上游版本，不自动下载更新）。
    // pstack 通用门禁层与能力注入都以 .agents/skills/pstack/SKILL.md 为标志，装上即生效。
    // 逃生口：.gate/config.json 里 "pstack": false 表示这个项目不要 pstack（面板可改），此时不注入。
    return out
  }
  /** 首次迁移：profile 里残留的旧门禁配置（非空）写进新建的项目文件；只在自动初始化那一刻做一次 */
  /** 旧 profile 配置一次性迁移：只搬「用户真的写过」的键——Schema 补出来的默认值（preset:none、protectGates:true…）不算，否则会把正确的项目种子覆盖掉 */
  const migrated = (gateDir) => {
    const legacy = readConfig(config)
    if (!legacy || typeof legacy !== 'object') return
    const defaults = readConfig(Config({}))
    const picked = {}
    for (const [k, v] of Object.entries(legacy)) {
      if (v === undefined || v === null) continue
      if (Array.isArray(v) && v.length === 0) continue
      if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue
      if (JSON.stringify(v) === JSON.stringify(defaults[k])) continue   // 与 Schema 默认相同 = 用户没写过
      picked[k] = v
    }
    if (!Object.keys(picked).length) return
    const merged = { ...seedConfig(dirname(gateDir)), ...picked }
    try { writeProjectConfig(gateDir, merged); audit({ ev: 'config-migrated', from: 'profile', file: join(gateDir, GATE_FILE), keys: Object.keys(picked) }) } catch { /* 迁移失败保留种子 */ }
  }
  const readProjectConfig = (cwd, create = true) => {
    let gateDir, created = false
    let error = ''
    if (create) {
      ({ gateDir, created, error } = ensureProjectConfig(cwd))
    } else {
      // 只读取：提示词组装等热路径不得在这里初始化项目或复制文件（2026-12-23：0.4 下）
      if (!cwd) return { raw: {}, gateDir: null, created: false, error: 'no-cwd', changed: false }
      gateDir = findGateDir(cwd)
      if (!gateDir) return { raw: {}, gateDir: null, created: false, error: 'not-initialized', changed: false }
    }
    if (created && gateDir) migrated(gateDir)
    if (!gateDir) return { raw: {}, gateDir: null, created: false, error, changed: false }
    const file = join(gateDir, GATE_FILE)
    let m = 0
    try { m = statSync(file).mtimeMs } catch { m = -1 }
    const hit = G0.cache.get(gateDir)
    if (hit && hit.mtime === m) return { ...hit, created, changed: false }
    let raw = hit?.raw ?? {}
    let err = error
    if (m >= 0) {
      try { raw = JSON.parse(readFileSync(file, 'utf8')); if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {} }
      catch (e) { err ||= `parse-failed: ${String(e?.message ?? e)}`; raw = hit?.raw ?? {} }
    }
    const entry = { raw, gateDir, created, error: err, mtime: m }
    G0.cache.set(gateDir, entry)
    // 配置文件变了（或首次读到）：预热它引用的预设模块。预热是异步的，完成前 loadPreset 返回 null（这一两次判定无预设），完成后自动生效。
    const wantedPreset = typeof raw?.preset === 'string' ? raw.preset : ''
    const warmedFor = (globalThis.__canalGatesWarmed ??= new Map())
    if (wantedPreset && wantedPreset !== 'none' && warmedFor.get(gateDir) !== `${wantedPreset}@${m}`) {
      warmedFor.set(gateDir, `${wantedPreset}@${m}`)
      void warmPreset(dirname(gateDir), wantedPreset)
    }
    return { ...entry, changed: true }
  }
  const projectPathOf = (cwd) => { const g = findGateDir(cwd || ''); return g ? join(g, GATE_FILE) : null }
  // 待发的审计事件：live() 可能在 audit 定义之前被调用，先攒着，audit 就绪后再落盘
  const pendingAudit = []
  const live = (cwd, create = true) => {
    const proj = readProjectConfig(cwd, create)
    const key = proj.gateDir ?? '\0none'
    // 预设是异步预热的：配置里引用了预设但模块还没进缓存时，derive 会得到「无预设」；
    // 预热完成那一刻必须重算，所以把「预设是否已就绪」也算进缓存键。
    const wanted = typeof proj.raw?.preset === 'string' ? proj.raw.preset : 'none'
    const presetReady = wanted === 'none' || (proj.gateDir && presetModuleCache.has(`file://${join(proj.gateDir, 'presets', wanted, 'preset.mjs')}`))
    // 标志文件（requiresMarker）也要进缓存键：补上/删掉标志文件 = 该不该用这个预设变了，必须重算
    let markerStamp = ''
    if (wanted !== 'none' && proj.gateDir) {
      const preset = loadPreset(dirname(proj.gateDir), wanted)
      if (preset?.requiresMarker) {
        try { markerStamp = String(statSync(join(dirname(proj.gateDir), preset.requiresMarker)).mtimeMs) } catch { markerStamp = 'absent' }
      }
    }
    const presetKey = `${wanted}:${presetReady ? 1 : 0}:${markerStamp}`
    // pstack 通用层的开关也进缓存键：.agents/skills/pstack/SKILL.md 装上/删掉、go.mod 加上/删掉，通用层和回合门禁开不开就变了，必须重算
    const projRoot = proj.gateDir ? dirname(proj.gateDir) : ''
    const stamp = (p) => { try { return String(statSync(p).mtimeMs) } catch { return 'absent' } }
    const pstackKey = projRoot ? `${stamp(join(projRoot, PSTACK_MARKER))}:${stamp(join(projRoot, 'go.mod'))}` : ''
    // 不能用瞬态 proj.changed 当唯一信号：面板保存后会立刻 reload 一次 GET，GET 里的 readProjectConfig 已经消费了
    // 「这次读取发现文件变了」（changed=true）；随后 gates_test / pre-execute 再进 live() 时 changed=false，
    // 只看 changed 会继续用旧 lastState（2026-12-23 线上：disableRules 后面板计数已变 4，gates_test 仍命中 no-test-files）。
    // 所以把文件 mtime 也存进 lastRaw 比较，确保「保存 → reload → 下一次判定」一定重新 derive。
    if (proj.changed || lastRaw?.mtime !== proj.mtime || lastState === undefined || lastRaw?.key !== key || lastRaw?.presetKey !== presetKey || lastRaw?.pstackKey !== pstackKey) {
      if (proj.changed && lastRaw && proj.error) pendingAudit.push({ ev: 'config-read-error', file: join(proj.gateDir, GATE_FILE), msg: proj.error })
      if (proj.created) pendingAudit.push({ ev: 'config-init', file: join(proj.gateDir, GATE_FILE) })
      lastRaw = { key, presetKey, pstackKey, mtime: proj.mtime, raw: proj.raw, gateDir: proj.gateDir, error: proj.error }
      lastState = derive(proj.raw, proj.gateDir ? dirname(proj.gateDir) : '')
      G0.logging = lastState.logging
    }
    return { ...lastState, gateDir: lastRaw.gateDir, gateFile: lastRaw.gateDir ? join(lastRaw.gateDir, GATE_FILE) : null, project: lastRaw.gateDir ? dirname(lastRaw.gateDir) : '', configError: lastRaw.error }
  }
  const log = ctx.logger ? ctx.logger('canal-gates') : console
  const say = (lvl, msg) => { try { log[lvl]?.(msg) } catch { /* ignore */ } }
  // CANAL_GATES_DEBUG=1 时逐规则打印判定过程（排配置用）
  const debug = process.env.CANAL_GATES_DEBUG ? (msg) => say('info', `[canal-gates:debug] ${msg}`) : () => {}
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')

  // 审计日志：单条参数截断到 4KB（apply_patch 的参数可达几十 KB）；超过 256KB 轮转为 .1 保留上一代，不覆盖历史
  const logFile = join(dshHome, 'canal-gates.log')
  const cap = (v) => { const s = JSON.stringify(v) ?? ''; return s.length > 4096 ? s.slice(0, 4096) + '…[truncated]' : v }
  /**
   * 稳定违规码 + 结构化 verdict（mstar：lease.dispatch.worktree-mismatch 这种稳定码 + 持久化账本行）。
   * 每条审计都带同一套 v 字段，审计/统计/回放共用一份；原有 ev 等字段原样保留（向后兼容）。
   *   v.code      稳定违规码：<kind>.<ruleId>，如 deny.orm-readonly、warn.w-no-console、inv.inv-tmpl-exists、steer.turn-gate
   *   v.decision  deny | ask | warn | steer | invariant | fs-intent-deny | fs-intent-ask-as-deny | no-baseline | error
   *   v.ruleId    规则 id（不变式/回合门禁也归一到这里）
   *   v.tool      工具名（无工具的事件为 undefined）
   *   v.mode      判定层：tool（tools/pre-execute）| fs（fs/*-intent）| eof（回合末）| turn（回合门禁）
   *   v.cwd      项目目录
   */
  const verdictOf = (o) => {
    const ev = String(o.ev ?? '')
    const fsLayer = ev.startsWith('fs-intent-')
    const decision = fsLayer ? ev.slice('fs-intent-'.length) : ev
    const kind = fsLayer ? 'fs' : ev === 'invariant' ? 'inv' : ev === 'steer' ? 'steer' : ev === 'no-baseline' ? 'nobase' : ev
    const ruleId = o.rule ?? o.id ?? (ev === 'invariant' ? (o.broken ?? []).map((b) => b.id).join('+') : ev === 'steer' ? 'turn-gate' : undefined)
    const mode = fsLayer ? 'fs' : ev === 'invariant' ? 'eof' : ev === 'steer' ? 'turn' : o.tool !== undefined ? 'tool' : undefined
    return { code: ruleId ? `${kind}.${ruleId}` : kind, decision, ruleId, tool: o.tool, mode, cwd: o.cwd }
  }
  const audit = (o) => {
    if (G0.logging === false) return
    try {
      const line = JSON.stringify({ t: Date.now(), ...o, v: verdictOf(o), ...(o.a !== undefined ? { a: cap(o.a) } : {}) }) + '\n'
      if (existsSync(logFile) && statSync(logFile).size > 262144) renameSync(logFile, `${logFile}.1`)
      appendFileSync(logFile, line)
    } catch { /* 审计失败不影响主流程 */ }
  }
  // live() 在 audit 就绪前攒下的事件现在落盘
  for (const o of pendingAudit.splice(0)) audit(o)
  /** 预设包里有多少条规则（给 /gates preset add 的回显用；解析不了就返回 ?） */
  const listRulesCount = (dir) => { try { const m = requirePreset(join(dir, 'preset.mjs')); return m?.rules?.length ?? '?' } catch { return '?' } }
  /** 删/改规则后清掉它的 warn 提醒（规则没了/变了，旧提醒作废） */
  const clearWarnsOf = (ruleId) => { for (const [k, list] of (G.warns ?? new Map())) { const kept = list.filter((w) => w.rule !== ruleId); kept.length ? G.warns.set(k, kept) : G.warns.delete(k) } }
  const stats = { allow: 0, deny: 0, ask: 0, steer: 0, invariant: 0, byRule: {} }
  const bump = (ruleId, kind) => { stats[kind] = (stats[kind] || 0) + 1; if (ruleId) stats.byRule[ruleId] = (stats.byRule[ruleId] || 0) + 1 }

  // 跨插件重载保留的状态（同一 DSH 进程内 globalThis 不变）：
  //   stateOf — 每个 agent 的调用/改动/验证记录（配置热重载不再清掉"已 read"等记录）
  //   muted   — 用 /gates off 静音的规则 id（'all' = 全部，'turn-gate' = 只静音回合门禁），重启后从状态文件恢复
  const G = (globalThis.__canalGates ??= { stateOf: new WeakMap(), muted: new Set(), loaded: false })
  const stateOf = G.stateOf
  const stateFile = join(dshHome, 'canal-gates.state.json')
  if (!G.loaded) {
    G.loaded = true
    try { if (existsSync(stateFile)) { const m = JSON.parse(readFileSync(stateFile, 'utf8')).muted; if (Array.isArray(m)) G.muted = new Set(m) } } catch { /* 状态文件坏了就当没静音 */ }
  }
  const saveMuted = () => { try { writeFileSync(stateFile, JSON.stringify({ muted: [...G.muted] }, null, 2) + '\n') } catch { /* ignore */ } }
  const freshTurn = () => ({ turn: -1, calls: [], modifiedPaths: [], verifiedAfter: false, steers: 0, baseline: null, firstEditAt: null })
  const stateFor = (agent) => {
    if (!agent) return null
    let s = stateOf.get(agent)
    if (!s) { s = freshTurn(); s.all = []; s.cwds = new Set(); stateOf.set(agent, s) }
    if (s.baseline === undefined) s.baseline = null   // 热重载前建的旧状态对象补字段
    if (s.firstEditAt === undefined) s.firstEditAt = null
    return s
  }

  // 每个会话最近一条"人写的"提示词：组装系统提示时按它匹配预设声明的能力（preset.pstack.rules）。
  // 来源：agent/inbox/inserted（用户提交时）与 agent/pre-step（进入每步的消息）。只认 source.kind === 'user' 的消息；
  // 自己的续步（[canal-gates] 开头）和别的来源的注入不算提示词，不会把匹配带偏。
  const prompts = (G.prompts ??= { bySession: new WeakMap(), byId: new Map() })
  const textOf = (message) => {
    const c = message?.content
    if (typeof c === 'string') return c
    if (!Array.isArray(c)) return ''
    return c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
  }
  const rememberPrompt = (agent, message) => {
    const text = textOf(message).trim()
    if (!text || text.startsWith('[canal-gates]')) return
    const kind = message?.source?.kind
    if (kind !== 'user') return
    const session = agent?.session
    if (!session) return
    prompts.bySession.set(session, text)
    const id = session?.header?.id
    if (id) { prompts.byId.set(String(id), text); if (prompts.byId.size > 100) prompts.byId.delete(prompts.byId.keys().next().value) }
    const s = stateFor(agent); if (s) s.prompt = text
  }
  const promptFor = (session) => (session && (prompts.bySession.get(session) ?? prompts.byId.get(String(session?.header?.id ?? '')))) || ''
  ctx.effect(() => ctx.on('agent/inbox/inserted', ({ agent, message } = {}) => {
    try { rememberPrompt(agent, message) } catch { /* ignore */ }
    // 新项目的 .gate / pstack 在用户消息进入时准备好，保证本回合第一步就能注入约束；
    // 不放在 systemPrompt 回调里做（那是每步组装都会跑的热路径，且不应有写盘副作用）。
    try { const cwd = agentCwd(agent); if (cwd) ensureProjectConfig(cwd) } catch { /* ignore */ }
  }), 'canal-gates: inbox/inserted')
  ctx.effect(() => ctx.on('agent/pre-step', (payload = {}, next) => {
    try { for (const m of payload.messages ?? []) rememberPrompt(payload.agent, m) } catch { /* ignore */ }
    return typeof next === 'function' ? next() : undefined
  }), 'canal-gates: pre-step')

  // 回合末不变式用的只读 shell：在会话工作目录执行，超时 15s，只收集 stdout（有输出=违反）；自身异常按"无输出"处理
  const runShell = (cwd, command) => new Promise((resolve) => {
    try {
      execFile('/bin/sh', ['-c', command], { cwd: cwd || undefined, timeout: 15000, maxBuffer: 1 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
        (_err, stdout) => resolve(String(stdout ?? '').split('\n').map((l) => l.trimEnd()).filter(Boolean)))
    } catch { resolve([]) }
  })
  /** 本会话 cwd 下生效的不变量（未静音、cwdPattern 命中） */
  const activeInvariants = (cwd) => {
    const st = live(cwd)
    if (st.enabled === false) return []
    return st.invariants.filter((inv) => {
      if (G.muted.has(inv.id)) return false
      if (inv.cwdPattern === undefined) return true
      const r = compile(inv.cwdPattern, audit, st.project)
      return r === null ? true : r === undefined ? false : Boolean(cwd && r.test(cwd))
    })
  }
  /** 本会话 cwd 下生效的回合约定（未静音、cwdPattern 命中） */
  const activeTurnChecks = (cwd, create = true) => {
    const state = live(cwd, create)
    const all = state.turnChecks
    if (state.enabled === false || G.muted.has('all') || G.muted.has('turn-checks')) return []
    const project = state.project
    return all.filter((it) => {
      if (G.muted.has(it.id)) return false
      if (it.cwdPattern === undefined || it.cwdPattern === '') return true
      const r = compile(it.cwdPattern, audit, project)
      return r === null ? true : r === undefined ? false : Boolean(cwd && r.test(cwd))
    })
  }
  const isCodeModification = (name, args, tg) => {
    const isBashWrite = name === 'bash' && bashWritePaths(String(args?.command ?? '')).length > 0
    if (!isBashWrite && !(tg.modifyTools || ['write', 'edit', 'apply_patch']).includes(name)) return false
    const mp = compile(tg.modifyPathPattern, audit)
    const paths = pathCandidates(name, args)
    if (!paths.length) return false
    return (mp === null || mp === undefined) ? true : paths.some((p) => mp.test(p))
  }
  /** 门禁自保护判定：返回拒绝原因或 null */
  const selfProtectReason = (toolName, args, st) => {
    if (!st.protectGates) return null
    const isStatePath = (p) => /(?:^|\/)\.dsh\/canal-gates\.state\.json$/.test(p) || p.endsWith('/canal-gates.state.json')
    const isProfilePatch = (p) => /(?:^|\/)\.dsh\/profiles\/[^/]+\/cordis\.patch\.yml$/.test(p)
    if (toolName === 'write' || toolName === 'edit' || toolName === 'apply_patch') {
      const paths = pathCandidates(toolName, args)
      if (paths.some(isStatePath)) return '静音状态文件只能由用户在输入框用 /gates 修改，agent 不得改写门禁静音状态'
      if (paths.some(isProfilePatch)) {
        if (toolName === 'write') return '禁止整文件覆盖 profile cordis.patch.yml（会静默抹掉门禁配置块）；请在门禁面板修改，或用局部 edit'
        if (/(?:disableRules|preset\s*:\s*['"]?none\b)/.test(addedText(toolName, args))) return '门禁自保护：禁止通过修改 cordis.patch.yml 新增 disableRules 或 preset: none 关闭门禁；临时静音请用户输入 /gates off'
      }
    }
    if (toolName === 'bash') {
      // 按命令段拆分判定，防止“cat 读一下状态文件; cp 别的文件”这类无关命令被误伤
      const segments = String(args?.command ?? '').split(/\|\||&&|[;|\n]/)
      for (const seg of segments) {
        const writes = bashWritePaths(seg)
        if (seg.includes('canal-gates.state.json') && (writes.length > 0 || /\b(rm|mv|cp|truncate)\b/.test(seg))) return '禁止用 bash 改写或删除门禁静音状态文件'
        if (seg.includes('cordis.patch.yml') && writes.some((p) => p.includes('cordis.patch.yml')) && /(disableRules|preset:\s*none|disabled:\s*true)/.test(seg)) return '禁止用 bash 篡改 cordis.patch.yml 来关闭门禁'
      }
    }
    return null
  }
  const turnToolMatcher = (it) => clean({ tools: it.tools, commandPattern: it.commandPattern, pathPattern: it.pathPattern, argsPattern: it.argsPattern })
  const turnToolDone = (it, calls, endExclusive, project = '') => {
    const m = turnToolMatcher(it)
    if (!hasConditions(m)) return true
    const pool = endExclusive === undefined ? calls : calls.slice(0, endExclusive)
    return pool.some((c) => matcherHits(m, c.name, c.args, c.cwd, audit, project) === true)
  }
  const describeToolCond = (it) => {
    const parts = []
    if (Array.isArray(it.tools) && it.tools.length) parts.push(`工具 ${it.tools.join('/')}`)
    if (it.commandPattern) parts.push(`命令 /${it.commandPattern}/`)
    if (it.pathPattern) parts.push(`路径 /${it.pathPattern}/`)
    if (it.argsPattern) parts.push(`参数 /${it.argsPattern}/`)
    return parts.join(' 且 ') || '匹配的调用'
  }
  /** 回合开始注入给模型的约定清单（动态上下文，配置更新即生效） */
  const turnContractText = (st, assembly, create = true) => {
    const cwd = assembly?.session?.header?.cwd || ''
    const items = activeTurnChecks(cwd, create)
    if (!items.length) return ''
    return [
      '### 回合约定（本回合开始前阅读：先完成前置监测与约束，再执行修改；回合结束逐项验收，未完成不许结束）',
      ...items.map((it, i) => {
        let how
        if (it.kind === 'tool') how = it.beforeEdit
          ? `改代码前必须先成功完成 ${describeToolCond(it)}（未做会被执行前拦截）`
          : `本回合内必须成功完成 ${describeToolCond(it)}（回合末核对工具记录）`
        else if (it.kind === 'command') how = `回合末执行 \`${it.run}\`；${it.pattern ? `输出须匹配正则 /${it.pattern}/` : 'stdout 必须有非空输出'}`
        else how = it.evidencePattern ? `语言约束（有判据）：本轮回复须包含匹配 /${it.evidencePattern}/ 的履约说明` : '语言约束（提示注入型，无机械判据）：请自觉遵守并在回复中说明'
        return `${i + 1}. \`${it.id}\`：${it.instruction} —— ${how}`
      }),
    ].join('\n')
  }
  /** 回合开始时的输出基线：回合末只算新增的行，仓库里本来就有的旧问题不会每回合都拦 */
  const snapshot = async (list, cwd) => {
    const out = new Map()
    await Promise.all(list.filter((inv) => !inv.reviewer).map(async (inv) => { out.set(inv.id, await runShell(cwd, inv.run)) }))
    return out
  }
  /**
   * 回合末核对：改了又删/还原的文件不再算改动（探针写进仓库又删掉，不该逼人跑验证）。
   * 只对 git 工作树内的路径核对；树外路径或非 git 目录保持原记录（fail-closed）。
   */
  const stillModified = async (paths, cwd) => {
    const uniq = [...new Set(paths)]
    if (!uniq.length || !cwd) return uniq
    const top = (await runShell(cwd, 'git rev-parse --show-toplevel 2>/dev/null'))[0]
    if (!top) return uniq
    const abs = (p) => (p.startsWith('/') ? p : join(cwd, p))
    // 符号链接归一化（macOS 的 /var → /private/var、/tmp → /private/tmp）：git 返回真实路径，工具参数可能是链接路径
    const real = (p) => { try { return realpathSync(p) } catch { try { return join(realpathSync(dirname(p)), basename(p)) } catch { return p } } }
    const topReal = real(top)
    const inside = uniq.filter((p) => { const a = real(abs(p)); return a === topReal || a.startsWith(topReal + '/') })
    const kept = uniq.filter((p) => !inside.includes(p))
    for (const p of inside) {
      const q = abs(p).replace(/'/g, "'\\''")
      if ((await runShell(cwd, `git status --porcelain -- '${q}'`)).length) kept.push(p)
    }
    return kept
  }

  // 1) 记录成功的工具调用（供前置条件与回合门禁使用）
  ctx.effect(() => ctx.on('tools/result', (exec, result) => {
    try {
      const s = stateFor(exec?.agent)
      if (!s) return
      const name = String(exec?.name ?? exec?.tool ?? '')
      const ok = name === 'bash' ? bashSucceeded(result) : !(result && (result.isError === true || result.error))
      if (!ok) {
        if (name === 'bash' && isCodeModification('bash', argsOf(exec), live(agentCwd(exec.agent)).tg)) s.verifiedAfter = false   // 验证类 bash 失败也重置已验证标记
        return
      }
      const args = argsOf(exec)
      const cwd = agentCwd(exec.agent)
      const { tg } = live(cwd)
      if (cwd) s.cwds.add(cwd)
      s.calls.push({ name, args, cwd })
      s.all.push({ name, args, cwd })
      if (isCodeModification(name, args, tg)) {
        if (s.firstEditAt === null || s.firstEditAt === undefined) s.firstEditAt = s.calls.length - 1
        if (tg.enabled) {
          s.modifiedPaths.push(...pathCandidates(name, args)); s.verifiedAfter = false
        }
      }
      if (tg.enabled && name === 'bash') {
        if (isVerificationCommand(String(args?.command ?? ''), cmdCompile(tg.verifyPattern, audit))) s.verifiedAfter = true
      }
    } catch (err) { audit({ ev: 'error', where: 'tools/result', msg: String(err?.message ?? err) }) }
  }), 'canal-gates: tools/result')

  // 2) 工具门禁
  /**
   * 一次「要写这些路径」的纯判定，返回 { kind: 'deny'|'ask', reason } 或 null（放行）。
   * tools/pre-execute（工具层）和 fs/write-intent / fs/edit-intent（FileSystem 层）共用它：
   * 同一套规则、同一份理由，只换入口。FileSystem 层是兜底——模型换个工具（run_code、MCP 文件工具…）
   * 不经过 write/edit 也会在这里被同一条规则拦下。
   */
  /** deleteMode：fs/delete-intent 用。只让显式针对删除的规则命中（argsPattern 认 Delete File），跳过纯 pathPattern 规则——
   *  路径规则管的是「写进去什么」，不是「删掉」；否则 no-test-files 会把「删掉 _test.go」这个修复动作也拦住。 */
  const decideWrite = (toolName, args, cwd, exec, deleteMode = false) => {
    const s = stateFor(exec?.agent)
    const st = live(cwd)
    const { rules } = st
    const project = st.project
    if (st.enabled === false || G.muted.has('all')) return null
    const spReason = selfProtectReason(toolName, args, st)
    if (spReason) {
      bump('gates-self-protect', 'deny')
      audit({ ev: 'deny', rule: 'gates-self-protect', tool: toolName, cwd, a: args })
      return { kind: 'deny', reason: `[canal-gates:gates-self-protect] ${spReason}` }
    }
    for (const rule of rules) {
      if (G.muted.has(rule.id)) continue
      // 删除模式：纯路径规则不管删除（修复逃生）；只让 argsPattern 认 Delete File 的规则命中
      if (deleteMode && !((rule.argsPattern && /Delete/i.test(rule.argsPattern)) || rule.applyToDelete)) continue
      // requiresSamePath：只对磁盘上已存在的目标文件要求先读；新建文件不存在没法先读，纯命令无文件目标也不适用
      let currentPaths = []
      if (rule.requiresSamePath) {
        currentPaths = absolutePathCandidates(toolName, args, cwd).filter((p) => existsSync(p))
        if (currentPaths.length === 0) continue
      }
      const hits = matcherHits(rule, toolName, args, cwd, audit, project)
      debug(`${toolName} cwd=${cwd || '(未知)'} rule=${rule.id} hits=${hits}`)
      if (hits === undefined) { say('warn', `[canal-gates] 规则 ${rule.id} 含非法正则，已跳过`); continue }
      if (!hits) continue
      if (hasConditions(rule.requires)) {
        const pool = rule.requiresScope === 'agent' ? (s?.all ?? []) : (s?.calls ?? [])
        const satisfied = pool.some((c) => {
          if (c.name === 'bash' && rule.requires.commandPattern && hasShellChainBreak(String(c.args?.command ?? ''))) return false
          const r = matcherHits(rule.requires, c.name, c.args, c.cwd, audit, project)
          if (r !== true) return false
          if (!rule.requiresSamePath) return true
          const previousPaths = absolutePathCandidates(c.name, c.args, c.cwd)
          return currentPaths.some((p) => previousPaths.includes(p))
        })
        debug(`rule=${rule.id} requires satisfied=${satisfied} (pool=${pool.length}, scope=${rule.requiresScope})`)
        if (satisfied) continue
      } else if (rule.requires) {
        debug(`rule=${rule.id} requires 为空条件，按无条件处理`)
      }
      const action = normalizeAction(rule.action)
      bump(rule.id, action)
      audit({ ev: action, rule: rule.id, tool: toolName, cwd, a: args })
      if (action === 'warn') {
        // 只记录 + 提示，不拦：用于灰度观察新规则再收紧。提示走下一轮系统提示（pre-execute 没有「放行但传话」的通道）
        // 记录按项目（cwd）存：系统提示组装时拿不到 agent，但拿得到 cwd；同项目的会话看到同一份
        const key = cwd || ''
        const list = (G.warns ??= new Map()).get(key) ?? []
        list.push({ rule: rule.id, tool: toolName, reason: rule.reason, at: Date.now() })
        if (list.length > 20) list.shift()
        G.warns.set(key, list)
        return null
      }
      return action === 'ask'
        ? { kind: 'ask', reason: `[canal-gates:${rule.id}] ${rule.reason}` }
        : { kind: 'deny', reason: `[canal-gates:${rule.id}] ${rule.reason}` }
    }
    return null
  }

  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const toolName = String(exec?.name ?? exec?.tool ?? '')
      const args = argsOf(exec)
      const s = stateFor(exec?.agent)
      const cwd = agentCwd(exec?.agent) || (s?.cwds && [...s.cwds].pop()) || ''
      const st = live(cwd)
      const { invariants, tg, failOpen } = st
      const project = st.project
      if (st.enabled === false || G.muted.has('all')) { stats.allow++; return next() }
      // 回合内第一次工具调用（任何改动之前）：把不变式的当前输出记为基线，回合末只算新增的行
      // 基线采集只看「有没有活跃的不变式」，与回合门禁开关无关（两者是独立机制；绑在一起会让无预设项目的自定义不变式永远不检查）
      if (invariants.length && s && s.baseline === null && s.modifiedPaths.length === 0) {
        s.baseline = snapshot(activeInvariants(cwd).filter((inv) => inv.compare !== 'absolute'), cwd)
        await s.baseline
      }
      // 规则判定（与 FileSystem 层守卫共用同一份 decideWrite）
      const decision = decideWrite(toolName, args, cwd, exec)
      if (decision) return decision
      // 回合约定的改前硬约束：要求“先做好监测再改代码”的工具项未完成前，禁止任何代码修改
      // beforeEdit 只管「改代码」：bash 写入（重定向/sed/tee）必须明确命中 modifyPathPattern 才算改代码——
      // 没有预设/没配 modifyPathPattern 时，bash 写 .json/.txt 等非代码文件不该被前置监测拦住（2026-12-22 线上：echo > monitor.json 被误拦，而它正是要读的监测文件）
      const beforeEditApplies = toolName === 'bash'
        ? (compile(tg.modifyPathPattern, audit) != null && isCodeModification(toolName, args, tg))
        : isCodeModification(toolName, args, tg)
      if (s && beforeEditApplies) {
        const pending = activeTurnChecks(cwd).filter((it) => it.kind === 'tool' && it.beforeEdit !== false && !turnToolDone(it, s.calls, undefined, project))
        if (pending.length) {
          for (const it of pending) bump(it.id, 'deny')
          audit({ ev: 'turn-check-pre-edit', cwd, ids: pending.map((it) => it.id) })
          const first = pending[0]
          return { kind: 'deny', reason: `[canal-gates:${first.id}] 回合开始约定的前置监测未完成：${first.instruction}（请先成功执行 ${describeToolCond(first)}，再改代码）` }
        }
      }
      stats.allow++
      return next()
    } catch (err) {
      audit({ ev: 'error', where: 'tools/pre-execute', msg: String(err?.message ?? err) })
      if (failOpen) return next()
      throw err
    }
  }), 'canal-gates: tools/pre-execute')

  // 2b) FileSystem 层守卫：不管哪个工具发起写（write/edit/apply_patch、run_code、MCP 文件工具…），
  //     落到 FileSystem 的 writeText/editText 都会经过 fs/write-intent / fs/edit-intent（单槽 waterfall）。
  //     这里把 target.displayPath 当成一次 write/edit 喂给同一个 decideWrite：同一套规则、同一份理由。
  //     prepend：排在 DSH 自带的 dsh-fs-policy 之前判定；否决 = 抛错（这是 fs/*-intent 的拒绝通道）。
  //     只认 deny：ask 在 FileSystem 层没有审批入口，按 deny 处理（宁可拦住，交给人用 /gates 处理）。
  const fsGuard = (kind) => (target, actor, next) => {
    try {
      const displayPath = String(target?.displayPath ?? '')
      if (!displayPath) return next()
      const exec = actor && typeof actor === 'object' ? actor : {}
      const cwd = agentCwd(exec.agent) || agentCwd(exec) || ''
      if (!cwd) return next()   // 拿不到会话目录就不知道该用哪个项目的规则：不猜，放行给下游
      if (live(cwd).enabled === false || G.muted.has('all')) return next()
      // 删除映射成 apply_patch 的 Delete File：只拦删除的规则（tmpl-keep-patch 的 argsPattern）在非工具通道（run_code 里的 unlink）也命中
      const toolName = kind === 'delete' ? 'apply_patch' : kind === 'edit' ? 'edit' : 'write'
      const args = kind === 'delete' ? { input: `*** Begin Patch\n*** Delete File: ${displayPath}\n*** End Patch` } : kind === 'edit' ? { file_path: displayPath, old_string: '', new_string: '' } : { file_path: displayPath, content: '' }
      const decision = decideWrite(toolName, args, cwd, exec, kind === 'delete')
      if (!decision) return next()
      if (decision.kind === 'ask') {
        audit({ ev: 'fs-intent-ask-as-deny', cwd, path: displayPath, reason: decision.reason })
      }
      audit({ ev: 'fs-intent-deny', cwd, path: displayPath, reason: decision.reason })
      const err = new Error(decision.reason)
      err.canalGates = { kind: decision.kind, path: displayPath, layer: 'fs-intent' }
      throw err
    } catch (err) {
      if (err?.canalGates) throw err
      // 守卫自身出错：沿用 failOpen 语义（默认放行并记审计），不因为门禁 bug 把用户的写入全堵死
      audit({ ev: 'error', where: `fs/${kind}-intent`, msg: String(err?.message ?? err) })
      if (live('').failOpen === false) throw err
      return next()
    }
  }
  ctx.effect(() => ctx.on('fs/write-intent', fsGuard('write'), { prepend: true }), 'canal-gates: fs/write-intent')
  ctx.effect(() => ctx.on('fs/edit-intent', fsGuard('edit'), { prepend: true }), 'canal-gates: fs/edit-intent')
  ctx.effect(() => ctx.on('fs/delete-intent', fsGuard('delete'), { prepend: true }), 'canal-gates: fs/delete-intent')

  /**
   * 回合末不变式的「另一个大模型审查」：把本轮写入/修改的文件内容连同约束 reason 送给指定的另一个模型，
   * 由它判定是否违规（独立 reviewer，不是让写代码的同一个模型自查）。
   * 返回 { violation, findings }；调用失败时记审计并返回 null（fail-open，不因审查模型故障卡死回合）。
   */
  const reviewInvariantWithModel = async (inv, s, cwd) => {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm
    if (!llm || typeof llm.stream !== 'function') { audit({ ev: 'error', where: 'invariant-review', id: inv.id, msg: 'llm service unavailable' }); return null }
    const dumps = []
    for (const p of [...new Set(s.modifiedPaths)].slice(-20)) {
      const abs = p.startsWith('/') ? p : join(cwd, p)
      try { dumps.push(`--- ${p} ---\n${readFileSync(abs, 'utf8').slice(0, 12000)}`) } catch (err) { dumps.push(`--- ${p} ---\n(无法读取: ${String(err?.message ?? err)})`) }
    }
    const sys = [
      '你是独立的代码审查模型（回合末门禁审查员），不是写代码的那个模型。按给定约束检查本轮写入/修改的代码内容是否违规。',
      '只输出一个 JSON 对象：{"violation": boolean, "findings": "简短中文说明：违规指出文件与具体内容；不违规写 none"}。不要输出其它文字。',
    ].join('\n')
    const user = `约束（违反判据）：\n${inv.reason}\n${inv.reviewer.prompt ? `\n补充审查要求：\n${inv.reviewer.prompt}\n` : ''}\n本轮写入/修改的文件内容：\n${dumps.length ? dumps.join('\n\n') : '(本轮没有记录到可读的文件写入)'}`
    try {
      let text = ''
      let finish
      for await (const ch of llm.stream({ provider: inv.reviewer.provider, model: inv.reviewer.model, system: sys, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }] })) {
        if (ch?.type === 'text-delta' && typeof ch.text === 'string') text += ch.text
        else if (ch?.type === 'finish') finish = ch.reason
      }
      if (finish && finish.kind !== 'stop') throw new Error(`reviewer finished with ${finish.kind}${finish.failure?.message ? ': ' + finish.failure.message : ''}`)
      const match = /\{[\s\S]*\}/.exec(text)
      const verdict = JSON.parse(match ? match[0] : text)
      if (!verdict || typeof verdict.violation !== 'boolean') throw new Error('reviewer returned no boolean violation')
      return { violation: verdict.violation, findings: String(verdict.findings ?? '').slice(0, 500) }
    } catch (err) {
      audit({ ev: 'error', where: 'invariant-review', id: inv.id, msg: String(err?.message ?? err) })
      return null
    }
  }

  // 3) 回合门禁 + 回合约定：未验证/未按回合约定完成 → 续步不许停（共用 maxSteersPerTurn 防死循环）
  const clearTurnState = (s) => { s.calls = []; s.modifiedPaths = []; s.verifiedAfter = false; s.steers = 0; s.baseline = null; s.firstEditAt = null }
  ctx.effect(() => ctx.on('agent/turn-stopping', async (payload) => {
    try {
      const agent = payload?.agent
      const s = stateFor(agent)
      if (!s) return
      const cwd = agentCwd(agent) || [...s.cwds].pop() || ''
      const { tg, invariants, enabled: gatesEnabled } = live(cwd)
      const gateOn = Boolean(tg.enabled) && !G.muted.has('turn-gate')
      const checks = activeTurnChecks(cwd)
      // 不变式是独立机制：回合门禁关、没有回合约定，但项目写了不变式时仍要检查
      const hasInvariants = invariants.some((inv) => !G.muted.has(inv.id))
      const contractOn = Boolean(live(cwd).promptContract) && Boolean(s.prompt || promptFor(agent?.session))
      if (gatesEnabled === false || G.muted.has('all') || (!gateOn && !checks.length && !hasInvariants && !contractOn)) { clearTurnState(s); return }
      // 第一次看到本 agent 的回合边界：只记编号；之后编号变化=新回合开始，重置续步计数
      if (s.turn < 0) s.turn = payload.turn
      else if (s.turn !== payload.turn) { s.turn = payload.turn; s.steers = 0 }
      const maxSteers = Number(tg.maxSteersPerTurn ?? 2)
      if (gateOn) {
        // 按仓库真实状态核对记录过的改动：写了又删/还原的不算
        s.modifiedPaths = await stillModified(s.modifiedPaths, cwd)
        const unverified = s.modifiedPaths.length > 0 && !s.verifiedAfter
        if (unverified && s.steers < maxSteers) {
          s.steers++; stats.steer++
          audit({ ev: 'steer', turn: payload.turn, n: s.steers, paths: s.modifiedPaths.slice(-5) })
          const enabledTasks = tg.tasks.filter((t) => t.enabled !== false)
          const sendTasks = enabledTasks.length ? enabledTasks : [{ instruction: '本轮改了代码但没有验证，请先完成真实验证再结束（当前续步任务均被停用）。' }]
          agent.steer({
            id: randomUUID(), role: 'user',
            content: [{ type: 'text', text: `[canal-gates] 请按顺序完成以下续步任务：\n${sendTasks.map((task, i) => `${i + 1}. ${task.instruction}`).join('\n')}\n（本轮改动：${s.modifiedPaths.slice(-3).join('、')}${s.modifiedPaths.length > 3 ? ' 等' : ''}；第 ${s.steers}/${maxSteers} 次提醒）` }],
            source: { kind: 'canal-gates' },
          })
          return
        }
      }
        // 回合末不变式：对仓库真实状态做只读检查（不依赖工具参数，bash 的 sed/mv/git checkout 也逃不掉）
        // 独立于回合门禁开关：项目写了不变式，即使回合门禁关也检查
        if ((s.modifiedPaths.length > 0 || s.calls.length > 0) && invariants.length) {
          const project = live(cwd).project
          const list = activeInvariants(cwd).filter((inv) => {
            if (inv.when === undefined) return true
            const r = compile(inv.when, audit, project)
            return r === null ? true : Boolean(r) && s.modifiedPaths.some((p) => r.test(p))
          }).filter((inv) => {
            if (inv.onlyIfCommand === undefined) return true
            const r = compile(inv.onlyIfCommand, audit)
            return Boolean(r) && s.calls.some((c) => c.name === 'bash' && r.test(String(c.args?.command ?? '')))
          })
          if (list.length) {
            const base = (await s.baseline) ?? new Map()
            const broken = []
            for (const inv of list) {
              if (inv.reviewer?.provider && inv.reviewer?.model) {
                const verdict = await reviewInvariantWithModel(inv, s, cwd)
                if (verdict?.violation) broken.push({ inv, first: verdict.findings || '审查模型判定违反约束', n: 1 })
                continue
              }
              const now = await runShell(cwd, inv.run)
              if (inv.compare !== 'absolute' && !base.has(inv.id)) { audit({ ev: 'no-baseline', id: inv.id, cwd }); continue }
              const prev = new Set(base.get(inv.id) ?? [])
              const fresh = inv.compare === 'absolute' ? now : now.filter((l) => !prev.has(l))
              if (fresh.length) broken.push({ inv, first: fresh[0], n: fresh.length })
            }
            G.lastCheck = { t: Date.now(), cwd, results: list.map((inv) => ({ id: inv.id, ok: !broken.some((b) => b.inv === inv) })) }
            if (broken.length) {
              for (const b of broken) bump(b.inv.id, 'invariant')
              audit({ ev: 'invariant', cwd, broken: broken.map((b) => ({ id: b.inv.id, n: b.n, first: b.first })) })
              if (s.steers < maxSteers) {
                s.steers++; stats.steer++
                agent.steer({
                  id: randomUUID(), role: 'user',
                  content: [{ type: 'text', text: `[canal-gates] 回合末检查未通过（这是对仓库真实状态的检查，不是文字提醒）：\n${broken.map((b) => `- ${b.inv.id}：${b.inv.reason}（${b.n} 处，如：${b.first}）`).join('\n')}\n修好再结束。（第 ${s.steers}/${maxSteers} 次提醒）` }],
                  source: { kind: 'canal-gates' },
                })
                return
              }
            }
          }
        }
      // 提示词约定验收：用户原话的要求必须逐条对照（回复末尾「### 原话对照」清单）
      const prompt = s.prompt || promptFor(agent?.session)
      if (live(cwd).promptContract && prompt && s.calls.length > 0) {
        const evs = typeof agent?.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : []
        const reply = evs.filter((e) => e?.type === 'assistant/message' && (payload?.turn === undefined || e.data?.turn === payload.turn)).map((e) => textOf(e.data?.message)).join('\n')
        // 不依赖标题在前/精确分段：回复里任意位置的「- [x] / - [ ] 原文 → 说明」都算对照条目（流式分块、标题位置都不影响）
        const items = (reply.match(/^\s*(?:[-*]) \[[ xX]\] .{2,}$/gm) ?? []).map((l) => l.trim())
        const hasHeading = /原话对照/.test(reply)
        if (items.length === 0 || !hasHeading) {
          if (s.steers < maxSteers) {
            s.steers++; stats.steer++
            audit({ ev: 'prompt-contract', cwd, ok: false, why: items.length ? 'no-heading' : 'no-items' })
            agent.steer({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: `[canal-gates] 回复缺少「原话对照」清单。用户这条消息里的每一条要求，都要在回复末尾逐条对照：\n### 原话对照\n- [x] 要求原文 → 怎么做的（证据）\n- [ ] 要求原文 → 为什么没做\n补上再结束。（第 ${s.steers}/${maxSteers} 次提醒）` }], source: { kind: 'canal-gates' } })
            return
          }
        } else audit({ ev: 'prompt-contract', cwd, ok: true, items: items.length })
      }
      // 回合约定验收：前置工具监测 / 回合末命令验收 / 带证据正则的语言约束
      if (checks.length) {
        let assistantText
        const results = []
        for (const it of checks) {
          let ok = false, detail = ''
          if (it.kind === 'tool') {
            const endExclusive = it.beforeEdit && s.firstEditAt !== null && s.firstEditAt !== undefined ? s.firstEditAt : undefined
            ok = turnToolDone(it, s.calls, endExclusive, live(cwd).project)
            detail = ok ? '' : `未${it.beforeEdit ? '在改代码前' : '在本回合内'}成功完成：${describeToolCond(it)}`
          } else if (it.kind === 'command') {
            const out = (await runShell(cwd, String(it.run || ''))).join('\n')
            if (it.pattern) {
              const re = compile(it.pattern, audit)
              ok = re ? re.test(out) : false
              detail = ok ? '' : `验收命令输出未匹配 /${it.pattern}/（当前输出：${out.slice(0, 120) || '(空)'}）`
            } else {
              ok = out.length > 0
              detail = ok ? '' : '验收命令 stdout 为空，尚未达到完成条件'
            }
          } else if (it.evidencePattern) {
            if (assistantText === undefined) {
              const evs = typeof agent?.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : []
              assistantText = evs.filter((e) => e?.type === 'assistant/message' && (payload?.turn === undefined || e.data?.turn === payload.turn)).map((e) => textOf(e.data?.message)).join('\n')
            }
            const re = compile(it.evidencePattern, audit)
            ok = re ? re.test(assistantText) : false
            detail = ok ? '' : `语言约束缺少履约证据：回复中须包含匹配 /${it.evidencePattern}/ 的说明`
          } else {
            ok = true   // 纯提示注入型语言约束：已在上下文要求自觉遵守，无机械判据不空转拦截
          }
          results.push({ id: it.id, ok })
          if (!ok) results[results.length - 1] = { id: it.id, ok, detail, it }
        }
        G.lastTurnCheck = { t: Date.now(), cwd, results: results.map(({ id, ok }) => ({ id, ok })) }
        const failed = results.filter((r) => !r.ok)
        if (failed.length) {
          for (const f of failed) bump(f.id, 'turn-check')
          audit({ ev: 'turn-check-failed', cwd, failed: failed.map((f) => f.id) })
          if (s.steers < maxSteers) {
            s.steers++; stats.steer++
            agent.steer({
              id: randomUUID(), role: 'user',
              content: [{ type: 'text', text: `[canal-gates] 回合约定未全部完成，不能结束本回合。请补齐后重新结束：\n${failed.map((f, i) => `${i + 1}. [${f.id}] ${f.it.instruction}\n   未完成原因：${f.detail}`).join('\n')}\n（第 ${s.steers}/${maxSteers} 次提醒）` }],
              source: { kind: 'canal-gates' },
            })
            return
          }
        }
      }
      clearTurnState(s)
    } catch (err) { audit({ ev: 'error', where: 'agent/turn-stopping', msg: String(err?.message ?? err) }) }
  }), 'canal-gates: agent/turn-stopping')

  // 4) 软层：门禁开启时自动把 pstack 约束 + 自定义约束 + 规则清单注入系统提示。
  //    没有单独的 hint 开关（配置里删了）：只要门禁开着就提供给模型。
  //    text 是函数：每次组装都读最新配置；pstack 全文从会话工作目录的
  //    .agents/skills/pstack/SKILL.md 读（改了文件 mtime 变化后重读，不存第二份）。
  /**
   * pstack 约束文本 —— pstack 能力域的通用层，与预设无关：pstack 是所有项目都要遵守的开发约束，不属于任何一个项目。
   * 来源优先级：预设声明的 constraintsFile → 项目自带的 .agents/skills/pstack/SKILL.md → 预设包里的 constraints.mjs。
   * 读取逻辑在独立模块 pstack-capability.mjs（readPstackText）。
   */
  const readPstack = (assembly, st) => readPstackText(assembly?.session?.header?.cwd, { constraintsFile: st?.preset?.constraintsFile, fallback: st?.constraintsText ?? '' })
  // pstack 能力（按提示词匹配 + 全文注入）是独立模块 pstack-capability.mjs；这里只保留宿主侧的注入调用与审计。
  const { capsText } = createPstackCapabilitySource({
    compilePattern: (p) => compile(p, audit),
    debug,
    onBadPattern: (rule, err) => audit({ ev: 'pstack-pattern', label: rule?.label, msg: String(err?.message ?? err) }),
  })

  /** 系统提示组装时的会话 cwd：决定读哪个项目的 .gate/config.json */
  const cwdOfAssembly = (assembly) => (typeof assembly?.session?.header?.cwd === 'string' ? assembly.session.header.cwd : '')
  const hintText = (st, assembly) => {
    if (st.enabled === false || G.muted.has('all')) return ''
    // pstack 是所有项目都要遵守的通用约束层，与预设/规则无关：即使没有规则、回合门禁关着，也要注入。
    // 只有「真的什么都没有」才返回空（纯空项目 + 没装 pstack + 没写约束）。
    const pstack = readPstack(assembly, st)
    const hasConstraints = st.constraints.length > 0
    const pcwd = typeof assembly?.session?.header?.cwd === 'string' ? assembly.session.header.cwd : ''
    const projectHasSkills = Boolean(pcwd) && existsSync(join(pcwd, '.agents', 'skills', 'pstack', 'upstream', 'skills'))
    const hasSkills = st.pstackMode !== 'off' && st.pstack.always.length + st.pstack.rules.length > 0 && (Object.keys(st.skills?.texts ?? {}).length > 0 || projectHasSkills)
    if (!st.rules.length && !st.tg.enabled && !pstack && !hasConstraints && !hasSkills && !st.promptContract) return ''
    const out = ['## canal-gates — 门禁约束：pstack 开发约束、按提示词注入的 pstack 能力、工具规则与自定义约束']
    if (st.rules.length) {
      const hasWarn = st.rules.some((r) => normalizeAction(r.action) === 'warn')
      out.push('### 工具规则（命中即拦；reason 是修法）', ...st.rules.map((r) => `- ${r.id} [${normalizeAction(r.action)}]：${r.reason}`))
      if (hasWarn) out.push('- [warn] 的规则只记录不拦（灰度观察）：命中会记进审计，并在下面「上一轮触发的 warn」里提醒你。观察够了就改成 deny 收紧。')
    }
    const warns = (G.warns?.get(pcwd) ?? []).filter((w) => Date.now() - w.at < 30 * 60 * 1000)
    if (warns.length) out.push('### 上一轮触发的 warn（没拦你，但这些事规则不建议做）', ...[...new Set(warns.map((w) => `- ${w.rule}：${w.reason}`))].slice(0, 8), '- 这些是 warn 级（灰度观察）；如果是有意的，让用户用 /gates 把规则调回 deny 或 off。')
    if (st.tg.enabled) {
      out.push(`- 回合门禁：改了代码后必须先验证（bash 命令匹配 /${st.tg.verifyPattern || '(未设置)'}/），否则回合不会结束。`)
      if (st.invariants.length) out.push(`- 回合末不变式（对仓库真实状态做只读检查，本轮新增违规输出即不许停）：${st.invariants.map((inv) => inv.id).join('、')}。`)
    }
    if (st.promptContract) out.push('- 提示词约定（硬约束）：用户这条消息里的每一条要求，回复末尾必须输出「### 原话对照」清单——每条要求一行，格式 `- [x] 要求原文 → 怎么做的（证据）`，做不到的写 `- [ ] 要求原文 → 为什么没做`。回合末会核对这个清单；缺了或条数不够，回合不会结束。')
    if (st.gateFile) out.push(`- 本项目门禁配置：${st.gateFile}（改文件即生效；只对本项目生效，不写 cwdPattern 也与其它项目隔离）`)
    if (st.protectGates) out.push('- 门禁自保护已开启（gates-self-protect）：不要用工具改写门禁静音状态文件、整覆盖 cordis.patch.yml 里的 canal-gates 配置或用 disableRules 关闭门禁（会被执行前拒绝）；确需临时调整请用户在输入框输入 /gates。')
    if (st.constraints.length) out.push('### 自定义约束（来自本项目 .gate/config.json）', ...st.constraints.map((c) => `- ${c}`))
    if (pstack) out.push('### pstack 约束（.agents/skills/pstack/SKILL.md，自动注入）', pstack)
    if (ctx.tools) out.push('- 加/改/删门禁：用户用一句话说「以后不允许 X」「把 X 放宽」「X 不要了」时，用 gates_edit（action=list 先看 → add/update/remove 起草给用户看 → 确认后 dryRun=false 保存）；add/update 要带 example 验证草稿真能拦住用户说的那件事；写规则前后用 gates_test 试会不会拦。')
    out.push('被拒绝时按 reason 先补前置条件，再重试。')
    {
      const caps = capsText(st, typeof assembly?.session?.header?.cwd === 'string' ? assembly.session.header.cwd : '', promptFor(assembly?.session))
      if (caps) out.push(caps)
    }
    const text = out.join('\n')
    // Model Experience 记账（mstar：模型看到什么 / token effect 要可见）：按段记体积，/gates 报告展示，CANAL_GATES_DEBUG 逐轮打印
    const segOf = (line) => { const h = /^#+ (.*)/.exec(line)?.[1] ?? ''; if (/其余能力索引/.test(h)) return 'skills-index'; if (/必用原则/.test(h)) return 'principles'; if (/规则 ↔ 执行者/.test(h)) return 'rule-table'; if (/pstack 约束/.test(h)) return 'pstack'; if (/工具规则/.test(h)) return 'rules'; if (/pstack 能力（/.test(h)) return 'matched-skill'; return 'other' }
    const segs = {}; let cur = 'head'
    for (const line of text.split('\n')) { if (/^#{2,4} /.test(line)) cur = segOf(line); segs[cur] = (segs[cur] ?? 0) + line.length + 1 }
    const meter = { chars: text.length, tokens: Math.round(text.length / 1.6), segs, at: Date.now() }
    ;(G.inject ??= new Map()).set(pcwd, meter)
    if (process.env.CANAL_GATES_DEBUG) say('info', `[canal-gates:inject] ${meter.chars} chars ≈ ${meter.tokens} tokens · ` + Object.entries(segs).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' '))
    return text
  }
  ctx.inject?.(['systemPrompt'], (scope) => {
    try {
      if (!scope.systemPrompt) return
      scope.effect(() => scope.systemPrompt.section({
        name: 'canal-gates:rules', order: 3060, interpolate: false,
        text: (assembly) => hintText(live(cwdOfAssembly(assembly), false), assembly),
      }), 'canal-gates: hint')
      if (typeof scope.systemPrompt.context === 'function') {
        scope.effect(() => scope.systemPrompt.context({
          name: 'canal-gates:turn-contract', order: 3050, interpolate: false,
          text: (assembly) => turnContractText(live(cwdOfAssembly(assembly), false), assembly, false),
        }), 'canal-gates: turn contract')
      }
    } catch (err) { say('warn', `[canal-gates] systemPrompt.section failed: ${err?.message ?? err}`) }
  })

  // 5) /gates：看规则与统计；/gates off|on [规则id|turn-gate|all] 是主人手里的临时开关
  ctx.inject?.(['commands'], (scope) => {
    try {
      scope.effect(() => scope.commands.register({
        name: 'gates',
        description: '列出 canal-gates 当前规则与统计；/gates off|on [规则id|turn-gate|all] 临时静音/恢复门禁；/gates preset [list|add <id> [--from <源项目根>]] 查看或安装项目预设',
        handler: function (args = {}) {
          const ag = args.agent ?? args.session?.agent ?? args.ctx?.agent ?? this?.agent ?? null
          // 命令来源的会话 cwd：优先 agent 自带；否则用该会话最近一次工具调用的 cwd（/gates 在工具调用之后敲）
          const lastCwd = ag ? [...(stateFor(ag)?.cwds ?? [])].pop() : ''
          const st = live((typeof args.cwd === 'string' && args.cwd) || agentCwd(ag) || lastCwd)
          const rawInput = args.rawInput
          const { presetName, disabled, rules, userRules, tg, invariants, turnChecks } = st
          const parts = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean)
          let head = ''
          // /gates pstack [check|update] [--dry-run]：pstack 版本检查与更新（校验后原子更新本项目副本）
          if (parts[0] === 'pstack') {
            const project = st.project || agentCwd(ag) || lastCwd
            const sub = parts[1] || 'check'
            if (!project) return { text: '拿不到当前项目目录，无法检查 pstack 版本。' }
            if (sub !== 'check' && sub !== 'update') return { text: `用法：/gates pstack check | update [--dry-run]（当前 pstack：${inspectPstackInstall(project).version ?? '未安装'}）` }
            return (async () => {
              const cur = inspectPstackInstall(project)
              let up
              try { up = await checkUpstream() } catch (err) { return { text: `pstack 当前 ${cur.version ?? '未安装'}；检查上游失败：${String(err?.message ?? err)}` } }
              if (sub === 'check') {
                const cmp = cur.version ? compareVersions(up.version, cur.version) : 1
                return { text: `pstack（${project}）：当前 ${cur.version ?? '未安装'}；上游 ${up.version}。${cmp > 0 ? '有新版本：/gates pstack update' : cmp === 0 ? '已是最新。' : '本地版本比上游新。'}` }
              }
              if (parts.includes('--dry-run')) {
                const cmp = cur.version ? compareVersions(up.version, cur.version) : 1
                return { text: `pstack dry-run：当前 ${cur.version ?? '未安装'}，上游 ${up.version} → ${cmp > 0 ? `将更新到 ${up.version}` : '无需更新'}（未写入）` }
              }
              const r = await checkAndUpdatePstack({ projectRoot: project })
              const msg = r.status === 'updated' ? `已更新到 ${r.version}（SKILL.md 保留）`
                : r.status === 'unchanged' || r.status === 'none' ? '已是最新，无需更新。'
                  : r.status === 'skipped' ? `跳过：${r.reason === 'modified' ? '检测到本地 pstack 被改过（无回执或哈希不符），不覆盖；新版留在缓存目录里' : r.reason === 'not-installed' ? '本项目没装 pstack' : r.reason}`
                    : `更新失败（${r.stage ?? '?'}）：${r.error}`
              audit({ ev: 'pstack-update', via: 'command', project, status: r.status, current: r.current ?? null, target: r.target ?? null })
              return { text: `pstack：${msg}` }
            })()
          }
          // /gates preset [list|add <id> [--from <源项目根>]]：预设是项目自带的，新项目用这个从别处复制一份并选上
          if (parts[0] === 'preset') {
            const project = st.project || agentCwd(ag) || lastCwd
            const presetsDir = project ? join(project, '.gate', 'presets') : ''
            const listPresets = (dir) => { try { return readdirSync(dir).filter((n) => existsSync(join(dir, n, 'preset.mjs'))) } catch { return [] } }
            if (parts[1] === 'add') {
              const id = parts[2]
              if (!id || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) return { text: '用法：/gates preset add <预设id> [--from <源项目根>]（id 小写字母/数字/连字符）' }
              const fromIdx = parts.indexOf('--from')
              const fromRoot = fromIdx >= 0 ? parts[fromIdx + 1] : join(homedir(), 'Desktop', 'Project', 'canal')
              const src = join(fromRoot, '.gate', 'presets', id)
              if (!project) return { text: '拿不到当前项目目录，无法安装预设。' }
              if (!existsSync(join(src, 'preset.mjs'))) return { text: `源预设不存在：${src}/preset.mjs（用 --from 指定源项目根）` }
              const dst = join(presetsDir, id)
              try {
                mkdirSync(presetsDir, { recursive: true })
                cpSync(src, dst, { recursive: true })
                const cur = readProjectConfig(project).raw ?? {}
                writeProjectConfig(join(project, '.gate'), { ...cur, preset: id })
                audit({ ev: 'preset-install', id, from: src, to: dst })
                void warmPreset(project, id)
                // 预设可能带 requiresMarker（只对某类项目生效）：装上了但标志不满足就不会生效，要讲清楚
                let markerNote = ''
                // 预设可能带 requiresMarker（只对某类项目生效）：装上了但标志不满足就不会生效，要讲清楚。真实加载读字段，不从源码正则抓
                try {
                  // 源项目（fromRoot）的预设已加载/预热过：从它读 requiresMarker（复制过去的 dst 是同一份文件）
                  const pm = loadPreset(fromRoot, id)?.requiresMarker
                  if (pm && !existsSync(join(project, pm))) markerNote = `\n⚠️ 此预设要求项目里有 \`${pm}\`（requiresMarker），本项目没有——预设已装上但不会生效；它是为特定项目写的，确认本项目适用再补这个标志文件。`
                } catch { /* 没有 requiresMarker */ }
                return { text: `✅ 已安装预设 \`${id}\` 到 ${dst} 并在 .gate/config.json 选中；下一次判定即生效。改预设文件不用重载。${markerNote}` }
              } catch (err) { return { text: `安装失败：${String(err?.message ?? err)}` } }
            }
            const mine = listPresets(presetsDir)
            const fromRoot = parts[1] === 'list' && parts[2] === '--from' ? parts[3] : join(homedir(), 'Desktop', 'Project', 'canal')
            const avail = listPresets(join(fromRoot, '.gate', 'presets'))
            return { text: `本项目预设（${mine.length}）：${mine.join('、') || '（无）'}\n可安装（来自 ${fromRoot}）：${avail.join('、') || '（无）'}\n安装：/gates preset add <id> [--from <源项目根>]；当前 preset: ${presetName || 'none'}` }
          }
          if (parts[0] === 'off' || parts[0] === 'on') {
            const target = parts[1] || 'all'
            if (parts[0] === 'off') G.muted.add(target)
            else if (parts[1]) G.muted.delete(target)
            else G.muted.clear()   // /gates on（不带目标）= 全部恢复
            saveMuted()
            audit({ ev: 'mute', cmd: parts[0], target })
            head = parts[0] === 'off'
              ? `🔇 已静音：\`${target}\`（恢复：/gates on ${target}）`
              : `🔔 已恢复：${parts[1] ? `\`${target}\`` : '全部'}`
          }
          const lines = [
            '🚧 **canal-gates**',
            head,
            `• 静音中：${G.muted.size ? [...G.muted].map((m) => `\`${m}\``).join('、') : '无'}`,
            `• 预设 ${presetName || '无'}${disabled.size ? '，停用 ' + [...disabled].join('、') : ''}；规则 ${rules.length} 条（自定义 ${userRules.length}）`,
            `• 回合门禁 ${tg.enabled ? '开' : '关'}（验证正则 /${tg.verifyPattern || '(未设置)'}/，改动路径 /${tg.modifyPathPattern || '所有'}/，每回合最多续 ${tg.maxSteersPerTurn} 次）`,
            `• 回合末不变式 ${invariants.length} 条${G.lastCheck ? `；上次检查 ${new Date(G.lastCheck.t).toLocaleTimeString()} ${G.lastCheck.results.every((r) => r.ok) ? '全部通过' : '未通过：' + G.lastCheck.results.filter((r) => !r.ok).map((r) => `\`${r.id}\``).join('、')}` : ''}`,
            `• 回合约定 ${turnChecks.length} 条${G.lastTurnCheck ? `；上次验收 ${new Date(G.lastTurnCheck.t).toLocaleTimeString()} ${G.lastTurnCheck.results.every((r) => r.ok) ? '全部完成' : '未完成：' + G.lastTurnCheck.results.filter((r) => !r.ok).map((r) => `\`${r.id}\``).join('、')}` : ''}`,
            // Model Experience 记账：每轮注入的体积（字符/粗估 token/前三个头的占比），让人看见成本
            ...(() => {
              const m = G.inject?.get(st.project || lastCwd || '')
              if (!m) return []
              const top = Object.entries(m.segs).sort((x, y) => y[1] - x[1]).slice(0, 3)
                .map(([k, v]) => k + ' ' + Math.round((v / m.chars) * 100) + '%').join(' / ')
              return ['• 模型上下文：每轮注入 ' + m.chars + ' 字符 ≈ ' + m.tokens + ' token（' + top + '）；CANAL_GATES_DEBUG=1 逐轮打印']
            })(),
            '',
            '**规则：**',
            ...rules.map((r) => `- \`${r.id}\` [${r.action}]${G.muted.has(r.id) ? ' 🔇' : ''} ${r.reason}`),
            ...(invariants.length ? ['', '**回合末不变式：**', ...invariants.map((inv) => `- \`${inv.id}\`${G.muted.has(inv.id) ? ' 🔇' : ''} ${inv.reason}`)] : []),
            ...(turnChecks.length ? ['', '**回合约定：**', ...turnChecks.map((it) => `- \`${it.id}\` [${it.kind}]${G.muted.has(it.id) ? ' 🔇' : ''} ${it.instruction}`)] : []),
            '',
            '**开关：** `/gates off` 全部静音 · `/gates off <规则id>` 静音一条 · `/gates off turn-gate` 只关回合门禁 · `/gates on [目标]` 恢复。静音会记住，重启也在。',
            '**配置：** 在 profile 的 cordis.patch.yml 里写 `id: canal-gates` 的覆盖项：`preset` / `disableRules` / `rules`（追加）/ `turnGate`（只写要改的键）。',
            '',
            `**统计：** 放行 ${stats.allow} / 拒绝 ${stats.deny} / 转审批 ${stats.ask} / 续步 ${stats.steer} / 不变式违反 ${stats.invariant} / 约定未完成 ${stats['turn-check'] || 0}`,
            `**日志：** ${logFile}`,
          ].filter(Boolean)
          return { kind: 'success', text: lines.join('\n') }
        },
      }), 'canal-gates: /gates')
    } catch (err) { say('warn', `[canal-gates] commands.register failed: ${err?.message ?? err}`) }
  })

  // 6) agent 工具：一句话加门禁的落点。gates_test 试一试某次调用会不会被拦；gates_add 起草（dryRun）→ 用户确认 → 保存（经 DSH 配置编辑器，走正常 Loader 路径）
  const textOut = (t) => [{ type: 'text', text: t }]
  const takenIds = (kind, cwd) => {
    const st = live(cwd)
    const users = kind === 'rule' ? st.userRules : st.userInvariants
    const presetItems = kind === 'rule' ? (st.preset?.rules ?? []) : (st.preset?.invariants ?? [])
    return new Set([...presetItems, ...users].map((x) => x?.id).filter(Boolean))
  }
  /** 校验并整理一条自定义规则/不变式：返回 { item, errors } */
  /** allowExistingId：update 时传入当前 id——它本来就已存在，不算冲突 */
  const validateItem = (kind, raw, cwd, allowExistingId) => {
    const item = { ...(raw && typeof raw === 'object' ? raw : {}) }
    const errors = []
    for (const k of ['id', 'reason']) if (typeof item[k] === 'string') item[k] = item[k].trim()
    if (!item.id || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(item.id)) errors.push('id 必填：小写字母/数字/连字符，2–64 字符')
    else if (item.id !== allowExistingId && takenIds(kind, cwd).has(item.id)) errors.push(`id "${item.id}" 已存在（预设或自定义）`)
    if (!item.reason) errors.push('reason 必填：触发时给模型看的原因与修法')
    const patterns = kind === 'rule' ? ['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern', 'addedPattern'] : ['cwdPattern']
    for (const k of patterns) {
      if (item[k] === undefined || item[k] === '') { if (item[k] === '') delete item[k]; continue }
      try { new RegExp(item[k], 'm'); item[k] = String(item[k]) } catch (e) { errors.push(`${k} 不是合法正则：${e.message}`) }
    }
    if (kind === 'rule') {
      item.action = normalizeAction(item.action)
      if (item.requires && typeof item.requires === 'object') {
        for (const k of ['commandPattern', 'pathPattern', 'argsPattern']) if (item.requires[k]) { try { new RegExp(item.requires[k], 'm') } catch (e) { errors.push(`requires.${k} 不是合法正则：${e.message}`) } }
        if (!hasConditions(item.requires)) delete item.requires
        else item.requiresScope = item.requiresScope === 'agent' ? 'agent' : 'turn'
      }
      if (!hasConditions(item)) errors.push('至少给一个匹配条件（tools / cwdPattern / commandPattern / pathPattern / argsPattern / addedPattern），否则会拦所有调用')
    } else {
      if (item.reviewer && typeof item.reviewer === 'object') {
        const provider = String(item.reviewer.provider ?? '').trim()
        const model = String(item.reviewer.model ?? '').trim()
        if (!provider || !model) errors.push('reviewer 需要 provider 和 model（指定另一个大模型审查）')
        else item.reviewer = { ...item.reviewer, provider, model }
        if (item.run !== undefined && item.run !== '') item.run = String(item.run)
      } else if (!item.run || !String(item.run).trim()) errors.push('run 必填：在仓库根目录执行的只读 shell 命令，有输出即违反；或用 reviewer:{provider,model} 指定另一个大模型审查')
      else item.run = String(item.run)
      item.compare = item.compare === 'absolute' ? 'absolute' : 'baseline'
    }
    return { item, errors }
  }
  /** 用当前生效规则判定一次调用（前置条件只标注，不判定） */
  const trial = (toolName, args, cwd) => {
    const st = live(cwd)
    const project = st.project
    return st.rules.map((rule) => {
      const hit = matcherHits(rule, toolName, args, cwd, audit, project)
      if (hit !== true) return null
      return { id: rule.id, action: normalizeAction(rule.action), reason: rule.reason, ...(hasConditions(rule.requires) ? { conditional: true } : {}) }
    }).filter(Boolean)
  }
  // ── 面板 ↔ Host 的项目配置通道：监听 DSH 自己的 HTTP waterfall，处理 /__canal-gates/config ──
  // 面板在浏览器里不能直接写文件；它用 fetch 走 DSH Web 服务器的这条路由，由 Host 读写项目的 .gate/config.json。
  // GET  ?cwd=<会话目录>   → { ok, file, config }            （cwd 向上找最近 .gate；没有则自动初始化）
  // PUT  { cwd, config }    → { ok, file }                    （整份写入；只接受已知键；自保护：不许借这条路关掉门禁）
  const ROUTE = '/__canal-gates/config'
  const CONFIG_KEYS = new Set(['preset', 'enabled', 'disableRules', 'rules', 'invariants', 'turnChecks', 'constraints', 'pstackMode', 'turnGate', 'protectGates', 'failOpen', 'log', 'promptContract', 'pstack'])
  const readBody = (req) => new Promise((resolve, reject) => {
    let buf = ''
    req.on('data', (c) => { buf += c; if (buf.length > 2_000_000) { reject(new Error('body too large')); req.destroy() } })
    req.on('end', () => resolve(buf)); req.on('error', reject)
  })
  const json = (res, code, body) => {
    res.statusCode = code
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(body))
  }
  /** 面板预览一个预设需要的目录：规则/不变式（全条件，供详情）、回合门禁/回合约定（供表单回显）、pstack 匹配表。 */
  const presetCatalog = (preset) => preset ? {
    rules: (preset.rules ?? []).map((r) => ({ ...r, action: normalizeAction(r.action) })),
    invariants: (preset.invariants ?? []).map((i) => ({ ...i, compare: i.compare ?? 'baseline' })),
    turnGate: preset.turnGate ?? null,
    turnChecks: preset.turnChecks ?? [],
    pstack: preset.pstack ?? null,
    skillCount: preset.skills?.index?.length ?? 0,
  } : null
  /**
   * 别的项目里已有的预设（可安装）。面板把这份来源直接列进所有项目的预设选择器：
   * 选它保存时，Host 把预设目录复制进本项目 .gate/presets/<id>/ 再启用（预设仍是项目资产）。
   * 默认不扫任何目录（不碰 ~/Desktop——本机对它的目录读取会卡死）；
   * 只有显式设置 CANAL_GATES_PRESET_ROOTS（冒号分隔）才扫这些目录。
   *
   * 注意：绝不能在主线程里同步 readdir 这些根目录。本机 ~/Desktop/Project（以及 ~/Desktop）的
   * 目录读取会被 macOS 桌面隐私保护/iCloud 同步卡住：以前在 webserver/request 的 GET 里同步扫，
   * 会把 DSH 的整个事件循环冻死，表现为 0.4 启用插件后整站“断网”无响应（2026-12-24 实测复现，
   * 进程采样停在 scandir/open）。所以扫描放进 worker 线程并限时，超时就当没有可安装来源。
   */
  const presetScanRoots = () => {
    return [...new Set(String(process.env.CANAL_GATES_PRESET_ROOTS ?? '').split(':').map((s) => s.trim()).filter(Boolean))]
  }
  const PRESET_SCAN_TIMEOUT_MS = 1200
  const PRESET_SCAN_WORKER = `
    const { parentPort, workerData } = require('node:worker_threads')
    const fs = require('node:fs')
    const path = require('node:path')
    const out = []
    const seen = new Set()
    for (const r of (workerData && workerData.roots) || []) {
      let entries = []
      try { entries = fs.readdirSync(r, { withFileTypes: true }) } catch { continue }
      for (const p of entries) {
        if (!p.isDirectory()) continue
        const project = path.join(r, p.name)
        const pd = path.join(project, '.gate', 'presets')
        let ids = []
        try { ids = fs.readdirSync(pd) } catch { continue }
        for (const id of ids) {
          if (seen.has(id)) continue
          try { if (!fs.statSync(path.join(pd, id, 'preset.mjs')).isFile()) continue } catch { continue }
          seen.add(id)
          out.push({ id, from: project, fromName: p.name })
        }
      }
    }
    parentPort.postMessage(out)
  `
  let presetScanCache
  const discoverInstallablePresets = async (ownGateDir) => {
    const own = dirname(ownGateDir)
    const roots = presetScanRoots()
    if (!roots.length) return []   // 默认不扫描：没有显式根就没有可安装来源
    const key = roots.join('\\0')
    const now = Date.now()
    if (!presetScanCache || presetScanCache.key !== key || (!presetScanCache.timedOut && now - presetScanCache.at > 60000)) {
      const list = await new Promise((resolve) => {
        let settled = false
        let timer
        let worker
        let timedOut = false
        const finish = (v) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve({ list: v, timedOut }) }
        try { worker = new Worker(PRESET_SCAN_WORKER, { eval: true, workerData: { roots } }) }
        catch { finish([]); return }
        worker.unref()   // 扫描线程不拖住进程退出（即使它卡在系统 readdir 里）
        timer = setTimeout(() => { timedOut = true; try { void worker.terminate() } catch { /* ignore */ } finish([]) }, PRESET_SCAN_TIMEOUT_MS)
        worker.once('message', (m) => { try { void worker.terminate() } catch { /* ignore */ } finish(Array.isArray(m) ? m : []) })
        worker.once('error', () => finish([]))
        worker.once('exit', () => finish([]))
      })
      // timedOut 的结果本进程内不再重试（避免每次请求都再挂一个卡死的扫描线程）
      presetScanCache = { key, at: Date.now(), list: list.list, timedOut: list.timedOut }
    }
    return presetScanCache.list.filter((x) => x.from !== own)
  }
  // ── pstack 页面通道：安装 / 更新 / 检查上游，全部由用户点按钮触发（24h 后台只检查，不下载不安装）──
  //    GET  /__canal-gates/pstack?cwd=...           → 状态（是否已安装 / 当前版本 / 上次检查 / 是否有更新 / 最近任务）
  //    GET  /__canal-gates/pstack?cwd=...&job=<id>  → 轮询任务进度 { state, percent, message }
  //    POST /__canal-gates/pstack { cwd, action: 'check'|'install'|'update' } → 启动任务 { ok, job }
  const PSTACK_ROUTE = '/__canal-gates/pstack'
  const PSTACK_TEMPLATE = new URL('./pstack/', import.meta.url).pathname
  const pstackStatusFile = join(dshHome, 'canal-gates-pstack-status.json')
  const pstackCheckCache = new Map()   // projectRoot → { checkedAt, latest, error }
  try { const raw = JSON.parse(readFileSync(pstackStatusFile, 'utf8')); for (const [k, v] of Object.entries(raw ?? {})) pstackCheckCache.set(k, v) } catch { /* 还没有检查记录 */ }
  const savePstackCheckCache = () => { try { writeFileSync(pstackStatusFile, JSON.stringify(Object.fromEntries(pstackCheckCache))) } catch { /* 状态文件写失败不影响页面 */ } }
  const pstackJobs = new Map()
  let pstackJobSeq = 0
  const newestPstackJob = (projectRoot) => {
    let best = null
    for (const j of pstackJobs.values()) if (j.projectRoot === projectRoot && (!best || j.startedAt > best.startedAt)) best = j
    return best
  }
  const pstackStatusOf = (projectRoot) => {
    const inst = inspectPstackInstall(projectRoot)
    const c = pstackCheckCache.get(projectRoot) ?? null
    const latest = c?.latest ?? null
    const hasUpdate = Boolean(inst.installed && inst.version && latest && compareVersions(latest, inst.version) > 0)
    return { projectRoot, installed: inst.installed, version: inst.version ?? null, checkedAt: c?.checkedAt ?? null, latest, hasUpdate, checkError: c?.error ?? null, job: newestPstackJob(projectRoot) ?? null }
  }
  const pstackRootOfCwd = (cwd) => { const gateDir = cwd ? findGateDir(cwd) : null; return gateDir ? dirname(gateDir) : (cwd || '') }
  const checkPstackForProject = async (projectRoot) => {
    try {
      const up = await checkUpstream()
      pstackCheckCache.set(projectRoot, { checkedAt: Date.now(), latest: up.version, error: null })
      savePstackCheckCache()
      audit({ ev: 'pstack-check', project: projectRoot, latest: up.version })
      return { ok: true, latest: up.version }
    } catch (err) {
      const prev = pstackCheckCache.get(projectRoot) ?? {}
      pstackCheckCache.set(projectRoot, { ...prev, checkedAt: Date.now(), error: String(err?.message ?? err) })
      savePstackCheckCache()
      return { ok: false, error: String(err?.message ?? err) }
    }
  }
  const runPstackJob = async (job) => {
    const tick = (percent, message, patch = {}) => { Object.assign(job, { percent, message, ...patch }) }
    try {
      if (job.kind === 'check') {
        tick(15, '正在检查上游版本…')
        const r = await checkPstackForProject(job.projectRoot)
        if (!r.ok) throw new Error(r.error)
        tick(100, `上游最新 ${r.latest}`, { state: 'done', result: { latest: r.latest } })
        return
      }
      if (job.kind === 'install') {
        const dest = join(job.projectRoot, '.agents', 'skills', 'pstack')
        if (existsSync(join(dest, 'SKILL.md'))) { tick(100, 'pstack 已安装', { state: 'done', result: { status: 'already-installed', version: inspectPstackInstall(job.projectRoot).version } }); return }
        if (!existsSync(join(PSTACK_TEMPLATE, 'SKILL.md'))) throw new Error('内置 pstack 模板不存在')
        tick(10, '准备安装 pstack…'); await new Promise((r) => setImmediate(r))
        tick(30, '复制 pstack 文件（内置模板，约 630 个）…'); await new Promise((r) => setImmediate(r))
        mkdirSync(dirname(dest), { recursive: true })
        cpSync(PSTACK_TEMPLATE, dest, { recursive: true })
        tick(80, '校验文件并写入回执…'); await new Promise((r) => setImmediate(r))
        ensurePstackReceipt({ projectRoot: job.projectRoot, templateRoot: PSTACK_TEMPLATE })
        const version = inspectPstackInstall(job.projectRoot).version
        tick(100, `pstack ${version ?? ''} 已安装`, { state: 'done', result: { status: 'installed', version } })
        audit({ ev: 'pstack-install', via: 'panel', project: job.projectRoot, version })
        return
      }
      if (job.kind === 'update') {
        tick(5, '检查上游版本…')
        const inst = inspectPstackInstall(job.projectRoot)
        if (!inst.installed) throw new Error('本项目还没有安装 pstack，请先安装')
        const up = await checkUpstream()
        pstackCheckCache.set(job.projectRoot, { checkedAt: Date.now(), latest: up.version, error: null }); savePstackCheckCache()
        if (compareVersions(up.version, inst.version || '0.0.0') <= 0) { tick(100, '已是最新，无需更新', { state: 'done', result: { status: 'none', current: inst.version, target: up.version } }); return }
        tick(8, `发现新版本 ${up.version}，准备下载…`)
        try { ensurePstackReceipt({ projectRoot: job.projectRoot, templateRoot: PSTACK_TEMPLATE }) } catch { /* 用户改过的项目交给 applySnapshot 判定 */ }
        const snapshot = await fetchSnapshot({ version: up.version, onProgress: (p) => tick(Math.min(82, 10 + Math.round(p * 0.72)), `下载并解压 ${up.version}… ${p}%`) })
        tick(86, '校验并切换新版本…')
        const applied = await applySnapshot({ projectRoot: job.projectRoot, snapshotDir: snapshot.dir, version: up.version })
        if (applied.status === 'updated') { tick(100, `已更新到 ${up.version}`, { state: 'done', result: applied }); audit({ ev: 'pstack-update', via: 'panel', project: job.projectRoot, status: 'updated', version: up.version }) }
        else if (applied.status === 'unchanged') tick(100, '已是最新', { state: 'done', result: applied })
        else if (applied.status === 'skipped') tick(100, applied.reason === 'modified' ? '本地 pstack 被改过，未覆盖（新版留在缓存）' : `跳过：${applied.reason}`, { state: 'done', result: applied })
        else throw new Error(`更新失败：${applied.reason || applied.status}`)
        return
      }
      throw new Error(`未知 action：${job.kind}`)
    } catch (err) {
      tick(100, String(err?.message ?? err), { state: 'error', error: String(err?.message ?? err) })
      audit({ ev: 'pstack-job', via: 'panel', project: job.projectRoot, kind: job.kind, status: 'error', error: String(err?.message ?? err) })
    }
  }

  // ── Canal Gates 自身版本 / 更新通道：版本来自 package.json（单一来源）；检查与自更新由「更新」页的按钮触发 ──
  const PLUGIN_DIR = new URL('.', import.meta.url).pathname
  const PLUGIN_VERSION = readPluginVersion(PLUGIN_DIR)
  const PLUGIN_ROUTE = '/__canal-gates/plugin'
  const pluginJobs = new Map()
  let pluginJobSeq = 0
  let pluginLatest = null
  let pluginCheckedAt = null
  let pluginCheckError = null
  const newestPluginJob = () => { let best = null; for (const j of pluginJobs.values()) if (!best || j.startedAt > best.startedAt) best = j; return best }
  const pluginStatusOf = () => ({
    version: PLUGIN_VERSION, current: PLUGIN_VERSION, latest: pluginLatest, checkedAt: pluginCheckedAt,
    hasUpdate: Boolean(PLUGIN_VERSION && pluginLatest && compareVersions(pluginLatest, PLUGIN_VERSION) > 0),
    checkError: pluginCheckError, repo: PLUGIN_REPO, job: newestPluginJob() ?? null,
  })
  const runPluginJob = async (job) => {
    const tick = (percent, message, patch = {}) => { Object.assign(job, { percent, message, ...patch }) }
    try {
      if (job.kind === 'check') {
        tick(15, '正在检查 Canal Gates 新版本…')
        const r = await checkPluginUpdate({ pluginRoot: PLUGIN_DIR })
        pluginCheckedAt = Date.now()
        if (r.status === 'error') { pluginCheckError = r.error; throw new Error(r.error) }
        pluginLatest = r.latest; pluginCheckError = null
        tick(100, r.hasUpdate ? `发现新版本 v${r.latest}` : '已是最新版本', { state: 'done', result: r })
        return
      }
      if (job.kind === 'update') {
        tick(5, '检查新版本…')
        const chk = await checkPluginUpdate({ pluginRoot: PLUGIN_DIR })
        pluginCheckedAt = Date.now()
        if (chk.status === 'error') { pluginCheckError = chk.error; throw new Error(chk.error) }
        pluginLatest = chk.latest; pluginCheckError = null
        if (!chk.latest || !PLUGIN_VERSION || compareVersions(chk.latest, PLUGIN_VERSION) <= 0) { tick(100, '已是最新版本', { state: 'done', result: { status: 'none', version: PLUGIN_VERSION } }); return }
        tick(8, `发现 v${chk.latest}，准备下载…`)
        const snap = await fetchPluginSnapshot({ version: chk.latest, onProgress: (p) => tick(Math.min(80, 10 + Math.round(p * 0.7)), `下载 Canal Gates ${chk.latest}… ${p}%`) })
        tick(85, '校验并写入插件文件…')
        applyPluginSnapshot({ pluginRoot: PLUGIN_DIR, snapshotDir: snap.dir })
        tick(100, `已更新到 v${chk.latest}，请重新启用 Canal Gates（或重启 DSH）生效`, { state: 'done', result: { status: 'updated', version: chk.latest } })
        audit({ ev: 'plugin-update', status: 'updated', version: chk.latest })
        return
      }
      throw new Error(`未知 action：${job.kind}`)
    } catch (err) {
      tick(100, String(err?.message ?? err), { state: 'error', error: String(err?.message ?? err) })
      audit({ ev: 'plugin-update', kind: job.kind, status: 'error', error: String(err?.message ?? err) })
    }
  }

  ctx.effect(() => ctx.on('webserver/request', async (req, res, next) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === PLUGIN_ROUTE) {
        if (req.method === 'GET') {
          const jobId = url.searchParams.get('job')
          if (jobId) return json(res, 200, { ok: true, job: pluginJobs.get(jobId) ?? null })
          return json(res, 200, { ok: true, ...pluginStatusOf() })
        }
        if (req.method === 'POST') {
          const body = JSON.parse(await readBody(req) || '{}')
          const action = String(body.action ?? '')
          if (action !== 'check' && action !== 'update') return json(res, 400, { ok: false, error: 'action 必须是 check / update' })
          const running = newestPluginJob()
          if (running && running.state === 'running') return json(res, 409, { ok: false, error: '已有插件更新任务在进行中', job: running })
          for (const [id, j] of [...pluginJobs]) if (j.state !== 'running') pluginJobs.delete(id)
          const job = { id: `plugin-${Date.now()}-${++pluginJobSeq}`, kind: action, state: 'running', percent: 0, message: '准备中…', startedAt: Date.now() }
          pluginJobs.set(job.id, job)
          void runPluginJob(job)
          return json(res, 200, { ok: true, job })
        }
        return json(res, 405, { ok: false, error: 'method not allowed' })
      }
      if (url.pathname === PSTACK_ROUTE) {
        if (req.method === 'GET') {
          const cwd = url.searchParams.get('cwd') ?? ''
          const jobId = url.searchParams.get('job')
          if (jobId) return json(res, 200, { ok: true, job: pstackJobs.get(jobId) ?? null })
          return json(res, 200, { ok: true, ...pstackStatusOf(pstackRootOfCwd(cwd)) })
        }
        if (req.method === 'POST') {
          const body = JSON.parse(await readBody(req) || '{}')
          const action = String(body.action ?? '')
          if (!['check', 'install', 'update'].includes(action)) return json(res, 400, { ok: false, error: 'action 必须是 check / install / update' })
          const root = pstackRootOfCwd(String(body.cwd ?? ''))
          if (!root) return json(res, 400, { ok: false, error: '缺少会话目录 cwd' })
          const running = newestPstackJob(root)
          if (running && running.state === 'running') return json(res, 409, { ok: false, error: '已有 pstack 任务在进行中', job: running })
          for (const [id, j] of [...pstackJobs]) if (j.projectRoot === root && j.state !== 'running') pstackJobs.delete(id)
          if (pstackJobs.size > 40) for (const [id, j] of pstackJobs) { if (j.state !== 'running') pstackJobs.delete(id); if (pstackJobs.size <= 20) break }
          const job = { id: `pstack-${Date.now()}-${++pstackJobSeq}`, projectRoot: root, kind: action, state: 'running', percent: 0, message: '准备中…', startedAt: Date.now() }
          pstackJobs.set(job.id, job)
          void runPstackJob(job)
          return json(res, 200, { ok: true, job })
        }
        return json(res, 405, { ok: false, error: 'method not allowed' })
      }
      if (url.pathname !== ROUTE) return next()
      if (req.method === 'GET') {
        const cwd = url.searchParams.get('cwd') ?? ''
        const proj = readProjectConfig(cwd)
        if (!proj.gateDir) return json(res, 500, { ok: false, error: proj.error || 'project config unavailable', file: null, config: null })
        // 面板要展示「预设里有哪些规则」：返回本地所有预设的目录 + 当前预设 + 可安装来源。
        // 所有项目的面板结构一致：有预设的多列规则，没预设的也能从可安装来源选一个（保存时安装）。
        const wanted = typeof proj.raw?.preset === 'string' ? proj.raw.preset : 'none'
        const projectRoot = dirname(proj.gateDir)
        const presetDir = join(proj.gateDir, 'presets')
        const available = existsSync(presetDir) ? readdirSync(presetDir).filter((n) => existsSync(join(presetDir, n, 'preset.mjs'))) : []
        const elsewhere = (await discoverInstallablePresets(proj.gateDir)).filter((x) => !available.includes(x.id))
        const availableWithSource = [...available.map((id) => ({ id, from: 'this' })), ...elsewhere]
        // 预热并返回本地所有预设的目录（面板切换草稿预设时要能立刻预览规则，不是等保存刷新后才对）
        for (const id of new Set([...available, ...(wanted !== 'none' ? [wanted] : [])])) await warmPreset(projectRoot, id)
        const catalogs = {}
        for (const id of available) { const p = loadPreset(projectRoot, id); if (p) catalogs[id] = presetCatalog(p) }
        const preset = wanted !== 'none' ? loadPreset(projectRoot, wanted) : null
        const catalog = wanted !== 'none' ? (catalogs[wanted] ?? presetCatalog(preset)) : null
        // pstack 通用层：项目装了 pstack（且没 pstack:false）就生效，与预设无关。面板要把它列出来并算进总数。
        // 返回完整规则（含条件）而不是摘要：列表展开详情要和引擎实际判定一致。
        const pstackOn = proj.raw?.pstack !== false && existsSync(join(projectRoot, PSTACK_MARKER))
        const pstackGo = pstackOn && existsSync(join(projectRoot, 'go.mod'))
        const expandPstack = (obj) => JSON.parse(JSON.stringify(obj, (_k, v) => (typeof v === 'string' && projectRoot ? v.split('{{project}}').join(escapeRe(projectRoot)) : v)))
        const pstackLayer = pstackOn ? {
          rules: PSTACK_RULES.map((r) => ({ ...expandPstack(r), action: normalizeAction(r.action) })),
          invariants: PSTACK_INVARIANTS.map((i) => ({ ...expandPstack(i), compare: i.compare ?? 'baseline' })),
          turnGate: pstackGo,
        } : null
        // 能力注入的匹配表：有预设用预设自己的覆盖，否则用通用层 PSTACK。所有项目都返回，面板的 ⓘ 才有内容。
        const pstackTable = preset?.pstack ?? PSTACK
        return json(res, 200, { ok: true, file: join(proj.gateDir, GATE_FILE), config: proj.raw, catalog, catalogs, pstackLayer, pstackTable, pstack: pstackStatusOf(projectRoot), version: PLUGIN_VERSION, repo: PLUGIN_REPO, plugin: pluginStatusOf(), available, availableWithSource, presetLoaded: wanted === 'none' || Boolean(preset) })
      }
      if (req.method === 'PUT') {
        const { cwd, config: incoming } = JSON.parse(await readBody(req) || '{}')
        if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return json(res, 400, { ok: false, error: 'config 必须是对象' })
        const bad = Object.keys(incoming).filter((k) => !CONFIG_KEYS.has(k))
        if (bad.length) return json(res, 400, { ok: false, error: `未知配置键：${bad.join(', ')}` })
        const proj = ensureProjectConfig(String(cwd ?? ''))
        if (!proj.gateDir) return json(res, 500, { ok: false, error: proj.error || 'project config unavailable', file: null })
        // 面板是人在操作，允许改任何键（包括 protectGates / preset）；但写入内容仍走 Schema 归一，丢弃非法字段
        const normalized = readConfig(Config(incoming))
        // 选的是「别的项目里可安装的预设」：保存时把那个预设目录复制进本项目 .gate/presets/<id>/ 再启用。
        // 这样每个项目的预设选择器都有「使用预设」的入口；预设本身仍是项目资产（不是看别的项目目录 live 读取）。
        const wantedPreset = typeof normalized.preset === 'string' && normalized.preset !== 'none' ? normalized.preset : null
        if (wantedPreset && !existsSync(join(proj.gateDir, 'presets', wantedPreset, 'preset.mjs'))) {
          const src = (await discoverInstallablePresets(proj.gateDir)).find((x) => x.id === wantedPreset)
          if (!src) return json(res, 400, { ok: false, error: `预设 ${wantedPreset} 不在本项目里，也没有可安装的来源` })
          try {
            mkdirSync(join(proj.gateDir, 'presets'), { recursive: true })
            cpSync(join(src.from, '.gate', 'presets', wantedPreset), join(proj.gateDir, 'presets', wantedPreset), { recursive: true })
            audit({ ev: 'preset-install', via: 'panel', id: wantedPreset, from: src.from, to: join(proj.gateDir, 'presets', wantedPreset) })
            await warmPreset(dirname(proj.gateDir), wantedPreset)
          } catch (err) {
            return json(res, 500, { ok: false, error: `安装预设失败：${String(err?.message ?? err)}` })
          }
        }
        writeProjectConfig(proj.gateDir, normalized)   // writeProjectConfig 内部 compact：丢空数组/空对象，文件只留真正设置的内容
        audit({ ev: 'config-save', via: 'panel', file: join(proj.gateDir, GATE_FILE), keys: Object.keys(normalized) })
        return json(res, 200, { ok: true, file: join(proj.gateDir, GATE_FILE) })
      }
      return json(res, 405, { ok: false, error: 'method not allowed' })
    } catch (err) {
      return json(res, 500, { ok: false, error: String(err?.message ?? err) })
    }
  }), 'canal-gates: config route')

  if (ctx.tools) {
    ctx.effect(() => ctx.tools.register({
      name: 'gates_test',
      description: '试一次工具调用会不会被 canal-gates 拦（不执行该调用）：按当前生效的工具规则判定，返回会触发的规则与原因。写新规则前后都可以用它验证。',
      parameters: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: '工具名：bash / write / edit / apply_patch / read …' },
          command: { type: 'string', description: 'bash 的 command' },
          path: { type: 'string', description: 'file_path（write/edit）或 patch 里的文件路径' },
          content: { type: 'string', description: '写入内容、new_string 或整段 patch 文本' },
          cwd: { type: 'string', description: '会话工作目录；缺省用当前会话目录（据此找项目的 .gate/config.json）' },
        },
        required: ['tool'],
      },
      output: {
        schema: { type: 'object', required: ['summary', 'hits'], properties: { summary: { type: 'string' }, hits: { type: 'array', items: { type: 'object', required: ['id', 'action', 'reason'], properties: { id: { type: 'string' }, action: { type: 'string' }, reason: { type: 'string' }, conditional: { type: 'boolean' } } } } } },
        render: (_a, v) => textOut(v.summary),
      },
      async execute(args, exec) {
        const toolName = String(args?.tool ?? '')
        const sessionCwd = agentCwd(exec?.agent)
        const a = {}
        if (args?.command !== undefined) a.command = String(args.command)
        if (args?.path !== undefined) a.file_path = String(args.path)
        if (args?.content !== undefined) {
          if (toolName === 'apply_patch') a.input = String(args.content)
          else if (toolName === 'edit') a.new_string = String(args.content)
          else a.content = String(args.content)
        }
        const cwd = args?.cwd ? String(args.cwd) : sessionCwd
        const hits = trial(toolName, a, cwd)
        const summary = hits.length
          ? `会被拦（${hits.length} 条命中，第一条生效）：\n${hits.map((h) => `- [${h.action}] ${h.id}：${h.reason}${h.conditional ? '（另有前置条件，取决于本会话是否先做过匹配的调用）' : ''}`).join('\n')}`
          : '不会被拦：没有规则命中。'
        return { summary, hits }
      },
    }), 'canal-gates: gates_test')

    const editTool = {
      name: 'gates_edit',
      description: '管理当前项目的自定义门禁（写入 .gate/config.json，只对本项目生效）。action=list 列出全部（含预设，预设只能停用不能改）；add 新增；update 按 id 修改已有自定义规则（只传要改的字段）；remove 按 id 删除自定义规则。先 dryRun 给用户看草稿/变更，确认后 dryRun=false 保存。kind=rule 工具规则 / invariant 回合末不变式。add/update 必须带 example（用户说的那件事的典型调用）验证草稿真能拦住它。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'update', 'remove'], description: 'list=列出；add=新增；update=按 id 修改；remove=按 id 删除' },
          kind: { type: 'string', enum: ['rule', 'invariant'], description: 'rule=工具规则；invariant=回合末不变式' },
          sentence: { type: 'string', description: '用户的原话，用于返回里复述' },
          id: { type: 'string', description: 'update/remove 必填：目标规则的 id' },
          item: {
            type: 'object',
            description: 'add 时是完整规则；update 时只传要改的字段（未传的字段保持不变）',
            properties: {
              id: { type: 'string' }, reason: { type: 'string' }, action: { type: 'string', enum: ['deny', 'ask', 'warn'] },
              tools: { type: 'array', items: { type: 'string' } },
              cwdPattern: { type: 'string' }, commandPattern: { type: 'string' }, pathPattern: { type: 'string' }, argsPattern: { type: 'string' }, addedPattern: { type: 'string' },
              requires: { type: 'object', properties: { tools: { type: 'array', items: { type: 'string' } }, commandPattern: { type: 'string' }, pathPattern: { type: 'string' }, argsPattern: { type: 'string' } } },
              requiresScope: { type: 'string', enum: ['turn', 'agent'] },
              run: { type: 'string' }, compare: { type: 'string', enum: ['baseline', 'absolute'] },
            },
          },
          dryRun: { type: 'boolean', description: 'true（默认）只返回草稿/变更；false 保存到 .gate/config.json' },
          example: {
            type: 'object',
            description: '用户说的那件事的一次典型调用，add/update 时自动验证草稿真能拦住它（拦不住会报错并给修正建议）。强烈建议给。',
            properties: {
              tool: { type: 'string', description: '工具名：bash / write / edit / apply_patch' },
              command: { type: 'string', description: 'bash 命令' },
              path: { type: 'string', description: '文件路径' },
              content: { type: 'string', description: '写入内容' },
            },
          },
        },
        required: ['action'],
      },
      output: {
        schema: { type: 'object', required: ['summary', 'saved'], properties: { summary: { type: 'string' }, saved: { type: 'boolean' }, item: { type: 'object' } } },
        render: (_a, v) => textOut(v.summary),
      },
      async execute(args, exec) {
        const action = String(args?.action ?? 'add')
        const kind = args?.kind === 'invariant' ? 'invariant' : 'rule'
        const sessionCwd = agentCwd(exec?.agent)
        if (!sessionCwd) return { saved: false, summary: '拿不到当前会话目录，无法定位项目的 .gate/config.json。' }
        const proj = readProjectConfig(sessionCwd)
        if (!proj.gateDir) return { saved: false, summary: `项目配置初始化失败（${proj.error}）。` }
        const key = kind === 'rule' ? 'rules' : 'invariants'
        const gateFile = join(proj.gateDir, GATE_FILE)
        const head = args?.sentence ? `你说的：「${args.sentence}」\n` : ''
        const cur = () => readProjectConfig(sessionCwd).raw ?? {}
        const mine = () => (Array.isArray(cur()[key]) ? cur()[key] : [])
        const writeBack = (next) => writeProjectConfig(proj.gateDir, { ...cur(), [key]: next })
        const st = live(sessionCwd)
        const presetItems = kind === 'rule' ? (st.preset?.rules ?? []) : (st.preset?.invariants ?? [])
        const kindName = kind === 'rule' ? '规则' : '不变式'

        // ── list：先看再改 ──
        if (action === 'list') {
          const disabled = new Set(Array.isArray(cur().disableRules) ? cur().disableRules : [])
          const fmt = (r, from) => `- ${r.id} [${normalizeAction(r.action)}]${disabled.has(r.id) ? ' 🔇已停用' : ''}（${from}）${r.reason ? '：' + r.reason : ''}`
          const lines = [
            `${kindName}（项目 ${gateFile}）：`,
            ...mine().map((r) => fmt(r, '自定义')),
            ...presetItems.map((r) => fmt(r, '预设')),
            ...(!mine().length && !presetItems.length ? ['（无）'] : []),
            '预设规则不能改/删，只能用 disableRules 停用；想改预设的某一条：停用它，再 add 一条同 id 的自定义规则。',
          ]
          return { saved: false, summary: lines.join('\n') }
        }

        // ── remove ──
        if (action === 'remove') {
          const id = String(args?.id ?? '')
          const list = mine()
          const idx = list.findIndex((r) => r.id === id)
          if (idx < 0) {
            const isPreset = presetItems.some((r) => r.id === id)
            return { saved: false, summary: isPreset ? `${id} 是预设规则，不能删除；要让它不生效请用 disableRules 停用（面板或 /gates off）。` : `找不到自定义${kindName} ${id || '(未给 id)'}。先 action=list 看看有哪些。` }
          }
          const removed = list[idx]
          if (args?.dryRun !== false) return { saved: false, summary: `${head}将删除${kindName} \`${id}\`：\n${JSON.stringify(removed, null, 2)}\n确认后 dryRun=false 保存。删除后这件事就不再被拦。` }
          writeBack(list.filter((_, i) => i !== idx))
          audit({ ev: 'remove', kind, id, file: gateFile })
          clearWarnsOf(id)
          return { saved: true, summary: `${head}已删除 ${kind} \`${id}\`，立即生效。` }
        }

        // ── add / update 共用：组装目标规则 ──
        const isUpdate = action === 'update'
        let target, before = null
        if (isUpdate) {
          const id = String(args?.id ?? args?.item?.id ?? '')
          const list = mine()
          const idx = list.findIndex((r) => r.id === id)
          if (idx < 0) {
            const isPreset = presetItems.some((r) => r.id === id)
            return { saved: false, summary: isPreset ? `${id} 是预设规则，不能直接改；要改它：用 disableRules 停用，再 add 一条同 id 的自定义规则。` : `找不到自定义${kindName} ${id || '(未给 id)'}。先 action=list 看看有哪些。` }
          }
          before = list[idx]
          const patch = { ...(args?.item && typeof args.item === 'object' ? args.item : {}) }
          delete patch.id   // id 不可改
          target = { ...before, ...patch }
        } else {
          target = { ...(args?.item && typeof args.item === 'object' ? args.item : {}) }
        }
        // update 时 id 已存在是正常的：把「已存在」检查跳过（传入当前 id）
        const { item, errors } = validateItem(kind, target, sessionCwd, isUpdate ? before.id : undefined)
        if (errors.length) return { saved: false, summary: `草稿不能用，先改：\n${errors.map((e) => `- ${e}`).join('\n')}` }
        const draft = JSON.stringify(item, null, 2)
        // 语义自检：用 example 验证草稿真能拦住「用户说的那件事」——只验正则是不够的，模型常写出看着对其实拦不住的规则
        let probeNote = ''
        if (kind === 'rule' && args?.example && args.example.tool) {
          const ex = args.example
          const exArgs = {}
          if (ex.command !== undefined) exArgs.command = String(ex.command)
          if (ex.path !== undefined) exArgs.file_path = String(ex.path)
          if (ex.content !== undefined) { if (ex.tool === 'apply_patch') exArgs.input = String(ex.content); else if (ex.tool === 'edit') exArgs.new_string = String(ex.content); else exArgs.content = String(ex.content) }
          const hit = matcherHits(item, String(ex.tool), exArgs, sessionCwd, audit, st.project)
          if (hit !== true) {
            const hints = []
            if (ex.tool === 'bash' && item.pathPattern && !item.commandPattern) hints.push('bash 命令匹配要用 commandPattern（pathPattern 只匹配 write/edit 的 file_path，对 bash 的 rm/sed 不生效）')
            if (item.tools && !item.tools.includes(String(ex.tool))) hints.push(`规则限定了 tools=${JSON.stringify(item.tools)}，但示例是 ${ex.tool}`)
            if (String(ex.tool) === 'bash' && item.commandPattern && !new RegExp(item.commandPattern).test(String(ex.command ?? ''))) hints.push(`commandPattern 不匹配示例命令「${ex.command}」`)
            return { saved: false, item, summary: `${head}❌ 草稿拦不住你说的那件事（示例：${ex.tool} ${ex.command ?? ex.path ?? ''}）。\n${hints.length ? hints.map((h) => `- ${h}`).join('\n') : '- 检查匹配条件是否写对'}\n\n当前草稿：\n${draft}\n改正后再试。` }
          }
          probeNote = `\n✅ 已验证：草稿能拦住示例「${ex.tool} ${ex.command ?? ex.path ?? ''}」。`
        } else if (kind === 'rule') {
          probeNote = '\n⚠️ 没给 example，未验证草稿是否真能拦住你说的那件事（建议给一个典型调用）。'
        }
        if (args?.dryRun !== false) {
          const diff = isUpdate ? `修改前：\n${JSON.stringify(before, null, 2)}\n\n修改后：\n${draft}` : draft
          return { saved: false, item, summary: `${head}将${isUpdate ? '修改' : '新增'}${kindName} \`${item.id}\`：\n${diff}${probeNote}\n确认后 dryRun=false 保存。` }
        }
        const list = mine()
        const next = isUpdate ? list.map((r) => (r.id === item.id ? item : r)) : [...list, item]
        writeBack(next)
        audit({ ev: isUpdate ? 'update' : 'add', kind, id: item.id, file: gateFile })
        clearWarnsOf(item.id)   // 改了规则，旧的 warn 提醒作废
        return { saved: true, item, summary: `${head}已${isUpdate ? '修改' : '保存'}并生效（仅当前项目）：${kind} \`${item.id}\`${probeNote}\n写入 ${gateFile}\n想撤回：面板里删除，或用 disableRules。` }
      },
      }
      ctx.effect(() => ctx.tools.register(editTool), 'canal-gates: gates_edit')
    // 兼容旧名：gates_add 等价于 gates_edit action=add
    ctx.effect(() => ctx.tools.register({
      name: 'gates_add',
      description: '（兼容别名）等同 gates_edit action=add。给当前项目新增一条自定义门禁，先 dryRun 起草给用户看，确认后 dryRun=false 保存。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['rule', 'invariant'] },
          sentence: { type: 'string' },
          item: { type: 'object' },
          dryRun: { type: 'boolean' },
          example: { type: 'object' },
        },
        required: ['kind', 'item'],
      },
      output: { schema: { type: 'object', required: ['summary', 'saved'], properties: { summary: { type: 'string' }, saved: { type: 'boolean' } } }, render: (_a, v) => textOut(v.summary) },
      async execute(args, exec) { return editTool.execute({ ...args, action: 'add' }, exec) },
    }), 'canal-gates: gates_add (alias)')
  }
  // 6) pstack 版本监测：每 24h 只「检查」上游版本（不发下载请求、不安装——安装/更新由用户在 pstack 页面点按钮触发）。
  //    结果缓存到 $DSH_HOME/canal-gates-pstack-status.json；面板读它显示「有更新」按钮。
  ctx.effect(() => {
    const env = process.env
    if (['0', 'false', 'off', 'no'].includes(String(env.CANAL_GATES_PSTACK_AUTO ?? '1').toLowerCase())) return () => {}
    const interval = Number(env.CANAL_GATES_PSTACK_INTERVAL_MS ?? 24 * 60 * 60 * 1000)
    if (!Number.isFinite(interval) || interval <= 0) return () => {}
    const initial = Number(env.CANAL_GATES_PSTACK_INITIAL_DELAY_MS ?? 30000)
    let stopped = false
    let timer = null
    const dueMs = () => {
      let soonest = Infinity
      for (const p of pstackProjects) { const c = pstackCheckCache.get(p); const delta = (c?.checkedAt ?? 0) + interval - Date.now(); if (delta < soonest) soonest = delta }
      return soonest === Infinity ? interval : Math.max(0, soonest)
    }
    const schedule = (delay) => { if (stopped) return; if (timer) clearTimeout(timer); timer = setTimeout(tick, Math.max(0, delay)); timer.unref?.() }
    const tick = async () => {
      timer = null
      if (stopped) return
      for (const project of [...pstackProjects]) {
        if (stopped) break
        const c = pstackCheckCache.get(project)
        if (c?.checkedAt && Date.now() - c.checkedAt < interval) continue
        await checkPstackForProject(project)
      }
      if (!stopped) schedule(dueMs())
    }
    pstackCheckKick = () => { if (!stopped) schedule(Math.min(dueMs(), interval)) }
    timer = setTimeout(tick, Math.min(Number.isFinite(initial) && initial >= 0 ? initial : 30000, dueMs()))
    timer.unref?.()
    return () => { stopped = true; if (timer) clearTimeout(timer); pstackCheckKick = null }
  }, 'canal-gates: pstack-checker')
  say('info', `[canal-gates] 已加载：门禁配置按项目读取（<项目根>/.gate/config.json），找不到时在会话目录自动初始化；预设从项目 .gate/presets/ 加载`)
  // 启动即预热当前进程目录所在项目的预设（配置里引用了的话）：预设模块是异步 import 的，提前开始，
  // 会话的第一次判定就不用等。其它项目在第一次读到它的配置时再预热（见 readProjectConfig）。
  try {
    const boot = ensureProjectConfig(process.cwd())
    const wanted = typeof readProjectConfig(process.cwd()).raw?.preset === 'string' ? readProjectConfig(process.cwd()).raw.preset : ''
    if (wanted && wanted !== 'none') void warmPreset(boot.gateDir ? dirname(boot.gateDir) : '', wanted)
  } catch { /* 预热失败不影响启动 */ }
}

export default { name, inject, Config, apply }
