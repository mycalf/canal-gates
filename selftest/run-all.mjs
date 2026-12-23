// 一键验证并归档真实输出：node selftest/run-all.mjs（或 npm test）。
// 文档只链接生成的 .out，不手抄另一份测试计数。
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outArg = process.argv.indexOf('--out')
const out = resolve(outArg >= 0 && process.argv[outArg + 1] ? process.argv[outArg + 1] : join(root, 'docs/verification/2026-12-22-config-closure/selftest.out'))
const node = process.execPath
let reactDir = process.env.REACT_DIR || ''
let temporaryReact = ''
let failures = 0

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, `canal-gates verification\nstarted=${new Date().toISOString()}\nnode=${process.version}\ncwd=${root}\n\n`)
const record = (text) => { process.stdout.write(text); appendFileSync(out, text) }
const run = (label, command, args, env = process.env) => {
  record(`\n$ ${label}\n`)
  const r = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (r.stdout) record(r.stdout)
  if (r.stderr) record(r.stderr)
  const status = r.error ? String(r.error) : `exit=${r.status ?? 'unknown'}`
  record(`\n[${r.status === 0 ? 'PASS' : 'FAIL'}] ${label}: ${status}\n`)
  if (r.status !== 0) failures++
}

try {
  run('node --check index.mjs', node, ['--check', 'index.mjs'])
  run('node --check client.js', node, ['--check', 'client.js'])
  run('node import index.mjs', node, ['-e', "import('./index.mjs').then(() => console.log('import ok'))"])
  run('selftest/smoke.mjs', node, ['selftest/smoke.mjs'])
  run('selftest/smoke-invariants.mjs', node, ['selftest/smoke-invariants.mjs'])
  run('selftest/gate-matrix.mjs', node, ['selftest/gate-matrix.mjs'])
  run('selftest/pstack-all-skills.mjs', node, ['selftest/pstack-all-skills.mjs'])
  run('selftest/plugin-update.mjs', node, ['selftest/plugin-update.mjs'])
  if (existsSync(join(root, 'selftest/pstack-sync.mjs'))) run('selftest/pstack-sync.mjs', node, ['selftest/pstack-sync.mjs'])
  if (!reactDir) {
    temporaryReact = mkdtempSync(join(tmpdir(), 'canal-gates-react.'))
    reactDir = temporaryReact
    run('install temporary React 18', 'npm', ['--prefix', reactDir, 'install', '--no-audit', '--no-fund', 'react@18', 'react-dom@18', 'react-test-renderer@18'])
  }
  run('selftest/render-panel.mjs', node, ['selftest/render-panel.mjs'], { ...process.env, REACT_DIR: reactDir })
} finally {
  if (temporaryReact) rmSync(temporaryReact, { recursive: true, force: true })
  record(`\nfinished=${new Date().toISOString()}\nRESULT ${failures ? `FAIL (${failures} commands)` : 'PASS (all commands)'}\n`)
}
process.exitCode = failures ? 1 : 0
