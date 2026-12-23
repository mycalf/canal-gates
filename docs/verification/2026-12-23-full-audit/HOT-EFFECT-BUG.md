# 2026-12-23 全功能真实测试发现：保存后 reload 让热生效失效（已修）

## 怎么发现的

在真实 DSH 弹层（cwd = canal-gates 项目）做「工具门禁 → 预设门禁 → no-test-files 开关」实测：

1. 把 `no-test-files` 开关关掉 → 点「保存」→ UI 显示「已保存并生效。」，顶栏从 5 条变成 **4 条**，侧栏工具门禁变 4，行显示「已停用」。  
   截图：`hot-01-save-disables-no-test-files.webp`。`.gate/config.json` 里确实写进了 `disableRules: ["no-test-files"]`。
2. 紧接着调用 `gates_test`（只读，同一 Host 进程）验证：`write /tmp/x_test.go` 仍然返回 **会被拦，命中 no-test-files**。→ **面板已显示 4、文件已改，但引擎仍然用旧规则**。

## 根因

- `readProjectConfig(cwd)` 用 mtime 缓存；`changed: true` 只在文件 mtime 变化后的**第一次**读出现。
- 面板保存 PUT 写文件后，客户端 `reload()` 立刻发 GET 刷新 UI；GET 里调用了 `readProjectConfig`，把这次 `changed: true` 消费掉并更新 mtime 缓存。
- 之后 `gates_test` / `tools/pre-execute` 再进 `live(cwd)` 时 `proj.changed === false`；而 `lastRaw` 的 `key / presetKey / pstackKey` 都没变（disableRules 不影响这几个 key）→ 条件不满足 → **跳过 `derive`，继续用旧 `lastState`**。

之前的 headless 用例都是「改文件 → 直接判定」，没有走「保存 → 客户端 GET reload → 再判定」这条真实链路，所以没抓到。

## 修复

`index.mjs` `live()`：把文件 `mtime` 存进 `lastRaw`，重算条件加 `lastRaw?.mtime !== proj.mtime`。
这样不管 GET 是否已经消费了 `changed`，只要 mtime 变化就一定重新 `derive`。

## 回归（`smoke.mjs` 新增 PE 段）

新增 4 条断言：

- `PE 基线：自定义规则命中` — PASS
- `PE 面板保存成功（去掉 rule）` — PASS
- `PE 保存 → GET 读回 后，gates_test 必须立刻不再命中旧规则` — **修复前 FAIL、修复后 PASS**
- `PE 再次保存（无 GET）后新规则立刻生效` — PASS

修复前 smoke：`295 PASS / 1 FAIL`（被上述第 3 条复现）；修复后：`296 PASS / 0 FAIL`。

## 线上复验（同一真实 DSH Host）

1. `plugin_manager set_plugin enabled=true include:canal-gates` 重载（读到的仍是 disableRules 状态）→ `gates_test` 不再命中 `no-test-files`（与文件一致）。
2. 在弹层里把 `no-test-files` 开关重新打开 → 保存：**同一条消息轮次里系统提示的「工具规则」列表立刻又出现 `no-test-files [deny]`**（说明保存后立即生效，而不是等下次重载）；`gates_test` 也立刻重新返回 3 条命中（含 no-test-files）。
   截图：`hot-02-save-reenables-no-test-files.webp`。
3. 结束：把 `.gate/config.json` 从测试前的备份还原，sha256 与测试前一致（`58b1ffe9…cc55`）；文件仍是 `{ "preset": "none" }`。弹层已关闭。

## 全量自测（修复 + 回归后）

`docs/verification/2026-12-23-full-audit/selftest.out`：smoke **296** / invariants **65** / gate-matrix **22** / render-panel **239** → `RESULT PASS (all commands)`。
