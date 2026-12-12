---
name: aihub
description: 查询 AI 厂商、模型、发布时间线与公开榜单，并在需要时触发官方信息源采集更新。
mcp-servers: [aihub]
---

# AIHUB 模型情报台

用户想看 AI 行业的模型版图、发布时间线或榜单排名时使用本应用。

- 用户要打开界面浏览时，调用 `show_app`。
- 用户问「一共收录了多少厂商/模型」「最近有什么发布」时，调用 `get_overview`。
- 用户问某家厂商（OpenAI、Anthropic、Google、DeepSeek、阿里巴巴等）时，调用 `list_vendors` 找到 slug，再调用 `get_vendor`。
- 用户想按条件找模型（厂商、类别、关键词）时，调用 `list_models`；已知模型名想查详情时用 `search_models` 找到 slug，再调用 `get_model`。
- 用户问某个时间段、某厂商的发布节奏时，调用 `get_timeline`。
- 用户问排行榜、某个模型的分数或排名时，调用 `get_leaderboard`（分类 id 如 `overall`、`coding`）。
- 用户要求「更新数据 / 看看有没有新模型」时，调用 `refresh_data`；只想演练不写入时传 `dryRun: true`。
- 用户问采集是否正常、上次何时更新、哪些信息源失败时，调用 `collector_status`。

回答时引用模型或事件自带的官方来源链接，不要编造分数与发布日期。
