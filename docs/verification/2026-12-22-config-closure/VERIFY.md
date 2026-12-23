# canal-gates 配置闭环 · 线上验证（2026-12-22）

运行环境：DSH Desktop 0.3.0-rc.4（`app.asar/dsh`），profile `desktop`，插件以本地目录 link 安装（`plugin_manager install_bundle /Users/code/Desktop/Project/dsh-plugins/canal-gates`，version 0.3.0）。

## 根因

- DSH 的 `configForms` / `settings` 表单只投影 **volatile** 配置字段（`dsh-settings/src/schema.ts` 的 `volatileForm()`）；旧版 `canal-gates` 的 `Config` 全是普通字段，`settings.describe` 里没有 `canal-gates` 命名空间 → 面板 `saved.status === 'unavailable'`，显示「当前环境没有可用的配置入口」。
- `plugins.bundle.config` 槽位的 bundle 页面（`PluginManagerPage.tsx` → `renderSlot('plugins.bundle.config', { view: 'page' }, { entryKey })`）不传 `form`，表单只能从 `ctx.configForms.get('canal-gates')` 拿。
- Desktop 的 `dsh-app://app/` 由 Electron main 的 `serveWebDocument` 直出 `index.html` 再加 Host **启动时收集一次**的 boot injections；不跑 `webServer.tapIndex()`，后来安装/热重载的插件也不会更新那一份 boot 表 → 预设目录不能靠 `window.__canalGatesPresets` 注入。

## 修复

- `Config` 整棵 `.volatile()`；`apply` 每次工具判定 / 回合结束检查 / 系统提示组装都从 `config.get()` 读最新快照（引用没变才复用派生结果）；`systemPrompt.section` 用 `text(assembly)` 读取。所以保存不重跑 apply（Loader 只更新同一个 volatile 引用），下一次判定立即用新配置。
- 配置入口两处、同一个编辑器：输入框下方状态栏最右的 `conversation.composer.dock` 药丸按钮（order 2000，点开 portal 弹层；Esc/「关闭」退出）和 `Plugins → canal-gates` 的 bundle 页。修复了 `Btn` 丢 children 导致「保存/关闭/编辑/删除」空白按钮的 bug。
- 预设目录由 `scripts/sync-client-catalog.mjs` 从 `presets.mjs` 生成进 `client.js` 的 `<canal-gates:catalog>` 块；pstack 约束由 `scripts/sync-pstack-constraints.mjs` 从 canal 仓库 `.agents/skills/pstack/SKILL.md` 生成进 `pstack-constraints.mjs`。`--check` 与 selftest 都校验同步。
- 去掉单独的 `hint` 开关；门禁开着（有生效规则或用回合门禁且未 `/gates off`）时，系统提示自动包含：规则/不变式清单、`constraints` 自定义约束（面板里每行一条）、pstack 约束全文（会话 cwd 的 `SKILL.md` 优先并按 mtime/size 重读，否则用包内生成的全文）。
- `pstack SKILL.md` §7 规则↔执行者表补了「门禁开启自动注入」和「可视化配置保存即生效」两行。

## 线上实测（截图在本目录）

1. 输入框下方状态栏最右出现 `门禁 21 条 · 开` 药丸按钮（`01-dock-entry.webp`，help = 打开 canal-gates 门禁配置）。
2. 点开弹层：11 条规则 / 10 条不变式、自定义约束文本框（「每行一条，自动注入系统提示」）、回合门禁参数、保存/放弃/关闭按钮都有文字（`02-dock-editor.webp`）。
3. `Plugins → canal-gates` bundle 页渲染同一个编辑器，不再出现「当前环境没有可用的配置入口」（`03-plugins-page.webp`）。
4. 弹层里关掉 `commit-needs-consent` → 保存 → 显示「已保存并生效。」；profile 的 `id: canal-gates` 覆写写入了 `disableRules: [commit-needs-consent]`；`gates_test(bash: "git add -A", cwd=canal)` 立即返回「不会被拦：没有规则命中」；系统提示更新也把该规则从清单里删掉。
5. 再打开保存 → `gates_test` 又返回 `[ask] commit-needs-consent`，系统提示同步加回。
6. 自定义约束文本框写入「先写可证伪的验收判据…」→ 保存 → 下一次系统提示更新出现 `### 自定义约束（来自 canal-gates 配置）` 那一条；清空保存后消失。
7. `gates_add` 实测：dryRun 返回草稿 → `dryRun=false` 保存 → 系统提示与 `gates_test` 都立即命中 `demo-echo-gate`；面板里点该条「删除」→ 保存 → `gates_test` 不再命中（过程在 `~/.dsh/canal-gates.log` 有审计行）。
8. 本会话（cwd 不是 canal 仓库）的系统提示里也自动出现了 `### pstack 约束（.agents/skills/pstack/SKILL.md，自动注入）` 全文，证明包内生成的那份生效。
9. 测试后把 profile 里测试产生的空 `id: canal-gates` 覆写块删掉，恢复默认配置。

## 最后一遍自测

```text
$ node -e "import('./index.mjs')..."
import ok true true
$ node scripts/sync-client-catalog.mjs --check
client.js catalog in sync: canal
$ node scripts/sync-pstack-constraints.mjs --check
pstack constraints in sync: /Users/code/Desktop/Project/canal/.agents/skills/pstack/SKILL.md
$ node selftest/smoke.mjs
61 PASS / 0 FAIL
$ node selftest/smoke-invariants.mjs
44 PASS / 0 FAIL
$ REACT_DIR=/tmp/cg-react.Uud6CY node selftest/render-panel.mjs
27 PASS / 0 FAIL
$ node selftest/replay-history.mjs /tmp/canal-gates-corpus.jsonl
sessions=82 calls=10326 would-have-been-denied=154
$ npm pack --dry-run
… client.js、index.mjs、pstack-constraints.mjs、scripts/sync-*.mjs，共 23 files
```

历史回放语料由 `python3 selftest/extract-corpus.py /tmp/canal-gates-corpus.jsonl` 从 86 个历史会话、10718 条工具调用提取（82 个有 cwd 的会话、10326 条有效调用进入回放）。

## 已知边界

- 自动注入的 pstack 约束是系统提示软层；确定性拦截仍由 `presets.mjs` 的 11 条工具规则 + 10 条不变式 + 回合门禁执行。`pstack-first` 仍要求改 Go/SQL 前调用 read/skill 读一次（即使全文已注入）。
- `文档/证据口径不滞后` 仍是 pstack §7 表里唯一「尚无执行者」的判断类缺口。
- 改预设/改 pstack SKILL.md 后需运行对应 `scripts/sync-*.mjs`（`--check` 会拦不同步）。

## 追加（0.3.1）：预设不变式越界误报

- **现象**：本插件目录（cwd `…/dsh-plugins/canal-gates`）的会话在回合末被续步：`inv-tmpl-exists … （1 处，如：missing）`。审计日志 `~/.dsh/canal-gates.log` 里有对应记录（`cwd` 是本插件目录）。
- **原因**：预设 10 条不变式只有 `inv-repo-layout` 带 `cwdPattern`，其余 9 条在任何会话目录都会跑；`inv-tmpl-exists` 是 `[ -f dev/tmpl/tmpl.go.tmpl ] || echo missing`，离开 canal 仓库必然输出 `missing`。
- **修复**：`presets.mjs` 用常量 `CANAL_CWD` 给全部 10 条预设不变式（以及原来 5 处规则里的同一字面量）锚定 canal 仓库。不变式是仓库性质，预设只约束 canal 会话；自定义不变式仍按各自的 `cwdPattern` 生效。
- **回归**：`smoke.mjs` H 段——非 canal 临时目录（无模板、有 `_test.go`）不再被预设续步；同款命令写成锚定该目录的自定义不变式仍能抓到 `missing`；并断言预设每条不变式的 `cwdPattern` 只匹配 canal。`smoke-invariants.mjs` 的夹具 `rig` 改为把预设整套搬到夹具目录（id/命令不变，只换 `cwdPattern`，预设层关掉避免同 id 两份），仍然测同一套机制。
- **结果**：smoke 64 PASS / smoke-invariants 44 PASS / render-panel 27 PASS；`sync-client-catalog --check`、`sync-pstack-constraints --check` 通过。

## 追加（0.4.0）：编辑器按 DSH 设置页重做

- **用户反馈**：① 弹层右下角一块空白灰块"这是什么"；② "规则"能不能算门禁；③ 规则太多面板被拉得很长；④ 配置和说明混在一起难看，要像 DSH 自己的配置页。
- **① 的原因**：保存按钮写成 `background: brand-primary; color:#fff`，深色主题下品牌色接近白，白字压白底；禁用态再半透明就成了纯灰块。DSH 原生（`primitives/settings-form/SettingsForm.module.css`、`Button.module.css`）是 `background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground)`，照抄后文字可见。
- **②**：每一条都是确定性门禁——工具门禁在每次工具调用执行前判定（deny / ask），回合末门禁在回合结束前跑只读命令，回合门禁检查验证。面板术语统一为「工具门禁 / 回合末门禁 / 回合门禁」，不再混用"规则 / 不变式"。
- **③④ 的做法**：读 `ui-settings-general` 的 `SettingsRoot` / `GeneralSection` / `DeveloperToolsRow` 和 `primitives` 的 `settings-form/fields`、`Switch`、`SegmentedControl`、`Tag`、`Button`、`Modal`、`SearchField` 源码，照抄结构与 token（类名 `cg-` 前缀，不 require 它们的包）：固定高度圆角面板（导航 200px + 滚动内容区 + 底部保存栏）、分组小标题 + 卡片 + 0.5px 行分隔、开关行"左标题/右开关"、字段行"标签 + ⓘ + 控件 + 一行 hint"（长说明藏 ⓘ）、门禁行"开关 · id · 单行省略原因 · 标签"点开看条件、>6 条出筛选框、<768px 导航变横向条。
- **线上实测**（`04-redesign-general.webp` / `05-redesign-tool-gates.webp` / `06-redesign-row-expanded.webp`）：Client HMR 把新脚本送进已打开页面，状态栏药丸打开弹层：通用分区显示预设分段控件、自定义约束、运行选项开关，底部「没有未保存的修改」+ 可见的「保存」；工具门禁分区 11 条预设一屏放下、`commit-needs-consent` 标"转审批"、带筛选框；点开 `no-redundant-identity` 显示完整原因 + 工具 / 会话目录 / 路径 / 新增代码（正则等宽代码块）。样式里零硬编码颜色。
- **回归**：render-panel 重写为 58 项（四个分区各自渲染、ⓘ 默认收起、保存按钮 token、不可用态不渲染保存栏、药丸自带样式），smoke 64 / smoke-invariants 44 不变，`sync-client-catalog --check` 通过。

## 追加（0.5.0）：按提示词自动注入 pstack 能力

- **用户反馈**：pstack 的能力没有结合进门禁——要每个提示词自动带上对应的 pstack 能力，按 skill 规范开发。
- **做法**：pstack 真正的能力是 `upstream/skills/` 下 60 项（25 条 `principle-*` + architect / figure-it-out / correct / no-prose / blast-radius 等 playbook）。
  - `presets.mjs` 新增 `PSTACK`：`always` = AGENTS.md 必用的 12 条原则；`rules` = 12 条"提示词正则 → 能力"映射（设计/架构→architect，修 bug→fix-root-causes，再犯→correct，审查/精简→no-prose，并发→shared-state/idempotent，性能→benchmark-checklist…）。单一事实来源，`label` 进面板 ⓘ 表。
  - Host（`index.mjs`）用 `agent/inbox/inserted` + `agent/pre-step` 记下每个会话最近一条**人写的**提示词（`source.kind === 'user'`；`[canal-gates]` 续步与非 user 来源不算），系统提示动态 section 组装时按 `PSTACK.rules` 匹配：必用原则全文 + 命中能力全文（标明"能力 ← 规则"）+ 其余 48 项一行索引。`pstackMode`：auto / index / off。
  - 能力全文优先读会话 cwd 的 upstream（mtime/size 重读），否则包内 `pstack-skills.mjs`（`scripts/sync-pstack-skills.mjs` 生成：60 项索引 + 被引用 28 项全文，`--check` 校验）。
  - 面板「通用 → 给模型的 pstack 能力」三档分段控件，ⓘ 里是从预设目录生成的"提示词 → 能力"表（`07-*.webp`、`08-*.webp`）。
- **顺手修的弹层尺寸 bug**：面板 `min(900px,100%)` 里的 `100%` 在这个容器里不是定值，退化成"随内容"（实测 690×924、甚至贴左撑满）。改成 DSH SettingsRoot 同款 `calc(100vw/100vh …)` 并把 `inset` 拆成 longhand；重测 `[830,302,900,800]` 居中。
- **线上实测**：重组后本会话的系统提示里出现「### pstack 能力（按本条提示词自动注入）」：12 条必用原则全文 + 其余 48 项索引；用户这条提示词未命中任何规则（没有"本条提示词命中"行），符合设计。
- **回归**：smoke 77（新增 I 段：设计类→architect、修 bug→fix-root-causes/correct、续步/非 user 不覆盖、index/off/preset none、索引覆盖 upstream 全部 60 项）/ smoke-invariants 44 / render-panel 61；三份 `sync --check` 通过。pstack SKILL.md §7 补了对应行并重生成 `pstack-constraints.mjs`。

## 追加（0.5.1）：状态栏入口"开启后消失"

- **现象**：用户点开弹层再关闭后，状态栏的「门禁 N 条」药丸消失（`Slots.listSubTree(conversation.composer.dock)` 里 canal-gates 条目 `active:false`）；把插件行关掉再打开才回来。我自己也复现了一次：点开弹层约 1–5 秒后条目被弃用。
- **机制**：DSH 槽位的错误边界（`dsh-client-ui-renderer/scoped-slots.tsx` 的 `SlotErrorBoundary`）一旦捕获到条目子树的渲染异常，会 `console.error("slot entry crashed …")` 并**永久弃用**该条目。弹层之前是 `createPortal` 到 body 的，但 React 树仍挂在药丸下面——弹层里任何一次渲染抛错都会冒到槽位边界，入口和弹层一起消失。
- **没拿到的**：渲染进程的 console 只在 Desktop 崩溃报告里落盘（`main.js` 的 `RendererConsoleTail` → `persistCrashReport`），没有按需读取的入口，所以这次抛错的具体原文没有抓到；干净重挂后（关/开插件行）多次开、关、HMR 后再开都复现不了。
- **结构性修复（不依赖找到那次抛错）**：
  1. 弹层渲染进**独立的 React root**（`require('react-dom/client').createRoot` 挂到 body 下的 `div.cg-host`，关闭时 `unmount` 并移除）。它和药丸不共享一棵树，弹层崩了最多丢弹层，入口不受影响；没有 `react-dom/client` 时退回 portal，无 DOM（SSR 自测）时内联。
  2. 编辑器外面包一层**错误边界**（`EditorBoundary`）：出错时弹层内显示"编辑器出错了" + 错误原文 + 「重试」/「关闭」，Plugins → canal-gates 的 bundle 页同样受保护。
  3. 顺手修了"点遮罩关不掉"：之前把关闭挂在 overlay 上，而遮罩子元素铺满整个 overlay，`target === currentTarget` 永远不成立；现在挂在遮罩本身。
- **线上实测**：HMR 后开弹层 → `AXApplicationDialog` 边界 `[830,302,900,800]` 居中；点遮罩关闭 → 弹层消失、药丸仍在；`Slots.listSubTree` 里 canal-gates 条目开/关一轮后仍 `active: true`。
- **回归**：render-panel 62（模块表补上 `react-dom/client`；断言弹层外层是错误边界、源码走 `createRoot`）/ smoke 77 / smoke-invariants 44；`sync-client-catalog --check` 通过。

## 追加（0.5.2）：入口消失的真正原因——React #300，以及补上的交互测试

- **抓到原文**：错误边界上线后用户截图显示 `Minified React error #300`（Rendered fewer hooks than expected）。
- **根因**：`FieldRow` / `SwitchRow` 含 `useState`（ⓘ 展开状态），却被当普通函数调用（`FieldRow({...})`）——普通函数里的 hook 会被算进**调用方 Panel**。`bodies` 每次渲染把四个分区全部求值，所以切分区不抛；但点「不用预设」会让「给模型的 pstack 能力」那一行消失，下一次渲染 hook 数 −1 → #300 → 槽位错误边界弃用入口。和用户说的"开启后关闭"（把预设关掉）吻合。最小复现脚本：普通函数调用含 useState 的组件、数量减少 → 抛 #300；`h(Row, …)` 写法不抛。
- **修复**：ⓘ 的状态挪进 `HelpToggle`（真正用 `h()` 渲染），`FieldRow` / `SwitchRow` 本身不再含 hook；保留 0.5.1 的独立 root + 错误边界作为兜底。
- **用户批评成立**：之前的面板测试全是 `renderToString`，每次都是全新挂载，**测不到"再渲染"路径**。补了 `react-test-renderer` 交互测试（挂载后真的点）：切四个分区、点 ⓘ、**预设关→开**（修复前这一步抓到 #300：错误边界显示错误卡片；修复后通过）、展开门禁、新增门禁、保存 → `form.mutate` 收到只含 `rules` 的 ops 且 revision 透传、状态行"已保存并生效"。另加静态守卫：被当普通函数调用的行组件体里不许出现 hook。
- **pstack 整合的线上证据**：本轮用户提示词含"测试 / 验证"，系统提示自动出现「本条提示词命中（principle-test-behavior-not-implementation ← 测试 / 验证 / 验收；principle-prove-it-works ← 测试 / 验证 / 验收）」并注入了 `test-behavior-not-implementation` 全文——按提示词匹配能力这条路是通的。
- **门禁效果的真实验证**（本会话真实发起、执行前被拒、无文件落盘、`sys/orm` 干净、审计日志 3 条 deny）：`write /tmp/…_test.go` → `no-test-files`；`bash rm -f …/tmpl.go.tmpl` → `tmpl-keep-rm`；`write canal/sys/orm/live-probe.md` → `orm-readonly`。
- **线上 UI**：开弹层 → 「不用预设」→ 「canal 预设」来回切无错误卡片，关闭后药丸仍在、槽位 `active: true`。
- **回归**：render-panel 88 / smoke 77 / smoke-invariants 44；三份 `sync --check` 通过。

## 追加（0.6.0）：全部门禁证据、约束映射与完整编辑器

- **续接**：从 `session-9854cc16-08bb-4eab-9b37-7a6dc6316b75` 的配额/模型切换中断点继续。上次已写入列表水平留白和 go 包装脚本检查；本轮先做两份只读覆盖审计，再修功能缺陷，未把旧 PASS 数字当完成证据。
- **门禁语义修正**：`verify-before-commit` 不再接受 `go vet`；回合门禁只认真实命令段里的 `go run`，`echo go run` 不算，补续步上限测试。`read-before-patch` 新增 `requiresSamePath`（read A 不能改 B）；`pstack-first` 只认入口 SKILL.md 或 `skill pstack`。补 `meta.Raw`、DDL 类型/注释、根 Go/新平级包、模板删除恢复、go-build 残留等正反例；删除布局测试中的恒真断言和“仓库未改动”的绕过条件。
- **逐门禁证据**：新增 [gate-matrix.mjs](/Users/code/Desktop/Project/dsh-plugins/canal-gates/selftest/gate-matrix.mjs)。11 条工具门禁都走真实 pre-execute，deny/ask 时 next 不执行，安全 read 放行；10 条回合末门禁都在临时 git 仓库里用真实 shell + turn-stopping 触发并点名，修复后不续步；回合门禁覆盖未验证、vet、echo 与真实 Go 进程输出。矩阵 id 与 presets 强制相等，审计日志逐 id 核对。
- **pstack 能力与约束表**：全部 12 条映射有表驱动正例，另覆盖无命中、续步/非 user 不覆盖、三档、重叠去重及 `perfect` / `preview` / `debugger` / 上下文菜单 / 并行 HTTP / 否定新增等误匹配反例。`CANAL_GATES_DEBUG=1` 记录 prompt 摘要与命中或 `(none)`。[pstack SKILL.md §7](/Users/code/Desktop/Project/canal/.agents/skills/pstack/SKILL.md) 已明确门禁、架构/真实探针与判断类边界，不再有“尚无执行者”项；生成副本同步。
- **编辑器功能**：修掉“只填 id/reason 就保存无条件 deny”的高风险路径；id 与 Host 同格式校验，非法正则禁止提交。编辑保留 enabled/when/onlyIfCommand/requiresSamePath 和未知字段；自定义门禁逐条启停，新增 inv 条件与 turnGate.modifyTools 编辑；保存精确覆盖各顶层键，mutate=false/throw 保留草稿，revision conflict 放弃草稿。列表卡片为 `8px 16px` 留白。
- **一键证据**：`npm test`（[run-all.mjs](/Users/code/Desktop/Project/dsh-plugins/canal-gates/selftest/run-all.mjs)）统一跑语法/导入、三份同步检查、规则、不变式、逐门禁矩阵和真实 React 交互。最终全部命令通过的原始输出在 [selftest.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/selftest.out)；各套件计数只以该文件为准，不在本段另维护一份。
- **线上重组与 UI**：`set_plugin include:canal-gates enabled=true` 返回 `application: applied`，本轮系统提示已出现新的 go run 正则与规则表。真实 Desktop 窗口中：入口打开 `[830,302,900,800]` 弹层；工具门禁列表不贴边框（[09-tool-gates-spacing.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/09-tool-gates-spacing.webp)）；只填 id/reason 时“确定”仍 disabled 且提示至少一个匹配条件，取消后显示“没有未保存的修改”；关闭按钮、Esc、遮罩均关闭弹层，入口保持可用，Esc 后焦点回到入口。
- **最终 UX 复核**：修掉 IconBtn 丢 children 造成的空白关闭区，真实 Desktop 已见并点击右上角 X（[10-close-icon.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/10-close-icon.webp)）；清空续步文案现在删除用户覆盖并立即显示预设文案，保存值不含 message/undefined；分段控件选中样式统一使用实际 `aria-checked`。最终面板交互结果以最新 [selftest.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/selftest.out) 为准。
- **清理**：临时 React、预跑输出和本轮旧自测目录均已删除；smoke 两套测试增加退出清理，复跑前后临时 home 数量不增加。gate-matrix 的 git 夹具、Go 探针与 GOCACHE 均由 `finally` 清理。
- **边界**：真实 go run 证明命令成功发生，具体改动是否必须覆盖 PostgreSQL/HTTPS 仍由对应探针与证据评审判定；本轮没有用通用正则冒充该语义。明暗主题对照与窄屏响应式需另以真实视觉证据验收，SSR/RTR 不覆盖这些边界。

## 追加：自定义门禁端到端实测

- **草稿与保存**：分别用 `gates_add dryRun` 生成自定义工具门禁 `selftest-custom-deny` 和自定义回合末门禁 `inv-selftest-custom-probe`。两条只匹配本插件 cwd 与 `/tmp` 探针；向用户展示草稿并得到“保存并测试”确认后，依次 `dryRun=false` 保存。系统提示随即出现两条 id，状态栏计数从 21 变为 23，证明自定义配置进入实时快照。
- **自定义工具门禁**：`gates_test(write /tmp/canal-gates-custom-rule-probe.txt)` 命中 `selftest-custom-deny`；随后真实调用同一路径的 `write`，在执行前返回 `[canal-gates:selftest-custom-deny]`，文件未落盘。
- **自定义回合末门禁**：创建 `/tmp/canal-gates-custom-invariant-probe` 后结束回合，真实 `agent/turn-stopping` 产生续步，原文包含 `inv-selftest-custom-probe：自定义回合末门禁端到端测试：探针存在时续步。（1 处，如：custom-invariant-triggered）（第 1/2 次提醒）`。
- **清理与恢复**：删除探针；面板中点击自定义工具门禁“删除”后，外部操作关闭了弹层，草稿未保存，因此没有把这次点击算作完成。随后读取 profile，确认两条测试配置独占一个覆盖块，只删除该块。再次 `gates_test` 返回“不会被拦：没有规则命中”，系统提示不再包含两条 id，两个探针均不存在。

## 追加（0.7.0）：续步任务列表 + 回合开始前约定 + 独立页面

- **续步任务列表 `turnGate.tasks`**：替代单一 `message` 字符串，配置里按数组顺序书写，续步时以 `请按顺序完成以下续步任务：\n1. ...\n2. ...` 编号发给模型。旧 `message` 自动迁移为单条任务（Host `derive` 和面板 `normalizeTurnGate` 双端一致）。
- **回合开始前约定 `turnChecks`**（回应“为什么只有禁止、没有让他先做什么”）：与 `turnGate.enabled` 独立。只要配置了启用的约定，Host 通过 `systemPrompt.context` 注入动态上下文 `canal-gates:turn-contract`（回合开始清单）；`agent/turn-stopping` 逐项验收，未完成续步并列出缺失原因，与回合门禁共用 `maxSteersPerTurn` 防死循环。三种条目：
  - `tool`（前置工具监测）：按 tools / command / path / args 匹配成功调用记录；`beforeEdit: true`（默认）要求改代码前完成，未完成时 `tools/pre-execute` 直接 `deny` `write/edit/apply_patch`（或 `modifyTools` 指定工具）；`beforeEdit: false` 只在回合末核对。
  - `command`（验收命令）：回合末在会话 cwd 跑只读命令，`pattern` 命中 stdout 即过（无 `pattern` 时非空即过）。
  - `instruction`（语言约束）：注入清单要求遵守；给 `evidencePattern` 时本轮模型回复必须匹配（机械判据，不过则续步），不给则明确标为纯提示注入、不空转拦截。
- **独立页面（回应“都在一个页面里不优雅”）**：左侧导航拆为 6 个独立页——**通用 / 回合门禁 / 续步任务 / 回合约定 / 工具门禁 / 回合末门禁**。「回合门禁」页只有启用、改动工具、验证正则、改动路径、最多续步次数，保存不会把预设 `tasks` 抄进用户配置；「续步任务」页只管 `turnGate.tasks`（增删改、编号、最后一条禁删、空任务校验）；「回合约定」页只管 `turnChecks` 列表与三类表单。
- **线上抓到的真实缺陷（红→绿）**：线上首次打开「续步任务」页显示空任务 `1.` 并报红字错误、徽标为 `0`。根因：`saved.value` 经过 schemastery 校验，把用户没写的 `turnGate.tasks` 补成了默认空数组 `[]`（Host `clean(c.turnGate, true)` 会丢弃空数组，所以 Host 正常；但面板 `normalizeTurnGate` 保留了 `[]` 并把预设任务覆盖掉）。先把该输入写成 render-panel 回归测试，实测红（`183 PASS / 2 FAIL`），再修 `normalizeTurnGate` 丢弃空数组（同时保留用户输入的 `['']` 以正常触发空任务校验），转绿。
- **全量验证**：`npm test` 最终结果以最新 [selftest.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/selftest.out) 为准（全部命令 `RESULT PASS`）。
- **真实 Desktop 核对**：`set_plugin include:canal-gates enabled=true` 返回 `application: applied`，系统提示同步包含新约束表。真实弹层 6 个独立导航页逐项打开核对：「回合门禁」页只有门禁参数（[11-turn-gate-page.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/11-turn-gate-page.webp)）；「续步任务」页徽标 1、显示预设任务且无报错（[12-tasks-page.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/12-tasks-page.webp)）；「回合约定」页表单独立渲染（[13-turn-checks-form.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/13-turn-checks-form.webp)）。截图后关闭弹层，未写入测试配置。

## 追加（0.7.1）：生效目录自动读取当前会话目录

- **问题**：面板原先只给「会话工作目录（正则）」输入框，用户要手动敲正则才能限定目录。实际上 Host 一直从 `agent.session.header.cwd` 自动读当前会话目录，`cwdPattern` 只是“这条共享配置要在哪些目录生效”的范围过滤器；问题是没有给“当前目录”的自动入口。
- **修复**：`DockEntry` 从槽位 `useProjection('workingDirectory')` 读取当前会话目录传给 `GateDialog → Panel → RuleForm / InvariantForm / TurnCheckForm`；三个表单统一换成 `CwdScopeField`（用 `h()` 渲染）三档分段选择：**全部目录**（默认，清空 `cwdPattern`）/ **仅当前目录**（自动填入当前会话 cwd 的精确转义正则 `^...$`，显示只读匹配串与路径说明）/ **指定目录**（可编辑正则）。`sessionCwd` 不存在（如 Plugins 页）时只提供全部/指定目录，不伪造当前会话。
- **回归**：render-panel 新增 11 项（默认全目录、仅当前目录自动填值、切指定/全部、保存精确写入、特殊字符 `. ( ) +` 转义且不误匹配、无 sessionCwd 降级、从状态栏 `useProjection` 完整链路自动带入、`CwdScopeField` 静态 `h()` 守卫）。`npm test` 全部通过，结果见最新 [selftest.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/selftest.out)。
- **线上实测**：`set_plugin` 返回 `application: applied`。真实桌面打开状态栏入口 → 工具门禁 → 新增工具门禁 → 生效目录点「仅当前目录」：输入框无需手打即出现 `^/Users/code/Desktop/Project/dsh-plugins/canal-gates$`，下方提示“自动取当前会话目录”（[14-cwd-auto-current.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/14-cwd-auto-current.webp)）。随后未保存直接关闭弹层，`cordis.patch.yml` 无任何 `canal-gates` 测试覆盖残留。

## 追加（0.7.2）：续步任务与其他逻辑列表完全同一套逻辑

- **用户反馈**：「续步任务的逻辑你要跟其他的逻辑列表一样」。此前是 `<ol>` 里一排裸 `<input>` 行内编辑加小 × 按钮，和其他列表的紧凑行 + 行内开关 + 详情展开 + 独立表单不一致。
- **统一数据模型**：`turnGate.tasks` 归一为 `{ id, instruction, enabled }`（预设也改为该结构，如 `id: 'go-run-verify'`）。兼容旧 `message`（迁移为 `id: 'task-1'`）和字符串数组（迁移为 `task-N`）。Host 续步时**只发送 `enabled !== false` 的任务**并按列表顺序重排编号 `1. … 2. …`；全部被停用时给一条非空兜底提醒而不发空清单。
- **统一列表与表单**：
  - 删除旧的 `.cg-tasks` / `.cg-taskList` 裸输入样式；新增 `TaskRow` 复用 `CheckRow` 同款类与结构：序号 · 启用开关 · 类型标签 · 单行省略内容（点开看详情：完整内容、id、执行顺序、启停状态）· 「编辑」「删除」按钮（最后一条删除禁用）。
  - 右上角 `+ 新增续步任务` 进独立 `TaskForm`：`id`（预填未占用的 `task-N`，校验 2–64 格式与唯一性）+ `任务内容`（非空校验）+ `启用` 开关 + `取消`/`确定`。与规则/约定一样，点「确定」只改草稿（显示“有未保存的修改”），点底部「保存」才写入配置。
  - 左侧「续步任务」徽标改为显示**启用的任务数**（与工具门禁/回合约定徽标口径一致）。
- **测试与线上证据**：`npm test` 全部通过（规则 135、不变式 64、门禁矩阵 22、面板交互 212；原始结果见最新 [selftest.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/selftest.out)，新增停用任务不发送、全部停用兜底、TaskForm 校验/取消、行开关、详情展开收起、编辑保序、最后一条禁删、旧格式迁移等断言）。`set_plugin` 返回 `application: applied`，真实桌面打开「续步任务」页显示紧凑行（[15-tasks-unified-list.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/15-tasks-unified-list.webp)），点「新增续步任务」显示独立表单（[16-task-form.webp](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/16-task-form.webp)）。随后点「取消」并关闭弹层，确认“没有未保存的修改”，`cordis.patch.yml` 无测试残留。

## 追加（全功能线上实测审计）：真实 DSH 会话全链路验证

测试会话：`session-f4099e27-92a9-4dbb-a00f-125dfed3080f`（cwd `/Users/code/Desktop/Project/dsh-plugins/canal-gates`，插件版本 0.7.2）。所有临时测试配置都加 `cwdPattern` 锚定本插件目录，不触碰 canal 源码。原始会话日志与审计日志提取见 [live-audit.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/live-audit.out)，最终干净环境全量测试见 [selftest.out](/Users/code/Desktop/Project/dsh-plugins/canal-gates/docs/verification/2026-12-22-config-closure/selftest.out)。

| 测试对象 | 证据层级 | 实测结果 |
|---|---|---|
| 11 条预设工具门禁 + 10 条预设回合末门禁 + 回合门禁 | `gate-matrix.mjs` 真实 pre-execute / turn-stopping / shell / 临时 git 夹具 | 22 项全过：逐条触发且 id 与 presets 相等、修复后不续步、审计日志齐全。线上本会话另真实拦截：`tmpl-keep-patch`、`no-test-files`、`no-raw-dml`、`read-before-patch`、`no-test-files` / `orm-readonly` / `tmpl-keep-rm`（前序会话实测）。受 `CANAL_CWD` 锚定的 `no-redundant-identity`、`pstack-first`、`no-fixture-in-repo`、`verify-before-commit`、`commit-needs-consent` 不在非 canal 目录触发（设计如此），由矩阵在 canal cwd 真实钩子覆盖 |
| 自定义工具门禁 / 回合末门禁 | 本会话线上实测 | `selftest-custom-deny` 保存后真实 `write` 被 pre-execute 拒绝、无落盘；`inv-selftest-custom-probe` 在回合末真实点名续步；删配置后恢复。自定义 `ask` / `requiresScope: turn` / `enabled: false` / `when` / `onlyIfCommand` / `compare: baseline` 在真实钩子上 7 项全过（`/tmp` 夹具脚本，测后已删） |
| `turnGate.tasks` 结构化续步任务 | 本会话线上 `agent/turn-stopping` | 配置 `[task-a 启用, task-b 停用, task-c 启用]` 后写入探针不验证 → 真实收到续步：`1. 实时任务甲：验证结构化列表` / `2. 实时任务乙：收尾验证`，停用项未出现；执行验证后结束回合**未再续步**（正常放行） |
| `maxSteersPerTurn` 上限 | 本会话线上 `agent/turn-stopping` | 设 `maxSteersPerTurn: 1`，未验证收到 `第 1/1 次提醒`；仍不验证第二次结束 → **正常关闭不再续步** |
| `turnChecks` 上下文注入 | 本会话真实 `<system-reminder>` 与日志 | 配置后下一步模型输入真实出现 `### 回合约定（本回合开始前阅读…）` 和对应条目内容；移除后提示中不再出现 |
| `turnChecks` tool · `beforeEdit` 改前监测 | 本会话线上 pre-execute | 未做监测前 `write` 和 `edit` 均被 `[canal-gates:live-before-edit]` 拒绝（`apply_patch` 未读文件先被 `read-before-patch` 拒，规则顺序合理），3 个探针路径均无落盘；执行 `echo LIVE-PRE-CHECK-OK` 后 `write` 成功落盘（随后清理） |
| `turnChecks` command 验收 + instruction `evidencePattern` | 本会话线上 `turn-stopping` | 标记文件缺失且回复无证据词时，真实续步一次点名两条及具体原因（`第 1/2 次提醒`）；补齐标记文件并在回复中给出 `LIVE-EVIDENCE-OK` 后、**不移除配置**结束回合正常关闭、未再续步 |
| 面板真实保存 / 开关 / 自动当前目录 | 真实 Desktop UI 操作 + Host 联动 | 面板新增规则、选「仅当前目录」自动填当前目录、点「保存」显示 `已保存并生效` → 系统提示立即出现 `ui-live-save-probe`，真实 `write` 被拒未落盘 → 面板把该行 Switch 关掉保存 → 系统提示移除该规则，`gates_test` 不命中、真实 `write` 成功落盘；关闭弹层入口保持正常 |
| 还原与清理 | sha256 / 文件检查 | `cordis.patch.yml` 恢复到测试前备份，sha256 均为 `f4b7698460b0503a5342c52e476d8ee7af1a721c7685c33668b939421475484f`（字节级一致）；`canal-gates.state.json` `muted: []`；所有 `/tmp` 测试探针和临时脚本已删除；还原后 `npm test` 全量 `RESULT PASS`（smoke 135、invariants 64、gate-matrix 22、render-panel 212） |
