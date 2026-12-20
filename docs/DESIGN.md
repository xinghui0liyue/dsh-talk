# dsh-talk 设计

## 1. 模块与依赖方向

```
lib/index.js（入口，只装配）
  ├─ src/tools/index.mjs     工具总表 TOOL_CATALOG + 注册（全局 + 按 agent）
  │    ├─ src/deliver/talk.mjs     session_talk / session_list（全局）
  │    ├─ src/extend/notify-run.mjs  startLongTask → 工具 run_long_task
  │    └─ src/extend/restart.mjs     工具 restart_dsh
  │         └─ src/common/agent.mjs
  ├─ src/extend/task-notify.mjs    createNotifier / renderBatch / route
  │    ├─ src/common/agent.mjs
  │    ├─ src/common/logtail.mjs
  │    └─ src/config/config.mjs
  ├─ src/extend/daemons.mjs        startDaemons（startScripts 列表 + 占位符）
  │    └─ src/common/start-params.mjs  renderArgs / takeRestartParams
  ├─ src/extend/resume.mjs         scheduleResume
  └─ src/config/config.mjs         所有路径/开关/默认值

独立 CLI（不经插件进程）：
  src/extend/notify-run.mjs → spawn src/extend/notify-runner.mjs（detached）
  src/extend/restart-dsh.ps1（自读 -Config JSON）
  restart_dsh 工具 → spawn powershell → restart-dsh.ps1 -Delay N（detached，立刻返回）
```

依赖只能往下：`lib → tools/extend/deliver → common/config`。`common` 与 `config` 只依赖 node 标准库，可被单测直接 import。

## 2. 启动装配（lib/index.js）

1. `createTools(ctx, config)` 注册全局工具 `session_talk` / `session_list`（`ctx.tools.register`）。
2. 按 agent 挂 `createAgentTools(agent, ctx, config)`（`run_long_task` / `restart_dsh`）：仿 dsh-context-replace，对 `ctx.agents.list()` 和 `agent/created` 的 agent 调 `agent.ctx.tools.register`，闭包当前 sid；重复 apply 先注销旧实例（`Symbol.for('dsh-talk.mountedAgentTools')` 记 disposer）。
3. `createNotifier(ctx, config)` 启动通知轮询（`notifier.start()`）并注册 `GET /task-notify/state` 路由。
4. `startDaemons(ctx, config)`：读一次性参数文件（`restart.paramsFile`，读一次就删）→ 按 `startScripts` 顺序渲染 `{键}` 占位符（`{parent}` = 当前 host pid；其余来自 params → 该项 defaults）→ `command` 存在才 spawn（`windowsHide:true, stdio:'ignore'`）→ 返回 kill 函数。
5. `scheduleResume(ctx, config)`：`setTimeout(delayMs)` 后投 resume 纸条，返回取消函数。
6. `ctx.effect` 卸载时依次执行上面的 disposers。

## 3. 长任务通知数据流

数据目录（默认 `<DSH_HOME>/task-notify`，配置 `taskNotify.dir` / `dir` 可覆盖）：

```
jobs/<id>.json      notify-run 写的任务描述（command、cwd、shell、timeoutMs、logPath、dirs）
running/<id>.json   runnerPid 活着期间存在；界面读它
logs/<id>.log       runner 头部（id/label/started/command）+ 命令 stdout/stderr + finished 行
pending/<id>.json   任务结束后由 runner 写；插件投递成功后删除
```

`id = t-YYYYMMDD-HHMMSS-<6hex>`。所有 JSON 先写 `.tmp` 再 rename。

### 状态

- `ok`：退出码 0。
- `failed`：非 0 退出 / 启动命令失败。
- `timeout`：超过 `--timeout`，`child.kill()` + Windows `taskkill /pid <pid> /T /F`。
- `interrupted`：插件 `sweepRunning` 发现 running 里有、runnerPid 已死、超 5 秒宽限且没有 pending → 补写通知。

### pending 通知 JSON 字段

`id, session, label, note, status, exitCode, signal, startedAt, endedAt, durationMs, log, command, cwd, reason, logTail`

- `logTail`：**仅未成功时**写（runner 在关日志后调用 `readLogTail`；`sweepRunning` 也从 `r.log` 读）。最多最后 15 行 / 1200 字符（从末尾最多 16KB 起读，保留尾部）。
- `command`：runner 写 `job.command`；`sweepRunning` 从 running json 的 `command` 取；旧数据可能没有。

### 投递（createNotifier）

- `pollMs` 默认 1500（夹 500–10000），busy 重入保护，`timer.unref()`。
- `pending/` 按 `session` 分组 → `findAgent(ctx, key)`（找不到留着重试、logOnce 记一次）→ 组内按 `endedAt` 排序合并成一条文本 → 目标 `status === 'running'` 用 `agent.steer` 插话（下一步输入就收到），否则 `agent.followup` 开新回合。消息 `{role:'user', id:randomUUID(), content:[{type:'text',text}], source:{kind:'plugin:dsh-talk'}}`。成功投递后 flush（失败不影响）并删这批 pending。

### 通知文本（renderBatch）

全部成功：

```
[任务完成] N 个后台任务已结束（dsh-talk 自动投递，直接继续下一步即可）：
1. 标签（id=…）成功，退出码 0，耗时 8 分 54 秒
   日志：<路径>
   备注：<启动时写的 note>
```

有未成功（`status !== 'ok'`）：

```
[任务结束] N 个后台任务已结束，其中 M 个未成功（dsh-talk 自动投递，看下面的原因和日志尾）：
1. 标签（id=…）失败，退出码 1，耗时 4 秒
   命令：<command 拼接，截 300 字>
   原因：<reason，有才显示>
   日志尾：
      <logTail 原文，每行缩进 6 空格>
   日志：<路径>
   备注（启动时）：<note>
```

成功项不显示命令/原因/日志尾；旧通知没有 `command`/`logTail` 字段时对应行直接省略（不崩）。

### 界面

- Host：`makeStateHandler(root)` 注册 exact 路由 `GET /task-notify/state?session=<sid>`（`readRunningTasks` 只返回 runnerPid 存活的任务；非 GET/HEAD 405）。
- Client：`lib/client.js` 挂 `conversation.composer.dock`（slot id `dsh-talk-task`，order 41），每 2 秒 fetch；无任务返回 null。模块 id 必须等于包名 `dsh-talk`。

## 4. 投递协议（deliver）

- `session_talk` 走目标会话的 `agent.followup` / `agent.steer`（`createUserMessage`，`source.kind='plugin:dsh-talk'`）；`wait=true`（默认）时订阅 `session/event` 收集目标 `assistant/message` 文本到 `turn/end`，超过 4000 字符截断。
- 目标 `status === 'running'` 时：`steer=true` 插话；`queue=true` 走 `followup`（排队）；都没给直接报错（防「进了队列界面只显示待发送草稿」误判送达）。
- `to` 类名经 `fishes.json` 解析（`pickFish`；缺失/retired/session 空分别报错）。`denySelf !== false` 时不许投给自己。
- 休眠会话自动激活：`findAgent` 没找到 → `activateAgent(ctx, want)` 调 `sessionController.resolveAgent(id)`（`session-xxx` 与裸 uuid 两种写法都试）→ 重新 `findAgent`（拿不到就用返回的 agent）→ 照常投递；返回头带「（休眠会话已自动激活）」。解析不到标题，标题只能匹配已加载会话。

## 5. 重启脚本（src/extend/restart-dsh.ps1）

- 配置优先级：命令行 > JSON 配置（`-Config` → 脚本同目录 `restart-dsh.config.json`）> 默认值。
- 字段：`exe`、`dshLog`、`delay`、`waitSeconds`、`force`、`logFile`、`postStart`。
- `postStart`：DSH 重新拉起后以隐藏窗口启动的伴生进程（字符串命令，或 `{name, command, args}`）。只给不经插件管理的独立脚本用；由 dsh-talk 插件管的脚本一律写插件的 `startScripts`，不要两边重复（重启后 DSH 起来时插件会按 `startScripts` 再起一次）。
- 校验：等 `Host ready: desktop`（75 秒）并看本次 `run.start` 的 `safeMode`。

## 6. 版本变化（0.2.0 → 0.4.0）

- 目录重构：`lib/task-notify.js` → `src/extend/task-notify.mjs`；`tools/notify-run.mjs`、`tools/notify-runner.mjs` → `src/extend/`；`tools/restart-dsh.ps1` → `src/extend/restart-dsh.ps1`；`tools/` 目录删除。`lib/index.js` 变薄入口（旧 re-export 保留：`createNotifier / renderBatch / readRunningTasks / makeStateHandler / defaultDir / ROUTE / TASK_LOG_PREFIX`）。
- 新增配置层 `src/config/config.mjs`：所有默认值集中；支持扁平键与分组键；本机特化路径不再写进代码（profile 的 cordis config 填）。
- 通知：未成功项附 `command` / `reason` / `logTail`；标题按是否全成功分 `[任务完成]` / `[任务结束]`；未成功项的备注标「备注（启动时）」。
- `notify-run --to` 与插件共用同一套 fishes.json 查找（`<DSH_HOME>/fishes.json`，或配置 `fishesFile`）。
- 启动关联脚本：只认顶层 `startScripts` 数组（每项 `{name?, command, args?, defaults?}`，`args` 支持 `{键}` 占位符，内建 `{parent}`）；旧的 `stallNode` / `stallScript` / `napcatShell` / `napcatSupervisor` 四键与 `daemons` 分组已删除（给了也不认）——伴生脚本是用户自己的配置，不是插件的配置项。`restart_dsh` 的 `params`（`a=1,b=2` 或 JSON）写一次性文件 `<DSH_HOME>/dsh-talk/restart-params.json`，重启后启动脚本时读一次就删。`resume.target` 默认空（零配置时投递目标由 `restart_dsh` 的 `deliverSid` 一次性文件给出，不需要它；原默认 `bili-whale` 是旧会话名，已去掉）。零配置能力：`resume.file` 默认 `<DSH_HOME>/dsh-talk/resume.md`，`restart_dsh` 不传 `paper` 也写默认纸条（`DEFAULT_RESTART_PAPER`）；`restart.exe` 不配时取当前 DSH 进程的 exe（`detectDshExe`）；`run_long_task` 的 node 探测最后兜底 PATH。
- 新增工具 `run_long_task`（`run_long_task` → `startLongTask`）与 `restart_dsh`（按 agent 挂载，闭包当前会话 id）。`restart_dsh` 没有「谁能重启」的配置项（重启权只在主会话是会话间规则）；重启后纸条投给谁由工具参数 `deliverSid` 决定（空 = 执行工具的当前会话，非空按传入），写一次性文件 `restart.resumeTargetFile`（`<DSH_HOME>/dsh-talk/resume-target.json`），启动时自投递读一次就删；没有该文件时用 `resume.target` 兜底。
- 0.4.0（2026-12-20）：0.3.0 重构之后这一批改动定稿——新增工具 run_long_task、restart_dsh（按 agent 挂载，参数 deliverSid / params）；配置只按 cordis config → 默认值一处取值，删掉全部环境变量覆盖与旧四键、daemons 分组；零配置可用（resume 默认路径与默认纸条、restart 默认取当前进程 exe、node 探测兜底 PATH）；新增示例 config/cordis.example.yml、start-scripts.example.yml、fishes.example.json、restart-dsh.example.json 与 src/extend/restart-dsh.example.ps1；包版本 0.3.0 → 0.4.0。
