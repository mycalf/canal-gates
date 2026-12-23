# 回合末门禁页真实弹层新增/删除验证（2026-12-23）

- 回合末门禁 3 → 自定义门禁 (0) → 「新增回合末门禁」
- 填表：`id=live-audit-inv`、比较方式=`有任何输出就算`（absolute）、`只读 shell 命令=true`、原因 `LIVE-AUDIT 回合末不变式：永远通过` → 确定 → 保存。
- `.gate/config.json` 实际写入：
  `invariants: [{ id: "live-audit-inv", enabled: true, run: "true", compare: "absolute", reason: "LIVE-AUDIT 回合末不变式：永远通过" }]`
- 立刻用真实 CLI `node bin/check.mjs . --list` 读回：4 条不变式列表中出现 `live-audit-inv [绝对]：…`（与 pstack 3 条并列）。
- 然后弹层删除该行 → 保存 → 弹层不再列 live-audit-inv。关闭弹层。
- 从本地备份还原：sha256 `58b1ffe9…cc55`，配置回到 `{"preset":"none"}`。

未做：回合末门禁行的编辑（headless 编辑保留字段用例已覆盖）；`absolute` 违规触发的真实回合末续步（smoke-invariants H / smoke 回合末段覆盖）；`when` / `onlyIfCommand` 字段的线上改值（headless 已覆盖）。
