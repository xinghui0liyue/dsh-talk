# dsh-talk

给 DeepSeek Harness（DSH）用的会话间联络插件：一个会话直接往另一个会话投用户消息，外加启动自投递、守护进程、后台任务完成通知。

## 功能

- **会话间直投**：工具 `session_talk` / `session_list`。`session_talk` 可传 `to`（按 `fishes.json` 里的类名解析会话）、`session`（会话 id 或标题关键字）、`message`、`queue`、`steer`（目标在跑回合时作为下一步输入插话）、`wait` / `waitMs`（等对方回合结束带回回复）。
- **resume 自投递**：启动后延迟 `resumeDelayMs` 毫秒读 `resumeFile` 纸条，投给 `target` 会话，投成功后删文件。
- **守护进程**：可选 spawn 两个外部守护（卡顿守护脚本、NapCat 守护脚本），路径由 config / 环境变量给，没配就不启动。
- **任务完成通知**（原 dsh-task-notify，已并入本插件）：外部脚本 `tools/notify-run.mjs` 启动脱离进程的长任务，结束后写通知；插件每 `pollMs`（默认 1500ms，范围 500–10000）扫一次 pending/：目标会话空闲用 `agent.followup` 开新回合，正在跑回合用 `agent.steer` 插话，不等整轮结束。任务失败/超时/中断同样通知。同时通过 `GET /task-notify/state?session=<sid>` 给界面提供运行中任务列表。

## 文件

- `lib\index.js` — 插件入口：session_talk / session_list 工具、守护启动、resume 自投递、启动任务通知与路由。
- `lib\task-notify.js` — 任务完成通知核心：轮询 pending/、扫 running/ 补中断、渲染通知文本、`/task-notify/state` 处理器。
- `lib\client.js` — 浏览器界面：输入框下方的运行中任务列表（槽位 `conversation.composer.dock`，每 2 秒刷新）。
- `tools\notify-run.mjs` — 后台任务启动 CLI。
- `tools\notify-runner.mjs` — 任务 runner（脱离进程执行命令并写 pending 通知）。
- `cordis.patch.yml` / `package.json` — bundle 声明与客户端声明。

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
