/**
 * dsh-talk 的任务完成通知模块（原 dsh-task-notify，2026-12-17 整合进 dsh-talk）。
 *
 * 外部脚本 tools/notify-run.mjs 启动脱离进程的任务；任务结束（或失败/超时/中断）后
 * 把通知文件写进 <dir>/pending/。dsh-talk 在 DSH 进程内低频扫描 pending/：目标会话空闲时
 * 把积压的通知合并成一条 user 消息用 agent.followup 投进去，开下一回合；会话正在跑时
 * 用 agent.steer 插话（作为下一步输入，不排到整轮结束）。目录轮询不调模型、不花 token。
 */
import { readdirSync, readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** 浏览器半侧读运行中任务列表的同源路由。 */
export const ROUTE = '/task-notify/state'

const POLL_DEFAULT_MS = 1500
const DEAD_GRACE_MS = 5000
export const TASK_LOG_PREFIX = '[dsh-talk] [task-notify]'
const STATUS_LABEL = { ok: '成功', failed: '失败', timeout: '超时', interrupted: '中断' }

export function defaultDir() {
  if (process.env.DSH_TASK_NOTIFY_DIR) return process.env.DSH_TASK_NOTIFY_DIR
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'task-notify')
}

function idOf(agent) {
  const s = agent && agent.session
  return String((s && s.id) || (agent && agent.id) || '')
}

function titleOf(ctx, agent) {
  const s = agent && agent.session
  try {
    const t = ctx.sessionTitle && typeof ctx.sessionTitle.get === 'function'
      ? ctx.sessionTitle.get(s)
      : undefined
    if (typeof t === 'string' && t !== '') return t
  } catch {
    /* 标题服务可能没装，忽略 */
  }
  const header = s && s.header
  const h = header && (header.title || header.name)
  return typeof h === 'string' ? h : ''
}

function findAgent(ctx, want) {
  const key = String(want || '').trim()
  if (key === '') return undefined

  // 1) 直接按 id 取（DSH 对 `xxx` 与 `session-xxx` 两种写法都认）
  try {
    const direct = ctx.agents.get(key)
    if (direct) return direct
  } catch {
    /* 取不到就往下走 */
  }

  // 2) 遍历匹配：id 全等 / id 包含 / 标题包含
  const list = (ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []) || []
  const norm = (v) => String(v || '').replace(/^session-/, '')
  for (const a of list) {
    if (norm(idOf(a)) === norm(key)) return a
  }
  for (const a of list) {
    const id = norm(idOf(a))
    const title = titleOf(ctx, a)
    if (id.includes(norm(key))) return a
    if (title && title.includes(key)) return a
  }
  return undefined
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

function fmtDur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '?'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + ' 秒'
  const m = Math.floor(s / 60)
  const r = s % 60
  if (m < 60) return r ? m + ' 分 ' + r + ' 秒' : m + ' 分'
  const h = Math.floor(m / 60)
  const rm = m % 60
  return rm ? h + ' 小时 ' + rm + ' 分' : h + ' 小时'
}

export function renderBatch(items) {
  const lines = []
  lines.push('[任务完成] ' + items.length + ' 个后台任务已结束（dsh-talk 自动投递，直接继续下一步即可）：')
  items.forEach((n, i) => {
    const st = STATUS_LABEL[n.status] || String(n.status || '未知')
    let head = i + 1 + '. ' + (n.label || n.id || '未命名任务') + '（id=' + n.id + '）' + st
    if (n.exitCode !== undefined && n.exitCode !== null) head += '，退出码 ' + n.exitCode
    if (n.signal) head += '，信号 ' + n.signal
    if (n.durationMs !== undefined && n.durationMs !== null) head += '，耗时 ' + fmtDur(n.durationMs)
    lines.push(head)
    if (n.reason) lines.push('   原因：' + n.reason)
    if (n.log) lines.push('   日志：' + n.log)
    if (n.note) lines.push('   备注：' + n.note)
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
  const root = path.resolve(config.dir || defaultDir())
  const pendingDir = path.join(root, 'pending')
  const runningDir = path.join(root, 'running')
  const logsDir = path.join(root, 'logs')
  const pollMs = Math.min(10000, Math.max(500, Number(config.pollMs) || POLL_DEFAULT_MS))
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
      const busy = String((agent && agent.status) || '') === 'running'
      if (busy && typeof agent.steer !== 'function') continue
      arr.sort((a, b) => String(a.n.endedAt || '').localeCompare(String(b.n.endedAt || '')) || String(a.n.id).localeCompare(String(b.n.id)))
      const text = renderBatch(arr.map((x) => x.n))
      const message = Object.freeze({
        role: 'user',
        id: randomUUID(),
        content: [{ type: 'text', text }],
        source: { kind: 'plugin:dsh-talk' },
      })
      try {
        if (busy) await agent.steer(message)
        else await agent.followup(message)
      } catch (e) {
        logOnce('follow:' + key + ':' + arr[0].n.id, (busy ? '插话失败 ' : '投递失败 ') + key + ': ' + (e && e.message))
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
      ctx.logger?.info?.(TASK_LOG_PREFIX + (busy ? ' 插话 ' : ' 投递 ') + arr.length + ' 条通知 → ' + idOf(agent))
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
