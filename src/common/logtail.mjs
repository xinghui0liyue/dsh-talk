/**
 * 公共模块：读日志文件尾部（失败通知里附「日志尾」用）。
 * 只依赖 node 标准库，可被 runner（独立进程）和插件（sweepRunning 补中断）共用。
 */
import fs from 'node:fs'

export const LOG_TAIL_LINES = 15
export const LOG_TAIL_CHARS = 1200
const LOG_TAIL_BYTES = 16384

/**
 * 读 file 的尾部：最多最后 maxBytes 字节 → 最后 maxLines 行 → 整段截到 maxChars 字符（保留尾部）。
 * 读不到 / 空文件返回 ''。
 */
export function readLogTail(file, opts = {}) {
  const maxLines = opts.maxLines ?? LOG_TAIL_LINES
  const maxChars = opts.maxChars ?? LOG_TAIL_CHARS
  const maxBytes = opts.maxBytes ?? LOG_TAIL_BYTES
  if (!file) return ''
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size === 0) return ''
    const start = Math.max(0, st.size - maxBytes)
    const len = st.size - start
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(file, 'r')
    try {
      fs.readSync(fd, buf, 0, len, start)
    } finally {
      fs.closeSync(fd)
    }
    let text = buf.toString('utf8').replace(/\r\n/g, '\n')
    let lines = text.split('\n')
    if (start > 0 && lines.length > 0) lines = lines.slice(1) // 截断可能切在行中间，丢掉残行
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    lines = lines.slice(-maxLines)
    text = lines.join('\n')
    if (text.length > maxChars) text = '…' + text.slice(-maxChars)
    return text
  } catch {
    return ''
  }
}
