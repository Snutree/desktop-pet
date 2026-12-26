/** MCP 工具：模板库（模板 CRUD / 渲染 / 版本 / 片段） */
import * as z from 'zod/v4'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { McpClientInfo } from '../../shared/mcp'
import type {
  PromptCategory,
  PromptInput,
  PromptSnippetInput,
  PromptTemplate,
  PromptTemplateSummary,
  PromptVariable,
  PromptVersionSummary
} from '../../shared/prompts/types'
import {
  activeVariables,
  renderTemplate
} from '../../shared/prompts/template'
import {
  addCategory,
  createTemplate,
  deleteSnippet,
  deleteTemplate,
  duplicateTemplate,
  getTemplate,
  listCategories,
  listSnippets,
  listTemplates,
  listVersions,
  restoreVersion,
  saveSnippet,
  snippetsMap,
  updateTemplate
} from '../storage/promptRepo'
import { getPromptSystemVariables } from '../prompts/service'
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

const variableSchema = z.object({
  key: z.string().min(1).max(80).describe('变量名，例如 party_name'),
  label: z.string().max(120).optional().describe('表单标签'),
  type: z
    .enum(['text', 'textarea', 'select', 'date', 'number', 'currency', 'checkbox', 'entity', 'derived'])
    .optional()
    .describe('变量类型，默认 text'),
  required: z.boolean().optional(),
  default: z.string().optional(),
  placeholder: z.string().optional(),
  help: z.string().optional().describe('字段说明'),
  group: z.string().optional().describe('表单分组，默认「基本信息」'),
  sensitive: z.boolean().optional().describe('敏感值不写入填写缓存'),
  options: z.array(z.object({ label: z.string(), value: z.string() })).optional().describe('select 选项'),
  entityKind: z.enum(['party', 'person', 'company']).optional(),
  derive: z
    .object({
      from: z.string(),
      fn: z.enum(['rmb', 'date_cn', 'upper', 'trim'])
    })
    .optional()
})

type RawVariable = z.infer<typeof variableSchema>

function convertVariables(raw: RawVariable[] | undefined): PromptVariable[] | undefined {
  if (raw === undefined) return undefined
  return raw.map((v) => ({
    ...v,
    label: v.label ?? v.key,
    type: v.type ?? 'text'
  })) as PromptVariable[]
}

function summaryView(s: PromptTemplateSummary): Record<string, unknown> {
  return {
    id: s.id,
    title: s.title,
    description: s.description,
    category_id: s.category_id,
    category_name: s.category_name ?? null,
    tags: s.tags,
    format: s.format,
    empty_mode: s.empty_mode,
    is_favorite: s.is_favorite === 1,
    use_count: s.use_count,
    current_version: s.current_version,
    variable_count: s.variable_count ?? null,
    source: s.source,
    last_used_at: isoOrNull(s.last_used_at),
    created_at: isoOrNull(s.created_at),
    updated_at: isoOrNull(s.updated_at)
  }
}

function detailView(t: PromptTemplate): Record<string, unknown> {
  return {
    ...summaryView(t),
    content: t.content,
    variables: t.variables
  }
}

function versionView(v: PromptVersionSummary): Record<string, unknown> {
  return {
    id: v.id,
    template_id: v.template_id,
    version: v.version,
    note: v.note,
    rating: v.rating,
    is_pinned: v.is_pinned === 1,
    created_at: isoOrNull(v.created_at)
  }
}

function resolveCategory(ref: string | number): PromptCategory {
  const cats = listCategories()
  let hit: PromptCategory | undefined
  if (typeof ref === 'number') hit = cats.find((c) => c.id === ref)
  else {
    const key = ref.trim().toLowerCase()
    hit = cats.find((c) => c.name.toLowerCase() === key)
    if (!hit && /^\d+$/.test(key)) hit = cats.find((c) => c.id === Number(key))
  }
  if (!hit) {
    fail('PROMPT_CATEGORY_NOT_FOUND', `找不到模板分类「${String(ref)}」`, {
      available_categories: cats.map((c) => ({ id: c.id, name: c.name }))
    })
  }
  return hit
}

function requireTemplate(id: number): PromptTemplate {
  const t = getTemplate(id)
  if (!t) fail('PROMPT_TEMPLATE_NOT_FOUND', `模板 #${id} 不存在`)
  return t
}

export function registerPromptTools(server: McpServer, client: McpClientInfo): void {
  const allowed = new Set(client.scopes)
  const canRead = allowed.has('prompts:read')
  const canWrite = allowed.has('prompts:write')
  if (!canRead && !canWrite) return

  if (canRead) {
    server.tool(
      'prompt_categories_list',
      '列出模板库的分类（id、名称、是否默认、模板数量）。只读。',
      {},
      READ_ONLY,
      (args) =>
        runTool(client, 'prompt_categories_list', args as Record<string, unknown>, () => {
          const categories = listCategories().map((c) => ({
            id: c.id,
            name: c.name,
            is_default: c.is_default === 1,
            count: c.count ?? 0
          }))
          return { data: { categories }, summary: `返回 ${categories.length} 个模板分类` }
        })
    )

    server.tool(
      'prompt_list',
      '搜索 / 列出模板库里的提示词模板（摘要，不含正文）。可按关键词、分类、仅收藏过滤。只读。',
      {
        keyword: z.string().max(200).optional().describe('搜索标题、描述、正文、标签'),
        category: z.union([z.string(), z.number().int()]).optional().describe('分类名称或 id；省略 = 全部分类'),
        favorite_only: z.boolean().optional().describe('只看收藏的模板'),
        limit: z.number().int().min(1).max(100).optional().describe('最多返回多少条，默认 20'),
        offset: z.number().int().min(0).optional().describe('跳过多少条，默认 0')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'prompt_list', args as Record<string, unknown>, () => {
          const categoryId =
            args.category !== undefined && String(args.category).trim() !== ''
              ? resolveCategory(args.category).id
              : null
          const filtered = listTemplates({
            categoryId,
            keyword: args.keyword ?? '',
            favoriteOnly: args.favorite_only === true
          })
          const limit = args.limit ?? 20
          const offset = args.offset ?? 0
          const page = filtered.slice(offset, offset + limit).map(summaryView)
          return {
            data: { total: filtered.length, limit, offset, templates: page },
            summary: `列出 ${page.length} / ${filtered.length} 个模板`
          }
        })
    )

    server.tool(
      'prompt_get',
      '读取单个模板的完整内容、变量定义与版本摘要。只读。',
      { id: z.number().int().positive().describe('模板 id') },
      READ_ONLY,
      (args) =>
        runTool(client, 'prompt_get', args as Record<string, unknown>, () => {
          const t = requireTemplate(args.id)
          const versions = listVersions(t.id).slice(0, 20).map(versionView)
          return {
            data: { template: detailView(t), versions },
            summary: `读取模板 #${t.id}「${shortText(t.title)}」`
          }
        })
    )

    server.tool(
      'prompt_render',
      '用给定变量值渲染模板正文（不修改填写缓存、不写剪贴板）。values 为 {变量名: 文本/数字/布尔/null}；返回 text、缺失变量列表与统计。只读。',
      {
        id: z.number().int().positive().describe('模板 id'),
        values: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
          .optional()
          .describe('变量值对象；省略时使用默认值与系统变量')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'prompt_render', args as Record<string, unknown>, () => {
          const t = requireTemplate(args.id)
          const snippets = snippetsMap()
          const variables = activeVariables(t.variables, t.content, snippets)
          const values: Record<string, string | boolean> = {}
          for (const [key, raw] of Object.entries(args.values ?? {})) {
            if (raw === null || raw === undefined) continue
            values[key] = typeof raw === 'boolean' ? raw : String(raw)
          }
          const result = renderTemplate(t.content, {
            values,
            variables,
            snippets,
            emptyMode: t.empty_mode,
            system: getPromptSystemVariables()
          })
          const missingDetails = variables
            .filter((v) => result.missing.includes(v.key))
            .map((v) => ({
              key: v.key,
              label: v.label,
              type: v.type,
              required: v.required === true,
              help: v.help ?? null,
              default: v.default ?? null
            }))
          return {
            data: {
              template_id: t.id,
              title: t.title,
              text: result.text,
              missing: result.missing,
              missing_details: missingDetails,
              errors: result.errors,
              used_snippets: result.usedSnippets,
              stats: result.stats
            },
            summary: `渲染模板 #${t.id}「${shortText(t.title)}」：${result.stats.chars} 字，缺失 ${result.missing.length} 项`
          }
        })
    )

    server.tool(
      'prompt_versions_list',
      '查看某个模板的版本历史摘要（id、版本号、备注、评分、时间）。只读。',
      {
        template_id: z.number().int().positive().describe('模板 id')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'prompt_versions_list', args as Record<string, unknown>, () => {
          requireTemplate(args.template_id)
          const versions = listVersions(args.template_id).map(versionView)
          return {
            data: { template_id: args.template_id, versions },
            summary: `模板 #${args.template_id} 有 ${versions.length} 个历史版本`
          }
        })
    )

    server.tool(
      'prompt_snippets_list',
      '列出模板库里的条款片段（id、key、标题、分类、正文、标签、引用次数）。只读。',
      {
        category: z.string().max(100).optional().describe('按片段分类过滤'),
        keyword: z.string().max(200).optional().describe('按 key / 标题 / 正文过滤')
      },
      READ_ONLY,
      (args) =>
        runTool(client, 'prompt_snippets_list', args as Record<string, unknown>, () => {
          const q = args.keyword?.trim().toLowerCase() ?? ''
          const cat = args.category?.trim()
          const snippets = listSnippets()
            .filter((s) => {
              if (cat && (s.category ?? '') !== cat) return false
              if (q) {
                const hay = `${s.key} ${s.title} ${s.content}`.toLowerCase()
                if (!hay.includes(q)) return false
              }
              return true
            })
            .map((s) => ({
              id: s.id,
              key: s.key,
              title: s.title,
              category: s.category,
              content: s.content,
              tags: s.tags,
              builtin_key: s.builtin_key,
              use_count: s.use_count,
              updated_at: isoOrNull(s.updated_at)
            }))
          return {
            data: { total: snippets.length, snippets },
            summary: `返回 ${snippets.length} 个模板片段`
          }
        })
    )
  }

  if (canWrite) {
    server.tool(
      'prompt_create',
      '新建提示词模板。正文用 {{变量名}} 写变量，服务会自动补齐变量定义；也可以显式传 variables。',
      {
        title: z.string().min(1).max(200).describe('模板标题'),
        content: z.string().min(1).describe('模板正文（支持 {{变量}}、{{#if 变量}}…{{/if}}、{{> 片段key}}）'),
        description: z.string().max(2000).optional().describe('模板描述'),
        category: z.union([z.string(), z.number().int()]).optional().describe('分类名称或 id；省略 = 默认分类'),
        tags: z.array(z.string().max(60)).max(20).optional().describe('标签'),
        format: z.enum(['markdown', 'text']).optional().describe('格式，默认 markdown'),
        empty_mode: z.enum(['placeholder', 'keep', 'remove']).optional().describe('未填变量的处理方式'),
        variables: z.array(variableSchema).max(60).optional().describe('变量定义；通常可省略，由正文自动推断'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'prompt_create',
          args as Record<string, unknown>,
          () => {
            const input: PromptInput = {
              title: args.title,
              content: args.content,
              description: args.description,
              category_id:
                args.category !== undefined && String(args.category).trim() !== ''
                  ? resolveCategory(args.category).id
                  : undefined,
              tags: args.tags,
              format: args.format,
              empty_mode: args.empty_mode,
              variables: convertVariables(args.variables)
            }
            const t = createTemplate(input)
            return {
              data: { ok: true, template: detailView(t) },
              summary: `新建模板 #${t.id}「${shortText(t.title)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'prompt_update',
      '修改模板（仅改传入字段，未传字段保持原值）；正文变更会自动新增版本快照。variables 传入时请给完整的变量定义列表。',
      {
        id: z.number().int().positive().describe('模板 id'),
        title: z.string().min(1).max(200).optional().describe('新标题'),
        content: z.string().min(1).optional().describe('新正文'),
        description: z.string().max(2000).nullable().optional().describe('新描述；null 清空'),
        category: z.union([z.string(), z.number().int()]).optional().describe('分类名称或 id'),
        tags: z.array(z.string().max(60)).max(20).optional().describe('新标签列表'),
        format: z.enum(['markdown', 'text']).optional().describe('新格式'),
        empty_mode: z.enum(['placeholder', 'keep', 'remove']).optional().describe('未填变量的处理方式'),
        variables: z.array(variableSchema).max(60).optional().describe('完整变量定义列表'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'prompt_update',
          args as Record<string, unknown>,
          () => {
            const cur = requireTemplate(args.id)
            const fields = [
              args.title,
              args.content,
              args.description,
              args.category,
              args.tags,
              args.format,
              args.empty_mode,
              args.variables
            ]
            if (fields.every((v) => v === undefined)) fail('EMPTY_PATCH', '没有需要更新的字段')
            const input: PromptInput = {
              title: args.title ?? cur.title,
              content: args.content ?? cur.content,
              description: args.description !== undefined ? args.description : cur.description,
              category_id:
                args.category !== undefined ? resolveCategory(args.category).id : cur.category_id,
              tags: args.tags ?? cur.tags,
              format: args.format ?? cur.format,
              empty_mode: args.empty_mode ?? cur.empty_mode,
              variables: convertVariables(args.variables) ?? cur.variables
            }
            const t = updateTemplate(args.id, input)
            return {
              data: { ok: true, template: detailView(t) },
              summary: `更新模板 #${t.id}「${shortText(t.title)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'prompt_delete',
      '删除模板及其版本历史（不可恢复；内置模板可通过界面「恢复内置模板」找回）。',
      {
        id: z.number().int().positive().describe('模板 id'),
        request_id: reqIdArg()
      },
      DESTRUCTIVE,
      (args) =>
        runTool(
          client,
          'prompt_delete',
          args as Record<string, unknown>,
          () => {
            const t = requireTemplate(args.id)
            deleteTemplate(args.id)
            return {
              data: { ok: true, deleted_id: args.id },
              summary: `删除模板 #${args.id}「${shortText(t.title)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'prompt_duplicate',
      '复制一个模板为「xxx 副本」。',
      {
        id: z.number().int().positive().describe('要复制的模板 id'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'prompt_duplicate',
          args as Record<string, unknown>,
          () => {
            requireTemplate(args.id)
            const copy = duplicateTemplate(args.id)
            return {
              data: { ok: true, template: detailView(copy) },
              summary: `复制模板 #${args.id} → 新模板 #${copy.id}「${shortText(copy.title)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'prompt_version_restore',
      '把模板恢复到某个历史版本（会生成一个新的版本快照，不删除其他历史）。',
      {
        version_id: z.number().int().positive().describe('prompt_versions_list 返回的版本 id'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'prompt_version_restore',
          args as Record<string, unknown>,
          () => {
            const restored = restoreVersion(args.version_id)
            return {
              data: { ok: true, template: detailView(restored) },
              summary: `模板 #${restored.id} 恢复自版本记录 #${args.version_id}（当前 v${restored.current_version}）`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'prompt_snippet_save',
      '新建或更新提示词片段。更新时需传 id，并给出完整的 key / title / content。',
      {
        id: z.number().int().positive().optional().describe('片段 id；省略 = 新建'),
        key: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/i).describe('片段 key（字母数字 _ -）'),
        title: z.string().min(1).max(200).describe('片段标题'),
        content: z.string().min(1).describe('片段正文'),
        category: z.string().max(100).nullable().optional().describe('片段分类'),
        tags: z.array(z.string().max(60)).max(20).optional().describe('标签'),
        request_id: reqIdArg()
      },
      WRITE,
      (args) =>
        runTool(
          client,
          'prompt_snippet_save',
          args as Record<string, unknown>,
          () => {
            const input: PromptSnippetInput = {
              id: args.id,
              key: args.key,
              title: args.title,
              content: args.content,
              category: args.category,
              tags: args.tags
            }
            const s = saveSnippet(input)
            return {
              data: {
                ok: true,
                snippet: {
                  id: s.id,
                  key: s.key,
                  title: s.title,
                  category: s.category,
                  content: s.content,
                  tags: s.tags,
                  builtin_key: s.builtin_key,
                  updated_at: isoOrNull(s.updated_at)
                }
              },
              summary: `${args.id ? '更新' : '新建'}片段 ${s.key}「${shortText(s.title)}」`
            }
          },
          { idempotent: true }
        )
    )

    server.tool(
      'prompt_snippet_delete',
      '删除未被任何模板引用的提示词片段。被引用时会报错，需先移除模板里的引用。',
      {
        id: z.number().int().positive().describe('片段 id'),
        request_id: reqIdArg()
      },
      DESTRUCTIVE,
      (args) =>
        runTool(
          client,
          'prompt_snippet_delete',
          args as Record<string, unknown>,
          () => {
            const res = deleteSnippet(args.id)
            if (!res.deleted) fail('PROMPT_SNIPPET_DELETE_FAILED', res.message ?? '删除片段失败')
            return { data: { ok: true, deleted_id: args.id }, summary: `删除提示词片段 #${args.id}` }
          },
          { idempotent: true }
        )
    )
  }
}
