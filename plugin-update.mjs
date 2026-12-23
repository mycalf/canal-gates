// plugin-update.mjs — Canal Gates 插件自身的版本检查与自更新（公开仓库 github.com/mycalf/canal-gates）。
// 只依赖 node 内置模块 + pstack-update.mjs 的版本比较；不依赖 DSH 运行时。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { compareVersions } from './pstack-update.mjs'

export const PLUGIN_REPO = 'https://github.com/mycalf/canal-gates'
export const PLUGIN_MANIFEST_URLS = [
  'https://api.github.com/repos/mycalf/canal-gates/contents/package.json',
  'https://cdn.jsdelivr.net/gh/mycalf/canal-gates@main/package.json',
]
export const PLUGIN_ARCHIVE_URL = 'https://codeload.github.com/mycalf/canal-gates/tar.gz/refs/heads/main'

/** 读 <pluginRoot>/package.json 的 version；读不到返回 null。 */
export function readPluginVersion(pluginRoot) {
  try {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null
  } catch { return null }
}

function parseManifestResponse(text) {
  let data
  try { data = JSON.parse(text) } catch { throw new Error('plugin manifest is not valid JSON') }
  if (data && typeof data === 'object' && data.encoding === 'base64' && typeof data.content === 'string') {
    try { data = JSON.parse(Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString('utf8')) } catch { throw new Error('plugin manifest base64 content is not valid JSON') }
  }
  if (!data || typeof data !== 'object' || typeof data.version !== 'string' || !data.version.trim()) throw new Error('plugin manifest is missing version')
  return data
}

/** 查上游 package.json 的版本；按 manifestUrls 顺序尝试，全部失败抛错。 */
export async function checkPluginUpstream({ fetchImpl = globalThis.fetch, manifestUrls = PLUGIN_MANIFEST_URLS, timeoutMs = 15000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('checkPluginUpstream: fetch is unavailable')
  const envUrls = (process.env.CANAL_GATES_UPDATE_MANIFEST_URLS ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  const urls = manifestUrls !== undefined ? (Array.isArray(manifestUrls) ? manifestUrls : [manifestUrls]) : envUrls.length ? envUrls : PLUGIN_MANIFEST_URLS
  const errors = []
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/vnd.github.raw+json, application/json', 'User-Agent': 'canal-gates-updater' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res?.ok) throw new Error(`HTTP ${res?.status ?? 'unknown'}`)
      const manifest = parseManifestResponse(await res.text())
      return { version: manifest.version.trim(), manifest, sourceUrl: url }
    } catch (err) { errors.push(`${url}: ${String(err?.message ?? err)}`) }
  }
  throw new Error(`checkPluginUpstream failed: ${errors.join(' | ')}`)
}

function defaultCacheDir() { return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'canal-gates', 'plugin-cache') }

function validateArchive(archivePath) {
  const out = execFileSync('/usr/bin/tar', ['-tzf', archivePath], { encoding: 'utf8', maxBuffer: 8 << 20 })
  for (const raw of out.split('\n')) {
    const name = raw.trim()
    if (!name) continue
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) throw new Error(`unsafe tar entry: ${name}`)
  }
}

function findPluginRoot(dir) {
  if (existsSync(join(dir, 'package.json'))) return dir
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const sub = join(dir, e.name)
    if (existsSync(join(sub, 'package.json'))) return sub
  }
  return null
}

/** 下载上游源码包，校验版本后解压到缓存 <cacheDir>/<version>/；已存在同版本缓存则复用。 */
export async function fetchPluginSnapshot({ version, archiveUrl, cacheDir, fetchImpl = globalThis.fetch, timeoutMs = 60000, onProgress } = {}) {
  if (typeof version !== 'string' || !version.trim()) throw new TypeError('fetchPluginSnapshot: version is required')
  const url = archiveUrl || process.env.CANAL_GATES_UPDATE_ARCHIVE_URL || PLUGIN_ARCHIVE_URL
  const target = version.trim()
  const cache = cacheDir ?? defaultCacheDir()
  const dest = join(cache, target)
  if (existsSync(join(dest, 'package.json')) && readPluginVersion(dest) === target) return { version: target, dir: dest }
  if (typeof fetchImpl !== 'function') throw new Error('fetchPluginSnapshot: fetch is unavailable')
  let res
  try {
    res = await fetchImpl(url, { headers: { Accept: 'application/gzip, application/octet-stream, */*', 'User-Agent': 'canal-gates-updater' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) { throw new Error(`plugin archive request failed: ${String(err?.message ?? err)}`) }
  if (!res?.ok) throw new Error(`plugin archive request failed: HTTP ${res?.status ?? 'unknown'}`)
  let buf
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const total = Number(res.headers?.get?.('content-length') ?? 0)
      const reader = res.body.getReader()
      const chunks = []
      let got = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(Buffer.from(value)); got += value.length
        if (typeof onProgress === 'function') onProgress(total > 0 ? Math.min(95, Math.round((got / total) * 95)) : 50)
      }
      buf = Buffer.concat(chunks)
    } else buf = Buffer.from(await res.arrayBuffer())
  } catch (err) { throw new Error(`plugin archive download failed: ${String(err?.message ?? err)}`) }
  if (!buf.length) throw new Error('plugin archive is empty')
  mkdirSync(cache, { recursive: true })
  const tmp = mkdtempSync(join(cache, '.tmp-'))
  try {
    const archivePath = join(tmp, 'plugin.tar.gz')
    writeFileSync(archivePath, buf)
    validateArchive(archivePath)
    const extractDir = join(tmp, 'extract'); mkdirSync(extractDir)
    execFileSync('/usr/bin/tar', ['-xzf', archivePath, '-C', extractDir], { maxBuffer: 8 << 20 })
    const root = findPluginRoot(extractDir)
    if (!root) throw new Error('plugin archive has no package.json')
    const got = readPluginVersion(root)
    if (got !== target) throw new Error(`plugin snapshot version mismatch: expected ${target}, got ${got}`)
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
    renameSync(root, dest)
    if (typeof onProgress === 'function') onProgress(100)
    return { version: target, dir: dest }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

const SKIP_ON_UPDATE = new Set(['.git', '.gate', 'node_modules', '.agents', '.DS_Store'])
/** 把快照里的插件文件覆盖到 pluginRoot（保留 .git / .gate / node_modules / .agents）。不改运行中的进程，需要重载插件生效。 */
export function applyPluginSnapshot({ pluginRoot, snapshotDir } = {}) {
  if (!pluginRoot || !existsSync(join(pluginRoot, 'package.json'))) throw new Error('applyPluginSnapshot: pluginRoot is invalid')
  if (!snapshotDir || !existsSync(join(snapshotDir, 'package.json'))) throw new Error('applyPluginSnapshot: snapshotDir is invalid')
  for (const name of readdirSync(snapshotDir)) {
    if (SKIP_ON_UPDATE.has(name)) continue
    cpSync(join(snapshotDir, name), join(pluginRoot, name), { recursive: true, force: true })
  }
  return { status: 'updated' }
}

/** 一站式：当前版本 vs 上游 latest。不抛错，错误转 { status:'error', error }。 */
export async function checkPluginUpdate({ pluginRoot, fetchImpl, manifestUrls, timeoutMs } = {}) {
  const current = readPluginVersion(pluginRoot)
  try {
    const up = await checkPluginUpstream({ ...(fetchImpl ? { fetchImpl } : {}), ...(manifestUrls ? { manifestUrls } : {}), ...(timeoutMs ? { timeoutMs } : {}) })
    const hasUpdate = Boolean(current && compareVersions(up.version, current) > 0)
    return { status: 'ok', current, latest: up.version, hasUpdate, sourceUrl: up.sourceUrl }
  } catch (err) { return { status: 'error', current, error: String(err?.message ?? err) } }
}

/** 用快照更新本插件。 */
export async function updatePluginFromSnapshot({ pluginRoot, version, archiveUrl, cacheDir, fetchImpl, onProgress } = {}) {
  try {
    const snapshot = await fetchPluginSnapshot({ version, ...(archiveUrl ? { archiveUrl } : {}), ...(cacheDir ? { cacheDir } : {}), ...(fetchImpl ? { fetchImpl } : {}), ...(onProgress ? { onProgress } : {}) })
    applyPluginSnapshot({ pluginRoot, snapshotDir: snapshot.dir })
    return { status: 'updated', version }
  } catch (err) { return { status: 'error', error: String(err?.message ?? err) } }
}
