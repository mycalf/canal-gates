# 预设安装真实弹层验证（2026-12-23）

从原始配置 `{"preset":"none"}`（无 `.gate/presets/`）开始：

1. 弹层 → 通用 → 点「使用预设」→ 保存（之前已在 `availableWithSource` 里看到可安装来源 `canal`，来源 canal 项目）。
2. 保存后 Host PUT 自动把 `<canal>/.gate/presets/canal/` 复制到 `canal-gates/.gate/presets/canal/`，配置写 `preset: "canal"`。
3. **弹层立刻显示**「11 条工具门禁 · 10 条回合末门禁 · 回合门禁开」，左栏工具门禁 11 / 回合末门禁 10；`catalogs.canal` 生效。
4. **下一条系统提示**立刻多出 canal 预设 6 条规则（orm-readonly、tmpl-keep-patch、tmpl-keep-rm、no-raw-dml、no-redundant-identity、no-fixture-in-repo）与预设的 7 条不变式（总 10 条）；这是已安装的 canal 预设生效的直接证据。
5. 验证完用备份还原：`cp` 备份的 `{"preset":"none"}` 到 `.gate/config.json`，`rm -rf .gate/presets/canal`（并删空 presets 目录）。sha256 回到 `58b1ffe9…cc55`，`.gate` 只剩 config.json；系统提示恢复 5 条 pstack 通用规则。

边界：真实线上验证了「可安装预设 → 使用预设 → Host 自动复制并启用 → 系统提示/计数变化 → 还原」。没有保留 canal 预设在 canal-gates（它是 canal 仓库结构的预设；因为 pstack marker 存在 `requiresMarker` 会通过，能生效，但 canal 专属不变式在 canal-gates 非 git 仓库可能产生无意义输出）。
