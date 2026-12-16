---
name: aihub
description: 查询与对比 AI 厂商、模型、发布时间线、公开榜单和 AI 工坊站点入口，查看采集状态或触发官方信息源采集更新。
mcp-servers: [aihub]
---

# AIHUB 模型情报台

AIHUB 收录主流 AI 厂商、模型发布记录、关键参数与公开榜单评分，数据来自官方信息源与榜单来源，并支持按需采集更新。当用户询问 AI 模型版图、某家厂商、模型发布时间线、模型参数、榜单排名、AI 产品入口或数据采集状态时使用本应用。

回答以工具实际返回为准：**不要编造未出现在结果中的分数、排名、日期或来源链接**；缺失或无评分的字段如实说明「暂无数据」。

## 按意图选择工具

| 用户意图 | 调用工具 | 关键参数 |
| --- | --- | --- |
| 打开界面浏览厂商、时间线、榜单、AI 工坊 | `show_app` | 无 |
| 一共收录了多少厂商/模型、最近有什么发布 | `get_overview` | 无 |
| 有哪些厂商、某厂商概况 | `list_vendors` | 无 |
| 某家厂商的模型、时间线与榜单成绩 | `get_vendor` | `slug`（厂商 slug） |
| 搜索已知名称或模糊线索的模型 | `search_models` | `query`，可选 `limit` |
| 按厂商/类别/关键词筛选模型列表 | `list_models` | `vendor` / `category` / `query` / `limit` |
| 某个模型的详情、时间线与各榜单得分 | `get_model` | `slug`（模型 slug） |
| 对比多个模型的基础信息、参数与榜单得分 | `compare_models` | `slugs`（2–8 个模型 slug） |
| 找 AI 对话/工具站点（如 ChatGPT、Claude、Kimi） | `list_workshop` | 可选 `category`、`query` |
| 某段时间、某厂商的发布节奏 | `get_timeline` | `vendor` / `year` / `limit` |
| 排行榜、某模型的分数或名次 | `get_leaderboard` | `category`（分类 id） |
| 采集是否正常、上次何时更新、哪些源失败 | `collector_status` | 无 |
| 更新数据、看看有没有新模型 | `refresh_data` | 可选 `vendor`、`dryRun` |

## 工具参数与返回要点

### 界面入口
- `show_app`：用户想「打开应用 / 看看页面 / 浏览排行榜或时间线页面」时调用，打开端内主界面（首页、厂商目录、模型时间线、模型排行榜、AI 工坊）。

### 概览与厂商
- `get_overview`：返回 `updatedAt`、`lastRunAt`、`persistence`、`stats`（`vendors` / `models` / `events` / `leaderboardEntries`）、`latest`（最近 8 条发布事件）、`vendors`（含 `modelCount`、`latestDate`、`bestScore`、`bestModel`）、`top`（综合榜前 5，含 `modelSlug`）。适合回答「整体情况 / 最近有什么发布」。
- `list_vendors`：返回 `vendors[]`，含 `slug`、`name`、`region`、`founded`、`website`、`summary`、`highlights`、`sourceName`、`sourceUrl` 与模型统计字段。查具体厂商前先用它确认 slug。
- `get_vendor({ slug })`：返回 `vendor`、`models[]`、`events[]`、`leaderboard[]`（`model`、综合分 `overall`、各分类 `scores`、`openWeights`）。slug 不存在会报错并提示改用 `list_vendors`。

### 模型检索与详情
- `search_models({ query, limit? })`：按名称、厂商、系列、简介模糊匹配，`limit` 取 1–50（默认 12）。返回 `total` 与 `models[]`（`slug`、`name`、`vendor`、`vendorName`、`releaseDate`、`summary`、`officialUrl`）。**已知模型名想查详情或对比时，先搜索拿到 `slug`**。
- `list_models({ vendor?, category?, query?, limit? })`：`vendor` 传厂商 slug；`category` 仅支持中文类别：`文本`、`推理`、`编程`、`图像`、`视频`、`语音`、`音频`、`多模态`；`query` 匹配名称/厂商/系列/简介；按发布日期倒序；`limit` 默认 60、最大 400。返回 `total` 与 `models[]`（含 `slug`、`summary`、`highlights`、`specs`、`officialUrl`、`sourceName`、`openWeights`、`releaseType` 等）。`total` 大于返回条数时，增大 `limit` 或收窄筛选。
- `get_model({ slug })`：返回 `model`、`vendor`、`events[]`、`scores[]`（`categoryId`、`category`、`unit`、`score`、`rank`）。slug 不存在会报错并提示先用 `search_models`。
- `compare_models({ slugs })`：传入 2–8 个模型 slug，返回 `updatedAt`、`models[]`（基础信息、`specs`、`officialUrl`、`sourceName` 与各榜单 `scores[]`）和 `missing[]`（未找到的 slug）。适合「对比某几个模型」；有 `missing` 时先告知用户并可用 `search_models` 重新确认 slug。

### AI 工坊导航
- `list_workshop({ category?, query? })`：返回 `updatedAt`、`note`、`categories[]`（`id`、`name`、`summary`、`itemCount`）、`total` 与 `items[]`（`id`、`name`、`url`、`category`、`categoryName`、`tags`、`summary`、`logo`）。`query` 匹配站点名、网址、标签与分类名；当前分类 id 为 `model-vendors`（AI 模型厂商）。用户问「某个 AI 产品去哪里用 / 有没有官方对话入口」时使用，回答给出站点 `url`。

### 时间线
- `get_timeline({ vendor?, year?, limit? })`：`vendor` 传厂商 slug，`year` 传四位年份字符串（如 `"2026"`），`limit` 默认 200、最大 500。按日期倒序返回 `total` 与 `events[]`（`date`、`name`、`summary`、`type`、`vendor`、`vendorName`、`modelSlug`、`modelName`、`sourceName`、`sourceUrl`）。

### 榜单
- `get_leaderboard({ category? })`：不传 `category` 返回全部分类；传分类 id 只返回该分类。分类 id：`overall`（综合）、`coding`（编程）、`reasoning`（推理）、`math`（数学）、`arena`（对话偏好）、`agentic`（智能体编程）、`multimodal`（多模态理解）、`image`（图像生成）、`video`（视频生成）。
- 返回 `updatedAt`、`note` 与 `categories[]`（`id`、`name`、`metric`、`unit`、`available`、`sourceName`、`sourceUrl`、`snapshotDate`、`note`、`entries[]`）；`entries[]` 含 `rank`、`model`、`vendor`、`score`、`ci`、`openWeights`、`modelSlug`、`note`。`score` 为 `null` 表示暂无评分，`rank` 为 `null` 表示未排名，`available=false` 表示该榜单暂无数据。引用榜单时注明榜单名称、指标与 `snapshotDate`，不同分类的分数与单位不可直接混比。

### 采集状态与更新
- `collector_status`：返回 `persistence`、`running`、`updatedAt`、`lastRun`（最近一次运行统计与状态）、`sources[]`（各信息源 `lastSuccessAt` / `lastCheckedAt` / `consecutiveFailures` / `lastError`）、`pending`（待重试数量）、`stale`、`selfCheck`（自巡检间隔与最近/下次检查时间）。回答「采集是否正常 / 何时更新 / 哪些源失败」时使用。
- `refresh_data({ vendor?, dryRun? })`：同步触发一次官方信息源采集并写入。`vendor` 传厂商 slug 可只采集该厂商；`dryRun: true` 只演练不写入。可能耗时数分钟，**仅在用户明确要求更新数据时调用**，并说明可能需要等待；返回 `runId`、`startedAt`、`finishedAt`、`persisted`、`dryRun`、`totals`、`notes`、`failures`、`message`。`persisted=false` 时如实说明未写入及原因；完成后可用 `get_overview` 或 `collector_status` 复核。
- 若 `collector_status.running=true`，说明已有采集进行中，先告知用户，不要重复并发触发 `refresh_data`。

### 厂商 slug 参考
常用 slug：`openai`、`anthropic`、`google`、`deepseek`、`alibaba`、`meta`、`xai`、`moonshot`、`minimax`、`mistral`、`zai`、`amazon`、`baidu`、`tencent`、`xiaomi`、`stepfun`、`thinking-machines`、`bytedance`、`microsoft`、`nvidia`、`cohere`、`huawei`、`01-ai`、`baichuan`、`black-forest-labs`、`stability-ai`、`runway`。用户用中文名或别称时，先用 `list_vendors` 或 `search_models` 确认对应 slug，不要凭猜测调用 `get_vendor`。

## 常用工作流

1. **整体动态 / 最近发布**：`get_overview` → 需要更多记录时补充 `get_timeline`。
2. **了解某厂商**：`list_vendors` 找 slug → `get_vendor` 获取模型、时间线与榜单成绩。
3. **找模型或查详情**：`search_models` 找 slug → `get_model` 获取详情与各榜单分数。
4. **对比多个模型**：确认 slug 后一次调用 `compare_models`；按榜单 `category` 分组呈现，指出缺失项 `missing`。
5. **找 AI 站点 / 官方入口**：`list_workshop` 用关键词（如 `Kimi`、`豆包`）或分类过滤，给出站点链接与用途。
6. **条件筛选**：`list_models` 按 `vendor`、`category`、`query` 组合过滤；不确定类别时先不传 `category`。
7. **榜单问题**：`get_leaderboard` 传对应分类 id（不确定时先不传 `category` 查看可用分类）。
8. **更新数据**：先查 `collector_status` 确认 `running=false` → 调用 `refresh_data`（只想预览用 `dryRun: true`）→ 汇报写入结果或失败源。

## 回答约定
- 引用模型或事件时附带其 `officialUrl` / `sourceUrl` 作为来源；不要编造链接。
- 回答涉及统计、榜单或最新发布时，可说明 `updatedAt` / `snapshotDate`，避免把快照数据说成实时数据。
- 工具返回错误（如 slug 不存在）时，按错误提示先用列表或搜索工具确认正确 slug 再重试，不向用户暴露原始错误堆栈。
- 多个模型对比或榜单结果较多时，用表格总结关键列（模型、厂商、发布日期、分数/排名），并保留来源字段。
