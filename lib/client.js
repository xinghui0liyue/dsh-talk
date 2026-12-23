// dsh-talk — 浏览器半侧：输入框下方的「运行中后台任务」列表。
// 协议：window.__ModuleLoader__.load 注册 factory，返回 { apply, inject }。
// 数据面：同源 fetch 到 Host 半侧（dsh-talk）注册的 /task-notify/state?session=<sid>。
window.__ModuleLoader__.load({
  id: '@local/dsh-talk',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    const ROUTE = '/task-notify/state'
    const COLOR = {
      text: 'var(--dsw-alias-label-primary, #e6e6e6)',
      secondary: 'var(--dsw-alias-label-secondary, #b4b4b4)',
      caption: 'var(--dsw-alias-label-caption, #8b8b8b)',
      border: 'var(--dsw-alias-border-l2, #3a3a3a)',
      panel: 'var(--dsw-specific-input-major, #1e1e1e)',
      accent: 'var(--dsw-alias-state-business-primary, #4d6bfe)',
    }

    function fmtDur(ms) {
      if (!Number.isFinite(ms) || ms < 0) return '0 秒'
      const s = Math.floor(ms / 1000)
      if (s < 60) return s + ' 秒'
      const m = Math.floor(s / 60)
      const r = s % 60
      if (m < 60) return r ? m + ' 分 ' + r + ' 秒' : m + ' 分'
      const hh = Math.floor(m / 60)
      const rm = m % 60
      return rm ? hh + ' 小时 ' + rm + ' 分' : hh + ' 小时'
    }

    function elapsed(t, now) {
      const start = Date.parse(t.startedAt || '')
      return Number.isFinite(start) ? now - start : 0
    }

    function TaskDock(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : undefined
      const [tasks, setTasks] = React.useState([])
      const [open, setOpen] = React.useState(false)
      const [now, setNow] = React.useState(Date.now())
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        if (!sessionId) return undefined
        let disposed = false
        const refresh = async () => {
          try {
            const res = await fetch(ROUTE + '?session=' + encodeURIComponent(sessionId), {
              headers: { accept: 'application/json' },
              credentials: 'same-origin',
            })
            if (!res.ok) throw new Error('HTTP ' + res.status)
            const data = await res.json()
            if (disposed) return
            setTasks(Array.isArray(data?.tasks) ? data.tasks : [])
            setError('')
          } catch (e) {
            if (!disposed) setError(e && e.message ? e.message : String(e))
          }
        }
        refresh()
        const t = setInterval(refresh, 2000)
        return () => {
          disposed = true
          clearInterval(t)
        }
      }, [sessionId])

      React.useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(t)
      }, [])

      if (tasks.length === 0) return null

      const oldest = tasks[0]
      const label = tasks
        .map((t) => t.label || t.id)
        .filter(Boolean)
        .join('、')
      const summary = '⏳ 后台任务 ' + tasks.length + ' 个运行中：' + label + ' · 已跑 ' + fmtDur(elapsed(oldest, now)) + (open ? ' ▴' : ' ▾')

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', margin: '4px 0' } },
        h(
          'button',
          {
            type: 'button',
            onClick: () => setOpen((v) => !v),
            title: '点击展开/收起运行中任务',
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: 'none',
              borderRadius: 999,
              padding: '2px 10px',
              background: 'color-mix(in srgb, ' + COLOR.accent + ' 14%, transparent)',
              color: COLOR.text,
              font: 'inherit',
              fontSize: 12,
              lineHeight: '20px',
              cursor: 'pointer',
            },
          },
          summary,
        ),
        open
          ? h(
              'div',
              {
                style: {
                  width: '100%',
                  maxWidth: 760,
                  border: '1px solid ' + COLOR.border,
                  borderRadius: 10,
                  background: COLOR.panel,
                  padding: '8px 12px',
                  color: COLOR.text,
                  fontSize: 12,
                  lineHeight: '18px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                },
              },
              tasks.map((t) =>
                h(
                  'div',
                  { key: t.id },
                  h(
                    'div',
                    { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' } },
                    h('span', { style: { fontWeight: 600 } }, t.label || t.id),
                    h('span', { style: { color: COLOR.caption } }, t.id + ' · 已跑 ' + fmtDur(elapsed(t, now))),
                  ),
                  t.note ? h('div', { style: { color: COLOR.secondary } }, '备注：' + t.note) : null,
                  t.log
                    ? h(
                        'div',
                        { style: { color: COLOR.caption, fontFamily: 'monospace', wordBreak: 'break-all' } },
                        '日志：' + t.log,
                      )
                    : null,
                ),
              ),
            )
          : null,
      )
    }

    const inject = ['slots']

    function apply(ctx) {
      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'dsh-talk-task',
            order: 41,
            inject: (sessionId) => ({ sessionId }),
          },
          TaskDock,
        ),
      )
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
