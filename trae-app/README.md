# AIHUB 模型情报台（TRAE App）

AIHUB 是一个供用户与 Agent 共用的 AI 模型情报应用：端内界面展示主流 AI 厂商、模型发布时间线、参数与公开榜单，Agent 通过配套 MCP 工具查询、对比数据并触发官方信息源采集更新。应用基于 [TRAE App Kit](https://www.npmjs.com/package/@byted-trae/trae-app-kit) 开发，采用 TRAE 托管（Hosted）部署。

## 功能页面

- **首页**：概览统计、最新发布动态、厂商与榜单入口。
- **厂商目录**：厂商资料、旗下模型、时间线与榜单成绩。
- **模型时间线**：按年份归档的模型发布记录。
- **模型排行榜**：综合、编程、推理、数学、对话偏好、智能体编程、多模态、图像生成、视频生成等分类榜单及来源说明。
- **AI 工坊**：分类整理的 AI 站点导航（官方在线对话与官网/仓库入口）。
- **自动采集**：查看采集状态与信息源健康度，手动触发采集或演练。

## MCP 工具

工具注册在 `server/main.ts` 的 `defineApp.tools`，输入与输出结构定义在 `shared/schema.ts`，对模型可见的工具由 `skills/aihub/SKILL.md` 指引调用。

| 工具 | 可见性 | 说明 |
| --- | --- | --- |
| `show_app` | 模型 + 端内 | 打开应用主界面（Kit 内置） |
| `get_overview` | 模型 + 端内 | 概览统计、最近发布、综合榜前五 |
| `list_vendors` / `get_vendor` | 模型 + 端内 | 厂商列表与单个厂商详情 |
| `search_models` / `list_models` | 模型 + 端内 | 关键词搜索与按厂商/类别/关键词筛选模型 |
| `get_model` | 模型 + 端内 | 模型详情、时间线与各榜单得分 |
| `compare_models` | 模型 + 端内 | 一次对比 2–8 个模型的基础信息、参数与榜单得分 |
| `get_timeline` | 模型 + 端内 | 按厂商或年份查询发布时间线 |
| `get_leaderboard` | 模型 + 端内 | 榜单排名、分数、指标与来源 |
| `list_workshop` | 模型 + 端内 | AI 工坊站点导航（可按分类或关键词过滤） |
| `collector_status` | 模型 + 端内 | 采集运行状态、信息源健康度与自巡检信息 |
| `refresh_data` | 模型 + 端内 | 触发官方信息源采集（支持 `vendor`、`dryRun`） |
| `get_site_data` | 仅端内 | 界面渲染所需的完整数据集 |
| `start_refresh` | 仅端内 | 后台启动采集并立即返回 |
| `open_app` / `read_state` | 仅端内 | Global 入口与状态读取（Kit 内置） |

所有只读工具均声明 `readOnlyHint / idempotentHint`，`refresh_data` 与 `start_refresh` 标注为非只读的可写工具；预期业务错误返回 `isError`，输出通过 `shared/schema.ts` 的 Zod 结构校验后再写入 `structuredContent`。

## 应用 Skill

`skills/aihub/SKILL.md` 描述面向模型的业务调用指引：按意图选择工具、参数与返回字段、厂商 slug 与榜单分类对照、常用工作流和引用约定。修改工具名称、输入参数或返回结构时，需要同步更新该文件。

## HTTP API

`server/main.ts` 的 `routes` 提供与页面、工具共用的只读接口及采集入口：

- `GET /api/overview`、`/api/vendors`、`/api/vendor?slug=`、`/api/models`、`/api/model?slug=`
- `GET /api/timeline`、`/api/leaderboard`、`/api/search?q=`、`/api/collector/status`、`/api/state`、`/api/site-data`
- `POST /api/collector/refresh`（触发后台采集，带并发与频率限制）

## 目录结构

```text
server/main.ts              # defineApp：工具、HTTP 路由、自巡检 setup
server/analytics.ts         # 只读数据服务（概览、厂商、模型、时间线、榜单、对比、工坊）
server/repository.ts        # 数据仓储：TRAE 托管数据库优先，回退构建期种子
server/collector/           # 官方信息源采集流水线（发现、过滤、去重、写入）
server/seed/data.ts         # 构建期种子快照
shared/schema.ts            # 共享状态、工具输入/输出与数据 Zod 结构
shared/workshop.ts          # AI 工坊静态导航目录
web/                        # mountApp 端内与端外共用页面（TypeScript 渲染）
web/pages/                  # 首页、厂商、模型、时间线、榜单、工坊视图
skills/aihub/SKILL.md       # Agent 业务调用指引
package/                    # 能力包声明（.mcp.json、capabilities.json、plugin.json）
scripts/build.mjs           # 构建入口（委托 trae-app CLI）
trae-app.release.json       # 应用资料与发布配置
```

## 数据与采集

- **数据来源**：优先读取 TRAE 托管数据库；未绑定或读取失败时回退到构建期种子快照（`persistence` 字段可判断当前是否持久化）。
- **自动更新**：实例启动后每 5 分钟做一次水位自检，请求进入时也会检查数据是否过期并在后台补采；实例回收后由下次请求兜底，锁与水位保存在数据库中，避免重复采集。
- **手动更新**：界面「立即采集」、HTTP `POST /api/collector/refresh` 或 MCP `refresh_data` 触发；`dryRun: true` 只演练不写入。
- **来源标注**：厂商、模型与时间线记录带官方来源，榜单带指标、来源与快照日期；回答与展示时引用这些来源，不编造分数或日期。

## 开发与检查

```sh
npm install          # 安装依赖并生成 package-lock.json（需保留以用于发布）
npm run lint         # ESLint 检查
npm run typecheck    # TypeScript 类型检查
npm run check        # lint + typecheck + trae-app 静态检查
```

约束与约定：

- 不要启动本地监听服务（`npm run dev`、`npm start` 等），开发验证统一通过云端部署与 Preview。
- 保持 `skills/aihub/SKILL.md` 的 `name`、`mcp-servers` 与 `package/.mcp.json` 的服务 key（`aihub`）一致。
- 保持已有工具名称、`ui://` 资源 URI 与 Global 元数据稳定；新增业务能力优先扩展 `defineApp.tools` 并补齐输入输出结构。
- 相对 TypeScript 导入使用 `.js` 后缀，保持 `trae-app.structure.json` v1 契约。

## 构建与交付

构建与发布通过 TRAE App Developer Kit 完成，托管运行环境为 Node.js 20：

```sh
npm exec -- trae-app prepare-release NEW_OUTPUT --app-id APP_ID
```

该命令完成编译、结构检查并生成 FunctionWeb 部署源，不直接上传或发布；后续由 Developer Kit 上传部署源、部署并回读版本状态。`dist/`、`plugin/` 与 `package/` 下除 `.mcp.json`、`capabilities.json`、`plugin.json` 外的文件均为构建生成物，不要手动修改。应用名称、简介、分类、标签与使用指南维护在 `trae-app.release.json`。
