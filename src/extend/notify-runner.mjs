#!/usr/bin/env node
/**
 * 扩展模块 · 长任务通知的 runner：由 notify-run.mjs 以脱离进程启动，执行实际命令，结束后写通知文件。
 * 不直接使用；参数是一个 jobs/<id>.json 路径。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { readLogTail } from '../common/logtail.mjs'

const jobFile = process.argv[2]
let job
try {
  job = JSON.parse(fs.readFileSync(jobFile, 'utf8'))
} catch (e) {
  console.error('[dsh-talk] runner 读不到 job 文件：' + (e && e.message))
  process.exit(2)
}

const pendingFile = path.join(job.pendingDir, job.id + '.json')
const runningFile = path.join(job.runningDir, job.id + '.json')
const startedMs = Date.now()

function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

function log(line) {
  try {
    fs.appendFileSync(job.logPath, line + '\n', 'utf8')
  } catch {
    /* 日志写不进去不影响收尾 */
  }
}

let logFd = null
try {
  logFd = fs.openSync(job.logPath, 'a')
} catch {
  logFd = null
}
const header = (s) => fs.writeSync(logFd, s + '\n')
if (logFd !== null) {
  header('[dsh-talk] ' + job.id + ' ' + job.label)
  header('[dsh-talk] started ' + job.startedAt + ' cwd=' + job.cwd)
  header('[dsh-talk] command ' + JSON.stringify(job.command) + ' shell=' + !!job.shell)
}

let finished = false
let timedOut = false
let timer = null
let child = null

function finish(status, exitCode, signal, errMsg) {
  if (finished) return
  finished = true
  if (timer) clearTimeout(timer)
  const endedMs = Date.now()
  const n = {
    id: job.id,
    session: job.session,
    label: job.label,
    note: job.note,
    status,
    exitCode,
    signal: signal || null,
    startedAt: job.startedAt,
    endedAt: new Date(endedMs).toISOString(),
    durationMs: endedMs - startedMs,
    log: job.logPath,
    command: job.command,
    cwd: job.cwd,
    reason: errMsg || null,
    logTail: null,
  }
  if (logFd !== null) {
    try {
      header('[dsh-talk] finished status=' + status + ' exit=' + exitCode + ' signal=' + (signal || '') + ' durationMs=' + n.durationMs)
      fs.closeSync(logFd)
    } catch {
      /* 忽略 */
    }
    logFd = null
  }
  // 未成功时把日志尾部带进通知：失败通知里直接能看到报错行，不必再开日志
  if (status !== 'ok') {
    try {
      n.logTail = readLogTail(job.logPath) || null
    } catch {
      /* 读不到就不带 */
    }
  }
  try {
    writeJsonAtomic(pendingFile, n)
  } catch (e) {
    try {
      fs.writeFileSync(job.logPath, '[dsh-talk] 写通知失败：' + (e && e.message) + '\n', 'utf8')
    } catch {
      /* 忽略 */
    }
    process.exit(1)
    return
  }
  try {
    fs.rmSync(runningFile, { force: true })
  } catch {
    /* 忽略 */
  }
  process.exit(0)
}

try {
  child = spawn(job.command[0], job.command.slice(1), {
    cwd: job.cwd || process.cwd(),
    shell: !!job.shell,
    windowsHide: true,
    detached: false,
    stdio: ['ignore', logFd === null ? 'ignore' : logFd, logFd === null ? 'ignore' : logFd],
  })
} catch (e) {
  finish('failed', null, null, '启动命令失败：' + (e && e.message ? e.message : String(e)))
}

if (child) {
  child.on('error', (e) => finish('failed', null, null, '启动命令失败：' + (e && e.message ? e.message : String(e))))
  child.on('close', (code, signal) => {
    finish(timedOut ? 'timeout' : code === 0 ? 'ok' : 'failed', code, signal, timedOut ? '超过 --timeout 时限，已杀进程树' : null)
  })
  if (job.timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        /* 忽略 */
      }
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } catch {
          /* 忽略 */
        }
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          try {
            child.kill('SIGKILL')
          } catch {
            /* 忽略 */
          }
        }
      }
    }, job.timeoutMs)
  }
}
