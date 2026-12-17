---
name: aihub
description: 查询与对比 AI 厂商、模型、发布时间线与公开榜单，查看采集状态或触发官方信息源采集更新，并可在应用内打开指定厂商/模型/榜单页面。
mcp-servers: [aihub]
---

# AIHUB 模型情报台

AIHUB 收录主流 AI 厂商、模型发布记录、关键参数与公开榜单评分，数据来自官方信息源与榜单来源，并支持按需采集更新。当用户询问 AI 模型版图、某家厂商、模型发布时间线、模型参数、榜单排名、模型对比、AI 产品入口、数据采集状态，或要求打开应用查看某个页面时使用本应用。

回答以工具实际返回为准：**不要编造未出现在结果中的分数、排名、日期或来源链接**；缺失或无评分的字段如实说明「暂无数据 / 暂无评分」。

## 按意图选择工具

| 用户意图 | 调用工具 | 关键参数 |
| --- | --- | --- |
| 打开应用主界面浏览厂商、时间线、榜单 | `show_app` | 无 |
| 在应用内直接打开某个页面（厂商/模型/榜单分类等） | `open_view` | `view`，可选 `slug`、`category` |
| 一共收录了多少厂商/模型、最近有什么发布、整体情况 | `get_overview` | 无 |
| 有哪些厂商、某厂商概况 | `list_vendors` | 无 |
| 某家厂商的资料、模型、时间线与榜单成绩 | `get_vendor` | `slug`（厂商 slug 或名称） |
| 搜索已知名称或模糊线索的模型 | `search_models` | `query`，可选 `limit` |
| 按厂商/类别/关键词筛选模型列表 | `list_models` | `vendor` / `category` / `query` / `limit` |
| 某个模型的详情、关键参数、时间线与各榜单得分 | `get_model` | `slug`（模型 slug 或名称） |
| 对比多个模型的基础信息、参数与榜单得分 | `compare_models` | `slugs`（2–8 个模型 slug 或名称） |
| 某段时间、某厂商的发布节奏 | `get_timeline` | `vendor` / `year` / `limit` |
| 排行榜、某模型的分数或名次 | `get_leaderboard` | `category`（分类 id 或中文名） |
| 采集是否正常、上次何时更新、哪些源失败 | `collector_status` | 无 |
| 更新数据、看看有没有新模型 | `refresh_data` | 可选 `vendor`、`dryRun` |

## 参数约定（重要）

- **厂商参数** `vendor` / `slug`：同时支持厂商 slug、英文名、中文名与常见别称，例如 `openai`、`OpenAI`、`anthropic`、`Claude`、`deepseek`、`阿里`、`通义千问`、`kimi`、`智谱`、`字节`、`豆包`。找不到时工具会返回候选提示，按提示改用正确名称即可。
- **模型参数** `slug` / `slugs`：同时支持模型 slug 或完整模型名称，忽略大小写与空格/连字符差异，例如 `gpt-6-2-astra` 或 `GPT-6.2 Astra`。不确定时先用 `search_models` 拿到 slug。
- **模型类别** `category`（`list_models`）：中文类别 `文本`、`推理`、`编程`、`图像`、`视频`、`语音`、`音频`、`多模态`，也接受 `text`、`reasoning`、`coding`、`image`、`video`、`audio`、`multimodal` 等英文别名。
- **榜单分类** `category`（`get_leaderboard` / `open_view`）：id 与中文名均可：`overall`（综合）、`coding`（编程）、`reasoning`（推理）、`math`（数学）、`arena`（对话偏好）、`agentic`（智能体编程）、`multimodal`（多模态理解）、`image`（图像生成）、`video`（视频生成）。不确定时省略 `category` 查看全部分类。
- **返回格式**：每个工具同时返回面向模型的简洁文本摘要（`content`）和完整结构化数据（`structuredContent`）。摘要已包含关键字段与来源，通常无需再调用其他工具补全；列表被截断时按摘要提示增大 `limit` 或收窄条件。

## 工具返回要点

### 界面入口
- `show_app`：用户想「打开应用 / 看看页面 / 浏览排行榜或时间线页面」时调用，打开端内主界面（首页、厂商目录、模型时间线、模型排行榜）。
- `open_view({ view, slug?, category? })`：Agent 给出结论后，用户想直接查看某个页面时调用，在应用面板中打开对应页面。`view` 可取 `home`（首页）、`vendors`（厂商目录）、`vendor`（厂商详情，需 `slug`）、`model`（模型详情，需 `slug`）、`timeline`（模型时间线）、`leaderboard`（排行榜，可带 `category`）。返回 `view`、`slug`、`category`、`title`、`href`、`message`。

### 概览与厂商
- `get_overview`：返回 `updatedAt`、`lastRunAt`、`persistence`、`stats`（`vendors` / `models` / `events` / `leaderboardEntries`）、`latest`（最近 8 条发布事件）、`vendors`（含 `modelCount`、`latestDate`、`bestScore`、`bestModel`）、`top`（综合榜前 5，含 `modelSlug`）。适合回答「整体情况 / 最近有什么发布」。
- `list_vendors`：返回 `vendors[]`，含 `slug`、`name`、`region`、`founded`、`website`、`summary`、`highlights`、`sourceName`、`sourceUrl` 与模型统计字段。查具体厂商前可先用它确认 slug。
- `get_vendor({ slug })`：返回 `vendor`、`models[]`、`events[]`、`leaderboard[]`（`model`、综合分 `overall`、各分类 `scores`、`openWeights`）。slug 不存在会报错并给出候选厂商。

### 模型检索与详情
- `search_models({ query, limit? })`：按名称、厂商名称、系列、简介与要点模糊匹配，`limit` 取 1–50（默认 12）。返回 `total` 与 `models[]`（`slug`、`name`、`vendor`、`vendorName`、`releaseDate`、`summary`、`officialUrl`）。**已知模型名想查详情或对比时，先搜索拿到 slug**。
- `list_models({ vendor?, category?, query?, limit? })`：按发布日期倒序，`limit` 默认 60、最大 400。返回 `total` 与 `models[]`（含 `slug`、`summary`、`highlights`、`specs`、`officialUrl`、`sourceName`、`openWeights`、`releaseType`、`vendorName` 等）。`total` 大于返回条数时，增大 `limit` 或收窄筛选。
- `get_model({ slug })`：返回 `model`、`vendor`、`events[]`、`scores[]`（`categoryId`、`category`、`unit`、`score`、`rank`）。slug 不存在会报错并给出候选模型。
- `compare_models({ slugs })`：传入 2–8 个模型 slug 或名称，返回 `updatedAt`、`models[]`（基础信息、`specs`、`officialUrl`、`sourceName` 与各榜单 `scores[]`）和 `missing[]`（未找到的条目）。有 `missing` 时先告知用户并可用 `search_models` 重新确认。

### 时间线
- `get_timeline({ vendor?, year?, limit? })`：`year` 传四位年份字符串（如 `"2026"`），`limit` 默认 200、最大 500。按日期倒序返回 `total` 与 `events[]`（`date`、`name`、`summary`、`type`、`vendor`、`vendorName`、`modelSlug`、`modelName`、`sourceName`、`sourceUrl`）。摘要文本最多展示前 60 条，需要更多时收窄 `vendor` / `year` 或调小 `limit`。

### 榜单
- `get_leaderboard({ category? })`：不传 `category` 返回全部分类；传分类 id 或中文名只返回该分类。返回 `updatedAt`、`note` 与 `categories[]`（`id`、`name`、`metric`、`unit`、`available`、`sourceName`、`sourceUrl`、`snapshotDate`、`note`、`entries[]`）；`entries[]` 含 `rank`、`model`、`vendor`、`score`、`ci`、`openWeights`、`modelSlug`、`note`。`score` 为 `null` 表示暂无评分，`rank` 为 `null` 表示未排名，`available=false` 表示该榜单暂无数据。引用榜单时注明榜单名称、指标与 `snapshotDate`，不同分类的分数与单位不可直接混比。摘要文本在查看全部分类时每个分类只展示前 10 条，需要完整榜单时指定 `category`。

### 采集状态与更新
- `collector_status`：返回 `persistence`、`running`、`updatedAt`、`lastRun`（最近一次运行统计与状态）、`sources[]`（各信息源 `lastSuccessAt` / `lastCheckedAt` / `consecutiveFailures` / `lastError`）、`pending`（待重试数量）、`stale`、`selfCheck`（自巡检间隔与最近/下次检查时间）。回答「采集是否正常 / 何时更新 / 哪些源失败」时使用。
- `refresh_data({ vendor?, dryRun? })`：同步触发一次官方信息源采集并写入。`vendor` 传厂商 slug 或名称可只采集该厂商；`dryRun: true` 只演练不写入。可能耗时数分钟，**仅在用户明确要求更新数据时调用**，并说明可能需要等待；返回 `runId`、`startedAt`、`finishedAt`、`persisted`、`dryRun`、`totals`、`notes`、`failures`、`message`。`persisted=false` 时如实说明未写入及原因；完成后可用 `get_overview` 或 `collector_status` 复核。
- 若 `collector_status.running=true` 或 `refresh_data` 提示已有采集进行中，先告知用户，不要重复并发触发。

### 厂商 slug 参考
常用 slug：`openai`、`anthropic`、`google`、`deepseek`、`alibaba`、`meta`、`xai`、`moonshot`、`minimax`、`mistral`、`zai`、`amazon`、`baidu`、`tencent`、`xiaomi`、`stepfun`、`thinking-machines`、`bytedance`、`microsoft`、`nvidia`、`cohere`、`huawei`、`01-ai`、`baichuan`、`black-forest-labs`、`stability-ai`、`runway`。用户用中文名或别称时可直接传给 `get_vendor` / `list_models` / `get_timeline`，工具会自动归一化。

## 常用工作流

1. **整体动态 / 最近发布**：`get_overview` → 需要更多记录时补充 `get_timeline`。
2. **了解某厂商**：`list_vendors` 找 slug（或直接传名称）→ `get_vendor` 获取模型、时间线与榜单成绩；需要展示页面时调用 `open_view({ view: 'vendor', slug })`。
3. **找模型或查详情**：`search_models` 找 slug → `get_model` 获取详情与各榜单分数；需要展示页面时调用 `open_view({ view: 'model', slug })`。
4. **对比多个模型**：确认 slug 或名称后一次调用 `compare_models`；按榜单 `category` 分组呈现，指出缺失项 `missing`。
5. **条件筛选**：`list_models` 按 `vendor`、`category`、`query` 组合过滤；不确定类别时先不传 `category`。
6. **榜单问题**：`get_leaderboard` 传对应分类 id 或中文名（不确定时先不传 `category` 查看可用分类）；需要展示页面时调用 `open_view({ view: 'leaderboard', category })`。
7. **更新数据**：先查 `collector_status` 确认 `running=false` → 调用 `refresh_data`（只想预览用 `dryRun: true`）→ 汇报写入结果或失败源。
8. **打开页面**：用户只想看完整界面时调用 `show_app`；用户想直接看某个厂商/模型/榜单分类时调用 `open_view`。

## 回答约定
- 引用模型或事件时附带其 `officialUrl` / `sourceUrl` 作为来源；不要编造链接。
- 回答涉及统计、榜单或最新发布时，可说明 `updatedAt` / `snapshotDate`，避免把快照数据说成实时数据。
- 工具返回错误（如名称未命中）时，按错误提示中的候选名称或先用列表/搜索工具确认后再重试，不向用户暴露原始错误堆栈。
- 多个模型对比或榜单结果较多时，用表格总结关键列（模型、厂商、发布日期、分数/排名），并保留来源字段。
- 不要重复调用相同参数的只读工具；工具摘要已包含回答所需的关键字段。
