# pstack-capability.mjs — pstack 能力（自动匹配 + 全文注入）独立模块

原先把 pstack 的能力匹配 / 全文注入写在 `index.mjs` 的宿主闭包里（依赖 `ctx`、`audit`、`compile`）。
现在这块逻辑整体搬到本模块：只依赖 `node:fs` / `node:path`，可以单独 `import`，不再依赖 DSH 运行时或 canal-gates 的门禁状态。
`index.mjs` 只剩一处调用：`createPstackCapabilitySource(...).capsText(st, cwd, prompt)` 把结果拼进系统提示。

## 导出

| 导出 | 用途 |
|---|---|
| `CAPS_HEAD` / `INDEX_HINT` | 注入段的固定标题与「需要时 read …」提示（测试与宿主共用，避免两处字符串漂移） |
| `matchPstackCapabilities(rules, prompt, opts?)` | **纯函数**：按 `rules` 顺序做正则匹配，命中的 `skills` 去重追加为 `{name,label}`。`prompt` 为空返回 `[]`。`opts.compilePattern` 可注入宿主的正则编译（返回 `null` 表示非法，跳过该规则）；`opts.onBadPattern(rule,error)` 用于审计。 |
| `readPstackText(cwd, {constraintsFile, fallback})` | 读 pstack 约束入口：`constraintsFile`（相对 cwd）→ 项目自带 `.agents/skills/pstack/SKILL.md` → `fallback`。按 `mtime/size` 缓存；不存第二份事实。 |
| `createPstackCapabilitySource({compilePattern, debug, onBadPattern})` | 创建带读缓存的实例，返回 `{readSkill, matchCaps, projectSkillIndex, capsText}`（与旧宿主内函数同形）。 |
| `pstackSkillsDir(cwd)` / `pstackConstraintFile(cwd)` | 项目内 pstack 约定路径（`.agents/skills/pstack/upstream/skills` / `…/SKILL.md`）。 |

`capsText(st, cwd, prompt)`：
- `st.pstackMode === 'off'` → `''`；`'index'` → 只注入 60 条「name：description」索引；
- `'auto'` → `st.pstack.always` 全文（每条提示词）+ `matchCaps(st, prompt)` 命中的 skill 全文 + 其余索引；同一 skill 只出现一次。
- 索引优先用 `st.skills.index`（预设内嵌），否则 `projectSkillIndex(cwd)` 扫项目 `.agents/skills/pstack/upstream/skills`。
- `readSkill` 优先 `st.preset.skillsDir`，再项目自带 pstack，最后 `st.skills.texts[name]`（去掉 frontmatter）。
- 模块内缓存属于 `createPstackCapabilitySource` 实例（`Map(file → {key,body})`），不是全局可变状态。

## 相关文件

- `pstack-rules.mjs`：匹配表 `PSTACK { always: 12 条必用原则 id, rules: 44 条 {label,pattern,skills} }`。44 条规则 + 12 条 always = 覆盖上游全部 60 个 skill（2026-12-24）。
- `pstack-layer.mjs`：pstack 派生的**预设门禁**（5 条工具规则 + 3 条回合末不变式 + 回合门禁参数）。
- `pstack-update.mjs`：版本读取 / 上游检查 / 下载校验 / 原子更新（见文件头注释）。
- `index.mjs`：宿主只负责把 `capsText` 拼进 `canal-gates:rules` 动态系统提示段，并按 `agent/pre-step` 记下用户提示词。

## 真实证据（2026-12-24）

- `node selftest/pstack-all-skills.mjs` → **86 PASS / 0 FAIL**：逐个 60 个 skill 用真实 `capsText`（真实读 `.agents/skills/pstack/upstream/skills` 的 SKILL.md）断言 `##### <name>` 全文注入 + 正文前 80 字匹配 + 只注入一次；另有 12 条误匹配反例、index/off 模式、`projectSkillIndex` 60 条、纯函数 `matchPstackCapabilities` 的顺序/去重/非法正则跳过。
- `node selftest/smoke.mjs` → **295 PASS / 1 FAIL**（唯一失败是真实 canal 仓库的 `inv-go-md-twin`：`old/sys/orm` 下 100 个 `.go` 缺同名 `.md`，与本模块无关，改动前基线即如此）。

## 未验证边界

- 模块只做正则匹配与文件读取；`st` 的结构由 `index.mjs` 的 `derive()` 产生，本模块不校验它。
- `matchCaps` 的 `compilePattern` 在宿主传 `compile(p, audit)`，非法正则由宿主 `audit` 记账后返回 null（本模块跳过该规则继续后面的规则）。
