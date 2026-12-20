/**
 * 公共模块：会话定位（id / 标题 / findAgent）+ fishes.json（角色绑定表）解析 + 耗时格式化。
 * deliver / extend 共用；只依赖 node 标准库，可被单测直接 import。
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export function idOf(agent) {
  const s = agent && agent.session
  return String((s && s.id) || (agent && agent.id) || '')
}

export function titleOf(ctx, agent) {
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

/** 找活着的会话：直接按 id 取 → id 全等 → id 包含 → 标题包含。 */
export function findAgent(ctx, want) {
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

/**
 * 激活一个休眠（未加载进内存）的会话：调 host 的 sessionController.resolveAgent(id)。
 * 返回 { agent, id } 或 { agent: undefined, reason }。resolveAgent 只认会话 id（不认标题）；
 * 传进来的可能是 session-xxx 或裸 uuid，两种写法都试一下。
 */
export async function activateAgent(ctx, want) {
  const key = String(want || '').trim()
  if (key === '') return { agent: undefined, reason: '空会话标识' }
  let ctrl
  try {
    ctrl = (ctx && typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined) || (ctx && ctx.sessionController)
  } catch {
    ctrl = undefined
  }
  if (!ctrl || typeof ctrl.resolveAgent !== 'function') return { agent: undefined, reason: 'sessionController 服务不可用' }

  const cands = []
  const push = (v) => {
    if (v && !cands.includes(v)) cands.push(v)
  }
  push(key)
  if (/^session-/i.test(key)) push(key.replace(/^session-/i, ''))
  else push('session-' + key)

  let reason = ''
  for (const id of cands) {
    try {
      const r = await ctrl.resolveAgent(id)
      if (r && r.agent) return { agent: r.agent, id: idOf(r.agent) || id }
      const e = r && r.error
      reason = String((e && (e.code || e.message)) || e || '')
    } catch (e) {
      reason = String((e && (e.code || e.message)) || e || '')
    }
    if (reason && !/not-found/i.test(reason)) break
  }
  return { agent: undefined, reason: reason || 'resolveAgent 没返回 agent' }
}

/** 默认 fishes.json：<DSH_HOME>/fishes.json。 */
export function defaultFishesFile() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'fishes.json')
}

export async function readFishes(file) {
  let raw = ''
  try {
    raw = await fsp.readFile(file, 'utf8')
  } catch (e) {
    throw new Error(
      '读不到绑定表 ' + file + '（' + (e && e.message ? e.message : String(e)) +
        '）。要么建这个文件，要么不用 to，直接在 session 里传会话 id。',
    )
  }
  try {
    return JSON.parse(raw)
  } catch (e) {
    throw new Error('绑定表 ' + file + ' 不是合法 JSON：' + (e && e.message ? e.message : String(e)) + '。去改它。')
  }
}

/** 从 fishes.json 解析结果里取 role；纯函数，便于单测。 */
export function pickFish(parsed, role, file) {
  const fishes = (parsed && parsed.fishes) || {}
  const fish = fishes[role]
  if (!fish) {
    const keys = Object.keys(fishes).join('、') || '（空）'
    throw new Error('fishes.json 里没有「' + role + '」这一类。现有：' + keys + '。去改 ' + file + '。')
  }
  if (String(fish.status || '') === 'retired') {
    throw new Error('「' + role + '」（' + (fish.name || role) + '）已标 retired，不再接活。去改 ' + file + '。')
  }
  const id = String(fish.session || '').trim()
  if (id === '') throw new Error('fishes.json 里「' + role + '」的 session 为空。去补上 ' + file + '。')
  return { id, name: String(fish.name || role), generation: parsed.generation }
}

export async function resolveByRole(role, fishesFile) {
  const file = fishesFile || defaultFishesFile()
  const parsed = await readFishes(file)
  return pickFish(parsed, role, file)
}

export function fmtDur(ms) {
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
