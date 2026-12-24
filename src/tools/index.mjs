/**
 * 工具模块：dsh-talk 提供给 DSH 的全部工具都在这里汇总、注册。
 * 人读的说明在 src/tools/README.md；新增工具时两处一起改（TOOL_CATALOG + README）。
 *
 * 注册分两种：
 *   - createTools(ctx, config)：全局工具（session_talk / session_list），不需要知道当前会话。
 *   - createAgentTools(agent, ctx, config)：按 agent 挂的工具（run_long_task / restart_dsh），
 *     需要闭包当前会话 id（同 dsh-context-replace 的做法：agent.ctx.tools.register）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createTalkTools } from '../deliver/talk.mjs'
import { idOf, resolveByRole } from '../common/agent.mjs'
import { resolveConfig } from '../config/config.mjs'
import { startLongTask } from '../extend/notify-run.mjs'
import { scheduleRestart } from '../extend/restart.mjs'
import { parseParams } from '../common/start-params.mjs'

/** 工具总表（给文档 / 自检用）：name、所属模块、实现文件、一句话说明、参数。 */
export const TOOL_CATALOG = [
  {
    name: 'session_talk',
    module: 'deliver',
    file: 'src/deliver/talk.mjs',
    summary: '往另一个 DSH 会话投递一条用户消息，可等它回完把回复带回来',
    params: 'to? / session? / message / queue? / steer? / wait? / waitMs?',
  },
  {
    name: 'session_list',
    module: 'deliver',
    file: 'src/deliver/talk.mjs',
    summary: '列出当前活着的会话 id 与标题（running 标记）',
    params: '无',
  },
  {
    name: 'run_long_task',
    module: 'extend',
    file: 'src/extend/notify-run.mjs',
    summary: '启动耗时不确定的后台任务（配音/渲染/构建/下载等）并自动把结果通知回来',
    params: 'command / label? / note? / cwd? / timeoutSec? / to? / session?',
  },
  {
    name: 'restart_dsh',
    module: 'extend',
    file: 'src/extend/restart.mjs',
    summary: '安排延迟重启 DSH，立刻返回多少秒后重启；纸条醒来后投回执行重启的会话（或 deliverSid）',
    params: 'delaySec? / force? / paper? / deliverSid? / params?',
  },
]

const TEXT_OUT = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }

export function createTools(ctx, config = {}) {
  return [...createTalkTools(ctx, config, defineTool)]
}

/** 按 agent 挂的工具：闭包当前会话 id（长任务通知投回自己、重启纸条投回执行者都靠它）。 */
export function createAgentTools(agent, ctx, config = {}) {
  const sid = idOf(agent)
  const sessionCwd = () => {
    try {
      const s = agent && agent.session
      return String((s && (s.cwd || s.workdir || s.workingDirectory)) || '')
    } catch {
      return ''
    }
  }

  const runLongTask = defineTool({
    name: 'run_long_task',
    description:
      '启动耗时不确定的后台任务并自动通知结果（dsh-talk）。凡是耗时长、估不准的任务——可能要 1 分钟，也可能两三分钟乃至几十分钟——需要隔一段时间看一次结果的，都用它：视频渲染、配音合成、构建打包、批量下载/转换、装依赖等。' +
      '任务脱离当前进程运行，本回合立刻结束；结束后 dsh-talk 自动把结果作为一条消息投回当前会话（成功/失败/超时、退出码、耗时、失败原因和日志尾），不会像普通后台作业那样被忘掉，也不占住当前回合。' +
      '只有几秒就能跑完的短命令直接跑即可，不要用这个（会多一次通知往返）。命令按系统 shell（Windows 为 cmd.exe）解释；PowerShell 专用语法请先写成脚本再跑（如 powershell -NoProfile -File xxx.ps1 或 node xxx.mjs）。',
    parameters: {
      command: {
        type: 'string',
        required: true,
        description: '要执行的命令（整条命令文本，按 cmd 语法；例如 node mvmade\\video-ctx-v2\\build.mjs）',
      },
      label: { type: 'string', description: '任务标签，显示在通知里（默认取命令开头一段）' },
      note: { type: 'string', description: '完成后通知里附的一句话备注（给下一轮提示，例如「渲染完，下一步 compose 合成 final.mp4」）' },
      cwd: { type: 'string', description: '任务工作目录（默认当前会话的工作目录）' },
      timeoutSec: { type: 'number', description: '超时秒数，到点杀进程树并通知；默认 0 不超时' },
      to: { type: 'string', description: '完成通知投给哪个会话：类名 core / tech / search / subject / test（从 fishes.json 解析）；默认投回当前会话' },
      session: { type: 'string', description: '完成通知投给哪个会话：会话 id 或标题关键字；默认当前会话。给了 to 就忽略 session' },
    },
    output: TEXT_OUT,
    isConcurrencySafe: () => true,
    execute: async (args) => {
      try {
        const c = resolveConfig(config)
        const command = String(args.command || '').trim()
        if (command === '') throw new Error('command 不能为空')
        let target = sid
        if (args.to && String(args.to).trim() !== '') {
          target = (await resolveByRole(String(args.to).trim(), c.fishesFile)).id
        } else if (args.session && String(args.session).trim() !== '') {
          target = String(args.session).trim()
        }
        if (!target) throw new Error('不知道通知投给谁：当前会话 id 取不到，请给 to 或 session')
        const timeoutSec = Number(args.timeoutSec) > 0 ? Number(args.timeoutSec) : 0
        const r = startLongTask(
          {
            session: target,
            label: String(args.label || '').trim(),
            note: String(args.note || ''),
            cmd: [command],
            shell: true,
            cwd: String(args.cwd || '').trim() || sessionCwd(),
            timeoutSec,
          },
          { config, nodePath: c.nodePath },
        )
        return (
          '已启动长任务 ' + r.id + '（' + r.label + '）\n日志：' + r.logPath +
          '\n完成后 dsh-talk 会自动把结果投回会话 ' + r.session + '；本回合可以结束等自动通知。'
        )
      } catch (e) {
        return '启动长任务失败：' + ((e && e.message) || e)
      }
    },
  })

  const restartDsh = defineTool({
    name: 'restart_dsh',
    description:
      '安排延迟重启 DSH（dsh-talk）：调用后启动重启脚本，N 秒后关闭并重新拉起 DSH，立即返回「N 秒后重启」。' +
      '重启会打断所有会话正在跑的任务；按规则重启权只在主会话，其它会话需要重发 ASK 给主会话（工具本身不做权限拦截）。' +
      '调用前先确认已经告知主人；调用后可利用剩余延迟把本回合回复发完。会写一张重启纸条（默认路径，零配置可用）：不传 paper 就写一句默认的「重启完成，继续之前的工作」，醒来后由自投递投回执行本工具的会话（或 deliverSid 指定的会话）。' +
      '重启后 DSH 起来时会按配置的 startScripts 拉起关联脚本；params 可给这些脚本填 {键} 占位符（只用于这一次启动）。',
    parameters: {
      delaySec: { type: 'number', description: '多少秒后重启（默认 75，最小 10；要留够时间把本回合回复发完）' },
      force: { type: 'boolean', description: 'true=直接强杀进程（默认 true）；false=先尝试优雅关闭，20 秒没退出则中止' },
      paper: { type: 'string', description: '可选：重启纸条内容（醒来后投回执行重启的会话，或 deliverSid 指定的会话）。不传或为空就写默认的「[重启完成] DSH 已重新启动，继续之前的工作。」' },
      deliverSid: {
        type: 'string',
        description:
          '可选：重启后纸条投给哪个会话的 sid。为空（默认）就投给执行本工具的当前会话；非空按传入的 sid 投。只对这次重启有效（写一次性文件，启动时读一次就删，覆盖 resume.target）。',
      },
      params: {
        type: 'string',
        description:
          '可选：传给重启后启动的关联脚本（配置 startScripts）的占位符参数，用来填 args 里的 {键}。写法 a=1,b=2 或 JSON 对象 {"a":"1","b":"2"}；只用于这一次重启后的启动，用完就清掉。',
      },
    },
    output: TEXT_OUT,
    isConcurrencySafe: () => false,
    execute: async (args) => {
      try {
        const c = resolveConfig(config)
        const params = parseParams(args.params)
        const deliverSid = String(args.deliverSid || '').trim() || sid
        const r = scheduleRestart(c.restart, {
          delaySec: args.delaySec,
          force: args.force,
          paper: args.paper,
          paperFile: c.resume.file,
          deliverSid,
          resumeTargetFile: c.restart.resumeTargetFile,
          params,
          paramsFile: c.restart.paramsFile,
        })
        const lines = [
          '已安排 ' + r.delaySec + ' 秒后重启（计时从此刻开始；脚本 ' + r.script + '）。请在这 ' + r.delaySec + ' 秒内把本回合的回复发完。',
        ]
        if (r.paperFile) lines.push('重启纸条已写入：' + r.paperFile)
        if (r.deliverSid) lines.push('重启后纸条投递目标：' + r.deliverSid + (r.paperFile ? '' : '（这次没写纸条）'))
        const paramKeys = Object.keys(params)
        if (paramKeys.length > 0) {
          lines.push('启动脚本参数：' + paramKeys.map((k) => k + '=' + params[k]).join(', ') + '（这次重启后的启动用一次，用完清掉）')
        }
        return lines.join('\n')
      } catch (e) {
        return '重启未安排：' + ((e && e.message) || e)
      }
    },
  })

  return [runLongTask, restartDsh]
}
