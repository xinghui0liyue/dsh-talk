# 工具模块（src/tools）

展示并汇总 dsh-talk 提供给 DSH 的全部工具。`index.mjs` 里 `TOOL_CATALOG` 是总表（给文档/自检），`createTools(ctx, config)` 负责注册。新增工具时：在对应模块文件里用 `defineTool` 写工具 → 在 `createTools` 里返回它 → 在 `TOOL_CATALOG` 和本文件各加一行。

## 工具总表

| 工具 | 模块 / 文件 | 一句话 |
|---|---|---|
| `session_talk` | 投递 / `src/deliver/talk.mjs` | 往另一个 DSH 会话投递一条用户消息，可等它回完把回复带回来 |
| `session_list` | 投递 / `src/deliver/talk.mjs` | 列出当前活着的会话 id 与标题（running 标记） |
| `run_long_task` | 扩展 / `src/extend/notify-run.mjs` | 启动耗时不确定的后台任务（配音、渲染、构建、下载等，可能 1 分钟也可能更久），结束后自动通知结果 |
| `restart_dsh` | 扩展 / `src/extend/restart.mjs` | 安排延迟重启 DSH，立刻返回「N 秒后重启」；重启纸条默认投回执行重启的会话，可用 `deliverSid` 指定 |

前两个是全局工具（`createTools` → `ctx.tools.register`）；后两个按 agent 挂（`createAgentTools(agent, ctx, config)` → `agent.ctx.tools.register`），闭包当前会话 id（通知投回自己、重启后默认投递目标都靠它）。

## session_talk

往另一个会话投一条用户消息（`agent.followup` / `agent.steer`，`createUserMessage`，`source.kind='plugin:dsh-talk'`），不需要切窗口。

| 参数 | 类型 | 说明 |
|---|---|---|
| `message` | string，必填 | 投递正文（不能为空） |
| `to` | string | 按类名投：`core` / `tech` / `search` / `subject` / `test`，从 fishes.json 解析（`<DSH_HOME>/fishes.json`，或配置 `fishesFile`）。给了 `to` 就忽略 `session` |
| `session` | string | 目标会话 id（如 `session-xxxx`，休眠的会话会自动激活）或标题关键字（只能匹配已加载的会话）。不给 `to` 时必填 |
| `queue` | boolean，默认 false | 目标正在跑回合时允许排队（默认直接报错） |
| `steer` | boolean，默认 false | 目标正在跑回合时用 `agent.steer` 插话：作为下一步输入提交，不排到整轮结束 |
| `wait` | boolean，默认 true | 投递后等目标这一轮跑完并把回复带回来 |
| `waitMs` | number，默认 120000 | 等待上限毫秒 |

返回文本：`已投递到 <id>（标题），长度 N 字`（插话时为 `已插话（下一步送达）到 …`；目标休眠被自动激活时标题后带 `（休眠会话已自动激活）`）；等回复时附 `---` 后的回复正文（超 4000 字符截断并注明原字符数）。限制：不能投给自己（`denySelf !== false`）；目标 `status=running` 且既没 `steer` 也没 `queue` 会报错；找不到会话时，若给的是会话 id（`to` 类名 / `session` 完整 id）会先自动激活再投，自动激活失败才报错并列出现有会话和失败原因（标题只能匹配已加载的会话）。

## session_list

无参数。逐行返回 `- <会话id>  <标题>`，running 的末尾加 `[running]`；没有活着的会话返回「（没有活着的会话）」。

## run_long_task

启动耗时不确定的后台任务并自动通知结果。适用场景写在工具说明里：凡是估不准要多久（可能要 1 分钟，也可能两三分钟到几十分钟）、需要隔一段时间看一次结果的——**视频渲染、配音合成、构建打包、批量下载/转换、装依赖**等都算。任务脱离当前进程运行，本回合立刻结束；结束后 `task-notify` 自动把结果（成功/失败/超时、退出码、耗时、失败原因和日志尾）投回会话。只有几秒的短命令直接跑，不要用这个。

| 参数 | 类型 | 说明 |
|---|---|---|
| `command` | string，必填 | 整条命令文本，按系统 shell（Windows 为 cmd.exe）解释；PowerShell 专用语法写成脚本再跑 |
| `label` | string | 任务标签（默认取命令开头） |
| `note` | string | 完成后通知附带的备注（给下一轮提示） |
| `cwd` | string | 工作目录（默认当前会话的工作目录） |
| `timeoutSec` | number | 超时秒数，到点杀进程树并通知；默认 0 不超时 |
| `to` | string | 完成通知投给哪个类（`core`/`tech`/`search`/`subject`/`test`，从 fishes.json 解析） |
| `session` | string | 完成通知投给哪个会话（id 或标题）；默认当前会话。给了 `to` 就忽略 `session` |

返回：`已启动长任务 <id>（<label>）` + 日志路径 + 提示本回合可以结束。内部调 `startLongTask`（与 CLI `notify-run.mjs` 同一套逻辑）；node.exe 自动探测（配置 → `process.execPath` 是 node → DSH 运行时 node → PATH 里的 node），全找不到才返回「启动长任务失败：…」（配 `nodePath`）。

## restart_dsh

安排延迟重启：调用后以脱离进程启动 `restart-dsh.ps1 -Delay N`，**立刻返回「已安排 N 秒后重启」**，延迟计时从调用那一刻开始（所以默认 75 秒，够把本回合回复发完）。重启会打断所有会话，按会话间规则只有主会话调用重启（工具本身不做权限拦截）。

| 参数 | 类型 | 说明 |
|---|---|---|
| `delaySec` | number | 多少秒后重启（默认 75，最小 10） |
| `force` | boolean | `true` 强杀（默认）；`false` 先优雅关闭，20 秒没退出则中止 |
| `paper` | string | 可选：重启纸条内容，写进 `resume.resumeFile`（默认 `<DSH_HOME>/dsh-talk/resume.md`）。不传或为空就写默认的「[重启完成] DSH 已重新启动，继续之前的工作。」 |
| `deliverSid` | string | 可选：重启后纸条投给哪个会话的 sid。为空（默认）就投给执行本工具的当前会话；非空按传入的 sid 投。只对这次重启有效（写进 `restart.resumeTargetFile`，启动时读一次就删，覆盖 `resume.target`；没有 `paper` 时不起作用） |
| `params` | string | 可选：给重启后启动的关联脚本（`startScripts`）填 `{键}` 占位符的参数，写法 `a=1,b=2` 或 JSON 对象 `{"a":"1","b":"2"}`；只用于这一次重启后的启动（写进 `restart.paramsFile`，启动时读一次就删） |

没有「允许调用重启的会话」配置项：重启权只在主会话是会话间规则（其它会话要重发 ASK 给主会话），工具说明里也这么写。缺省不用配 `restart.exe`（用当前 DSH 进程的 exe）；当前进程是 node 又没配时才返回「重启未安排：找不到 DSH NEXT.exe…」。返回值不含 pid：脚本自己写 `restart-dsh.log`。传了 `params` 时返回多一行「启动脚本参数：a=1, b=2（这次重启后的启动用一次，用完清掉）」；有投递目标时返回多一行「重启后纸条投递目标：<sid>」。零配置下直接调也完整可用：默认 exe、默认纸条路径、默认纸条文案、投递目标 = 当前会话。

## 相关入口（不是 DSH 工具，但也由本插件提供）

| 入口 | 位置 | 说明 |
|---|---|---|
| 长任务启动 CLI | `src/extend/notify-run.mjs` | 命令行入口；和工具 `run_long_task` 共用 `startLongTask` |
| 重启脚本 | `src/extend/restart-dsh.ps1` | 重启 DSH NEXT，校验 Host ready / safeMode；工具 `restart_dsh` 调的就是它 |
| 界面路由 | `GET /task-notify/state?session=<sid>` | 运行中任务列表（Host 注册，`lib/client.js` 调用） |
