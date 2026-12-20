/**
 * 扩展模块 · 自投递：DSH 启动后延迟 delayMs 读 resume 纸条文件（resume.md），
 * 作为一条用户消息投给 target 会话（agent.followup），投成功后删掉纸条。
 * 投给谁：重启工具（restart_dsh）留下的一次性投递目标文件优先（读一次就删，空=执行重启的会话）；
 * 没有这个文件就用 resume.target；都没有就不投（保留纸条，打日志）。
 * 纸条路径默认 <DSH_HOME>/dsh-talk/resume.md（零配置就能用）；纸条不存在/为空什么都不做。
 */
import fsp from 'node:fs/promises'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { findAgent } from '../common/agent.mjs'
import { resolveConfig } from '../config/config.mjs'
import { takeRestartTarget } from './restart.mjs'

export function scheduleResume(ctx, config = {}) {
  const { resume, restart } = resolveConfig(config)
  const file = resume.file
  const fallbackTarget = resume.target
  const targetFile = restart.resumeTargetFile
  const delayMs = resume.delayMs
  const tries = resume.tries
  let timer = null
  let disposed = false

  async function deliverResume() {
    // 重启工具留下的一次性投递目标：不管这次有没有纸条都读一次就删，避免残留到下回
    const deliverTarget = takeRestartTarget(targetFile)
    if (!file) return // 没配纸条路径：不启用
    let text = ''
    try {
      text = await fsp.readFile(file, 'utf8')
    } catch {
      return // 没有纸条：正常启动，什么都不做
    }
    if (text.trim() === '') {
      await fsp.rm(file, { force: true })
      return
    }
    const targetWant = deliverTarget || fallbackTarget
    if (!targetWant) {
    console.log('[dsh-talk] resume skipped: target not configured (resume.target), file kept')
      return
    }
    for (let i = 0; i < tries; i += 1) {
      if (disposed) return
      const target = findAgent(ctx, targetWant)
      if (target) {
        await target.followup(
          createUserMessage({
            content: [{ type: 'text', text }],
            source: { kind: 'plugin:dsh-talk' },
          }),
        )
        await fsp.rm(file, { force: true })
        console.log('[dsh-talk] resume delivered, file removed')
        return
      }
      await new Promise((r) => setTimeout(r, 6000))
    }
    console.log('[dsh-talk] resume pending: target not ready, file kept')
  }

  timer = setTimeout(() => {
    deliverResume().catch((e) => console.log('[dsh-talk] resume failed: ' + (e && e.message ? e.message : String(e))))
  }, delayMs)

  return () => {
    disposed = true
    if (timer) clearTimeout(timer)
  }
}
