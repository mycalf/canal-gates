// 测试夹具：真实 canal 仓库既是被测对象（规则路径要匹配真实仓库），也是用户正在用的项目。
// 用法：const restore = protectCanalGate() 放在测试开头；结束时（exit 钩子或 finally）调 restore()。
// 跑之前 canal 有 .gate 就备份并原样还原；没有就删掉测试留下的。绝不让「跑一次测试」删掉 canal 项目的门禁配置。
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const CANAL = '/Users/code/Desktop/Project/canal'
export const CANAL_GATE = join(CANAL, '.gate')

export function protectCanalGate() {
  const backup = existsSync(CANAL_GATE) ? mkdtempSync(join(tmpdir(), 'canal-gates-backup.')) : null
  if (backup) cpSync(CANAL_GATE, join(backup, '.gate'), { recursive: true })
  let done = false
  return () => {
    if (done) return
    done = true
    rmSync(CANAL_GATE, { recursive: true, force: true })
    if (backup) {
      cpSync(join(backup, '.gate'), CANAL_GATE, { recursive: true })
      rmSync(backup, { recursive: true, force: true })
    }
  }
}
