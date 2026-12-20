/**
 * 配置层：集中所有默认值，各模块只从这里取解析好的配置。
 *
 * 优先级：cordis config（插件配置）> 默认值。
 * 既接受扁平写法（resumeFile / target / dir ...），
 * 也接受分组写法（resume: { file, target, ... }、restart: { ... }、taskNotify: { ... }）。
 * 启动关联脚本只认顶层 startScripts：数组，每项 { name?, command, args?, defaults? }；args 支持 {键} 占位符
 * （内建 {parent} = DSH host pid；其余来自 restart_dsh 的 params 或该项 defaults）。
 * 纯函数、只依赖 node 标准库，可被单测直接 import。
 */
import os from 'node:os'
import path from 'node:path'

export function homeDir(env = process.env) {
  return env.DSH_HOME || path.join(env.USERPROFILE || os.homedir(), '.dsh')
}

function pick() {
  for (let i = 0; i < arguments.length; i += 1) {
    const v = arguments[i]
    if (v !== undefined && v !== null && v !== '') return v
  }
  return ''
}

function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? n : fallback
}

function strMap(v) {
  const out = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [k, val] of Object.entries(v)) {
    if (val === undefined || val === null) continue
    out[String(k).trim()] = String(val)
  }
  return out
}

/** 把 startScripts 数组归一化成 [{ name, command, args, defaults }]；缺 command 的项丢弃。 */
export function normalizeStartScripts(list) {
  const out = []
  if (!Array.isArray(list)) return out
  list.forEach((item) => {
    if (!item || typeof item !== 'object') return
    const command = String(item.command || item.exe || '').trim()
    if (command === '') return
    const name = String(item.name || '').trim() || 'script' + (out.length + 1)
    const args = Array.isArray(item.args) ? item.args.map((a) => String(a)) : []
    out.push({ name, command, args, defaults: strMap(item.defaults) })
  })
  return out
}

export function resolveConfig(raw = {}, env = process.env) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const home = homeDir(env)
  const resume = r.resume || {}
  const tn = r.taskNotify || {}
  const rst = r.restart || {}
  const forceRaw = pick(rst.force, r.restartForce, '')
  const force = forceRaw === ''
    ? true
    : !(forceRaw === false || String(forceRaw).toLowerCase() === 'false' || String(forceRaw) === '0')
  const startScripts = normalizeStartScripts(r.startScripts)

  return {
    // 角色绑定表（fishes.json）
    fishesFile: pick(r.fishesFile, path.join(home, 'fishes.json')),
    denySelf: r.denySelf !== false,
    // 长任务 runner 用的 node.exe（空=自动探测：execPath 是 node → DSH 运行时 node → PATH 的 node）
    nodePath: pick(r.nodePath, ''),

    // 启动自投递（resume 纸条）
    resume: {
      // 零配置也能用：默认放在 <DSH_HOME>/dsh-talk/resume.md；restart_dsh 会把纸条写到这里
      file: pick(resume.file, r.resumeFile, path.join(home, 'dsh-talk', 'resume.md')),
      target: pick(resume.target, r.target, ''),
      delayMs: num(pick(resume.delayMs, r.resumeDelayMs, 12000), 12000),
      tries: num(pick(resume.tries, r.resumeTries, 3), 3),
    },

    // 启动关联脚本：随 DSH 启动（含重启后）执行，卸载时 kill
    startScripts,

    // 长任务完成通知
    taskNotify: {
      dir: pick(tn.dir, r.dir, path.join(home, 'task-notify')),
      pollMs: Math.min(10000, Math.max(500, num(pick(tn.pollMs, r.pollMs, 1500), 1500))),
    },

    // 重启工具（restart_dsh）
    restart: {
      exe: pick(rst.exe, r.restartExe, ''),
      script: pick(rst.script, r.restartScript, ''),
      configFile: pick(rst.configFile, r.restartConfigFile, ''),
      delaySec: Math.max(10, num(pick(rst.delaySec, r.restartDelaySec, 75), 75)),
      force,
      // restart_dsh 的 params 一次性落盘在这里，重启后启动脚本时读一次就删
      paramsFile: pick(rst.paramsFile, r.restartParamsFile, path.join(home, 'dsh-talk', 'restart-params.json')),
      // restart_dsh 的 deliverSid 一次性落盘在这里（重启后 resume 纸条投给谁），启动时 resume 读一次就删
      resumeTargetFile: pick(rst.resumeTargetFile, r.restartResumeTargetFile, path.join(home, 'dsh-talk', 'resume-target.json')),
    },
  }
}
