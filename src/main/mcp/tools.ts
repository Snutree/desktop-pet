/**
 * 灵犀 MCP 工具：任务全生命周期 + 密码本（只复制，不返回明文）
 *
 * 并发约定：
 *  - 每个 HTTP 请求独立的 MCP Server 实例，不共享会话状态，不用全局锁；
 *  - 修改任务必须带 expected_rev（来自 task_get / task_list）；冲突返回最新版本；
 *  - 追加进度是 append-only，不需要版本号，也不会让任务的 rev 变化；
 *  - 同一个客户端的写操作可用 request_id 做幂等重试。
 */
import crypto from 'node:crypto'
import * as z from 'zod/v4'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpClientInfo, McpScope } from '../../shared/mcp'
import type { TaskInput, TaskProgressLog, TaskRecord, TaskStatus } from '../../shared/types'
import { getDb } from '../storage/db'
import {
  addTaskLog,
  createTask,
  deleteTask,
  getTaskById,
  listTaskLogs,
  listTaskStatuses,
  listTasks,
  setTaskStatus,
  updateTask
} from '../storage/taskRepo'
import { searchEntries, getEntry, type VaultEntry } from '../vault/database'
import { copyWithAutoClear, vault } from '../vault/service'
import { addMcpAudit, getMcpIdempotent, saveMcpIdempotent } from './store'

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

export class McpToolError extends Error {
  code: string
  details?: Record<string, unknown>

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'McpToolError'
    this.code = code
    this.details = details
  }
}

export function fail(code: string, message: string, details?: Record<string, unknown>): never {
  throw new McpToolError(code, message, details)
}

export function success(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}

export function failure(err: unknown): CallToolResult {
  const e =
    err instanceof McpToolError
      ? err
      : new McpToolError(
          'INTERNAL_ERROR',
          `工具执行失败：${err instanceof Error ? err.message : String(err)}`
        )
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ error: e.code, message: e.message, ...(e.details ?? {}) })
      }
    ],
    isError: true
  }
}

/** 参数稳定序列化：用于判断同一 request_id 是否被不同参数复用 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function argsHash(args: Record<string, unknown>): string {
  const copy: Record<string, unknown> = { ...args }
  delete copy.request_id
  return crypto.createHash('sha256').update(stableStringify(copy)).digest('hex')
}

export function shortText(text: string, max = 40): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export interface RunOutput {
  data: unknown
  summary: string
}

/** 统一的工具执行外壳：幂等重放 + 审计 + 错误 → 可读的 MCP 错误结果 */
export function runTool(
  client: McpClientInfo,
  tool: string,
  args: Record<string, unknown>,
  run: () => RunOutput,
  opts: { idempotent?: boolean } = {}
): CallToolResult {
  const rawRequestId = args.request_id
  const requestId =
    typeof rawRequestId === 'string' && rawRequestId.trim() ? rawRequestId.trim().slice(0, 128) : null
  const useIdempotency = opts.idempotent === true && requestId !== null
  const hash = useIdempotency ? argsHash(args) : ''
  try {
    if (useIdempotency) {
      const cached = getMcpIdempotent(client.id, requestId)
      if (cached) {
        if (cached.tool !== tool || cached.argsHash !== hash) {
          fail(
            'IDEMPOTENCY_KEY_REUSED',
            '这个 request_id 已经用于另一组工具调用，请为新的调用换一个 request_id。'
          )
        }
        addMcpAudit({
          clientId: client.id,
          clientName: client.name,
          tool,
          requestId,
          ok: true,
          summary: '幂等重放：返回原成功结果'
        })
        return success(JSON.parse(cached.resultJson))
      }
    }

    const result = run()
    if (useIdempotency) {
      saveMcpIdempotent(client.id, requestId, tool, hash, result.data)
    }
    addMcpAudit({
      clientId: client.id,
      clientName: client.name,
      tool,
      requestId,
      ok: true,
      summary: result.summary
    })
    return success(result.data)
  } catch (err) {
    const e =
      err instanceof McpToolError
        ? err
        : new McpToolError(
            'INTERNAL_ERROR',
            `工具执行失败：${err instanceof Error ? err.message : String(err)}`
          )
    addMcpAudit({
      clientId: client.id,
      clientName: client.name,
      tool,
      requestId,
      ok: false,
      summary: `${e.code}: ${e.message}`
    })
    return failure(e)
  }
}

/**
 * 异步工具（目前只有 launcher_run）的公共外壳：审计 + 错误转换。
 * 启动操作每次调用都会真正执行，不提供 request_id 幂等重放。
 */
export async function runToolAsync(
  client: McpClientInfo,
  tool: string,
  args: Record<string, unknown>,
  run: () => Promise<RunOutput>
): Promise<CallToolResult> {
  const rawRequestId = args.request_id
  const requestId =
    typeof rawRequestId === 'string' && rawRequestId.trim() ? rawRequestId.trim().slice(0, 128) : null
  try {
    const result = await run()
    addMcpAudit({
      clientId: client.id,
      clientName: client.name,
      tool,
      requestId,
      ok: true,
      summary: result.summary
    })
    return success(result.data)
  } catch (err) {
    const e =
      err instanceof McpToolError
        ? err
        : new McpToolError(
            'INTERNAL_ERROR',
            `工具执行失败：${err instanceof Error ? err.message : String(err)}`
          )
    addMcpAudit({
      clientId: client.id,
      clientName: client.name,
      tool,
      requestId,
      ok: false,
      summary: `${e.code}: ${e.message}`
    })
    return failure(e)
  }
}

// ── 任务数据整形 ────────────────────────────────────────────

export function isoOrNull(ms: number | null | undefined): string | null {
  return ms == null ? null : new Date(ms).toISOString()
}

/** 本地日期 YYYY-MM-DD（与界面里 due_date 是本地零点一致） */
function dateOnly(ms: number | null | undefined): string | null {
  if (ms == null) return null
  const d = new Date(ms)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

function taskView(t: TaskRecord): Record<string, unknown> {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status_id: t.status_id,
    status: t.status_name,
    priority: t.priority,
    category: t.category,
    link: t.link,
    due_date: dateOnly(t.due_date),
    source_type: t.source_type,
    source_detail: t.source_detail,
    rev: t.rev,
    created_at: isoOrNull(t.created_at),
    updated_at: isoOrNull(t.updated_at)
  }
}

function taskSummaryView(t: TaskRecord): Record<string, unknown> {
  const view = taskView(t)
  delete view.description
  return {
    ...view,
    description_preview: t.description ? shortText(t.description, 120) : null
  }
}

function logView(l: TaskProgressLog): Record<string, unknown> {
  return {
    id: l.id,
    note: l.note,
    status_id: l.status_id,
    status: l.status_name,
    created_at: isoOrNull(l.created_at)
  }
}

function resolveStatus(raw: string | number): TaskStatus {
  const statuses = listTaskStatuses()
  let hit: TaskStatus | undefined
  if (typeof raw === 'number') hit = statuses.find((s) => s.id === raw)
  else {
    const key = raw.trim().toLowerCase()
    hit = statuses.find((s) => s.name.toLowerCase() === key)
    if (!hit && /^\d+$/.test(key)) hit = statuses.find((s) => s.id === Number(key))
  }
  if (!hit) {
    fail('STATUS_NOT_FOUND', `找不到状态「${String(raw)}」，请使用 task_statuses_list 返回的状态名。`, {
      available_statuses: statuses.map((s) => s.name)
    })
  }
  return hit
}

function parseDueDate(value: string | number | null): number | null {
  if (value === null) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) fail('INVALID_DUE_DATE', 'due_date 不是合法时间戳')
    return value
  }
  const s = value.trim()
  if (!s) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2]) - 1
    const d = Number(m[3])
    const dt = new Date(y, mo, d)
    if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) {
      fail('INVALID_DUE_DATE', `due_date「${s}」不是合法日期，请用 YYYY-MM-DD 或 ISO 8601。`)
    }
    return dt.getTime()
  }
  const t = Date.parse(s)
  if (Number.isNaN(t)) {
    fail('INVALID_DUE_DATE', `due_date「${s}」无法解析，请用 YYYY-MM-DD 或 ISO 8601。`)
  }
  return t
}

function assertRev(t: TaskRecord, expectedRev: number): void {
  if (t.rev !== expectedRev) {
    fail(
      'VERSION_CONFLICT',
      `任务 #${t.id} 已被其他操作修改（你看到的 rev=${expectedRev}，当前 rev=${t.rev}）。请读取最新 task 后重试。`,
      { current_rev: t.rev, latest_task: taskView(t) }
    )
  }
}

function taskIdArg(): z.ZodNumber {
  return z.number().int().positive().describe('任务 id')
}

function requestIdArg(): z.ZodOptional<z.ZodString> {
  return z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('可选幂等键；同一请求的重试请复用同一个值')
}

// ── 注册全部工具（按客户端 scope 过滤） ──────────────────────

const SCOPE_TOOL: Record<string, McpScope> = {
  task_statuses_list: 'tasks:read',
  task_list: 'tasks:read',
  task_get: 'tasks:read',
  task_create: 'tasks:write',
  task_update: 'tasks:write',
  task_set_status: 'tasks:write',
  task_add_log: 'tasks:write',
  task_delete: 'tasks:write',
  vault_search: 'vault:search',
  vault_copy: 'vault:copy'
}

export function registerMcpTools(server: McpServer, client: McpClientInfo): void {
  const allowed = new Set(client.scopes)
  const can = (tool: string): boolean => allowed.has(SCOPE_TOOL[tool])

  if (can('task_statuses_list')) {
    server.tool(
      'task_statuses_list',
      '列出任务追踪的全部状态（含 id、名称、颜色与任务数量），用于 task_list 过滤和 task_set_status。只读。',
      {},
      READ_ONLY,
      () =>
        runTool(client, 'task_statuses_list', {}, () => {
          const counts = new Map<number, number>()
          for (const t of listTasks()) counts.set(t.status_id, (counts.get(t.status_id) ?? 0) + 1)
          const statuses = listTaskStatuses().map((s) => ({
            id: s.id,
            name: s.name,
            color: s.color,
            task_count: counts.get(s.id) ?? 0
          }))
          return { data: { statuses }, summary: `返回 ${statuses.length} 个状态` }
        })
    )
  }

  if (can('task_list')) {
    server.tool(
      'task_list',
      '查询灵犀里的任务（按最近更新倒序）。可按状态名、优先级、关键词过滤；返回的每个任务带 rev，用于后续更新。只读。',
      {
        status: z.string().optional().describe('状态名称，例如「进行中」；省略 = 全部状态'),
        priority: z.enum(['high', 'medium', 'low']).optional().describe('优先级：high 高 / medium 中 / low 低'),
        query: z.string().max(200).optional().describe('关键词（标题、描述、分类）不区分大小写'),
        limit: z.number().int().min(1).max(100).optional().describe('最多返回多少条，默认 20'),
        offset: z.number().int().min(0).optional().describe('跳过多少条，默认 0')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'task_list', args as Record<string, unknown>, () => {
          let statusId: number | undefined
          if (args.status?.trim()) statusId = resolveStatus(args.status).id
          const q = args.query?.trim().toLowerCase() ?? ''
          const filtered = listTasks().filter((t) => {
            if (statusId !== undefined && t.status_id !== statusId) return false
            if (args.priority && t.priority !== args.priority) return false
            if (q) {
              const hay = `${t.title} ${t.description ?? ''} ${t.category ?? ''}`.toLowerCase()
              if (!hay.includes(q)) return false
            }
            return true
          })
          const limit = args.limit ?? 20
          const offset = args.offset ?? 0
          const page = filtered.slice(offset, offset + limit).map(taskSummaryView)
          return {
            data: { total: filtered.length, limit, offset, tasks: page },
            summary: `列出 ${page.length} / ${filtered.length} 条任务`
          }
        })
    )
  }

  if (can('task_get')) {
    server.tool(
      'task_get',
      '读取单个任务详情和最近进度时间线（带 rev 版本号）。修改任务前先调用它获取最新 rev。只读。',
      {
        id: taskIdArg(),
        log_limit: z.number().int().min(0).max(100).optional().describe('最多返回多少条最近进度，默认 20')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'task_get', args as Record<string, unknown>, () => {
          const task = getTaskById(args.id)
          if (!task) fail('TASK_NOT_FOUND', `任务 #${args.id} 不存在`)
          const logs = listTaskLogs(args.id)
          const limit = args.log_limit ?? 20
          return {
            data: {
              task: taskView(task),
              log_total: logs.length,
              logs: logs.slice(0, limit).map(logView)
            },
            summary: `读取任务 #${args.id}「${shortText(task.title)}」与 ${Math.min(logs.length, limit)} 条进度`
          }
        })
    )
  }

  if (can('task_create')) {
    server.tool(
      'task_create',
      '新建任务。返回带 rev 的完整任务。可传 request_id 作为幂等键：网络重试复用同一个 request_id 不会重复创建。',
      {
        title: z.string().min(1).max(300).describe('任务标题'),
        description: z.string().max(20000).optional().describe('任务描述'),
        priority: z.enum(['high', 'medium', 'low']).optional().describe('优先级，默认 medium'),
        category: z.string().max(100).optional().describe('分类'),
        link: z.string().max(2000).optional().describe('相关链接'),
        due_date: z
          .union([z.string(), z.number()])
          .nullable()
          .optional()
          .describe('期望完成日期：YYYY-MM-DD（本地日期）或 ISO 8601；null 表示不设置'),
        status: z.union([z.string(), z.number().int()]).optional().describe('状态名称（或状态 id），默认第一个状态'),
        source_type: z.enum(['client', 'internal', 'other']).optional().describe('来源类型，默认 other'),
        source_detail: z.string().max(500).optional().describe('来源说明，默认「MCP · 客户端名」'),
        request_id: requestIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'task_create',
          args as Record<string, unknown>,
          () => {
            const title = args.title.trim()
            if (!title) fail('INVALID_ARGUMENT', 'title 不能为空')
            const statusId = args.status !== undefined ? resolveStatus(args.status).id : undefined
            const input: TaskInput = {
              title,
              description: args.description,
              priority: args.priority ?? 'medium',
              category: args.category,
              link: args.link,
              source_type: args.source_type ?? 'other',
              source_detail: args.source_detail ?? `MCP · ${client.name}`.slice(0, 500),
              status_id: statusId
            }
            if (args.due_date !== undefined) input.due_date = parseDueDate(args.due_date)
            const task = createTask(input)
            if (!task) fail('CREATE_FAILED', '创建任务失败')
            return {
              data: { ok: true, task: taskView(task) },
              summary: `创建任务 #${task.id}「${shortText(task.title)}」`
            }
          },
          { idempotent: true }
        )
    )
  }

  if (can('task_update')) {
    server.tool(
      'task_update',
      '更新任务字段（只改传入的字段，不改状态）。必须传 expected_rev（从 task_get / task_list 获取）；若冲突会返回 VERSION_CONFLICT 和最新任务，请重读后再改。',
      {
        id: taskIdArg(),
        expected_rev: z.number().int().min(1).describe('你读取到的任务 rev 版本号'),
        title: z.string().min(1).max(300).optional().describe('新标题'),
        description: z.string().max(20000).nullable().optional().describe('新描述；null 清空'),
        priority: z.enum(['high', 'medium', 'low']).optional().describe('新优先级'),
        category: z.string().max(100).nullable().optional().describe('新分类；null 清空'),
        link: z.string().max(2000).nullable().optional().describe('新链接；null 清空'),
        due_date: z
          .union([z.string(), z.number()])
          .nullable()
          .optional()
          .describe('新期望完成日期：YYYY-MM-DD / ISO 8601 / null 清空'),
        source_type: z.enum(['client', 'internal', 'other']).optional().describe('来源类型'),
        source_detail: z.string().max(500).nullable().optional().describe('来源说明；null 清空'),
        request_id: requestIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'task_update',
          args as Record<string, unknown>,
          () => {
            type Patch = Omit<Partial<TaskInput>, 'description' | 'category' | 'link' | 'source_detail'> & {
              description?: string | null
              category?: string | null
              link?: string | null
              source_detail?: string | null
            }
            const patch: Patch = {}
            if (args.title !== undefined) {
              if (!args.title.trim()) fail('INVALID_ARGUMENT', 'title 不能为空')
              patch.title = args.title.trim()
            }
            if (args.description !== undefined) patch.description = args.description
            if (args.priority !== undefined) patch.priority = args.priority
            if (args.category !== undefined) patch.category = args.category
            if (args.link !== undefined) patch.link = args.link
            if (args.source_type !== undefined) patch.source_type = args.source_type
            if (args.source_detail !== undefined) patch.source_detail = args.source_detail
            if (args.due_date !== undefined) patch.due_date = parseDueDate(args.due_date)
            if (Object.keys(patch).length === 0) fail('EMPTY_PATCH', '没有需要更新的字段')

            const outcome = getDb().transaction((): 'ok' | 'not_found' => {
              const cur = getTaskById(args.id)
              if (!cur) return 'not_found'
              assertRev(cur, args.expected_rev)
              if (!updateTask(args.id, patch as Partial<TaskInput>)) return 'not_found'
              return 'ok'
            })()
            if (outcome === 'not_found') fail('TASK_NOT_FOUND', `任务 #${args.id} 不存在`)
            const task = getTaskById(args.id)!
            return {
              data: { ok: true, task: taskView(task) },
              summary: `更新任务 #${task.id}「${shortText(task.title)}」的字段：${Object.keys(patch).join(', ')}`
            }
          },
          { idempotent: true }
        )
    )
  }

  if (can('task_set_status')) {
    server.tool(
      'task_set_status',
      '切换任务状态（自动写入一条带状态快照的进度日志，并使 rev +1）。必须传 expected_rev；冲突时返回最新任务。',
      {
        id: taskIdArg(),
        status: z.union([z.string(), z.number().int()]).describe('目标状态名称或状态 id'),
        expected_rev: z.number().int().min(1).describe('你读取到的任务 rev 版本号'),
        note: z.string().max(5000).optional().describe('可选的状态变更备注，会写入进度时间线'),
        request_id: requestIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'task_set_status',
          args as Record<string, unknown>,
          () => {
            const target = resolveStatus(args.status)
            const outcome = getDb().transaction((): 'ok' | 'not_found' => {
              const cur = getTaskById(args.id)
              if (!cur) return 'not_found'
              assertRev(cur, args.expected_rev)
              if (!setTaskStatus(args.id, target.id, args.note)) return 'not_found'
              return 'ok'
            })()
            if (outcome === 'not_found') fail('TASK_NOT_FOUND', `任务 #${args.id} 不存在`)
            const task = getTaskById(args.id)!
            return {
              data: { ok: true, task: taskView(task) },
              summary: `任务 #${task.id} 状态 → ${target.name}`
            }
          },
          { idempotent: true }
        )
    )
  }

  if (can('task_add_log')) {
    server.tool(
      'task_add_log',
      '给任务追加一条进度备注（append-only，不改变状态，不需要 rev）。多个 AI 可以并发追加；请用 request_id 避免重试造成重复日志。',
      {
        id: taskIdArg(),
        note: z.string().min(1).max(5000).describe('进度备注内容'),
        request_id: requestIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'task_add_log',
          args as Record<string, unknown>,
          () => {
            const note = args.note.trim()
            if (!note) fail('INVALID_ARGUMENT', 'note 不能为空')
            const task = getTaskById(args.id)
            if (!task) fail('TASK_NOT_FOUND', `任务 #${args.id} 不存在`)
            const log = addTaskLog(args.id, note)
            if (!log) fail('ADD_LOG_FAILED', '写入进度失败')
            const fresh = getTaskById(args.id)!
            return {
              data: { ok: true, log: logView(log), task: taskView(fresh) },
              summary: `任务 #${args.id} 追加进度：${shortText(note, 60)}`
            }
          },
          { idempotent: true }
        )
    )
  }

  if (can('task_delete')) {
    server.tool(
      'task_delete',
      '删除任务及其进度时间线（不可恢复）。必须传 expected_rev 确认删的是你读到的那一版；默认权限需谨慎授予 tasks:write。',
      {
        id: taskIdArg(),
        expected_rev: z.number().int().min(1).describe('你读取到的任务 rev 版本号'),
        request_id: requestIdArg()
      },
      DESTRUCTIVE,
      (args) =>
        runTool(
          client,
          'task_delete',
          args as Record<string, unknown>,
          () => {
            const outcome = getDb().transaction((): 'ok' | 'not_found' => {
              const cur = getTaskById(args.id)
              if (!cur) return 'not_found'
              assertRev(cur, args.expected_rev)
              if (!deleteTask(args.id)) return 'not_found'
              return 'ok'
            })()
            if (outcome === 'not_found') fail('TASK_NOT_FOUND', `任务 #${args.id} 不存在`)
            return {
              data: { ok: true, deleted_id: args.id },
              summary: `删除任务 #${args.id}`
            }
          },
          { idempotent: true }
        )
    )
  }

  if (can('vault_search')) {
    server.tool(
      'vault_search',
      '在灵犀密码本中搜索网站/账号条目。只返回 id、名称、分类、账号、网址等元信息，永不返回密码或备注。密码本必须先由用户在灵犀里解锁；锁定状态下会报 VAULT_LOCKED。只读。',
      {
        query: z.string().max(200).optional().describe('按名称 / 账号 / 网址搜索；省略列出全部'),
        category: z.string().max(100).optional().describe('按分类过滤'),
        limit: z.number().int().min(1).max(50).optional().describe('最多返回多少条，默认 20'),
        offset: z.number().int().min(0).optional().describe('跳过多少条，默认 0')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'vault_search', args as Record<string, unknown>, () => {
          if (!vault.isUnlocked) {
            fail('VAULT_LOCKED', '密码本已锁定。请让用户在灵犀控制板中先解锁密码本，然后再试。')
          }
          const all = searchEntries(vault.conn, args.query?.trim() ?? '', args.category?.trim() || null)
          const limit = args.limit ?? 20
          const offset = args.offset ?? 0
          const items = all.slice(offset, offset + limit).map((e) => ({
            id: e.id,
            name: e.name,
            category: e.category,
            account: e.account || null,
            url: e.url || null,
            has_password: Boolean(e.password),
            has_note: Boolean(e.note),
            updated_at: e.updated_at
          }))
          return {
            data: { total: all.length, limit, offset, items },
            summary: `密码本搜索「${shortText(args.query?.trim() ?? '', 30)}」返回 ${items.length} / ${all.length} 条`
          }
        })
    )
  }

  if (can('vault_copy')) {
    server.tool(
      'vault_copy',
      '把密码本中某条目的密码（或账号）复制到系统剪贴板，30 秒后自动清空（若剪贴板未被改写）。只返回「已复制」和条目名，绝不返回密码明文；不要尝试再读取剪贴板。先用 vault_search 拿 entry_id。密码本必须先解锁。',
      {
        entry_id: z.number().int().positive().optional().describe('vault_search 返回的条目 id'),
        name: z.string().max(200).optional().describe('条目名称（精确匹配，便于 AI 直接按名称复制）'),
        field: z.enum(['password', 'account']).optional().describe('要复制的字段，默认 password'),
        request_id: requestIdArg()
      },
      { ...WRITE, idempotentHint: true },
      (args) =>
        runTool(
          client,
          'vault_copy',
          args as Record<string, unknown>,
          () => {
            if (!vault.isUnlocked) {
              fail('VAULT_LOCKED', '密码本已锁定。请让用户在灵犀控制板中先解锁密码本，然后再试。')
            }
            if (args.entry_id == null && !args.name?.trim()) {
              fail('INVALID_ARGUMENT', '请提供 entry_id 或 name')
            }
            let entry: VaultEntry | undefined
            if (args.entry_id != null) {
              entry = getEntry(vault.conn, args.entry_id)
              if (!entry) fail('ENTRY_NOT_FOUND', `密码本条 #${args.entry_id} 不存在`)
            } else {
              const name = args.name!.trim()
              const hits = searchEntries(vault.conn, name)
              const exact = hits.filter((e) => e.name.toLowerCase() === name.toLowerCase())
              if (exact.length === 1) entry = exact[0]
              else if (exact.length > 1 || hits.length > 1) {
                fail('AMBIGUOUS_ENTRY', '匹配到多个密码本条目，请用 entry_id 指定。', {
                  candidates: hits.slice(0, 10).map((e) => ({
                    id: e.id,
                    name: e.name,
                    account: e.account || null,
                    url: e.url || null
                  }))
                })
              } else if (hits.length === 1) entry = hits[0]
              else fail('ENTRY_NOT_FOUND', `没有找到名为「${name}」的密码本条目，请先用 vault_search 搜索。`)
            }
            if (!entry) fail('ENTRY_NOT_FOUND', '密码本条目不存在')
            const field = args.field ?? 'password'
            const text = field === 'password' ? entry.password : entry.account
            if (!text) {
              fail('EMPTY_FIELD', field === 'password' ? '该条目的密码为空' : '该条目的账号为空')
            }
            // 设计约定：只复制，不把明文返回给模型；copyWithAutoClear 内部会抑制剪贴板历史入库
            copyWithAutoClear(text)
            return {
              data: {
                ok: true,
                entry: { id: entry.id, name: entry.name },
                field,
                copied: true,
                auto_clear_seconds: 30,
                message: `已把「${entry.name}」的${field === 'password' ? '密码' : '账号'}复制到剪贴板，30 秒后自动清空。请直接告诉用户去粘贴，不要回显或猜测密码。`
              },
              summary: `复制密码本条 #${entry.id}「${shortText(entry.name)}」的 ${field} 到剪贴板`
            }
          },
          { idempotent: true }
        )
    )
  }
}
