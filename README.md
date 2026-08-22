# BilibiliFavoriteTidy

B 站收藏夹自动分类整理浏览器插件（仅 Chromium / MV3）。

LLM 依据条目元数据（标题、简介、UP 主、时长）判断归属，将收藏移入语义最贴合的已有收藏夹；都不合适时提出新类别名并自动创建同名私密收藏夹。低置信条目默认留在源夹原地，可选「杂项」收藏夹兜底。所有写操作前强制预览确认。

## 安装

1. 克隆本仓库
2. 打开 `chrome://extensions` → 开启「开发者模式」→ 「加载已解压的扩展程序」→ 选择本目录
3. 登录 bilibili.com（插件复用浏览器登录态 Cookie）

## 使用

1. 点击工具栏图标打开侧边栏
2. 勾选要整理的源夹（默认收藏夹为主）

## 设置

1. 「分析并生成预览」→ 核对计划卡片（目标夹 / 置信度 / 理由）
2. 「确认执行」→ 新建缺失收藏夹并批量移动，进度与结果在侧边栏内回看

侧边栏宽度由浏览器分隔条调节（原生 sidePanel）。选项页配置 OpenAI 兼容端点：

| 配置 | 说明 |
|---|---|
| Base URL | 必填，任意 OpenAI 兼容端点（不预置厂商） |
| API Key | 必填；仅存本机，标题与简介会发送至该服务 |
| 模型名 | 必填，服务商的模型 ID |
| 置信度阈值 | 低于该值的条目留在源夹（默认 0.6） |
| 杂项收藏夹 | 可选开关，弱置信条目的独立兜底去处 |

首次使用：填完三项 → 「测试连接」并允许权限弹窗 → 保存。

## 设计决策

见 [docs/adr/](docs/adr/)；领域术语见 [CONTEXT.md](CONTEXT.md)。

## 接口来源

[bilibili-API-collect](https://github.com/SocialSisterYi/bilibili-API-collect)：收藏夹读取 `/x/v3/fav/folder/created/list-all`、`/x/v3/fav/resource/list`；写入 `/x/v3/fav/folder/add`、`/x/v3/fav/resource/move`、`/x/v3/fav/resource/batch-del`。
