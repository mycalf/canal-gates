# 回合门禁 / 续步任务 / 回合约定：真实弹层表单验证（2026-12-23）

在真实 DSH 弹层（cwd = canal-gates；配置先备份）逐页填写 → 确定 → 保存 → 读回配置 → 看下一轮系统提示变化 → 用备份字节还原（sha `58b1ff…cc55`）。

## 回合门禁页

把四个参数都改了并保存：

| 字段 | 填的值 | `.gate/config.json` 里的 `turnGate` 实际值 |
|---|---|---|
| 哪些工具算改动 | `bash, read` | `modifyTools: ["bash","read"]` |
| 验证命令 | `^(echo|ls)(\s|$)`（JS 字符串里多写了转义，实际存成 `^(echo|ls)(\\s|$)`；仅作为输入回显） | `verifyPattern` 同上 |
| 改动路径 | `\.(ts|tsx)$`（同样实际存成 `\\.(ts|tsx)$`） | `modifyPathPattern` 同上 |
| 每回合最多续步 | `5` | `maxSteersPerTurn: 5` |

- 保存后下一轮系统提示立刻出现：`回合门禁：改了代码后必须先验证（bash 命令匹配 /.../）…` 与 `回合末不变式…`（热生效）。
- 观察：**保存这些字段后「启用」开关显示为开**——这是 `derive` 的既有规则（用户层只要写了 `turnGate` 任一键即视为启用，README 第 103 行；`userWantsGate`），不是 bug。
- CUA 观察：对 `AXIncrementor` 用 `setValue(5)` 结果变成 0（React number input 的清空中间态），改用 `AXIncrement` 五次后到 5，配置保存为 5。是 CUA/React 的数值输入细节，不是产品缺陷。

## 续步任务页

- 续步任务 0 → 新增续步任务 → id 默认 `task-1`（改成 `live-audit-task`）、任务内容 `LIVE-AUDIT 续步任务：验证表单保存与编号发送`、启用开 → 确定 → 保存。
- `.gate/config.json` 的 `turnGate.tasks` 实在写入：`[{ id: "live-audit-task", instruction: "LIVE-AUDIT 续步任务：验证表单保存与编号发送", enabled: true }]`；侧栏/页签计数变 1。

## 回合约定页

- 回合约定 0 → 新增回合约定 → `id=live-audit-check`、类型选「回复约定」（默认）、约定内容 `LIVE-AUDIT 回复约定：最终回复必须写明 ARMED-OK`、回复履约证据（正则）`ARMED-OK` → 确定 → 保存。
- `.gate/config.json` 的 `turnChecks` 实在写入：`[{ id:"live-audit-check", kind:"instruction", instruction:"…", enabled:true, beforeEdit:true, evidencePattern:"ARMED-OK" }]`。
- **保存后下一条 system prompt 立刻出现「### 回合约定（本回合开始前阅读…）」块**，列出 `live-audit-check` 及「本轮回复须包含匹配 /ARMED-OK/ 的履约说明」——回合约定的上下文注入真生效。

## 还原

以上改动全部只用于测试：读完配置后立刻用本地备份覆盖 `.gate/config.json`（sha256 回到 `58b1ffe93a992847fe2a0adc7e8f96398790b7fd5f0a1afaac623f8d1202cc55`，内容 `{ "preset": "none" }`），再关闭弹层。最终系统提示恢复为 5 条规则 + 门禁自保护 + 必用原则全文。

未做：这三页的「编辑 / 删除」线上操作（headless 交互已覆盖）；`beforeEdit` / command 验收的线上触发（smoke K 覆盖）。
