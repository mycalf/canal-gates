# 2026-12-23 统一能力修复验证

用户指出的问题（三张截图）：

1. canal-gates 项目的「通用」页缺少「给模型的 pstack 能力」；canal 项目有。
2. 预设区域在 canal-gates 只显示「不用预设」；改成「使用预设」并且**所有项目**都要有这个入口。
3. 左栏写「工具门禁 5」「回合末门禁 3」，但「预设门禁 (0)」列表一条都没有。

## 根因

- `client.js` 里 `groupCaps` 被 `d.preset === 'none' ? null : …` 隐藏——把「能力」绑在了「配置值」上。
- `countsOf(cfg, pstackLayer)` 在 live 路径只合并 pstack 层，不再读 preset catalog（`catalogs` 只在测试里注入）；而列表只显示 `catalog.rules`。
  结果：**计数有 5 条（pstack 层），列表却是空的**；canal 项目在 live 同样只算 5+3 而不是 11+10。
- 没有选中预设时，预设选择器只有「不用预设」一个选项；可安装来源只是文字提示，不能真的选。
- `normalize()` 把未写的 preset 默认成 canal；`seedConfig()` 给装有 pstack 的项目自动种 `preset: 'canal'`（此时 `.gate/presets/canal` 往往不存在）。

## 改动

- **通用页统一能力**（client.js）
  - `groupCaps` 无条件显示：所有项目都有「给模型的 pstack 能力」三档（自动 / 仅索引 / 关闭）。
  - 预设区固定为 **「使用预设 / 不用预设」** 两个选项（所有项目相同）。初版曾加了第二层具体预设选择器（`canal（来自 canal）`），用户明确要求删掉 → 已删；界面上不再出现具体预设名，具体用哪个预设在 `.gate/config.json` 里。
  - 选可安装预设 → 保存时 Host 把预设目录复制进当前项目并写入 `preset`；不需要手动 `/gates preset add`。
  - pstack 帮助表来自 Host 的 `pstackTable`（所有项目都返回）；⚠ 文案不再写 `presets.mjs`。预设字段不写 hint：pstack 条数/说明属于「给模型的 pstack 能力」分组，不混在预设字段下面。
  - `normalize()` 不再默认 `canal`，未设置就是 `none`。
- **计数与列表一致**（client.js + index.mjs）
  - `countsOf(cfg, catalog, pstackLayer)` 接收 live catalog；Panel 和状态栏药丸都用 Host 返回的 `source.catalog`，不再依赖测试注入的 `catalogs`。
  - 「预设门禁」Tab = `mergeLayer(pstackLayer.{rules,invariants}, catalog.{rules,invariants})`（同 id 预设覆盖）→ 列表、Tab 数、顶栏数来自同一份合并结果；通用层的行带「通用层」标签，可逐条开关（`disableRules`）。
  - Host GET 返回完整的 `pstackLayer`（含 pathPattern/commandPattern/requires 条件）与所有本地预设的 `catalogs`（切换草稿预览不再丢字段），以及 `turnGate` / `turnChecks`。
  - 回合门禁状态改为与 `derive` 一致：没有预设、没有 pstack Go 门禁、用户也没写 `turnGate` 时显示「关」（canal-gates 之前误显示「开」）。
  - `seedConfig()` 一律 `preset: 'none'`（新项目不替用户选预设）。
- **Host 安装**（index.mjs）
  - `discoverInstallablePresets()` 统一来源发现（默认 `~/Desktop/Project`，可用 `CANAL_GATES_PRESET_ROOTS` 追加）；`availableWithSource` 带 `fromName`。
  - PUT `/__canal-gates/config`：如果 `preset` 不在本项目、但属于可安装来源 → `cpSync` 到 `<项目>/.gate/presets/<id>/`，`audit preset-install`，`warmPreset`，再写配置；不存在又无来源 → 400 且不写配置。

## 自动验证（`selftest.out`，原始输出已归档）

`node selftest/run-all.mjs --out docs/verification/2026-12-23-unified-panel/selftest.out` → `RESULT PASS (all commands)`

| 自测 | 结果 |
|---|---|
| `selftest/smoke.mjs` | 292 PASS / 0 FAIL |
| `selftest/smoke-invariants.mjs` | 65 PASS / 0 FAIL |
| `selftest/gate-matrix.mjs` | 22 PASS / 0 FAIL |
| `selftest/render-panel.mjs` | 239 PASS / 0 FAIL |

新增 / 改写的关键断言：

- render-panel「统一能力」：live 项目路径 preset=none、pstackLayer 5/3 → 顶栏「5 条工具门禁 · 3 条回合末门禁」；通用页仍有 pstack 能力注入三档；有统一的「使用预设 / 不用预设」；工具门禁 Tab 为 (5) 且列出 `no-test-files`/`pstack-first`/`verify-before-commit`/`commit-needs-consent`/`read-before-patch`；回合末 Tab 为 (3) 且列出 `inv-no-test-files`/`inv-go-md-twin`/`inv-gocache-clean`；点「使用预设」**不出现**第二层具体预设按钮，保存 PUT 载荷 `preset=canal`。
- smoke PD：Host GET preset=none 时也返回 pstack 层 5 条（含条件）、`pstackTable` 12/12、可安装来源带 fromName；PUT `preset=testpreset` 会把 donor 项目的预设拷进本项目并写配置；随后 GET 的 `catalog`/`catalogs` 有该预设的规则与不变式；未知 preset 返回 400 且不写配置。
- 旧断言按新语义更新：`preset:none` 不再隐藏 pstack 能力；新项目一律种 `preset:none`。

## Host GET 两个真实项目（`host-route.out`）

只读 GET 真实项目数据（未保存、未改配置）：

- canal-gates：`preset=none`，pstackLayer 5 规则 + 3 不变式，`pstackTable` 12/12，本地预设 0 个，可安装 `canal:canal` → 合并后 **5 / 3**。
- canal：`preset=canal`，pstackLayer 5 + 3，catalog 6 + 7，本地预设 `[canal]`，`availableWithSource` 无其它来源 → 合并后 **11 / 10**；`catalogs.canal` 存在。

## 真实 DSH 线上弹层（CUA 截图，2026-12-23 02:30–02:35）

在 DSH（http://127.0.0.1:54137）的 canal-gates 会话里，`plugin_manager set_plugin enabled=true target include:canal-gates` 重载后点状态栏药丸「门禁 8 条 · 关」：

| 截图 | 观察到 |
|---|---|
| `01-general-unified-use-preset.webp` | 通用 → 预设：**使用预设 / 不用预设**（不再只有「不用预设」）；顶部「5 条工具门禁 · 3 条回合末门禁 · 回合门禁关」 |
| `02-general-use-preset-selected.webp` | **已废弃的旧状态**：初版点「使用预设」后第二层出现 `canal（来自 canal）`；用户要求删掉，见 `06` |
| `03-tool-gates-layer-list.webp` | 工具门禁 → **预设门禁 (5)**，5 行 `no-test-files` 等逐条可见，每行有「通用层」标签；与侧栏 5 一致 |
| `04-eof-gates-layer-list.webp` | 回合末门禁 → **预设门禁 (3)**，3 行 `inv-no-test-files` / `inv-go-md-twin` / `inv-gocache-clean` 可见，带「通用层」 |
| `05-pstack-caps-group.webp` | 通用页滚到底：**给模型的 pstack 能力** → pstack 能力注入「自动 / 仅索引 / 关闭」 |
| `06-general-only-two-preset-options.webp` | **最终状态**（03:20 后）：预设只有「使用预设 / 不用预设」两项，无第二层选择器；预设字段无 hint；顶部「5 条工具门禁 · 3 条回合末门禁 · 回合门禁关」 |
| `07-general-no-extra-hint.webp` | **最终状态**（03:25 后）：删掉预设字段下面那段 pstack 条数 + 说明（pstack 只属于 pstack 能力分组）；自定义约束下面保留它自己的「每行一条，自动注入系统提示。」 |

验证后已点「关闭」并把预设切回「不用预设」，未点「保存」：`.gate/config.json` 仍是 `{"preset":"none"}`，`.gate/` 下没有 `presets/` 目录；canal 项目的 `.gate/config.json` 仍是 `{"preset":"canal"}`。

## 未验证边界

- 没有在真实 GUI 里切到 canal 项目窗口；canal 的 UI 数字用 Host GET 真实数据（`host-route.out`）和 render-panel 的 canal 预设用例验证，两者走同一份客户端合并逻辑。
- 在 canal-gates 点「保存」会按设计把 canal 预设复制进 `.gate/presets/canal/` 并启用。该预设假设的是 canal 仓库结构（`sys/orm`、`dev/tmpl` 等），若在结构不同的项目启用 `inv-orm-untouched` 等不变式可能产生无意义输出/误报；README 已写明只应在结构匹配的项目里选它。未在真实 canal-gates 项目上执行保存以免替用户改真实配置（安装逻辑已在临时目录 smoke PD 中验证）。
