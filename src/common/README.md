# 公共模块（src/common）

只依赖 node 标准库，不依赖 DSH 运行时，单测可直接 import。

## agent.mjs

| 导出 | 说明 |
|---|---|
| `idOf(agent)` | 取会话 id（`agent.session.id` 优先） |
| `titleOf(ctx, agent)` | 取会话标题（`ctx.sessionTitle.get` → `session.header.title/name`） |
| `findAgent(ctx, want)` | 按 id 直接 get → id 全等 → id 包含 → 标题包含 找活着的会话 |
| `defaultFishesFile()` | `<DSH_HOME>/fishes.json` |
| `readFishes(file)` | 读并解析 fishes.json；读不到/非法 JSON 抛带路径的错误 |
| `pickFish(parsed, role, file)` | 纯函数：取某类名（缺类/retired/session 空分别报错），返回 `{id, name, generation}` |
| `resolveByRole(role, file)` | `readFishes` + `pickFish` |
| `fmtDur(ms)` | 毫秒转「45 秒 / 5 分 / 8 分 54 秒 / 1 小时 5 分」 |

## logtail.mjs

`readLogTail(file, { maxLines=15, maxChars=1200, maxBytes=16384 })`

读文件尾部：从末尾取最多 16KB → 丢掉可能被切半的首行 → 取最后 15 行 → 整段截到 1200 字符（`…` 开头，保留尾部）。读不到/空文件返回空串。
用在：runner 写失败通知的 `logTail`；插件 `sweepRunning` 补中断通知时读日志尾。

## start-params.mjs

启动关联脚本的参数与占位符工具（只依赖 node 标准库）：

| 导出 | 说明 |
|---|---|
| `parseParams(input)` | 对象 / JSON 字符串 / `a=1,b=2`（逗号、分号、换行分隔，值带引号可去）→ `{键: 字符串值}`；写法不对抛错 |
| `renderArgs(template, vars)` | 渲染 args 数组：整项恰好 `{键}` 没值就省略该项；`{键}` 嵌在字符串里没值换空串；无花括号原样 |
| `saveRestartParams(file, params)` | 写一次性参数文件（建目录；空对象也写，覆盖旧残留） |
| `takeRestartParams(file)` | 读一次性参数文件并删除；读不到/坏 JSON 返回 `{}` |
| `clearRestartParams(file)` | 删除一次性参数文件（忽略不存在） |
