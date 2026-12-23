# canal-gates 1.0.0 全功能线上验证（2026-12-22）

会话：`session-f4099e27-92a9-4dbb-a00f-125dfed3080f`，cwd `canal-gates`（`preset: none`），DSH Desktop 0.3.0-rc.4。插件 1.0.0：通用化（预设归项目）+ fs-intent 层。

原始证据：[audit-tail.out](audit-tail.out)（Host 审计日志最后 40 条判定事件）、[selftest.out](selftest.out)（最终全量自测）。

## 结论

**线上真实**（真实 DSH 工具调用 / 系统提示 / 回合续步，不是夹具）：

| # | 功能 | 结果 | 证据 |
|---|---|---|---|
| 1a | `requiresMarker` 防误装 | ✓ | canal-gates 项目选 canal 预设但缺标志 → `gates_test` 零命中 |
| 1b | 补标志后立即生效 | ✓ | 建标志文件 → 系统提示立刻出现 11 条规则，不重载 |
| 2a | 面板预设选项来自项目 | ✓ | 分段控件 `canal \| 不用预设`，提示「项目里有 1 个可选预设（.gate/presets/）」 |
| 2b | 面板切预设保存 | ✓ | `"preset":"canal"` 写进项目文件，profile 零残留 |
| 2c | 面板新增规则保存 | ✓ | 行出现、Tab 计数 `(1)`、导航 `工具门禁 1`；稳定后真实 `write` 被 `ui-1-0-probe` 拦（审计 `deny`） |
| 3 | 工具门禁 11 条 | 11/11 | 真实 deny：orm-readonly、no-test-files、no-raw-dml、tmpl-keep-patch、tmpl-keep-rm、verify-before-commit、read-before-patch、no-redundant-identity；commit-needs-consent 真实转审批（审批关闭→拒绝）；pstack-first deny 后 read 放行；no-fixture-in-repo 与 pstack-first 的 canal 路径用 `gates_test(cwd=canal)` 验证（走同一份 `decideWrite`） |
| 5a | 回合门禁：退出码 1 | ✓ | `go run` 语法错误 `[exit code: 1]` → 续步，未被当成验证 |
| 5b | 回合门禁：退出码 0 | ✓ | 真实输出 `probe` → 「未验证」续步消失 |
| 6 | 回合末不变式 | ✓ | `inv-tmpl-exists` 真实触发（点名 `missing`），修复后停止续步；其余 9 条由离线矩阵覆盖 |
| 7a | turnChecks 上下文注入 | ✓ | 系统提示出现「回合约定」三条，tool/command/instruction 格式各正确 |
| 7b | beforeEdit 拦截/放行 | ✓ | 未读 monitor 时 `write`/`apply_patch` 均拦；read 后放行 |
| 7c | command + evidence | ✓ | flag `OK` + 回复含 `EVIDENCE-10-OK` → 回合正常放行 |
| 9a | 自保护三类 | 3/3 | 写静音文件、`bash >>` 静音文件、patch 加 `disableRules` 全部执行前拒绝，零残留 |
| 9b | gates_add | ✓ | dryRun 起草 → 保存写项目文件 → 真实 bash 立即被拦 |
| 9c | /gates | ✓ | 报告正确（预设无 / 规则 1 条 / 门禁关）；用户 `off` 放行、`on` 恢复（handler 级，与用户敲命令同代码） |
| 4 | fs/write-intent | 离线 | **线上无法独立触发**：`tools/pre-execute` 永远在前且共用同一份 `decideWrite`，工具层 deny 后不到 fs 层（审计 `fs-intent-deny` = 0）。它是防御层；离线 9 条已证逻辑 |

**离线夹具**：`npm test` 191 / 64 / 22 / 228 全过（smoke / 不变式 / 门禁矩阵 / 面板）。矩阵覆盖 11 条工具门禁真实 pre-execute + 10 条不变式真实 shell + 回合门禁。

## 本轮修掉的真 bug（都由线上实测发现）

1. **标志文件变化不触发重算**：补上 `requiresMarker` 文件后预设一直不生效。修法：标志 mtime 纳入 `live()` 缓存键。固化：smoke Q 段 3 条。
2. **beforeEdit 误拦 bash 写非代码文件**：无预设时 `echo > monitor.json` 被拦——而它正是要读的监测文件。修法：bash 写入必须明确命中 `modifyPathPattern` 才算改代码。固化：smoke R 段 4 条。
3. **测试删用户配置**（上轮遗留，本轮确认修复）：三个套件退出钩子曾删 canal 的 `.gate`；改为备份/还原，跑完全量哈希不变。

## 已知边界

- **Host 重载后头几秒**工具监听器未就绪：`gates_test` 报 unknown、面板保存后短暂不拦。是重载时序，不是配置生效问题（稳定后同一配置立即生效）。
- **预设复制到别处后 `{{project}}` 指向复制目标**：canal 规则复制到 canal-gates 后只管 canal-gates 路径。这是对的（预设管它所在的项目），但 canal 规则必须在 canal 会话里测。
- **`run_code` 不经 FileSystem**：沙箱原生 Node 直接调系统调用，任何进程内钩子（含 mstar 的 fs-intent）都拦不住；由回合末不变式兜底（上轮实测 `inv-orm-untouched` 抓到过）。

## 收尾

- 两项目 `config.json`、profile `cordis.patch.yml`、canal 预设包：与测试前**字节级一致**（`cmp` / sha256 比对）。
- `/tmp` 探针全清；canal `sys/orm` 干净（清掉了上轮遗留的 run_code 探针）。
