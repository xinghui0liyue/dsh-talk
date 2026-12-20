/**
 * 投递模块：会话间直投（session_talk）与会话列表（session_list），两个工具在这个文件里。
 *
 * 通道：目标会话的 agent.followup / agent.steer（createUserMessage，source.kind='plugin:dsh-talk'），
 * 相当于有人在那头按下回车开一轮。工具定义由 tools 模块汇总注册。
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { idOf, titleOf, findAgent, resolveByRole, activateAgent } from '../common/agent.mjs'

const DEFAULT_WAIT_MS = 120000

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

/**
 * @param ctx DSH 插件上下文
 * @param config 插件配置（denySelf、fishesFile）
 * @param defineTool DSH 的 defineTool（由 tools 模块传入）
 * @returns [session_talk, session_list]
 */
export function createTalkTools(ctx, config = {}, defineTool) {
  const denySelf = config.denySelf !== false

  const talk = defineTool({
    name: 'session_talk',
    description:
      '往另一个 DSH 会话里投递一条用户消息，让那个会话开一轮（走 agent.followup，相当于有人在那头按下回车）。' +
      '默认等它这一轮跑完并把回复带回来（wait=false 可只投递不等待）。不需要切换窗口。' +
      'session 传会话 id 或标题关键字；目标会话休眠（没加载进内存）时，给完整会话 id（或 to 类名）会自动激活再投递。',
    parameters: {
      to: {
        type: 'string',
        description:
      '按类名投递：core / tech / search / subject / test。会话 id 从 fishes.json 解析（默认 <DSH_HOME>/fishes.json，可用配置 fishesFile 覆盖）。给了 to 就忽略 session。',
      },
      session: {
        type: 'string',
        description: '目标会话：session id（如 session-xxxx，休眠的会话会自动激活）或标题关键字（如「核心鱼」，只能匹配已加载的会话）。不传 to 时必填。',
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

      let target = findAgent(ctx, want)
      let didActivate = false
      let activateReason = ''
      if (!target) {
        const act = await activateAgent(ctx, want)
        if (act.agent) {
          target = findAgent(ctx, act.id || idOf(act.agent)) || act.agent
          didActivate = true
        } else {
          activateReason = act.reason || ''
        }
      }
      if (!target) {
        const list = (ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []) || []
        const names = list.map((a) => idOf(a) + (titleOf(ctx, a) ? '（' + titleOf(ctx, a) + '）' : '')).join('、')
        const label = roleInfo ? '「' + (roleInfo.name) + '」→ ' + want : '「' + want + '」'
        const hint = roleInfo
          ? '绑定表里写的是这个 id，自动激活失败（' + (activateReason || '原因未知') + '）——核对这个 id 是否存在，或者改 fishes.json。'
          : '（自动激活失败：' + (activateReason || '原因未知') + '；标题只能匹配已加载的会话，传完整会话 id 可自动激活）'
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
      const actTag = didActivate ? '（休眠会话已自动激活）' : ''
      const head = roleTag + (useSteer ? '已插话（下一步送达）到 ' : '已投递到 ') + targetId + (title ? '（' + title + '）' : '') + actTag + '，长度 ' + text.length + ' 字'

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

  return [talk, list]
}
