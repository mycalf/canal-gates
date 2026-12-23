# 通用页真实弹层交互验证（2026-12-23）

在真实 DSH 弹层（cwd = canal-gates 项目；`.gate/config.json` 先备份为 `{"preset":"none"}`）逐项操作后点「保存」。

| 操作 | 保存后配置文件实际内容 | 线上真实效果 |
|---|---|---|
| 在「自定义约束」textarea 填 `LIVE-AUDIT 2026-12-23 通用页约束保存测试` → 保存 | `constraints: ["LIVE-AUDIT 2026-12-23 通用页约束保存测试"]`（另 pstackMode auto、protectGates/failOpen/log/promptContract true） | 下一条系统提示立即出现 `### 自定义约束（来自本项目 .gate/config.json）` 与这条文本（热生效） |
| 点「仅索引」→ 保存 | `pstackMode: "index"` | 下一条系统提示从「必用原则全文 + 本条命中能力」变成 **`#### 全部能力索引`** 一行索引（三档里的 index 真生效） |
| 点「自动」+ 把「门禁自保护」「门禁自身异常时放行」「审计日志」三个开关关掉 → 保存 | `pstackMode: "auto"`, `protectGates: false`, `failOpen: false`, `log: false` | 下一条系统提示不再出现「门禁自保护已开启…」提示；恢复自动后能力全文恢复（见下方恢复） |
| 还原到备份的 `{"preset":"none"}` | sha256 `58b1ffe93a992847fe2a0adc7e8f96398790b7fd5f0a1afaac623f8d1202cc55`（与测试前一致） | 系统提示恢复 5 条规则 + 门禁自保护 + 必用原则全文 |

截图：

- `general-01-constraints-saved.webp` — 自定义约束写入后点保存，显示「已保存并生效。」「5 条工具门禁 · 3 条回合末门禁 · 回合门禁关」。
- `general-02-runtime-switches-off.webp` — 「门禁自保护」「门禁自身异常时放行」关掉后「已保存并生效。」（第三个「审计日志」在窗口下滚区，配置文件里 `log:false` 已确认）。

边界：三个开关的**引擎行为**（protectGates 拦不拦、failOpen 出错是否放行、log 是否写审计）由 smoke 的对应段真实驱动；本轮线上只验证了面板保存 → 配置值 → 系统提示变化。`promptContract` 在 UI 没有开关（只配置文件/默认开），未动。

验证后：`.gate/config.json` 已还原为测试前字节，弹层关闭。
