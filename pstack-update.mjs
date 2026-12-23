// canal-gates · pstack 自动更新模块
//
// 职责：读项目内 pstack 版本 → 查询上游 manifest → 校验并缓存源码快照 → 安全替换安装目录。
// 设计要点：
//   - 版本源与源码包 URL 都可配置（见 DEFAULT_* 与 CANAL_GATES_PSTACK_* 环境变量），默认指向 cursor/plugins。
//   - 回执 <project>/.agents/skills/pstack/.canal-gates-pstack.json 记录上次安装时每个文件（不含 SKILL.md 与回执本身）
//     的 sha256；更新前逐一核对。无回执且目录内已有文件、哈希不符、多出/缺少文件，都视为用户改过，跳过不覆盖。
//   - SKILL.md 是项目定制入口，永不覆盖；新版本快照先解到缓存，再在同级临时目录组装、rename 原子替换，失败回滚。
//   - 所有函数都不直接打印日志；checkAndUpdatePstack 不抛错，把失败变成 {status:'error', error, stage}。
//   - 仅使用 Node 内置模块与 /usr/bin/tar，不依赖第三方包。

import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

export const DEFAULT_MANIFEST_URL = 'https://api.github.com/repos/cursor/plugins/contents/pstack/plugin.json'
export const DEFAULT_ARCHIVE_URL = 'https://codeload.github.com/cursor/plugins/tar.gz/refs/heads/main'
export const DEFAULT_SUBDIR = 'pstack'
export const DEFAULT_INTERVAL_MS = 24 * 60 * 60 * 1000
export const RECEIPT_FILE = '.canal-gates-pstack.json'
export const RECEIPT_SCHEMA = 1

export const MANIFEST_TIMEOUT_MS = 15000
export const ARCHIVE_TIMEOUT_MS = 60000

const TAR_BIN = '/usr/bin/tar'
const SANITIZE_ENTRIES = new Set(['.git', '.DS_Store', '__MACOSX'])
const ENV_KEYS = {
  manifestUrl: 'CANAL_GATES_PSTACK_MANIFEST_URL',
  archiveUrl: 'CANAL_GATES_PSTACK_ARCHIVE_URL',
  subdir: 'CANAL_GATES_PSTACK_SUBDIR',
  auto: 'CANAL_GATES_PSTACK_AUTO',
  intervalMs: 'CANAL_GATES_PSTACK_INTERVAL_MS',
  cacheDir: 'CANAL_GATES_PSTACK_CACHE_DIR',
}

// ── 版本解析与比较（semver 子集：x.y.z[-prerelease][+build]，容忍前缀 v）──

function parseVersion(input) {
  if (typeof input !== 'string') throw new TypeError(`invalid version: expected string, got ${typeof input}`)
  const s = input.trim().replace(/^v/i, '')
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(s)
  if (!m) throw new TypeError(`invalid version: ${JSON.stringify(input)}`)
  return {
    normalized: `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ''}${m[5] ? `+${m[5]}` : ''}`,
    core: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])],
    prerelease: m[4] ? m[4].split('.') : [],
  }
}

/** 规范化版本串（去空白、去前缀 v，保留 prerelease/build），非法抛 TypeError。 */
export function normalizeVersion(version) {
  return parseVersion(version).normalized
}

/** semver 比较：a<b → -1，相等 → 0，a>b → 1；忽略 build 元数据，容忍前缀 v。 */
export function compareVersions(a, b) {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    if (va.core[i] < vb.core[i]) return -1
    if (va.core[i] > vb.core[i]) return 1
  }
  const pa = va.prerelease
  const pb = vb.prerelease
  if (!pa.length && !pb.length) return 0
  if (!pa.length) return 1 // 正式版 > 同版本预发布
  if (!pb.length) return -1
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    if (i >= pa.length) return -1
    if (i >= pb.length) return 1
    const x = pa[i]
    const y = pb[i]
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return BigInt(x) < BigInt(y) ? -1 : 1
    if (nx) return -1 // 数字标识符 < 字母数字标识符
    if (ny) return 1
    return x < y ? -1 : 1
  }
  return 0
}

// ── 配置解析（调用时读取环境变量，便于测试与热改环境）──

function envOr(value, key, fallback) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  const e = process.env[key]
  if (typeof e === 'string' && e.trim()) return e.trim()
  return fallback
}

/** 默认缓存目录：CANAL_GATES_PSTACK_CACHE_DIR，否则 $DSH_HOME/canal-gates/pstack-cache（DSH_HOME 缺省 ~/.dsh）。 */
export function defaultCacheDir() {
  const explicit = process.env[ENV_KEYS.cacheDir]?.trim()
  if (explicit) return explicit
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'canal-gates', 'pstack-cache')
}

function resolveSubdir(value) {
  const raw = envOr(value, ENV_KEYS.subdir, DEFAULT_SUBDIR).replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:\//.test(raw) || raw.split('/').some((p) => p === '..' || p === '')) {
    throw new Error(`invalid pstack subdir: ${JSON.stringify(value ?? process.env[ENV_KEYS.subdir])}`)
  }
  return raw
}

function describeFetchError(err, timeoutMs) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `timed out after ${timeoutMs}ms`
  return String(err?.message ?? err)
}

// ── 读取/检查项目内的 pstack 安装 ──

/** 读 <pstackRoot>/upstream/plugin.json；缺失或无效返回 null。 */
export function readPstackVersion(pstackRoot) {
  if (typeof pstackRoot !== 'string' || !pstackRoot) return null
  try {
    const data = JSON.parse(readFileSync(join(pstackRoot, 'upstream', 'plugin.json'), 'utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    if (typeof data.version !== 'string' || !data.version.trim()) return null
    return data
  } catch {
    return null
  }
}

/** 检查项目安装：{ root, installed, version }；installed 表示 pstack 目录存在，version 读不到时为 null。 */
export function inspectPstackInstall(projectRoot) {
  const root = join(projectRoot, '.agents', 'skills', 'pstack')
  let installed = false
  try {
    installed = statSync(root).isDirectory()
  } catch {
    installed = false
  }
  const meta = installed ? readPstackVersion(root) : null
  return { root, installed, version: typeof meta?.version === 'string' ? meta.version : null }
}

/** 比较项目当前版本与目标版本：none（已是最新或更新）/ update / skipped（未安装）。 */
export function planUpdate({ projectRoot, version } = {}) {
  if (typeof version !== 'string' || !version.trim()) throw new TypeError('planUpdate: version is required')
  const target = normalizeVersion(version)
  const info = inspectPstackInstall(projectRoot)
  if (!info.installed) return { action: 'skipped', reason: 'not-installed', current: null, target }
  const current = info.version
  if (!current) return { action: 'update', current: null, target }
  let cmp = 0
  try {
    cmp = compareVersions(current, target)
  } catch {
    return { action: 'update', current, target }
  }
  if (cmp === 0) return { action: 'none', current, target }
  if (cmp > 0) return { action: 'none', reason: 'newer', current, target }
  return { action: 'update', current, target }
}

// ── 上游 manifest 查询 ──

/**
 * 查询上游 manifest：返回 { version, manifest }。
 * 支持 raw JSON（GitHub contents API 的 Accept: application/vnd.github.raw+json）与 base64 包装格式。
 */
export async function checkUpstream({ fetchImpl = globalThis.fetch, manifestUrl, timeoutMs = MANIFEST_TIMEOUT_MS } = {}) {
  const url = envOr(manifestUrl, ENV_KEYS.manifestUrl, DEFAULT_MANIFEST_URL)
  if (typeof fetchImpl !== 'function') throw new Error('checkUpstream: fetch is unavailable')
  let res
  try {
    res = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github.raw+json',
        'User-Agent': 'canal-gates-pstack-updater',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new Error(`pstack manifest request failed: ${describeFetchError(err, timeoutMs)}`, { cause: err })
  }
  if (!res?.ok) {
    throw new Error(`pstack manifest request failed: HTTP ${res?.status ?? 'unknown'}${res?.statusText ? ` ${res.statusText}` : ''}`)
  }
  let text
  try {
    text = await res.text()
  } catch (err) {
    throw new Error(`pstack manifest read failed: ${describeFetchError(err, timeoutMs)}`, { cause: err })
  }
  let data
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(`pstack manifest is not valid JSON (${url})`)
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && data.encoding === 'base64' && typeof data.content === 'string') {
    let decoded
    try {
      decoded = Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
    } catch (err) {
      throw new Error(`pstack manifest base64 content is invalid (${url})`, { cause: err })
    }
    try {
      data = JSON.parse(decoded.replace(/^\uFEFF/, ''))
    } catch {
      throw new Error(`pstack manifest base64 content is not valid JSON (${url})`)
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('pstack manifest is not a JSON object')
  if (typeof data.version !== 'string' || !data.version.trim()) throw new Error('pstack manifest is missing version')
  let version
  try {
    version = normalizeVersion(data.version)
  } catch (err) {
    throw new Error(`pstack manifest has invalid version: ${JSON.stringify(data.version)}`, { cause: err })
  }
  return { version, manifest: data }
}

// ── 源码包下载、校验与解压缓存 ──

function runTar(args, label) {
  try {
    return execFileSync(TAR_BIN, args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : ''
    const detail = stderr || String(err?.message ?? err)
    throw new Error(`${label}: ${detail}`, { cause: err })
  }
}

function validateTarMemberName(name) {
  if (!name) throw new Error('unsafe tar member: empty member name')
  const normalized = name.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    throw new Error(`unsafe tar member (absolute path): ${JSON.stringify(name)}`)
  }
  for (const part of normalized.split('/')) {
    if (part === '..') throw new Error(`unsafe tar member (path traversal): ${JSON.stringify(name)}`)
  }
}

function validateArchive(archivePath) {
  const listing = runTar(['-tzf', archivePath], 'pstack archive is not a valid tar.gz')
  const names = listing.split(/\r?\n/).filter((line) => line.length > 0)
  if (!names.length) throw new Error('pstack archive is empty')
  for (const name of names) validateTarMemberName(name)
  // 只允许普通文件与目录；符号链接/硬链接/设备节点等一律拒绝，避免解压后跟随链接逃出临时目录。
  const verbose = runTar(['-tvzf', archivePath], 'pstack archive is not a valid tar.gz')
  for (const line of verbose.split(/\r?\n/)) {
    if (!line) continue
    const kind = line[0]
    if (kind !== '-' && kind !== 'd') {
      throw new Error(`unsafe tar member type "${kind}": ${JSON.stringify(line.slice(0, 120))}`)
    }
  }
  return names
}

function locatePstackRoot(extractDir, subdir) {
  const subParts = subdir.split('/').filter(Boolean)
  const candidates = []
  for (const entry of readdirSync(extractDir, { withFileTypes: true })) {
    if (entry.isDirectory()) candidates.push(join(extractDir, entry.name, ...subParts))
  }
  candidates.push(join(extractDir, ...subParts))
  candidates.push(extractDir)
  for (const candidate of candidates) {
    if (!existsSync(join(candidate, 'upstream', 'plugin.json'))) continue
    try {
      if (!statSync(candidate).isDirectory()) continue
    } catch {
      continue
    }
    const rel = relative(extractDir, candidate)
    if (rel.startsWith('..') || isAbsolute(rel)) continue
    return candidate
  }
  throw new Error(`pstack subdir ${JSON.stringify(subdir)} with upstream/plugin.json not found in archive`)
}

/** 删除解压结果里的 .git/.DS_Store 等；任何符号链接/特殊文件都视为不安全快照。 */
function sanitizeTree(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = lstatSync(full)
    if (SANITIZE_ENTRIES.has(name)) {
      rmSync(full, { recursive: true, force: true })
      continue
    }
    if (st.isDirectory()) sanitizeTree(full)
    else if (!st.isFile()) throw new Error(`pstack snapshot contains unsupported entry: ${name}`)
  }
}

function snapshotMatches(dir, version) {
  try {
    if (!statSync(dir).isDirectory()) return false
    const meta = readPstackVersion(dir)
    if (!meta || typeof meta.version !== 'string') return false
    return compareVersions(meta.version, version) === 0
  } catch {
    return false
  }
}

/**
 * 下载并校验源码快照，解压到 <cacheDir>/<version>/；缓存中已有同版本快照时直接复用，不重复下载。
 * 返回 { version, dir }。校验失败/下载失败抛清晰错误，临时目录在 finally 中清理。
 */
export async function fetchSnapshot({
  version,
  archiveUrl,
  subdir,
  cacheDir,
  fetchImpl = globalThis.fetch,
  timeoutMs = ARCHIVE_TIMEOUT_MS,
  onProgress,
} = {}) {
  if (typeof version !== 'string' || !version.trim()) throw new TypeError('fetchSnapshot: version is required')
  const target = normalizeVersion(version)
  const url = envOr(archiveUrl, ENV_KEYS.archiveUrl, DEFAULT_ARCHIVE_URL)
  const sub = resolveSubdir(subdir)
  const cache = envOr(cacheDir, ENV_KEYS.cacheDir, defaultCacheDir())
  const dest = join(cache, target)
  if (snapshotMatches(dest, target)) return { version: target, dir: dest }
  if (typeof fetchImpl !== 'function') throw new Error('fetchSnapshot: fetch is unavailable')

  let res
  try {
    res = await fetchImpl(url, {
      headers: {
        Accept: 'application/gzip, application/octet-stream, */*',
        'User-Agent': 'canal-gates-pstack-updater',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new Error(`pstack archive request failed: ${describeFetchError(err, timeoutMs)}`, { cause: err })
  }
  if (!res?.ok) {
    throw new Error(`pstack archive request failed: HTTP ${res?.status ?? 'unknown'}${res?.statusText ? ` ${res.statusText}` : ''}`)
  }
  let buf
  try {
    // 有流式 body 时边读边报进度（0~95）；没有就退回 arrayBuffer（注入的假 fetch 也走这里）
    if (res.body && typeof res.body.getReader === 'function') {
      const total = Number(res.headers?.get?.('content-length') ?? 0)
      const reader = res.body.getReader()
      const chunks = []
      let got = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(Buffer.from(value))
        got += value.length
        if (typeof onProgress === 'function') onProgress(total > 0 ? Math.min(95, Math.round((got / total) * 95)) : 50, got, total)
      }
      buf = Buffer.concat(chunks)
    } else {
      buf = Buffer.from(await res.arrayBuffer())
    }
  } catch (err) {
    throw new Error(`pstack archive download failed: ${describeFetchError(err, timeoutMs)}`, { cause: err })
  }
  if (!buf.length) throw new Error('pstack archive is empty')
  if (typeof onProgress === 'function') onProgress(96, buf.length, buf.length)

  mkdirSync(cache, { recursive: true })
  const tmp = mkdtempSync(join(cache, '.tmp-'))
  try {
    const archivePath = join(tmp, 'snapshot.tar.gz')
    writeFileSync(archivePath, buf)
    validateArchive(archivePath)
    const extractDir = join(tmp, 'extract')
    mkdirSync(extractDir)
    runTar(['-xzf', archivePath, '-C', extractDir], 'pstack archive extraction failed')
    const candidate = locatePstackRoot(extractDir, sub)
    const meta = readPstackVersion(candidate)
    if (!meta || typeof meta.version !== 'string') throw new Error('pstack snapshot is missing upstream/plugin.json')
    let same = false
    try {
      same = compareVersions(meta.version, target) === 0
    } catch {
      same = false
    }
    if (!same) throw new Error(`pstack snapshot version mismatch: expected ${target}, got ${meta.version}`)
    sanitizeTree(candidate)
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
    renameSync(candidate, dest)
    if (!snapshotMatches(dest, target)) {
      rmSync(dest, { recursive: true, force: true })
      throw new Error(`pstack snapshot validation failed after extraction: ${dest}`)
    }
    return { version: target, dir: dest }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// ── 回执、用户修改检测与原子安装 ──

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function toPosixRel(root, full) {
  return relative(root, full).split(sep).join('/')
}

function isRegularFile(file) {
  try {
    return lstatSync(file).isFile()
  } catch {
    return false
  }
}

/** 扫描现有安装目录：算出每个文件哈希（排除根 SKILL.md 与回执），并记录非法条目。 */
function inspectTree(root) {
  const files = new Map()
  const problems = []
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = toPosixRel(root, full)
      if (rel === RECEIPT_FILE) {
        const st = lstatSync(full)
        if (!st.isFile()) problems.push(`${rel} is not a regular file`)
        continue
      }
      if (rel === 'SKILL.md') {
        const st = lstatSync(full)
        if (!st.isFile()) problems.push('SKILL.md is not a regular file')
        continue
      }
      const st = lstatSync(full)
      if (st.isDirectory()) {
        walk(full)
        continue
      }
      if (!st.isFile()) {
        problems.push(`${rel} is a symlink or special file`)
        continue
      }
      files.set(rel, sha256File(full))
    }
  }
  walk(root)
  const sorted = new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return { files: sorted, problems }
}

function readReceipt(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    if (data.schema !== RECEIPT_SCHEMA || typeof data.version !== 'string') return null
    if (!data.files || typeof data.files !== 'object' || Array.isArray(data.files)) return null
    const files = {}
    for (const [rel, hash] of Object.entries(data.files)) {
      if (rel === RECEIPT_FILE || rel === 'SKILL.md') continue
      if (rel.startsWith('/') || rel.split('/').includes('..')) return null
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null
      files[rel] = hash
    }
    return { schema: RECEIPT_SCHEMA, version: data.version, files }
  } catch {
    return null
  }
}

/** 返回 null 表示与回执一致（或无回执且目录中没有受管文件）；否则返回修改原因。 */
function modificationReason(tree, receipt) {
  if (tree.problems.length) return tree.problems[0]
  if (!receipt) return tree.files.size ? 'no valid receipt for existing pstack files' : null
  for (const [rel, hash] of tree.files) {
    const expected = receipt.files[rel]
    if (expected === undefined) return `file not in receipt: ${rel}`
    if (expected !== hash) return `file hash mismatch: ${rel}`
  }
  for (const rel of Object.keys(receipt.files)) {
    if (!tree.files.has(rel)) return `tracked file missing: ${rel}`
  }
  return null
}

/**
 * 给未改过的内置模板副本补写回执（旧安装迁移 / 首次初始化用）。
 * 目录不存在 → {status:'missing'}；已有回执 → {status:'exists', version}（不重写）；
 * 与 templateRoot 除 SKILL.md/回执外文件集合与每个 sha256 完全一致 → write ? {status:'written', version} : {status:'eligible', version}；
 * 有任何差异或模板不可用 → {status:'modified'}（不写）。
 */
export function ensurePstackReceipt({ projectRoot, templateRoot, write = true } = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot) throw new TypeError('ensurePstackReceipt: projectRoot is required')
  const root = join(projectRoot, '.agents', 'skills', 'pstack')
  let rootStat
  try {
    rootStat = lstatSync(root)
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing' }
    throw err
  }
  if (!rootStat.isDirectory()) return { status: 'modified' }
  const receiptPath = join(root, RECEIPT_FILE)
  if (existsSync(receiptPath)) {
    const version = readPstackVersion(root)?.version ?? readReceipt(receiptPath)?.version ?? null
    return { status: 'exists', version }
  }
  if (typeof templateRoot !== 'string' || !templateRoot) return { status: 'modified' }
  let templateStat
  try {
    templateStat = statSync(templateRoot)
  } catch {
    return { status: 'modified' }
  }
  if (!templateStat.isDirectory()) return { status: 'modified' }
  const templateMeta = readPstackVersion(templateRoot)
  if (!templateMeta || typeof templateMeta.version !== 'string') return { status: 'modified' }
  let version
  try {
    version = normalizeVersion(templateMeta.version)
  } catch {
    return { status: 'modified' }
  }
  const installedTree = inspectTree(root)
  const templateTree = inspectTree(templateRoot)
  if (installedTree.problems.length || templateTree.problems.length) return { status: 'modified' }
  if (installedTree.files.size !== templateTree.files.size) return { status: 'modified' }
  for (const [rel, hash] of templateTree.files) {
    if (installedTree.files.get(rel) !== hash) return { status: 'modified' }
  }
  if (!write) return { status: 'eligible', version }
  const receipt = { schema: RECEIPT_SCHEMA, version, files: Object.fromEntries(installedTree.files) }
  const tmp = join(root, `.${RECEIPT_FILE}.${process.pid}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(receipt, null, 2) + '\n')
    renameSync(tmp, receiptPath)
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* 清理失败不覆盖原始错误 */
    }
    throw err
  }
  return { status: 'written', version }
}

function copySnapshotTree(src, dest, rel = '') {
  for (const name of readdirSync(src)) {
    const s = join(src, name)
    const r = rel ? `${rel}/${name}` : name
    if (SANITIZE_ENTRIES.has(name)) continue
    if (r === RECEIPT_FILE) continue
    const st = lstatSync(s)
    const d = join(dest, name)
    if (st.isDirectory()) {
      mkdirSync(d, { recursive: true })
      copySnapshotTree(s, d, r)
    } else if (st.isFile()) {
      copyFileSync(s, d)
      try {
        chmodSync(d, st.mode & 0o777)
      } catch {
        /* 保留内容即可，权限位失败不阻塞 */
      }
    } else {
      throw new Error(`invalid pstack snapshot entry (not a regular file or directory): ${r}`)
    }
  }
}

/**
 * 把已校验快照安装到 <projectRoot>/.agents/skills/pstack。
 * 返回 { status: 'updated'|'unchanged'|'skipped', reason?, version, backup? }；快照无效/IO 失败抛错（项目保持不变或回滚）。
 * 可选 _ops.renameSync 仅用于测试注入（验证备份回滚）。
 */
export async function applySnapshot({ projectRoot, snapshotDir, version, _ops = {} } = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot) throw new TypeError('applySnapshot: projectRoot is required')
  if (typeof snapshotDir !== 'string' || !snapshotDir) throw new TypeError('applySnapshot: snapshotDir is required')
  const target = normalizeVersion(version)

  const snapshotMeta = readPstackVersion(snapshotDir)
  if (!snapshotMeta || typeof snapshotMeta.version !== 'string') {
    throw new Error(`invalid pstack snapshot: missing upstream/plugin.json (${snapshotDir})`)
  }
  let snapshotSame = false
  try {
    snapshotSame = compareVersions(snapshotMeta.version, target) === 0
  } catch {
    snapshotSame = false
  }
  if (!snapshotSame) {
    throw new Error(`pstack snapshot version mismatch: expected ${target}, got ${snapshotMeta.version}`)
  }

  const root = join(projectRoot, '.agents', 'skills', 'pstack')
  const parent = dirname(root)
  const current = readPstackVersion(root)?.version ?? null
  if (current) {
    let same = false
    try {
      same = compareVersions(current, target) === 0
    } catch {
      same = false
    }
    if (same) return { status: 'unchanged', version: target, current }
  }

  let rootStat = null
  try {
    rootStat = lstatSync(root)
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  if (rootStat && !rootStat.isDirectory()) throw new Error(`pstack install path is not a directory: ${root}`)

  if (rootStat) {
    const tree = inspectTree(root)
    const receipt = readReceipt(join(root, RECEIPT_FILE))
    const modified = modificationReason(tree, receipt)
    if (modified) {
      return { status: 'skipped', reason: 'modified', version: target, current, detail: modified }
    }
  }
  const existingSkill = rootStat && isRegularFile(join(root, 'SKILL.md')) ? join(root, 'SKILL.md') : null

  mkdirSync(parent, { recursive: true })
  const staging = mkdtempSync(join(parent, '.pstack-staging-'))
  const rename = typeof _ops?.renameSync === 'function' ? _ops.renameSync : renameSync
  let backup = null
  try {
    copySnapshotTree(snapshotDir, staging)
    if (existingSkill) {
      // SKILL.md 永远保留现有项目的定制入口（新版本快照里的同名文件不覆盖它）。
      const destSkill = join(staging, 'SKILL.md')
      try {
        if (lstatSync(destSkill).isDirectory()) rmSync(destSkill, { recursive: true, force: true })
      } catch {
        /* 目标不存在 */
      }
      copyFileSync(existingSkill, destSkill)
    }
    const stagedTree = inspectTree(staging)
    const receipt = { schema: RECEIPT_SCHEMA, version: target, files: Object.fromEntries(stagedTree.files) }
    writeFileSync(join(staging, RECEIPT_FILE), JSON.stringify(receipt, null, 2) + '\n')

    let backupPath = null
    if (rootStat) {
      backupPath = join(parent, `.pstack-backup-${process.pid}-${randomBytes(6).toString('hex')}`)
      try {
        rename(root, backupPath)
      } catch (err) {
        throw new Error(`pstack install failed (could not move existing install aside): ${String(err?.message ?? err)}`, { cause: err })
      }
      backup = backupPath
    }
    try {
      rename(staging, root)
    } catch (swapErr) {
      let rollbackErr = null
      if (backup) {
        try {
          if (!existsSync(root)) rename(backup, root)
          else rollbackErr = new Error('install path still exists during rollback')
        } catch (err) {
          rollbackErr = err
        }
      }
      if (rollbackErr) {
        const err = new Error(
          `pstack install failed and rollback failed: ${String(swapErr?.message ?? swapErr)} (rollback: ${String(rollbackErr?.message ?? rollbackErr)}); backup kept at ${backup}`,
          { cause: swapErr },
        )
        err.backup = backup
        throw err
      }
      throw new Error(`pstack install failed (rolled back): ${String(swapErr?.message ?? swapErr)}`, { cause: swapErr })
    }
    backup = null
    if (backupPath) {
      try {
        rmSync(backupPath, { recursive: true, force: true })
      } catch {
        return { status: 'updated', version: target, backup: backupPath }
      }
    }
    return { status: 'updated', version: target }
  } catch (err) {
    try {
      rmSync(staging, { recursive: true, force: true })
    } catch {
      /* 清理失败不覆盖原始错误 */
    }
    throw err
  }
}

// ── 一站式检查并更新 ──

/**
 * 检查上游并更新项目 pstack；永不抛错：失败返回 { status:'error', error, stage }。
 * 返回对象始终带 status、current、target（能确定时）。
 */
export async function checkAndUpdatePstack(options = {}) {
  const { projectRoot, fetchImpl = globalThis.fetch, manifestUrl, archiveUrl, subdir, cacheDir, timeoutMs, _ops } = options ?? {}
  let stage = 'manifest'
  let target
  let current
  try {
    if (typeof projectRoot !== 'string' || !projectRoot) throw new Error('checkAndUpdatePstack: projectRoot is required')
    const upstream = await checkUpstream({
      fetchImpl,
      manifestUrl,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    })
    target = upstream.version
    stage = 'plan'
    const plan = planUpdate({ projectRoot, version: target })
    current = plan.current
    if (plan.action === 'none') {
      return { status: 'none', current: plan.current, target, ...(plan.reason ? { reason: plan.reason } : {}) }
    }
    if (plan.action === 'skipped') {
      return { status: 'skipped', reason: plan.reason, current: plan.current, target }
    }
    stage = 'fetch'
    const snapshot = await fetchSnapshot({
      version: target,
      archiveUrl,
      subdir,
      cacheDir,
      fetchImpl,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    })
    stage = 'apply'
    const applied = await applySnapshot({ projectRoot, snapshotDir: snapshot.dir, version: target, _ops })
    return { ...applied, current: plan.current, target, dir: snapshot.dir }
  } catch (err) {
    return {
      status: 'error',
      stage,
      error: String(err?.message ?? err),
      ...(current !== undefined ? { current } : {}),
      ...(target !== undefined ? { target } : {}),
    }
  }
}

// ── 定时自动更新 ──

function resolveAuto(value) {
  let v = value
  if (v === undefined || v === null || v === '') v = process.env[ENV_KEYS.auto]
  if (v === undefined || v === null || v === '') return true
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) && v !== 0
  const s = String(v).trim().toLowerCase()
  if (['0', 'false', 'off', 'no'].includes(s)) return false
  if (['1', 'true', 'on', 'yes'].includes(s)) return true
  return true
}

function resolveIntervalMs(value) {
  const raw = value !== undefined && value !== null && value !== '' ? value : process.env[ENV_KEYS.intervalMs]
  if (raw === undefined || raw === null || raw === '') return DEFAULT_INTERVAL_MS
  return Number(raw)
}

/**
 * 启动延迟/周期检查：定时器 unref()，不阻塞进程退出；返回 { stop() }。
 * auto=false（或 CANAL_GATES_PSTACK_AUTO=0）或 intervalMs<=0 时不启动任何定时器。
 */
export function startPstackUpdater(options = {}) {
  const { projectRoot, intervalMs, auto, onResult, ...checkOptions } = options ?? {}
  const noop = { stop() {} }
  if (!resolveAuto(auto)) return noop
  const ms = resolveIntervalMs(intervalMs)
  if (!Number.isFinite(ms) || ms <= 0) return noop

  let stopped = false
  let timer = null
  let running = false
  const schedule = (delay) => {
    if (stopped) return
    timer = setTimeout(tick, delay)
    timer.unref?.()
  }
  const tick = async () => {
    timer = null
    if (stopped || running) return
    running = true
    let result
    try {
      result = await checkAndUpdatePstack({ projectRoot, ...checkOptions })
    } catch (err) {
      result = { status: 'error', error: String(err?.message ?? err) }
    } finally {
      running = false
    }
    if (stopped) return
    if (typeof onResult === 'function') {
      try {
        onResult(result)
      } catch {
        /* 监听器异常不影响后续调度 */
      }
    }
    schedule(ms)
  }
  schedule(ms)
  return {
    stop() {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}
