/**
 * 扩展模块 · 重启工具（restart_dsh）的逻辑：
 * （可选）写 resume 纸条 + 写一次性的「重启后投递目标」→ 以脱离进程启动 restart-dsh.ps1（带 -Delay）并立刻返回。
 * 延迟计时从调用这一刻开始，所以默认 75 秒，留够时间把本回合回复发完。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { saveRestartParams } from '../common/start-params.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_RESTART_SCRIPT = path.join(HERE, 'restart-dsh.ps1')
export const DEFAULT_RESTART_LAUNCHER = path.join(HERE, 'restart-wmi.ps1')
export const DEFAULT_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
export const MIN_DELAY_SEC = 10
/** 没传 paper 时写的默认重启纸条（零配置下重启后也能自动投递触发自己）。 */
export const DEFAULT_RESTART_PAPER = '[重启完成] DSH 已重新启动，继续之前的工作。'

/** 重启纸条内容：显式给了非空 paper 就用它，否则用默认文案（不传 = 也要唤醒自己）。 */
export function resolvePaper(paper) {
  const s = paper === undefined || paper === null ? '' : String(paper)
  return s.trim() === '' ? DEFAULT_RESTART_PAPER : s
}

/**
 * 写一次性的「重启后投递目标」（resume 纸条醒来后投给谁）。
 * target 为空 → 删掉旧残留文件（不写），返回 ''；否则写 {"target":"<sid>"}。
 */
export function writeRestartTarget(file, target) {
  const f = String(file || '').trim()
  const t = String(target || '').trim()
  if (!f) return ''
  if (!t) {
    try {
      fs.rmSync(f, { force: true })
    } catch {
      /* 删不掉忽略 */
    }
    return ''
  }
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify({ target: t }), 'utf8')
  return f
}

/** 读一次性的「重启后投递目标」并删掉文件（读一次就删）。没有/空/坏 → 返回 ''。 */
export function takeRestartTarget(file) {
  const f = String(file || '').trim()
  if (!f) return ''
  let raw = ''
  try {
    raw = fs.readFileSync(f, 'utf8')
  } catch {
    return ''
  }
  try {
    fs.rmSync(f, { force: true })
  } catch {
    /* 删不掉忽略 */
  }
  const s = raw.trim()
  if (s === '') return ''
  try {
    const o = JSON.parse(s)
    return String((o && o.target) || '').trim()
  } catch {
    return s
  }
}

export function clampDelay(n, fallback = 75) {
  const v = Number(n)
  if (!Number.isFinite(v)) return fallback
  return Math.max(MIN_DELAY_SEC, Math.round(v))
}

/** 当前进程本身就是 DSH 时，它的可执行文件就是默认的 DSH NEXT.exe（零配置重启）；是 node 则返回空。 */
export function detectDshExe(execPath = process.execPath) {
  const p = String(execPath || '')
  const base = path.basename(p)
  if (!/\.exe$/i.test(base)) return ''
  if (/^node(\.exe)?$/i.test(base)) return ''
  return p
}

/** 组装 powershell 参数（纯函数，便于测试）。 */
export function buildRestartArgs(restartCfg = {}, opts = {}) {
  const delaySec = clampDelay(opts.delaySec !== undefined && opts.delaySec !== null ? opts.delaySec : restartCfg.delaySec)
  const script = String(restartCfg.script || '').trim() || DEFAULT_RESTART_SCRIPT
  const exe = String(opts.exe || restartCfg.exe || opts.defaultExe || '').trim()
  const force = opts.force !== undefined && opts.force !== null ? !!opts.force : restartCfg.force !== false
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Delay', String(delaySec)]
  if (exe) args.push('-Exe', exe)
  if (force) args.push('-Force')
  const configFile = String(restartCfg.configFile || '').trim()
  if (configFile) args.push('-Config', configFile)
  return { script, exe, delaySec, force, args }
}

/**
 * 安排一次延迟重启：写纸条（可选）+ 写投递目标（可选）→ detached 启动 powershell 跑 restart-dsh.ps1 → 立刻返回。
 * opts: { delaySec?, force?, paper?, paperFile?, deliverSid?, resumeTargetFile?, params?, paramsFile? }；deps: { powershell? }。
 * deliverSid：重启后纸条投给哪个会话（空 = 清掉旧残留文件，由 resume.target 兜底）。
 * params 是给启动关联脚本（startScripts）的占位符参数，写进 paramsFile，重启后 DSH 启动时读一次就删。
 */
export function scheduleRestart(restartCfg = {}, opts = {}, deps = {}) {
  const defaultExe = detectDshExe(deps.execPath || process.execPath)
  const { script, exe, delaySec, args } = buildRestartArgs(restartCfg, { ...opts, defaultExe })
  if (!exe) throw new Error('找不到 DSH NEXT.exe：没配 restartExe，且当前进程不是 DSH')
  if (!fs.existsSync(script)) throw new Error('找不到重启脚本：' + script)

  let paperWritten = ''
  const paper = resolvePaper(opts.paper)
  if (paper.trim() !== '') {
    const f = String(opts.paperFile || '').trim()
    if (f) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, paper, 'utf8')
      paperWritten = f
    }
  }

  const params = opts.params && typeof opts.params === 'object' && !Array.isArray(opts.params) ? opts.params : {}
  const paramsFile = String(opts.paramsFile || '').trim()
  if (paramsFile) saveRestartParams(paramsFile, params)

  const deliverSid = String(opts.deliverSid || '').trim()
  const deliverFile = writeRestartTarget(opts.resumeTargetFile, deliverSid)

  // 重启脚本必须脱离 DSH 进程树：DSH 里 spawn 出来的 PowerShell（detached 或经 cmd start 都一样）
  // 会在 DSH 被强杀时一起消失（2026-12-20 16:09 实测：日志停在 FORCE kill requested，DSH 没被拉起）。
  // 这里先起一个短命的 restart-wmi.ps1，它用 WMI Win32_Process.Create 让 WmiPrvSE 创建 restart-dsh.ps1（脱离 DSH 的 job）。
  const ps = deps.powershell || DEFAULT_POWERSHELL
  const launcher = deps.launcher || DEFAULT_RESTART_LAUNCHER
  if (!fs.existsSync(launcher)) throw new Error('找不到重启启动器：' + launcher)
  const iFile = args.indexOf('-File')
  const launchArgs = args.slice(0, iFile + 1).concat([launcher], args.slice(iFile + 2))
  const child = spawn(ps, launchArgs, { stdio: 'ignore', windowsHide: true })
  child.unref()
  return {
    pid: child.pid,
    delaySec,
    script,
    exe,
    paperFile: paperWritten,
    deliverSid,
    deliverFile,
    params,
    paramsFile: paramsFile && Object.keys(params).length > 0 ? paramsFile : '',
  }
}
