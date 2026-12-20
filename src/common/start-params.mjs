/**
 * 启动脚本的参数工具（纯函数 + 一个一次性状态文件）：
 *   - parseParams(input)         restart_dsh 的 params 字符串/对象 → {键: 字符串值}
 *   - renderArgs(template, vars) 把 args 数组里的 {键} 占位符换成值（整项占位符没值就省掉这一项）
 *   - saveRestartParams / takeRestartParams / clearRestartParams
 *                                重启前写参数，DSH 启动时读一次就删（只用于那一次启动）
 * 只依赖 node 标准库，单测可直接 import。
 */
import fs from 'node:fs'
import path from 'node:path'

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/**
 * 归一化参数：
 *   - 对象 { a: 1, b: 'x' } → { a: '1', b: 'x' }（null/undefined 跳过）
 *   - 字符串 JSON 对象 '{"a":"1"}' → 同上
 *   - 字符串 'a=1,b=2' 或 'a=1;b=2'（逗号/分号/换行分隔）→ { a: '1', b: '2' }
 *   - 空/null/undefined → {}
 * 写法不对抛 Error。
 */
export function parseParams(input) {
  const out = {}
  if (input === undefined || input === null || input === '') return out
  if (isPlainObject(input)) {
    for (const [k, v] of Object.entries(input)) {
      if (v === undefined || v === null) continue
      const key = String(k).trim()
      if (key === '') continue
      out[key] = String(v)
    }
    return out
  }
  if (Array.isArray(input)) throw new Error('params 必须是对象或 key=value 字符串')
  const s = String(input).trim()
  if (s === '') return out
  if (s.startsWith('{')) {
    let obj
    try {
      obj = JSON.parse(s)
    } catch (e) {
      throw new Error('params 不是合法 JSON：' + ((e && e.message) || e))
    }
    if (!isPlainObject(obj)) throw new Error('params 必须是 JSON 对象，例如 {"a":"1","b":"2"}')
    return parseParams(obj)
  }
  for (const part of s.split(/[,;，；\r\n]+/)) {
    const t = part.trim()
    if (t === '') continue
    const i = t.indexOf('=')
    if (i <= 0) throw new Error('params 写法不对（要 key=value 或 JSON 对象）：' + t)
    const key = t.slice(0, i).trim()
    let val = t.slice(i + 1).trim()
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

/**
 * 渲染 args 模板。template 是字符串数组（也接受单个字符串）。vars 是已合并的变量表
 * （调用方把内建变量如 parent、工具传的 params、该项 defaults 合好）。
 *   - 一整项恰好是 {键} 且没有值 → 这一项省略（不传空参数）
 *   - {键} 嵌在字符串里（如 --level={level}）→ 没值时换成空串
 *   - 参数里没有花括号 → 原样保留
 */
export function renderArgs(template, vars = {}) {
  const list = Array.isArray(template) ? template : template === undefined || template === null || template === '' ? [] : [template]
  const v = vars && typeof vars === 'object' ? vars : {}
  const out = []
  for (const raw of list) {
    const s = String(raw)
    const whole = /^\{([^{}]+)\}$/.exec(s)
    if (whole) {
      const key = whole[1].trim()
      if (v[key] !== undefined && v[key] !== null) out.push(String(v[key]))
      continue
    }
    out.push(
      s.replace(/\{([^{}]+)\}/g, (_m, k) => {
        const val = v[String(k).trim()]
        return val === undefined || val === null ? '' : String(val)
      }),
    )
  }
  return out
}

/** 写一次性参数文件（先建目录）；哪怕 params 是空对象也写，用来覆盖旧残留。 */
export function saveRestartParams(file, params) {
  const f = String(file || '').trim()
  if (f === '') return false
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify(isPlainObject(params) ? params : {}), 'utf8')
  return true
}

/** 读一次性参数文件并删除；读不到/坏 JSON 返回 {}。 */
export function takeRestartParams(file) {
  const f = String(file || '').trim()
  if (f === '') return {}
  try {
    const text = fs.readFileSync(f, 'utf8')
    fs.rmSync(f, { force: true })
    const obj = JSON.parse(text)
    return isPlainObject(obj) ? obj : {}
  } catch {
    return {}
  }
}

/** 删除一次性参数文件（忽略不存在）。 */
export function clearRestartParams(file) {
  const f = String(file || '').trim()
  if (f === '') return
  try {
    fs.rmSync(f, { force: true })
  } catch {
    /* 忽略 */
  }
}
