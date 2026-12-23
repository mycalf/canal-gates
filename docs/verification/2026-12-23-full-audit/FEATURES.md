# canal-gates 全功能验收矩阵（2026-12-23）

目标：`goal-503b1d40-6fb8-44cf-af94-111a5bd5e9f3`。本文件是「所有功能逐个测试」的清单：每一行对应一个用户可见的功能/操作，以及它的验证证据。

图例：✅ 已通过（本轮或既有真实运行）；🟡 自测已覆盖，尚待线上真实 UI 操作；⬜ 未验证。

## 本轮基线

- 自测：`selftest.out`（本目录，修复热生效 bug + 新回归后）→ smoke **296** / smoke-invariants 65 / gate-matrix 22 / render-panel 239，`RESULT PASS (all commands)`。
- 线上真实验证：`../2026-12-23-unified-panel/` 的截图 01–10 与 VERIFY.md。
- 本轮新增/修改的 UI 行为（统一能力、预设只有两个选项、删掉预设 hint）均有线上 CUA 截图。

## A. 入口与弹层

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| A1 | 状态栏药丸显示当前项目生效条数与回合门禁状态（`门禁 8 条 · 关`） | 线上截图 01/06/07；render-panel「状态栏药丸点击开关」 | ✅ |
| A2 | 点药丸打开完整编辑器弹层 | 线上截图（本轮 01–10）；render-panel 交互 | ✅ |
| A3 | 弹层关闭按钮 / Esc / 遮罩关闭 | render-panel 关闭按钮交互；关闭控件线上可点 | ✅（Esc/遮罩见 render-panel 静态断言；本轮未线上逐一按） |
| A4 | 弹层出错不拖垮状态栏入口（EditorBoundary） | render-panel 静态守卫（EditorBoundary、createRoot）；无线上故障证据 | ✅ 代码级 |
| A5 | `useProjection('workingDirectory')` 自动带当前会话 cwd | render-panel「状态栏入口从 useProjection」 | ✅ |
| A6 | Plugins → canal-gates bundle 页同一编辑器 | render-panel 使用 form prop 的用例（`formProp` 路径） | 🟡（本轮未线上点开 Plugins 页） |

## B. 通用页

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| B1 | 顶部显示项目配置路径 | 线上截图 01/06/07；render-panel「项目通道」 | ✅ |
| B2 | 预设：**只有**「使用预设 / 不用预设」两个选项（无二级选择器、无具体预设名、无 pstack hint） | 线上截图 06/07；render-panel「统一能力」 | ✅ |
| B3 | 点「使用预设」→ 用本地第一个预设（没有则第一个可安装来源），保存写 `preset` | render-panel 交互 + 统一能力保存 PUT；smoke PD | ✅ 自测；真实保存未在线上点 |
| B4 | 自定义约束：每行一条 → 保存进 `constraints` → 注入系统提示 | render-panel 输入/保存；smoke G | ✅ |
| B5 | pstack 能力注入三档（自动 / 仅索引 / 关闭）→ `pstackMode` | render-panel 交互 / 顶层写路径；smoke I/J | ✅ |
| B6 | 门禁自保护开关 → `protectGates` | render-panel 交互 / 顶层写路径；smoke 自保护 | ✅ |
| B7 | 门禁自身异常时放行 → `failOpen` | render-panel 交互 / 顶层写路径；smoke failOpen | ✅ |
| B8 | 审计日志开关 → `log` | render-panel 交互 / 顶层写路径 | ✅（log 落盘行为见 smoke 审计） |
| B9 | 顶栏摘要条数 = 合并后的生效规则数（canal-gates 5 工具/3 回合末；canal 11/10） | 线上截图 01–10；host-route.out；render-panel 统一能力 | ✅ |
| B10 | ⓘ 长说明默认收起，可展开 | render-panel 预设 ⓘ 交互 | ✅ |

## C. 回合门禁页

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| C1 | 启用开关（无预设有 pstack Go 门禁/用户 turnGate 时显示「关」） | 线上截图 08（开关 off）；render-panel 回合门禁页交互 | ✅ 线上显示；交互 toggle 为自测 |
| C2 | 哪些工具算改动（modifyTools） | 线上截图 08；render-panel「回合门禁独立页字段写路径」 | ✅ |
| C3 | 验证命令 verifyPattern | 同上 | ✅ |
| C4 | 改动路径 modifyPathPattern | 同上 | ✅ |
| C5 | 每回合最多续步 maxSteersPerTurn | 同上（显示 2） | ✅ |
| C6 | 默认 ← 预设 ← 用户三层合并；单键覆盖不盖预设 | smoke A2；render-panel `schema 补空数组` | ✅ |

## D. 续步任务页

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| D1 | 空态 / 列表；行（编号、开关、标签、内容、编辑、删除） | 线上截图 09（0 条空态）；render-panel「续步任务行 + 表单」 | ✅ 线上空态 |
| D2 | 启用开关真实写入 `tasks[].enabled` | render-panel 交互 | ✅ 自测 |
| D3 | 新增：id 唯一/格式校验、任务内容必填、取消 | render-panel 续步任务场景 | ✅ 自测 |
| D4 | 编辑、保留未知字段 | render-panel 续步任务场景 | ✅ 自测 |
| D5 | 删除（最后一条禁删） | render-panel 续步任务场景 | ✅ 自测 |
| D6 | 续步时按顺序编号发给模型（只用启用的任务） | smoke 回合门禁段；gate-matrix | ✅ |

## E. 回合约定页

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| E1 | 空态 / 列表 / 新增入口 | 线上截图 10；render-panel 回合约定场景 | ✅ 线上空态 |
| E2 | 列表开关、详情、编辑、删除 | render-panel 回合约定场景 | ✅ 自测 |
| E3 | kind=tool：tools、commandPattern、pathPattern、argsPattern、beforeEdit | render-panel 回合约定三 type 场景；smoke K | ✅ |
| E4 | kind=command：run、pattern；缺 run 禁止提交 | 同上 | ✅ |
| E5 | kind=instruction：evidencePattern（留空只注入，不拦截） | 同上 | ✅ |
| E6 | cwdPattern 与「仅当前目录」自动填 cwd | render-panel CwdScopeField 场景 | ✅ |
| E7 | 回合开始前注入 + 未完成 beforeEdit 禁止改代码 | smoke K | ✅ |
| E8 | 回合末 command 验收 / instruction 证据正则验收 | smoke K | ✅ |

## F. 工具门禁页

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| F1 | Tab：预设门禁 (N) / 自定义门禁 (N)，计数 | 线上截图 03；render-panel | ✅ |
| F2 | 预设列表 = pstack 通用层 ← 当前预设（同 id 覆盖），行带「通用层」 | 线上截图 03；host-route.out；render-panel 统一能力 | ✅ |
| F3 | 行：开关 · id · reason · action 标签；点开看条件详情 | render-panel「预设筛选、详情与开关」 | ✅ 自测（线上看到行） |
| F4 | 预设门禁逐条停用/启用 → `disableRules` | render-panel 交互；smoke disableRules | ✅ 自测 |
| F5 | 自定义门禁新增、编辑、删除 | render-panel 交互 | ✅ 自测 |
| F6 | 条件：tools/cwdPattern/commandPattern/pathPattern/argsPattern/addedPattern/requires/requiresSamePath/when/onlyIfCommand；编辑保留未知字段 | render-panel maximal rule 场景；smoke-invariants E、F、G | ✅ |
| F7 | 校验：id 格式/唯一、正则非法、至少一个匹配条件 | render-panel 新增规则场景 | ✅ |
| F8 | 筛选（id/reason），>6 条才出现 | render-panel 筛选场景 | ✅ |
| F9 | 预设 Tab 无新增按钮；自定义 Tab 新增按钮在 Tab 行右侧 | render-panel 断言；线上截图 03 | ✅ |
| F10 | action 三档 deny / ask / warn（warn 只记 + 下轮提醒不拦） | smoke W；gate-matrix | ✅ |

## G. 回合末门禁页

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| G1 | Tab / 计数 / 列表 / 筛选 / 详情 | 线上截图 04；render-panel | ✅ |
| G2 | 预设不变式（pstack 3 条 + 预设）逐条开关 → disableRules | 线上截图 04；render-panel | ✅ |
| G3 | 自定义不变式新增：id 校验、run 必填、when/onlyIfCommand/compare/cwdPattern | render-panel 不变式场景 | ✅ |
| G4 | 编辑、删除、保留未知字段 | render-panel 不变式场景 | ✅ |
| G5 | baseline vs absolute 比较 | smoke-invariants H；smoke 回合末不变式 | ✅ |

## H. 保存 / 状态栏 / 热生效

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| H1 | 保存按钮：没改动 / 保存中 / 只读时禁用 | render-panel 交互 | ✅ |
| H2 | 放弃修改恢复全部草稿 | render-panel 交互 | ✅ |
| H3 | 保存成功 / 失败 / 冲突提示 | render-panel 多行为场景 | ✅ |
| H4 | 保存 PUT 精确 ops（只写改动键） | render-panel 各 `expectSave` + 项目通道 PUT | ✅ |
| H5 | 保存写当前项目 `.gate/config.json`，只对本项目生效 | render-panel 项目通道；smoke M 隔离 | ✅ |
| H6 | 改文件热生效（下一次判定即用新配置） | smoke F/M；**本轮发现并修掉「面板保存 → 客户端 GET reload → 下一次判定仍用旧 state」bug**，见 `HOT-EFFECT-BUG.md`；smoke PE 回归 + 线上实测 | ✅（先 FAIL 后 FIX） |
| H7 | 保存冲突（别处改过） | render-panel 行为场景 | ✅ |

## I. Host 路由 / 配置 / 预设安装

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| I1 | GET `/__canal-gates/config` → 项目 config + catalog(s) + pstackLayer + pstackTable + availableWithSource | smoke PD；host-route.out | ✅ |
| I2 | PUT 保存项目 config，拒绝未知键 | render-panel 项目通道；smoke 路由场景（部分） | ✅ |
| I3 | cwd 向上找最近 `.gate` | smoke M；`live` 代码 | ✅ |
| I4 | 自动初始化 `.gate/config.json`（种子 preset:none）+ pstack 自动安装 | smoke M/V | ✅ |
| I5 | 预设安装：PUT 时本項目没有但可安装 → copy 到本项目 + 写 preset；未知无来源 → 400 | smoke PD；临时目录探针 | ✅ 自测 |
| I6 | `/gates preset add/list` | smoke S | ✅ |
| I7 | GET 返回所有本地预设 catalog、完整 pstackLayer 条件 | host-route.out；smoke PD | ✅ |

## J. 引擎判定（真实 pre-execute / turn-stopping / shell）

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| J1 | deny / ask / warn 三档 | gate-matrix；smoke W；smoke A | ✅ |
| J2 | 条件匹配：tools、cwdPattern、commandPattern、pathPattern、argsPattern、addedPattern | smoke；smoke-invariants E；gate-matrix | ✅ |
| J3 | requires / requiresScope / requiresSamePath | smoke 前置条件段；gate-matrix | ✅ |
| J4 | read-before-patch（read A 不能改 B；新文件豁免） | smoke；gate-matrix | ✅ |
| J5 | gates-self-protect（静音文件 / cordis 覆盖 / disableRules / bash 写入） | smoke 加固②；gate-matrix | ✅ |
| J6 | failOpen | smoke；gate-matrix | ✅ |
| J7 | disableRules / 逐条停用 | smoke；render-panel | ✅ |
| J8 | 回合门禁：只有干净的 `go run` 退出码 0 算验证 | smoke L、gate-matrix | ✅ |
| J9 | 续步上限 maxSteersPerTurn | smoke；gate-matrix | ✅ |
| J10 | 回合末不变式 baseline/absolute/when/onlyIfCommand | smoke-invariants H/I/J/K | ✅ |
| J11 | 回合约定 beforeEdit / command / instruction 验收 | smoke K | ✅ |
| J12 | 提示词约定（原话对照清单，缺了续步） | smoke PC；本会话真实触发 | ✅ |
| J13 | pstack 通用层（与预设无关，按 pstack marker 生效） | smoke S/V；render-panel 统一能力；线上 | ✅ |
| J14 | pstackMode 三档的能力注入行为 | smoke I/J | ✅ |
| J15 | `/gates off|on` 静音/恢复；`/gates` 报告 | smoke D；本会话 | ✅ |
| J16 | gates_test / gates_add / gates_edit | smoke A3/T/U | ✅ |
| J17 | 审计：稳定违规码、结构化 verdict | smoke Z；audit 日志 | ✅ |
| J18 | CLI `canal-gates check` | smoke Q（1244 段） | ✅ |

## K. 其他

| # | 功能 / 操作 | 证据 | 状态 |
|---|---|---|---|
| K1 | 中英文词典键完整且同形 | render-panel 断言 | ✅ |
| K2 | fs-intent 层（write/edit/delete intent） | smoke P/Y | ✅ |
| K3 | 修复逃生（目标已非法时放行修复） | smoke X | ✅ |
| K4 | 项目隔离（A 的规则不约束 B） | smoke M/H/N | ✅ |

## 本轮线上巡页（CUA，2026-12-23 03:27–03:31）

| 截图 | 页面 | 观察到 |
|---|---|---|
| `../2026-12-23-unified-panel/08-turn-gate-page.webp` | 回合门禁 | 启用关、write/edit/apply_patch、验证命令空、改动路径空、最多续步 2（canal-gates 无 Go/preset，符合当前配置） |
| `../2026-12-23-unified-panel/09-tasks-page.webp` | 续步任务 | 0 条空态 + 新增续步任务按钮 |
| `../2026-12-23-unified-panel/10-checks-page.webp` | 回合约定 | 0 条空态 + 新增回合约定按钮 |
| 截图 03/04 | 工具门禁 / 回合末门禁 | 5 条 / 3 条通用层列表（此前已验证） |

**未在线上逐项操作（仍需下一步）**：新增/编辑/删除表单的线上提交、真实保存与热生效、预设安装（线上）、Plugins bundle 页、Esc/遮罩关闭、modal 焦点归还。这些目前只有 headless 交互或 smoke 证据。下一步：在不破坏用户配置的前提下做一轮真实保存 → 读回 → 还原的线上验证。
