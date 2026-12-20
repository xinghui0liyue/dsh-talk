# 配置层（config）

dsh-talk 的配置项说明（本文件是字段的唯一说明处，其它文档只指到这里）。每项「默认」写的是不配时取什么。

## 投递（session_talk / session_list）

- `fishesFile`（默认 `<DSH_HOME>/fishes.json`）：角色名 → 会话 id 的映射表，格式见 `config/fishes.example.json`。只有 `to=core` / `to=tech` 这类按角色名投递时才读它；直接传 `session`（会话 id 或标题）不用它，文件不存在也不影响。
- `denySelf`（默认 `true`）：禁止 `session_talk` 投给自己。

## 重启（restart_dsh）

- `restartExe`（默认空 = 当前 DSH 进程的可执行文件 `process.execPath`）：DSH NEXT.exe 路径。一般不用配（插件跑在 DSH 里，当前 exe 就是它）；只有当前进程是 node 时才要配。
- `restartScript`（默认空 = 插件自带 `src/extend/restart-dsh.ps1`）：自定义重启脚本路径。不配就别动；要换自己的重启脚本，照 `src/extend/restart-dsh.example.ps1` 复制改名后填进来。插件固定这样调它：`powershell -NoProfile -ExecutionPolicy Bypass -File <脚本> -Delay <N> -Exe <exe> [-Force] [-Config <JSON>]`；插件侧的纸条、投递目标、params、`startScripts` 照常生效，延迟、关闭、拉起、校验要脚本自己实现。
- `restartConfigFile`（默认空 = 不传 `-Config`）：传给重启脚本的 JSON 配置路径（自己写脚本要用时配）；自带脚本的 JSON 字段见 `config/restart-dsh.example.json`。
- `restartDelaySec`（默认 `75`，最小 10）：`restart_dsh` 默认延迟秒数；工具参数 `delaySec` 优先。
- `restartForce`（默认 `true`）：`restart_dsh` 默认强杀（`-Force`）；工具参数 `force` 优先。
- `restartParamsFile`（默认 `<DSH_HOME>/dsh-talk/restart-params.json`）：`restart_dsh` 的 `params` 一次性落盘位置（重启后 `startScripts` 读一次就删）。
- `restartResumeTargetFile`（默认 `<DSH_HOME>/dsh-talk/resume-target.json`）：`restart_dsh` 的 `deliverSid` 一次性落盘位置（重启后纸条投给谁；启动时读一次就删）。

## 启动自投递（resume 纸条）

- `resumeFile`（默认 `<DSH_HOME>/dsh-talk/resume.md`）：重启纸条路径。`restart_dsh` 把纸条写在这里；DSH 启动后插件读它、当一条用户消息投给目标会话，投成功后删文件。只在想换路径时配。
- `resumeTarget`（默认空 = 没有兜底目标）：纸条的兜底投递目标（会话 id、id 片段或标题，一般填主会话 id）。走 `restart_dsh` 时由工具写投递目标（`deliverSid`，空 = 执行重启的会话），不用配它；只有不经 `restart_dsh`、手动把纸条放到默认路径时才需要。
- `resumeDelayMs`（默认 `12000`）：启动后等多久投纸条。
- `resumeTries`（默认 `3`）：找不到目标会话时重试次数（每次隔 6 秒）。

## 长任务通知（run_long_task / notify-run）

- `taskNotifyDir`（默认 `<DSH_HOME>/task-notify`）：任务数据目录（jobs / logs / running / pending，自动建）。
- `taskNotifyPollMs`（默认 `1500`，夹在 500–10000）：完成通知轮询间隔。
- `nodePath`（默认空 = 自动探测）：跑长任务 runner 的 node.exe 路径（不是日志目录）。探测顺序：`process.execPath`（是 node 时）→ `<DSH_HOME>\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe` → PATH 里的 `node.exe`。

## 启动关联脚本（startScripts）

- `startScripts`（默认空 = 不启动任何伴生脚本）：随 DSH 启动（含重启后）按顺序拉起的脚本数组，插件卸载时终止。写法示例见 `config/start-scripts.example.yml`。每项字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | 否 | 日志里的名字，默认 `script1`、`script2`… |
| `command` | 是 | 可执行文件路径；不存在就跳过并打日志 |
| `args` | 否 | 字符串数组，每项一个参数；支持 `{键}` 占位符 |
| `defaults` | 否 | 占位符默认值对象 |

- 占位符 `{parent}` = 当前 DSH host 进程 pid。其他 `{键}` 取值顺序：`restart_dsh` 的 `params`（一次性，这次启动用一次）→ 该项的 `defaults` → 没有（整项恰好是 `{键}` 且没值就省略这个参数；嵌在字符串里没值就换空串）。

## 示例

（路径相对仓库根目录）

- 插件配置（带注释的完整示例）：`config/cordis.example.yml`
- 启动关联脚本（startScripts）：`config/start-scripts.example.yml`
- 角色绑定表（fishesFile 指向的文件）：`config/fishes.example.json`
- 重启脚本的 JSON 配置（字段与默认值）：`config/restart-dsh.example.json`
- 自定义重启脚本（`restartScript` 用）：`src/extend/restart-dsh.example.ps1`
