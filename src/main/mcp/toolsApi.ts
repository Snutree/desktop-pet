/**
 * MCP 工具：API 配置（DataHub 的数据源连接器）
 *
 * 安全约定：连接器的 token / requestHeaders / requestBody 可能含密钥，列表和返回值只给
 * 「是否有 / Header 名称」，不回显值；写工具接受新值但不会把旧值读回给模型。
 */
import * as z from 'zod/v4'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { McpClientInfo } from '../../shared/mcp'
import type { DataSource } from '../../shared/datahub'
import * as dataStore from '../datahub/store'
import { refreshDataHubConnectors } from '../datahub/index'
import { isServerRunning, WEBHOOK_PORT } from '../datahub/server'
import { fail, isoOrNull, runTool, shortText } from './tools'

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const
const DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
} as const

function reqIdArg(): z.ZodOptional<z.ZodString> {
  return z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('可选幂等键；同一调用重试时复用同一个值')
}

function headerNames(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const obj = JSON.parse(raw) as unknown
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
    return Object.keys(obj as Record<string, unknown>)
  } catch {
    return []
  }
}

function connectorView(c: DataSource): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    enabled: c.enabled,
    url: c.kind === 'poll' ? c.url : null,
    poll_interval_sec: c.kind === 'poll' ? (c.pollIntervalSec ?? 60) : null,
    method: c.kind === 'poll' ? (c.method ?? 'GET') : null,
    has_token: Boolean(c.token),
    request_header_names: headerNames(c.requestHeaders),
    has_request_body: Boolean(c.requestBody),
    webhook_path: c.kind === 'webhook' ? `/webhook/${c.id}` : null,
    webhook_url_no_token:
      c.kind === 'webhook' ? `http://127.0.0.1:${WEBHOOK_PORT}/webhook/${c.id}` : null,
    created_at: isoOrNull(c.createdAt)
  }
}

function dataHubStatus(): Record<string, unknown> {
  const connectors = dataStore.listConnectors()
  return {
    webhook: {
      host: '127.0.0.1',
      port: WEBHOOK_PORT,
      running: isServerRunning()
    },
    connectors_total: connectors.length,
    connectors_enabled: connectors.filter((c) => c.enabled).length
  }
}

function validatePollUrl(raw: string | undefined): string {
  const u = raw?.trim() ?? ''
  if (!u) fail('INVALID_API_URL', '轮询连接器必须填写接口 URL')
  try {
    const parsed = new URL(u)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      fail('INVALID_API_URL', '接口 URL 只支持 http / https')
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'McpToolError') throw err
    fail('INVALID_API_URL', `接口 URL 无法解析：${u}`)
  }
  return u
}

function headersToJson(raw: Record<string, string> | null | undefined): string | undefined {
  if (raw === null) return undefined
  if (raw === undefined) return undefined
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    const k = key.trim()
    if (!k) continue
    clean[k] = String(value)
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : undefined
}

function bodyToJson(raw: string | Record<string, unknown> | null | undefined): string | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw === 'string') return raw.trim() ? raw : undefined
  return JSON.stringify(raw)
}

function requireConnector(id: string): DataSource {
  const c = dataStore.getConnector(id)
  if (!c) fail('API_CONNECTOR_NOT_FOUND', `数据源连接器 ${id} 不存在`)
  return c
}

export function registerApiTools(server: McpServer, client: McpClientInfo): void {
  const allowed = new Set(client.scopes)
  const canRead = allowed.has('api:read')
  const canWrite = allowed.has('api:write')
  if (!canRead && !canWrite) return

  if (canRead) {
    server.tool(
      'api_status',
      '查看消息中心 API 配置的运行状态：本地 Webhook 是否运行、端口、连接器数量。只读。',
      {},
      READ_ONLY,
      (args) =>
        runTool(client, 'api_status', args as Record<string, unknown>, () => ({
          data: dataHubStatus(),
          summary: '读取 API 配置运行状态'
        }))
    )

    server.tool(
      'api_connectors_list',
      '列出 API 配置的数据源连接器（名称、类型、URL、是否启用、轮询设置、是否有 token / 请求头 / 请求体）。不会返回 token、Header 值或请求体内容。只读。',
      {},
      READ_ONLY,
      (args) =>
        runTool(client, 'api_connectors_list', args as Record<string, unknown>, () => {
          const connectors = dataStore.listConnectors().map(connectorView)
          return {
            data: { ...dataHubStatus(), connectors },
            summary: `返回 ${connectors.length} 个 API 连接器（密钥已隐藏）`
          }
        })
    )
  }

  if (canWrite) {
    server.tool(
      'api_connector_create',
      '新增 API 数据源连接器。webhook 用于接收第三方推送；poll 定时拉取外部接口。token / request_headers / request_body 是写入用的密钥，工具不会返回它们的值。',
      {
        name: z.string().min(1).max(80).describe('数据源名称'),
        kind: z.enum(['webhook', 'poll']).describe('webhook：接收推送 / poll：定时拉取外部 API'),
        url: z.string().max(2000).optional().describe('poll 必填：接口 URL（http/https）'),
        token: z.string().max(500).optional().describe('可选：webhook 校验 token / poll 请求的 X-Token'),
        poll_interval_sec: z.number().int().min(10).max(86400).optional().describe('poll 轮询间隔（秒），默认 60，最小 10'),
        method: z.enum(['GET', 'POST']).optional().describe('poll 请求方法，默认 GET'),
        request_headers: z
          .record(z.string(), z.string())
          .optional()
          .describe('poll 自定义请求头（如 {"Authorization":"Bearer xxx"}），只写不回显'),
        request_body: z
          .union([z.string(), z.record(z.string(), z.unknown())])
          .optional()
          .describe('poll POST 请求体（字符串或 JSON 对象）'),
        enabled: z.boolean().optional().describe('是否启用，默认 true'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'api_connector_create',
          args as Record<string, unknown>,
          () => {
            const kind = args.kind
            const url = kind === 'poll' ? validatePollUrl(args.url) : (args.url ?? '').trim()
            const conn = dataStore.addConnector({
              name: args.name.trim(),
              kind,
              url,
              token: args.token?.trim() || undefined,
              pollIntervalSec: kind === 'poll' ? (args.poll_interval_sec ?? 60) : undefined,
              method: kind === 'poll' ? (args.method ?? 'GET') : undefined,
              requestHeaders: kind === 'poll' ? headersToJson(args.request_headers) : undefined,
              requestBody: kind === 'poll' ? bodyToJson(args.request_body) : undefined,
              enabled: args.enabled ?? true
            })
            refreshDataHubConnectors()
            return {
              data: { ok: true, connector: connectorView(conn) },
              summary: `新增 ${kind === 'poll' ? '轮询' : 'Webhook'} 连接器「${shortText(conn.name)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'api_connector_update',
      '修改 API 数据源连接器（仅改传入字段）：名称、URL、token、启用状态、轮询间隔、方法、请求头、请求体。传 null 可清空 token / 请求头 / 请求体。响应与列表永远不会回显密钥。',
      {
        id: z.string().min(1).max(100).describe('连接器 id（api_connectors_list 返回）'),
        name: z.string().min(1).max(80).optional().describe('新名称'),
        url: z.string().max(2000).optional().describe('poll 连接器的新 URL'),
        token: z.string().max(500).nullable().optional().describe('新 token；null 清空'),
        poll_interval_sec: z.number().int().min(10).max(86400).optional().describe('新轮询间隔（秒）'),
        method: z.enum(['GET', 'POST']).optional().describe('新请求方法'),
        request_headers: z
          .record(z.string(), z.string())
          .nullable()
          .optional()
          .describe('新的完整请求头对象；null 清空'),
        request_body: z
          .union([z.string(), z.record(z.string(), z.unknown())])
          .nullable()
          .optional()
          .describe('新的请求体；null 清空'),
        enabled: z.boolean().optional().describe('启用 / 停用'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'api_connector_update',
          args as Record<string, unknown>,
          () => {
            const cur = requireConnector(args.id)
            const patch: Partial<DataSource> = {}
            if (args.name !== undefined) patch.name = args.name.trim()
            if (args.enabled !== undefined) patch.enabled = args.enabled
            if (args.token !== undefined) patch.token = args.token === null ? undefined : args.token.trim() || undefined
            if (args.method !== undefined) patch.method = args.method
            if (args.poll_interval_sec !== undefined) patch.pollIntervalSec = args.poll_interval_sec
            if (args.url !== undefined) {
              if (cur.kind !== 'poll') fail('INVALID_ARGUMENT', '只有 poll 连接器需要 URL')
              patch.url = validatePollUrl(args.url)
            }
            if (args.request_headers !== undefined) {
              if (cur.kind !== 'poll') fail('INVALID_ARGUMENT', '只有 poll 连接器支持请求头')
              patch.requestHeaders = headersToJson(args.request_headers)
            }
            if (args.request_body !== undefined) {
              if (cur.kind !== 'poll') fail('INVALID_ARGUMENT', '只有 poll 连接器支持请求体')
              patch.requestBody = bodyToJson(args.request_body)
            }
            if (Object.keys(patch).length === 0) fail('EMPTY_PATCH', '没有需要更新的字段')
            if (!dataStore.updateConnector(args.id, patch)) fail('API_CONNECTOR_UPDATE_FAILED', '更新连接器失败')
            refreshDataHubConnectors()
            const updated = requireConnector(args.id)
            return {
              data: { ok: true, connector: connectorView(updated) },
              summary: `更新 API 连接器「${shortText(updated.name)}」：${Object.keys(patch).join(', ')}`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'api_connector_delete',
      '删除一个 API 数据源连接器（不可恢复；停止对应轮询，不影响其他连接器）。',
      {
        id: z.string().min(1).max(100).describe('连接器 id'),
        request_id: reqIdArg()
      },
      DESTRUCTIVE,
      (args) =>
        runTool(
          client,
          'api_connector_delete',
          args as Record<string, unknown>,
          () => {
            const cur = requireConnector(args.id)
            if (!dataStore.deleteConnector(args.id)) fail('API_CONNECTOR_DELETE_FAILED', '删除连接器失败')
            refreshDataHubConnectors()
            return {
              data: { ok: true, deleted_id: args.id },
              summary: `删除 API 连接器「${shortText(cur.name)}」`
            }
          },
          { idempotent: true }
        )
    )
  }
}
