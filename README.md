# canal-gates

通用的 DeepSeek Harness 门禁插件。**规则属于项目**：每个项目在自己的 `.gate/config.json` 里写规则，或引用项目自带的预设（`.gate/presets/<id>/`）。插件不内置任何预设；Canal 自带的 `.gate/presets/canal/` 是 Canal 仓库里的一份预设（Canal 是产品名，不是某个普通项目名）。

> **DSH 0.4 启用后整个 DSH 卡死/“断网”的根因与修复（2026-12-24）**：根因不是 0.4 的 API 变了，而是 `/__canal-gates/config` 的 GET 里会同步 `readdirSync(~/Desktop/Project)` 找其他项目的“可安装预设”；在 macOS 上对 `~/Desktop` 的目录读取会被桌面隐私保护或 iCloud 卡住，同步调用直接把 DSH 主线程事件循环冻死（隔离 Web 服务已复现：进程采样停在 `scandir/open`，所有 HTTP 请求超时）。修复：跨项目预设扫描**默认关闭**，只有显式设置 `CANAL_GATES_PRESET_ROOTS`（冒号分隔）才在独立 worker 线程里限时扫描，超时当作没有可安装来源；系统提示词组装也改为只读（不再在 `systemPrompt.section` 回调里初始化 `.gate` 或复制 pstack，初始化改到 `agent/inbox/inserted`）。0.4.0-alpha.1 隔离验证：Web 页面加载后 index/config 接口毫秒级响应；smoke 296 PASS / smoke-invariants 65 PASS / gate-matrix 22 PASS。

三类门禁，都用 DSH 官方给插件留的钩子，不改 DSH。每条预设都对着仓库里真实犯过的错（`lessons_learned_error.md` 的 ERR-xxx）：

| 门禁 | 钩子 | 做什么 |
|---|---|---|
| 工具门禁 | `tools/pre-execute`（allow / deny / ask） | 每次工具调用前判定；拒绝时把 `reason` 给模型 |
| 回合门禁 | `agent/turn-stopping` | 回合即将结束时，如果"改了代码没验证"，`agent.steer()` 塞一条输入，回合不关、再跑一步 |
| 回合末不变式 | `agent/turn-stopping` | 验证通过后，在仓库里跑只读命令（`git status` / `find` / `grep` …），**本轮新增了输出**就不许停。不依赖工具参数，bash 里的 `sed -i` / `mv` / `git checkout` 绕过路径规则也能抓到 |

## 安装

```text
Plugins → 添加插件 → /Users/code/Desktop/Project/dsh-plugins/canal-gates
```

或让 agent 调 `plugin_manager install_bundle`。装完打 `/gates` 看生效规则与统计。

## 配置：项目根目录的 `.gate/config.json`

**门禁属于项目，不属于 profile。** 每个项目在自己的根目录放一份 `.gate/config.json`，引擎按会话 cwd 逐级向上找最近的 `.gate` 目录来加载它：

- **项目隔离**：A 项目的规则不会约束 B 项目；项目规则也不用再写 `cwdPattern`，天然只在本项目生效。
- **改文件即生效**：面板保存、`gates_add`、手工编辑都直接写这个文件，下一次工具调用/回合检查/系统提示就按新配置走，不用重载插件。2026-12-22 线上实测：改 `preset` 后系统提示立刻列出 11 条预设规则。
- **自动初始化**：会话目录向上找不到 `.gate` 时，引擎在 cwd 建 `.gate/config.json`（`preset: none`，空门禁）。想用预设就自己放一份到 `.gate/presets/` 并在配置里选它。
- **旧配置迁移**：profile 里残留的 `canal-gates` 配置在首次初始化某项目时自动写进该项目的文件并记审计；profile 不再保存门禁配置。
- **预设不写死路径**：预设里的 `cwdPattern`/`pathPattern` 用 `{{project}}` 占位符，匹配时展开为 `.gate` 所在目录，同一份预设在哪个项目就管哪个项目。

**界面**：输入框下方状态栏最右的「门禁 N 条 · 开」药丸按钮（`conversation.composer.dock`）→ 打开完整编辑器；Plugins → canal-gates 的 bundle 页显示同一个编辑器。面板顶部显示当前项目的配置文件路径。预设规则/不变式逐条开关、自定义规则/不变式增删改、自定义约束、回合门禁参数、`preset` / `protectGates` / `failOpen` / `log` 都在里面。**保存只对本项目生效**，不用刷新页面，也不用重启。

浏览器不能直接写文件，所以面板经 DSH 自己的 Web 服务器走 `GET/PUT /__canal-gates/config`（`webserver/request` waterfall），由 Host 读写项目文件。

**也可以直接写文件**（JSON，只写要设的键）：

```json
{
  "preset": "canal",
  "disableRules": ["commit-needs-consent"],
  "rules": [
    {
      "id": "no-touch-docs",
      "tools": ["write", "edit", "apply_patch"],
      "pathPattern": "^docs/",
      "action": "deny",
      "reason": "docs 目录不许 agent 改。"
    }
  ],
  "turnGate": { "maxSteersPerTurn": 3},
  "constraints": ["先写可证伪的验收判据，再改代码。"],
  "failOpen": true,
  "log": true
}
```

路径模式写**相对于项目根**的路径（如 `^docs/`），或用 `{{project}}` 表示项目根的绝对路径。写文件前引擎会丢掉空数组/空对象，文件里只留真正设置的内容。

### 一条规则

```yaml
- id: verify-before-commit        # 唯一
  enabled: true                   # 关掉即不生效
  tools: [bash]                   # 作用的工具名；缺省=任意
  cwdPattern: '^/path/to/repo$'   # 只对会话工作目录命中的调用生效（面板里可选「全部目录 / 仅当前目录（自动填入当前会话目录）/ 指定目录」）；缺省=不限
  commandPattern: '\bgit\s+commit\b'   # 匹配 bash 的 command
  pathPattern: '_test\.go$'            # 匹配 file_path / path / target，以及 apply_patch 里的文件行
  argsPattern: 'foo'                   # 匹配整个参数 JSON（兜底）
  addedPattern: 'expr\.Raw\('          # 只匹配本次改动新增的代码行（apply_patch 的 + 行、edit 的 new_string、write 的 content；不含 // 与 -- 注释行）
  requires:                            # 前置条件：必须先成功发生过匹配的调用，否则触发
    tools: [bash]
    commandPattern: '\bgo\s+(vet|run)\b'
  requiresScope: turn             # turn=本轮内；agent=整个会话
  requiresSamePath: true          # 前置调用必须与本次改动包含同一路径（read A 不能改 B）
  applyToDelete: false            # 删除时也适用（fs/delete-intent）：只给保护「文件必须存在」的规则开（如 orm-readonly）；默认关，删掉违规文件多半是修复
  action: deny                    # deny=拒绝；ask=交用户审批（无审批支持时等同 deny）；warn=只记录 + 下一轮提示，不拦（灰度观察）
  reason: '给模型/用户看的原因'
```

语义：一条规则的**所有**给出的条件都命中（AND），才"适用"；适用且前置条件不满足，才"触发"。规则按顺序判定，第一条触发的生效。非法正则的规则整体跳过并记日志。
内容类规则优先用 `addedPattern` 而不是 `argsPattern`：上下文里出现的旧写法不误伤，只有"这次改动新增了它"才拦。

### 回合门禁的全部键

```yaml
turnGate:
  enabled: true
  modifyTools: [write, edit, apply_patch]   # 哪些工具算"改了代码"
  modifyPathPattern: '\.(go|go\.mod|sql)$'   # 只有改动路径命中的才算；缺省=所有路径（canal 预设只认 Go/DDL：改文档不要求验证）
  verifyPattern: '(?:^|[;&|]+\s*)(?:[A-Za-z_][A-Za-z0-9_]*=[^;&|]*?\s+)*(?:\S+/)?go\s+run\b' # echo go run 不算
  tasks:                                    # 有序续步任务列表：每条有 id / 内容 / enabled 开关
    - id: run-go
      instruction: '先跑真实 go run 验证并贴出结果'
      enabled: true
    - id: check-evidence
      instruction: '再核对证据并清理临时缓存'
      enabled: true
  maxSteersPerTurn: 2                       # 每回合最多续几次，防死循环
```

**续步任务的逻辑和其他列表完全一致**：每条任务是一个带 `id`、`instruction`、`enabled` 的条目——「续步任务」页每行显示 **序号 · 启用开关 · 内容（点开看详情）· 编辑 · 删除**，右上角「新增续步任务」进独立表单（id 格式与唯一性校验 + 内容非空校验 + 取消/确定），改完点底部「保存」才生效。`enabled: false`（或在行上关掉开关）的任务保留在列表里，但续步时**不会发给模型**；续步只把启用的任务按列表顺序重排编号（`1. … 2. …`）一起发送。为防误删空，最后一条任务的删除按钮禁用；全部停用时给一条兜底提醒而不是发空清单。

旧的单条 `message` 和字符串数组写法（`- '任务文本'`）仍可读取，会自动迁移为 `{ id: 'task-N', instruction: '任务文本', enabled: true }`。「回合门禁」页只放启用、改动工具/路径、验证正则和最多续步次数。只写要改的键，其余沿用预设——三层合并 `默认 ← 预设 ← 用户`，用户层里没写的键和空数组都不算。回合末按仓库真实状态核对：写进仓库又删掉/还原的文件不算改动。

### 回合约定：回合开始前先交代做什么，结束逐项验收（`turnChecks`）

「禁止类」规则管的是**不许做什么**；`turnChecks` 管的是**必须先做什么**。只要配置了启用的 `turnChecks`（不要求 `turnGate.enabled` 开着），每次模型组装的运行时上下文都会带上 `canal-gates:turn-contract` 清单：要求 AI **先完成监测和约定，再开始修改**；回合结束时插件逐项验收，没完成就续步不许结束（与回合门禁共用 `maxSteersPerTurn` 上限，到上限后放行防死循环）。

每条约定有三种类型（面板独立的 **「回合约定」页**可视化增删改、开关；不会和回合门禁参数或续步任务挤在一页）：

| `kind` | 做什么 | 怎么判定完成 |
|---|---|---|
| `tool`（前置工具监测） | 要求先成功执行某类工具调用，例如先 `read` 监测报告、先 `skill` 加载 pstack、先 `bash` 跑环境检查 | 按 `tools` / `commandPattern` / `pathPattern` / `argsPattern` 匹配成功的工具记录。`beforeEdit: true`（默认）要求**改代码之前**完成，未完成时 `write`/`edit`/`apply_patch` 在执行前直接拒绝；`beforeEdit: false` 则要求本回合内完成，回合末核对 |
| `command`（验收命令） | 回合末在会话目录跑一条只读验收命令 | `pattern` 命中 stdout 即通过（未给 `pattern` 时 stdout 非空即通过） |
| `instruction`（语言约束） | 自然语言约束，例如「结尾必须写明未验证边界」「只改本需求相关文件并列出改动清单」 | 已注入回合清单要求自觉遵守；若配了 `evidencePattern`，本轮模型回复必须命中该正则（例如在回复里写出指定格式的结论），否则回合末续步要求补证。未配 `evidencePattern` 的纯语言约束属于提示注入型，不空转拦截，UI 会明确标出 |

```yaml
turnChecks:
  - id: check-env-first
    kind: tool
    instruction: 动手前先读取环境监测结果
    tools: [read]
    pathPattern: 'env-report\.json$'
    beforeEdit: true
    cwdPattern: '^/Users/code/Desktop/Project/canal$'
  - id: tests-green
    kind: command
    instruction: 收尾前确认探针标记为通过
    run: 'cat /tmp/canal-check.status 2>/dev/null'
    pattern: '^PASS$'
  - id: report-boundaries
    kind: instruction
    instruction: 回复里必须写明未验证边界
    evidencePattern: '未验证边界'
```

单独静音一组用 `/gates off turn-checks`（恢复 `/gates on turn-checks`），静音单条用 `/gates off <id>`。

### 主人开关：`/gates off|on`

门禁只约束 **agent 的工具调用**；你自己编辑文件、跑 git 不受任何影响。要让 agent 这次破例，在输入框打：

| 命令 | 效果 |
|---|---|
| `/gates` | 看规则、静音状态、拦截统计 |
| `/gates off` | 全部静音（含回合门禁） |
| `/gates off orm-readonly` | 只静音一条规则/不变式（id 通用），例如这次就是要让 agent 改 `sys/orm` |
| `/gates off turn-gate` | 只关回合门禁 |
| `/gates off turn-checks` | 只关回合约定（turnChecks）清单 |
| `/gates on [目标]` | 恢复 |

静音记在 `~/.dsh/canal-gates.state.json`，重启也在；想永久去掉一条规则用配置里的 `disableRules`。

### 调试

`CANAL_GATES_DEBUG=1`（DSH 进程环境变量）逐规则打印判定；pstack 能力分配也打印 prompt 摘要、命中能力或 `(none)`，index 模式标明抑制命中。日志 `~/.dsh/canal-gates.log` 每条判定一行（参数截断到 4KB；超过 256KB 轮转为 `.1` 保留上一代）。

### 在 CI 里跑不变式

```yaml
- run: npx canal-gates check --json   # 退出码 0 全过 / 1 有违规 / 2 配置错误
```

`canal-gates check [项目根]` 读 `.gate/config.json`，跑全部活跃不变式（pstack 通用层 + 预设 + 自定义，去掉 `disableRules`）。它看**全量**，回合末只看**本轮新增**，所以 CI 可能报出旧账——那是修的机会。`--list` 只列不跑。

### 自测

```bash
cd /path/to/canal-gates
npm test                               # 一键跑下列全部检查，原始输出写到 docs/verification/2026-12-22-config-closure/selftest.out
node -e "import('./index.mjs')"       # 导入烟测：--check 查不出 import 错误（2026-12-22 栽过一次）
node selftest/smoke.mjs              # 规则引擎 / 回合门禁 / 开关（假 ctx，不碰仓库）
node selftest/smoke-invariants.mjs   # addedPattern / 前置条件 / 不变式（临时 git 夹具仓库 + 真实 canal 仓库只读）
node selftest/gate-matrix.mjs         # 11 条工具门禁 + 10 条回合末门禁 + 回合门禁逐条真实触发、修复与审计矩阵
python3 selftest/extract-corpus.py /tmp/corpus.jsonl && node selftest/replay-history.mjs /tmp/corpus.jsonl
                                     # 把历史会话里真实的工具调用回放进当前门禁："当年会在哪一步被拦"
D=$(mktemp -d) && (cd $D && npm i react@18 react-dom@18 react-test-renderer@18) && REACT_DIR=$D node selftest/render-panel.mjs
                                     # 用真实 React 无头渲染 + 真的点击（react-test-renderer）配置面板；renderToString 测不到再渲染路径（React #300 栽过）
```

`npm test` 是上述检查的统一入口（含三份同步检查、面板交互和逐门禁矩阵）；没有 `REACT_DIR` 时会在 `/tmp` 临时安装 React 18，结束自动清理。文档只链接生成的 `selftest.out`，不另手抄一份容易过期的 PASS 数字。

## 配置入口（两处，同一个编辑器）

- **输入框下方状态栏最右**（官方 `conversation.composer.dock`，order 2000）的「门禁 21 条 · 开」药丸按钮：点开弹层，里面就是完整编辑器（`Esc` 或「关闭」退出）。这个位置从 2026-12-22 起是用户指定的配置入口。
- **Plugins → canal-gates** 的 bundle 页（官方 `plugins.bundle.config` 槽位）渲染同一个编辑器。

编辑器照 DSH 自己设置页的骨架做（ui-settings-general 的 `SettingsRoot` / `GeneralSection`、primitives 的 `settings-form` / `Switch` / `SegmentedControl` / `Tag` / `Button` / `Modal`：抄结构与 token，不 require 它们的包）：

- 固定高度圆角面板：左侧导航 **通用 / pstack / 回合门禁 / 续步任务 / 回合约定 / 工具门禁 / 回合末门禁**（各页只配自己的内容，续步任务与回合约定带条数），右侧内容区独立滚动，底部固定保存栏——列表再长也只在内容区里滚，不把弹层拉长。
- 分组 = 13px 小标题 + 卡片，卡片里行与行 0.5px 分隔；开关行是"左标题/说明、右开关"，文本字段是"标签 + ⓘ + 输入框 + 一行 hint"——长说明藏在 ⓘ 里，点开才显示，不和配置混排。
- **工具门禁**与**回合末门禁**页顶部用 Tab 分成 **「预设门禁 (N)」** 和 **「自定义门禁 (N)」两个独立列表**：默认显示预设 Tab，此时没有新增按钮；切到自定义 Tab 后只列自定义门禁，**「新增」按钮显示在 Tab 栏同一行的右侧**，不用往下翻就能直接加。两边筛选词各自独立互不串。
- **「预设门禁」只 = pstack 通用 skill 库派生的约定**（pstack 通用层，行带「pstack 预设」标签）：第三方通用、对谁都一样，才配叫“预设”。**canal 等项目的 `.gate/presets/` 预设带的规则/不变式、以及你自己写的 rules / invariants，全部归「自定义门禁」**；所有页面同一口径。自定义组里，项目预设的条目只读（用 `disableRules` 停用，不能编辑/删除），用户自己写的条目可增删改与逐条启停。顶栏与侧栏计数 = 预设门禁（pstack）+ 自定义门禁（项目预设 + 用户），均已去掉停用项。**通用页**最上面是**门禁总开关**（`enabled`，默认开）：关掉后本项目所有门禁（工具门禁 / 回合末门禁 / 回合门禁 / 回合约定）都不生效、系统提示也不注入规则与约束；dock 药丸的「门禁 N 条 · 开/关」显示的是这个总开关（不再是回合门禁状态，之前 8 条门禁生效却显示“关”就是这里误导）。其下是**预设门禁（pstack）**的「使用预设 / 不用预设」开关（`pstack`，默认开；之前这个控件误接到“项目预设包”，多数项目没有可装的预设包所以点了没反应——已改成 pstack 预设门禁的真实开关）：使用 = pstack 派生的预设门禁生效；不用 = 只有自定义门禁生效（草稿预览里 pstack 层规则/计数立即消失，保存后 Host 也按 `pstack:false` 不派生）。项目 `.gate/presets/` 预设包的选择不再放到界面上（旧配置里的 `preset` 仍由引擎读取，其规则算「自定义门禁」）。
- 门禁行紧凑：开关 · id · 一行省略的原因 · 标签（拒绝 / 转审批、绝对 / 增量）；点原因展开才看条件和正则（等宽代码块）；单列表超过 6 条时出筛选框。
- 术语统一：工具规则 = **工具门禁**，回合末不变式 = **回合末门禁**，再加回合门禁；每一条都是确定性门禁——工具门禁在每次工具调用执行前判定（deny / ask），回合末门禁在回合结束前跑只读命令。

两处都支持：门禁总开关（`enabled`）、预设门禁（pstack）总开关与逐条开关、自定义门禁增删改（含正则合法性校验）、`constraints` 自定义约束（每行一条）、回合门禁参数、`preset` / `failOpen` / `log`。`enabled` 与 `pstack` 已加入 `Config` Schema 和 `normalize()`——之前不在 Schema 里，面板保存时会被 schemastery 剥掉（另一个真 bug）。保存经 Host 写进当前项目的 `.gate/config.json`，**只对本项目生效、立即生效**。

预设目录不在客户端内嵌：面板经 Host 的 `GET /__canal-gates/config` 拿当前项目 `.gate/presets/` 的目录、本地所有预设的 catalog（切换草稿预设就能预览规则，不用等保存刷新）、pstack 通用层与能力匹配表，以及其它项目里**可安装**的预设来源。**「使用预设 / 不用预设」在通用页、pstack 能力注入在独立的「pstack」页，对所有项目都显示**，不因为当前没有预设而隐藏——项目之间只差配置内容。

**「pstack」独立页（2026-12-24）**：左侧导航新增 `pstack` 页。上半是「pstack 安装与更新」：当前状态（未安装 / 已安装 vX）、上游最新版本、上次检查时间、更新提示；按钮有「检查更新」（主动查上游 manifest）、「安装 pstack」（未安装时出现，把插件内置模板复制到 `.agents/skills/pstack`）、「更新到 vX」（**只在 `hasUpdate` 时有更新才出现**）。点击后 Host 异步执行任务，面板每 250ms 轮询 `/__canal-gates/pstack?job=…`，显示 `role=progressbar` 进度条（`aria-valuenow` 0–100）与阶段文案；完成后自动重读状态。下半是原先在「通用」页的「给模型的 pstack 能力」三档（自动 / 仅索引 / 关闭）。

**「更新」页（2026-12-24）**：左侧导航最下方新增 `更新` 页，显示当前 Canal Gates 版本（`package.json` 单一来源；面板标题栏也带 `vX` 徽标）、GitHub 仓库地址（https://github.com/mycalf/canal-gates）、「检查更新」按钮；**只有发现新版本时才出现「更新到 vX」按钮**。检查/更新走 `POST /__canal-gates/plugin {action:'check'|'update'}`（`GET /__canal-gates/plugin` 返回当前/最新/是否更新，`?job=` 轮询 `percent/message` 进度，`GET /__canal-gates/config` 也返回 `version` 与 `plugin` 状态），更新时下载公开仓库源码包、校验 `package.json` 版本后覆盖插件文件（保留 `.git` / `.gate` / `node_modules` / `.agents`），完成后在 Plugins 重新启用 Canal Gates（或重启 DSH）生效。独立模块 `plugin-update.mjs`（export `./plugin-update`），自测 `selftest/plugin-update.mjs` 13 PASS；可用 `CANAL_GATES_UPDATE_MANIFEST_URLS` / `CANAL_GATES_UPDATE_ARCHIVE_URL` 覆盖版本源。

## 许可证

本项目采用 **MITNC-1.0（MIT + NO CLAUDE License）**：MIT 许可，但排除 Anthropic 及其关联方（详见 [LICENSE](LICENSE)，原文来自 [the-shop/mitnc](https://github.com/the-shop/mitnc)）。

**不再静默下载/安装**：新项目初始化只写 `.gate/config.json`，不再复制 pstack（`ensureProjectConfig` 里静默 `cpSync` 已删除）。后台每 24h 只调用 `checkUpstream`（manifest 请求），绝不下载 archive、不安装；检查结果写 `$DSH_HOME/canal-gates-pstack-status.json` 供页面显示更新按钮。只有用户点「安装 pstack」/「更新到 vX」时，Host 才 `POST /__canal-gates/pstack {action:'install'|'update'}` 跑任务（`check/install/update` 三个 action；GET 不带 job 返回状态，带 `job` 返回进度）。

`client.js` 有改动时 Client HMR 会把新的客户端脚本送进已打开的页面；改 Host 侧 `index.mjs` 后在 Plugins 里对 `canal-gates` 行调一次启用（或 `set_plugin enabled=true`）就重组生效。

## 门禁开启时给模型的约束

Config 里**没有单独的 hint 开关**：只要门禁开着（有生效的工具规则，或用回合门禁；且没有被 `/gates off` 全部静音），系统提示每次组装都会自动带上（Host 用 `systemPrompt.section` 的动态 `text(assembly)`，`interpolate:false`）：

- 工具规则清单（预设 + 自定义规则的 id / action / reason）与回合门禁、回合末不变式清单；
- `constraints` 里的自定义约束（文字，面板里每行一条）；
- **约束文本**：来自当前预设包的 `constraints.mjs`；预设声明了 `constraintsFile` 且项目里有更新过的版本就用项目的（单一事实来源）。没有预设就没有注入。

- **按提示词追加能力**（`pstackMode`：自动 / 仅索引 / 关闭）：匹配表默认是通用层 `pstack-rules.mjs` 的 `PSTACK`（与预设无关；预设可以用 `pstack` 字段覆盖），能力原文来自项目 `.agents/skills/pstack/upstream/skills/<name>/SKILL.md`（装了 pstack 就有），预设声明了 `skillsDir` 的话优先读它。**「给模型的 pstack 能力」分组在独立「pstack」页，所有项目都显示**，不是 canal 或某个预设的专属能力。
  - **自动**（默认）：必用原则 12 条（AGENTS.md 列的那 12 条）每条提示词都注入**全文**；命中的规则追加对应能力全文（如「设计 / 架构 / 重构 / 新增功能」→ `architect` + `exhaust-the-design-space`，「修 bug / 报错 / 调试」→ `fix-root-causes`，「反复犯错 / 再次纠正」→ `correct`，「审查 / 精简 / 清理」→ `no-prose`…），并标明「本条提示词命中：能力 ← 规则」；其余能力只注入一行索引（name：description），模型需要时自己 `read`。调试日志记录分配结果；smoke 表驱动覆盖全部映射、无命中、续步不覆盖、三档和误匹配样例。
  - **仅索引**：只注入 60 项的一行索引；**关闭**：不注入能力（pstack 约束入口文件仍注入）。
  - 能力全文优先读预设声明的 `skillsDir`（按 mtime/size 重读），再读项目自带的 pstack 能力目录，最后用预设包里的 `skills/index.mjs`。
  - **独立模块**：匹配与全文注入已从 `index.mjs` 抽到 `pstack-capability.mjs`（package export `./pstack-capability`，只依赖 `node:fs`/`node:path`，不依赖 DSH 或门禁运行时）。`pstack-rules.mjs` 现有 44 条规则 + 12 条必用原则，覆盖上游全部 60/60 个 skill；`selftest/pstack-all-skills.mjs` 对每个 skill 用真实提示词断言全文注入（86 PASS / 0 FAIL）。
  - **版本检查与用户点按钮的更新**：`pstack-update.mjs`（package export `./pstack-update`）读 `<项目>/.agents/skills/pstack/upstream/plugin.json` 的版本。后台：插件 apply 后（首次按需）每 **24h 只检查** `CANAL_GATES_PSTACK_MANIFEST_URL` 的版本并写状态缓存，**不下载、不安装**。用户点「检查更新」/「安装 pstack」/「更新到 vX」按钮才走 `POST /__canal-gates/pstack` 任务：更新时 `fetchSnapshot` 下载 tar.gz（流式报进度 `onProgress`）、校验版本/路径后解压缓存，`applySnapshot` 原子替换项目副本（保留 `SKILL.md` 与用户改动，靠回执 `.canal-gates-pstack.json` 判断是否改过），失败回滚。`/gates pstack check|update [--dry-run]` 仍在命令行可用；`CANAL_GATES_PSTACK_AUTO=0` 关后台检查；`CANAL_GATES_PSTACK_INTERVAL_MS` / `CANAL_GATES_PSTACK_INITIAL_DELAY_MS` / `CANAL_GATES_PSTACK_ARCHIVE_URL` / `CANAL_GATES_PSTACK_CACHE_DIR` 可配。自测：`selftest/pstack-sync.mjs` 72 PASS、smoke Z/Z2 覆盖命令与 24h 只检查、render-panel 覆盖 pstack 页按钮/进度条轮询。

`preset: none` 不再等于「没有 pstack 能力」：只要项目装了 pstack（`.agents/skills/pstack/SKILL.md`），pstack 约束全文与按提示词注入的能力就生效（`pstackMode` 控制）。`/gates off` 全部静音时系统提示不注入；纯空项目只剩「提示词约定」这一条。实测（2026-12-22）：在弹层里保存一条自定义约束，下一次系统提示更新就出现「### 自定义约束（来自 canal-gates 配置）」，清空后消失；本插件的 system prompt 里能看到 pstack 约束全文与「### pstack 能力（按本条提示词自动注入）」自动出现。自测（smoke I 段）覆盖：设计类提示词命中 architect、修 bug 类提示词命中 fix-root-causes/correct、自己的续步与非 user 来源不覆盖匹配、`index`/`off`/`preset none` 三种不注入全文的情形。

### 门禁限定目录是自动的吗？

是自动匹配的，不用手工告诉插件当前会话在哪：Host 每条调用都从 `agent.session.header.cwd` 读当前会话的真实工作目录，状态栏弹层从槽位 `useProjection('workingDirectory')` 读当前会话目录。面板里的「生效目录」（配置字段 `cwdPattern`）只是**范围过滤器**——因为配置对所有会话共享，不限定就是全部目录都生效。

表单里统一用三档选择，不需要手写正则：
- **全部目录**（默认）：不限定工作目录。
- **仅当前目录**：自动读取当前会话的真实目录，转义正则特殊字符后按完整路径精确匹配保存（例如目录里有 `.`、`+`、括号也不会写歪）。
- **指定目录**：需要限定到别的目录时再填路径或正则。

## 一句话加门禁（在对话里）

规则有三级动作。新规则拿不准就先用 `warn`：命中只记审计、下一轮提醒模型，不拦；观察够了再改成 `deny` 收紧。

直接对 agent 说，例如「给 canal 加条门禁，不许动 `docs/design/` 下的文件」。agent 用两个工具落地：

| 工具 | 做什么 |
|---|---|
| `gates_add` | 把你的话变成一条规则/不变式草稿（校验 id、正则、条件），`dryRun` 先给你看；你确认后 `dryRun=false` 写进当前项目的 `.gate/config.json`（只对本项目生效） |
| `gates_test` | 不执行调用，按当前生效规则判定某次工具调用会不会被拦、被哪条拦 |

不需要额外的模型调用：agent 本身就是在对话里的那个模型。面板里也能手动加同样的规则，两条路写的是同一份配置。

### 回合门禁的判据

"改了代码" = 本回合内 `modifyTools` 里的工具**成功执行**过，且（若给了 `modifyPathPattern`）路径命中。
"验证过" = 改动**之后**有 bash 命令满足三条：① 命令文本命中 `verifyPattern`；② **退出码真的是 0**（DSH bash 对非零退出码返回 `isError: false`，插件会读 `value.exitCode` 和 `[exit code: N]` 标记）；③ **是干净的单一命令段**（允许 `cd <dir> &&` 和前导 `VAR=val` 环境变量与 `2>&1`，拒绝 `;`、`||`、管道 `|`、换行、后台 `&`，所以 `go run x; echo ok` 或 `go run x | cat` 都不能糊弄）。两者都有 → 允许停；否则续步，直到验证或达到 `maxSteersPerTurn`。**达到上限后回合会关闭**，不是无限拦截（DSH `agent/turn-stopping` 只支持 `steer` 续步，没有永久扣住回合的 API）。

### 防绕过与门禁自保护（0.8.0）

- **bash 写入目标纳入工具规则**：`orm-readonly`、`no-test-files`、`no-raw-dml`、`no-redundant-identity`、`pstack-first`、`read-before-patch` 的 `tools` 都包含 `bash`，路径匹配只取 bash 的**写入目标**（`>`、`>>`、`tee`、`sed -i` 的文件参数，纯 `cat`/`grep` 读取不误伤）；`no-raw-dml` / `no-redundant-identity` 对 bash 的 **heredoc 正文**检查 `addedPattern`。`turnGate` 与 `turnChecks` 的 `beforeEdit` 同样把 bash 写代码算作修改。
- **新建文件豁免 `read-before-patch`**：`requiresSamePath` 只对**磁盘上已存在的目标文件**要求先 `read`；新文件不存在没法先读，允许创建（仍受 `no-test-files` 等路径规则约束），同时避免 `git add` 等无文件 bash 被误伤。
- **门禁自保护 `protectGates`（默认开，面板「通用 → 运行选项」可关）**：内置 `gates-self-protect` 在 `pre-execute` 拒绝 agent 用工具写 `~/.dsh/canal-gates.state.json` 静音文件、整文件覆盖 profile `cordis.patch.yml`、在 `cordis.patch.yml` 或项目 `.gate/config.json` 里新增 `disableRules` / `preset: none` 关掉门禁，以及对应常见 bash 写入。它**不拦**用户在输入框敲 `/gates off`（人在回合外控制开关的权利保留）和面板保存。
验证通过后再跑回合末不变式（见下）。新回合只重置续步计数；本回合的改动是在上一回合真正结束后才记录的，不会被回合边界清掉。

### 回合末不变式

```yaml
invariants:
  - id: inv-no-makefile            # 唯一；disableRules 或 /gates off <id> 可关掉
    run: '[ -f Makefile ] && echo "不许加 Makefile"'   # 在会话工作目录执行的只读 shell 命令；有输出=违反，输出首行进提醒
    compare: baseline              # baseline（默认）=只算本轮新增的输出行；absolute=有任何输出就算
    onlyIfCommand: 'GOCACHE\s*='   # 归因：只有本轮成功执行过命中该正则的 bash 命令才检查（/tmp 这类全机器共享的东西，别人的动作不算你的）
    reason: '给模型看的原因与修法'
```

回合内第一次工具调用时先把这些命令的当前输出记为基线，回合末再跑一遍：`baseline` 模式只把**新增**的行当违规（仓库里本来就有的旧问题不会每回合都拦），`absolute` 模式用于"任何时候都不该存在"的东西（`_test.go`、模板缺失）。命令超时 15s、只读 stdout、自身异常按无输出处理。不写 `when`：改动可能来自 bash，工具记录里看不出来，所以只要本轮有改动就全查。
几个会话共用一台机器时，`/tmp` 里的东西会互相看见：`inv-gocache-clean` 用 `onlyIfCommand` 归因——只有本轮自己的命令创建过 GOCACHE 才查残留，别的会话正在用的缓存不会算到你头上（2026-12-22 就这样被误续步过一次）。
文本归因的边界：命令文本里**提到**创建模式（比如测试字符串里写着 `GOCACHE=`）也会被当成**执行**过，`commit-needs-consent` 同理。被误续步而东西又不是你的，不要去删——说明情况结束即可；续步到上限回合会自行关闭。

## 边界

每条写清三件事：**成因**（为什么会这样）、**后果**（你会看到什么）、**恢复路径**（怎么办）。

### 只看工具调用和仓库状态，不解析模型文字

- 成因：门禁挂在 `tools/pre-execute`、`tools/result`、`agent/turn-stopping` 和 `fs/*-intent` 上，判据是工具参数与磁盘状态。
- 后果：模型在回复里说「我验证过了」不算验证；只有成功的真实 `go run` 命令段才算。人直接改文件、提交代码不受影响。
- 恢复路径：想让某类文字承诺有判据，用 `turnChecks` 的 `evidencePattern`（回复必须匹配正则）。没有判据的语言约束只注入、不拦。

### bash 写入的内容，内容类规则看不见

- 成因：`addedPattern` 规则看 `write`/`edit`/`apply_patch` 的新增行；bash 只解析重定向/sed/tee 的**目标路径**，不看 heredoc 正文。
- 后果：`echo 'var ContextID int' > x.go` 不会被 `no-redundant-identity` 当场拦；回合末不变式 `inv-no-redundant-identity` 扫磁盘时会抓到并续步。
- 恢复路径：当场拦靠路径类规则；内容违规靠回合末不变式和 `canal-gates check`（CI 看全量，回合末只看本轮新增）。

### `fs/*-intent` 是兜底层，线上不一定触发

- 成因：工具层（`write`/`edit`/`apply_patch`）永远先于 `FileSystem` 层；只有绕过工具层的通道（`run_code` 里直接 `writeFile`、MCP 文件工具）才会落到这里。
- 后果：审计日志里 `fs-intent-deny` 可能长期为 0——这不代表它坏了，代表没发生绕过。内容类规则在这一层是盲的（它只拿到路径，拿不到内容）。
- 恢复路径：路径类规则（`orm-readonly`、`no-test-files`、`no-fixture-in-repo`、`tmpl-keep-*`）在 fs 层自动生效，不用额外配置；删除只让声明了 `applyToDelete: true` 或 `argsPattern` 认 `Delete File` 的规则命中，否则「删掉违规文件」这个修复动作会被自己拦住。

### `warn` 级的提醒晚一轮

- 成因：DSH 的 `pre-execute` 返回值只有 `deny`/`ask`/放行，没有「放行但传话」的通道。
- 后果：触发 `warn` 的那一次调用，模型**当轮看不到**提醒；提醒出现在**下一轮**系统提示的「上一轮触发的 warn」里（30 分钟内，最多 8 条）。审计日志里 `ev:warn` 当场就有。
- 恢复路径：灰度观察靠审计（`v.code = warn.<ruleId>` 可聚合）；观察够了用 `gates_edit` 把 `action` 改成 `deny` 收紧。删/改规则时它的旧提醒自动清掉。

### `commit-needs-consent` 是 `ask`，审批关闭时等同硬拒

- 成因：`ask` 需要 DSH 的审批支持；审批策略设成「从不询问」时没有入口。
- 后果：**命令文本里**出现 `git add/commit/push` 就会被拒，哪怕是测试字符串或临时仓库。
- 恢复路径：`/gates off commit-needs-consent`，临时放行。

### 回合门禁只证明「`go run` 发生过」，不证明「验证对了」

- 成因：门禁判的是命令段形态（干净的 `go run`，退出码 0），不是语义。
- 后果：`go run` 一个什么都不做的程序也能过门禁。改动是否必须覆盖 PostgreSQL / HTTPS，门禁不知道。
- 恢复路径：具体改动要跑什么探针，由项目的规则与评审决定；证据归档到 `docs/verification/`。

### 非 Go 项目的回合门禁默认关

- 成因：通用层只内置了 Go 的 `go run` 验证方式（pstack 规定「要真实验证」，没规定用什么命令）。
- 后果：没有 `go.mod` 的项目装了 pstack，改 `.sql` 也不会被逼跑 `go run`。
- 恢复路径：要门禁就在 `.gate/config.json` 里写自己的 `turnGate.verifyPattern`（例如 `^npm test$`、`^pytest$`）。

### 门禁自身异常默认放行

- 成因：`failOpen` 默认 `true`，门禁的 bug 不该把用户的写入全堵死。
- 后果：门禁内部出错时，这次调用放行，审计里记 `ev:error`。
- 恢复路径：要严格模式设 `failOpen: false`（门禁异常时抛错）。

### `canal-gates check` 看全量，回合末只看增量

- 成因：回合末不变式只算「本轮新增」的输出行（基线对比），仓库里本来就有的旧问题不会每回合都拦；CLI 没有基线，看全量。
- 后果：CLI 可能报出回合末从不报的旧违规。
- 恢复路径：CI 用 `canal-gates check --json`，退出码 1 即有违规；这是修旧账的机会，不是误报。

## 模型体验（Model Experience）

门禁开着时，每轮系统提示注入：规则清单 + pstack 约束全文 + 按提示词命中的能力全文。注入体积是真实成本，所以它可见：

```
/gates
• 模型上下文：每轮注入 30531 字符 ≈ 19082 token（skills-index 36% / principles 25% / rule-table 20%）
```

上面是 Canal（装了 pstack）的真实数字。三个大头：

- **skills-index**（36%）：60 项能力的目录，每轮全量发，`pstackMode: index` 时只发这个。
- **principles**（25%）：12 条必用原则全文，`pstackMode: auto` 下每轮都发。
- **rule-table**（20%）：pstack `SKILL.md` 的 §7 规则表，它是写给人看的文档。

`pstackMode: off` 关掉能力注入（规则清单和 pstack 约束仍在）。`CANAL_GATES_DEBUG=1` 逐轮打印分段体积。token 是按字符 ÷ 1.6 粗估的，中英混排会有偏差。

## 预设：项目自带的门禁方案

**预设 = 一个项目对组件的完整定制**，是可选的便利：不想从零写规则，就引用一包别人写好的。插件本身**不内置任何项目的预设**。

预设放在**项目自己的** `.gate/presets/<id>/`，一个预设一个文件夹：

```
<项目>/.gate/presets/<id>/
├── preset.mjs        默认导出 { requiresMarker?, rules, invariants, turnGate, turnChecks?, pstack?, constraintsFile?, skillsDir? }
├── constraints.mjs   可选：默认导出字符串，注入系统提示的项目约束文本
├── skills/index.mjs  可选：默认导出 { index: [{name,description}], texts: {name: 全文} }，按提示词追加注入的能力库
└── scripts/, tools/  预设自己的脚本（不变式调用的检查脚本、同步工具等）
```

在 `.gate/config.json` 里写 `"preset": "<id>"` 就用上了；config.json 里的每一项都**覆盖**预设（预设给底，配置覆盖）。`"preset": "none"` 就只用自己写的规则。

**所有项目都能使用预设**：通用页的「使用预设 / 不用预设」对所有项目都一样，界面上不列具体预设名。选「使用预设」：优先用本地 `.gate/presets/` 里的预设；本地没有就取一个可安装来源（**需显式设置 `CANAL_GATES_PRESET_ROOTS`**（冒号分隔）才会扫描这些目录；默认不扫任何目录），点保存后 Host 把它复制到 `<本项目>/.gate/presets/<id>/` 并写 `"preset": "<id>"`——和 `/gates preset add <id> [--from <源项目根>]` 是同一件事。插件仍不内置任何项目的预设；复制后预设是当前项目的资产，改它只影响本项目。没有本地预设也可以从可安装来源取一个，所以「使用预设」不是 canal 项目才有的能力。

> **为什么默认不扫 `~/Desktop/Project`**：在 macOS 上对 `~/Desktop` / `~/Desktop/Project` 的目录读取可能被桌面隐私保护或 iCloud 同步卡住；以前在 `/__canal-gates/config` 请求里同步 `readdirSync` 扫它，会把 DSH 主线程整个冻死（0.4 上表现为启用插件后整站无响应/“断网”）。现在跨项目扫描只在显式设置 `CANAL_GATES_PRESET_ROOTS` 时进行，并在独立的 worker 线程里限时（超时当作没有可安装来源）。

占位符：`{{project}}` = 项目根（`.gate` 的父目录），`{{preset}}` = 预设目录。预设里**不要写绝对路径**——同一份预设在哪个项目就管哪个项目，项目之间天然隔离。

### 预设能定制什么

| 组件能力 | 预设里的字段 |
|---|---|
| 工具规则（拦什么） | `rules` |
| 回合末不变式（查什么） | `invariants` |
| 回合门禁（改了什么必须验证） | `turnGate` |
| 回合约定（回合开始前必须做什么） | `turnChecks` |
| 约束文本（注入系统提示） | `constraints.mjs`，`constraintsFile` 指向项目里更新过的版本 |
| 按提示词自动追加能力 | `pstack.rules`（匹配表）+ `skills/index.mjs`，`skillsDir` 指向项目里的全文目录 |
| 自动检测（这个项目该不该用此预设） | `requiresMarker`：项目里有这个文件才生效，防止装到别的项目上误报 |
| 预设自己的脚本 | `scripts/`，不变式里用 `node '{{preset}}scripts/x.mjs' .` 引用 |

### 写一个自己的预设

最省事的办法：复制一份现成的改一改。canal 的预设是一个完整实例（6 条 canal 专属规则、7 条不变式；加上 pstack 通用层 5 条规则 / 3 条不变式，生效共 11 条工具门禁、10 条回合末门禁；还有回合门禁、约束文本、60 项能力库、检测标志）：

```sh
cp -r <canal>/.gate/presets/canal  <你的项目>/.gate/presets/<id>
# 改 preset.mjs 里的 rules / invariants / turnGate / requiresMarker，删掉用不上的 constraints.mjs 和 skills/
```

然后在 `.gate/config.json` 里写 `"preset": "<id>"`。改预设文件不用重载，下一次判定就生效。

### Canal 预设

canal 仓库自带 `.gate/presets/canal/`，这是它的内容。它的 `requiresMarker` 是 `.agents/skills/pstack/SKILL.md`（装了 pstack 的项目都有），所以别的项目也能通过「使用预设」安装并启用它；但它描述的是 canal 仓库的结构（`sys/orm`、`events/`、`dev/tmpl`…），在别的项目可能白跑 grep/git 检查或误报，只应在确实符合这套结构的项目里选：

- **工具门禁 11 条**（含 pstack 通用层 5 条）：`orm-readonly` · `tmpl-keep-patch` / `tmpl-keep-rm` · `no-test-files` · `no-raw-dml` · `no-redundant-identity` · `pstack-first` · `no-fixture-in-repo` · `verify-before-commit` · `commit-needs-consent` · `read-before-patch`。
- **回合门禁**：改了 Go/DDL 后必须真实 `go run`（只改文档不要求）。
- **回合末不变式 10 条**（含 pstack 通用层 3 条）：`inv-orm-untouched` · `inv-tmpl-exists` · `inv-no-test-files` · `inv-no-redundant-identity` · `inv-go-md-twin` · `inv-gocache-clean` · `inv-import-boundary` · `inv-repo-layout` · `inv-no-ddl-in-go` · `inv-no-raw-dml`。
- **约束文本与能力库**：pstack 全文 + 60 项能力；`tools/` 里是同步脚本，从 Canal 仓库的 `.agents/skills/pstack/` 重新生成。

规则与执行者的对应关系维护在 canal 仓库 `.agents/skills/pstack/SKILL.md` §7。要改 canal 预设：`disableRules` 掉再追加一条同 id 的新规则，或直接改 `canal/.gate/presets/canal/preset.mjs`。

自己写不变式时同样记得给 `cwdPattern`（或 `onlyIfCommand`）归因：不变式命令在**会话工作目录**执行，写 `[ -f x ] || echo missing` 这种绝对判断而不锚定目录，换一个会话目录就会误报。

## 文件

- `index.mjs` — 全部逻辑
- `client.js` — 配置面板（Client 半边）
- `cordis.patch.yml` — 插件行（不带规则；门禁配置在各项目的 `.gate/config.json`）
- `<项目>/.gate/config.json` — 该项目的门禁配置（规则、不变式、回合门禁、约束），或引用预设
- `<项目>/.gate/presets/<id>/` — 项目自带的预设（`preset.mjs` + 可选 `constraints.mjs` / `skills/index.mjs` / `scripts/`）。canal 的预设是 `canal/.gate/presets/canal/`，插件不内置任何项目的预设
- `locale/`、`icon.svg`、`docs/DETAIL.md` — Plugins 页显示的标题、描述、图标与详情
- `selftest/` — 自测：烟囱测试 + 不变式 + 历史回放 + 面板无头渲染；`canal-preset.mjs` 从 canal 项目加载预设，`canal-gate-guard.mjs` 备份/还原 canal 的 `.gate`
- `selftest/gate-matrix.mjs` — 每条门禁的真实触发/修复矩阵，id 与 canal 预设强制一致
- `selftest/` — 自测：两套烟囱测试 + 历史回放 + 面板无头渲染
- `selftest/gate-matrix.mjs` — 每条预制门禁的真实触发/修复矩阵，id 与 presets 强制一致
- `selftest/run-all.mjs` — 一键运行并生成唯一原始证据 `selftest.out`
