# 一轮整理编排宿主：offscreen document

一轮整理（整理轮次）与收藏页适配器运行在扩展的 offscreen document，侧边栏只作为视图与控制器：发送 start / pause / resume / abort，接收带序号的宿主消息（事件、最终报告、错误）。

原因：侧边栏关闭时其文档销毁，原先把编排放在侧边栏会让长轮次随视图消失，且与 ADR-0002「后台执行」的描述漂移。offscreen document 是隐藏扩展页，不随侧边栏关闭而销毁；它只支持 chrome.runtime API，因此页面自动化所需的 tabs/scripting 调用由 service worker 经 `tabsCall` 代理，收藏夹读取与分类仍由 service worker 处理。

宿主在内存中保留当前轮次的带序号消息缓冲与运行态（暂停状态）；侧边栏启动时通过 `TIDY_ATTACH` 获取快照并按 seq 重放、去重，面板重开后仍能看到进行中轮次的日志并能继续暂停/中止。新一轮开始时缓冲清空，seq 继续递增。

MV3 service worker 只做单次读写与页面桥；一轮整理的编排与状态不放在 service worker。

本 ADR 取代 [ADR-0002](0002-mv3-offscreen-and-platform-api.md) 中「移动/建夹执行运行在 service worker」关于编排宿主的表述；只读接口策略与页面 UI 写路径（[ADR-0004](0004-page-ui-only-writes.md)）不变。
