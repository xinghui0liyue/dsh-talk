# src 模块地图

```
src/
├─ config/    配置层：默认值与扁平/分组归一（resolveConfig）；字段说明在 config/README.md
├─ common/    公共：会话定位 / fishes 解析（agent.mjs）、读日志尾（logtail.mjs）、启动脚本参数与占位符（start-params.mjs）
├─ deliver/   投递模块：session_talk / session_list（talk.mjs）
├─ extend/    扩展模块：resume.mjs、daemons.mjs、restart-dsh.ps1、restart.mjs、
│             task-notify.mjs、notify-run.mjs、notify-runner.mjs
└─ tools/     工具模块：TOOL_CATALOG 总表 + 注册（全局 + 按 agent）+ 工具说明（README.md）
```

依赖方向：`lib/index.js → tools/deliver/extend → common/config`。`common` 和 `config` 只依赖 node 标准库。

每个目录都有 README.md；设计与数据流见仓库根的 `docs/DESIGN.md`。
