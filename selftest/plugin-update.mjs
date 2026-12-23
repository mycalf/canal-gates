// Canal Gates 自身更新模块的离线自测：本地 HTTP 提供 manifest 与 tar.gz 快照，验证检查/下载/校验/应用。
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { applyPluginSnapshot, checkPluginUpdate, checkPluginUpstream, fetchPluginSnapshot, PLUGIN_REPO, readPluginVersion, updatePluginFromSnapshot } from '../plugin-update.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0, fail = 0
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

const VERSION = readPluginVersion(root)
check('读本仓库 package.json 版本（单一来源）', Boolean(VERSION) && VERSION === JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, VERSION)
check('PLUGIN_REPO 指向 mycalf 的公开仓库', PLUGIN_REPO === 'https://github.com/mycalf/canal-gates', PLUGIN_REPO)
check('不存在的目录读版本返回 null', readPluginVersion(join(tmpdir(), 'no-such-plugin-' + Date.now())) === null)

const work = mkdtempSync(join(tmpdir(), 'canal-gates-plugin-update.'))
const mkSnapshot = (ver, content) => {
  const parent = mkdtempSync(join(work, 'snap-parent-'))
  const dir = join(parent, `mycalf-canal-gates-${ver}`)
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'canal-gates', version: ver }, null, 2))
  writeFileSync(join(dir, 'marker.txt'), content)
  writeFileSync(join(dir, 'lib', 'new-file.txt'), 'new')
  const archive = join(work, `snap-${ver}.tar.gz`)
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', parent, `mycalf-canal-gates-${ver}`])
  return { parent, dir, archive }
}
const snap999 = mkSnapshot('9.9.9', 'new-content-9.9.9')
let manifestVersion = '9.9.9'
const server = createServer((req, res) => {
  if (req.url.startsWith('/manifest.json')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ name: 'canal-gates', version: manifestVersion })) }
  else if (req.url.startsWith('/archive.tar.gz')) { res.writeHead(200, { 'content-type': 'application/gzip' }); res.end(readFileSync(snap999.archive)) }
  else { res.writeHead(404); res.end('nope') }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

try {
  // fake upstream manifest
  const up = await checkPluginUpstream({ manifestUrls: [base + '/missing.json', base + '/manifest.json'] })
  check('checkPluginUpstream：第一个源失败后自动降级到下一个、读到 version', up.version === '9.9.9' && up.sourceUrl.endsWith('manifest.json'), JSON.stringify(up.version))
  // pluginRoot 模拟一个已安装的旧插件目录（有 .git/.gate 要保留）
  const pluginRoot = join(work, 'plugin-root')
  mkdirSync(join(pluginRoot, '.git'), { recursive: true }); writeFileSync(join(pluginRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(join(pluginRoot, '.gate'), { recursive: true }); writeFileSync(join(pluginRoot, '.gate', 'config.json'), '{"preset":"none"}')
  writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ name: 'canal-gates', version: '1.0.0' }))
  writeFileSync(join(pluginRoot, 'marker.txt'), 'old-content')
  const r = await checkPluginUpdate({ pluginRoot, manifestUrls: [base + '/manifest.json'] })
  check('checkPluginUpdate：当前 1.0.0、上游 9.9.9 → hasUpdate=true', r.status === 'ok' && r.current === '1.0.0' && r.latest === '9.9.9' && r.hasUpdate === true, JSON.stringify(r))
  // 同版本 → hasUpdate=false
  writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ name: 'canal-gates', version: '9.9.9' }))
  const r2 = await checkPluginUpdate({ pluginRoot, manifestUrls: [base + '/manifest.json'] })
  check('checkPluginUpdate：同版本 → hasUpdate=false', r2.status === 'ok' && r2.hasUpdate === false)
  // 更新前：下载快照（带进度），版本不符要拒绝
  const cacheDir = join(work, 'cache')
  const badRun = await fetchPluginSnapshot({ version: '9.9.8', archiveUrl: base + '/archive.tar.gz', cacheDir }).then(() => null).catch((e) => e)
  check('fetchPluginSnapshot：上游包版本与目标不符时拒绝', badRun instanceof Error && /version mismatch/.test(badRun.message), String(badRun?.message).slice(0, 80))
  const percents = []
  const snap = await fetchPluginSnapshot({ version: '9.9.9', archiveUrl: base + '/archive.tar.gz', cacheDir, onProgress: (p) => percents.push(p) })
  check('fetchPluginSnapshot：下载解压并校验到 9.9.9，回传进度 0-100', snap.version === '9.9.9' && existsSync(join(snap.dir, 'package.json')) && percents.length > 0 && percents.includes(100), JSON.stringify(percents))
  check('快照缓存可复用（同版本第二次不发请求）', (await fetchPluginSnapshot({ version: '9.9.9', archiveUrl: base + '/archive.tar.gz', cacheDir })).dir === snap.dir)
  // apply
  writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ name: 'canal-gates', version: '1.0.0' }))
  applyPluginSnapshot({ pluginRoot, snapshotDir: snap.dir })
  check('applyPluginSnapshot：覆盖插件文件到新版本（marker.txt + 新文件）', readPluginVersion(pluginRoot) === '9.9.9' && readFileSync(join(pluginRoot, 'marker.txt'), 'utf8') === 'new-content-9.9.9' && existsSync(join(pluginRoot, 'lib', 'new-file.txt')))
  check('applyPluginSnapshot：保留 .git 与 .gate（用户配置/仓库元数据不丢）', readFileSync(join(pluginRoot, '.git', 'HEAD'), 'utf8').includes('refs/heads/main') && readFileSync(join(pluginRoot, '.gate', 'config.json'), 'utf8').includes('none'))
  // one-stop
  writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ name: 'canal-gates', version: '1.0.0' }))
  const u = await updatePluginFromSnapshot({ pluginRoot, version: '9.9.9', archiveUrl: base + '/archive.tar.gz', cacheDir })
  check('updatePluginFromSnapshot：一站式更新成功', u.status === 'updated' && readPluginVersion(pluginRoot) === '9.9.9', JSON.stringify(u))
  // error manifest
  manifestVersion = 'not-a-version'
  const bad = await checkPluginUpdate({ pluginRoot, manifestUrls: [base + '/manifest.json'] })
  check('checkPluginUpdate 上游异常不抛错 → status=error', bad.status === 'error' && typeof bad.error === 'string')
} finally {
  await new Promise((r) => server.close(r))
  rmSync(work, { recursive: true, force: true })
}
console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exitCode = fail ? 1 : 0
