// canal-gates 客户端：输入框下方状态栏的「门禁」入口（conversation.composer.dock）→ 弹层里的完整编辑器；
// Plugins → canal-gates 的 bundle 页（plugins.bundle.config 槽位，key = 包名）渲染同一个编辑器。
// 读：configForms 里本包的表单（DSH settings 镜像只投影 volatile 字段）；写：form.mutate → 正常 Loader 路径，保存即对所有会话生效。
// 视觉：照 DSH 自己的设置页（ui-settings-general 的 SettingsRoot / GeneralSection、primitives 的 settings-form、
// Switch / SegmentedControl / Tag / Button / Modal）抄骨架与 token，不 require 它们的包（practices 要求），类名统一 cg- 前缀。
window.__ModuleLoader__.load({
  id: 'canal-gates',
  factory(require) {
    const React = require('react')
    const { createElement: h, Component, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    let createPortal = null
    try { ({ createPortal } = require('react-dom')) } catch { /* Web 客户端里有 react-dom；SSR/自测可没有 */ }
    let createRoot = null
    try { ({ createRoot } = require('react-dom/client')) } catch { /* 没有 react-dom/client 就退回 portal / 内联 */ }
    const NS = 'canal-gates.settings'
    const PKG = 'canal-gates'
    const TOOLS = ['bash', 'write', 'edit', 'apply_patch', 'read', 'grep', 'glob']
    const DEFAULT_TG = { enabled: true, modifyTools: ['write', 'edit', 'apply_patch'], modifyPathPattern: '', verifyPattern: '', tasks: [], maxSteersPerTurn: 2 }
    const LOADING = { status: 'loading' }
    // <canal-gates:catalog>
    // 预设目录不再内嵌在客户端：由 Host 的 /__canal-gates/config 按当前项目的 .gate/presets/ 返回（插件不内置任何项目的预设）。
    // 测试夹具可通过 globalThis.__canalGatesCatalogs 注入（见 selftest/render-panel.mjs）。
    const catalogs = (typeof globalThis !== 'undefined' && globalThis.__canalGatesCatalogs) || {}
    // </canal-gates:catalog>
    const arr = (v) => (Array.isArray(v) ? v : [])
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const validRe = (p) => { try { new RegExp(p, 'm'); return true } catch { return false } }
    const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const validId = (id) => /^[a-z0-9][a-z0-9-]{1,63}$/.test(id)
    const esc = (s) => String(s)

    // configForms 服务：apply 时经 ctx.inject 拿到，晚于首次渲染也要能通知面板重读
    let formsService = null
    const formsListeners = new Set()
    const formsStore = {
      subscribe(cb) { formsListeners.add(cb); return () => formsListeners.delete(cb) },
      get() { return formsService },
    }

    /** 任务数组统一为 { id, instruction, enabled }：兼容旧字符串数组，字符串/缺 id 项自动补 task-n */
    const normalizeTasks = (value) => (!Array.isArray(value) ? [] : value.map((x, i) => {
      if (typeof x === 'string') return x.trim() ? { id: `task-${i + 1}`, instruction: x.trim(), enabled: true } : null
      if (!x || typeof x !== 'object') return null
      const instruction = String(x.instruction ?? '')
      if (!instruction.trim()) return null
      return { ...x, id: String(x.id || `task-${i + 1}`).trim(), instruction, enabled: x.enabled !== false }
    }).filter(Boolean))

    /** turnGate 的用户覆盖：空数组/undefined 视为未覆盖（与 Host clean(c.turnGate, true) 一致，schema 会给数组补 []）；旧 message 迁移为 tasks。 */
    const normalizeTurnGate = (value) => {
      const source = value && typeof value === 'object' ? value : {}
      const out = Object.fromEntries(Object.entries(source).filter(([k, v]) => k !== 'message' && v !== undefined && !(Array.isArray(v) && v.length === 0)))
      const fromTasks = normalizeTasks(source.tasks)
      if (fromTasks.length) out.tasks = fromTasks
      else if (typeof source.message === 'string' && source.message.trim()) out.tasks = [{ id: 'task-1', instruction: source.message, enabled: true }]
      else delete out.tasks
      return out
    }
    /** 把保存的原始配置整理成编辑模型：缺省键按 Config schema 默认值补齐；turnGate 只保留用户覆盖过的键 */
    const normalize = (v) => {
      const c = v && typeof v === 'object' ? v : {}
      return {
        preset: typeof c.preset === 'string' && c.preset.trim() ? c.preset : 'none',
        enabled: c.enabled !== false,
        pstack: c.pstack !== false,
        disableRules: arr(c.disableRules).filter((x) => typeof x === 'string'),
        rules: arr(c.rules).filter((r) => r && typeof r === 'object'),
        invariants: arr(c.invariants).filter((r) => r && typeof r === 'object'),
        turnChecks: arr(c.turnChecks).filter((r) => r && typeof r === 'object'),
        constraints: arr(c.constraints).filter((x) => typeof x === 'string' && x.trim() !== ''),
        pstackMode: c.pstackMode === 'index' || c.pstackMode === 'off' ? c.pstackMode : 'auto',
        turnGate: normalizeTurnGate(c.turnGate),
        protectGates: c.protectGates !== false, failOpen: c.failOpen !== false, log: c.log !== false,
        promptContract: c.promptContract !== false,
      }
    }
    /** 同 id 后者覆盖：项目预设 ← 用户（与引擎 derive 的 byId 合并一致）。 */
    const mergeLayer = (base, layer) => [...new Map([...(base ?? []), ...(layer ?? [])].map((r) => [r.id, r])).values()]
    /**
     * 门禁只分两类，所有页面同一口径：
     * - 预设门禁 `preset`：只来自 pstack 通用 skill 库派生的约定（pstackLayer）。通用、对谁都一样，才配叫“预设”。
     * - 自定义门禁 `custom`：项目自带的预设（catalog，如 Canal 预设）里的规则/不变式 + 用户自己写的规则/不变式。
     *   引擎仍按 pstack ← 预设 ← 用户 三层合并，同 id 自定义覆盖预设；disableRules 可停用两层里的任一条。
     * 条目带 source：'pstack' | 'preset'（项目预设里的）| 'user'（用户自己写的）。
     */
    const splitGates = (kind, cfg, catalog = null, pstackLayer = null) => {
      const key = kind === 'rule' ? 'rules' : 'invariants'
      const preset = (pstackLayer?.[key] ?? []).map((r) => ({ ...r, source: 'pstack' }))
      const custom = mergeLayer(
        (catalog?.[key] ?? []).map((r) => ({ ...r, source: 'preset' })),
        (cfg[key] ?? []).map((r) => ({ ...r, source: 'user' })),
      )
      return { preset, custom }
    }
    /** 生效条数：预设门禁（仅 pstack 通用层）+ 自定义门禁（项目预设 + 用户），去掉 disableRules / enabled:false。catalog 由调用方给：线上是 Host 返回的当前预设目录，自测是注入的 catalogs。 */
    const countsOf = (cfg, catalog = null, pstackLayer = null) => {
      const off = new Set(cfg.disableRules)
      const live = (r) => !off.has(r.id) && r.enabled !== false
      const ruleSplit = splitGates('rule', cfg, catalog, pstackLayer)
      const invSplit = splitGates('inv', cfg, catalog, pstackLayer)
      const pRules = ruleSplit.preset.filter(live), customRules = ruleSplit.custom.filter(live)
      const pInvs = invSplit.preset.filter(live), customInvs = invSplit.custom.filter(live)
      // 与引擎 derive 一致：没有预设/pstack 回合门禁/用户 turnGate 时默认关（DEFAULT_TG.enabled 只是表单兜底，不是实际状态）
      const hasUserTurn = Boolean(cfg.turnGate && typeof cfg.turnGate === 'object' && Object.keys(cfg.turnGate).length > 0)
      const tg = { ...DEFAULT_TG, enabled: Boolean(catalog) || Boolean(pstackLayer?.turnGate) || hasUserTurn, ...(catalog?.turnGate ?? {}), ...(cfg.turnGate ?? {}) }
      return {
        toolPreset: pRules.length, toolCustom: customRules.length, tool: pRules.length + customRules.length,
        eofPreset: pInvs.length, eofCustom: customInvs.length, eof: pInvs.length + customInvs.length,
        gate: Boolean(tg.enabled),
        enabled: cfg.enabled !== false,
      }
    }

    const style = `
.cg{--cg-mono:ui-monospace,SFMono-Regular,Menlo,monospace;display:flex;flex-direction:column;min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
/* 弹层：Modal / SettingsRoot 的遮罩与面板 */
.cg-overlay{pointer-events:auto;position:fixed;left:0;top:0;right:0;bottom:0;width:100vw;height:100vh;box-sizing:border-box;z-index:1000;display:flex;align-items:center;justify-content:center;padding:max(24px,var(--dsh-frame-overlay-top,24px)) 24px}
.cg-mask{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;backdrop-filter:var(--dsw-mask-blur)}
.cg-mask::after{content:"";position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1)}
/* 尺寸按视口算（和 SettingsRoot 一样用 100vw/100vh 的 calc），不用 100%：弹层容器的高度在这个页面里不是定值，百分比会退化成"随内容" */
.cg-panel{position:relative;z-index:1;box-sizing:border-box;display:grid;grid-template-columns:200px minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;grid-template-areas:"title header" "nav options" "footer footer";width:min(900px,calc(100vw - 48px));height:min(800px,calc(100vh - 2 * max(24px,var(--dsh-frame-overlay-top,24px))));max-width:100%;max-height:100%;overflow:hidden;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.cg-panel:focus{outline:none}
.cg-inline .cg-panel{width:100%;height:min(720px,74vh);box-shadow:none;border:0.5px solid var(--dsw-alias-border-l1)}
.cg-titlebar{grid-area:title;padding:22px 12px 8px 24px;font-size:16px;line-height:24px;font-weight:500}
.cg-header{grid-area:header;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;height:54px;padding:20px 14px 8px 10px;box-sizing:border-box}
.cg-summary{flex:1;min-width:0;padding-top:3px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cg-nav{grid-area:nav;display:flex;flex-direction:column;gap:4px;min-height:0;padding:0 12px 12px;overflow-y:auto}
.cg-navCell{display:flex;align-items:center;gap:8px;height:40px;padding:9px 16px 9px 12px;box-sizing:border-box;border:0;border-radius:var(--dsw-radius-md);background:transparent;cursor:pointer;font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);text-align:left}
@media(hover:hover){.cg-navCell:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.cg-navCell[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active)}
.cg-navCell:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.cg-navLabel{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cg-options{grid-area:options;min-width:0;min-height:0;padding:0 24px 24px;overflow-y:auto}
.cg-section{display:flex;flex-direction:column;gap:28px;width:100%;min-width:0;padding:8px 0 0}
.cg-h2{margin:0;font-size:18px;line-height:28px;font-weight:500}
.cg-meta{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.cg-group{display:flex;flex-direction:column;gap:10px;min-width:0}
.cg-groupHead{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:28px}
.cg-tabsBar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:7px;flex-wrap:wrap}
 .cg-h3{margin:0;font-size:13px;line-height:22px;font-weight:500}
.cg-card{min-width:0;padding:0 16px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.cg-card>:last-child{border-bottom:0}
.cg-cardFlush{padding:8px 16px}
/* 行：开关行 / 字段行（settings-form） */
.cg-rowSwitch{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:16px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.cg-rowTitle{font-size:14px;line-height:20px}
.cg-rowDesc{margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.cg-field{display:flex;flex-direction:column;gap:6px;padding:12px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.cg-head{display:flex;align-items:center;gap:4px}
.cg-label{flex:1;min-width:0;font-size:13px;line-height:1.5;font-weight:500}
.cg-helpBtn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:none;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.cg-helpBtn[aria-expanded=true]{background:var(--dsw-alias-bg-layer-4);color:var(--dsw-alias-label-secondary)}
@media(hover:hover){.cg-helpBtn:hover{background:var(--dsw-alias-bg-layer-4);color:var(--dsw-alias-label-secondary)}}
.cg-helpBtn:focus-visible,.cg-iconBtn:focus-visible,.cg-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.cg-help{padding-top:10px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.cg-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.cg-invalid{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary)}
.cg-input,.cg-area,.cg-select{box-sizing:border-box;width:100%;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.cg-input,.cg-select{height:34px;padding:0 12px}
.cg-area{padding:8px 12px;resize:vertical;min-height:68px}
.cg-input:focus-visible,.cg-area:focus-visible,.cg-select:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.cg-input[aria-invalid=true],.cg-area[aria-invalid=true]{border-color:var(--dsw-alias-state-error-primary)}
.cg-two{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}@media(max-width:520px){.cg-two{grid-template-columns:1fr}}
.cg-checks{display:flex;flex-wrap:wrap;gap:8px 16px}
.cg-checks label{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer}
.cg-checks input{margin:0;accent-color:var(--dsw-alias-brand-primary)}
/* 开关（primitives/Switch） */
.cg-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.cg-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary)}
.cg-switch:disabled{cursor:default;opacity:.5}
.cg-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.cg-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:transform 120ms ease}
.cg-switch[aria-checked=true] .cg-thumb{background:var(--dsw-alias-label-primary-foreground);transform:translateX(16px)}
/* 分段控件（primitives/SegmentedControl） */
.cg-seg{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover)}
.cg-segInd{position:absolute;top:4px;left:4px;width:calc((100% - 8px - 2px * (var(--n) - 1)) / var(--n));height:calc(100% - 8px);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);transform:translateX(calc(var(--i) * (100% + 2px)));transition:transform 160ms ease;pointer-events:none}
.cg-segTab{box-sizing:border-box;position:relative;z-index:1;height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer}
.cg-segTab[aria-checked=true]{color:var(--dsw-alias-label-primary)}
@media(hover:hover){.cg-segTab:hover:not(:disabled){color:var(--dsw-alias-label-primary)}}
.cg-segTab:disabled{cursor:default;opacity:.4}
.cg-segTab:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
/* 标签（primitives/Tag） */
.cg-tag{display:inline-flex;align-items:center;border-radius:999px;padding:1px 8px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap}
.cg-tag[data-tone=neutral]{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}
.cg-tag[data-tone=quiet]{color:var(--dsw-alias-label-tertiary)}
.cg-tag[data-tone=warning]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary)}
/* 按钮（primitives/Button） */
.cg-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);cursor:pointer;font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent;white-space:nowrap}
.cg-btn:disabled{cursor:not-allowed;opacity:.4}
.cg-btn.cg-sm{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}
.cg-btn.cg-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.cg-btn.cg-outline{box-shadow:inset 0 0 0 var(--dsh-hairline-width,0.5px) var(--dsw-button-outline-color,var(--dsw-alias-border-l3))}
@media(hover:hover){.cg-btn.cg-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}.cg-btn.cg-ghost:hover:not(:disabled),.cg-btn.cg-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
    .cg-iconBtn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary)}
    .cg-iconBtn:disabled{cursor:not-allowed;opacity:.4}
    @media(hover:hover){.cg-iconBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
    .cg-iconBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
    .cg-iconBtn svg,.cg-helpBtn svg{width:16px;height:16px}.cg-helpBtn svg{width:12px;height:12px}
    /* 任务/回合约定行：编号 / 开关 / 类型 / 单行内容 / 操作；详情按需展开 */
    .cg-check{border-bottom:0.5px solid var(--dsw-alias-border-l2)}
    .cg-check:last-child{border-bottom:0}
    .cg-checkMain{display:grid;grid-template-columns:24px 36px auto minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0;padding:10px 0}
    .cg-checkNumber{font-family:var(--cg-mono);font-size:12px;color:var(--dsw-alias-label-tertiary);text-align:right}
    .cg-checkInstruction{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0;border:0;background:none;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);cursor:pointer;text-align:left}
    .cg-checkInstruction:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:4px}
    .cg-checkOff .cg-checkNumber,.cg-checkOff .cg-checkInstruction{color:var(--dsw-alias-label-tertiary)}
    .cg-checkEnd{display:inline-flex;align-items:center}
    .cg-checkDetail{padding:0 0 12px 76px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
    .cg-checkDetail p{margin:4px 0 0}
/* 门禁列表：紧凑行 + 筛选 + 展开详情 */
.cg-search{display:flex;align-items:center;gap:6px;height:35px;padding:0 2px 3px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary)}
.cg-search svg{flex:none;width:14px;height:14px}
.cg-search input{flex:1;width:0;min-width:0;border:none;outline:none;background:transparent;margin:0;padding:0;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.cg-search input::placeholder{color:var(--dsw-alias-label-tertiary)}
.cg-gate{display:grid;grid-template-columns:36px auto minmax(0,1fr) auto;align-items:center;gap:12px;padding:10px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.cg-gate:last-child{border-bottom:0}
.cg-gateOff .cg-gateId,.cg-gateOff .cg-gateReason{color:var(--dsw-alias-label-tertiary)}
.cg-gateId{font-family:var(--cg-mono);font-size:12.5px;line-height:18px;white-space:nowrap}
.cg-gateReason{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0;border:0;background:none;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);cursor:pointer;text-align:left}
.cg-gateReason:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:4px}
.cg-gateEnd{display:inline-flex;align-items:center;gap:4px}
.cg-detail{grid-column:2 / -1;display:flex;flex-direction:column;gap:6px;padding:0 0 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.cg-detail p{margin:0}
.cg-code{font-family:var(--cg-mono);font-size:12px;background:var(--dsw-alias-bg-layer-3);padding:1px 6px;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);word-break:break-all}
.cg-empty{padding:14px 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.cg-formActions{display:flex;justify-content:flex-end;gap:8px;padding:14px 0 16px}
.cg-version{margin-left:8px;font-size:12px;font-weight:400;color:var(--dsw-alias-label-tertiary)}
/* pstack 页面：安装/更新进度条 */
.cg-pstackStatusLine{margin:2px 0 0;font-size:14px;line-height:20px;font-weight:500}
.cg-pstackUpdateNote{color:var(--dsw-alias-state-business-primary);font-weight:500}
.cg-pstackActions{display:flex;flex-wrap:wrap;gap:8px;padding:10px 0 2px}
.cg-pstackJob{padding:10px 0 2px}
.cg-pstackJobMsg{font-size:12px;line-height:18px;margin-bottom:6px;color:var(--dsw-alias-label-secondary)}
.cg-progress{height:8px;border-radius:999px;background:var(--dsw-alias-border-l);overflow:hidden}
.cg-progressBar{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:width .2s ease}
/* 底部保存栏 */
.cg-footer{grid-area:footer;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 24px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.cg-status{flex:1;min-width:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.cg-status[data-tone=ok]{color:var(--dsw-alias-state-success-primary)}
.cg-status[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.cg-status[data-tone=warn]{color:var(--dsw-alias-state-warn-primary)}
.cg-actions{display:inline-flex;gap:8px}
.cg-notice{margin:0 0 12px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.cg-diag{font-family:var(--cg-mono);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-tertiary)}
.cg-diag summary{cursor:pointer;color:var(--dsw-alias-label-secondary)}
/* 状态栏药丸（ui-chat StatsPills 的 pill） */
.cg-dock{display:inline-flex;align-items:center;min-width:0;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}
.cg-dock-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;cursor:pointer}
.cg-dock-pill:hover,.cg-dock-pill[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.cg-dock-pill:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.cg-dock-pill svg{width:14px;height:14px;flex:none}.cg-dock-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
/* 窄窗口：面板铺满，导航变横向条（SettingsRoot 的 <768 规则） */
@media(max-width:767px){.cg-overlay{padding:0}.cg-panel{grid-template-columns:minmax(0,1fr) auto;grid-template-rows:auto auto minmax(0,1fr) auto;grid-template-areas:"title header" "nav nav" "options options" "footer footer";width:100vw;max-width:none;height:100vh;border-radius:0}.cg-titlebar{padding:22px 0 0 16px}.cg-header{height:auto;padding:20px 16px 0 10px}.cg-nav{flex-direction:row;padding:12px 16px 14px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}.cg-nav::-webkit-scrollbar{display:none}.cg-navCell{flex:0 0 auto;justify-content:center;padding:0 14px}.cg-navLabel{flex:none}.cg-options{padding:0 16px 24px}.cg-footer{padding:12px 16px}}
`

    const dictionaries = {
      zh: {
        title: 'Canal Gates',
        summary: '{tool} 条工具门禁 · {eof} 条回合末门禁 · 回合门禁{gate}',
        loading: '正在读取配置…', unavailable: '当前环境没有可用的配置入口。',
        crashed: '编辑器出错了（状态栏入口不受影响）。错误原文：', retry: '重试',
        unavailableHelp: 'DSH 的设置表单只投影 volatile 配置字段；也可以在 profile 的 cordis.patch.yml 写 id: canal-gates 的配置。',
        readOnly: '当前配置只读（被更高优先级的层覆盖）。',
        pending: '有未保存的修改', idle: '没有未保存的修改', saving: '保存中…', saved: '已保存并生效。', saveFailed: '保存失败，请重试。', conflict: '配置在别处被改过，草稿已放弃，请基于最新值重改。', noCatalog: '预设目录尚未加载：刷新页面即可。', presetPendingInstall: '保存后会把该预设安装到本项目并启用。', builtinTag: 'pstack 预设',
        save: '保存', discard: '放弃修改', cancel: '取消', confirm: '确定', close: '关闭', on: '开', off: '关', edit: '编辑', del: '删除',
        navGeneral: '通用', navPstack: 'pstack', navTurn: '回合门禁', navTasks: '续步任务', navChecks: '回合约定', navTool: '工具门禁', navEof: '回合末门禁',
        metaPstack: 'pstack 能力库：是否已安装、检查更新、安装与更新（带进度条）。安装/更新只在你点按钮时进行，不会静默下载。',
        groupPstackVersion: 'pstack 安装与更新',
        pstackStatusTitle: '当前状态',
        pstackInstalledAt: '已安装 v{version}',
        pstackNotInstalled: '未安装 pstack',
        pstackStatusUnavailable: '未读取到状态',
        pstackLatestLabel: '上游最新版本',
        pstackCheckedLabel: '上次检查更新',
        pstackNeverChecked: '还没有检查过更新',
        pstackHasUpdate: '发现新版本 v{version}',
        pstackUpToDate: '已是最新版本',
        pstackCheckFailed: '检查更新失败：{error}',
        pstackCheckAgainNote: '每 24 小时自动检查一次是否有新版本（只检查，不自动下载）。有更新时这里才会出现「更新到 vX」按钮；下载、安装都由你点按钮触发。',
        pstackInstallNote: '未安装 pstack：点「安装 pstack」把插件内置的 pstack 模板装到本项目（.agents/skills/pstack）。安装前不会下载任何东西。',
        pstackBtnCheck: '检查更新', pstackBtnChecking: '检查中…', pstackBtnInstall: '安装 pstack', pstackBtnUpdate: '更新到 v{version}',
        pstackStarting: '正在开始…', pstackJobProgress: '进度', pstackJobDone: '完成', pstackJobFailed: '失败',
        pstackUnavailable: '当前入口没有项目通道：请用输入框下方状态栏最右的门禁面板，或者用 /gates pstack check 查看。',
        pstackUpdatedToast: '已完成：{message}',
        metaGeneral: '门禁总开关、预设门禁（pstack）、自定义约束与运行选项。保存即对所有会话生效。',
        metaTurn: '改了代码却没有验证命令，回合不结束。',
        metaTasks: '回合门禁触发续步时，按顺序发给模型的任务。每行可开关、看详情、编辑或删除；最后一条不可删除。',
        metaChecks: '回合开始前给 AI 的必做清单：先监测/遵守再改代码，回合结束逐项验收，未完成不许结束。',
        metaTool: '每次工具调用执行前判定，命中即拒绝或转审批。pstack 预设门禁 {preset} 条 · 自定义门禁 {custom} 条',
        metaEof: '回合结束前在仓库里跑只读命令，本轮新增输出即不许停（不变式）。pstack 预设门禁 {preset} 条 · 自定义门禁 {custom} 条',
        groupMaster: '门禁总开关', masterEnabled: '启用门禁', masterEnabledDesc: '总开关：关掉后本项目所有门禁都不生效（工具门禁 / 回合末门禁 / 回合门禁 / 回合约定），系统提示也不再注入规则与约束。', masterEnabledHelp: '这是整个项目的门禁总开关；单条门禁的开关仍在各自的列表里。关闭后不会拦截工具调用、不会续步，也不会把规则与 pstack 约束注入系统提示。',
        groupPreset: '预设门禁（pstack）', presetLabel: '预设门禁', presetCanal: 'Canal 预设', presetUse: '使用预设', presetNone: '不用预设',
        presetHelp: '这里的「预设门禁」只指 pstack 通用 skill 库派生的约定（5 条工具规则 + 3 条回合末不变式 + pstack 的回合门禁默认值）：通用的第三方约定，装了 pstack 才有；不想用可以切到「不用预设」。你自己写的规则 / 不变式，以及项目 .gate/presets 里带的规则，都在「自定义门禁」里。',
        presetPstackHint: '「使用预设」= 生效 pstack 预设门禁；「不用预设」= 只有自定义门禁生效。没装 pstack 时预设门禁为空，去「pstack」页点「安装 pstack」。',
        summaryOff: '门禁总开关已关闭：所有门禁停用',
        navUpdate: '更新', metaUpdate: '查看 Canal Gates 的当前版本，检查是否有新版本，并更新本插件。',
        groupPluginUpdate: 'Canal Gates 更新',
        pluginCurrentLabel: '当前版本', pluginLatestLabel: '最新版本',
        pluginCheckedAt: '上次检查：{when}', pluginHasUpdate: '发现新版本 v{version}', pluginUpToDate: '已是最新版本', pluginCheckFailed: '检查更新失败：{error}',
        pluginBtnCheck: '检查更新', pluginBtnUpdate: '更新到 v{version}',
        pluginUpdateHint: '更新会从 GitHub（github.com/mycalf/canal-gates）下载新版本并覆盖插件文件（保留 .git / .gate / node_modules / .agents）。更新完成后，请在 Plugins 里重新启用 Canal Gates（或重启 DSH）让新版本生效。',
        pluginRepoLabel: 'GitHub 仓库', pluginVersionUnavailable: '未读取到版本信息',
        presetNoneTabHint: '当前没有 pstack 预设门禁：这里只列 pstack 通用 skill 库派生的约定（装了 pstack 才有）。项目自带的预设（如有）与你自己写的规则/不变式都在「自定义门禁」。',
        projectFileNote: '本项目配置：{file}（只对本项目生效；保存即写入此文件并立即生效）', projectUnavailable: '读不到当前项目的门禁配置', projectUnavailableHelp: '会话目录：{cwd}。门禁配置在项目根目录 .gate/config.json，由 Host 读写；错误：{error}',
        constraintsLabel: '自定义约束', constraintsHint: '每行一条，自动注入系统提示。',
        constraintsHelp: '门禁开启时，这些约束和 pstack 约束全文、门禁清单一并提供给模型；没有单独的开关。',
        groupCaps: '给模型的 pstack 能力', capsLabel: 'pstack 能力注入', capsHint: '每个提示词到来时按内容匹配，把对应的 pstack 能力全文注入系统提示。',
        capsHelpIntro: 'pstack 上游 60 项能力（architect、attack-the-premise、prove-it-works…）。所有项目都有这个能力，与有没有预设无关；装了 pstack（.agents/skills/pstack）就能用。自动模式：必用原则每条提示词都注入全文；下表命中就追加；其余只注入一行索引，模型需要时自己 read。映射见 pstack-rules.mjs 的 PSTACK。',
        capsAlways: '必用原则（每次全文）', capsRules: '按提示词追加', capsAuto: '自动', capsIndex: '仅索引', capsOff: '关闭',
        capsIndexNote: '只注入全部能力的一行索引；必用原则见 pstack 约束。', capsOffNote: '不注入任何 pstack 能力（pstack 约束入口文件仍注入）。',
        groupRuntime: '运行选项', protectGates: '门禁自保护', protectGatesDesc: '防止 agent 改静音文件或关闭门禁。', protectGatesHelp: '开启时拦截 agent 用工具改写门禁静音状态文件、整覆盖 profile cordis.patch.yml、或通过配置新增 disableRules / preset: none 的行为（含常见 bash 写入）。你在输入框输入 /gates 或在这里保存不受限制。', failOpen: '门禁自身异常时放行', failOpenDesc: '门禁出错时不拦截工具调用。', failOpenHelp: '关掉后门禁异常会直接报错：宁可中断，也不放过。',
        log: '审计日志', logDesc: '每条判定写一行到 ~/.dsh/canal-gates.log（超过 256KB 轮转）。',
        tgEnabled: '启用', tgEnabledDesc: '改了代码没验证，就不让回合结束。',
        tgModifyTools: '哪些工具算改动', tgModifyToolsHint: '逗号分隔；留空沿用预设工具。',
        tgVerify: '验证命令', tgVerifyHint: 'JS 正则；bash 命令命中即算验证过。', tgVerifyHelp: '默认只认真实 go run：编译、go vet 都不算验收。',
        tgModifyPath: '改动路径', tgModifyPathHint: 'JS 正则；留空 = 任何路径的改动都算。', tgModifyPathHelp: '默认只认 .go / .go.mod / .sql：只改文档不要求验证。',
        tgMax: '每回合最多续步', tgMaxHint: '防止死循环。',
        addTask: '新增续步任务', editTask: '编辑续步任务', taskKindTag: '续步任务', dOrder: '执行顺序',
        fTaskInstruction: '任务内容', fTaskInstructionHint: '续步时按顺序发给模型的要求；只有开启开关的任务会发送。', errTaskContent: '任务内容必填',
        fTaskEnabledDesc: '停用的任务保留在列表里，续步时不发送。',
        groupTasks: '任务清单', groupTurnChecks: '约定清单', addTurnCheck: '新增回合约定', editTurnCheck: '编辑回合约定',
        checkKindTool: '工具前置', checkKindCommand: '命令验收', checkKindInstruction: '回复约定', fCheckKind: '约定类型',
        fCheckInstruction: '约定内容', fCheckInstructionHint: '给模型看的约定：要做什么、做到什么程度。',
        fBeforeEdit: '改代码前必须完成', fBeforeEditHint: '开启后，未先成功完成会禁止改代码；关闭则回合内完成即可。',
        fCheckPattern: 'stdout 通过正则', fCheckPatternHint: '留空 = stdout 非空即通过。',
        fEvidence: '回复履约证据（正则）', fEvidenceHint: '留空 = 只注入提示，不机械拦截；填写后本轮回复必须匹配。',
        errInstruction: '约定内容必填', errCheckMatcher: '至少选择一个工具或填写命令 / 路径 / 参数匹配条件',
        groupPresetGates: '预设门禁（pstack）', groupCustomGates: '自定义门禁', addTool: '新增工具门禁', addEof: '新增回合末门禁', editTool: '编辑工具门禁', editEof: '编辑回合末门禁',
        search: '筛选 id 或说明', none: '还没有。', disabledTag: '已停用', deny: '拒绝', ask: '转审批', warn: '只提醒', warnNote: '只记录 + 下一轮提示，不拦：用于灰度观察新规则，观察够了改成「拒绝」收紧。', absolute: '绝对', baseline: '增量',
        dTools: '工具', dCwd: '会话目录', dCommand: '命令', dPath: '路径', dArgs: '参数', dAdded: '新增代码', dRequires: '前置', dScopeTurn: '本轮内', dScopeAgent: '整个会话', dRun: '命令', dCompare: '比较', dWhen: '仅当改动路径命中', dOnlyIf: '仅当本轮执行过', dAny: '任意工具',
        fId: 'id', fIdHint: '2–64 位小写字母、数字、连字符，唯一。', fAction: '动作', fReason: '触发时给模型看的原因与修法', fTools: '作用的工具', fToolsHint: '不勾 = 任意工具。',
        fCwd: '生效目录', fCwdHint: '留空 = 全部目录。', fCwdHelp: '配置对所有会话共享；这里限定这条门禁在哪些工作目录生效。选「仅当前目录」会自动读取当前会话的真实目录，不用手写正则。',
        scopeAll: '全部目录', scopeCurrent: '仅当前目录', scopeCustom: '指定目录',
        scopeAllHint: '在所有会话工作目录生效。',
        scopeCurrentHint: '自动取当前会话目录：{cwd}（已按完整路径精确匹配保存，目录名里的正则符号已转义）。',
        scopeCustomHint: '自定义路径或正则，例如 ^/Users/me/project$。会话目录由插件自动匹配，只需填你想限定的目录。',
        fCommand: 'bash 命令（正则）', fCommandHelp: '匹配 bash 的 command 文本。',
        fPath: '路径（正则）', fPathHelp: '匹配 file_path / path，以及 apply_patch 里的文件行。',
        fAdded: '新增代码行（正则）', fAddedHelp: '只看本次改动新增的代码行（不含注释），上下文里的旧写法不误伤。',
        fArgs: '整段参数 JSON（正则）', fArgsHelp: '匹配整段参数的 JSON 文本，兜底用。',
        fReq: '前置条件', fReqHelp: '必须先成功发生过匹配的调用，否则触发。', fReqTools: '前置工具（逗号分隔）', fReqCommand: '前置命令（正则）', fReqPath: '前置路径（正则）', fReqArgs: '前置参数（正则）', fReqScope: '前置条件范围', scopeTurn: '本轮内', scopeAgent: '整个会话',
        fRun: '只读 shell 命令', fRunHelp: '在会话工作目录执行；有输出 = 违反，输出首行进提醒。', fCompare: '比较方式', compareBaseline: '只算本轮新增的输出', compareAbsolute: '有任何输出就算',
        fWhenHint: 'JS 正则；留空 = 本轮有任何改动就检查。', fOnlyIfHint: 'JS 正则；留空 = 不要求先执行特定命令。',
        errId: 'id 需为 2–64 位小写字母/数字/连字符，且不能与现有条目重复', errReason: '原因必填', errMatcher: '至少给一个匹配条件（工具 / 目录 / 命令 / 路径 / 参数 / 新增代码），否则会拦所有调用', errRegex: '正则非法', errRun: '命令必填', askNote: '转审批在审批策略为"从不询问"时等同拒绝。',
        dockTitle: '打开 Canal Gates 配置', dockSummary: '门禁 {n} 条 · {gate}', dockUnavailable: '门禁 · 配置不可用',
      },
      en: {
        title: 'Canal Gates',
        summary: '{tool} tool gates · {eof} end-of-turn gates · turn gate {gate}',
        loading: 'Loading settings…', unavailable: 'Settings are unavailable in this profile.',
        crashed: 'The editor crashed (the composer entry is unaffected). Error:', retry: 'Retry',
        unavailableHelp: 'DSH settings forms only project volatile fields; you can also edit the canal-gates entry in the profile cordis.patch.yml.',
        readOnly: 'These settings are read-only (overridden by a higher layer).',
        pending: 'Unsaved changes', idle: 'No unsaved changes', saving: 'Saving…', saved: 'Saved and applied.', saveFailed: 'Could not save. Try again.', conflict: 'Settings changed elsewhere; the draft was discarded. Edit again from the latest values.', noCatalog: 'Preset catalog not loaded yet: refresh the page.', presetPendingInstall: 'Save to install this preset into this project and enable it.', builtinTag: 'pstack preset',
        save: 'Save', discard: 'Discard', cancel: 'Cancel', confirm: 'Done', close: 'Close', on: 'on', off: 'off', edit: 'Edit', del: 'Delete',
        navGeneral: 'General', navPstack: 'pstack', navTurn: 'Turn gate', navTasks: 'Continuation tasks', navChecks: 'Turn checks', navTool: 'Tool gates', navEof: 'End-of-turn gates',
        metaPstack: 'pstack capability library: install state, update check, install/update with a progress bar. Install and update only happen when you click a button — never downloaded silently.',
        groupPstackVersion: 'pstack install & update',
        pstackStatusTitle: 'Current status',
        pstackInstalledAt: 'Installed v{version}',
        pstackNotInstalled: 'pstack is not installed',
        pstackStatusUnavailable: 'No status yet',
        pstackLatestLabel: 'Latest upstream version',
        pstackCheckedLabel: 'Last update check',
        pstackNeverChecked: 'No update check yet',
        pstackHasUpdate: 'New version available: v{version}',
        pstackUpToDate: 'You are on the latest version',
        pstackCheckFailed: 'Update check failed: {error}',
        pstackCheckAgainNote: 'Updates are checked once every 24 hours (check only — no automatic download). The "Update to vX" button appears here only when a newer version exists; download and install start only when you click it.',
        pstackInstallNote: 'pstack is not installed: click "Install pstack" to copy the bundled template into this project (.agents/skills/pstack). Nothing is downloaded before you click.',
        pstackBtnCheck: 'Check for updates', pstackBtnChecking: 'Checking…', pstackBtnInstall: 'Install pstack', pstackBtnUpdate: 'Update to v{version}',
        pstackStarting: 'Starting…', pstackJobProgress: 'Progress', pstackJobDone: 'Done', pstackJobFailed: 'Failed',
        pstackUnavailable: 'This entry has no project channel: use the gate panel at the bottom-right of the composer, or /gates pstack check.',
        pstackUpdatedToast: 'Done: {message}',
        metaGeneral: 'Master switch, pstack preset gates, custom constraints and runtime options. Saving applies to every session immediately.',
        metaTurn: 'A turn that changed code without a verification command does not end.',
        metaTasks: 'Tasks sent in order to the model whenever the turn gate steers. Toggle, inspect, edit, or delete each row; the last task cannot be deleted.',
        metaChecks: 'Pre-turn checklist for the model: monitor and follow constraints before editing, then pass every check before the turn can end.',
        metaTool: 'Evaluated before every tool call; a hit is denied or sent to approval. pstack preset gates {preset} · custom gates {custom}',
        metaEof: 'Read-only commands run in the repository before the turn ends; new output this turn blocks it (invariants). pstack preset gates {preset} · custom gates {custom}',
        groupMaster: 'Master gate switch', masterEnabled: 'Enable gates', masterEnabledDesc: 'Master switch: when off, every gate in this project (tool gates / end-of-turn gates / turn gate / turn checks) is disabled and no rules or constraints are injected.', masterEnabledHelp: 'Project-wide master switch; individual gates keep their own switches in their lists. When off, no tool call is blocked, nothing steers, and no rules or pstack constraints are injected.',
        groupPreset: 'Preset gates (pstack)', presetLabel: 'Preset gates', presetCanal: 'Canal preset', presetUse: 'Use preset', presetNone: 'No preset',
        presetHelp: '"Preset gates" means only conventions derived from the general pstack skill library (5 tool rules + 3 end-of-turn invariants + pstack turn-gate defaults): universal third-party conventions that require pstack; switch to "No preset" to turn them off. Rules/invariants you write yourself and those bundled in the project\'s .gate/presets are all under "Custom gates".',
        presetPstackHint: '"Use preset" enables the pstack preset gates; "No preset" leaves only custom gates. If pstack is not installed the preset gates are empty: go to the pstack page and click "Install pstack".',
        summaryOff: 'Master gate switch is off: all gates disabled',
        navUpdate: 'Update', metaUpdate: 'Current Canal Gates version, check for updates, and update the plugin.',
        groupPluginUpdate: 'Canal Gates update',
        pluginCurrentLabel: 'Current version', pluginLatestLabel: 'Latest version',
        pluginCheckedAt: 'Last checked: {when}', pluginHasUpdate: 'New version available: v{version}', pluginUpToDate: 'You are on the latest version', pluginCheckFailed: 'Update check failed: {error}',
        pluginBtnCheck: 'Check for updates', pluginBtnUpdate: 'Update to v{version}',
        pluginUpdateHint: 'Updating downloads the new version from GitHub (github.com/mycalf/canal-gates) and overwrites the plugin files (keeps .git / .gate / node_modules / .agents). After updating, re-enable Canal Gates in Plugins (or restart DSH) to apply it.',
        pluginRepoLabel: 'GitHub repository', pluginVersionUnavailable: 'Version information unavailable',
        presetNoneTabHint: 'No pstack preset gates right now: this tab lists only conventions derived from the general pstack skill library (they require pstack to be installed). Project-bundled presets (if any) and rules/invariants you wrote yourself live under "Custom gates".',
        projectFileNote: 'This project\x27s config: {file} (applies to this project only; saving writes this file and takes effect immediately)', projectUnavailable: 'Cannot read this project\x27s gate config', projectUnavailableHelp: 'Session directory: {cwd}. Gate config lives in .gate/config.json at the project root and is read/written by the Host. Error: {error}',
        constraintsLabel: 'Custom constraints', constraintsHint: 'One per line, injected into the system prompt.',
        constraintsHelp: 'While gates are on, these constraints are provided to the model together with the full pstack constraints and the gate list; there is no separate switch.',
        groupCaps: 'pstack capabilities for the model', capsLabel: 'pstack capability injection', capsHint: 'Each prompt is matched by content and the matching pstack capabilities are injected in full.',
        capsHelpIntro: '60 upstream pstack capabilities (architect, attack-the-premise, prove-it-works…). Every project has this capability, preset or not; it works whenever pstack (.agents/skills/pstack) is installed. Auto: the mandatory principles are injected in full for every prompt; a row below adds its capabilities when matched; everything else is a one-line index the model reads on demand. The mapping lives in pstack-rules.mjs (PSTACK).',
        capsAlways: 'Mandatory principles (full text every time)', capsRules: 'Added when the prompt matches', capsAuto: 'Auto', capsIndex: 'Index only', capsOff: 'Off',
        capsIndexNote: 'Injects only the one-line index of every capability; the mandatory principles stay in the pstack constraints.', capsOffNote: 'Injects no pstack capability (the pstack constraints entry file is still injected).',
        groupRuntime: 'Runtime', protectGates: 'Self-protection', protectGatesDesc: 'Stop agents from silencing or disabling gates.', protectGatesHelp: 'Blocks agent tool calls that overwrite the mute state file, replace profile cordis.patch.yml wholesale, or add disableRules / preset: none via config (including common bash writes). Your /gates commands and panel saves are unaffected.', failOpen: 'Allow calls when the gate itself fails', failOpenDesc: 'A gate error does not block the tool call.', failOpenHelp: 'When off, a gate error raises instead: fail closed rather than let a call through.',
        log: 'Audit log', logDesc: 'One line per decision in ~/.dsh/canal-gates.log (rotates past 256KB).',
        tgEnabled: 'Enabled', tgEnabledDesc: 'Keep the turn open after unverified code changes.',
        tgModifyTools: 'Tools that count as changes', tgModifyToolsHint: 'Comma-separated; empty inherits the preset tools.',
        tgVerify: 'Verification command', tgVerifyHint: 'JS regex; a matching bash command counts as verification.', tgVerifyHelp: 'By default only a real go run is accepted: compiling or go vet is not acceptance.',
        tgModifyPath: 'Changed paths', tgModifyPathHint: 'JS regex; empty = every path counts.', tgModifyPathHelp: 'By default only .go / .go.mod / .sql count: docs-only changes need no verification.',
        tgMax: 'Max steers per turn', tgMaxHint: 'Guards against loops.',
        addTask: 'Add task', editTask: 'Edit task', taskKindTag: 'Task', dOrder: 'Order',
        fTaskInstruction: 'Task instruction', fTaskInstructionHint: 'Sent to the model in order on steer; only enabled tasks are sent.', errTaskContent: 'Task instruction is required',
        fTaskEnabledDesc: 'Disabled tasks stay in the list but are not sent.',
        groupTasks: 'Task list', groupTurnChecks: 'Checklist', addTurnCheck: 'Add turn check', editTurnCheck: 'Edit turn check',
        checkKindTool: 'Tool prerequisite', checkKindCommand: 'Command check', checkKindInstruction: 'Reply instruction', fCheckKind: 'Check type',
        fCheckInstruction: 'Instruction', fCheckInstructionHint: 'Tell the model what to do and what completion means.',
        fBeforeEdit: 'Required before editing code', fBeforeEditHint: 'On: block code edits until this succeeds. Off: it may complete any time this turn.',
        fCheckPattern: 'Stdout pass regex', fCheckPatternHint: 'Empty = any non-empty stdout passes.',
        fEvidence: 'Reply evidence (regex)', fEvidenceHint: 'Empty = inject the instruction without mechanical blocking; otherwise this turn\'s reply must match.',
        errInstruction: 'Instruction is required', errCheckMatcher: 'Select a tool or add a command, path, or args matcher',
        groupPresetGates: 'Preset gates (pstack)', groupCustomGates: 'Custom gates', addTool: 'Add tool gate', addEof: 'Add end-of-turn gate', editTool: 'Edit tool gate', editEof: 'Edit end-of-turn gate',
        search: 'Filter by id or reason', none: 'None yet.', disabledTag: 'disabled', deny: 'deny', ask: 'ask', warn: 'warn', warnNote: 'Record and remind next turn, but do not block. Use it to observe a new rule before tightening it to deny.', absolute: 'absolute', baseline: 'new lines',
        dTools: 'Tools', dCwd: 'Session cwd', dCommand: 'Command', dPath: 'Path', dArgs: 'Args', dAdded: 'Added code', dRequires: 'Requires', dScopeTurn: 'this turn', dScopeAgent: 'whole session', dRun: 'Command', dCompare: 'Compare', dWhen: 'Only when changed paths match', dOnlyIf: 'Only when this turn ran', dAny: 'any tool',
        fId: 'id', fIdHint: '2–64 lowercase letters, digits, or hyphens; unique.', fAction: 'Action', fReason: 'Reason shown to the model', fTools: 'Tools', fToolsHint: 'None checked = any tool.',
        fCwd: 'Scope directory', fCwdHint: 'Empty = all directories.', fCwdHelp: 'Config is shared across sessions; this limits which working directories the gate applies to. "Current directory only" fills the live session cwd automatically — no regex needed.',
        scopeAll: 'All directories', scopeCurrent: 'Current directory', scopeCustom: 'Custom path',
        scopeAllHint: 'Applies in every session working directory.',
        scopeCurrentHint: 'Auto-read from the current session: {cwd} (saved as an exact escaped path match).',
        scopeCustomHint: 'Custom path or regex, e.g. ^/Users/me/project$. Session cwd is matched automatically; only specify the directory to restrict to.',
        fCommand: 'bash command (regex)', fCommandHelp: 'Matches the bash command text.',
        fPath: 'Path (regex)', fPathHelp: 'Matches file_path / path and the file lines inside apply_patch.',
        fAdded: 'Added code lines (regex)', fAddedHelp: 'Only lines this change adds (comments excluded); older occurrences in context do not count.',
        fArgs: 'Whole args JSON (regex)', fArgsHelp: 'Matches the JSON text of the whole argument object; the fallback.',
        fReq: 'Precondition', fReqHelp: 'A matching call must have succeeded first; otherwise the gate fires.', fReqTools: 'Required tools (comma-separated)', fReqCommand: 'Required command (regex)', fReqPath: 'Required path (regex)', fReqArgs: 'Required args (regex)', fReqScope: 'Precondition scope', scopeTurn: 'This turn', scopeAgent: 'Whole session',
        fRun: 'Read-only shell command', fRunHelp: 'Runs in the session cwd; any output = violation, its first line goes into the reminder.', fCompare: 'Comparison', compareBaseline: 'Only new output lines this turn', compareAbsolute: 'Any output counts',
        fWhenHint: 'JS regex; empty = check after any change this turn.', fOnlyIfHint: 'JS regex; empty = no required prior command.',
        errId: 'Use 2–64 lowercase letters, digits, or hyphens; the id must be unique', errReason: 'Reason is required', errMatcher: 'Add at least one matcher (tool, cwd, command, path, args, or added code); otherwise every call would be denied', errRegex: 'Invalid regex', errRun: 'Command is required', askNote: 'With the approval policy set to never, ask is equivalent to deny.',
        dockTitle: 'Open Canal Gates settings', dockSummary: 'Gates {n} · {gate}', dockUnavailable: 'Gates · settings unavailable',
      },
    }

    /** 诊断：配置镜像当前提供哪些命名空间（ns — writable/revision） */
    const servedNamespaces = (forms) => {
      try {
        const view = forms?.describe?.()?.getSnapshot?.()?.view
        if (!view) return ''
        return `writable=${view.writable}\n` + (view.namespaces ?? []).map((n) => `${n.ns}  rev=${n.revision}`).join('\n')
      } catch (e) { return `读取镜像失败：${e?.message ?? e}` }
    }

    // ── 原子控件（照 primitives 抄结构）──
    const Icon = (d, size = 16) => h('svg', { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d }))
    const ICON_CLOSE = 'M4.28 3.22a.75.75 0 0 0-1.06 1.06L6.94 8l-3.72 3.72a.75.75 0 1 0 1.06 1.06L8 9.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L9.06 8l3.72-3.72a.75.75 0 0 0-1.06-1.06L8 6.94 4.28 3.22Z'
    const ICON_INFO = 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm0 5.25a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0V7.5A.75.75 0 0 1 8 6.75Zm0-2.25a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z'
    const ICON_SEARCH = 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10Zm4.9-.1 2.6 2.6a.5.5 0 0 1-.7.7l-2.6-2.6a.5.5 0 0 1 .7-.7ZM7 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z'
    const ICON_PLUS = 'M8 2.5a.5.5 0 0 1 .5.5v4.5H13a.5.5 0 0 1 0 1H8.5V13a.5.5 0 0 1-1 0V8.5H3a.5.5 0 0 1 0-1h4.5V3a.5.5 0 0 1 .5-.5Z'
    const ICON_SHIELD = 'M8 1.5 13 3.1v3.8c0 3-2 5.5-5 6.8-3-1.3-5-3.8-5-6.8V3.1L8 1.5Zm0 1.7-3.5 1v2.7c0 2.1 1.3 3.8 3.5 4.9 2.2-1.1 3.5-2.8 3.5-4.9V4.2L8 3.2Z'

    const Btn = ({ variant = 'ghost', sm = false, ...props }, ...kids) => h('button', {
      type: 'button', className: `cg-btn cg-${variant}${sm ? ' cg-sm' : ''}`, ...props,
    }, ...kids)
    const IconBtn = ({ label, ...props }, ...kids) => h('button', { type: 'button', className: 'cg-iconBtn', 'aria-label': label, ...props }, ...kids)
    const Switch = ({ checked, onChange, label, disabled = false }) => h('button', {
      type: 'button', role: 'switch', className: 'cg-switch', 'aria-checked': checked ? 'true' : 'false', 'aria-label': label, disabled,
      onClick: () => { onChange(!checked) },
    }, h('span', { className: 'cg-thumb' }))
    const Seg = ({ value, options, onChange, label }) => {
      const i = Math.max(0, options.findIndex(([k]) => k === value))
      return h('div', { className: 'cg-seg', role: 'group', 'aria-label': label, style: { '--n': options.length, '--i': i } },
        h('span', { className: 'cg-segInd', 'aria-hidden': 'true' }),
        options.map(([k, text]) => h('button', { key: k, type: 'button', role: 'radio', className: 'cg-segTab', 'aria-checked': k === value ? 'true' : 'false', onClick: () => onChange(k) }, text)))
    }
    const Tag = ({ tone = 'neutral', children }) => h('span', { className: 'cg-tag', 'data-tone': tone }, children)
    const Input = (props) => h('input', { className: 'cg-input', ...props })
    const Area = (props) => h('textarea', { className: 'cg-area', ...props })

    /** 字段行：标签 + ⓘ（点开才显示长说明）+ 控件 + 一行 hint（settings-form/fields） */
    /**
     * ⓘ 的展开状态只住在这里，而且 FieldRow / SwitchRow 一律用 h(HelpToggle, …) 渲染它：
     * FieldRow / SwitchRow 本身被当普通函数调用（FieldRow({...})），它们的调用方是 Panel 的渲染函数——
     * 谁在普通函数体里调 useState，那个 hook 就算进 Panel；预设开关让一行出现/消失，hook 数就变了 → React #300
     * "Rendered fewer hooks than expected"（2026-12-22 线上：点「不用预设」编辑器崩）。
     */
    const HelpToggle = ({ label, help, render }) => {
      const [open, setOpen] = useState(false)
      const button = help ? h('button', { type: 'button', className: 'cg-helpBtn', 'aria-label': label, 'aria-expanded': open ? 'true' : 'false', onClick: () => { setOpen(!open) } }, Icon(ICON_INFO, 12)) : null
      const region = help && open ? h('div', { className: 'cg-help', role: 'region', 'aria-label': label }, help) : null
      return render(button, region)
    }
    /** 字段行：标签 + ⓘ（点开才显示长说明）+ 控件 + 一行 hint（settings-form/fields）。不含 hook，可当普通函数调用。 */
    const FieldRow = ({ label, help, hint, invalid, children }) => h(HelpToggle, { label, help, render: (button, region) => h('div', { className: 'cg-field' },
      h('div', { className: 'cg-head' }, h('span', { className: 'cg-label' }, label), button),
      children,
      invalid ? h('p', { className: 'cg-invalid', role: 'alert' }, invalid) : hint ? h('p', { className: 'cg-hint' }, hint) : null,
      region) })
    /** 开关行：左标题/说明，右开关（DeveloperToolsRow）。不含 hook。 */
    const SwitchRow = ({ title, desc, help, checked, onChange, disabled }) => h(HelpToggle, { label: title, help, render: (button, region) => h('div', { className: 'cg-rowSwitch' },
      h('div', { style: { minWidth: 0 } },
        h('div', { className: 'cg-rowTitle' }, title),
        desc ? h('div', { className: 'cg-rowDesc' }, desc) : null,
        region),
      h('span', { className: 'cg-head', style: { flex: 'none' } }, button, Switch({ checked, onChange, label: title, disabled }))) })
    const Group = ({ title, action, children }) => h('section', { className: 'cg-group' },
      h('div', { className: 'cg-groupHead' }, h('h3', { className: 'cg-h3' }, title), action),
      children)
    const SectionHead = ({ title, meta }) => h('div', null, h('h2', { className: 'cg-h2' }, title), meta ? h('p', { className: 'cg-meta' }, meta) : null)

    const hasReq = (r) => Boolean(r) && typeof r === 'object' && (arr(r.tools).length > 0 || ['commandPattern', 'pathPattern', 'argsPattern'].some((k) => typeof r[k] === 'string' && r[k] !== ''))
    /** 门禁详情：条件逐项 [标签, 值]，正则/命令用等宽代码样式 */
    const describe = (item, kind, t) => {
      const out = []
      if (kind === 'rule') {
        out.push([t('dTools'), arr(item.tools).length ? esc(item.tools.join('、')) : t('dAny')])
        if (item.cwdPattern) out.push([t('dCwd'), esc(item.cwdPattern)])
        if (item.commandPattern) out.push([t('dCommand'), esc(item.commandPattern)])
        if (item.pathPattern) out.push([t('dPath'), esc(item.pathPattern)])
        if (item.addedPattern) out.push([t('dAdded'), esc(item.addedPattern)])
        if (item.argsPattern) out.push([t('dArgs'), esc(item.argsPattern)])
        if (hasReq(item.requires)) {
          const r = item.requires
          out.push([t('dRequires'), [arr(r.tools).length ? esc(r.tools.join('、')) : '', r.commandPattern ? esc(r.commandPattern) : '', r.pathPattern ? esc(r.pathPattern) : '', r.argsPattern ? esc(r.argsPattern) : ''].filter(Boolean).join('，') + `（${t(item.requiresScope === 'agent' ? 'dScopeAgent' : 'dScopeTurn')}）`])
        }
      } else {
        out.push([t('dRun'), esc(item.run)])
        out.push([t('dCompare'), t(item.compare === 'absolute' ? 'absolute' : 'baseline')])
        if (item.when) out.push([t('dWhen'), esc(item.when)])
        if (item.onlyIfCommand) out.push([t('dOnlyIf'), esc(item.onlyIfCommand)])
        if (item.cwdPattern) out.push([t('dCwd'), esc(item.cwdPattern)])
      }
      return out
    }
    /** 紧凑门禁行：开关 · id · 一行原因（点开看详情）· 标签（· 自定义条目的编辑/删除） */
    const GateRow = ({ t, item, kind, off, onToggle, onEdit, onDelete }) => {
      const [open, setOpen] = useState(false)
      const details = describe(item, kind, t)
      return h('div', { className: off ? 'cg-gate cg-gateOff' : 'cg-gate', 'data-cg-id': item.id },
        onToggle ? Switch({ checked: !off, onChange: onToggle, label: item.id }) : h('span', { 'aria-hidden': 'true' }),
        h('span', { className: 'cg-gateId' }, item.id),
        h('button', { type: 'button', className: 'cg-gateReason', 'aria-expanded': open ? 'true' : 'false', title: open ? undefined : item.reason, onClick: () => { setOpen(!open) } },
          off ? `${t('disabledTag')} · ` : '', item.reason),
        h('span', { className: 'cg-gateEnd' },
          item.source === 'pstack' ? Tag({ tone: 'quiet', children: t('builtinTag') }) : null,
          kind === 'rule' ? Tag({ tone: item.action === 'ask' ? 'warning' : item.action === 'warn' ? 'info' : 'neutral', children: t(item.action === 'ask' || item.action === 'warn' ? item.action : 'deny') })
            : Tag({ tone: 'quiet', children: t(item.compare === 'absolute' ? 'absolute' : 'baseline') }),
          onEdit ? Btn({ variant: 'ghost', sm: true, onClick: onEdit }, t('edit')) : null,
          onDelete ? Btn({ variant: 'ghost', sm: true, onClick: onDelete }, t('del')) : null),
        open ? h('div', { className: 'cg-detail' }, h('p', null, item.reason), details.map(([k, v]) => h('p', { key: k }, `${k}：`, h('span', { className: 'cg-code' }, v)))) : null)
    }
    /** 门禁列表组：超过 6 条时给筛选框 */
    const GateList = ({ t, items, kind, filter, setFilter, off, onToggle, onEdit, onDelete }) => {
      const q = filter.trim().toLowerCase()
      const shown = q ? items.filter((it) => it.id.toLowerCase().includes(q) || String(it.reason ?? '').toLowerCase().includes(q)) : items
      const rowOf = (it) => Object.fromEntries([['off', off], ['onToggle', onToggle], ['onEdit', onEdit], ['onDelete', onDelete]]
        .filter(([, f]) => typeof f === 'function').map(([k, f]) => [k, f(it)]))
      return h('div', { className: 'cg-card cg-cardFlush' },
        items.length > 6 ? h('label', { className: 'cg-search' }, Icon(ICON_SEARCH, 14), h('input', { type: 'search', value: filter, placeholder: t('search'), onChange: (e) => setFilter(e.target.value) })) : null,
        shown.length ? shown.map((it) => h(GateRow, { key: it.id, t, item: it, kind, ...rowOf(it) })) : h('div', { className: 'cg-empty' }, t('none')))
    }
    /** 回合约定的详情只列当前 kind 的字段；未知字段仍随表单原样保留。 */
    const describeTurnCheck = (item, t) => {
      const out = [[t('fId'), esc(item.id)]]
      if (item.cwdPattern) out.push([t('dCwd'), esc(item.cwdPattern)])
      if (item.kind === 'tool') {
        if (arr(item.tools).length) out.push([t('dTools'), esc(item.tools.join('、'))])
        for (const [key, label] of [['commandPattern', 'dCommand'], ['pathPattern', 'dPath'], ['argsPattern', 'dArgs']]) if (item[key]) out.push([t(label), esc(item[key])])
        out.push([t('fBeforeEdit'), t(item.beforeEdit !== false ? 'on' : 'off')])
      } else if (item.kind === 'command') {
        out.push([t('dRun'), esc(item.run)])
        if (item.pattern) out.push([t('fCheckPattern'), esc(item.pattern)])
      } else if (item.evidencePattern) out.push([t('fEvidence'), esc(item.evidencePattern)])
      return out
    }
    const CheckRow = ({ t, item, index, onToggle, onEdit, onDelete }) => {
      const [open, setOpen] = useState(false)
      const off = item.enabled === false
      const kindLabel = item.kind === 'tool' ? 'checkKindTool' : item.kind === 'command' ? 'checkKindCommand' : 'checkKindInstruction'
      return h('div', { className: off ? 'cg-check cg-checkOff' : 'cg-check', 'data-cg-check-id': item.id },
        h('div', { className: 'cg-checkMain' },
          h('span', { className: 'cg-checkNumber', 'aria-hidden': 'true' }, `${index + 1}.`),
          Switch({ checked: !off, onChange: onToggle, label: item.id }),
          Tag({ tone: 'quiet', children: t(kindLabel) }),
          h('button', { type: 'button', className: 'cg-checkInstruction', 'aria-expanded': open ? 'true' : 'false', title: open ? undefined : item.instruction, onClick: () => { setOpen(!open) } },
            off ? `${t('disabledTag')} · ` : '', item.instruction),
          h('span', { className: 'cg-checkEnd' }, Btn({ variant: 'ghost', sm: true, onClick: onEdit }, t('edit')), Btn({ variant: 'ghost', sm: true, onClick: onDelete }, t('del')))),
        open ? h('div', { className: 'cg-checkDetail' }, h('p', null, item.instruction), describeTurnCheck(item, t).map(([k, v]) => h('p', { key: k }, `${k}：`, h('span', { className: 'cg-code' }, v)))) : null)
    }

    /** 续步任务行：与回合约定行同一结构（编号 · 开关 · 标签 · 内容可展开 · 编辑/删除），用 h(TaskRow, ...) 渲染 */
    const TaskRow = ({ t, item, index, onToggle, onEdit, onDelete, canDelete }) => {
      const [open, setOpen] = useState(false)
      const off = item.enabled === false
      return h('div', { className: off ? 'cg-check cg-checkOff' : 'cg-check', 'data-cg-task-id': item.id },
        h('div', { className: 'cg-checkMain' },
          h('span', { className: 'cg-checkNumber', 'aria-hidden': 'true' }, `${index + 1}.`),
          Switch({ checked: !off, onChange: onToggle, label: item.id }),
          Tag({ tone: 'quiet', children: t('taskKindTag') }),
          h('button', { type: 'button', className: 'cg-checkInstruction', 'aria-expanded': open ? 'true' : 'false', title: open ? undefined : item.instruction, onClick: () => { setOpen(!open) } },
            off ? `${t('disabledTag')} · ` : '', item.instruction),
          h('span', { className: 'cg-checkEnd' },
            Btn({ variant: 'ghost', sm: true, onClick: onEdit }, t('edit')),
            Btn({ variant: 'ghost', sm: true, disabled: !canDelete, onClick: onDelete }, t('del')))),
        open ? h('div', { className: 'cg-checkDetail' },
          h('p', null, item.instruction),
          h('p', null, `${t('fId')}：`, h('span', { className: 'cg-code' }, item.id)),
          h('p', null, `${t('dOrder')}：`, h('span', { className: 'cg-code' }, `${index + 1}`)),
          h('p', null, `${t('tgEnabled')}：`, h('span', { className: 'cg-code' }, t(off ? 'off' : 'on')))) : null)
    }

    /** 续步任务新增/编辑表单：id（唯一）+ 任务内容 + 启用开关 + 取消/确定，用 h(TaskForm, ...) 渲染 */
    const TaskForm = ({ t, initial, ids, suggestedId, onDone, onCancel }) => {
      const [v, setV] = useState({ enabled: true, ...initial })
      const id = (v.id ?? suggestedId ?? '').trim()
      const err = {
        id: !validId(id) || ids.includes(id) ? t('errId') : undefined,
        instruction: !(v.instruction ?? '').trim() ? t('errTaskContent') : undefined,
      }
      const valid = !Object.values(err).some(Boolean)
      const submit = () => {
        if (!valid) return
        onDone({ ...v, id, instruction: v.instruction.trim(), enabled: v.enabled !== false })
      }
      return h('div', { className: 'cg-card cg-formCard' },
        FieldRow({ label: t('fId'), hint: t('fIdHint'), invalid: err.id, children: Input({ value: v.id ?? suggestedId ?? '', 'aria-invalid': err.id ? 'true' : undefined, onChange: (e) => setV((o) => ({ ...o, id: e.target.value })) }) }),
        FieldRow({ label: t('fTaskInstruction'), hint: t('fTaskInstructionHint'), invalid: err.instruction, children: Area({ rows: 3, value: v.instruction ?? '', 'aria-invalid': err.instruction ? 'true' : undefined, onChange: (e) => setV((o) => ({ ...o, instruction: e.target.value })) }) }),
        SwitchRow({ title: t('tgEnabled'), desc: t('fTaskEnabledDesc'), checked: v.enabled !== false, onChange: (value) => setV((o) => ({ ...o, enabled: value })) }),
        h('div', { className: 'cg-formActions' },
          Btn({ variant: 'ghost', onClick: onCancel }, t('cancel')),
          Btn({ variant: 'primary', disabled: !valid, onClick: submit }, t('confirm'))))
    }

    /**
     * 生效目录选择：全部目录 / 仅当前目录（自动从当前会话 workingDirectory 填入精确路径）/ 指定目录。
     * 必须用 h(CwdScopeField, ...) 渲染（内部有 customOpen 的 useState）。
     */
    const CwdScopeField = ({ t, value, onChange, sessionCwd, invalid }) => {
      const currentRe = sessionCwd ? `^${escRe(sessionCwd)}$` : ''
      const [customOpen, setCustomOpen] = useState(false)
      const mode = customOpen ? 'custom' : !value ? 'all' : currentRe && value === currentRe ? 'current' : 'custom'
      const options = sessionCwd
        ? [['all', t('scopeAll')], ['current', t('scopeCurrent')], ['custom', t('scopeCustom')]]
        : [['all', t('scopeAll')], ['custom', t('scopeCustom')]]
      const hint = invalid || (mode === 'current' ? t('scopeCurrentHint', { cwd: sessionCwd }) : mode === 'custom' ? t('scopeCustomHint') : t('scopeAllHint'))
      return FieldRow({ label: t('fCwd'), help: t('fCwdHelp'), invalid: invalid ? t('errRegex') : undefined, children: h('div', { className: 'cg-cwdScope' },
        Seg({ value: mode, label: t('fCwd'), options, onChange: (m) => {
          if (m === 'all') { setCustomOpen(false); onChange('') }
          else if (m === 'current' && currentRe) { setCustomOpen(false); onChange(currentRe) }
          else setCustomOpen(true)
        } }),
        mode !== 'all' ? h('div', { style: { marginTop: 8 } }, Input({ value: value ?? '', readOnly: mode === 'current', 'aria-label': t('fCwd'), placeholder: '^/Users/me/project$', onChange: (e) => onChange(e.target.value) })) : null,
        h('p', { className: invalid ? 'cg-invalid' : 'cg-hint', style: { marginTop: 6 }, 'data-cg-cwd-hint': mode }, hint)) })
    }

    // ── 新增/编辑表单 ──
    const RuleForm = ({ t, initial, ids, onDone, onCancel, sessionCwd = '' }) => {
      const [v, setV] = useState({ action: 'deny', requiresScope: 'turn', ...initial })
      const set = (k, val) => setV((o) => ({ ...o, [k]: val }))
      const setReq = (k, val) => setV((o) => ({ ...o, requires: { ...(o.requires ?? {}), [k]: val } }))
      const id = (v.id ?? '').trim()
      const badRe = (k) => (v[k] ? !validRe(v[k]) : false)
      const badReq = (k) => (v.requires?.[k] ? !validRe(v.requires[k]) : false)
      const hasMatcher = arr(v.tools).length > 0 || ['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern', 'addedPattern'].some((k) => (v[k] ?? '').trim())
      const err = { id: !validId(id) || ids.includes(id) ? t('errId') : undefined, reason: !(v.reason ?? '').trim() ? t('errReason') : undefined, matcher: !hasMatcher ? t('errMatcher') : undefined }
      const valid = !err.id && !err.reason && !err.matcher && !['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern', 'addedPattern'].some(badRe) && !['commandPattern', 'pathPattern', 'argsPattern'].some(badReq)
      const submit = () => {
        if (!valid) return
        const out = { ...v, id, action: v.action, reason: v.reason.trim() }
        for (const k of ['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern', 'addedPattern']) {
          if ((v[k] ?? '').trim()) out[k] = v[k].trim()
          else delete out[k]
        }
        if (arr(v.tools).length) out.tools = v.tools
        else delete out.tools
        const rq = {}
        for (const k of ['commandPattern', 'pathPattern', 'argsPattern']) if ((v.requires?.[k] ?? '').trim()) rq[k] = v.requires[k].trim()
        if (arr(v.requires?.tools).length) rq.tools = v.requires.tools
        if (Object.keys(rq).length) { out.requires = rq; out.requiresScope = v.requiresScope }
        else { delete out.requires; delete out.requiresScope }
        onDone(out)
      }
      return h('div', { className: 'cg-card cg-formCard' },
        FieldRow({ label: t('fId'), hint: t('fIdHint'), invalid: err.id, children: Input({ value: v.id ?? '', 'aria-invalid': err.id ? 'true' : undefined, onChange: (e) => set('id', e.target.value) }) }),
        FieldRow({ label: t('fAction'), hint: v.action === 'ask' ? t('askNote') : v.action === 'warn' ? t('warnNote') : undefined, children: Seg({ value: v.action, label: t('fAction'), options: [['deny', t('deny')], ['ask', t('ask')], ['warn', t('warn')]], onChange: (a) => set('action', a) }) }),
        FieldRow({ label: t('fReason'), invalid: err.reason, children: Input({ value: v.reason ?? '', 'aria-invalid': err.reason ? 'true' : undefined, onChange: (e) => set('reason', e.target.value) }) }),
        FieldRow({ label: t('fTools'), hint: t('fToolsHint'), children: h('div', { className: 'cg-checks' }, TOOLS.map((tool) => h('label', { key: tool },
          h('input', { type: 'checkbox', checked: arr(v.tools).includes(tool), onChange: (e) => set('tools', e.target.checked ? [...arr(v.tools), tool] : arr(v.tools).filter((x) => x !== tool)) }), tool))) }),
        h('div', { className: 'cg-two' },
          FieldRow({ label: t('fCommand'), help: t('fCommandHelp'), invalid: badRe('commandPattern') ? t('errRegex') : undefined, children: Input({ value: v.commandPattern ?? '', onChange: (e) => set('commandPattern', e.target.value) }) }),
          FieldRow({ label: t('fPath'), help: t('fPathHelp'), invalid: badRe('pathPattern') ? t('errRegex') : undefined, children: Input({ value: v.pathPattern ?? '', onChange: (e) => set('pathPattern', e.target.value) }) })),
        h('div', { className: 'cg-two' },
          FieldRow({ label: t('fAdded'), help: t('fAddedHelp'), invalid: badRe('addedPattern') ? t('errRegex') : undefined, children: Input({ value: v.addedPattern ?? '', onChange: (e) => set('addedPattern', e.target.value) }) }),
          FieldRow({ label: t('fArgs'), help: t('fArgsHelp'), invalid: badRe('argsPattern') ? t('errRegex') : undefined, children: Input({ value: v.argsPattern ?? '', onChange: (e) => set('argsPattern', e.target.value) }) })),
        h(CwdScopeField, { t, sessionCwd, value: v.cwdPattern ?? '', onChange: (val) => set('cwdPattern', val), invalid: badRe('cwdPattern') ? t('errRegex') : '' }),
        h('div', { className: 'cg-field' },
          h('div', { className: 'cg-head' }, h('span', { className: 'cg-label' }, t('fReq')), h('span', { className: 'cg-hint' }, t('fReqHelp'))),
          h('div', { className: 'cg-two' },
            FieldRow({ label: t('fReqTools'), children: Input({ value: arr(v.requires?.tools).join(', '), onChange: (e) => setReq('tools', e.target.value.split(',').map((x) => x.trim()).filter(Boolean)) }) }),
            FieldRow({ label: t('fReqScope'), children: Seg({ value: v.requiresScope, label: t('fReqScope'), options: [['turn', t('scopeTurn')], ['agent', t('scopeAgent')]], onChange: (s) => set('requiresScope', s) }) }),
            FieldRow({ label: t('fReqCommand'), invalid: badReq('commandPattern') ? t('errRegex') : undefined, children: Input({ value: v.requires?.commandPattern ?? '', onChange: (e) => setReq('commandPattern', e.target.value) }) }),
            FieldRow({ label: t('fReqPath'), invalid: badReq('pathPattern') ? t('errRegex') : undefined, children: Input({ value: v.requires?.pathPattern ?? '', onChange: (e) => setReq('pathPattern', e.target.value) }) }),
            FieldRow({ label: t('fReqArgs'), invalid: badReq('argsPattern') ? t('errRegex') : undefined, children: Input({ value: v.requires?.argsPattern ?? '', onChange: (e) => setReq('argsPattern', e.target.value) }) }))),
        err.matcher ? h('p', { className: 'cg-notice', role: 'alert' }, err.matcher) : null,
        h('div', { className: 'cg-formActions' }, Btn({ variant: 'ghost', onClick: onCancel }, t('cancel')), Btn({ variant: 'primary', disabled: !valid, onClick: submit }, t('confirm'))))
    }
    const InvariantForm = ({ t, initial, ids, onDone, onCancel, sessionCwd = '' }) => {
      const [v, setV] = useState({ compare: 'baseline', ...initial })
      const set = (k, val) => setV((o) => ({ ...o, [k]: val }))
      const id = (v.id ?? '').trim()
      const err = {
        id: !validId(id) || ids.includes(id) ? t('errId') : undefined,
        run: !(v.run ?? '').trim() ? t('errRun') : undefined,
        reason: !(v.reason ?? '').trim() ? t('errReason') : undefined,
        cwd: v.cwdPattern && !validRe(v.cwdPattern) ? t('errRegex') : undefined,
        when: v.when && !validRe(v.when) ? t('errRegex') : undefined,
        onlyIf: v.onlyIfCommand && !validRe(v.onlyIfCommand) ? t('errRegex') : undefined,
      }
      const submit = () => {
        if (Object.values(err).some(Boolean)) return
        const out = { ...v, id, run: v.run.trim(), compare: v.compare, reason: v.reason.trim() }
        for (const k of ['cwdPattern', 'when', 'onlyIfCommand']) {
          if ((v[k] ?? '').trim()) out[k] = v[k].trim()
          else delete out[k]
        }
        onDone(out)
      }
      return h('div', { className: 'cg-card cg-formCard' },
        h('div', { className: 'cg-two' },
          FieldRow({ label: t('fId'), hint: t('fIdHint'), invalid: err.id, children: Input({ value: v.id ?? '', 'aria-invalid': err.id ? 'true' : undefined, onChange: (e) => set('id', e.target.value) }) }),
          FieldRow({ label: t('fCompare'), children: Seg({ value: v.compare, label: t('fCompare'), options: [['baseline', t('compareBaseline')], ['absolute', t('compareAbsolute')]], onChange: (c) => set('compare', c) }) })),
        FieldRow({ label: t('fRun'), help: t('fRunHelp'), invalid: err.run, children: Area({ rows: 2, value: v.run ?? '', 'aria-invalid': err.run ? 'true' : undefined, onChange: (e) => set('run', e.target.value) }) }),
        h(CwdScopeField, { t, sessionCwd, value: v.cwdPattern ?? '', onChange: (val) => set('cwdPattern', val), invalid: err.cwd || '' }),
        h('div', { className: 'cg-two' },
          FieldRow({ label: t('dWhen'), hint: t('fWhenHint'), invalid: err.when, children: Input({ value: v.when ?? '', 'aria-invalid': err.when ? 'true' : undefined, onChange: (e) => set('when', e.target.value) }) }),
          FieldRow({ label: t('dOnlyIf'), hint: t('fOnlyIfHint'), invalid: err.onlyIf, children: Input({ value: v.onlyIfCommand ?? '', 'aria-invalid': err.onlyIf ? 'true' : undefined, onChange: (e) => set('onlyIfCommand', e.target.value) }) })),
        FieldRow({ label: t('fReason'), invalid: err.reason, children: Input({ value: v.reason ?? '', 'aria-invalid': err.reason ? 'true' : undefined, onChange: (e) => set('reason', e.target.value) }) }),
        h('div', { className: 'cg-formActions' }, Btn({ variant: 'ghost', onClick: onCancel }, t('cancel')), Btn({ variant: 'primary', disabled: Object.values(err).some(Boolean), onClick: submit }, t('confirm'))))
    }
    const TurnCheckForm = ({ t, initial, ids, onDone, onCancel, sessionCwd = '' }) => {
      const [v, setV] = useState({ kind: 'instruction', enabled: true, beforeEdit: true, ...initial })
      const set = (k, val) => setV((o) => ({ ...o, [k]: val }))
      const id = (v.id ?? '').trim()
      const regexKeys = v.kind === 'tool' ? ['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern']
        : v.kind === 'command' ? ['cwdPattern', 'pattern'] : ['cwdPattern', 'evidencePattern']
      const badRe = (k) => regexKeys.includes(k) && (v[k] ?? '').trim() !== '' && !validRe(v[k])
      const hasMatcher = arr(v.tools).length > 0 || ['commandPattern', 'pathPattern', 'argsPattern'].some((k) => (v[k] ?? '').trim() !== '')
      const err = {
        id: !validId(id) || ids.includes(id) ? t('errId') : undefined,
        instruction: !(v.instruction ?? '').trim() ? t('errInstruction') : undefined,
        matcher: v.kind === 'tool' && !hasMatcher ? t('errCheckMatcher') : undefined,
        run: v.kind === 'command' && !(v.run ?? '').trim() ? t('errRun') : undefined,
      }
      const valid = !Object.values(err).some(Boolean) && !regexKeys.some(badRe)
      const submit = () => {
        if (!valid) return
        const out = { ...v, id, kind: v.kind, instruction: v.instruction.trim(), enabled: v.enabled !== false }
        for (const k of ['cwdPattern', 'commandPattern', 'pathPattern', 'argsPattern', 'pattern', 'evidencePattern']) {
          if (regexKeys.includes(k) && (v[k] ?? '').trim()) out[k] = v[k].trim()
          else delete out[k]
        }
        delete out.tools; delete out.beforeEdit; delete out.run
        if (v.kind === 'tool') {
          if (arr(v.tools).length) out.tools = v.tools
          out.beforeEdit = v.beforeEdit !== false
        } else if (v.kind === 'command') out.run = v.run.trim()
        onDone(out)
      }
      return h('div', { className: 'cg-card cg-formCard' },
        h('div', { className: 'cg-two' },
          FieldRow({ label: t('fId'), hint: t('fIdHint'), invalid: err.id, children: Input({ value: v.id ?? '', 'aria-invalid': err.id ? 'true' : undefined, onChange: (e) => set('id', e.target.value) }) }),
          FieldRow({ label: t('fCheckKind'), children: Seg({ value: v.kind, label: t('fCheckKind'), options: [['tool', t('checkKindTool')], ['command', t('checkKindCommand')], ['instruction', t('checkKindInstruction')]], onChange: (kind) => set('kind', kind) }) })),
        FieldRow({ label: t('fCheckInstruction'), hint: t('fCheckInstructionHint'), invalid: err.instruction, children: Area({ rows: 2, value: v.instruction ?? '', 'aria-invalid': err.instruction ? 'true' : undefined, onChange: (e) => set('instruction', e.target.value) }) }),
        h(CwdScopeField, { t, sessionCwd, value: v.cwdPattern ?? '', onChange: (val) => set('cwdPattern', val), invalid: badRe('cwdPattern') ? t('errRegex') : '' }),
        v.kind === 'tool' ? h('div', null,
          FieldRow({ label: t('fTools'), hint: t('fToolsHint'), children: h('div', { className: 'cg-checks' }, TOOLS.map((tool) => h('label', { key: tool },
            h('input', { type: 'checkbox', checked: arr(v.tools).includes(tool), onChange: (e) => set('tools', e.target.checked ? [...arr(v.tools), tool] : arr(v.tools).filter((x) => x !== tool)) }), tool))) }),
          h('div', { className: 'cg-two' },
            FieldRow({ label: t('fCommand'), invalid: badRe('commandPattern') ? t('errRegex') : undefined, children: Input({ value: v.commandPattern ?? '', onChange: (e) => set('commandPattern', e.target.value) }) }),
            FieldRow({ label: t('fPath'), invalid: badRe('pathPattern') ? t('errRegex') : undefined, children: Input({ value: v.pathPattern ?? '', onChange: (e) => set('pathPattern', e.target.value) }) })),
          FieldRow({ label: t('fArgs'), invalid: badRe('argsPattern') ? t('errRegex') : undefined, children: Input({ value: v.argsPattern ?? '', onChange: (e) => set('argsPattern', e.target.value) }) }),
          SwitchRow({ title: t('fBeforeEdit'), desc: t('fBeforeEditHint'), checked: v.beforeEdit !== false, onChange: (value) => set('beforeEdit', value) })) : null,
        v.kind === 'command' ? h('div', null,
          FieldRow({ label: t('fRun'), help: t('fRunHelp'), invalid: err.run, children: Area({ rows: 2, value: v.run ?? '', 'aria-invalid': err.run ? 'true' : undefined, onChange: (e) => set('run', e.target.value) }) }),
          FieldRow({ label: t('fCheckPattern'), hint: t('fCheckPatternHint'), invalid: badRe('pattern') ? t('errRegex') : undefined, children: Input({ value: v.pattern ?? '', onChange: (e) => set('pattern', e.target.value) }) })) : null,
        v.kind === 'instruction' ? FieldRow({ label: t('fEvidence'), hint: t('fEvidenceHint'), invalid: badRe('evidencePattern') ? t('errRegex') : undefined, children: Input({ value: v.evidencePattern ?? '', onChange: (e) => set('evidencePattern', e.target.value) }) }) : null,
        err.matcher ? h('p', { className: 'cg-notice', role: 'alert' }, err.matcher) : null,
        h('div', { className: 'cg-formActions' }, Btn({ variant: 'ghost', onClick: onCancel }, t('cancel')), Btn({ variant: 'primary', disabled: !valid, onClick: submit }, t('confirm'))))
    }

    /** configForms 里本包的表单（槽位传入的 form 对 bundle 页可能是不可用占位，次选传入的） */
    const useGateForm = (formProp) => {
      const forms = useSyncExternalStore(formsStore.subscribe, formsStore.get, formsStore.get)
      const form = useMemo(() => {
        const candidates = []
        try { const f = forms?.get(PKG); if (f) candidates.push(f) } catch { /* 无 configForms */ }
        if (formProp) candidates.push(formProp)
        const ready = candidates.find((f) => { try { return f.getSnapshot()?.status === 'ready' } catch { return false } })
        return ready ?? candidates[0] ?? null
      }, [formProp, forms])
      const subscribe = useMemo(() => (form ? (cb) => form.subscribe(cb) : () => {}), [form])
      const get = useMemo(() => (form ? () => form.getSnapshot() : () => LOADING), [form])
      const saved = useSyncExternalStore(subscribe, get, get)
      return { forms, form, saved }
    }

    const NAV = [['general', 'navGeneral'], ['pstack', 'navPstack'], ['turn', 'navTurn'], ['tasks', 'navTasks'], ['checks', 'navChecks'], ['tool', 'navTool'], ['eof', 'navEof'], ['update', 'navUpdate']]

    /** 项目配置通道：面板经 DSH Web 服务器的 /__canal-gates/config 让 Host 读写 <项目>/.gate/config.json（浏览器不能直接写文件） */
    const GATE_ROUTE = '/__canal-gates/config'
    const gateApi = {
      read: async (cwd) => { const r = await fetch(`${GATE_ROUTE}?cwd=${encodeURIComponent(cwd ?? '')}`, { cache: 'no-store' }); return r.json() },
      write: async (cwd, config) => { const r = await fetch(GATE_ROUTE, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd, config }) }); return r.json() },
    }
    // 同一页面里状态栏药丸和弹层是两套独立的 useProjectConfig 状态；弹层保存后要通知药丸也重读，否则计数停在旧的
    //（2026-12-23 线上：新增 live-audit-echo 后弹层显示 6 条，关掉弹层药丸还写「门禁 8 条」）。
    let configVersion = 0
    const configVersionListeners = new Set()
    const subscribeConfigVersion = (cb) => { configVersionListeners.add(cb); return () => { configVersionListeners.delete(cb) } }
    const getConfigVersion = () => configVersion
    const bumpConfigVersion = () => { configVersion++; for (const cb of [...configVersionListeners]) cb() }
    /** 当前项目的门禁配置：{ status: 'loading'|'ready'|'unavailable', value, file, error, reload, save } */
    function useProjectConfig(sessionCwd) {
      const [snap, setSnap] = useState({ status: 'loading', value: null, file: '', error: '' })
      const cwd = sessionCwd || ''
      const version = useSyncExternalStore(subscribeConfigVersion, getConfigVersion, getConfigVersion)
      const reload = useMemo(() => () => {
        setSnap((s) => ({ ...s, status: 'loading', error: '' }))
        gateApi.read(cwd).then((r) => setSnap(r.ok
          ? { status: 'ready', value: normalize(r.config), file: r.file, error: '', catalog: r.catalog ?? null, catalogs: r.catalogs ?? null, pstackLayer: r.pstackLayer ?? null, pstackTable: r.pstackTable ?? null, pstack: r.pstack ?? null, version: r.version ?? null, repo: r.repo ?? null, plugin: r.plugin ?? null, available: r.available ?? [], availableWithSource: r.availableWithSource ?? [] }
          : { status: 'unavailable', value: null, file: '', error: r.error || '读取失败' }))
          .catch((e) => setSnap({ status: 'unavailable', value: null, file: '', error: String(e?.message ?? e) }))
      }, [cwd])
      useEffect(() => { if (cwd) reload(); else setSnap({ status: 'unavailable', value: null, file: '', error: 'no project' }) }, [reload, cwd, version])   // 无 cwd（bundle 页/自测）不请求
      const save = useMemo(() => async (config) => {
        const r = await gateApi.write(cwd, config)
        if (r.ok) { bumpConfigVersion(); return { ok: true, file: r.file } }   // 所有挂着这个项目的 useProjectConfig（药丸 + 弹层）一起重读
        return { ok: false, error: r.error || '保存失败' }
      }, [cwd, reload])
      return { ...snap, reload, save }
    }

    /** 编辑器：左侧导航 + 右侧滚动内容 + 底部保存栏。`onClose` 有值时是弹层；否则内嵌在 bundle 页。 */
    function Panel({ t, view, form: formProp, initialSection = 'general', initialGateTab = 'preset', onClose, inline = false, panelRef, sessionCwd = '' }) {
      // 数据源：槽位显式传了 form（bundle 页/自测）→ 走 configForms；否则走当前项目的 .gate/config.json（线上主路径）
      const formSource = useGateForm(formProp)
      const project = useProjectConfig(formProp ? '' : sessionCwd)
      const source = formProp
        ? { status: formSource.saved.status, value: formSource.saved.value, get ready() { return formSource.saved.status === 'ready' && formSource.saved.value && Number.isSafeInteger(formSource.saved.revision) }, save: async (cfg2) => {
            const ops = Object.keys(cfg2).filter((k) => !same(cfg2[k], normalize(formSource.saved.value)[k])).map((k) => ({ op: 'set', path: [k], value: cfg2[k] }))
            const ok = await formSource.form.mutate(ops, formSource.saved.revision)
            if (ok) return { ok: true }
            if (formSource.form.getSnapshot().revision !== formSource.saved.revision) return { ok: false, conflict: true }
            return { ok: false }
          } }
        : project
      const cfg = useMemo(() => normalize(source.value ?? {}), [source.value])
      const [draft, setDraft] = useState(null)       // null = 无未保存修改
      const [section, setSection] = useState(initialSection)
      const [editing, setEditing] = useState(null)   // { kind: 'rule' | 'inv' | 'check', index: -1 | n }
      const [feedback, setFeedback] = useState('')
      const [saving, setSaving] = useState(false)
      const [gateTabs, setGateTabs] = useState({ rule: initialGateTab, inv: initialGateTab })
      const [filters, setFilters] = useState({})   // 按 `${kind}:${tab}` 分开保存筛选词，切 Tab 互不串词
      const [pstackJob, setPstackJob] = useState(null)   // pstack 安装/更新/检查任务（Host 异步执行，轮询进度）
      const [pluginJob, setPluginJob] = useState(null)   // Canal Gates 自身检查更新/更新任务
      const d = draft ?? cfg
      const edit = (patch) => { setDraft({ ...d, ...patch }); setFeedback('') }
      const ready = formProp ? source.ready : source.status === 'ready'
      const writable = ready && (formProp ? formSource.saved.writable : Boolean(sessionCwd))
      const changed = draft !== null && !same(draft, cfg)
      // pstack 页面的任务进度：按钮触发的 Host 任务每 250ms 拉一次 percent/message；结束后重读面板状态（版本/是否有更新）
      useEffect(() => {
        if (!pstackJob || pstackJob.state !== 'running' || formProp || !sessionCwd) return undefined
        let stopped = false
        const poll = async () => {
          try {
            const r = await fetch(`/__canal-gates/pstack?cwd=${encodeURIComponent(sessionCwd)}&job=${encodeURIComponent(pstackJob.id)}`, { cache: 'no-store' }).then((x) => x.json())
            if (stopped || !r?.ok || !r.job) return
            setPstackJob(r.job)
            if (r.job.state !== 'running') { try { project.reload?.() } catch { /* ignore */ } }
          } catch { /* 网络抖动：下一拍再试 */ }
        }
        const timer = setInterval(poll, 250)
        return () => { stopped = true; clearInterval(timer) }
      }, [pstackJob?.id, pstackJob?.state])
      // 「更新」页面：Canal Gates 自身的检查/更新任务同样每 250ms 轮询一次进度，完成后重读状态（版本/是否有更新）
      useEffect(() => {
        if (!pluginJob || pluginJob.state !== 'running' || formProp || !sessionCwd) return undefined
        let stopped = false
        const poll = async () => {
          try {
            const r = await fetch(`/__canal-gates/plugin?job=${encodeURIComponent(pluginJob.id)}`, { cache: 'no-store' }).then((x) => x.json())
            if (stopped || !r?.ok || !r.job) return
            setPluginJob(r.job)
            if (r.job.state !== 'running') { try { project.reload?.() } catch { /* ignore */ } }
          } catch { /* 网络抖动：下一拍再试 */ }
        }
        const timer = setInterval(poll, 250)
        return () => { stopped = true; clearInterval(timer) }
      }, [pluginJob?.id, pluginJob?.state])
      /** 用户在 pstack 页面点按钮：POST 交给 Host 跑，返回的 job 由上面的 effect 轮询进度。 */
      const startPstackJob = async (action) => {
        if (formProp || !sessionCwd) return
        setPstackJob({ id: '', state: 'starting', percent: 0, message: t('pstackStarting') })
        try {
          const r = await fetch('/__canal-gates/pstack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: sessionCwd, action }) }).then((x) => x.json())
          if (r?.job) setPstackJob(r.job)
          else setPstackJob({ id: '', state: 'error', percent: 100, message: r?.error || 'failed' })
        } catch (e) { setPstackJob({ id: '', state: 'error', percent: 100, message: String(e?.message ?? e) }) }
      }
      /** 「更新」页面按钮：POST /__canal-gates/plugin 让 Host 检查或更新插件本身，返回的 job 由上面的 effect 轮询进度。 */
      const startPluginJob = async (action) => {
        if (formProp || !sessionCwd) return
        setPluginJob({ id: '', state: 'starting', percent: 0, message: t('pstackStarting') })
        try {
          const r = await fetch('/__canal-gates/plugin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }).then((x) => x.json())
          if (r?.job) setPluginJob(r.job)
          else setPluginJob({ id: '', state: 'error', percent: 100, message: r?.error || 'failed' })
        } catch (e) { setPluginJob({ id: '', state: 'error', percent: 100, message: String(e?.message ?? e) }) }
      }
      // 预设目录：线上从 Host 拿当前项目全部本地预设的目录（source.catalogs，切换草稿预设也能预览）；自测走 form prop 时用注入的 catalogs
      // 自测走 form prop 时没有 Host 的 pstackLayer；夹具经 __canalGatesCatalogs.__pstackLayer 注入同一份数据
      const pstackLayerRaw = formProp ? (catalogs.__pstackLayer ?? null) : (source.pstackLayer ?? null)
      // 「预设门禁」开关（d.pstack）关掉时，预览里 pstack 层的门禁立即消失（保存后 Host 也按 pstack:false 不派生）
      const pstackLayer = d.pstack === false ? null : pstackLayerRaw
      const savedPreset = formProp ? null : (source.value?.preset ?? 'none')
      const catalog = d.preset === 'none' ? null
        : formProp ? (catalogs[d.preset] ?? null)
        : (source.catalogs?.[d.preset] ?? (savedPreset === d.preset ? source.catalog : null))
      // 预设门禁只 = pstack 通用层；项目自带的预设与用户自己写的都在自定义门禁里。列表与计数用同一份 splitGates 结果
      const customRules = mergeLayer((catalog?.rules ?? []).map((r) => ({ ...r, source: 'preset' })), (d.rules ?? []).map((r) => ({ ...r, source: 'user' })))
      const customInvs = mergeLayer((catalog?.invariants ?? []).map((r) => ({ ...r, source: 'preset' })), (d.invariants ?? []).map((r) => ({ ...r, source: 'user' })))
      // 所有预设来源：本地已装的 + 别的项目里可安装的（选了它 → 保存时由 Host 复制进本项目并启用）
      const presetSources = formProp
        ? Object.keys(catalogs).map((id) => ({ id, from: 'this' }))
        : (source.availableWithSource ?? [...(source.available ?? []).map((id) => ({ id, from: 'this' }))])
      const availablePresets = [...new Set(presetSources.filter((x) => x.from === 'this').map((x) => x.id))]
      const elsewhere = presetSources.filter((x) => x.from !== 'this' && !availablePresets.includes(x.id))
      const remotePreset = d.preset === 'none' ? null : elsewhere.find((x) => x.id === d.preset)   // 选了别的项目的“可安装”预设：保存时由 Host 装进本项目再启用
      const counts = countsOf(d, catalog, pstackLayer)
      const capsTable = formProp ? (catalog?.pstack ?? null) : (source.pstackTable ?? catalog?.pstack ?? null)
      const summary = counts.enabled === false ? t('summaryOff') : t('summary', { tool: counts.tool, eof: counts.eof, gate: t(counts.gate ? 'on' : 'off') })

      const save = async () => {
        if (!ready || !writable || !draft) return
        setSaving(true); setFeedback('')
        try {
          const r = await source.save(draft)
          if (r.ok) { setDraft(null); setEditing(null); setFeedback('saved') }
          else if (r.conflict) { setDraft(null); setEditing(null); setFeedback('conflict') }
          else setFeedback('saveFailed')
        } catch { setFeedback('saveFailed') } finally { setSaving(false) }
      }
      const toggleDisable = (id) => edit({ disableRules: d.disableRules.includes(id) ? d.disableRules.filter((x) => x !== id) : [...d.disableRules, id] })
      const setCustomEnabled = (kind, id, enabled) => {
        const key = kind === 'rule' ? 'rules' : 'invariants'
        edit({ [key]: d[key].map((x) => x.id === id ? { ...x, enabled } : x) })
      }
      const takenIds = (kind) => {
        const key = kind === 'rule' ? 'rules' : 'invariants'
        return [...(pstackLayer?.[key] ?? []), ...(catalog?.[key] ?? []), ...(d[key] ?? [])].map((r) => r.id)
      }
      const upsert = (kind, item) => {
        const key = kind === 'rule' ? 'rules' : 'invariants'
        const i = editing?.index ?? -1
        edit({ [key]: i >= 0 ? d[key].map((x, idx) => (idx === i ? item : x)) : [...d[key], item] }); setEditing(null)
      }
      const remove = (kind, id) => edit({ [kind === 'rule' ? 'rules' : 'invariants']: d[kind === 'rule' ? 'rules' : 'invariants'].filter((x) => x.id !== id) })
      const setTurnCheckEnabled = (id, enabled) => edit({ turnChecks: d.turnChecks.map((x) => x.id === id ? { ...x, enabled } : x) })
      const upsertTurnCheck = (item) => {
        const index = editing?.index ?? -1
        edit({ turnChecks: index >= 0 ? d.turnChecks.map((x, i) => i === index ? item : x) : [...d.turnChecks, item] })
        setEditing(null)
      }
      const removeTurnCheck = (id) => edit({ turnChecks: d.turnChecks.filter((x) => x.id !== id) })
      const tg = { ...DEFAULT_TG, enabled: Boolean(catalog) || Boolean(pstackLayer?.turnGate) || Object.keys(d.turnGate ?? {}).length > 0, ...(catalog?.turnGate ?? {}), ...(d.turnGate ?? {}) }
      const tgSet = (patch) => edit({ turnGate: normalizeTurnGate({ ...d.turnGate, ...patch }) })
      // 续步任务列表：与回合约定/自定义门禁同一数据模型（id + instruction + enabled）
      const tgTasks = normalizeTasks(tg.tasks) ?? []
      const takenTaskIds = (exceptIndex = -1) => tgTasks.map((x) => x.id).filter((_, i) => i !== exceptIndex)
      const suggestTaskId = () => { let n = 1; while (tgTasks.some((x) => x.id === `task-${n}`)) n++; return `task-${n}` }
      const upsertTask = (item) => {
        const i = editing?.index ?? -1
        tgSet({ tasks: i >= 0 ? tgTasks.map((x, idx) => (idx === i ? item : x)) : [...tgTasks, item] })
        setEditing(null)
      }
      const setTaskEnabled = (id, enabled) => tgSet({ tasks: tgTasks.map((x) => (x.id === id ? { ...x, enabled } : x)) })
      const removeTask = (index) => {
        if (tgTasks.length <= 1) return
        tgSet({ tasks: tgTasks.filter((_, i) => i !== index) })
      }
      // pstack 能力注入的 ⓘ 说明：从预设目录生成"提示词 → 能力"表，不手抄
      const capsHelp = h('div', null,
        h('p', null, t('capsHelpIntro')),
        capsTable?.always?.length ? h('p', { style: { marginTop: 8 } }, h('strong', null, `${t('capsAlways')}：`), capsTable.always.join('、')) : null,
        capsTable?.rules?.length ? h('p', { style: { marginTop: 8 } }, h('strong', null, `${t('capsRules')}：`),
          h('ul', { style: { margin: '4px 0 0', paddingInlineStart: 18 } }, capsTable.rules.map((r) => h('li', { key: r.label }, `${r.label} → ${r.skills.join('、')}`)))) : null)

      if (view === 'summary') return h('span', { className: 'cg', 'data-canal-gates': '' }, summary)
      const problem = source.status === 'loading' ? 'loading' : source.status === 'unavailable' ? 'unavailable' : !ready ? 'loading' : !writable ? 'readOnly' : ''
      const statusKey = saving ? 'saving' : feedback || (changed ? 'pending' : 'idle')
      const tone = feedback === 'saved' ? 'ok' : feedback ? 'error' : changed ? 'warn' : undefined

      // 各导航区的内容
      const gateSection = (kind) => {
        const isRule = kind === 'rule'
        const key = isRule ? 'rules' : 'invariants'
        const presetItems = isRule ? (pstackLayer?.rules ?? []).map((r) => ({ ...r, source: 'pstack' })) : (pstackLayer?.invariants ?? []).map((r) => ({ ...r, source: 'pstack' }))
        const customItems = isRule ? customRules : customInvs
        // 项目预设里的条目停用靠 disableRules（预设本身是只读的，不能编辑/删除）；用户自己的条目可编辑/删除/启停
        const customOff = (it) => it.source === 'preset' ? (d.disableRules.includes(it.id) || it.enabled === false) : it.enabled === false
        const customToggle = (it) => () => it.source === 'preset' ? toggleDisable(it.id) : setCustomEnabled(kind, it.id, it.enabled === false)
        const customEdit = (it) => it.source === 'user' ? () => setEditing({ kind, index: (d[key] ?? []).findIndex((x) => x.id === it.id) }) : undefined
        const customDelete = (it) => it.source === 'user' ? () => remove(kind, it.id) : undefined
        if (editing?.kind === kind) {
          const Form = isRule ? RuleForm : InvariantForm
          const idx = editing.index
          return h('section', { className: 'cg-section' },
            SectionHead({ title: t(idx >= 0 ? (isRule ? 'editTool' : 'editEof') : (isRule ? 'addTool' : 'addEof')) }),
            // editing.index 指向用户自己的 d[key] 数组；自定义列表是「项目预设 + 用户」合并后的，不能拿合并下标去取
            h(Form, { key: 'form', t, sessionCwd, initial: idx >= 0 ? (d[key]?.[idx] ?? {}) : {}, ids: takenIds(kind).filter((x) => idx < 0 || x !== d[key]?.[idx]?.id), onDone: (item) => upsert(kind, item), onCancel: () => setEditing(null) }))
        }
        const tab = gateTabs[kind] || 'preset'
        const fKey = `${kind}:${tab}`
        const fVal = filters[fKey] || ''
        const setFVal = (v) => setFilters((o) => ({ ...o, [fKey]: v }))
        const tabsBar = h('div', { className: 'cg-tabsBar', 'data-cg-tabs': kind },
          Seg({ value: tab, label: t(isRule ? 'navTool' : 'navEof'), options: [['preset', `${t('groupPresetGates')} (${presetItems.length})`], ['custom', `${t('groupCustomGates')} (${customItems.length})`]], onChange: (next) => setGateTabs((o) => ({ ...o, [kind]: next })) }),
          tab === 'custom' ? Btn({ variant: 'outline', sm: true, onClick: () => setEditing({ kind, index: -1 }) }, Icon(ICON_PLUS, 14), t(isRule ? 'addTool' : 'addEof')) : null)
        const pending = d.preset !== 'none' && !catalog
        const pendingNode = pending ? h('p', { className: 'cg-notice' }, remotePreset ? t('presetPendingInstall') : t('noCatalog')) : null
        let listNode
        if (tab === 'preset') {
          // 预设门禁 Tab = 只有 pstack 通用 skill 库派生的约定（装了 pstack 才有）
          listNode = presetItems.length
            ? h(GateList, { t, kind, items: presetItems, filter: fVal, setFilter: setFVal, off: (it) => d.disableRules.includes(it.id) || it.enabled === false, onToggle: (it) => () => toggleDisable(it.id) })
            : h('div', { className: 'cg-card cg-cardFlush' }, h('div', { className: 'cg-empty', style: { padding: '12px 0' } }, t('presetNoneTabHint')))
        } else {
          listNode = pending ? null : customItems.length
            ? h(GateList, { t, kind, items: customItems, filter: fVal, setFilter: setFVal, off: customOff, onToggle: customToggle, onEdit: customEdit, onDelete: customDelete })
            : h('div', { className: 'cg-card cg-cardFlush' }, h('div', { className: 'cg-empty' }, t('none')))
        }
        return h('section', { className: 'cg-section' },
          SectionHead({ title: t(isRule ? 'navTool' : 'navEof'), meta: t(isRule ? 'metaTool' : 'metaEof', { preset: presetItems.length, custom: customItems.length }) }),
          tabsBar, pendingNode, listNode)
      }
      const card = (...rows) => h('div', { className: 'cg-card' }, ...rows)
      const capsHint = d.pstackMode === 'index' ? t('capsIndexNote') : d.pstackMode === 'off' ? t('capsOffNote') : t('capsHint')
      const capsSeg = Seg({ value: d.pstackMode, label: t('capsLabel'), options: [['auto', t('capsAuto')], ['index', t('capsIndex')], ['off', t('capsOff')]], onChange: (m) => edit({ pstackMode: m }) })
      const turnSection = () => h('section', { className: 'cg-section' },
        SectionHead({ title: t('navTurn'), meta: t('metaTurn') }),
        card(
          SwitchRow({ title: t('tgEnabled'), desc: t('tgEnabledDesc'), checked: tg.enabled, onChange: (v) => tgSet({ enabled: v }) }),
          FieldRow({ label: t('tgModifyTools'), hint: t('tgModifyToolsHint'), children: Input({ value: arr(tg.modifyTools).join(', '), onChange: (e) => tgSet({ modifyTools: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) }) }) }),
          FieldRow({ label: t('tgVerify'), hint: t('tgVerifyHint'), help: t('tgVerifyHelp'), children: Input({ value: tg.verifyPattern ?? '', onChange: (e) => tgSet({ verifyPattern: e.target.value }) }) }),
          FieldRow({ label: t('tgModifyPath'), hint: t('tgModifyPathHint'), help: t('tgModifyPathHelp'), children: Input({ value: tg.modifyPathPattern ?? '', onChange: (e) => tgSet({ modifyPathPattern: e.target.value }) }) }),
          FieldRow({ label: t('tgMax'), hint: t('tgMaxHint'), children: Input({ type: 'number', min: 0, max: 10, style: { width: 120 }, value: tg.maxSteersPerTurn ?? 2, onChange: (e) => tgSet({ maxSteersPerTurn: Number(e.target.value) }) }) }))
      )
      const tasksSection = () => {
        if (editing?.kind === 'task') {
          const index = editing.index
          return h('section', { className: 'cg-section' },
            SectionHead({ title: t(index >= 0 ? 'editTask' : 'addTask') }),
            h(TaskForm, { key: 'form', t, initial: index >= 0 ? tgTasks[index] : { enabled: true }, suggestedId: index >= 0 ? tgTasks[index]?.id : suggestTaskId(), ids: takenTaskIds(index >= 0 ? index : -1), onDone: upsertTask, onCancel: () => setEditing(null) }))
        }
        return h('section', { className: 'cg-section' },
          SectionHead({ title: t('navTasks'), meta: t('metaTasks') }),
          Group({ title: t('groupTasks'), action: Btn({ variant: 'outline', sm: true, onClick: () => setEditing({ kind: 'task', index: -1 }) }, Icon(ICON_PLUS, 14), t('addTask')), children: tgTasks.length
            ? h('div', { className: 'cg-card cg-cardFlush' }, tgTasks.map((item, index) => h(TaskRow, { key: item.id, t, item, index, canDelete: tgTasks.length > 1, onToggle: (enabled) => setTaskEnabled(item.id, enabled), onEdit: () => setEditing({ kind: 'task', index }), onDelete: () => removeTask(index) })))
            : h('div', { className: 'cg-card cg-cardFlush' }, h('div', { className: 'cg-empty' }, t('none'))) }))
      }
      const checksSection = () => {
        if (editing?.kind === 'check') {
          const index = editing.index
          return h('section', { className: 'cg-section' },
            SectionHead({ title: t(index >= 0 ? 'editTurnCheck' : 'addTurnCheck') }),
            h(TurnCheckForm, { key: 'form', t, sessionCwd, initial: index >= 0 ? d.turnChecks[index] : {}, ids: d.turnChecks.map((x) => x.id).filter((_, i) => i !== index), onDone: upsertTurnCheck, onCancel: () => setEditing(null) }))
        }
        return h('section', { className: 'cg-section' },
          SectionHead({ title: t('navChecks'), meta: t('metaChecks') }),
          Group({ title: t('groupTurnChecks'), action: Btn({ variant: 'outline', sm: true, onClick: () => setEditing({ kind: 'check', index: -1 }) }, Icon(ICON_PLUS, 14), t('addTurnCheck')), children: d.turnChecks.length
            ? h('div', { className: 'cg-card cg-cardFlush' }, d.turnChecks.map((item, index) => h(CheckRow, { key: item.id, t, item, index, onToggle: (enabled) => setTurnCheckEnabled(item.id, enabled), onEdit: () => setEditing({ kind: 'check', index }), onDelete: () => removeTurnCheck(item.id) })))
            : h('div', { className: 'cg-card cg-cardFlush' }, h('div', { className: 'cg-empty' }, t('none'))) }))
      }
      // ── pstack 独立页面：安装状态 / 检查更新 / 安装 / 更新按钮 + 进度条；另放原先在「通用」里的 pstack 能力注入分组 ──
      const pstackSection = () => {
        const ps = formProp ? null : (source.pstack ?? null)
        const job = pstackJob ?? (ps?.job && ps.job.state === 'running' ? ps.job : null)
        const running = job?.state === 'running' || job?.state === 'starting'
        const percent = Math.max(0, Math.min(100, Number(job?.percent) || 0))
        const checked = ps?.checkedAt ? new Date(ps.checkedAt).toLocaleString() : ''
        const statusLine = !ps ? t('pstackStatusUnavailable') : ps.installed ? t('pstackInstalledAt', { version: ps.version ?? '?' }) : t('pstackNotInstalled')
        const actions = h('div', { className: 'cg-pstackActions' },
          Btn({ variant: 'outline', sm: true, 'data-cg-pstack-action': 'check', disabled: running || !ps, onClick: () => { void startPstackJob('check') } }, t('pstackBtnCheck')),
          ps && !ps.installed ? Btn({ variant: 'primary', sm: true, 'data-cg-pstack-action': 'install', disabled: running, onClick: () => { void startPstackJob('install') } }, t('pstackBtnInstall')) : null,
          ps && ps.installed && ps.hasUpdate ? Btn({ variant: 'primary', sm: true, 'data-cg-pstack-action': 'update', disabled: running, onClick: () => { void startPstackJob('update') } }, t('pstackBtnUpdate', { version: ps.latest })) : null)
        const info = h('div', { className: 'cg-field', 'data-cg-pstack-status': '' },
          h('div', { className: 'cg-head' }, h('span', { className: 'cg-label' }, t('pstackStatusTitle'))),
          h('p', { className: 'cg-pstackStatusLine', 'data-cg-pstack-installed': ps ? (ps.installed ? 'true' : 'false') : 'unknown' }, statusLine),
          ps?.latest ? h('p', { className: 'cg-hint' }, `${t('pstackLatestLabel')}：v${ps.latest}`) : null,
          ps?.checkedAt ? h('p', { className: 'cg-hint' }, `${t('pstackCheckedLabel')}：${checked}`) : h('p', { className: 'cg-hint' }, t('pstackNeverChecked')),
          ps?.checkError ? h('p', { className: 'cg-invalid', role: 'alert' }, t('pstackCheckFailed', { error: ps.checkError })) : null,
          ps?.hasUpdate ? h('p', { className: 'cg-hint cg-pstackUpdateNote', 'data-cg-pstack-has-update': 'true' }, t('pstackHasUpdate', { version: ps.latest })) : (ps?.installed && ps?.latest ? h('p', { className: 'cg-hint' }, t('pstackUpToDate')) : null),
          actions,
          h('p', { className: 'cg-hint' }, t('pstackCheckAgainNote')),
          ps && !ps.installed ? h('p', { className: 'cg-hint', 'data-cg-pstack-install-note': '' }, t('pstackInstallNote')) : null,
          job ? h('div', { className: 'cg-pstackJob', 'data-cg-pstack-job': job.state ?? '' },
            h('div', { className: 'cg-pstackJobMsg' }, `${t('pstackJobProgress')}：${job.message ?? ''}${job.percent != null ? ` · ${job.percent}%` : ''}`),
            h('div', { className: 'cg-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(percent), 'aria-label': t('pstackJobProgress') },
              h('div', { className: 'cg-progressBar', 'data-cg-pstack-progress': '', style: { width: `${percent}%` } })),
            job.state === 'error' ? h('p', { className: 'cg-invalid', role: 'alert' }, `${t('pstackJobFailed')}：${job.message ?? ''}`) : null) : null)
        const versionCard = card(info)
        const capsCard = card(FieldRow({ label: t('capsLabel'), help: capsHelp, hint: capsHint, children: capsSeg }))
        return h('section', { className: 'cg-section' },
          SectionHead({ title: t('navPstack'), meta: t('metaPstack') }),
          Group({ title: t('groupPstackVersion'), children: versionCard }),
          Group({ title: t('groupCaps'), children: capsCard }))
      }
      // ── 「更新」页：Canal Gates 自身版本 / 检查更新 / 更新本插件（有更新才出现更新按钮 + 进度条）──
      const updateSection = () => {
        const pj = formProp ? null : (source.plugin ?? null)
        const job = pluginJob ?? (pj?.job && pj.job.state === 'running' ? pj.job : null)
        const running = job?.state === 'running' || job?.state === 'starting'
        const percent = Math.max(0, Math.min(100, Number(job?.percent) || 0))
        const checked = pj?.checkedAt ? new Date(pj.checkedAt).toLocaleString() : ''
        const current = pj?.current ?? source.version ?? null
        const actions = h('div', { className: 'cg-pstackActions' },
          Btn({ variant: 'outline', sm: true, 'data-cg-plugin-action': 'check', disabled: running || !pj, onClick: () => { void startPluginJob('check') } }, t('pluginBtnCheck')),
          pj?.hasUpdate ? Btn({ variant: 'primary', sm: true, 'data-cg-plugin-action': 'update', disabled: running, onClick: () => { void startPluginJob('update') } }, t('pluginBtnUpdate', { version: pj.latest })) : null)
        const info = h('div', { className: 'cg-field', 'data-cg-plugin-status': '' },
          h('div', { className: 'cg-head' }, h('span', { className: 'cg-label' }, t('pluginCurrentLabel'))),
          h('p', { className: 'cg-pstackStatusLine' }, current ? 'Canal Gates v' + current : t('pluginVersionUnavailable')),
          pj?.latest ? h('p', { className: 'cg-hint' }, t('pluginLatestLabel') + '：v' + pj.latest) : null,
          pj?.checkedAt ? h('p', { className: 'cg-hint' }, t('pluginCheckedAt', { when: checked })) : h('p', { className: 'cg-hint' }, t('pstackNeverChecked')),
          pj?.checkError ? h('p', { className: 'cg-invalid', role: 'alert' }, t('pluginCheckFailed', { error: pj.checkError })) : null,
          pj?.hasUpdate ? h('p', { className: 'cg-hint cg-pstackUpdateNote', 'data-cg-plugin-has-update': 'true' }, t('pluginHasUpdate', { version: pj.latest })) : (pj?.current && pj?.latest ? h('p', { className: 'cg-hint' }, t('pluginUpToDate')) : null),
          actions,
          h('p', { className: 'cg-hint' }, t('pluginUpdateHint')),
          job ? h('div', { className: 'cg-pstackJob', 'data-cg-plugin-job': job.state ?? '' },
            h('div', { className: 'cg-pstackJobMsg' }, t('pstackJobProgress') + '：' + (job.message ?? '') + (job.percent != null ? ' · ' + job.percent + '%' : '')),
            h('div', { className: 'cg-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(percent), 'aria-label': t('pstackJobProgress') },
              h('div', { className: 'cg-progressBar', 'data-cg-plugin-progress': '', style: { width: percent + '%' } })),
            job.state === 'error' ? h('p', { className: 'cg-invalid', role: 'alert' }, t('pstackJobFailed') + '：' + (job.message ?? '')) : null) : null)
        const repo = source.repo || 'https://github.com/mycalf/canal-gates'
        return h('section', { className: 'cg-section' },
          SectionHead({ title: t('navUpdate'), meta: t('metaUpdate') }),
          Group({ title: t('groupPluginUpdate'), children: card(info) }),
          h('p', { className: 'cg-hint' }, t('pluginRepoLabel') + '：' + repo))
      }
      const bodies = {
        general: h('section', { className: 'cg-section' },
          SectionHead({ title: t('navGeneral'), meta: t('metaGeneral') }),
          // 项目文件通道：明确告诉你这份配置属于哪个项目、存在哪个文件（改文件即生效，不进 profile）
          !formProp && project.file ? h('p', { className: 'cg-notice', 'data-cg-project-file': '' }, t('projectFileNote', { file: project.file })) : null,
          // 门禁总开关：一眼看到现在门禁是开还是关，并在这里切换（之前只有 /gates off 命令行，面板里没有）
          Group({ title: t('groupMaster'), children: card(
            SwitchRow({ title: t('masterEnabled'), desc: t('masterEnabledDesc'), help: t('masterEnabledHelp'), checked: d.enabled !== false, onChange: (v) => edit({ enabled: v }) }),
          ) }),
          // 「预设门禁」= 只来自 pstack 通用 skill 库派生的约定（上一轮已统一口径）。这里的「使用预设 / 不用预设」就是它的开关（config.pstack），
          // 不再拿“项目预设包”来充当：多数项目根本没有可装的预设包，点了会没反应（用户 2026-12-24 反馈）。
          Group({ title: t('groupPreset'), children: card(
            FieldRow({ label: t('presetLabel'), help: t('presetHelp'), hint: t('presetPstackHint'), children:
              Seg({
                value: d.pstack === false ? 'none' : 'use', label: t('presetLabel'),
                options: [['use', t('presetUse')], ['none', t('presetNone')]],
                onChange: (mode) => { edit({ pstack: mode === 'use' }); setEditing(null) },
              }) }),
            FieldRow({ label: t('constraintsLabel'), hint: t('constraintsHint'), help: t('constraintsHelp'), children: Area({ rows: 4, value: d.constraints.join('\n'), placeholder: t('constraintsHint'), onChange: (e) => edit({ constraints: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) }) }) })) }),
          Group({ title: t('groupRuntime'), children: card(
            SwitchRow({ title: t('protectGates'), desc: t('protectGatesDesc'), help: t('protectGatesHelp'), checked: d.protectGates, onChange: (v) => edit({ protectGates: v }) }),
            SwitchRow({ title: t('failOpen'), desc: t('failOpenDesc'), help: t('failOpenHelp'), checked: d.failOpen, onChange: (v) => edit({ failOpen: v }) }),
            SwitchRow({ title: t('log'), desc: t('logDesc'), checked: d.log, onChange: (v) => edit({ log: v }) })) })),
        pstack: pstackSection(),
        update: updateSection(),
        turn: turnSection(),
        tasks: tasksSection(),
        checks: checksSection(),
        tool: gateSection('rule'),
        eof: gateSection('inv'),
      }
      let body = bodies[section]
      if (problem === 'loading') body = h('p', { className: 'cg-notice', role: 'status' }, t('loading'))
      else if (problem === 'unavailable') {
        body = formProp
          ? h('div', null,
            h('p', { className: 'cg-notice', role: 'status' }, t('unavailable')),
            h('p', { className: 'cg-notice' }, t('unavailableHelp')),
            h('details', { className: 'cg-diag' }, h('summary', null, 'settings.describe'), servedNamespaces(formSource.forms) || '(empty)'))
          : h('div', null,
            h('p', { className: 'cg-notice', role: 'status' }, t('projectUnavailable')),
            h('p', { className: 'cg-notice' }, t('projectUnavailableHelp', { cwd: sessionCwd || '-', error: project.error || '-' })))
      } else if (problem === 'readOnly') body = h('div', null, h('p', { className: 'cg-notice', role: 'status' }, t('readOnly')), bodies[section])

      return h('div', { className: inline ? 'cg cg-inline' : 'cg' },
        h('style', null, style),
        h('div', {
          className: 'cg-panel', tabIndex: -1, ref: panelRef, 'data-canal-gates': '',
          role: onClose ? 'dialog' : undefined, 'aria-modal': onClose ? 'true' : undefined, 'aria-label': onClose ? t('title') : undefined,
        },
          h('div', { className: 'cg-titlebar' }, t('title'), source.version ? h('span', { className: 'cg-version', 'data-cg-version': '' }, 'v' + source.version) : null),
          h('div', { className: 'cg-header' },
            h('div', { className: 'cg-summary', title: summary }, summary),
            onClose ? IconBtn({ label: t('close'), onClick: onClose }, Icon(ICON_CLOSE)) : null),
          h('nav', { className: 'cg-nav', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': t('title') },
            NAV.map(([key, label]) => h('button', {
              key, type: 'button', role: 'tab', className: 'cg-navCell', 'aria-selected': section === key ? 'true' : 'false',
              onClick: () => { setSection(key); setEditing(null) },
            }, h('span', { className: 'cg-navLabel' }, t(label)), (key === 'tool' || key === 'eof' || key === 'tasks' || key === 'checks')
              ? Tag({ tone: 'quiet', children: key === 'tool' ? counts.tool : key === 'eof' ? counts.eof : key === 'tasks' ? tgTasks.filter((x) => x.enabled !== false).length : d.turnChecks.filter((x) => x.enabled !== false).length })
              : null))),
          h('div', { className: 'cg-options', role: 'tabpanel' }, body),
          problem === 'unavailable' || problem === 'loading' ? null : h('div', { className: 'cg-footer' },
            h('div', { className: 'cg-status', 'data-tone': tone, role: 'status' }, t(statusKey)),
            h('div', { className: 'cg-actions' },
              changed ? Btn({ variant: 'ghost', disabled: saving, onClick: () => { setDraft(null); setEditing(null); setFeedback('') } }, t('discard')) : null,
              Btn({ variant: 'primary', disabled: !changed || saving || !writable, onClick: save }, t('save'))))))
    }

    /**
     * 编辑器的错误边界。弹层是 portal 到 body 的，但仍挂在状态栏药丸那棵 React 树上：弹层里任何一次渲染抛错，
     * 都会冒到槽位的错误边界，整条目被弃用——入口和弹层一起消失（2026-12-22 用户复现："开启后下面的消失了"）。
     * 这里把错误截在编辑器里：入口不动，弹层显示错误原文，方便定位。
     */
    class EditorBoundary extends Component {
      constructor(props) { super(props); this.state = { error: null } }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error) { try { console.error('[canal-gates] editor crashed:', error) } catch { /* 无 console */ } }
        render() {
        const { error } = this.state
        if (!error) return this.props.children
        const { t, onClose } = this.props
        return h('div', { className: 'cg', 'data-canal-gates-error': '' },
          h('style', null, style),
          h('div', {
            className: 'cg-panel', tabIndex: -1, role: onClose ? 'dialog' : undefined, 'aria-modal': onClose ? 'true' : undefined, 'aria-label': t('title'),
            style: { gridTemplateColumns: 'minmax(0,1fr)', gridTemplateRows: 'auto minmax(0,1fr) auto', gridTemplateAreas: '"title" "options" "footer"' },
          },
            h('div', { className: 'cg-titlebar' }, t('title')),
            h('div', { className: 'cg-options' },
              h('p', { className: 'cg-notice', role: 'alert' }, t('crashed')),
              h('pre', { className: 'cg-diag' }, String(error?.stack ?? error))),
            h('div', { className: 'cg-footer' }, h('div', { className: 'cg-status' }, ''),
              h('div', { className: 'cg-actions' },
                Btn({ variant: 'ghost', onClick: () => { this.setState({ error: null }) } }, t('retry')),
                onClose ? Btn({ variant: 'primary', onClick: onClose }, t('close')) : null))))
        }
    }

    const GateDialog = ({ t, onClose, panelRef, sessionCwd = '' }) => h('div', { className: 'cg-overlay' },
      // 关闭挂在遮罩本身上：遮罩铺满整个弹层，事件 target 永远是它而不是 overlay
      h('div', { className: 'cg-mask', 'aria-hidden': 'true', onMouseDown: () => onClose() }),
      h(EditorBoundary, { t, onClose, panelRef, key: 'editor' }, h(Panel, { t, view: 'page', onClose, panelRef, sessionCwd })))

    // 输入框下方状态栏（conversation.composer.dock）里的常驻入口 —— 用户指定的配置入口位置。点开完整编辑器。
    function DockEntry({ t, startOpen = false, useProjection }) {
      // 槽位提供的当前会话投影：workingDirectory 就是本会话真实工作目录（切换会话/目录时自动更新）
      const cwdRaw = typeof useProjection === 'function' ? useProjection('workingDirectory') : ''
      const sessionCwd = typeof cwdRaw === 'string' ? cwdRaw : (typeof cwdRaw?.path === 'string' ? cwdRaw.path : '')
      const project = useProjectConfig(sessionCwd)   // 与面板同一数据源：当前项目的 .gate/config.json
      const [open, setOpen] = useState(Boolean(startOpen))
      const pillRef = useRef(null)
      const dialogRef = useRef(null)
      const rootRef = useRef(null)     // 弹层的独立 React root（见下）
      const hostRef = useRef(null)
      const close = () => {
        setOpen(false)
        try { pillRef.current?.focus() } catch { /* ignore */ }
      }
      useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined
        // 弹层渲染进独立的 React root：它和状态栏药丸不共享一棵树，弹层里任何渲染错误都到不了槽位的错误边界，
        // 入口不会再被连带弃用（2026-12-22 用户复现："开启后下面的消失了"）。没有 react-dom/client 时退回 portal / 内联。
        if (createRoot) {
          const host = document.createElement('div')
          host.className = 'cg-host'
          host.setAttribute('data-canal-gates-host', '')
          document.body.appendChild(host)
          hostRef.current = host
          const root = createRoot(host)
          rootRef.current = root
          root.render(h(GateDialog, { t, dialogRef, onClose: close, panelRef: dialogRef, sessionCwd }))
        }
        const onKey = (e) => { if (e.key === 'Escape') close() }
        document.addEventListener('keydown', onKey)
        const timer = setTimeout(() => { try { dialogRef.current?.focus() } catch { /* ignore */ } }, 0)
        return () => {
          document.removeEventListener('keydown', onKey); clearTimeout(timer)
          if (rootRef.current) { try { rootRef.current.unmount() } catch { /* ignore */ } rootRef.current = null }
          if (hostRef.current) { try { hostRef.current.remove() } catch { /* ignore */ } hostRef.current = null }
        }
      }, [open, t, sessionCwd])
      const ready = project.status === 'ready'
      const dockCatalog = project.value && project.value.preset !== 'none' ? (project.catalog ?? null) : null
      const counts = ready ? countsOf(project.value, dockCatalog, project.pstackLayer ?? null) : null
      const label = counts
        ? t('dockSummary', { n: counts.tool + counts.eof, gate: t(counts.enabled ? 'on' : 'off') })
        : project.status === 'unavailable' ? t('dockUnavailable') : t('loading')
      // 有独立 root 时弹层由上面的 effect 渲染；无 react-dom/client 退回 portal；无 DOM（SSR/自测）内联
      const dialog = open && (!createRoot || typeof document === 'undefined') ? h(GateDialog, { t, dialogRef, onClose: close, sessionCwd }) : null
      const overlay = dialog && typeof document !== 'undefined' && createPortal ? createPortal(dialog, document.body) : dialog
      return h('span', { className: 'cg-dock', 'data-canal-gates-dock': '' },
        h('style', null, style),
        h('button', {
          type: 'button', ref: pillRef, className: 'cg-dock-pill', title: t('dockTitle'),
          'aria-haspopup': 'dialog', 'aria-expanded': open ? 'true' : 'false',
          onClick: () => setOpen(true),
        }, Icon(ICON_SHIELD, 14), h('span', { className: 'cg-dock-label' }, label)),
        overlay)
    }

    // 直接挂在 ctx 上用的服务必须声明：apply 里用了 ctx.locale 和 ctx.slots（漏声明 = undefined，apply 一跑就抛，条目被标为未激活）
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries))
        try {
          ctx.inject?.(['configForms'], (scope) => {
            formsService = scope.configForms
            for (const l of formsListeners) l()
            return () => { formsService = null; for (const l of formsListeners) l() }
          })
        } catch { /* 没有 configForms 服务：只能靠槽位传入的 form */ }
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', id: 'canal-gates-settings', key: PKG, locale: NS,
        }, (props) => h(EditorBoundary, { t: props.t }, h(Panel, { ...props, inline: true }))))
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'canal-gates', order: 2000, locale: NS,
        }, DockEntry))
      },
    }
  },
})
