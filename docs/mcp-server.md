# 灵犀 MCP 接入说明

> 给 AI（豆包、Dify 等）读取项目进度、更新任务、使用启动中心 / 模板库 / API 配置、按需复制网站密码用。
> 实现位置：`src/main/mcp/`、`src/renderer/panel/views/PanelMcp.vue`。

## 1. 启用

1. 控制板左侧 → **AI 接入** → 点「启用 MCP 服务」。
2. 服务默认监听 **只限本机** 的 `http://127.0.0.1:8765/mcp`；端口可在页面修改（1024–65535）。
3. 在「新建客户端」填名称、勾选权限 → 生成 Token。**Token 只显示一次**，页面离开后不再可取回；忘了就「重置 Token」。
4. 页面下方「给 AI 的工具」「最近调用」可查看当前能力和调用审计。

协议：MCP **Streamable HTTP**（无状态，每个 POST 按 JSON-RPC 处理；`enableJsonResponse`，直接返回 JSON）。
鉴权：每个请求带 `Authorization: Bearer <Token>`。`GET /health` 返回 `{ ok: true, service: 'lingx-mcp' }`，不暴露数据。
无状态服务不提供 GET SSE 流（返回 405）。

## 2. 接入示例

### Dify（作为 MCP 客户端）

Dify v1.6.0+ 内置 MCP 支持（工具 → MCP → 添加服务器）；只支持 HTTP transport。

| 字段 | 值 |
|---|---|
| URL | `http://127.0.0.1:8765/mcp` |
| 名称 / 标识 | `lingx`（自定义） |
| Custom Header | `Authorization: Bearer <该客户端的Token>` |

- 自托管 Dify 与灵犀在同一台机器：直接填上述地址。
- Dify 用 Docker 跑：容器中的 127.0.0.1 不是宿主机，请改用 `host.docker.internal`（或宿主机局域网 IP），并确认 Dify 的出网 / SSRF 策略允许该地址。
- **Dify Cloud、豆包等云端服务无法访问你电脑的 127.0.0.1**：需要自己的公网 HTTPS 隧道 / 中转，把公网地址转发到本地 8765；云端服务只应拿到受限权限的客户端 Token。不要把 8765 端口无鉴权暴露到公网。

### 豆包电脑版

部分版本在「插件・技能・伙伴 → 自定义连接器」里可添加 HTTP MCP 地址和自定义 Header：

- URL：`http://127.0.0.1:8765/mcp`
- Header：`Authorization: Bearer <Token>`

入口名称和是否允许本机地址随豆包版本变化；如果客户端强制公网 HTTPS，就通过 HTTPS 隧道接入。

### 通用客户端配置

```json
{
  "mcpServers": {
    "lingx": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8765/mcp",
      "headers": { "Authorization": "Bearer <Token>" }
    }
  }
}
```

## 3. 权限与工具

权限按每个客户端单独授予；写权限自动包含读权限，复制权限自动包含搜索权限。

| 权限 | 工具 | 说明 |
|---|---|---|
| `tasks:read` | `task_list` `task_get` `task_statuses_list` | 查询任务、状态与进度 |
| `tasks:write` | `task_create` `task_update` `task_set_status` `task_add_log` `task_delete` | 建任务、改字段、改状态、追加进度、删任务 |
| `launcher:read` | `launcher_groups_list` `launcher_list` `launcher_get` | 查看启动中心分组、启动项 |
| `launcher:write` | `launcher_create` `launcher_update` `launcher_delete` `launcher_run` `launcher_group_create` `launcher_group_rename` `launcher_group_delete` | 管理分组 / 启动项，启动本地程序 |
| `prompts:read` | `prompt_categories_list` `prompt_list` `prompt_get` `prompt_render` `prompt_versions_list` `prompt_snippets_list` | 查看模板、版本、片段，渲染正文 |
| `prompts:write` | `prompt_create` `prompt_update` `prompt_delete` `prompt_duplicate` `prompt_version_restore` `prompt_snippet_save` `prompt_snippet_delete` | 管理模板、版本、片段 |
| `vault:search` | `vault_search` | 只返回 id / 名称 / 分类 / 账号 / 网址 / 是否有密码或备注等元信息；不返回密码和备注 |
| `vault:copy` | `vault_copy` | 把密码或账号复制到系统剪贴板；只返回「已复制」和条目名 |
| `api:read` | `api_status` `api_connectors_list` | 查看 DataHub 状态与连接器（密钥隐藏） |
| `api:write` | `api_connector_create` `api_connector_update` `api_connector_delete` | 新增 / 修改 / 删除 API 数据源连接器 |

没有权限的工具不会出现在该客户端的 `tools/list` 中。全部权限开启时共 38 个工具。
**注意**：本次升级新增的 `launcher:*` / `prompts:*` / `api:*` 权限不会自动授予已有客户端（最小权限原则）——请在「AI 接入」里给要用的客户端勾上对应权限，新会话的 `tools/list` 才会出现这些工具。

### 任务字段

- `priority`: `high` / `medium` / `low`
- `due_date`: `YYYY-MM-DD`（本地日期）或 ISO 8601；`null` 清空
- 返回的 `created_at` / `updated_at` 是 ISO 8601（UTC），`due_date` 是本地 `YYYY-MM-DD`
- 每个任务带 `rev`（乐观锁版本号）

### 并发约定（重要）

- **不同任务**：可并发修改，各自 `expected_rev` 校验，互不等待。
- **同一任务**：`task_update` / `task_set_status` / `task_delete` 必须带 `expected_rev`。若期间别人改过，返回 `VERSION_CONFLICT`，附带 `current_rev` 和 `latest_task`；读取最新版本再改，不会静默覆盖。
- **追加进度**：`task_add_log` 是 append-only，不需要 `rev`，多个 AI 可同时追加；它**不会**改变任务 `rev`。
- **幂等重试**：写工具可带 `request_id`（≤128 字符）。同一客户端同 `request_id` 重试会返回第一次的成功结果，不重复创建 / 写日志 / 改状态；同 key 换参数会报 `IDEMPOTENCY_KEY_REUSED`。幂等结果保留 7 天。
- 服务端无全局任务锁 / 请求队列；每个 HTTP 请求独立的 MCP Server 实例，数据库操作是短事务（WAL + busy_timeout 5000ms）。SQLite 引擎同一时刻只允许一个写事务，但各次写入是毫秒级，不会等前一个 AI 的整段工作流结束。

### 密码本约定

- 必须先在灵犀控制板里解锁密码本；锁定状态 `vault_search` / `vault_copy` 都返回 `VAULT_LOCKED`。MCP 不提供解锁或主密码输入。
- `vault_copy` 参数：`entry_id`（推荐，来自 `vault_search`）或精确的 `name`；`field`: `password`（默认）| `account`。
- 密码 / 账号由主进程写入系统剪贴板，**不进入工具返回内容，也不进入模型上下文**；30 秒后如果剪贴板未被改写则自动清空。
- 该复制路径会抑制剪贴板历史入库（界面上的密码本「复制」也一起修复），不会在剪贴板历史里留下明文。
- 审计只记动作摘要（哪个客户端复制了哪条密码的字段），不记明文。

### 启动中心约定

- `launcher_list` 可按分组（名称或 id）、关键词、标签过滤；`launcher_get` 看单个启动项。
- `launcher_create` 的 `file_path` 必须是本机存在的 `.exe` / `.bat` / `.cmd` 绝对路径；省略 `group_id` 放默认分组。`launcher_update` 只改传入字段；`launcher_delete` 只删启动项记录，不删原文件；删除分组会连带删除组内启动项记录（默认分组不可删、不可改名）。
- `launcher_run` 会**真实启动**程序（等同双击）；`run_as_admin` / `force_admin` 会触发 UAC。它有外部副作用，每次调用都会启动一次，**不使用 request_id 幂等重放**，确定是用户意图前不要调用或重试。
- 启动中心的分组 / 启动项默认分组、路径校验与界面使用同一仓储，操作后界面刷新看到。

### 模板库约定

- `prompt_render` 是只读渲染：传 `values`（变量名 → 字符串 / 数字 / 布尔 / null），返回 `text`、`missing`、`missing_details`、`errors`、`used_snippets`、`stats`；不修改填写缓存，也不写剪贴板。未传的变量使用默认值 / 系统变量，仍为空的返回缺失。
- `prompt_create` 只需 `title` + `content`；正文里的 `{{变量}}`、`{{#if 变量}}`、`{{> 片段key}}` 会自动识别并补齐变量定义。也可用 `variables` 显式传 label / type / required / options 等。
- `prompt_update` 只改传入字段，并保留原变量定义；它会产生新版本快照。`prompt_versions_list` 看历史，`prompt_version_restore` 恢复成新版本。
- `prompt_snippet_save` 更新时要传片段 id 和完整的 key / title / content；`prompt_snippet_delete` 对仍被模板引用的片段会拒绝删除。
- 模板写入没有 `rev` 乐观锁（最后写入生效）；写工具可带 `request_id` 做幂等重试。模板内容可能较长，列表只给摘要，正文用 `prompt_get` 取。

### API 配置（DataHub 连接器）约定

- `api_status` 返回本地 Webhook 端口 / 是否运行 / 连接器数量；`api_connectors_list` 返回连接器名称、类型、URL、是否启用、轮询设置、`has_token`、`request_header_names`、`has_request_body`。**不返回 token、请求头值、请求体内容**。
- `api_connector_create`：`kind: webhook | poll`。poll 必须有 http/https URL，`poll_interval_sec ≥ 10`（默认 60），支持 GET/POST、自定义 `request_headers` 对象、`request_body`（字符串或 JSON 对象）。
- `api_connector_update` 只改传入字段；`token` / `request_headers` / `request_body` 传 `null` 可清空。修改后会立即重启轮询器并通知界面刷新。
- webhook 连接器返回值只给 `webhook_path` / `webhook_url_no_token`；带校验 token 的完整接收地址请在界面「API 配置」里复制。`api_connector_delete` 停止并删除连接器。

### 主要错误码

| 错误码 | 含义 |
|---|---|
| `VAULT_LOCKED` | 密码本尚未解锁 |
| `VERSION_CONFLICT` | 任务的 rev 已过期（响应里带 latest_task） |
| `TASK_NOT_FOUND` | 任务不存在 |
| `STATUS_NOT_FOUND` | 状态名不存在（响应里带可选状态） |
| `IDEMPOTENCY_KEY_REUSED` | 同一 request_id 被用于不同参数 / 工具 |
| `AMBIGUOUS_ENTRY` | 密码本 name 匹配到多条（响应里带候选） |
| `ENTRY_NOT_FOUND` / `EMPTY_FIELD` | 密码本条目不存在 / 该字段为空 |
| `LAUNCHER_GROUP_NOT_FOUND` / `LAUNCHER_ENTRY_NOT_FOUND` | 启动中心分组 / 启动项不存在 |
| `INVALID_LAUNCHER_FILE` / `LAUNCHER_RUN_FAILED` | 启动文件不支持 / 启动失败 |
| `PROMPT_TEMPLATE_NOT_FOUND` / `PROMPT_SNIPPET_DELETE_FAILED` | 模板不存在 / 片段仍被引用等 |
| `INVALID_API_URL` / `API_CONNECTOR_NOT_FOUND` | API 连接器 URL 不合法 / 连接器不存在 |

## 4. 安全模型

- 仅监听 127.0.0.1，默认关闭；Token 只存 SHA-256 哈希（`mcp_clients.token_hash`），页面仅在新建 / 重置时显示一次。
- 每个客户端独立 permissions，页面上可勾选修改；重置 Token 后旧 Token 立即 401。
- 审计最多保留 500 条，不记录密码、备注、剪贴板文本、API token / 请求头值 / 请求体内容。
- 页面复制 Token / 地址走主进程 `mcp:copyText`，并抑制其进入剪贴板历史。
- 注意：只要数据被模型读到，它就会进入宿主（豆包 / Dify）的上下文或日志；密码设计为不回显，只复制供你手动粘贴。

## 5. 数据库（schema v9）

- `tasks.rev INTEGER NOT NULL DEFAULT 1`：字段 / 状态变更时 +1（进度日志不改变它）。
- `mcp_clients`：id / name / token_hash / scopes_json / created_at / last_used_at。
- `mcp_audit`：最近 500 条调用摘要。
- `mcp_idempotency`：`(client_id, request_id)` 唯一，保存成功结果 JSON 和参数哈希。
- 老库 v8 → v9 迁移前自动备份；打开数据库时设置 `busy_timeout = 5000`。

## 6. 扩展能力验收（v9 后续）

- 10 个新增启动中心工具：分组 / 启动项 CRUD；实际 `launcher_run` 执行了一个 .cmd 并把运行次数 +1；.txt 被拒；默认分组不能删。
- 13 个模板库工具：新建 / 自动变量；带条件与片段的渲染（缺失提示、填值成功）；更新出版本 2；恢复版本 1 成为版本 3；复制、删除、被引用片段拒绝删除。
- 5 个 API 配置工具：poll 连接器真实请求本地测试 API（带上 X-Token 和自定义 Header），消息进入 DataHub；返回值 / 列表 / 审计不含 token 或 Header 值；可清空密钥、停用、删除；webhook 连接器创建后真实 POST 进入消息中心。
- 权限过滤：`launcher:read` 只看到 3 个只读工具，`prompts:read` 只看到 6 个只读工具，`api:read` 只看到 2 个只读工具；`launcher:write` 自动包含读权限（10 个工具）。
