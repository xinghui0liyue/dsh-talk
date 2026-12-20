# 扩展模块（src/extend）

扩展各有自己的文件，互不依赖内部实现，只共用配置层与公共模块（`task-notify.mjs` 是长任务通知核心，`notify-run.mjs` 是它的启动入口）。

| 文件 | 作用 | 触发 | 配置 |
|---|---|---|---|
| `resume.mjs` | 启动自投递：延迟读 resume 纸条，作为用户消息投给目标会话（优先用 `restart_dsh` 留下的一次性投递目标，否则 `resume.target`），成功后删文件 | DSH 启动（插件 apply） | `resume.file` / `resume.target` / `resume.delayMs` / `resume.tries` / `restart.resumeTargetFile` |
| `daemons.mjs` | 启动关联脚本：随 DSH 起停（含重启后）按 `startScripts` 列表拉起用户自己的伴生脚本（`{parent}` 填 host pid；退出时 kill） | 插件 apply / 卸载 | `startScripts`（见 `src/config/README.md`） |
| `restart-dsh.ps1` | 插件自带的重启脚本（默认用，不用配路径）：延迟 / 优雅退出或 `-Force` 强杀 / 重新拉起 / `postStart` 关联启动 / 校验 Host ready 与 safeMode | 手动或定时启动 | `-Config` JSON（或同目录 `restart-dsh.config.json`；插件侧是 `restartConfigFile`） |
| `restart.mjs` | 重启工具逻辑：写纸条、写一次性投递目标（`deliverSid`）、`buildRestartArgs`、detached 启动 `restart-dsh.ps1`；没配 exe 时默认取当前 DSH 进程的 exe（`detectDshExe`） | 工具 `restart_dsh` 调用 | `restart.*`（见 `src/config/README.md`） |
| `task-notify.mjs` + `notify-run.mjs` + `notify-runner.mjs` | 长任务完成通知：工具 `run_long_task` 或 CLI 启动脱离进程任务 → runner 写 pending → 插件轮询投递；含 `/task-notify/state` 路由 | 工具或手动调 CLI | `dir` / `pollMs` / `nodePath` |

## resume.mjs

`scheduleResume(ctx, config)` → 返回取消函数。每次启动先读一次性投递目标文件（`restart.resumeTargetFile`，`takeRestartTarget`：读一次就删，不管有没有纸条）；有就用它，没有就用 `resume.target`。纸条路径默认 `<DSH_HOME>/dsh-talk/resume.md`（零配置可用）；文件不存在 → 什么都不做；纸条内容为空 → 删文件；目标为空 → 不投、保留纸条，打日志 `[dsh-talk] resume skipped: target not configured …`；找不到目标会话重试 `tries` 次（每次隔 6 秒），仍找不到保留纸条并打日志 `[dsh-talk] resume pending: target not ready, file kept`。成功打 `[dsh-talk] resume delivered, file removed`。

## daemons.mjs

`startDaemons(ctx, config)` → 返回 kill 函数。只认配置里的路径，代码里不写任何本机路径。先读一次性参数文件（`restart.paramsFile`，读一次就删，打日志 `start params: a=1, b=2`），再按 `startScripts` 顺序逐项：

- 变量表 = `{ ...item.defaults, ...restartParams, parent: String(process.pid) }`（`parent` 固定为当前 DSH host pid，不被覆盖）
- `args = renderArgs(item.args, vars)`（整项 `{键}` 没值就省略这一项；嵌在字符串里没值换空串）
- `existsSync(item.command)` 不存在 → `[dsh-talk] <name> skipped: command not found: …`；存在 → `spawn(command, args, {windowsHide:true, stdio:'ignore'})`

日志：`[dsh-talk] <name> spawned pid=… args=[…]` / `… exited code=N` / `… spawn failed` / `… skipped: command not found: …`。

## restart-dsh.ps1

用法与参数见脚本头注释；JSON 配置字段与默认值见 `config/restart-dsh.example.json`（`-Config` / `restartConfigFile` 或脚本同目录 `restart-dsh.config.json`）；要换自己的重启脚本照 `restart-dsh.example.ps1` 写，配置说明见 `src/config/README.md` 的「重启（restart_dsh）」。退出码 0 正常 / 1 失败或优雅退出超时 / 2 未见 Host ready / 3 进了安全模式。

## restart.mjs（restart_dsh 工具的逻辑）

- `writeRestartTarget(file, target)`：写一次性投递目标文件（`{"target":"<sid>"}`）；`target` 为空 → 删掉旧残留文件、返回空串。
- `takeRestartTarget(file)`：读一次就删（文件不存在/空 → 空串；不是 JSON 就当纯文本 sid）。
- `detectDshExe(execPath)`：当前进程本身是 DSH（`.exe` 且不是 `node.exe`）时返回它的路径——零配置重启用；是 node 返回空串。
- `resolvePaper(paper)` / `DEFAULT_RESTART_PAPER`：没传 `paper`（或空白）时用默认纸条「[重启完成] DSH 已重新启动，继续之前的工作。」——零配置重启后也能自动投递触发自己。
- `clampDelay(n, 75)`：最小 10 秒，默认 75。
- `buildRestartArgs(restartCfg, opts)` → `{ script, exe, delaySec, force, args }`：`-NoProfile -ExecutionPolicy Bypass -File <script> -Delay N [-Exe X] [-Force] [-Config C]`；`exe` 取值顺序 `opts.exe` → `restartCfg.exe` → `opts.defaultExe`（`scheduleRestart` 会用 `detectDshExe` 填）。
- `scheduleRestart(restartCfg, opts, deps)`：缺 exe 或找不到脚本抛错；纸条内容用 `resolvePaper(opts.paper)`（不传就默认文案），写进 `paperFile`（= `resume.resumeFile`，默认 `<DSH_HOME>/dsh-talk/resume.md`，UTF-8）；`opts.deliverSid`（= 重启后纸条投给谁，工具传「`deliverSid` 或当前会话 id」）写进 `opts.resumeTargetFile`（一次性，空则清残留）；`opts.params`（对象）写进 `opts.paramsFile`（= `restart.paramsFile`，一次性，空对象也写以覆盖旧残留）；`spawn(powershell, args, {detached:true, stdio:'ignore', windowsHide:true})` 后立刻返回 `{ pid, delaySec, script, exe, paperFile, deliverSid, deliverFile, params, paramsFile }`。延迟计时从调用那一刻开始。

## task-notify.mjs（长任务通知核心）

- `createNotifier(ctx, config)` → `{ pollOnce, start, stop, root, pendingDir, runningDir, logsDir }`。轮询 `pending/`（按 session 分组合并投递：空闲 `followup`、running `steer`），`sweepRunning` 给 runner 已死的任务补 `interrupted` 通知。日志前缀 `[dsh-talk] [task-notify]`：`loaded dir=… pollMs=…`、`投递/插话 N 条通知 → <id>`、`补齐中断通知 <id>`。
- `renderBatch(items)` → 通知文本。**全部成功**首行 `[任务完成] N 个后台任务已结束（dsh-talk 自动投递，直接继续下一步即可）：`；**有未成功**首行 `[任务结束] N 个后台任务已结束，其中 M 个未成功（dsh-talk 自动投递，看下面的原因和日志尾）：`。未成功项多行：`命令：`（command 拼接，截 300 字）、`原因：`（有才显示）、`日志尾：`（`logTail` 每行缩进 6 空格）、`日志：`、`备注（启动时）：`。成功项只有状态行 + `日志：` + `备注：`。旧通知缺 `command`/`logTail` 字段照样渲染。
- 其余导出：`readRunningTasks(root, sessionId)`、`makeStateHandler(root)`、`ROUTE='/task-notify/state'`、`defaultDir()`。

## notify-run.mjs（CLI）+ notify-runner.mjs（runner）

- 导出 `startLongTask(opts, deps)`：工具 `run_long_task` 与 CLI 共用；`opts = { session, label, note, cmd: string[], cwd, shell, timeoutSec }`，`deps = { config, nodePath, env, execPath }`，返回 `{ id, label, logPath, runnerPid, session }`。
- 导出 `resolveRunnerNode(configured, env, execPath)`：配置路径 → `process.execPath`（是 node 时）→ `<DSH_HOME>\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe` → PATH 里的 `node.exe` → 空串（调用方报错）。

```powershell
node src\extend\notify-run.mjs --session <会话id或标题> [--to 类名] [--label 标签] [--note 备注] [--timeout 秒] [--cwd 目录] [--shell] -- <命令> [参数...]
```

- 生成 id `t-YYYYMMDD-HHMMSS-<6hex>`；写 `jobs/<id>.json`；detached spawn runner；写 `running/<id>.json`（含 runnerPid、command）；打印 id 与日志路径后立刻返回。
- runner：日志头写 id/label/started/cwd/command；子进程 stdout/stderr 追加写 `logs/<id>.log`；结束后关闭日志、`status !== 'ok'` 时读日志尾写入 `logTail`，写 `pending/<id>.json`（`.tmp` + rename），删 `running/<id>.json`。
- `--to` 用和插件同一套 fishes.json 查找（`<DSH_HOME>/fishes.json`，或配置 `fishesFile`）。
- `--timeout` 到点 `child.kill()` + Windows `taskkill /pid <pid> /T /F`，状态 `timeout`。
