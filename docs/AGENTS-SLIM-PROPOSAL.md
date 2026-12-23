# AGENTS.md 减负方案（待批准，未执行）

依据 pstack `/correct` 与 `no-prose`：**有了确定性执行者的规则，删掉对应散文，只留一句指向执行者；没有执行者的判断类规则保留。**
执行者全部在 `~/Desktop/Project/dsh-plugins/canal-gates`（预设 `presets.mjs`、分层表 `scripts/check-layering.mjs`），对应表见 `.agents/skills/pstack/SKILL.md` §7。
现状 AGENTS.md ≈ 33 KB；按本方案预计 ≈ 12 KB。**没有执行者的内容一个字不删。**

## A. 已被门禁接管 → 压成一句（指向执行者）

| AGENTS.md 位置 | 现在的执行者 | 改为 |
|---|---|---|
| 「一切从哪来」里的 **禁止画蛇添足的数据结构** 整条 | `no-redundant-identity` + `inv-no-redundant-identity` | 一句：实例只有 `sys_event_instances`；禁用标识符由门禁拦（规则↔执行者表 §7）。设计理由保留在 `docs/design/data-structure.md` |
| **依赖方向严格单向** 整段 | `inv-import-boundary` | 一句：层级表在 `scripts/check-layering.mjs`；新包先登记层级；sys ↛ apps/events/models；apps ↛ models |
| `dev/tmpl/tmpl.go.tmpl` **存在且不可删除**（出现 3 处） | `tmpl-keep-patch` / `tmpl-keep-rm` / `inv-tmpl-exists` | 保留一处一句，其余删除 |
| **不在根目录新建平级包；不添加 Makefile** | `inv-repo-layout` | 一句 |
| **DDL 只能手写 SQL…框架/ORM 不建表** | `inv-no-ddl-in-go` | 一句 |
| **所有 DML 必须经 ORM 链…不使用 expr.Raw/meta.Raw**（出现 3 处） | `no-raw-dml` + `inv-no-raw-dml` | 保留一处一句，其余删除 |
| **不修改 sys/orm 源码**（出现 4 处） | `orm-readonly` + `inv-orm-untouched` | 保留一处一句，其余删除 |
| **每次开发前先读 pstack** | `pstack-first` | 一句（agent 没读就改 Go/SQL 会被拦） |
| **每个 Go 文件同目录同名 .md，改代码就同步** | `inv-go-md-twin` | 一句 |
| **验证必须真实…不得用 _test.go/编译通过当验收；仓库不留 _test.go**（出现 3 处） | `no-test-files` + `inv-no-test-files` + 回合门禁（只认 `go run`） | 保留一处一句，其余删除 |
| **GOCACHE 每轮放临时目录，跑完删除** | `inv-gocache-clean` | 一句 |
| **探针/夹具不进仓库**（出现 2 处） | `no-fixture-in-repo` | 保留一处一句，其余删除 |
| **提交 git 前必须得到用户明确同意；不擅自 add/commit**（出现 2 处） | `verify-before-commit` + `commit-needs-consent` | 保留一处一句 |
| 「DML API 边界（2026-12-21 用户纠正）」整节 | 同上三条 | 压成两句 + 指向 SKILL.md §7 |

## B. 文档/证据口径（重复最多的错，ERR-033～037 共 9 次）→ 改为"只引用，不抄数字"

这一类**没有门禁**，根因是同一份状态手抄在 8 个文件里。建议（需要你拍板，属于结构改动）：

1. 「项目」「验证索引」「当前状态 / 验证边界」「当前验证状态与证据边界」四段里的全部数字与文件清单**从 AGENTS.md 删除**，改为一句：**"当前证据以 `docs/verification/<最新轮>/README.md` 为唯一来源；本文件不抄数字。"**
2. 后续可选：`docs/verification/.../README.md` 的数字由脚本从 `*.out` 末尾的 `SUMMARY` 行生成（build-the-lever），文档只引用——这一步另立任务。

## C. 保留不动（判断类，没有执行者）

- 「一切从哪来」的设计哲学（道生一…）、flow 同时是配置地图和实例化地图、每加一列必须回答…
- 子系统表（设计参考）
- EFA 权限系统说明、`AuthorizeChain` 自动接线、读视图边界（架构说明，执行者是代码本身）
- pstack 必用原则清单、「具体落地」
- 常用命令（命令本身）、「不用 go build/test 当验收」
- `apps` 不写业务、`sys` 杜绝业务硬编码（判断类）

## 执行方式

- 等正在改 AGENTS.md 的另一个会话停下；用 `apply_patch` 按 A 表逐段替换；B 需要你明确同意。
- 改完 `wc -c AGENTS.md` 贴数字；不减能力：每条被删散文都能在 SKILL.md §7 找到执行者。
- 不会动 `events/apps/models` 等业务目录，不碰 `dev/tmpl`。
