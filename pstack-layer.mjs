/**
 * pstack 通用约束层 —— 装了 pstack 的项目都要守的规则，与预设无关。
 *
 * 分层（自下而上覆盖）：
 *   1. 通用层（本文件）：pstack 自己规定的约束（§4 证明不靠自述、§5 硬约束、§6 自检），项目里有 .agents/skills/pstack/SKILL.md 就生效
 *   2. 预设层（项目 .gate/presets/<id>/）：项目专属规则（如 canal 的 sys/orm 只读、模板不可删）
 *   3. 项目配置（.gate/config.json）：disableRules / 自定义规则 / 覆盖
 *
 * 这里只放 pstack 原文明确要求的、与项目结构无关的规则；任何依赖具体目录/包名的规则都是项目专属，不在这。
 * 标志文件：.agents/skills/pstack/SKILL.md（pstack 是项目自带的 skill）
 */
export const PSTACK_MARKER = '.agents/skills/pstack/SKILL.md'

export const PSTACK_RULES = [
  {
    // pstack §4：仓库不留 _test.go；验收必须用真实 go run 程序
    id: 'no-test-files',
    tools: ['write', 'edit', 'apply_patch', 'bash'],
    pathPattern: '_test\\.go$',
    action: 'deny',
    reason: '仓库不留 _test.go；验收必须用真实 go run 程序（pstack §4）。',
  },
  {
    // pstack §4：开发前先读 pstack
    id: 'pstack-first',
    tools: ['write', 'edit', 'apply_patch', 'bash'],
    pathPattern: '\\.(go|sql)(\\.md)?$',
    requires: { tools: ['read', 'skill'], argsPattern: '(?:"name"\\s*:\\s*"pstack"|"file_path"\\s*:\\s*"(?:[^"]*/)?\\.agents/skills/pstack/SKILL\\.md")' },
    requiresScope: 'agent',
    action: 'deny',
    reason: '开发前先读 pstack：用 skill 工具加载 pstack，或 read .agents/skills/pstack/SKILL.md（pstack §4）。',
  },
  {
    // pstack §4：真实验证，不靠自述——commit 前必须有真实 go run
    id: 'verify-before-commit',
    tools: ['bash'],
    commandPattern: '\\bgit\\s+commit\\b',
    requires: { tools: ['bash'], commandPattern: '^(?:cd\\s+(?:"[^"]+"|\'[^\']+\'|[^\\s;|]+)\\s*&&\\s*)?(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|\'[^\']*\'|\\$\\([^)]*\\)|[^\\s;&|]+)\\s+)*(?:\\S+/)?go\\s+run(?:\\s+[^;|\\n]*)?$' },
    requiresScope: 'turn',
    action: 'deny',
    reason: '本轮没有真实验证证据（go run；go vet 不算验收）。先用临时 GOCACHE 跑真实验证并贴出结果，再提交（pstack §4）。',
  },
  {
    // pstack §5：不执行 git commit / add，除非用户明确同意
    id: 'commit-needs-consent',
    tools: ['bash'],
    commandPattern: '\\bgit\\s+(add|commit|push)\\b',
    action: 'ask',
    reason: 'pstack §5：提交 git 前必须得到用户明确同意。',
  },
  {
    // pstack §6：改代码前先 read 目标文件
    id: 'read-before-patch',
    tools: ['write', 'edit', 'apply_patch', 'bash'],   // edit/write 也要：只拦 apply_patch 的话用 edit 就绕过去了
    requires: { tools: ['read'] },
    requiresScope: 'agent',
    requiresSamePath: true,
    action: 'deny',
    reason: '改代码前先用 read 读过目标文件（pstack §6）。',
  },
]

export const PSTACK_INVARIANTS = [
  {
    id: 'inv-no-test-files',
    cwdPattern: '^{{project}}$',
    compare: 'absolute',
    run: "find . -path ./node_modules -prune -o -path ./.git -prune -o -name '*_test.go' -print",
    reason: '仓库不留 _test.go；验收必须用仓库外的真实 go run 程序（pstack §4）。',
  },
  {
    // pstack §5：改了 .go 必须同步同目录同名 .md
    id: 'inv-go-md-twin',
    cwdPattern: '^{{project}}$',
    // 只看本轮改动过（git status 非 D）且不是 sys/orm（已设计好的基础，有自己的只读规则）的 .go
    run: 'for f in $(git status --porcelain -- \'*.go\' | awk \'substr($0,1,1)!="D" && substr($0,2,1)!="D" {print $NF}\' | grep -v \'^sys/orm/\'); do [ -f "$f.md" ] || { echo "缺 $f.md"; continue; }; git status --porcelain -- "$f.md" | grep -q . || echo "改了 $f 但未同步 $f.md"; done',
    reason: '改了 .go 必须同步同目录同名 .md（结构体/方法用途、用法、验证证据；pstack §5）。',
  },
  {
    // pstack §5：GOCACHE 必须临时，跑完删除
    id: 'inv-gocache-clean',
    cwdPattern: '^{{project}}$',
    onlyIfCommand: 'GOCACHE\\s*=|mktemp\\s+-d\\s+\\S*canal-go',
    run: 'ls -d /tmp/canal-go.* "${TMPDIR:-/tmp}"/go-build* 2>/dev/null',
    reason: 'GOCACHE / go-build 临时目录没清理（pstack §5：每轮放临时目录，跑完删除）。',
  },
]

// pstack §4：改了 Go/DDL 必须真实 go run（真实 PostgreSQL + HTTPS）并贴结果
export const PSTACK_TURN_GATE = {
  enabled: true,
  modifyTools: ['write', 'edit', 'apply_patch'],
  modifyPathPattern: '\\.(go|go\\.mod|sql)$',
  verifyPattern: '^(?:cd\\s+(?:"[^"]+"|\'[^\']+\'|[^\\s;|]+)\\s*&&\\s*)?(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|\'[^\']*\'|\\$\\([^)]*\\)|[^\\s;&|]+)\\s+)*(?:\\S+/)?go\\s+run(?:\\s+[^;|\\n]*)?$',
  tasks: [{ id: 'go-run-verify', instruction: '本轮改了 Go/DDL 但没有真实 go run。编译、go vet 都不算验收：按 pstack §4 在仓库外写真实探针，用临时 GOCACHE 跑 go run 并贴出结果，再结束。', enabled: true }],
  maxSteersPerTurn: 2,
}
