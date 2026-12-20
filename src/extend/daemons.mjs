/**
 * 扩展模块 · 启动关联脚本：随 DSH 启动（含重启后）按配置顺序拉起伴生脚本
 * （卡顿守护 stall-watch、QQ 守护 napcat-supervisor、或其他配套脚本），插件卸载时 kill。
 *
 * 本模块不认识任何具体路径：脚本清单全部来自配置层 startScripts（用户自己的伴生脚本）。
 * args 里的 {键} 占位符：内建 {parent} = DSH host pid；其余来自
 *   restart_dsh 的 params（一次性文件，读一次就删）→ 该项 defaults。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolveConfig } from '../config/config.mjs'
import { renderArgs, takeRestartParams } from '../common/start-params.mjs'

function log(line) {
  console.log('[dsh-talk] ' + line)
}

function spawnDaemon(name, command, args) {
  try {
    const child = spawn(command, args, { windowsHide: true, stdio: 'ignore' })
    child.on('error', (e) => log(name + ' spawn failed: ' + String((e && e.message) || e)))
    child.on('exit', (code) => log(name + ' exited code=' + code))
    log(name + ' spawned pid=' + (child.pid || '?') + (args.length > 0 ? ' args=' + JSON.stringify(args) : ''))
    return () => {
      try {
        if (child && !child.killed) child.kill()
      } catch {
        /* 退出失败忽略 */
      }
    }
  } catch (e) {
    log(name + ' setup failed: ' + String((e && e.message) || e))
    return null
  }
}

export function startDaemons(ctx, config = {}) {
  const c = resolveConfig(config)
  const disposers = []

  // 上次 restart_dsh 传的 params：只用于这一次启动，读完就删（没有文件就是空对象）
  const passed = takeRestartParams(c.restart.paramsFile)
  const passedKeys = Object.keys(passed)
  if (passedKeys.length > 0) log('start params: ' + passedKeys.map((k) => k + '=' + passed[k]).join(', '))

  for (const item of c.startScripts) {
    if (!existsSync(item.command)) {
      log(item.name + ' skipped: command not found: ' + item.command)
      continue
    }
    const vars = { ...item.defaults, ...passed, parent: String(process.pid) }
    const args = renderArgs(item.args, vars)
    const d = spawnDaemon(item.name, item.command, args)
    if (d) disposers.push(d)
  }

  return () => {
    for (const d of disposers) {
      try {
        if (typeof d === 'function') d()
      } catch {
        /* 卸载失败忽略 */
      }
    }
  }
}
