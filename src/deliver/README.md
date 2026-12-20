# 投递模块（src/deliver）

会话间直投：`session_talk` 与 `session_list` 两个工具，同在一个文件 `talk.mjs`。工具由 `src/tools/index.mjs` 汇总注册。

## 原则

- 走 DSH 自己的回合通道（`agent.followup` / `agent.steer` + `createUserMessage`，`source.kind='plugin:dsh-talk'`），目标会话像收到一条真用户消息一样开一轮，人格、历史、工具都在。
- 目标会话休眠（没加载进内存）时自动激活：`findAgent` 找不到 → `activateAgent` 调 `sessionController.resolveAgent(id)` 加载进内存再投；只认会话 id（`to` 类名解析出的 id、或 `session` 传完整 id），标题不能激活。
- 目标正在跑回合（`status === 'running'`）时：默认报错（`followup` 会进插话队列，界面只显示待发送草稿，容易误判已送达）；`steer: true` 用 `agent.steer` 插话（下一步输入就收到）；`queue: true` 强制排队。
- 不能投给自己（`config.denySelf !== false`）。

## 文件

- `talk.mjs` — `createTalkTools(ctx, config, defineTool)`，返回 `[session_talk, session_list]`。

## 相关

- 完整工具说明与参数：`src/tools/README.md`
- 投递等待逻辑：默认 `wait=true`，订阅 `session/event` 收集目标 `assistant/message` 文本直到 `turn/end`，超过 4000 字符截断；`waitMs` 默认 120000。
- 会话定位：`src/common/agent.mjs` 的 `findAgent`；休眠激活：`activateAgent`（`sessionController.resolveAgent`）；类名解析：`resolveByRole`（fishes.json）。
