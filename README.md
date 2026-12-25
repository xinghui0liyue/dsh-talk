# dsh-talk

给 DeepSeek Harness（DSH）用的会话协作插件：会话间直投、启动自投递、伴生守护进程、后台长任务完成通知、重启脚本。按模块拆目录，每个模块一份 README。

## 模块地图

| 模块 | 目录 | 文件 | 干什么 |
|---|---|---|---|
| 投递 | `src/deliver/` | `talk.mjs` | `session_talk` / `session_list` 两个工具（在一个文件里） |
| 扩展 | `src/extend/` | `resume.mjs` | 启动自投递：延迟把 `resume.md` 纸条投给目标会话 |
| | | `daemons.mjs` | 启动关联脚本：随 DSH 起停（含重启后）按 `startScripts` 列表拉起用户自己的伴生脚本（如 stall-watch、napcat-supervisor），路径和参数占位符全走配置 |
| | | `restart-dsh.ps1` | DSH NEXT 重启脚本（带 JSON 配置层，可配 `postStart` 关联启动） |
| | | `restart-wmi.ps1` | 经 WMI Win32_Process.Create 拉起 restart-dsh.ps1，让重启脚本脱离 DSH 进程树（强杀 DSH 时不连坐） |
| | | `restart-dsh.example.ps1` | 自定义重启脚本示例（配置 `restartScript` 用） |
| | | `restart.mjs` | 重启工具 `restart_dsh` 的逻辑：写纸条、写投递目标、经 restart-wmi.ps1 调度重启并返回延迟秒数 |
| | | `task-notify.mjs` | 长任务通知核心：轮询 pending/、渲染通知文本、`/task-notify/state` 路由 |
| | | `notify-run.mjs` / `notify-runner.mjs` | 长任务启动（工具 `run_long_task` 与 CLI 共用 `startLongTask`）与脱离进程 runner |
| 工具 | `src/tools/` | `index.mjs` + `README.md` | 给 DSH 的全部工具总表（`TOOL_CATALOG`）与注册、工具说明 |
| 配置层 | `src/config/` | `config.mjs` | 默认值集中处，各模块只从这里取配置 |
| 公共 | `src/common/` | `agent.mjs` / `logtail.mjs` / `start-params.mjs` | 会话定位、fishes.json 解析、耗时格式、读日志尾；start-params 处理 restart_dsh 的 params 占位符与一次性状态文件 |

入口：`lib/index.js`（薄层，只装配各模块）；浏览器半侧：`lib/client.js`（运行中任务列表界面）。
各模块 README：`src/README.md` 有总地图；设计/数据流见 `docs/DESIGN.md`。

## 安装

1. 把本目录放到 profile 的 `node_modules\dsh-talk`（或做成链接）。
2. profile `package.json` 的 `dependencies` 里加 `"dsh-talk": "^0.4.0"`，`dsh.profile.bundles` 数组里加 `"dsh-talk"`。
3. （可选）要改配置时，在 `cordis.patch.yml` 的 `dsh-talk` 段写要改的字段（见下「配置在哪」）。
4. 重启 DSH。日志里应看到 `[dsh-talk] [task-notify] loaded`、`route ready /task-notify/state`，配了守护会看到 `stall-watch spawned` / `napcat-supervisor spawned`。

## 配置在哪

- 配置写在 DSH profile 的 `cordis.patch.yml` 的 `dsh-talk` 段（`id: dsh-talk` 的 `config`）。
- 没有这个段也没关系：全部取默认值，插件照常运行。要改配置时自己加（可以照 `config/cordis.example.yml` 复制改——带逐项注释，只写想改的字段）。
- **字段说明看 `src/config/README.md`**（唯一说明处）。
- 示例都在 `config\` 下：`cordis.example.yml`（插件配置）、`start-scripts.example.yml`（startScripts）、`fishes.example.json`（fishesFile 指向的文件）、`restart-dsh.example.json`（重启脚本 JSON）；自定义重启脚本见 `src\extend\restart-dsh.example.ps1`。

## 用法速查

```powershell
# 长任务通知：立刻返回任务 id 与日志路径，结束后插件自动投递通知
node <本目录>\src\extend\notify-run.mjs --session <会话id或标题> --label "标签" --note "给下一轮的备注" [--timeout 秒] [--cwd 目录] [--shell] -- <命令> [参数...]

# 重启 DSH（默认优雅退出；-Force 才强杀）
powershell -NoProfile -ExecutionPolicy Bypass -File <本目录>\src\extend\restart-dsh.ps1 -Config <配置.json> -Delay 60
```

- 工具 `session_talk` / `session_list` / `run_long_task` / `restart_dsh` 的完整参数与行为见 `src/tools/README.md`。
- `run_long_task`：视频渲染、配音、构建这类长耗时命令用它起后台任务，结束后自动通知；`restart_dsh`：调度延迟重启（按规则只有主会话调），重启纸条默认投回执行重启的会话、`deliverSid` 可指定别的会话，`params`（`a=1,b=2` 或 JSON）给重启后的 `startScripts` 填 `{键}` 占位符，用一次就清掉。
- 任务通知文案：全部成功 `[任务完成] …`；有失败/超时/中断 `[任务结束] … 其中 M 个未成功`，未成功项带 命令 / 原因 / 日志尾 / 日志 / 备注（启动时）。
- 运行中任务列表界面：输入框下方任务条，同源 fetch `GET /task-notify/state?session=<sid>`。

## 测试

```powershell
node test/run.mjs
```

90 项：配置层默认/覆盖/夹取、startScripts 归一化（旧四键已删，给了也不认）、start-params（parseParams / renderArgs / 一次性参数文件）、restart 参数与一次性投递目标文件、detectDshExe（零配置重启默认 exe）、resolvePaper（默认重启纸条）、resolveRunnerNode（含 PATH 兜底）、startLongTask 校验、renderBatch 各状态、readLogTail、fmtDur、pickFish、findAgent。

## 许可

MIT
