# 侧边栏形态（原生 sidePanel）

界面从 popup 迁移到 Chrome 原生侧边面板（`sidePanel` 权限，点工具栏图标经 `setPanelBehavior({ openPanelOnActionClick })` 打开）。放弃内容脚本注入的自建悬浮面板（可拖宽、可最小化成球）：原生面板的宽度由用户拖浏览器自带分隔条调节，与 Browser-Copilot 参考实现一致；自建悬浮层需要 iframe + Shadow DOM 处理 SPA 与样式隔离，维护成本高，而整理动作是批次性操作，最小化价值低。popup 已删除，不保留双入口。
