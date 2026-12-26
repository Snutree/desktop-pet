/** 灵犀 MCP 接入：主进程 / preload / 渲染层共用的类型与常量 */

/** MCP 客户端可被授予的权限（每项都按客户端单独控制） */
export const MCP_SCOPES = [
  'tasks:read',
  'tasks:write',
  'launcher:read',
  'launcher:write',
  'prompts:read',
  'prompts:write',
  'vault:search',
  'vault:copy',
  'api:read',
  'api:write'
] as const
export type McpScope = (typeof MCP_SCOPES)[number]

export const MCP_SCOPE_LABELS: Record<McpScope, string> = {
  'tasks:read': '查看任务与进度',
  'tasks:write': '创建、更新、删除任务，追加进度',
  'launcher:read': '查看启动中心分组与启动项',
  'launcher:write': '管理启动项并运行程序',
  'prompts:read': '查看模板、版本与片段',
  'prompts:write': '创建、修改、删除模板与片段',
  'vault:search': '搜索密码本条目（不返回密码）',
  'vault:copy': '把密码 / 账号复制到剪贴板（不返回明文）',
  'api:read': '查看 API 连接器（隐藏密钥）',
  'api:write': '添加、修改、删除 API 连接器'
}

/** 写权限隐含对应读权限；vault:copy 隐含 vault:search */
export const MCP_SCOPE_DEPENDENCIES: Partial<Record<McpScope, McpScope[]>> = {
  'tasks:write': ['tasks:read'],
  'launcher:write': ['launcher:read'],
  'prompts:write': ['prompts:read'],
  'vault:copy': ['vault:search'],
  'api:write': ['api:read']
}

/** 带依赖关系的权限：写权限隐含读权限，复制权限隐含搜索权限 */
export function normalizeMcpScopes(input: readonly string[]): McpScope[] {
  const set = new Set(input.filter((s): s is McpScope => (MCP_SCOPES as readonly string[]).includes(s)))
  for (const [scope, deps] of Object.entries(MCP_SCOPE_DEPENDENCIES) as [McpScope, McpScope[]][]) {
    if (set.has(scope)) for (const dep of deps) set.add(dep)
  }
  return MCP_SCOPES.filter((s) => set.has(s))
}

/** 勾选 / 取消一项权限时自动补齐或撤销关联权限（渲染层与主进程共用） */
export function toggleMcpScope(list: readonly McpScope[], target: McpScope): McpScope[] {
  const next = new Set(list)
  if (next.has(target)) {
    next.delete(target)
    for (const [scope, deps] of Object.entries(MCP_SCOPE_DEPENDENCIES) as [McpScope, McpScope[]][]) {
      if (deps.includes(target)) next.delete(scope)
    }
  } else {
    next.add(target)
    for (const dep of MCP_SCOPE_DEPENDENCIES[target] ?? []) next.add(dep)
  }
  return MCP_SCOPES.filter((s) => next.has(s))
}

export function isValidMcpScope(scope: string): scope is McpScope {
  return (MCP_SCOPES as readonly string[]).includes(scope)
}

/** 默认本地 MCP 端口（只监听 127.0.0.1） */
export const DEFAULT_MCP_PORT = 8765

/** MCP 客户端（不含 Token / Token 哈希） */
export interface McpClientInfo {
  id: string
  name: string
  scopes: McpScope[]
  createdAt: number
  lastUsedAt: number | null
}

/** MCP 调用审计（绝不记录密码 / 剪贴板内容） */
export interface McpAuditEntry {
  id: number
  clientId: string
  clientName: string
  tool: string
  requestId: string | null
  ok: boolean
  summary: string
  createdAt: number
}

/** 控制板「AI 接入」页的状态快照 */
export interface McpState {
  enabled: boolean
  port: number
  running: boolean
  /** 启动失败原因（如端口被占用），成功时为 null */
  error: string | null
  /** 供 AI 客户端填写的地址（仅在 running 时可用） */
  url: string
  clients: McpClientInfo[]
  audit: McpAuditEntry[]
}

export interface McpActionResult {
  ok: boolean
  error?: string
  state?: McpState
}

export interface McpCreateClientResult extends McpActionResult {
  client?: McpClientInfo
  /** 仅在创建 / 重置 Token 时返回一次，之后无法取回 */
  token?: string
}
