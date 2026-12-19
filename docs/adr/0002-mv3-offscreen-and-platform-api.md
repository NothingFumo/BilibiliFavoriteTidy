# MV3 offscreen 与平台接口策略

仅支持 Chromium 系浏览器。后台工作（收藏夹全量拉取、LLM 批量分类、移动/建夹执行）运行在 service worker；若未来引入需要 DOM 的能力再启用 offscreen document。

B 站接口全部走 Web 端 Cookie 认证（SESSDATA 由用户在插件页登录或手动注入），只用于读取：账号、收藏夹清单与条目详情。写操作（建夹、移动）必须走页面 UI 自动化——该段决策已由 [ADR-0004](0004-page-ui-only-writes.md) 取代，接口写路径与 csrf 依赖已删除。

限速 ≥400ms/请求并对 412/-352 风控码指数退避。音频拉取允许 `platform=html5` 的 MP4 路线以绕开 Referer 防盗链，仅为未来扩展保留。

一轮整理的编排宿主已由 [ADR-0005](0005-tidy-run-host-offscreen.md) 改为 offscreen document（tabs/scripting 调用由 service worker 代理）。
