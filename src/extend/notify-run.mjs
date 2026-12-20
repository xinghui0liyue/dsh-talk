#!/usr/bin/env node
/**
 * 扩展模块 · 长任务通知的启动 CLI（脱离进程）：完成后由 dsh-talk 插件自动投递通知。
 *
 * 用法：
 *   node notify-run.mjs --session <会话id或标题> [--label 标签] [--note 备注]
 *        [--timeout 秒] [--cwd 目录] [--shell] -- <命令> [参数...]
 *
 * 启动后立刻返回任务 id 和日志路径，本回合可以结束等自触发。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../config/config.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RUNNER = path.join(HERE, 'notify-runner.mjs')

/** 找执行 notify-runner.mjs 的 node.exe：配置 → process.execPath（是 node 时）→ DSH 运行时 node → PATH 里的 node。 */
export function resolveRunnerNode(configured = '', env = process.env, execPath = process.execPath) {
  if (configured && fs.existsSync(configured)) return configured
  const base = path.basename(String(execPath || ''))
  if (/^node(\.exe)?$/i.test(base)) return execPath
  const home = env.DSH_HOME || path.join(env.USERPROFILE || os.homedir(), '.dsh')
  const cand = path.join(home, 'dsh-runtimes', 'dsh-next-primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
  if (fs.existsSync(cand)) return cand
  const pathVar = env.PATH || env.Path || env.path || ''
  for (const dir of String(pathVar).split(path.delimiter)) {
    if (!dir) continue
    const p = path.join(dir, 'node.exe')
    if (fs.existsSync(p)) return p
  }
  return ''
}

/**
 * 启动一个脱离进程的长任务（工具 run_long_task 与 CLI 共用）。
 * opts: { session, label, note, cmd: string[], cwd, shell, timeoutSec }；deps: { config, env, execPath }
 * 返回 { id, label, logPath, runnerPid, session }。
 */
export function startLongTask(opts = {}, deps = {}) {
  const session = String(opts.session || '').trim()
  if (session === '') throw new Error('缺少目标会话（session）')
  const cmd = Array.isArray(opts.cmd) ? opts.cmd.map((x) => String(x)) : []
  if (cmd.length === 0 || cmd.every((x) => x.trim() === '')) throw new Error('缺少命令（cmd）')
  const env = deps.env || process.env
  const nodeExe = resolveRunnerNode(opts.nodeExe || deps.nodePath || (deps.config && deps.config.nodePath) || '', env, deps.execPath || process.execPath)
  if (!nodeExe) throw new Error('找不到执行 runner 的 node.exe：配置 nodePath，或确认本机 node.exe 在 PATH / DSH 运行时目录里')
  if (!fs.existsSync(RUNNER)) throw new Error('找不到 runner：' + RUNNER)

  const root = path.resolve(resolveConfig(deps.config || {}).taskNotify.dir)
  const pendingDir = path.join(root, 'pending')
  const runningDir = path.join(root, 'running')
  const logsDir = path.join(root, 'logs')
  const jobsDir = path.join(root, 'jobs')
  for (const d of [pendingDir, runningDir, logsDir, jobsDir]) fs.mkdirSync(d, { recursive: true })

  const id = newId()
  const logPath = path.join(logsDir, id + '.log')
  const label = opts.label || path.basename(cmd[0]) || '任务'
  const startedAt = new Date().toISOString()
  const timeoutMs = Number.isFinite(opts.timeoutSec) && opts.timeoutSec > 0
    ? Math.round(opts.timeoutSec * 1000)
    : (Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.round(opts.timeoutMs) : 0)
  const job = {
    id,
    session,
    label,
    note: opts.note || '',
    command: cmd,
    cwd: path.resolve(opts.cwd || process.cwd()),
    shell: !!opts.shell,
    timeoutMs,
    logPath,
    pendingDir,
    runningDir,
    startedAt,
  }
  const jobFile = path.join(jobsDir, id + '.json')
  fs.writeFileSync(jobFile, JSON.stringify(job, null, 2), 'utf8')

  const child = spawn(nodeExe, [RUNNER, jobFile], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: job.cwd,
  })
  child.unref()

  writeJsonAtomic(path.join(runningDir, id + '.json'), {
    id,
    session: job.session,
    label: job.label,
    note: job.note,
    command: job.command,
    log: logPath,
    runnerPid: child.pid,
    startedAt,
    timeoutMs: job.timeoutMs,
  })

  return { id, label, logPath, runnerPid: child.pid, session: job.session }
}

function usage(code) {
  console.log(
    [
      '用法：node notify-run.mjs --session <会话id或标题> [选项] -- <命令> [参数...]',
      '选项：',
      '  --session <id|标题>  目标会话（必填，除非给 --to）',
      '  --to <类名>          按 fishes.json（<DSH_HOME>/fishes.json）里的角色解析会话',
      '  --label <文字>       任务标签（默认命令名）',
      '  --note <文字>        完成通知里附带的备注（给下一轮的提示）',
      '  --timeout <秒>       超时时间，到点杀进程树并通知（默认不超时）',
      '  --cwd <目录>         任务工作目录（默认当前目录）',
      '  --shell              用 shell 解释命令',
      '  -h, --help           显示本帮助',
      '目录：默认 <DSH_HOME>\\task-notify（配置 taskNotifyDir / dir 可覆盖）',
      '示例：node notify-run.mjs --session session-xxxx --label 视频渲染 --note 检查画面 -- node render.mjs',
    ].join('\n'),
  )
  process.exit(code)
}

function parseArgs(argv) {
  const o = { session: '', to: '', label: '', note: '', timeout: 0, cwd: process.cwd(), shell: false, cmd: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--') {
      o.cmd = argv.slice(i + 1)
      break
    }
    if (a === '--session') o.session = argv[++i] || ''
    else if (a === '--to') o.to = argv[++i] || ''
    else if (a === '--label') o.label = argv[++i] || ''
    else if (a === '--note') o.note = argv[++i] || ''
    else if (a === '--timeout') o.timeout = Number(argv[++i] || 0)
    else if (a === '--cwd') o.cwd = argv[++i] || process.cwd()
    else if (a === '--shell') o.shell = true
    else if (a === '-h' || a === '--help') usage(0)
    else {
      console.error('未知参数：' + a)
      usage(2)
    }
  }
  return o
}

function resolveTo(role) {
  const file = resolveConfig({}).fishesFile
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error('读不到绑定表 ' + file + '：' + (e && e.message ? e.message : String(e)) + '（检查配置 fishesFile 是否指向它；或者直接用 --session）')
  }
  const fish = ((parsed && parsed.fishes) || {})[role]
  if (!fish) throw new Error('绑定表里没有角色 ' + role)
  if (String(fish.status || '') === 'retired') throw new Error('角色 ' + role + ' 已标记 retired')
  const id = String(fish.session || '').trim()
  if (!id) throw new Error('角色 ' + role + ' 的 session 为空')
  return id
}

function pad(n, w = 2) {
  return String(n).padStart(w, '0')
}

function newId(date = new Date()) {
  const d = date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate())
  const t = pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
  return 't-' + d + '-' + t + '-' + randomBytes(3).toString('hex')
}

function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.cmd.length === 0) {
    console.error('缺少命令：在 -- 后面写要执行的命令')
    usage(2)
  }
  if (opts.to && !opts.session) opts.session = resolveTo(opts.to)
  if (!opts.session) {
    console.error('缺少 --session（目标会话 id 或标题），或给 --to 角色名')
    process.exit(2)
  }
  try {
    const r = startLongTask({
      session: opts.session,
      label: opts.label,
      note: opts.note,
      cmd: opts.cmd,
      cwd: opts.cwd,
      shell: opts.shell,
      timeoutSec: opts.timeout,
    })
    console.log('已启动任务 ' + r.id + '（' + r.label + '）')
    console.log('日志：' + r.logPath)
    console.log('完成后 dsh-talk 会自动投递通知，本回合可以结束等自触发。')
  } catch (e) {
    console.error('启动失败：' + (e && e.message ? e.message : String(e)))
    process.exit(2)
  }
}
