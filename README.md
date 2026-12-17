# dsh-talk

给 DeepSeek Harness（DSH）用的会话间联络插件：一个会话直接往另一个会话投用户消息，外加启动自投递、后台任务完成通知，并附带 DSH 重启脚本。

## 功能

- **会话间直投**：工具 `session_talk` / `session_list`。`session_talk` 可传 `to`（按 `fishes.json` 里的类名解析会话）、`session`（会话 id 或标题关键字）、`message`、`queue`、`steer`（目标在跑回合时作为下一步输入插话）、`wait` / `waitMs`（等对方回合结束带回回复）。
- **resume 自投递**：启动后延迟 `resumeDelayMs` 毫秒读 `resumeFile` 纸条，投给 `target` 会话，投成功后删文件。
- **重启脚本**：`tools\restart-dsh.ps1`，延迟/优雅退出/强制重启 DSH NEXT 桌面版，重启后校验 Host ready 与 safeMode。见下文「重启 DSH 用法」。
- **守护进程（可选，本机环境相关，不属于 dsh-talk 核心功能）**：本机用到的两个外部守护（卡顿守护脚本、NapCat 守护脚本）是重启后需要额外启动的伴生进程，和 dsh-talk 插件本身功能关系不大。插件只在配置了路径时于 DSH 启动时 spawn（带 `--parent`）、退出时 kill。其它用户若重启时也有别的进程需要额外启动/停止，可以修改重启脚本，或参照 `lib\index.js` 里拉起守护的代码自行修改。
- **任务完成通知**（原 dsh-task-notify，已并入本插件）：外部脚本 `tools/notify-run.mjs` 启动脱离进程的长任务，结束后写通知；插件每 `pollMs`（默认 1500ms，范围 500–10000）扫一次 pending/：目标会话空闲用 `agent.followup` 开新回合，正在跑回合用 `agent.steer` 插话，不等整轮结束。任务失败/超时/中断同样通知。同时通过 `GET /task-notify/state?session=<sid>` 给界面提供运行中任务列表。

## 文件

- `lib\index.js` — 插件入口：session_talk / session_list 工具、守护启动、resume 自投递、启动任务通知与路由。
- `lib\task-notify.js` — 任务完成通知核心：轮询 pending/、扫 running/ 补中断、渲染通知文本、`/task-notify/state` 处理器。
- `lib\client.js` — 浏览器界面：输入框下方的运行中任务列表（槽位 `conversation.composer.dock`，每 2 秒刷新）。
- `tools\notify-run.mjs` — 后台任务启动 CLI。
- `tools\notify-runner.mjs` — 任务 runner（脱离进程执行命令并写 pending 通知）。
- `tools\restart-dsh.ps1` — DSH NEXT 重启脚本（通用版，不带本机特有路径与魔改）。
- `cordis.patch.yml` / `package.json` — bundle 声明与客户端声明。

## 重启 DSH 用法

重启脚本针对 DSH NEXT 桌面版主进程。默认优雅退出：`CloseMainWindow` 后等 `-WaitSeconds`（默认 20）秒还不退就报错停下、不杀进程（DSH 关窗口只隐藏到托盘时必然如此）；只有加 `-Force` 才强杀（可能有恢复面板 / 进安全模式的风险）。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File <本目录>\tools\restart-dsh.ps1 -Exe "<DSH NEXT.exe 路径>" -DshLog "<dsh-home>\logs\desktop-next.log" -Delay 60
# 需要强杀（先确认本回合已收尾，约 75 秒后断）：
powershell -NoProfile -ExecutionPolicy Bypass -File <本目录>\tools\restart-dsh.ps1 -Exe "<DSH NEXT.exe 路径>" -DshLog "<dsh-home>\logs\desktop-next.log" -Force -Delay 75
```

- `-Exe` 不传时读环境变量 `DSH_NEXT_EXE`；`-DshLog` 不传时读 `%DSH_HOME%\logs\desktop-next.log`（`DSH_HOME` 未设或文件不存在时跳过启动校验）。
- `-Delay` 秒后才动手（可挂后台定时启动，如 CIM 计划任务），脚本自己等 `Delay` 也可以。
- 重开后校验新 run 的 `Host ready` 与 `safeMode`（非安全模式）；日志写到脚本同目录 `restart-dsh.log`，可用 `-LogFile` 指定。
- 配合本插件的 resume 自投递使用：把 `resumeFile` / `target` / `resumeDelayMs`（默认 12000，本机改为 60000）配好，重启后插件延迟投递纸条并唤醒会话。
- 若你重启时有其它伴生进程也要跟着起停，可改本脚本或参照 `lib\index.js` 里拉起守护的代码（`spawn(..., ['--parent', pid])`，退出时 kill）。

## 任务完成通知用法

```powershell
node <本目录>\tools\notify-run.mjs --session <会话id或标题> --label "标签" --note "给下一轮的备注" [--timeout 秒] [--cwd 目录] [--shell] -- <命令> [参数...]
```

- 立刻返回任务 id 与日志路径；本回合可以结束，任务结束（成功/失败/超时/中断）后插件自动投递 `[任务完成] ...` 通知。
- 任务数据目录默认 `<DSH_HOME>\task-notify`（`jobs/ logs/ running/ pending/`），可用环境变量 `DSH_TASK_NOTIFY_DIR` 或 config `dir` 覆盖。

## 配置（cordis config / 环境变量）

- `fishesFile`：角色绑定表路径（格式 `{ "fishes": { "core": { "session": "session-xxx", "name": "..." }, ... } }`）。默认 `<DSH_HOME>/fishes.json`，也可用环境变量 `DSH_FISHES_FILE`。
- `target`：resume 纸条投递的目标会话（默认 `bili-whale`，建议填主会话 id）。`resumeFile` 默认空（不启用），可用 `DSH_TALK_RESUME_FILE`。`resumeDelayMs` 默认 12000；`resumeTries` 默认 3。
- `stallNode` / `stallScript`：卡顿守护的 node 可执行文件与脚本路径（默认空，不启动）。也可用环境变量 `DSH_TALK_STALL_NODE` / `DSH_TALK_STALL_SCRIPT`。
- `napcatSupervisor`：QQ 守护脚本路径（默认空，不启动）。也可用环境变量 `DSH_TALK_NAPCAT_SUPERVISOR`。
- `dir` / `pollMs`：任务完成通知的数据目录与轮询间隔。
- `denySelf`：默认 true，禁止往当前会话自己投递。

## 安装

1. 把本目录放到 profile 的 `node_modules\dsh-talk`（或做成链接）。
2. profile `package.json` 的 `dependencies` 里加 `"dsh-talk": "^0.2.0"`，`dsh.profile.bundles` 数组里加 `"dsh-talk"`。
3. 重启 DSH。日志里应看到 `[dsh-talk] [task-notify] loaded` 和 `route ready /task-notify/state`。

## 许可

MIT
