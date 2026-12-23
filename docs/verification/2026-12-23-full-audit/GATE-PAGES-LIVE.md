# 工具门禁页真实弹层操作 + 状态栏计数刷新 bug（2026-12-23）

在真实 DSH 弹层（cwd = canal-gates，配置先备份为 `{"preset":"none"}`）走完一条「新增 → 保存 → 生效 → 删除 → 保存 → 还原」链路：

## 1. 新增自定义工具门禁

- 工具门禁 → 自定义门禁 (0) → 「新增工具门禁」
- 填表：`id=live-audit-echo`、动作=拒绝、原因=`LIVE-AUDIT 工具门禁测试：不要 echo live-audit`、工具=☑ bash、`bash 命令（正则）= ^echo live-audit$`（截图 `gate-01-add-form-filled.webp`）
- 确定 → 保存。弹层立刻显示 **6 条工具门禁** / 自定义门禁 (1) / 行 `live-audit-echo` + 拒绝 + 编辑/删除，底部「已保存并生效。」（截图 `gate-02-added-rule-saved.webp`）。
- `.gate/config.json` 实际写入 `rules: [{ id: 'live-audit-echo', enabled: true, tools: ['bash'], commandPattern: '^echo live-audit$', requiresScope: 'turn', applyToDelete: false, requiresSamePath: false, action: 'deny', reason: '…' }]`。
- **下一条系统提示**立刻出现 `- live-audit-echo [deny]：LIVE-AUDIT 工具门禁测试：不要 echo live-audit`（热生效）。
- `gates_test({tool:'bash', command:'echo live-audit'})` 命中 `live-audit-echo`。
- **真实 bash 调用** `echo live-audit` 被 pre-execute 拒：`Error: [canal-gates:live-audit-echo] LIVE-AUDIT 工具门禁测试：不要 echo live-audit`。命令没执行。

## 2. 发现的第二个 bug：状态栏药丸不更新

保存后弹层自己的头部显示 6 条工具门禁 / 3 条回合末门禁（总 9），**但关闭弹层后状态栏药丸还写「门禁 8 条 · 关」**。

根因：`DockEntry` 与弹层 `Panel` 各自调一次 `useProjectConfig()`，是两份独立 state；保存后只有弹层那一份 `reload()`，药丸那份不动（它只在挂载/切 cwd 时读）。

修法（client.js）：模块级 `configVersion` + `useSyncExternalStore` 订阅。`useProjectConfig` 的 effect 依赖 `version`，`save` 成功后 `bumpConfigVersion()` → 药丸和弹层两套 hook 一起重新 GET。新增 render-panel 回归：

- `药丸初始显示 1 条` — PASS
- `弹层保存后药丸计数自动刷新（不用关掉重开）` — PASS（修复前 FAIL，药丸停在 1 条）

## 3. 删除规则 + 线上复验计数刷新

- 修复重载后：药丸显示 9 条（6+3，配置里已有 live-audit-echo）。
- 弹层 → 工具门禁 → 自定义门禁 (1) → `live-audit-echo` 行的「删除」→ 保存 → 关闭弹层：**药丸自动回到「门禁 8 条 · 关」**（不刷新、不重载）。
- 系统提示立即不再有 live-audit-echo 规则；配置去掉 rules。
- 最后用本地备份字节还原：sha256 `58b1ffe9…cc55` = 测试前，文件回到 `{"preset":"none"}`。

## 4. 自动自测（本轮修复后）

`docs/verification/2026-12-23-full-audit/selftest.out`：smoke **296** / invariants **65** / gate-matrix **22** / render-panel **241**，`RESULT PASS (all commands)`。

## 未在线上做的部分

- 编辑已有规则的表单（编辑回显/校验/保存）是 headless 交互测试覆盖的，线上这轮只做了新增+删除。
- 回合末门禁的新增/编辑/删除、回合门禁/续步任务/回合约定三页的线上表单，仍待下一轮。
