/**
 * 扩展模块 · 长任务通知（原 dsh-task-notify，2026-12-17 整合进 dsh-talk）。
 *
 * 外部脚本 src/extend/notify-run.mjs 启动脱离进程的任务；任务结束（成功/失败/超时/中断）后
 * 把通知文件写进 <dir>/pending/。本模块在 DSH 进程内低频扫描 pending/：目标会话空闲时
 * 把积压的通知合并成一条 user 消息用 agent.followup 投进去；会话正在跑时用 agent.steer 插话。
 * 目录轮询不调模型、不花 token。
 *
 * 另导出 readRunningTasks / makeStateHandler（GET /task-notify/state）给界面 client.js 用。
 */
import { readdirSync, readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { idOf, titleOf, findAgent, fmtDur } from '../common/agent.mjs'
import { readLogTail } from '../common/logtail.mjs'
import { resolveConfig } from '../config/config.mjs'

/** 浏览器半侧读运行中任务列表的同源路由。 */
export const ROUTE = '/task-notify/state'

const DEAD_GRACE_MS = 5000
export const TASK_LOG_PREFIX = '[dsh-talk] [task-notify]'
const STATUS_LABEL = { ok: '成功', failed: '失败', timeout: '超时', interrupted: '中断' }

export function defaultDir() {
  return resolveConfig().taskNotify.dir
}

function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (e) {
    return !!(e && e.code === 'EPERM')
  }
}

function clip(text, max) {
  const s = String(text || '')
  return s.length > max ? s.slice(0, max) + '…' : s
}

function commandText(command) {
  if (!command) return ''
  return Array.isArray(command) ? command.join(' ') : String(command)
}

/**
 * 把一批通知渲染成一条文本。
 * 全部成功：[任务完成] …（直接继续下一步即可）
 * 有未成功：[任务结束] … 其中 M 个未成功；未成功项附 命令 / 原因 / 日志尾 / 日志 / 备注（启动时）。
 */
export function renderBatch(items) {
  const list = Array.isArray(items) ? items : []
  const okOf = (n) => String((n && n.status) || 'ok') === 'ok'
  const bad = list.filter((n) => !okOf(n)).length
  const lines = []
  if (bad === 0) {
    lines.push('[任务完成] ' + list.length + ' 个后台任务已结束（dsh-talk 自动投递，直接继续下一步即可）：')
  } else {
    lines.push('[任务结束] ' + list.length + ' 个后台任务已结束，其中 ' + bad + ' 个未成功（dsh-talk 自动投递，看下面的原因和日志尾）：')
  }
  list.forEach((n, i) => {
    const ok = okOf(n)
    const st = STATUS_LABEL[n.status] || String(n.status || '未知')
    let head = i + 1 + '. ' + (n.label || n.id || '未命名任务') + '（id=' + n.id + '）' + st
    if (n.exitCode !== undefined && n.exitCode !== null) head += '，退出码 ' + n.exitCode
    if (n.signal) head += '，信号 ' + n.signal
    if (n.durationMs !== undefined && n.durationMs !== null) head += '，耗时 ' + fmtDur(n.durationMs)
    lines.push(head)
    if (!ok) {
      const cmd = commandText(n.command)
      if (cmd) lines.push('   命令：' + clip(cmd, 300))
      if (n.reason) lines.push('   原因：' + n.reason)
      if (n.logTail) {
        lines.push('   日志尾：')
        for (const ln of String(n.logTail).split('\n')) lines.push('      ' + ln)
      }
    }
    if (n.log) lines.push('   日志：' + n.log)
    if (n.note) lines.push((ok ? '   备注：' : '   备注（启动时）：') + n.note)
  })
  return lines.join('\n')
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + process.pid + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2), 'utf8')
  await fsp.rename(tmp, file)
}

export function createNotifier(ctx, config = {}) {
  const rc = resolveConfig(config)
  const root = path.resolve(rc.taskNotify.dir)
  const pendingDir = path.join(root, 'pending')
  const runningDir = path.join(root, 'running')
  const logsDir = path.join(root, 'logs')
  const pollMs = rc.taskNotify.pollMs
  let busy = false
  let timer = null
  let stopped = false
  const logged = new Set()

  function logOnce(key, msg) {
    if (logged.has(key)) return
    logged.add(key)
    ctx.logger?.warn?.(TASK_LOG_PREFIX + ' ' + msg)
  }

  async function sweepRunning() {
    let names = []
    try {
      names = await fsp.readdir(runningDir)
    } catch {
      return
    }
    const now = Date.now()
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const file = path.join(runningDir, name)
      const r = await readJson(file)
      if (!r) continue
      const id = String(r.id || name.replace(/\.json$/, ''))
      if (pidAlive(r.runnerPid)) continue
      const started = Date.parse(r.startedAt || '') || 0
      if (now - started < DEAD_GRACE_MS) continue
      const pendFile = path.join(pendingDir, id + '.json')
      if (await readJson(pendFile)) {
        await fsp.rm(file, { force: true })
        continue
      }
      const n = {
        id,
        session: r.session,
        label: r.label,
        note: r.note,
        status: 'interrupted',
        exitCode: null,
        signal: null,
        startedAt: r.startedAt,
        endedAt: new Date().toISOString(),
        durationMs: started ? Date.now() - started : null,
        log: r.log,
        command: r.command || null,
        logTail: readLogTail(r.log) || null,
        reason: 'runner 进程已不存在（可能被强杀、崩溃，或随 DSH 重启一起结束），任务未见正常收尾。',
      }
      try {
        await writeJsonAtomic(pendFile, n)
        await fsp.rm(file, { force: true })
        ctx.logger?.info?.(TASK_LOG_PREFIX + ' 补齐中断通知 ' + id)
      } catch (e) {
        logOnce('sw:' + id, '补齐中断通知失败 ' + id + ': ' + (e && e.message))
      }
    }
  }

  async function scanPending() {
    let names = []
    try {
      names = await fsp.readdir(pendingDir)
    } catch {
      return 0
    }
    const items = []
    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith('.tmp')) continue
      const file = path.join(pendingDir, name)
      const n = await readJson(file)
      if (!n || !n.id) {
        logOnce('bad:' + name, '通知文件无法解析，跳过：' + name)
        continue
      }
      items.push({ file, n })
    }
    if (items.length === 0) return 0
    const groups = new Map()
    for (const it of items) {
      const key = String(it.n.session || '')
      if (!key) {
        logOnce('nosess:' + it.n.id, '通知缺少 session，跳过：' + it.n.id)
        continue
      }
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(it)
    }
    let delivered = 0
    for (const [key, arr] of groups) {
      const agent = findAgent(ctx, key)
      if (!agent) {
        logOnce('noagent:' + key, '找不到会话 ' + key + '，通知留着重试')
        continue
      }
      const isRunning = String((agent && agent.status) || '') === 'running'
      if (isRunning && typeof agent.steer !== 'function') continue
      arr.sort((a, b) => String(a.n.endedAt || '').localeCompare(String(b.n.endedAt || '')) || String(a.n.id).localeCompare(String(b.n.id)))
      const text = renderBatch(arr.map((x) => x.n))
      const message = Object.freeze({
        role: 'user',
        id: randomUUID(),
        content: [{ type: 'text', text }],
        source: { kind: 'plugin:dsh-talk' },
      })
      try {
        if (isRunning) await agent.steer(message)
        else await agent.followup(message)
      } catch (e) {
        logOnce('follow:' + key + ':' + arr[0].n.id, (isRunning ? '插话失败 ' : '投递失败 ') + key + ': ' + (e && e.message))
        continue
      }
      try {
        if (ctx.sessions && typeof ctx.sessions.flush === 'function' && agent.session) {
          await ctx.sessions.flush(agent.session)
        }
      } catch {
        /* flush 失败不影响投递 */
      }
      for (const x of arr) {
        try {
          await fsp.rm(x.file, { force: true })
        } catch {
          /* 删文件失败下次会重投，记日志 */
        }
      }
      delivered += arr.length
      ctx.logger?.info?.(TASK_LOG_PREFIX + (isRunning ? ' 插话 ' : ' 投递 ') + arr.length + ' 条通知 → ' + idOf(agent))
    }
    return delivered
  }

  async function pollOnce() {
    if (busy || stopped) return 0
    busy = true
    try {
      await sweepRunning()
      return await scanPending()
    } catch (e) {
      logOnce('poll', '轮询出错：' + (e && e.message ? e.message : String(e)))
      return 0
    } finally {
      busy = false
    }
  }

  async function start() {
    for (const d of [pendingDir, runningDir, logsDir]) await fsp.mkdir(d, { recursive: true })
    ctx.logger?.info?.(TASK_LOG_PREFIX + ' loaded dir=' + root + ' pollMs=' + pollMs)
    await pollOnce()
    if (stopped) return
    timer = setInterval(() => {
      pollOnce()
    }, pollMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function stop() {
    stopped = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  return { pollOnce, start, stop, root, pendingDir, runningDir, logsDir }
}

/** 读 running/ 里还活着的任务（供界面列表用）。sessionId 给了就只返回该会话的。 */
export function readRunningTasks(root, sessionId) {
  const dir = path.join(root, 'running')
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const r = JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
      if (!r || !r.id) continue
      if (sessionId && String(r.session || '') !== String(sessionId)) continue
      if (!pidAlive(r.runnerPid)) continue
      out.push({
        id: r.id,
        session: r.session,
        label: r.label || r.id,
        note: r.note || '',
        log: r.log || '',
        startedAt: r.startedAt || '',
        timeoutMs: r.timeoutMs || 0,
        runnerPid: r.runnerPid,
      })
    } catch {
      /* 单个坏文件跳过 */
    }
  }
  out.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
  return out
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload) + '\n'
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

export function makeStateHandler(root) {
  return async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      const u = new URL(req.url || ROUTE, 'http://localhost')
      const sessionId = u.searchParams.get('session') || ''
      sendJson(res, 200, { ok: true, now: Date.now(), tasks: readRunningTasks(root, sessionId) })
    } catch (e) {
      try {
        sendJson(res, 500, { ok: false, error: String(e && e.message ? e.message : e) })
      } catch {
        /* 响应已开始 */
      }
    }
  }
}
