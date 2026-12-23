// 生成通用 pstack 副本（插件内置，供「项目没装 pstack 就自动装」用）：
//   pstack/SKILL.md      —— 通用入口：12 条必用原则全文（从 upstream/skills/<name>/SKILL.md 拼，不手抄）+ 索引说明
//   pstack/upstream/     —— Poteto pstack 0.15.51 原文（MIT，LICENSE 保留）
// canal 的 SKILL.md 是它自己改写的（含 Go/ORM/flow 业务约束），不是通用入口，不复制它。
// 用法：node scripts/build-pstack-bundle.mjs <canal 仓库根>
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const src = process.argv[2]
if (!src) { console.error('用法：node scripts/build-pstack-bundle.mjs <含 .agents/skills/pstack 的仓库根>'); process.exit(1) }
const from = join(src, '.agents/skills/pstack')
const to = new URL('../pstack/', import.meta.url).pathname
const { PSTACK } = await import(new URL('../pstack-rules.mjs', import.meta.url).href)

rmSync(to, { recursive: true, force: true })
mkdirSync(to, { recursive: true })
cpSync(join(from, 'upstream'), join(to, 'upstream'), { recursive: true })

const skill = (name) => readFileSync(join(from, 'upstream/skills', name, 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim()
const body = PSTACK.always.map((n) => `##### ${n}\n${skill(n)}`).join('\n\n')
const index = PSTACK.rules.flatMap((r) => r.skills)
  .filter((n, i, a) => a.indexOf(n) === i && !PSTACK.always.includes(n))
  .sort()
  .map((n) => `- ${n}`)
  .join('\n')

writeFileSync(join(to, 'SKILL.md'), `---
name: pstack
description: 项目开发约束（源自 Poteto 的 pstack 0.15.51，MIT）。开发前先读本文件；12 条必用原则每条提示词都注入，其余能力按提示词内容自动带上。canal-gates 据此开启 pstack 通用门禁层。
---

# pstack —— 开发约束

> 本文件由 canal-gates 自动安装（项目没有 pstack 时）。原文在 \`upstream/skills/<name>/SKILL.md\`、\`upstream/docs/\`、\`upstream/agents/\`，LICENSE 完整保留。
> 下面 12 条是必用原则（每条提示词都注入全文）；末尾是其余能力索引，需要时用 read 读对应 SKILL.md。

${body}

#### 其余能力索引（需要时用 read 读 upstream/skills/<name>/SKILL.md）
${index}
`)
console.log(`built ${to}: SKILL.md ${readFileSync(join(to, 'SKILL.md'), 'utf8').length} chars, upstream skills copied`)
