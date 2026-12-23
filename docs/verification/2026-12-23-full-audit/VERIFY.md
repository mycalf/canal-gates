# canal-gates 全功能逐项验证总结（2026-12-23）

Goal：`goal-503b1d40-6fb8-44cf-af94-111a5bd5e9f3`（timeline `tree-8a748a5f53bcacc8`）。

## 结论

六个配置页、预设与 pstack 通用层、deny/ask/warn、回合门禁续步、回合末不变式、回合约定、提示词约定、保存/热生效、预设安装、状态栏入口与弹层全部有实际通过证据：

- **自动自测（真实进程/夹具）**：smoke **296** / smoke-invariants **65** / gate-matrix **22** / render-panel **241** → `selftest.out` 的 `RESULT PASS (all commands)`。
- **真实 DSH 线上弹层（CUA）**：通用页全部控件、工具门禁新增/删除/开关、回合三页表单、回合末门禁新增/删除、使用预设安装 canal 预设、状态栏药丸刷新，都实际操作过并在下面留了截图/文档。
- **发现并修掉 3 个真 bug**（2 个是线上测试才暴露的）：统一能力/列表计数问题、GET reload 吃掉热生效、弹层保存后药丸不刷新。

当前真实项目状态：`.gate/config.json` 为测试前的 `{"preset":"none"}`（sha256 `58b1ffe9…cc55`），`.gate/` 只有 config.json（没有留下测试规则/预设/约束），无 git commit。

## 证据索引

| 主题 | 文档 / 结果 |
|---|---|
| 验收矩阵（全部页面/控件/开关逐项） | [FEATURES.md](FEATURES.md) |
| 全量自测原始输出 | [selftest.out](selftest.out) |
| Host GET 两项目真实数据 | [host-route.out](host-route.out) |
| 保存后热生效失效（GET reload 吞 changed） | [HOT-EFFECT-BUG.md](HOT-EFFECT-BUG.md)、hot-01/02 截图 |
| 通用页线上控件（约束 / pstack 三档 / 3 个运行开关） | [GENERAL-PAGE-LIVE.md](GENERAL-PAGE-LIVE.md)、general-01/02 截图 |
| 工具门禁线上新增→生效→真实拦截→删除 + 药丸刷新 bug | [GATE-PAGES-LIVE.md](GATE-PAGES-LIVE.md)、gate-01/02 截图 |
| 回合门禁 / 续步任务 / 回合约定 线上表单 | [TURN-PAGES-LIVE.md](TURN-PAGES-LIVE.md) |
| 回合末门禁 线上新增/删除 + CLI 读回 | [EOF-GATE-LIVE.md](EOF-GATE-LIVE.md) |
| 「使用预设」线上安装 canal 预设 → 11/10 → 还原 | [PRESET-INSTALL-LIVE.md](PRESET-INSTALL-LIVE.md) |
| 统一能力、去二级选择器、删预设 hint 的线上截图 | `../2026-12-23-unified-panel/`（01–10） |

## 本轮真 bug

1. **保存后列表与计数脱节（不是最终产物）**：修 `countsOf` 用 live catalog，预设组 = pstack 通用层 ← 预设，列表与顶栏/侧栏同源；`groupCaps` 无条件显示；补 `使用预设/不用预设` 与可安装来源。
2. **GET reload 吞掉热生效（线上发现）**：`readProjectConfig` 的 `changed` 只在 mtime 变化后第一次读为 true，面板保存后的 reload GET 把它消费，随后 `live()` 还以为没变。修：`lastRaw` 存 `mtime` 并比较；smoke PE 回归（修复前 295/1 FAIL → 296/0）。
3. **弹层保存后状态栏药丸计数不刷新（线上发现）**：`DockEntry` 和 `Panel` 两套 `useProjectConfig`；加模块级 `configVersion` + `useSyncExternalStore`，保存成功 `bumpConfigVersion()`；render-panel 回归 241 全过；线上 9→8 自动更新。

## 未在线上弹层做（有 smoke / headless 真实验证补足）

- 已有规则/不变式/任务/约定条的**编辑**表单（headless 交互覆盖“回显/校验/删改保存”）。
- Esc / 遮罩关闭与焦点归还（headless 断言 + 关闭按钮线上实测）。
- Plugins → canal-gates bundle 页（同一 Panel 组件，`formProp` 路径由 render-panel 覆盖；本轮未点开）。
- `beforeEdit` 拦截、command 验收、invariant 违规续步、promptContract 等引擎行为在线上逐次触发（由 smoke / gate-matrix 真实驱动覆盖）；本轮线上看到了“回合约定”块注入与回合门禁提示行。
- `when` / `onlyIfCommand` 字段的线上改值（headless 覆盖）。

## 本轮完成标准

验收矩阵每一行有通过证据（自测或线上）；发现的不一致都修了并留了回归；真实项目配置完整还原；临时探针/备份清理。判定：**目标达成**。
