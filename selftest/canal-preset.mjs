// canal 预设不再内置在插件里：它是 canal 项目自带的 .gate/presets/canal/。
// 测试要用它时从这里加载（和引擎走同一条路径），不要再去 import 插件里的 presets.mjs（已删除）。
import { CANAL } from './canal-gate-guard.mjs'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export const CANAL_PRESET_DIR = `${CANAL}/.gate/presets/canal`
export const loadCanalPreset = async () => (await import(`${CANAL_PRESET_DIR}/preset.mjs`)).default
export const loadCanalConstraints = async () => (await import(`${CANAL_PRESET_DIR}/constraints.mjs`)).default
export const loadCanalSkills = async () => (await import(`${CANAL_PRESET_DIR}/skills/index.mjs`)).default

/** 兼容旧测试写法：PRESETS.canal */
export const PRESETS = { canal: await loadCanalPreset() }

/**
 * 把 canal 预设包放进一个夹具项目（.gate/presets/canal/），模拟「项目自带预设」。
 * 预设是项目的东西，不在插件里：夹具项目要用 canal 预设就得自己带一份。
 */
export const installCanalPresetInto = (projectDir) => {
  const dst = join(projectDir, '.gate', 'presets', 'canal')
  mkdirSync(dst, { recursive: true })
  cpSync(CANAL_PRESET_DIR, dst, { recursive: true })
  return dst
}

/**
 * 测试夹具用：同步地把一个项目的预设模块放进引擎的全局缓存（引擎的 requirePreset 读的就是这个缓存）。
 * 线上由引擎自己异步预热；夹具是同步断言的，等不了，所以直接替它把模块放进去。
 */
export const prewarmPreset = async (projectDir, id = 'canal') => {
  const dir = join(projectDir, '.gate', 'presets', id)
  const entry = join(dir, 'preset.mjs')
  if (!existsSync(entry)) return false
  const cache = (globalThis.__canalGatesPresetModules ??= new Map())
  const load = async (p) => cache.set(`file://${p}`, (await import(`${p}?prewarm=${Date.now()}-${Math.random()}`)).default)
  await load(entry)
  for (const rel of ['constraints.mjs', 'skills/index.mjs']) if (existsSync(join(dir, rel))) await load(join(dir, rel))
  return true
}

/** 等引擎把预设模块预热进缓存（预热是异步的；夹具断言前必须等它） */
export const waitForPresetWarm = async (projectDir, id = 'canal', ms = 4000) => {
  const entry = `file://${join(projectDir, '.gate', 'presets', id, 'preset.mjs')}`
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (globalThis.__canalGatesPresetModules?.has(entry)) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return false
}
