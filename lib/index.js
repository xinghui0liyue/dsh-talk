/**
 * dsh-talk 插件入口（薄层）：只做装配，功能都在 src 各模块里。
 *
 * 模块地图：src\README.md ｜ 设计与数据流：docs\DESIGN.md ｜ 工具清单：src\tools\README.md
 *   src\config\    配置层（默认值）
 *   src\common\    公共（会话定位 / fishes 解析 / 日志尾）
 *   src\deliver\   投递模块（session_talk / session_list）
 *   src\extend\    扩展模块（resume 自投递 / 启动关联脚本 / 重启脚本 / 长任务通知）
 *   src\tools\     工具模块（工具总表与注册）
 */
import { createTools, createAgentTools } from '../src/tools/index.mjs'
import { idOf } from '../src/common/agent.mjs'
import { createNotifier, makeStateHandler, ROUTE, TASK_LOG_PREFIX } from '../src/extend/task-notify.mjs'
import { startDaemons } from '../src/extend/daemons.mjs'
import { scheduleResume } from '../src/extend/resume.mjs'

export { createNotifier, renderBatch, readRunningTasks, makeStateHandler, defaultDir, ROUTE, TASK_LOG_PREFIX } from '../src/extend/task-notify.mjs'

export const name = 'dsh-talk'
export const Config = undefined
export const inject = ['agents', 'tools']

export function apply(ctx, config = {}) {
  const disposers = []

  // 工具模块：session_talk / session_list
  for (const tool of createTools(ctx, config)) {
    const d = ctx.tools.register(tool)
    if (typeof d === 'function') disposers.push(d)
  }

  // 工具模块 · 按 agent 挂的工具：run_long_task / restart_dsh（闭包当前会话 id）
  // 同 dsh-context-replace 的做法：agent.ctx.tools.register + agent/created 事件。
  const MOUNT_KEY = Symbol.for('dsh-talk.mountedAgentTools')
  const mountedAgents = new Set()
  const mountAgentTools = (agent) => {
    try {
      const sid = idOf(agent)
      if (!sid || mountedAgents.has(agent)) return
      mountedAgents.add(agent)
      const prev = agent[MOUNT_KEY]
      if (Array.isArray(prev)) {
        for (const d of prev) {
          try {
            if (typeof d === 'function') d()
          } catch {
            /* 忽略 */
          }
        }
      }
      const mine = []
      if (agent.ctx && agent.ctx.tools && typeof agent.ctx.tools.register === 'function') {
        for (const t of createAgentTools(agent, ctx, config)) {
          try {
            const d = agent.ctx.tools.register(t)
            if (typeof d === 'function') mine.push(d)
          } catch (e) {
            ctx.logger?.warn?.('[dsh-talk] 注册工具 ' + (t && t.name) + ' 失败：' + ((e && e.message) || e))
          }
        }
      }
      agent[MOUNT_KEY] = mine
      disposers.push(() => {
        for (const d of mine) {
          try {
            if (typeof d === 'function') d()
          } catch {
            /* 忽略 */
          }
        }
        if (agent[MOUNT_KEY] === mine) delete agent[MOUNT_KEY]
      })
    } catch (e) {
      ctx.logger?.warn?.('[dsh-talk] 挂 agent 工具失败：' + ((e && e.message) || e))
    }
  }
  try {
    for (const a of (ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []) || []) mountAgentTools(a)
  } catch (e) {
    ctx.logger?.warn?.('[dsh-talk] 列 agent 失败：' + ((e && e.message) || e))
  }
  try {
    ctx.on('agent/created', (payload) => {
      if (payload && payload.agent) mountAgentTools(payload.agent)
    })
  } catch (e) {
    ctx.logger?.warn?.('[dsh-talk] 监听 agent/created 失败：' + ((e && e.message) || e))
  }
  disposers.push(() => {
    mountedAgents.clear()
  })

  // 扩展模块 · 长任务通知：轮询 pending/、扫 running/ 补中断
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

  // 扩展模块 · 启动关联脚本（配置了才起）+ 启动自投递
  disposers.push(startDaemons(ctx, config))
  disposers.push(scheduleResume(ctx, config))

  ctx.effect(() => () => {
    for (const d of disposers) {
      try {
        if (typeof d === 'function') d()
      } catch {
        /* 卸载失败忽略 */
      }
    }
  })
}
