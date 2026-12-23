// pstack 能力（按提示词自动匹配 + 全文注入）的独立模块。
// 不依赖 DSH / canal-gates 的插件运行时：只读文件系统 + 正则，可单独 import 使用（package.json 的 "./pstack-capability" 导出）。
// 同属 pstack 能力域的还有 pstack-rules.mjs（匹配表）、pstack-layer.mjs（pstack 派生的预设门禁）、pstack-update.mjs（版本监测与更新）；
// index.mjs 只负责把这里的 capsText 结果拼进系统提示，不拥有匹配逻辑。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const CAPS_HEAD = '### pstack 能力（按本条提示词自动注入；原文里的 Claude Code 适配说明只适用于 Claude Code，在 DSH 里按本仓库的工具名理解）'
export const INDEX_HINT = '需要时用 read 读 .agents/skills/pstack/upstream/skills/<name>/SKILL.md'

/** 项目自带的 pstack 能力目录。 */
export const pstackSkillsDir = (cwd) => join(cwd, '.agents', 'skills', 'pstack', 'upstream', 'skills')
/** 项目自带的 pstack 约束入口文件。 */
export const pstackConstraintFile = (cwd) => join(cwd, '.agents', 'skills', 'pstack', 'SKILL.md')

/**
 * 按规则表匹配提示词：按 rules 顺序，命中即把 skills 去重追加；prompt 为空返回 []。
 * @param {Array<{label: string, pattern: string, skills: string[]}>} rules pstack-rules.mjs 的 PSTACK.rules 或预设覆盖
 * @param {string} prompt 用户本条提示词
 * @param {{compilePattern?: (pattern: string) => RegExp | null | undefined, onBadPattern?: (rule: object, error: unknown) => void}} [opts]
 *   compilePattern 返回 null/undefined 表示这条正则非法（跳过，不中断其它规则）
 * @returns {{name: string, label: string}[]}
 */
export function matchPstackCapabilities(rules, prompt, opts = {}) {
  const { compilePattern, onBadPattern } = opts
  const hits = []
  const seen = new Set()
  if (!prompt) return hits
  for (const rule of rules ?? []) {
    let re
    try { re = compilePattern ? compilePattern(rule.pattern) : new RegExp(rule.pattern) } catch (error) { if (onBadPattern) onBadPattern(rule, error); continue }
    if (!re || !re.test(prompt)) continue
    for (const name of rule.skills ?? []) if (!seen.has(name)) { seen.add(name); hits.push({ name, label: rule.label }) }
  }
  return hits
}

const pstackTextCache = new Map()
/**
 * 读 pstack 约束入口文本：项目自带 .agents/skills/pstack/SKILL.md 优先（按 mtime/size 重读），其次预设声明的 constraintsFile，最后 fallback。
 * 不存第二份事实：项目目录里有就直接读。
 */
export function readPstackText(cwd, { constraintsFile, fallback } = {}) {
  const candidates = []
  if (typeof cwd === 'string' && cwd) {
    candidates.push(pstackConstraintFile(cwd))
    if (constraintsFile) candidates.unshift(join(cwd, constraintsFile))
  }
  for (const file of candidates) {
    try {
      const s = statSync(file)
      const key = `${s.mtimeMs}:${s.size}`
      const hit = pstackTextCache.get(file)
      if (hit?.key !== key) {
        const text = readFileSync(file, 'utf8').trim()
        pstackTextCache.set(file, { key, text })
        return text
      }
      return hit.text
    } catch { /* 这个位置没有，试下一个 */ }
  }
  return fallback ?? ''
}

/**
 * 创建一个 pstack 能力源（带按文件 mtime/size 的读缓存；缓存属于这个实例，不是全局状态）。
 * @param {{compilePattern?: (pattern: string) => RegExp | null | undefined, debug?: (line: string) => void}} [opts]
 */
export function createPstackCapabilitySource(opts = {}) {
  const { compilePattern, debug = () => {}, onBadPattern } = opts
  const skillCache = new Map()
  const projSkillIdxCache = new Map()

  /** 读一个 skill 的正文（去掉 frontmatter）：预设声明的 skillsDir 优先，其次项目自带 pstack，最后预设内嵌 texts。 */
  const readSkill = (name, cwd, st) => {
    const skillDirs = []
    if (cwd) {
      if (st?.preset?.skillsDir) skillDirs.push(join(cwd, st.preset.skillsDir))
      skillDirs.push(pstackSkillsDir(cwd))
    }
    for (const dir of skillDirs) {
      const file = join(dir, name, 'SKILL.md')
      try {
        const s = statSync(file)
        const key = `${s.mtimeMs}:${s.size}`
        if (skillCache.get(file)?.key !== key) {
          const raw = readFileSync(file, 'utf8')
          const fm = /^---\n[\s\S]*?\n---\n?/.exec(raw)
          skillCache.set(file, { key, body: (fm ? raw.slice(fm[0].length) : raw).trim() })
        }
        return skillCache.get(file).body
      } catch { /* 这个位置没有 → 试下一个 */ }
    }
    return st?.skills?.texts?.[name] ?? ''
  }

  /** 这条提示词命中的 pstack 能力：按预设 pstack.rules 的顺序，去重。 */
  const matchCaps = (st, prompt) => matchPstackCapabilities(st?.pstack?.rules, prompt, { compilePattern, onBadPattern })

  /** 项目自带的 pstack 能力索引：扫 .agents/skills/pstack/upstream/skills/<name>/SKILL.md 的 frontmatter（按 mtime/size 缓存）。 */
  const projectSkillIndex = (cwd) => {
    const dir = cwd ? pstackSkillsDir(cwd) : ''
    if (!dir) return []
    let names = []
    try { names = readdirSync(dir) } catch { return [] }
    const out = []
    for (const name of names) {
      const file = join(dir, name, 'SKILL.md')
      try {
        const s = statSync(file)
        const key = `${s.mtimeMs}:${s.size}`
        let entry = projSkillIdxCache.get(file)
        if (entry?.key !== key) {
          const raw = readFileSync(file, 'utf8')
          const fm = /^---\n([\s\S]*?)\n---/.exec(raw)
          const meta = fm ? fm[1] : ''
          const pick = (k) => {
            const m = new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(meta)
            return m ? m[1].trim().replace(/^["'](.*)["']$/, '$1') : ''
          }
          entry = { key, item: { name: pick('name') || name, description: pick('description') } }
          projSkillIdxCache.set(file, entry)
        }
        out.push(entry.item)
      } catch { /* 不是目录或没有 SKILL.md */ }
    }
    return out.sort((x, y) => x.name.localeCompare(y.name))
  }

  /**
   * 拼出要注入系统提示的 pstack 能力段。off 返回 ''；index 只注入索引；auto = always 全文 + 命中全文 + 其余索引。
   * @param st derive() 后的状态：{ pstackMode, pstack: {always, rules}, skills: {index, texts}, preset? }
   */
  const capsText = (st, cwd, prompt) => {
    if (st.pstackMode === 'off') return ''
    // 能力索引是 pstack 自己的（通用层），不依赖预设：预设包带了就用它的，否则扫项目自带的 pstack 能力目录
    const index = st.skills.index.length ? st.skills.index : projectSkillIndex(cwd)
    if (!index.length) return ''
    const out = [CAPS_HEAD]
    if (st.pstackMode === 'index') {
      debug(`pstack mode=index prompt=${JSON.stringify(prompt.slice(0, 160))} matched=(suppressed)`)
      out.push(`#### 全部能力索引（${INDEX_HINT}）`, ...index.map((s) => `- ${s.name}：${s.description}`))
      return out.join('\n')
    }
    const always = st.pstack.always.filter((n) => readSkill(n, cwd, st))
    const matched = matchCaps(st, prompt).filter((h) => readSkill(h.name, cwd, st))
    debug(`pstack mode=auto prompt=${JSON.stringify(prompt.slice(0, 160))} matched=${matched.map((h) => `${h.name}←${h.label}`).join(',') || '(none)'}`)
    if (always.length) out.push('#### 必用原则（全文，每条提示词都注入）', ...always.map((n) => `##### ${n}\n${readSkill(n, cwd, st)}`))
    const extra = matched.filter((h) => !always.includes(h.name))
    if (matched.length) out.push(`#### 本条提示词命中（${matched.map((h) => `${h.name} ← ${h.label}`).join('；')}）`, ...extra.map((h) => `##### ${h.name}\n${readSkill(h.name, cwd, st)}`))
    const skip = new Set([...always, ...matched.map((h) => h.name)])
    out.push(`#### 其余能力索引（${INDEX_HINT}）`, ...index.filter((s) => !skip.has(s.name)).map((s) => `- ${s.name}：${s.description}`))
    return out.join('\n')
  }

  return { readSkill, matchCaps, projectSkillIndex, capsText }
}
