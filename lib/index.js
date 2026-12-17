/**
 * dsh-talk：会话间直投 + 守护 + 启动自投递 + 后台任务完成通知。
 *
 * 一、会话间投递（session_talk / session_list）：让当前会话直接往另一个 DSH 会话投递一条
 *     用户消息，并（可选）等它回完。通道：agent.followup / agent.steer（createUserMessage）。
 * 二、启动自投递：resume.md 纸条延迟投给主会话。
 * 三、守护：spawn stall-watch（卡顿守护）和 napcat-supervisor（QQ 守护），DSH 退出时一并结束。
 * 四、任务完成通知（原 dsh-task-notify，2026-12-17 整合）：外部脚本 tools/notify-run.mjs 启动
 *     脱离进程的长任务，结束/失败/超时/中断后写 pending/ 通知；本插件每 1.5 秒扫一次，
 *     目标会话空闲用 agent.followup 开新回合、正在跑回合用 agent.steer 插话（下一步输入收到，
 *     不排到整轮结束）。界面 client.js 通过 /task-notify/state 展示运行中任务列表。
 *
 * 工具：session_talk({ to?, session?, message, queue?, steer?, wait?, waitMs? })、session_list()。
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createNotifier, makeStateHandler, ROUTE, TASK_LOG_PREFIX } from './task-notify.js'

export { createNotifier, renderBatch, readRunningTasks, makeStateHandler, defaultDir, ROUTE } from './task-notify.js'

export const name = 'dsh-talk'
export const Config = undefined
export const inject = ['agents', 'tools']

const DEFAULT_WAIT_MS = 120000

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

const FISHES_FILE =
  process.env.DSH_FISHES_FILE ||
  path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'fishes.json')

async function resolveByRole(role, fishesFile = FILE) {
  const FILE = fishesFile || FILE
  const fs = await import('node:fs/promises')
  let raw = ''
  try {
    raw = await fs.readFile(FILE, 'utf8')
  } catch (e) {
    throw new Error(
      '读不到绑定表 ' + FILE + '（' + (e && e.message ? e.message : String(e)) +
        '）。要么建这个文件，要么不用 to，直接在 session 里传会话 id。',
    )
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    throw new Error('绑定表 ' + FILE + ' 不是合法 JSON：' + (e && e.message ? e.message : String(e)) + '。去改它。')
  }
  const fishes = (parsed && parsed.fishes) || {}
  const fish = fishes[role]
  if (!fish) {
    const keys = Object.keys(fishes).join('、') || '（空）'
    throw new Error('fishes.json 里没有「' + role + '」这一类。现有：' + keys + '。去改 ' + FILE + '。')
  }
  if (String(fish.status || '') === 'retired') {
    throw new Error('「' + role + '」（' + (fish.name || role) + '）已标 retired，不再接活。去改 ' + FILE + '。')
  }
  const id = String(fish.session || '').trim()
  if (id === '') throw new Error('fishes.json 里「' + role + '」的 session 为空。去补上 ' + FILE + '。')
  return { id, name: String(fish.name || role), generation: parsed.generation }
}

function textOf(message) {
  if (!message) return ''
  const c = message.content
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    return c
      .map((x) => (typeof x === 'string' ? x : (x && typeof x.text === 'string' ? x.text : '')))
      .join('')
  }
  return ''
}

export function apply(ctx, config = {}) {
  const denySelf = config.denySelf !== false

  const talk = defineTool({
    name: 'session_talk',
    description:
      '往另一个 DSH 会话里投递一条用户消息，让那个会话开一轮（走 agent.followup，相当于有人在那头按下回车）。' +
      '默认等它这一轮跑完并把回复带回来（wait=false 可只投递不等待）。不需要切换窗口。' +
      'session 传会话 id 或标题关键字。',
    parameters: {
      to: {
        type: 'string',
        description:
          '按类名投递：core / tech / search / subject / test。会话 id 从 fishes.json 解析（默认 <DSH_HOME>/fishes.json，可用 config.fishesFile 或环境变量 DSH_FISHES_FILE 覆盖）。给了 to 就忽略 session。',
      },
      session: {
        type: 'string',
        description: '目标会话：session id（如 bili-whale、session-xxxx）或标题关键字（如「核心鱼」）。不传 to 时必填。',
      },
      message: {
        type: 'string',
        required: true,
        description: '要投递的正文（会被当作一条用户消息写进目标会话）',
      },
      queue: {
        type: 'boolean',
        description: '目标正在跑回合时是否强制排队（默认 false：直接报错，避免消息变成待发送草稿却以为已送达）',
      },
      steer: {
        type: 'boolean',
        description:
          '目标正在跑回合时用 steer 插话：把这条补充消息作为「下一步输入」提交（下一步就收到），而不是排到整轮结束。派活后补信息用这个。',
      },
      wait: {
        type: 'boolean',
        description: '投递后是否等目标这一轮跑完并把回复带回来（默认 true）',
      },
      waitMs: {
        type: 'number',
        description: '等待上限毫秒数（默认 120000，约 2 分钟）',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    execute: async (args) => {
      const text = String(args.message || '')
      if (text.trim() === '') throw new Error('message 不能为空')

      let want = String(args.session || '').trim()
      let roleInfo = null
      if (args.to && String(args.to).trim() !== '') {
        roleInfo = await resolveByRole(String(args.to).trim(), config.fishesFile)
        want = roleInfo.id
      }
      if (want === '') throw new Error('要投给谁？给 to（类名：core / tech / search / subject / test）或 session（会话 id / 标题关键字）。')

      const target = findAgent(ctx, want)
      if (!target) {
        const list = (ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []) || []
        const names = list.map((a) => idOf(a) + (titleOf(ctx, a) ? '（' + titleOf(ctx, a) + '）' : '')).join('、')
        const label = roleInfo ? '「' + (roleInfo.name) + '」→ ' + want : '「' + want + '」'
        const hint = roleInfo
          ? '绑定表里写的是这个 id，但那个会话现在没活着——先去侧栏把它点开，或者改 fishes.json。'
          : ''
        throw new Error('找不到会话' + label + '。现有：' + (names || '（空）') + (hint ? ' ' + hint : ''))
      }

      const targetId = idOf(target)
      const targetSessionId = String((target.session && target.session.id) || targetId).replace(/^session-/, '')
      let selfId = ''
      try {
        selfId = idOf(ctx.agent)
      } catch {
        /* ctx.agent 需要 inject 才可读；取不到就不做自我拦截 */
      }
      if (denySelf && selfId && targetId && selfId === targetId) {
        throw new Error('目标就是当前会话，不投递（会自己跟自己说话）')
      }

      // 目标正在跑回合时，followup 会进插话队列：界面上只显示成「待发送草稿」，
      // 实际要等当前回合结束才送达，很容易误判成已投递（2026-11-13 实测踩过）。
      const busy = String((target && target.status) || '') === 'running'
      const useSteer = busy && args.steer === true
      if (busy && !args.queue && !useSteer) {
        throw new Error(
          '目标会话正在跑回合（status=running），现在投会进插话队列、界面只显示成待发送草稿，不等于送达。' +
            '等它跑完再投；确实要排队就加 queue=true。',
        )
      }

      const wantWait = args.wait !== false
      let collected = []
      let off = null
      if (wantWait) {
        try {
          off = ctx.on('session/event', (session, event) => {
            const sid = String((session && session.id) || '').replace(/^session-/, '')
            if (sid !== targetSessionId) return
            if (event.type === 'assistant/message') {
              const t = textOf(event.data && event.data.message)
              if (t.trim() !== '') collected.push(t)
              return
            }
            if (event.type === 'turn/end') {
              if (typeof off === 'function') off()
            }
          })
        } catch {
          off = null
        }
      }

      const send = useSteer ? target.steer : target.followup
      await send.call(
        target,
        createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'plugin:dsh-talk' },
        }),
      )

      try {
        if (ctx.sessions && typeof ctx.sessions.flush === 'function' && target.session) {
          await ctx.sessions.flush(target.session)
        }
      } catch {
        /* flush 失败不影响投递 */
      }

      const title = titleOf(ctx, target)
      const roleTag = roleInfo ? '[' + String(args.to).trim() + (roleInfo.generation ? ' · gen' + roleInfo.generation : '') + '] ' : ''
      const head = roleTag + (useSteer ? '已插话（下一步送达）到 ' : '已投递到 ') + targetId + (title ? '（' + title + '）' : '') + '，长度 ' + text.length + ' 字'

      if (!wantWait || !off) return head + '（未等待回复）'

      const waitMs = Number(args.waitMs) > 0 ? Number(args.waitMs) : DEFAULT_WAIT_MS
      const deadline = Date.now() + waitMs

      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400))
        const st = String((target && target.status) || '')
        if (st !== 'running' && collected.length > 0) break
        if (st !== 'running' && Date.now() > deadline - waitMs + 3000) break
      }

      try {
        if (typeof off === 'function') off()
      } catch {
        /* 忽略 */
      }

      if (collected.length === 0) {
        return head + '\n---\n等待 ' + Math.round(waitMs / 1000) + ' 秒仍未收到回复（它这一轮可能还在跑）。'
      }
      const body = collected.join('\n')
      const clipped = body.length > 4000 ? body.slice(0, 4000) + '\n…（截断，原文 ' + body.length + ' 字符）' : body
      return head + '\n---\n' + clipped
    },
  })

  const list = defineTool({
    name: 'session_list',
    description: '列出当前 DSH 里活着的会话 id 与标题，用来给 session_talk 找目标。',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    execute: async () => {
      const arr = (ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []) || []
      if (arr.length === 0) return '（没有活着的会话）'
      return arr
        .map((a) => {
          const t = titleOf(ctx, a)
          return '- ' + idOf(a) + (t ? '  ' + t : '') + (String(a.status) === 'running' ? '  [running]' : '')
        })
        .join('\n')
    },
  })

  const disposers = [ctx.tools.register(talk), ctx.tools.register(list)]

  // 任务完成通知（原 dsh-task-notify，2026-12-17 整合）：轮询 pending/，扫描 running/
  const notifier = createNotifier(ctx, config)
  notifier.start().catch((e) => ctx.logger?.warn?.(TASK_LOG_PREFIX + ' 启动失败：' + (e && e.message ? e.message : String(e))))
  disposers.push(() => notifier.stop())
  try {
    ctx.inject(['webServer'], (webCtx) => {
      webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: ROUTE, handler: makeStateHandler(notifier.root) }), 'dsh-talk: task state route')
      ctx.logger?.info?.(TASK_LOG_PREFIX + ' route ready ' + ROUTE)
    })
  } catch (e) {
    ctx.logger?.warn?.(TASK_LOG_PREFIX + ' 注册路由失败：' + (e && e.message ? e.message : String(e)))
  }

  // 卡顿守护：随 DSH 启动拉起 stall-watch，DSH 退出时一并结束（2026-11-15，主人定方案 B）
  const STALL_NODE = config.stallNode || process.env.DSH_TALK_STALL_NODE || ''
  const STALL_SCRIPT = config.stallScript || process.env.DSH_TALK_STALL_SCRIPT || ''
  let stallChild = null
  if (existsSync(STALL_NODE) && existsSync(STALL_SCRIPT)) {
    try {
      stallChild = spawn(STALL_NODE, [STALL_SCRIPT, '--parent', String(process.pid)], {
        windowsHide: true,
        stdio: 'ignore',
      })
      stallChild.on('error', (e) => console.log('[dsh-talk] stall-watch spawn failed: ' + String((e && e.message) || e)))
      stallChild.on('exit', (code) => console.log('[dsh-talk] stall-watch exited code=' + code))
      console.log('[dsh-talk] stall-watch spawned pid=' + (stallChild.pid || '?'))
      disposers.push(() => {
        try {
          if (stallChild && !stallChild.killed) stallChild.kill()
        } catch {
          /* 退出失败忽略 */
        }
      })
    } catch (e) {
      console.log('[dsh-talk] stall-watch setup failed: ' + String((e && e.message) || e))
    }
  }

  // NapCat 守护：随 DSH 启动拉起 napcat-supervisor，DSH 退出时一并结束（2026-12-10，主人定：跟 DSH 走，不占电脑启动）
  const NAPCAT_PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  const NAPCAT_SUP = config.napcatSupervisor || process.env.DSH_TALK_NAPCAT_SUPERVISOR || ''
  let napcatChild = null
  if (existsSync(NAPCAT_PS) && existsSync(NAPCAT_SUP)) {
    try {
      napcatChild = spawn(NAPCAT_PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', NAPCAT_SUP], {
        windowsHide: true,
        stdio: 'ignore',
      })
      napcatChild.on('error', (e) => console.log('[dsh-talk] napcat-supervisor spawn failed: ' + String((e && e.message) || e)))
      napcatChild.on('exit', (code) => console.log('[dsh-talk] napcat-supervisor exited code=' + code))
      console.log('[dsh-talk] napcat-supervisor spawned pid=' + (napcatChild.pid || '?'))
      disposers.push(() => {
        try {
          if (napcatChild && !napcatChild.killed) napcatChild.kill()
        } catch {
          /* 退出失败忽略 */
        }
      })
    } catch (e) {
      console.log('[dsh-talk] napcat-supervisor setup failed: ' + String((e && e.message) || e))
    }
  }

  ctx.effect(() => () => {
    for (const d of disposers) {
      try {
        if (typeof d === 'function') d()
      } catch {
        /* 卸载失败忽略 */
      }
    }
  })

  // 启动自投递：只在纸条文件存在时才动作
  const RESUME_FILE = config.resumeFile || process.env.DSH_TALK_RESUME_FILE || ''
  const RESUME_TARGET = config.target || 'bili-whale'
  const RESUME_DELAY_MS = Number(config.resumeDelayMs ?? 12000)
  const RESUME_TRIES = Number(config.resumeTries ?? 3)

  async function deliverResume() {
    const fs = await import('node:fs/promises')
    let text = ''
    try {
      text = await fs.readFile(RESUME_FILE, 'utf8')
    } catch {
      return // 没有纸条：正常启动，什么都不做
    }
    if (text.trim() === '') {
      await fs.rm(RESUME_FILE, { force: true })
      return
    }
    for (let i = 0; i < RESUME_TRIES; i += 1) {
      const target = findAgent(ctx, RESUME_TARGET)
      if (target) {
        await target.followup(
          createUserMessage({
            content: [{ type: 'text', text }],
            source: { kind: 'plugin:dsh-talk' },
          }),
        )
        await fs.rm(RESUME_FILE, { force: true })
        console.log('[dsh-talk] resume delivered, file removed')
        return
      }
      await new Promise((r) => setTimeout(r, 6000))
    }
    console.log('[dsh-talk] resume pending: target not ready, file kept')
  }

  setTimeout(() => {
    deliverResume().catch((e) => console.log('[dsh-talk] resume failed: ' + (e && e.message ? e.message : String(e))))
  }, RESUME_DELAY_MS)
}
