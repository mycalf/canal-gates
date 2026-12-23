// pstack 自动更新模块自测：全部离线。
// 用 node:http 在 127.0.0.1 起本地服务 + 运行时在 os.tmpdir() 生成小 tar.gz 快照夹具；
// 真实验证：HTTP 下载、tar 校验/解压、缓存复用、回执与用户修改保护、路径穿越拒绝、rename 失败回滚、定时器。
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const mod = await import(new URL('../pstack-update.mjs', import.meta.url).href)

// ── 环境隔离：临时 DSH_HOME，清掉 CANAL_GATES_PSTACK_*，结束恢复并清理 ──
const BASE = mkdtempSync(join(tmpdir(), 'canal-gates-pstack-sync.'))
const HOME = join(BASE, 'home')
mkdirSync(HOME, { recursive: true })
const ENV_KEYS = [
  'DSH_HOME',
  'CANAL_GATES_PSTACK_MANIFEST_URL',
  'CANAL_GATES_PSTACK_ARCHIVE_URL',
  'CANAL_GATES_PSTACK_SUBDIR',
  'CANAL_GATES_PSTACK_AUTO',
  'CANAL_GATES_PSTACK_INTERVAL_MS',
  'CANAL_GATES_PSTACK_CACHE_DIR',
]
const savedEnv = new Map(ENV_KEYS.map((k) => [k, process.env[k]]))
function restoreEnv() {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}
for (const k of ENV_KEYS) delete process.env[k]
process.env.DSH_HOME = HOME
const strayFiles = []
process.on('exit', () => {
  restoreEnv()
  for (const f of strayFiles) {
    try { rmSync(f, { force: true }) } catch { /* ignore */ }
  }
  try { rmSync(BASE, { recursive: true, force: true }) } catch { /* ignore */ }
})

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` — ${String(detail).slice(0, 500)}` : ''}`)
}
async function section(name, fn) {
  try {
    await fn()
  } catch (err) {
    fail++
    console.log(`FAIL ${name} — ${err?.stack ?? err}`)
  }
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(predicate, timeoutMs = 2500, stepMs = 5) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await delay(stepMs)
  }
  return predicate()
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
function sameFileMap(a, b) {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  if (JSON.stringify(ka) !== JSON.stringify(kb)) return false
  return ka.every((k) => a[k] === b[k])
}
function hashTree(root) {
  const out = {}
  if (!existsSync(root)) return out
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = relative(root, full).split(sep).join('/')
      const st = lstatSync(full)
      if (st.isDirectory()) walk(full)
      else if (st.isFile()) out[rel] = sha256(readFileSync(full))
      else out[rel] = `<special:${st.mode}>`
    }
  }
  walk(root)
  return out
}
const sameTree = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── 夹具生成（全在 os.tmpdir()/BASE 下，结束时清理）──
function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
function writePstackDir(dir, version, { extra = false } = {}) {
  rmSync(dir, { recursive: true, force: true })
  writeText(join(dir, 'SKILL.md'), `# upstream pstack ${version}\n`)
  writeText(
    join(dir, 'upstream', 'plugin.json'),
    JSON.stringify({ name: 'pstack', version, repository: 'https://github.com/cursor/plugins' }, null, 2) + '\n',
  )
  writeText(join(dir, 'upstream', 'README.md'), `readme ${version}\n`)
  writeText(join(dir, 'upstream', 'LICENSE'), 'MIT License\n')
  writeText(join(dir, 'upstream', 'skills', 'alpha', 'SKILL.md'), `alpha ${version}\n`)
  writeText(join(dir, 'upstream', 'skills', 'beta', 'SKILL.md'), `beta ${version}\n`)
  writeText(join(dir, 'upstream', 'docs', 'guide.md'), `guide ${version}\n`)
  writeText(join(dir, 'upstream', 'version-marker.txt'), `marker-${version}\n`)
  if (extra) {
    writeText(join(dir, 'upstream', 'skills', 'gamma', 'SKILL.md'), `gamma ${version}\n`)
  } else {
    writeText(join(dir, 'upstream', 'obsolete.md'), 'old only\n')
  }
}
const SNAPSHOTS = new Map()
for (const [version, extra] of [['0.15.51', false], ['0.15.52', true], ['0.15.54', true], ['0.15.55', true]]) {
  const dir = join(BASE, 'snapshots', `pstack-${version}`)
  writePstackDir(dir, version, { extra })
  SNAPSHOTS.set(version, dir)
}
const oldDir = SNAPSHOTS.get('0.15.51')
const newDir = SNAPSHOTS.get('0.15.52')
const new54Dir = SNAPSHOTS.get('0.15.54')
const new55Dir = SNAPSHOTS.get('0.15.55')

/** 用真实 /usr/bin/tar 生成压缩包：顶层 plugins-main/pstack/...，并故意塞入 .git/.DS_Store 验证解压后清理。 */
function buildArchive(snapshotDir, key, { subdir = 'pstack' } = {}) {
  const stage = join(BASE, 'archive-stage', key.replace(/\.tar\.gz$/, ''))
  rmSync(stage, { recursive: true, force: true })
  const dest = join(stage, 'plugins-main', subdir)
  mkdirSync(dirname(dest), { recursive: true })
  cpSync(snapshotDir, dest, { recursive: true })
  writeText(join(dest, '.DS_Store'), 'junk\n')
  writeText(join(dest, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const out = join(BASE, 'archive-out', key)
  mkdirSync(dirname(out), { recursive: true })
  execFileSync('/usr/bin/tar', ['-czf', out, '-C', stage, 'plugins-main'])
  return readFileSync(out)
}

/** 手工写 ustar 打包，用于构造带 ../ 或绝对路径成员的恶意 tar.gz。 */
function tarHeader(name, size) {
  const b = Buffer.alloc(512, 0)
  b.write(name, 0, 100, 'utf8')
  b.write('0000644\0', 100, 8, 'ascii')
  b.write('0000000\0', 108, 8, 'ascii')
  b.write('0000000\0', 116, 8, 'ascii')
  b.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  b.write('00000000000\0', 136, 12, 'ascii')
  b.fill(0x20, 148, 156)
  b.write('0', 156, 1, 'ascii')
  b.write('ustar\0', 257, 6, 'ascii')
  b.write('00', 263, 2, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += b[i]
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return b
}
function makeTarGz(entries) {
  const parts = []
  for (const entry of entries) {
    const data = Buffer.from(entry.content ?? '', 'utf8')
    parts.push(tarHeader(entry.name, data.length))
    parts.push(data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad) parts.push(Buffer.alloc(pad))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}

/** 用 applySnapshot 给临时项目装旧版（同时写回执），并保留预先写入的自定义 SKILL.md。 */
async function seedPstackProject(projectRoot, snapshotDir, version, { skillText = '# custom project SKILL.md\n' } = {}) {
  const root = join(projectRoot, '.agents', 'skills', 'pstack')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'SKILL.md'), skillText)
  const res = await mod.applySnapshot({ projectRoot, snapshotDir, version })
  if (res?.status !== 'updated') throw new Error(`seed applySnapshot expected updated, got ${JSON.stringify(res)}`)
  if (readFileSync(join(root, 'SKILL.md'), 'utf8') !== skillText) throw new Error('seed: custom SKILL.md not preserved')
  return root
}

// ── 1. compareVersions / 导出面 / 读本仓库 pstack 版本 / inspect ──
await section('versions-and-inspect', async () => {
  check('compareVersions 0.15.9 < 0.15.51', mod.compareVersions('0.15.9', '0.15.51') === -1)
  check('compareVersions 1.0.0 > 0.99.99', mod.compareVersions('1.0.0', '0.99.99') === 1)
  check('compareVersions 相等返回 0', mod.compareVersions('0.15.51', '0.15.51') === 0)
  check(
    'compareVersions 容忍前缀 v、build 元数据与 prerelease',
    mod.compareVersions('v0.15.52', '0.15.52+build.7') === 0 &&
      mod.compareVersions('1.0.0-alpha', '1.0.0') === -1 &&
      mod.compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10') === -1 &&
      mod.compareVersions('0.15.51+foo', '0.15.51+bar') === 0,
  )
  const required = [
    'compareVersions', 'readPstackVersion', 'inspectPstackInstall', 'checkUpstream', 'fetchSnapshot',
    'planUpdate', 'applySnapshot', 'checkAndUpdatePstack', 'startPstackUpdater', 'ensurePstackReceipt',
    'DEFAULT_MANIFEST_URL', 'DEFAULT_ARCHIVE_URL', 'DEFAULT_SUBDIR', 'DEFAULT_INTERVAL_MS', 'RECEIPT_FILE',
  ]
  check('导出所需 API 与常量', required.every((name) => mod[name] !== undefined), required.filter((n) => mod[n] === undefined).join(','))

  const bundled = mod.readPstackVersion(join(ROOT, 'pstack'))
  check(
    '读取本仓库 pstack/upstream/plugin.json 版本为 0.15.51',
    bundled?.version === '0.15.51' && bundled?.name === 'pstack' && bundled?.repository === 'https://github.com/cursor/plugins',
    JSON.stringify(bundled),
  )
  check('readPstackVersion 对不存在目录返回 null', mod.readPstackVersion(join(BASE, 'no-such-pstack')) === null)

  const tmpProject = join(BASE, 'inspect-project')
  mkdirSync(tmpProject, { recursive: true })
  let info = mod.inspectPstackInstall(tmpProject)
  check(
    'inspectPstackInstall 未安装临时项目 → installed=false/version=null',
    info.root === join(tmpProject, '.agents', 'skills', 'pstack') && info.installed === false && info.version === null,
    JSON.stringify(info),
  )
  mkdirSync(join(info.root, 'upstream'), { recursive: true })
  writeFileSync(join(info.root, 'upstream', 'plugin.json'), JSON.stringify({ name: 'pstack', version: '0.15.51' }))
  info = mod.inspectPstackInstall(tmpProject)
  check('inspectPstackInstall 已安装临时项目 → version=0.15.51', info.installed === true && info.version === '0.15.51', JSON.stringify(info))

  const expectedDefaultCache = join(HOME, 'canal-gates', 'pstack-cache')
  check('defaultCacheDir 使用 DSH_HOME/canal-gates/pstack-cache', mod.defaultCacheDir() === expectedDefaultCache, mod.defaultCacheDir())
  try {
    process.env.CANAL_GATES_PSTACK_CACHE_DIR = join(BASE, 'env-cache')
    check('defaultCacheDir 尊重 CANAL_GATES_PSTACK_CACHE_DIR', mod.defaultCacheDir() === join(BASE, 'env-cache'), mod.defaultCacheDir())
  } finally {
    delete process.env.CANAL_GATES_PSTACK_CACHE_DIR
  }
})

// ── 1b. ensurePstackReceipt：给未改过的内置模板副本补写回执 ──
await section('ensure-receipt', async () => {
  const templateRoot = join(ROOT, 'pstack')
  const templateVersion = mod.readPstackVersion(templateRoot)?.version
  check('内置模板版本可读（0.15.51）', templateVersion === '0.15.51', String(templateVersion))

  const projMissing = join(BASE, 'ensure-projects', 'missing')
  mkdirSync(projMissing, { recursive: true })
  const missingRes = mod.ensurePstackReceipt({ projectRoot: projMissing, templateRoot })
  check(
    'ensurePstackReceipt 项目无 pstack → missing',
    missingRes.status === 'missing' && Object.keys(missingRes).length === 1,
    JSON.stringify(missingRes),
  )

  // 复制真实内置模板；SKILL.md 改成项目定制版（应被忽略），其余与模板一致
  const proj = join(BASE, 'ensure-projects', 'copy')
  const root = join(proj, '.agents', 'skills', 'pstack')
  mkdirSync(dirname(root), { recursive: true })
  cpSync(templateRoot, root, { recursive: true })
  const customSkill = '# 项目定制 SKILL.md（与内置模板不同，必须忽略）\n'
  writeFileSync(join(root, 'SKILL.md'), customSkill)
  const dry = mod.ensurePstackReceipt({ projectRoot: proj, templateRoot, write: false })
  check(
    'ensurePstackReceipt write=false → eligible 且不写回执',
    dry.status === 'eligible' && dry.version === templateVersion && !existsSync(join(root, mod.RECEIPT_FILE)),
    JSON.stringify(dry),
  )
  const written = mod.ensurePstackReceipt({ projectRoot: proj, templateRoot })
  const receiptPath = join(root, mod.RECEIPT_FILE)
  const writtenReceipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : null
  const filesOnDisk = hashTree(root)
  delete filesOnDisk['SKILL.md']
  delete filesOnDisk[mod.RECEIPT_FILE]
  check(
    'ensurePstackReceipt 模板副本（仅改 SKILL.md）→ written，回执哈希与版本正确',
    written.status === 'written' &&
      written.version === templateVersion &&
      writtenReceipt?.schema === 1 &&
      writtenReceipt?.version === templateVersion &&
      Object.keys(writtenReceipt.files).length === 629 &&
      sameFileMap(writtenReceipt.files, filesOnDisk) &&
      !('SKILL.md' in writtenReceipt.files) &&
      readFileSync(join(root, 'SKILL.md'), 'utf8') === customSkill,
    JSON.stringify(written) + ` files=${writtenReceipt ? Object.keys(writtenReceipt.files).length : 0}/${Object.keys(filesOnDisk).length}`,
  )
  const receiptBefore = readFileSync(receiptPath, 'utf8')
  const existsRes = mod.ensurePstackReceipt({ projectRoot: proj, templateRoot })
  check(
    'ensurePstackReceipt 已有回执 → exists 且不重写',
    existsRes.status === 'exists' && existsRes.version === templateVersion && readFileSync(receiptPath, 'utf8') === receiptBefore,
    JSON.stringify(existsRes),
  )

  // 另一份模板副本：无回执但改过 upstream 文件 → modified 不写
  const projModified = join(BASE, 'ensure-projects', 'modified')
  const rootModified = join(projModified, '.agents', 'skills', 'pstack')
  mkdirSync(dirname(rootModified), { recursive: true })
  cpSync(templateRoot, rootModified, { recursive: true })
  writeFileSync(join(rootModified, 'SKILL.md'), customSkill)
  const upstreamReadme = join(rootModified, 'upstream', 'README.md')
  writeFileSync(upstreamReadme, readFileSync(upstreamReadme, 'utf8') + '\n用户改动\n')
  const modifiedRes = mod.ensurePstackReceipt({ projectRoot: projModified, templateRoot })
  check(
    'ensurePstackReceipt 上游文件与模板不一致 → modified 且不写回执',
    modifiedRes.status === 'modified' && !existsSync(join(rootModified, mod.RECEIPT_FILE)),
    JSON.stringify(modifiedRes),
  )
  writeFileSync(join(rootModified, 'upstream', 'extra-user-file.md'), 'extra\n')
  const extraRes = mod.ensurePstackReceipt({ projectRoot: projModified, templateRoot })
  check(
    'ensurePstackReceipt 文件集合多出文件 → modified 且不写回执',
    extraRes.status === 'modified' && !existsSync(join(rootModified, mod.RECEIPT_FILE)),
    JSON.stringify(extraRes),
  )
  const noTemplateRes = mod.ensurePstackReceipt({ projectRoot: projModified, templateRoot: join(BASE, 'no-such-template') })
  check(
    'ensurePstackReceipt 没有模板 → modified 且不写回执',
    noTemplateRes.status === 'modified' && !existsSync(join(rootModified, mod.RECEIPT_FILE)),
    JSON.stringify(noTemplateRes),
  )
})

// ── 本地 HTTP 服务（127.0.0.1，随机端口）──
const archives = new Map()
archives.set('good-0.15.52.tar.gz', buildArchive(newDir, 'good-0.15.52'))
archives.set('good-0.15.54.tar.gz', buildArchive(new54Dir, 'good-0.15.54'))
archives.set('alt-0.15.55.tar.gz', buildArchive(new55Dir, 'alt-0.15.55', { subdir: 'pstack-alt' }))
archives.set('mismatch-0.15.53.tar.gz', buildArchive(newDir, 'mismatch-0.15.53'))
archives.set('corrupt.tar.gz', Buffer.from('this is definitely not a tar.gz archive'))

let manifestVersion = '0.15.52'
let manifestText = JSON.stringify({ name: 'pstack', version: manifestVersion, repository: 'https://github.com/cursor/plugins' })
function setManifestVersion(v) {
  manifestVersion = v
  manifestText = JSON.stringify({ name: 'pstack', version: manifestVersion, repository: 'https://github.com/cursor/plugins' })
}
let requests = []
const resetRequests = () => { requests = [] }
const requestCount = (pred = () => true) => requests.filter(pred).length

const server = createServer((req, res) => {
  requests.push({ method: req.method, url: req.url, headers: req.headers })
  if (req.url === '/manifest.json') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(manifestText)
    return
  }
  if (req.url === '/manifest-base64.json') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ encoding: 'base64', content: Buffer.from(manifestText).toString('base64') }))
    return
  }
  if (req.url.startsWith('/archives/')) {
    const key = decodeURIComponent(req.url.slice('/archives/'.length))
    const buf = archives.get(key)
    if (!buf) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': 'application/gzip' })
    res.end(buf)
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain' })
  res.end('not found')
})

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const ORIGIN = `http://127.0.0.1:${server.address().port}`
  const manifestUrl = `${ORIGIN}/manifest.json`
  const archiveUrlOf = (key) => `${ORIGIN}/archives/${key}`
  const baseCache = join(BASE, 'cache')

  // ── 2. checkUpstream：env 可配置、base64 包装、HTTP 失败清晰报错 ──
  await section('check-upstream', async () => {
    setManifestVersion('0.15.52')
    try {
      process.env.CANAL_GATES_PSTACK_MANIFEST_URL = manifestUrl
      const up = await mod.checkUpstream()
      check('CANAL_GATES_PSTACK_MANIFEST_URL 生效且返回 {version,manifest}', up.version === '0.15.52' && up.manifest?.version === '0.15.52', JSON.stringify(up))
    } finally {
      delete process.env.CANAL_GATES_PSTACK_MANIFEST_URL
    }
    const up64 = await mod.checkUpstream({ manifestUrl: `${ORIGIN}/manifest-base64.json` })
    check('checkUpstream 支持 base64 包装的 manifest', up64.version === '0.15.52', JSON.stringify(up64))
    let err = null
    try {
      await mod.checkUpstream({ manifestUrl: `${ORIGIN}/missing-manifest.json` })
    } catch (e) {
      err = e
    }
    check('checkUpstream 非 2xx 抛清晰错误（含 HTTP 404）', !!err && /HTTP 404/.test(err.message), err?.message)
  })

  // ── 3. 成功更新：旧 pstack → 0.15.52；回执、SKILL.md 保留、缓存复用、幂等 ──
  const projA = join(BASE, 'projects', 'a')
  const rootA = join(projA, '.agents', 'skills', 'pstack')
  const skillA = '# 项目自定义 SKILL.md\n请保留这一行\n'
  let oldReceiptA = null
  await section('update-success', async () => {
    setManifestVersion('0.15.52')
    mkdirSync(rootA, { recursive: true })
    writeFileSync(join(rootA, 'SKILL.md'), skillA)
    const seedRes = await mod.applySnapshot({ projectRoot: projA, snapshotDir: oldDir, version: '0.15.51' })
    check('首次安装旧版 0.15.51：applySnapshot updated 且保留已有 SKILL.md', seedRes.status === 'updated' && readFileSync(join(rootA, 'SKILL.md'), 'utf8') === skillA, JSON.stringify(seedRes))
    oldReceiptA = JSON.parse(readFileSync(join(rootA, mod.RECEIPT_FILE), 'utf8'))
    check(
      '首次安装写回执：schema=1、version=0.15.51、排除 SKILL.md/回执本身',
      oldReceiptA.schema === 1 &&
        oldReceiptA.version === '0.15.51' &&
        typeof oldReceiptA.files['upstream/plugin.json'] === 'string' &&
        !('SKILL.md' in oldReceiptA.files) &&
        !(mod.RECEIPT_FILE in oldReceiptA.files),
      JSON.stringify(oldReceiptA).slice(0, 400),
    )
    const expectedOldFiles = hashTree(rootA)
    delete expectedOldFiles['SKILL.md']
    delete expectedOldFiles[mod.RECEIPT_FILE]
    check('首次安装回执 files 与实际文件哈希一致', sameFileMap(oldReceiptA.files, expectedOldFiles))

    resetRequests()
    const observed = []
    const fetchSpy = (url, init) => {
      observed.push({ url: String(url), signal: init?.signal, headers: init?.headers ?? {} })
      return globalThis.fetch(url, init)
    }
    const res = await mod.checkAndUpdatePstack({
      projectRoot: projA,
      manifestUrl,
      archiveUrl: archiveUrlOf('good-0.15.52.tar.gz'),
      cacheDir: baseCache,
      fetchImpl: fetchSpy,
    })
    check(
      'checkAndUpdatePstack 更新临时项目 0.15.51 → 0.15.52',
      res.status === 'updated' && res.version === '0.15.52' && res.current === '0.15.51' && res.target === '0.15.52',
      JSON.stringify(res),
    )
    check('更新后 upstream 版本为 0.15.52', mod.readPstackVersion(rootA)?.version === '0.15.52')
    check(
      '更新后文件内容变化：alpha 改变且新增 gamma',
      readFileSync(join(rootA, 'upstream', 'skills', 'alpha', 'SKILL.md'), 'utf8') === 'alpha 0.15.52\n' &&
        readFileSync(join(rootA, 'upstream', 'skills', 'gamma', 'SKILL.md'), 'utf8') === 'gamma 0.15.52\n',
    )
    check('更新后旧文件 obsolete.md 被移除', !existsSync(join(rootA, 'upstream', 'obsolete.md')))
    check('更新后 SKILL.md 原样保留（未被上游同名文件覆盖）', readFileSync(join(rootA, 'SKILL.md'), 'utf8') === skillA)
    const receiptA = JSON.parse(readFileSync(join(rootA, mod.RECEIPT_FILE), 'utf8'))
    const actualA = hashTree(rootA)
    delete actualA['SKILL.md']
    delete actualA[mod.RECEIPT_FILE]
    check('更新后回执写入 schema=1 / version=0.15.52', receiptA.schema === 1 && receiptA.version === '0.15.52', JSON.stringify(receiptA).slice(0, 300))
    check(
      '更新后回执 files 与实际文件哈希一致，且不含 SKILL.md/gamma 缺失校验',
      sameFileMap(receiptA.files, actualA) && !('SKILL.md' in receiptA.files) && 'upstream/skills/gamma/SKILL.md' in receiptA.files,
      `receiptKeys=${Object.keys(receiptA.files).length} actualKeys=${Object.keys(actualA).length}`,
    )
    const cachedDir = join(baseCache, '0.15.52')
    check('缓存目录 <cacheDir>/0.15.52 写入已校验快照', existsSync(join(cachedDir, 'upstream', 'plugin.json')) && mod.readPstackVersion(cachedDir)?.version === '0.15.52')
    check(
      '解压后清理 .git/.DS_Store（缓存与项目均无）',
      !existsSync(join(cachedDir, '.git')) &&
        !existsSync(join(cachedDir, '.DS_Store')) &&
        !existsSync(join(rootA, '.git')) &&
        !existsSync(join(rootA, '.DS_Store')),
    )
    check('安装后无 staging/backup 残留', JSON.stringify(readdirSync(join(projA, '.agents', 'skills'))) === JSON.stringify(['pstack']), readdirSync(join(projA, '.agents', 'skills')).join(','))
    check(
      '真实 HTTP 到 127.0.0.1 收到 manifest + archive 各一次',
      requestCount((r) => r.url === '/manifest.json') === 1 && requestCount((r) => r.url === '/archives/good-0.15.52.tar.gz') === 1,
      requests.map((r) => r.url).join(','),
    )
    check(
      '每个网络请求都带 AbortSignal 与 Accept 头',
      observed.length === 2 &&
        observed.every((o) => o.signal instanceof AbortSignal) &&
        String(observed[0].headers.Accept ?? observed[0].headers.accept ?? '').includes('application/vnd.github.raw+json') &&
        String(observed[1].headers.Accept ?? observed[1].headers.accept ?? '').includes('application/gzip'),
      JSON.stringify(observed.map((o) => ({ url: o.url, hasSignal: o.signal instanceof AbortSignal }))),
    )
    const beforeUnchanged = hashTree(rootA)
    const unchanged = await mod.applySnapshot({ projectRoot: projA, snapshotDir: newDir, version: '0.15.52' })
    check('applySnapshot 同版本幂等返回 unchanged 且文件不变', unchanged.status === 'unchanged' && sameTree(beforeUnchanged, hashTree(rootA)), JSON.stringify(unchanged))

    const planEq = mod.planUpdate({ projectRoot: projA, version: '0.15.52' })
    const planNewer = mod.planUpdate({ projectRoot: projA, version: '0.15.51' })
    check('planUpdate 同版本 → none；项目更新 → none', planEq.action === 'none' && planNewer.action === 'none', `${JSON.stringify(planEq)} ${JSON.stringify(planNewer)}`)

    // 幂等：再次 checkAndUpdatePstack 不下载 archive
    resetRequests()
    const again = await mod.checkAndUpdatePstack({
      projectRoot: projA,
      manifestUrl,
      archiveUrl: archiveUrlOf('good-0.15.52.tar.gz'),
      cacheDir: baseCache,
    })
    check(
      '再次检查：status none 且不下载 archive',
      again.status === 'none' && again.current === '0.15.52' && requestCount((r) => r.url.startsWith('/archives/')) === 0,
      JSON.stringify(again) + ' ' + requests.map((r) => r.url).join(','),
    )
  })

  // ── 4. 缓存复用：第二个旧项目同版本更新不再下载 archive ──
  await section('cache-reuse', async () => {
    setManifestVersion('0.15.52')
    const projB = join(BASE, 'projects', 'b')
    const rootB = await seedPstackProject(projB, oldDir, '0.15.51', { skillText: '# B 自定义 skill\n' })
    resetRequests()
    const resB = await mod.checkAndUpdatePstack({
      projectRoot: projB,
      manifestUrl,
      archiveUrl: archiveUrlOf('good-0.15.52.tar.gz'),
      cacheDir: baseCache,
    })
    check(
      '缓存命中：第二个项目更新成功且不重复下载 archive',
      resB.status === 'updated' &&
        requestCount((r) => r.url === '/manifest.json') === 1 &&
        requestCount((r) => r.url.startsWith('/archives/')) === 0,
      JSON.stringify(resB) + ' reqs=' + requests.map((r) => r.url).join(','),
    )
    check(
      '缓存命中更新后版本正确且保留 SKILL.md',
      mod.readPstackVersion(rootB)?.version === '0.15.52' && readFileSync(join(rootB, 'SKILL.md'), 'utf8') === '# B 自定义 skill\n',
    )
  })

  // ── 5. 未安装 pstack 的项目：不擅自安装 ──
  await section('not-installed', async () => {
    setManifestVersion('0.15.52')
    const projEmpty = join(BASE, 'projects', 'empty')
    mkdirSync(projEmpty, { recursive: true })
    const planEmpty = mod.planUpdate({ projectRoot: projEmpty, version: '0.15.52' })
    check('planUpdate 未安装项目 → skipped/not-installed', planEmpty.action === 'skipped' && planEmpty.reason === 'not-installed' && planEmpty.current === null, JSON.stringify(planEmpty))
    resetRequests()
    const res = await mod.checkAndUpdatePstack({ projectRoot: projEmpty, manifestUrl, cacheDir: baseCache })
    check(
      'checkAndUpdatePstack 未安装项目 → skipped/not-installed 且不创建 .agents',
      res.status === 'skipped' && res.reason === 'not-installed' && !existsSync(join(projEmpty, '.agents')),
      JSON.stringify(res),
    )
  })

  // ── 5b. 环境变量配置：archive URL / subdir / cacheDir ──
  await section('env-config', async () => {
    const envCache = join(BASE, 'env-cache-dir')
    try {
      process.env.CANAL_GATES_PSTACK_ARCHIVE_URL = archiveUrlOf('alt-0.15.55.tar.gz')
      process.env.CANAL_GATES_PSTACK_SUBDIR = 'pstack-alt'
      process.env.CANAL_GATES_PSTACK_CACHE_DIR = envCache
      const snap = await mod.fetchSnapshot({ version: '0.15.55' })
      check(
        'CANAL_GATES_PSTACK_ARCHIVE_URL / SUBDIR / CACHE_DIR 生效',
        snap.version === '0.15.55' &&
          snap.dir === join(envCache, '0.15.55') &&
          mod.readPstackVersion(snap.dir)?.version === '0.15.55',
        JSON.stringify(snap),
      )
    } finally {
      delete process.env.CANAL_GATES_PSTACK_ARCHIVE_URL
      delete process.env.CANAL_GATES_PSTACK_SUBDIR
      delete process.env.CANAL_GATES_PSTACK_CACHE_DIR
    }
  })

  // ── 6. 版本不符：manifest 说 0.15.53，tar 内 plugin.json 是 0.15.52 → 拒绝且项目原样 ──
  await section('version-mismatch', async () => {
    const projC = join(BASE, 'projects', 'c')
    const rootC = await seedPstackProject(projC, oldDir, '0.15.51', { skillText: '# C 自定义 skill\n' })
    const planC = mod.planUpdate({ projectRoot: projC, version: '0.15.52' })
    check('planUpdate 旧版本项目 → update', planC.action === 'update' && planC.current === '0.15.51', JSON.stringify(planC))
    const beforeC = hashTree(rootC)
    setManifestVersion('0.15.53')
    resetRequests()
    const resC = await mod.checkAndUpdatePstack({
      projectRoot: projC,
      manifestUrl,
      archiveUrl: archiveUrlOf('mismatch-0.15.53.tar.gz'),
      cacheDir: baseCache,
    })
    check(
      'manifest 0.15.53 但 tar 是 0.15.52 → status error 且错误说明版本不符',
      resC.status === 'error' && /mismatch/i.test(resC.error ?? '') && /0\.15\.53/.test(resC.error ?? '') && /0\.15\.52/.test(resC.error ?? ''),
      JSON.stringify(resC),
    )
    check('版本不符时项目完全原样未改', sameTree(beforeC, hashTree(rootC)))
    check(
      '版本不符时不写缓存快照、无 temp 残留',
      !existsSync(join(baseCache, '0.15.53')) && readdirSync(baseCache).every((name) => !name.startsWith('.tmp-')),
      readdirSync(baseCache).join(','),
    )
  })

  // ── 7. 损坏的 tar.gz 拒绝且不写缓存 ──
  await section('corrupt-archive', async () => {
    let err = null
    try {
      await mod.fetchSnapshot({ version: '0.15.98', archiveUrl: archiveUrlOf('corrupt.tar.gz'), cacheDir: baseCache })
    } catch (e) {
      err = e
    }
    check(
      '损坏 tar.gz 抛清晰错误且不产生缓存/残留',
      !!err && /tar|archive/i.test(err.message) && !existsSync(join(baseCache, '0.15.98')) && readdirSync(baseCache).every((name) => !name.startsWith('.tmp-')),
      err?.message,
    )
  })

  // ── 8. 用户修改保护：哈希不符 / 无回执 / 回执外新增文件 ──
  await section('user-modification', async () => {
    setManifestVersion('0.15.54')
    // D：有回执但文件被改 → 跳过，新版本留在缓存
    const projD = join(BASE, 'projects', 'd')
    const rootD = await seedPstackProject(projD, oldDir, '0.15.51', { skillText: '# D 自定义 skill\n' })
    const modifiedFile = join(rootD, 'upstream', 'README.md')
    writeFileSync(modifiedFile, readFileSync(modifiedFile, 'utf8') + 'user edit\n')
    const beforeD = hashTree(rootD)
    resetRequests()
    const resD = await mod.checkAndUpdatePstack({
      projectRoot: projD,
      manifestUrl,
      archiveUrl: archiveUrlOf('good-0.15.54.tar.gz'),
      cacheDir: baseCache,
    })
    check(
      '哈希不符 → skipped reason=modified，当前版本保持 0.15.51',
      resD.status === 'skipped' && resD.reason === 'modified' && resD.current === '0.15.51',
      JSON.stringify(resD),
    )
    check('哈希不符时项目文件/回执完全原样', sameTree(beforeD, hashTree(rootD)))
    check('新版本快照留在缓存目录供手动合并', existsSync(join(baseCache, '0.15.54', 'upstream', 'plugin.json')) && mod.readPstackVersion(join(baseCache, '0.15.54'))?.version === '0.15.54')

    // E：无回执且已有文件 → skipped reason=modified，并复用缓存
    const projE = join(BASE, 'projects', 'e')
    const rootE = join(projE, '.agents', 'skills', 'pstack')
    cpSync(oldDir, rootE, { recursive: true })
    writeFileSync(join(rootE, 'SKILL.md'), '# E 自定义 skill\n')
    rmSync(join(rootE, mod.RECEIPT_FILE), { force: true })
    const beforeE = hashTree(rootE)
    resetRequests()
    const resE = await mod.checkAndUpdatePstack({
      projectRoot: projE,
      manifestUrl,
      archiveUrl: archiveUrlOf('good-0.15.54.tar.gz'),
      cacheDir: baseCache,
    })
    check(
      '无回执且已有安装文件 → skipped reason=modified 且项目原样',
      resE.status === 'skipped' && resE.reason === 'modified' && sameTree(beforeE, hashTree(rootE)) && !existsSync(join(rootE, mod.RECEIPT_FILE)),
      JSON.stringify(resE),
    )
    check('无回执跳过时复用已缓存的新版本快照', requestCount((r) => r.url.startsWith('/archives/')) === 0, requests.map((r) => r.url).join(','))

    // F：回执有效但多出未登记文件 → skipped reason=modified
    const projF = join(BASE, 'projects', 'f')
    const rootF = await seedPstackProject(projF, oldDir, '0.15.51', { skillText: '# F 自定义 skill\n' })
    writeFileSync(join(rootF, 'upstream', 'user-note.md'), 'my own file\n')
    const beforeF = hashTree(rootF)
    const resF = await mod.applySnapshot({ projectRoot: projF, snapshotDir: new54Dir, version: '0.15.54' })
    check(
      '回执外新增文件 → skipped reason=modified 且项目原样',
      resF.status === 'skipped' && resF.reason === 'modified' && sameTree(beforeF, hashTree(rootF)),
      JSON.stringify(resF),
    )
  })

  // ── 9. 恶意 tar：../ 与绝对路径成员必须拒绝，且不解压 ──
  await section('tar-path-traversal', async () => {
    const evilBase = [
      { name: 'plugins-main/pstack/upstream/plugin.json', content: JSON.stringify({ name: 'pstack', version: '0.15.99' }) },
      { name: 'plugins-main/pstack/SKILL.md', content: '# evil\n' },
    ]
    archives.set('evil-dotdot.tar.gz', makeTarGz([...evilBase, { name: 'plugins-main/pstack/../escape.txt', content: 'escape\n' }]))
    const absTarget = `/tmp/canal-gates-pstack-evil-${process.pid}-${randomBytes(5).toString('hex')}.txt`
    strayFiles.push(absTarget)
    archives.set('evil-abs.tar.gz', makeTarGz([...evilBase, { name: absTarget, content: 'escape\n' }]))

    let errDot = null
    try {
      await mod.fetchSnapshot({ version: '0.15.99', archiveUrl: archiveUrlOf('evil-dotdot.tar.gz'), cacheDir: baseCache })
    } catch (e) {
      errDot = e
    }
    check(
      '../ 路径穿越成员被拒绝',
      !!errDot && /unsafe tar member/.test(errDot.message) && /traversal/.test(errDot.message),
      errDot?.message,
    )
    let errAbs = null
    try {
      await mod.fetchSnapshot({ version: '0.15.99', archiveUrl: archiveUrlOf('evil-abs.tar.gz'), cacheDir: baseCache })
    } catch (e) {
      errAbs = e
    }
    check(
      '绝对路径成员被拒绝',
      !!errAbs && /unsafe tar member/.test(errAbs.message) && /absolute/.test(errAbs.message),
      errAbs?.message,
    )
    check(
      '恶意 tar 未被解压到缓存或目标路径，无临时残留',
      !existsSync(join(baseCache, '0.15.99')) &&
        !existsSync(absTarget) &&
        !existsSync(join(baseCache, 'escape.txt')) &&
        readdirSync(baseCache).every((name) => !name.startsWith('.tmp-')),
      readdirSync(baseCache).join(','),
    )
  })

  // ── 10. applySnapshot 失败回滚（注入 rename 第 2 次失败）与错误快照目录拒绝 ──
  await section('rollback', async () => {
    const projR = join(BASE, 'projects', 'rollback')
    const rootR = await seedPstackProject(projR, oldDir, '0.15.51', { skillText: '# rollback 自定义 skill\n' })
    const beforeR = hashTree(rootR)
    const skillsParent = join(projR, '.agents', 'skills')
    const seenRenames = []
    let rollbackErr = null
    try {
      await mod.applySnapshot({
        projectRoot: projR,
        snapshotDir: newDir,
        version: '0.15.52',
        _ops: {
          renameSync(from, to) {
            seenRenames.push([from, to])
            if (seenRenames.length === 2) throw new Error('injected rename failure')
            return renameSync(from, to)
          },
        },
      })
    } catch (e) {
      rollbackErr = e
    }
    check(
      '替换失败抛错并完成回滚（错误含 injected 与 rolled back）',
      !!rollbackErr && /injected rename failure/.test(rollbackErr.message) && /rolled back/.test(rollbackErr.message),
      rollbackErr?.message,
    )
    check(
      '回滚后项目文件/回执/版本与旧版 0.15.51 完全原样',
      sameTree(beforeR, hashTree(rootR)) && mod.readPstackVersion(rootR)?.version === '0.15.51',
    )
    check(
      '回滚后无 backup/staging 残留，且执行了 backup → 替换失败 → 回滚 rename',
      JSON.stringify(readdirSync(skillsParent)) === JSON.stringify(['pstack']) && seenRenames.length >= 3,
      `${readdirSync(skillsParent).join(',')} renames=${seenRenames.length}`,
    )

    const beforeBad = hashTree(rootR)
    let badDirErr = null
    try {
      await mod.applySnapshot({ projectRoot: projR, snapshotDir: join(BASE, 'snapshots', 'does-not-exist'), version: '0.15.52' })
    } catch (e) {
      badDirErr = e
    }
    check(
      '错误快照目录返回错误且项目不被破坏',
      !!badDirErr && /snapshot/i.test(badDirErr.message) && sameTree(beforeBad, hashTree(rootR)),
      badDirErr?.message,
    )

    let badVerErr = null
    try {
      await mod.applySnapshot({ projectRoot: projR, snapshotDir: oldDir, version: '0.15.52' })
    } catch (e) {
      badVerErr = e
    }
    check(
      'applySnapshot 拒绝快照版本与目标版本不符且项目原样',
      !!badVerErr && /mismatch/i.test(badVerErr.message) && sameTree(beforeBad, hashTree(rootR)),
      badVerErr?.message,
    )
  })

  // ── 11. startPstackUpdater：延迟启动、unref、stop、auto=0/interval<=0 ──
  await section('updater-timer', async () => {
    setManifestVersion('0.15.52')
    const timerOpts = {
      projectRoot: projA,
      manifestUrl,
      archiveUrl: archiveUrlOf('good-0.15.52.tar.gz'),
      cacheDir: baseCache,
    }
    resetRequests()
    const results = []
    const handle = mod.startPstackUpdater({ ...timerOpts, intervalMs: 80, auto: true, onResult: (r) => results.push(r) })
    try {
      check('延迟启动：返回时未立即检查/回调', results.length === 0 && requestCount() === 0)
      const got = await waitFor(() => results.length >= 1, 2500, 5)
      check(
        '首次周期检查回调：已是最新 → status none',
        got && results[0].status === 'none' && results[0].current === '0.15.52' && results[0].target === '0.15.52',
        JSON.stringify(results[0]),
      )
      handle.stop()
      const reqAfterStop = requestCount()
      const resultsAfterStop = results.length
      await delay(280)
      check(
        'stop() 后定时器不再请求/回调',
        results.length === resultsAfterStop && requestCount() === reqAfterStop,
        `results=${results.length}/${resultsAfterStop} reqs=${requestCount()}/${reqAfterStop}`,
      )
    } finally {
      handle.stop()
    }

    const silent = []
    resetRequests()
    const h1 = mod.startPstackUpdater({ ...timerOpts, intervalMs: 20, auto: false, onResult: (r) => silent.push(r) })
    await delay(90)
    h1.stop()
    check('auto=false 不启动定时器', silent.length === 0 && requestCount() === 0, `callbacks=${silent.length} reqs=${requestCount()}`)

    resetRequests()
    let h2 = null
    try {
      process.env.CANAL_GATES_PSTACK_AUTO = '0'
      h2 = mod.startPstackUpdater({ ...timerOpts, intervalMs: 20, onResult: (r) => silent.push(r) })
      await delay(90)
    } finally {
      h2?.stop()
      delete process.env.CANAL_GATES_PSTACK_AUTO
    }
    check('CANAL_GATES_PSTACK_AUTO=0 不启动定时器', silent.length === 0 && requestCount() === 0, `callbacks=${silent.length} reqs=${requestCount()}`)

    resetRequests()
    const h3 = mod.startPstackUpdater({ ...timerOpts, intervalMs: 0, auto: true, onResult: (r) => silent.push(r) })
    await delay(70)
    h3.stop()
    check('intervalMs<=0 不启动定时器', silent.length === 0 && requestCount() === 0, `callbacks=${silent.length} reqs=${requestCount()}`)

    // unref：子进程只启动长周期定时器应能自然退出（若定时器 ref 住进程会超时被杀）
    const childCode = `import(${JSON.stringify(new URL('../pstack-update.mjs', import.meta.url).href)}).then((m) => { m.startPstackUpdater({ projectRoot: ${JSON.stringify(projA)}, intervalMs: 60000, auto: true }); console.log('started') })`
    const child = spawnSync(process.execPath, ['-e', childCode], { encoding: 'utf8', timeout: 5000 })
    check(
      '定时器 unref()：只启动长周期更新器的子进程能立即自然退出',
      child.status === 0 && /started/.test(child.stdout ?? ''),
      `status=${child.status} signal=${child.signal ?? ''} stderr=${String(child.stderr ?? '').slice(0, 200)}`,
    )

    resetRequests()
    const envResults = []
    let h4 = null
    try {
      process.env.CANAL_GATES_PSTACK_INTERVAL_MS = '30'
      h4 = mod.startPstackUpdater({ ...timerOpts, onResult: (r) => envResults.push(r) })
      const gotEnv = await waitFor(() => envResults.length >= 1, 2000, 5)
      check(
        'CANAL_GATES_PSTACK_INTERVAL_MS 生效且 auto 默认开启',
        gotEnv && envResults[0].status === 'none' && envResults[0].current === '0.15.52',
        JSON.stringify(envResults[0]),
      )
    } finally {
      h4?.stop()
      delete process.env.CANAL_GATES_PSTACK_INTERVAL_MS
    }
  })
} catch (err) {
  fail++
  console.log(`FAIL <fatal> — ${err?.stack ?? err}`)
} finally {
  try {
    server.closeAllConnections?.()
  } catch { /* ignore */ }
  await new Promise((resolve) => {
    try {
      server.close(() => resolve())
    } catch {
      resolve()
    }
  })
  for (const f of strayFiles) {
    try { rmSync(f, { force: true }) } catch { /* ignore */ }
  }
  restoreEnv()
  try { rmSync(BASE, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log(`\n${pass} PASS / ${fail} FAIL`)
  process.exitCode = fail ? 1 : 0
}
