/** MCP 工具：启动中心（分组 / 启动项 CRUD + 启动程序） */
import path from 'node:path'
import * as z from 'zod/v4'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { McpClientInfo } from '../../shared/mcp'
import type { LauncherEntry, LauncherGroup, LauncherInput, LauncherType } from '../../shared/types'
import {
  addEntry,
  addGroup,
  deleteEntry,
  deleteGroup,
  getDefaultGroup,
  getEntry,
  listEntries,
  listGroups,
  recordRun,
  renameGroup,
  updateEntry
} from '../storage/launcherRepo'
import { runLauncherEntry } from '../launcher/runner'
import { fail, isoOrNull, runTool, runToolAsync, shortText } from './tools'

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

function groupView(g: LauncherGroup): Record<string, unknown> {
  return {
    id: g.id,
    name: g.name,
    is_default: g.is_default === 1,
    count: g.count ?? 0,
    created_at: isoOrNull(g.created_at)
  }
}

function entryView(e: LauncherEntry): Record<string, unknown> {
  return {
    id: e.id,
    name: e.name,
    type: e.type,
    file_path: e.file_path,
    dir_path: e.dir_path,
    group_id: e.group_id,
    group: e.group_name ?? null,
    tags: e.tags,
    run_as_admin: e.run_as_admin === 1,
    last_run_at: isoOrNull(e.last_run_at),
    run_count: e.run_count,
    created_at: isoOrNull(e.created_at),
    updated_at: isoOrNull(e.updated_at)
  }
}

function resolveGroup(ref: string | number): LauncherGroup {
  const groups = listGroups()
  let hit: LauncherGroup | undefined
  if (typeof ref === 'number') hit = groups.find((g) => g.id === ref)
  else {
    const key = ref.trim().toLowerCase()
    hit = groups.find((g) => g.name.toLowerCase() === key)
    if (!hit && /^\d+$/.test(key)) hit = groups.find((g) => g.id === Number(key))
  }
  if (!hit) {
    fail('LAUNCHER_GROUP_NOT_FOUND', `找不到启动中心分组「${String(ref)}」`, {
      available_groups: groups.map((g) => ({ id: g.id, name: g.name }))
    })
  }
  return hit
}

function requireLauncher(args: { id: number }): LauncherEntry {
  const entry = getEntry(args.id)
  if (!entry) fail('LAUNCHER_ENTRY_NOT_FOUND', `启动项 #${args.id} 不存在`)
  return entry
}

export function registerLauncherTools(server: McpServer, client: McpClientInfo): void {
  const allowed = new Set(client.scopes)
  const canRead = allowed.has('launcher:read')
  const canWrite = allowed.has('launcher:write')
  if (!canRead && !canWrite) return

  if (canRead) {
    server.tool(
      'launcher_groups_list',
      '列出启动中心的所有分组（id / 名称 / 是否默认 / 启动项数量）。只读。',
      {},
      READ_ONLY,
      (args) =>
        runTool(client, 'launcher_groups_list', args as Record<string, unknown>, () => {
          const groups = listGroups().map(groupView)
          return { data: { groups }, summary: `返回 ${groups.length} 个启动分组` }
        })
    )

    server.tool(
      'launcher_list',
      '列出启动中心的启动项（名称、类型、文件路径、分组、标签、管理员启动、最近启动时间）。可按分组 / 关键词 / 标签过滤。只读。',
      {
        group: z.union([z.string(), z.number().int()]).optional().describe('分组名称或分组 id；省略 = 全部分组'),
        query: z.string().max(300).optional().describe('关键词（名称、路径、标签）不区分大小写'),
        tag: z.string().max(60).optional().describe('按标签精确过滤'),
        limit: z.number().int().min(1).max(500).optional().describe('最多返回多少条，默认 100'),
        offset: z.number().int().min(0).optional().describe('跳过多少条，默认 0')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'launcher_list', args as Record<string, unknown>, () => {
          const groupId = args.group !== undefined ? resolveGroup(args.group).id : undefined
          const q = args.query?.trim().toLowerCase() ?? ''
          const tag = args.tag?.trim()
          const filtered = listEntries(groupId ?? null).filter((e) => {
            if (tag && !e.tags.includes(tag)) return false
            if (q) {
              const hay = `${e.name} ${e.file_path} ${e.group_name ?? ''} ${e.tags.join(' ')}`.toLowerCase()
              if (!hay.includes(q)) return false
            }
            return true
          })
          const limit = args.limit ?? 100
          const offset = args.offset ?? 0
          const page = filtered.slice(offset, offset + limit).map(entryView)
          return {
            data: { total: filtered.length, limit, offset, entries: page },
            summary: `列出 ${page.length} / ${filtered.length} 个启动项`
          }
        })
    )

    server.tool(
      'launcher_get',
      '读取单个启动项的完整信息（含文件路径、分组、标签、运行次数与最后启动时间）。只读。',
      { id: z.number().int().positive().describe('启动项 id') },
      READ_ONLY,
      (args) =>
        runTool(client, 'launcher_get', args as Record<string, unknown>, () => {
          const entry = requireLauncher(args)
          return {
            data: { entry: entryView(entry) },
            summary: `读取启动项 #${entry.id}「${shortText(entry.name)}」`
          }
        })
    )
  }

  if (canWrite) {
    server.tool(
      'launcher_group_create',
      '新建一个启动中心分组；名称不能与已有分组重复。返回新分组。',
      {
        name: z.string().min(1).max(60).describe('新分组名称'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'launcher_group_create',
          args as Record<string, unknown>,
          () => {
            const res = addGroup(args.name)
            if (!res.ok || !res.data) fail('LAUNCHER_GROUP_CREATE_FAILED', res.error ?? '新建分组失败')
            return {
              data: { ok: true, group: groupView(res.data) },
              summary: `新建启动分组「${shortText(res.data.name)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'launcher_group_rename',
      '重命名启动中心分组（默认分组不可重命名）。',
      {
        id: z.number().int().positive().describe('分组 id'),
        name: z.string().min(1).max(60).describe('新名称'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'launcher_group_rename',
          args as Record<string, unknown>,
          () => {
            const res = renameGroup(args.id, args.name)
            if (!res.ok) fail('LAUNCHER_GROUP_RENAME_FAILED', res.error ?? '重命名分组失败')
            return {
              data: { ok: true, id: args.id, name: args.name.trim() },
              summary: `启动分组 #${args.id} 重命名为「${shortText(args.name.trim())}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'launcher_group_delete',
      '删除一个启动中心分组。默认分组不可删除；组内启动项会一并被删除（仅删除启动项记录，不会删原文件）。',
      {
        id: z.number().int().positive().describe('分组 id'),
        request_id: reqIdArg()
      },
      DESTRUCTIVE,
      (args) =>
        runTool(
          client,
          'launcher_group_delete',
          args as Record<string, unknown>,
          () => {
            const res = deleteGroup(args.id)
            if (!res.ok) fail('LAUNCHER_GROUP_DELETE_FAILED', res.error ?? '删除分组失败')
            return {
              data: { ok: true, deleted_group_id: args.id, deleted_entries: res.deletedItems ?? 0 },
              summary: `删除启动分组 #${args.id}（含 ${res.deletedItems ?? 0} 个启动项）`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'launcher_create',
      '在启动中心新建启动项。file_path 必须是存在的 .exe / .bat / .cmd 绝对路径；省略 group_id 时放进默认分组。',
      {
        name: z.string().min(1).max(120).describe('显示名称'),
        file_path: z.string().min(1).max(1000).describe('启动文件绝对路径（.exe / .bat / .cmd）'),
        group_id: z.number().int().positive().optional().describe('所属分组 id；省略 = 默认分组'),
        tags: z.array(z.string().max(60)).max(20).optional().describe('标签列表'),
        run_as_admin: z.boolean().optional().describe('是否默认以管理员身份启动（会触发 UAC）'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'launcher_create',
          args as Record<string, unknown>,
          () => {
            const filePath = path.resolve(args.file_path)
            const ext = path.extname(filePath).toLowerCase()
            const type: LauncherType | null =
              ext === '.exe' ? 'exe' : ext === '.bat' ? 'bat' : ext === '.cmd' ? 'cmd' : null
            if (!type) fail('INVALID_LAUNCHER_FILE', '只支持 .exe / .bat / .cmd 文件')
            const groupId = args.group_id ?? getDefaultGroup()?.id
            if (!groupId) fail('LAUNCHER_GROUP_NOT_FOUND', '没有可用分组，请先创建一个分组')
            const input: LauncherInput = {
              name: args.name,
              type,
              file_path: filePath,
              group_id: groupId,
              tags: args.tags ?? [],
              run_as_admin: args.run_as_admin ?? false
            }
            const res = addEntry(input, null)
            if (!res.ok || !res.data) fail('LAUNCHER_CREATE_FAILED', res.error ?? '新建启动项失败')
            return {
              data: { ok: true, entry: entryView(res.data) },
              summary: `新建启动项 #${res.data.id}「${shortText(res.data.name)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'launcher_update',
      '修改启动项（仅改传入字段）：名称、文件路径、分组、标签、是否管理员启动。',
      {
        id: z.number().int().positive().describe('启动项 id'),
        name: z.string().min(1).max(120).optional().describe('新名称'),
        file_path: z.string().min(1).max(1000).optional().describe('新的启动文件绝对路径'),
        group_id: z.number().int().positive().optional().describe('移动到该分组'),
        tags: z.array(z.string().max(60)).max(20).optional().describe('新的标签列表'),
        run_as_admin: z.boolean().optional().describe('是否默认以管理员启动'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'launcher_update',
          args as Record<string, unknown>,
          () => {
            requireLauncher(args)
            const patch: Partial<LauncherInput> = {}
            if (args.name !== undefined) patch.name = args.name
            if (args.file_path !== undefined) patch.file_path = path.resolve(args.file_path)
            if (args.group_id !== undefined) patch.group_id = args.group_id
            if (args.tags !== undefined) patch.tags = args.tags
            if (args.run_as_admin !== undefined) patch.run_as_admin = args.run_as_admin
            if (Object.keys(patch).length === 0) fail('EMPTY_PATCH', '没有需要更新的字段')
            const res = updateEntry(args.id, patch, patch.file_path !== undefined ? null : undefined)
            if (!res.ok || !res.data) fail('LAUNCHER_UPDATE_FAILED', res.error ?? '更新启动项失败')
            return {
              data: { ok: true, entry: entryView(res.data) },
              summary: `更新启动项 #${args.id}「${shortText(res.data.name)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'launcher_delete',
      '删除启动项记录（只删启动中心里的这条记录，不会删除原文件）。',
      {
        id: z.number().int().positive().describe('启动项 id'),
        request_id: reqIdArg()
      },
      DESTRUCTIVE,
      (args) =>
        runTool(
          client,
          'launcher_delete',
          args as Record<string, unknown>,
          () => {
            requireLauncher(args)
            if (!deleteEntry(args.id)) fail('LAUNCHER_DELETE_FAILED', '删除启动项失败')
            return { data: { ok: true, deleted_id: args.id }, summary: `删除启动项 #${args.id}` }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'launcher_run',
      '真实启动启动中心里的某个启动项（等同双击；管理员启动会触发 UAC）。会有真实外部副作用，每次调用都会启动一次，不能通过 MCP 自动重试。',
      {
        id: z.number().int().positive().describe('启动项 id'),
        force_admin: z.boolean().optional().describe('本次强制以管理员身份启动（触发 UAC），默认沿用启动项设置')
      },
      { ...DESTRUCTIVE, idempotentHint: false },
      async (args) =>
        runToolAsync(client, 'launcher_run', args as Record<string, unknown>, async () => {
          const entry = requireLauncher(args)
          const result = await runLauncherEntry(entry, args.force_admin === true)
          if (!result.ok) fail('LAUNCHER_RUN_FAILED', result.error ?? '启动失败')
          recordRun(entry.id)
          const fresh = getEntry(entry.id) ?? entry
          return {
            data: {
              ok: true,
              entry: entryView(fresh),
              message: `已启动「${entry.name}」`
            },
            summary: `启动「${shortText(entry.name)}」`
          }
        })
    )
  }
}
