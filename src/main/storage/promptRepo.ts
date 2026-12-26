/**
 * 模板库数据访问层（schema v7）
 *
 * 表：prompt_categories / prompt_templates / prompt_template_versions /
 *     prompt_snippets / prompt_fill_state
 *
 * 约定：读接口直接返回数据；写接口校验失败抛 Error，由 IPC 层转成 {ok,error}。
 */
import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { getDb } from './db'
import { collectVariableNames, mergeVariables } from '../../shared/prompts/template'
import type {
  PromptCategory,
  PromptEmptyMode,
  PromptFormat,
  PromptInput,
  PromptSnippet,
  PromptSnippetInput,
  PromptTemplate,
  PromptTemplateSummary,
  PromptVariable,
  PromptVersion,
  PromptVersionSummary
} from '../../shared/prompts/types'

const DEFAULT_CATEGORY_NAME = '我的模板'
const MAX_VERSIONS = 50

// ── JSON / 行映射 ─────────────────────────────────────────

function parseTags(raw: unknown): string[] {
  try {
    const value = JSON.parse(String(raw ?? '[]')) as unknown
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function parseVariables(raw: unknown): PromptVariable[] {
  try {
    const value = JSON.parse(String(raw ?? '[]')) as unknown
    if (!Array.isArray(value)) return []
    return value.filter(
      (item): item is PromptVariable =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as PromptVariable).key === 'string' &&
        typeof (item as PromptVariable).type === 'string'
    )
  } catch {
    return []
  }
}

function serializeTags(tags: string[] | undefined): string {
  return JSON.stringify(
    [...new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))]
  )
}

function countFormVariables(raw: unknown): number {
  return parseVariables(raw).filter((variable) => variable.type !== 'derived').length
}

function categoryIdOrNull(value: number | null | undefined): number | null {
  return value == null || !Number.isInteger(value) || value <= 0 ? null : value
}

function getDefaultCategoryId(): number {
  const db = getDb()
  const row = db
    .prepare('SELECT id FROM prompt_categories WHERE is_default = 1 ORDER BY id LIMIT 1')
    .get() as { id: number } | undefined
  if (row) return row.id
  const any = db.prepare('SELECT id FROM prompt_categories ORDER BY id LIMIT 1').get() as
    | { id: number }
    | undefined
  if (any) return any.id
  const now = Date.now()
  const info = db
    .prepare('INSERT INTO prompt_categories (name, is_default, sort_order, created_at) VALUES (?, 1, 0, ?)')
    .run(DEFAULT_CATEGORY_NAME, now)
  return Number(info.lastInsertRowid)
}

function mapCategory(row: Record<string, unknown>): PromptCategory {
  return {
    id: Number(row.id),
    name: String(row.name),
    is_default: Number(row.is_default ?? 0),
    sort_order: Number(row.sort_order ?? 0),
    created_at: Number(row.created_at ?? 0),
    count: row.count == null ? undefined : Number(row.count)
  }
}

function mapSummary(row: Record<string, unknown>): PromptTemplateSummary {
  return {
    id: Number(row.id),
    title: String(row.title),
    description: row.description == null ? null : String(row.description),
    category_id: row.category_id == null ? null : Number(row.category_id),
    category_name: row.category_name == null ? null : String(row.category_name),
    tags: parseTags(row.tags_json),
    format: (row.format === 'text' ? 'text' : 'markdown') as PromptFormat,
    empty_mode: (row.empty_mode === 'keep' || row.empty_mode === 'remove'
      ? row.empty_mode
      : 'placeholder') as PromptEmptyMode,
    is_favorite: Number(row.is_favorite ?? 0),
    sort_order: Number(row.sort_order ?? 0),
    use_count: Number(row.use_count ?? 0),
    last_used_at: row.last_used_at == null ? null : Number(row.last_used_at),
    current_version: Number(row.current_version ?? 1),
    source: (row.source === 'builtin' || row.source === 'imported' ? row.source : 'user') as
      | 'builtin'
      | 'user'
      | 'imported',
    created_at: Number(row.created_at ?? 0),
    updated_at: Number(row.updated_at ?? 0),
    variable_count: countFormVariables(row.variables_json)
  }
}

function mapTemplate(row: Record<string, unknown>): PromptTemplate {
  const content = String(row.content ?? '')
  return {
    ...mapSummary(row),
    content,
    // 读时合并片段变量：片段新增变量后，所有引用模板自动出现在表单里
    variables: mergeVariables(content, parseVariables(row.variables_json), snippetsMap())
  }
}

function mapVersion(row: Record<string, unknown>): PromptVersion {
  return {
    id: Number(row.id),
    template_id: Number(row.template_id),
    version: Number(row.version),
    title: String(row.title),
    content: String(row.content),
    variables: parseVariables(row.variables_json),
    format: (row.format === 'text' ? 'text' : 'markdown') as PromptFormat,
    empty_mode: (row.empty_mode === 'keep' || row.empty_mode === 'remove'
      ? row.empty_mode
      : 'placeholder') as PromptEmptyMode,
    note: row.note == null ? null : String(row.note),
    rating: row.rating == null ? null : Number(row.rating),
    is_pinned: Number(row.is_pinned ?? 0),
    created_at: Number(row.created_at ?? 0)
  }
}

function mapSnippet(row: Record<string, unknown>): PromptSnippet {
  return {
    id: Number(row.id),
    key: String(row.key),
    title: String(row.title),
    category: row.category == null ? null : String(row.category),
    content: String(row.content ?? ''),
    tags: parseTags(row.tags_json),
    builtin_key: row.builtin_key == null ? null : String(row.builtin_key),
    use_count: Number(row.use_count ?? 0),
    created_at: Number(row.created_at ?? 0),
    updated_at: Number(row.updated_at ?? 0)
  }
}

// ── 分类 ──────────────────────────────────────────────────

export function listCategories(): PromptCategory[] {
  const rows = getDb()
    .prepare(
      `SELECT c.*, COUNT(t.id) AS count
       FROM prompt_categories c
       LEFT JOIN prompt_templates t ON t.category_id = c.id
       GROUP BY c.id
       ORDER BY c.is_default DESC, c.sort_order ASC, c.id ASC`
    )
    .all() as Record<string, unknown>[]
  return rows.map(mapCategory)
}

export function addCategory(name: string): PromptCategory {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('分类名称不能为空')
  const db = getDb()
  const dup = db.prepare('SELECT id FROM prompt_categories WHERE name = ?').get(trimmed)
  if (dup) throw new Error('分类名称已存在')
  const now = Date.now()
  const info = db
    .prepare('INSERT INTO prompt_categories (name, is_default, sort_order, created_at) VALUES (?, 0, 100, ?)')
    .run(trimmed, now)
  const row = db.prepare('SELECT * FROM prompt_categories WHERE id = ?').get(info.lastInsertRowid) as Record<
    string,
    unknown
  >
  return mapCategory(row)
}

export function renameCategory(id: number, name: string): void {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('分类名称不能为空')
  const db = getDb()
  const current = db.prepare('SELECT id FROM prompt_categories WHERE id = ?').get(id)
  if (!current) throw new Error('分类不存在')
  const dup = db
    .prepare('SELECT id FROM prompt_categories WHERE name = ? AND id != ?')
    .get(trimmed, id)
  if (dup) throw new Error('分类名称已存在')
  db.prepare('UPDATE prompt_categories SET name = ? WHERE id = ?').run(trimmed, id)
}

export function removeCategory(id: number): void {
  const db = getDb()
  const row = db.prepare('SELECT * FROM prompt_categories WHERE id = ?').get(id) as
    | { id: number; is_default: number }
    | undefined
  if (!row) throw new Error('分类不存在')
  if (row.is_default === 1) throw new Error('默认分类不可删除')
  const fallback = getDefaultCategoryId()
  const tx = db.transaction(() => {
    db.prepare('UPDATE prompt_templates SET category_id = ? WHERE category_id = ?').run(fallback, id)
    db.prepare('DELETE FROM prompt_categories WHERE id = ?').run(id)
  })
  tx()
}

// ── 模板 ──────────────────────────────────────────────────

export interface PromptListFilter {
  categoryId?: number | null
  keyword?: string
  favoriteOnly?: boolean
}

export function listTemplates(filter: PromptListFilter = {}): PromptTemplateSummary[] {
  const db = getDb()
  const where: string[] = []
  const args: unknown[] = []
  const categoryId = categoryIdOrNull(filter.categoryId)
  if (categoryId != null) {
    where.push('t.category_id = ?')
    args.push(categoryId)
  }
  if (filter.favoriteOnly) where.push('t.is_favorite = 1')
  const keyword = (filter.keyword ?? '').trim()
  if (keyword) {
    const like = `%${keyword}%`
    where.push('(t.title LIKE ? OR t.description LIKE ? OR t.content LIKE ? OR t.tags_json LIKE ?)')
    args.push(like, like, like, like)
  }
  const sql = `SELECT t.*, c.name AS category_name
               FROM prompt_templates t
               LEFT JOIN prompt_categories c ON c.id = t.category_id
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY t.is_favorite DESC, COALESCE(t.last_used_at, 0) DESC, t.sort_order ASC, t.updated_at DESC, t.id ASC`
  const rows = db.prepare(sql).all(...args) as Record<string, unknown>[]
  return rows.map(mapSummary)
}

export function getTemplate(id: number): PromptTemplate | null {
  const row = getDb()
    .prepare(
      `SELECT t.*, c.name AS category_name
       FROM prompt_templates t
       LEFT JOIN prompt_categories c ON c.id = t.category_id
       WHERE t.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined
  return row ? mapTemplate(row) : null
}

function normalizeVariables(
  content: string,
  variables: PromptVariable[] | undefined,
  snippets: Record<string, string>
): PromptVariable[] {
  return mergeVariables(content, variables ?? [], snippets)
}

function templateHash(input: {
  title: string
  content: string
  variables: PromptVariable[]
  format: PromptFormat
  empty_mode: PromptEmptyMode
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: input.title,
        content: input.content,
        variables: input.variables,
        format: input.format,
        empty_mode: input.empty_mode
      })
    )
    .digest('hex')
}

function insertVersion(
  db: Database.Database,
  template: PromptTemplate,
  note: string | null,
  version: number
): void {
  db.prepare(
    `INSERT INTO prompt_template_versions
      (template_id, version, title, content, variables_json, format, empty_mode, content_hash, note, rating, is_pinned, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)`
  ).run(
    template.id,
    version,
    template.title,
    template.content,
    JSON.stringify(template.variables),
    template.format,
    template.empty_mode,
    templateHash(template),
    note,
    Date.now()
  )
}

function pruneVersions(db: Database.Database, templateId: number): void {
  const rows = db
    .prepare(
      `SELECT id FROM prompt_template_versions
       WHERE template_id = ? AND is_pinned = 0
       ORDER BY version DESC
       LIMIT -1 OFFSET ?`
    )
    .all(templateId, MAX_VERSIONS) as { id: number }[]
  if (rows.length === 0) return
  const placeholders = rows.map(() => '?').join(',')
  db.prepare(`DELETE FROM prompt_template_versions WHERE id IN (${placeholders})`).run(
    ...rows.map((row) => row.id)
  )
}

export function createTemplate(input: PromptInput): PromptTemplate {
  const title = input.title.trim()
  const content = input.content ?? ''
  if (!title) throw new Error('模板名称不能为空')
  if (!content.trim()) throw new Error('模板正文不能为空')
  const db = getDb()
  const categoryId = categoryIdOrNull(input.category_id) ?? getDefaultCategoryId()
  const variables = normalizeVariables(content, input.variables, snippetsMap())
  const now = Date.now()
  const info = db
    .prepare(
      `INSERT INTO prompt_templates
        (title, description, category_id, tags_json, content, variables_json, format, empty_mode,
         is_favorite, sort_order, use_count, last_used_at, current_version, source, builtin_key,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, 1, 'user', NULL, ?, ?)`
    )
    .run(
      title,
      input.description?.trim() || null,
      categoryId,
      serializeTags(input.tags),
      content,
      JSON.stringify(variables),
      input.format === 'text' ? 'text' : 'markdown',
      input.empty_mode === 'keep' || input.empty_mode === 'remove' ? input.empty_mode : 'placeholder',
      now,
      now
    )
  const template = getTemplate(Number(info.lastInsertRowid))
  if (!template) throw new Error('创建模板失败')
  insertVersion(db, template, '初版', 1)
  return template
}

export function updateTemplate(id: number, input: PromptInput): PromptTemplate {
  const db = getDb()
  const current = getTemplate(id)
  if (!current) throw new Error('模板不存在')
  const title = input.title.trim()
  const content = input.content ?? ''
  if (!title) throw new Error('模板名称不能为空')
  if (!content.trim()) throw new Error('模板正文不能为空')

  const categoryId = categoryIdOrNull(input.category_id) ?? current.category_id ?? getDefaultCategoryId()
  const variables = normalizeVariables(content, input.variables ?? current.variables, snippetsMap())
  const next: PromptTemplate = {
    ...current,
    title,
    description:
      input.description === undefined
        ? current.description
        : input.description?.trim() || null,
    category_id: categoryId,
    tags: [...new Set((input.tags ?? current.tags).map((tag) => tag.trim()).filter(Boolean))],
    content,
    variables,
    format: input.format === 'text' ? 'text' : input.format === 'markdown' ? 'markdown' : current.format,
    empty_mode:
      input.empty_mode === 'keep' || input.empty_mode === 'remove' || input.empty_mode === 'placeholder'
        ? input.empty_mode
        : current.empty_mode
  }

  const changed = templateHash(next) !== templateHash(current)
  const nextVersion = changed ? current.current_version + 1 : current.current_version
  db.prepare(
    `UPDATE prompt_templates
     SET title = ?, description = ?, category_id = ?, tags_json = ?, content = ?, variables_json = ?,
         format = ?, empty_mode = ?, current_version = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    next.title,
    next.description,
    next.category_id,
    serializeTags(next.tags),
    next.content,
    JSON.stringify(next.variables),
    next.format,
    next.empty_mode,
    nextVersion,
    Date.now(),
    id
  )
  const saved = getTemplate(id)
  if (!saved) throw new Error('保存模板失败')
  if (changed) {
    insertVersion(db, saved, null, nextVersion)
    pruneVersions(db, id)
  }
  return saved
}

export function deleteTemplate(id: number): void {
  getDb().prepare('DELETE FROM prompt_templates WHERE id = ?').run(id)
}

export function duplicateTemplate(id: number): PromptTemplate {
  const db = getDb()
  const source = getTemplate(id)
  if (!source) throw new Error('模板不存在')
  const title = `${source.title} 副本`
  const now = Date.now()
  const info = db
    .prepare(
      `INSERT INTO prompt_templates
        (title, description, category_id, tags_json, content, variables_json, format, empty_mode,
         is_favorite, sort_order, use_count, last_used_at, current_version, source, builtin_key,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, NULL, 1, 'user', NULL, ?, ?)`
    )
    .run(
      title,
      source.description,
      source.category_id,
      serializeTags(source.tags),
      source.content,
      JSON.stringify(source.variables),
      source.format,
      source.empty_mode,
      source.sort_order + 1,
      now,
      now
    )
  const copy = getTemplate(Number(info.lastInsertRowid))
  if (!copy) throw new Error('复制模板失败')
  insertVersion(db, copy, `复制自「${source.title}」`, 1)
  return copy
}

export function toggleFavorite(id: number): number {
  const db = getDb()
  const row = db.prepare('SELECT is_favorite FROM prompt_templates WHERE id = ?').get(id) as
    | { is_favorite: number }
    | undefined
  if (!row) throw new Error('模板不存在')
  const next = row.is_favorite === 1 ? 0 : 1
  db.prepare('UPDATE prompt_templates SET is_favorite = ?, updated_at = ? WHERE id = ?').run(
    next,
    Date.now(),
    id
  )
  return next
}

export function recordUse(id: number): void {
  const now = Date.now()
  getDb()
    .prepare(
      'UPDATE prompt_templates SET use_count = use_count + 1, last_used_at = ?, updated_at = ? WHERE id = ?'
    )
    .run(now, now, id)
}

export function reorderTemplates(categoryId: number, orderedIds: number[]): void {
  const db = getDb()
  const ids = orderedIds.filter((id) => Number.isInteger(id) && id > 0)
  const tx = db.transaction(() => {
    const update = db.prepare(
      'UPDATE prompt_templates SET sort_order = ?, category_id = ?, updated_at = ? WHERE id = ?'
    )
    ids.forEach((id, index) => update.run(index, categoryId, Date.now(), id))
  })
  tx()
}

// ── 版本 ──────────────────────────────────────────────────

export function listVersions(templateId: number): PromptVersionSummary[] {
  const rows = getDb()
    .prepare(
      `SELECT id, template_id, version, note, rating, is_pinned, created_at
       FROM prompt_template_versions
       WHERE template_id = ?
       ORDER BY version DESC`
    )
    .all(templateId) as Record<string, unknown>[]
  return rows.map((row) => ({
    id: Number(row.id),
    template_id: Number(row.template_id),
    version: Number(row.version),
    note: row.note == null ? null : String(row.note),
    rating: row.rating == null ? null : Number(row.rating),
    is_pinned: Number(row.is_pinned ?? 0),
    created_at: Number(row.created_at ?? 0)
  }))
}

export function getVersion(versionId: number): PromptVersion | null {
  const row = getDb()
    .prepare('SELECT * FROM prompt_template_versions WHERE id = ?')
    .get(versionId) as Record<string, unknown> | undefined
  return row ? mapVersion(row) : null
}

export function restoreVersion(versionId: number): PromptTemplate {
  const db = getDb()
  const version = getVersion(versionId)
  if (!version) throw new Error('版本不存在')
  const current = getTemplate(version.template_id)
  if (!current) throw new Error('模板不存在')
  const nextVersion = current.current_version + 1
  db.prepare(
    `UPDATE prompt_templates
     SET title = ?, content = ?, variables_json = ?, format = ?, empty_mode = ?,
         current_version = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    version.title,
    version.content,
    JSON.stringify(version.variables),
    version.format,
    version.empty_mode,
    nextVersion,
    Date.now(),
    version.template_id
  )
  const saved = getTemplate(version.template_id)
  if (!saved) throw new Error('恢复失败')
  insertVersion(db, saved, `恢复自 v${version.version}`, nextVersion)
  pruneVersions(db, version.template_id)
  return saved
}

export function rateVersion(versionId: number, rating: number, note?: string): void {
  const safeRating = Math.max(0, Math.min(5, Math.round(rating)))
  getDb()
    .prepare('UPDATE prompt_template_versions SET rating = ?, note = COALESCE(?, note) WHERE id = ?')
    .run(safeRating, note?.trim() || null, versionId)
}

// ── 填写缓存 ──────────────────────────────────────────────

export function getFillState(templateId: number): Record<string, string | boolean> {
  const row = getDb()
    .prepare('SELECT values_json FROM prompt_fill_state WHERE template_id = ?')
    .get(templateId) as { values_json: string } | undefined
  if (!row) return {}
  try {
    const value = JSON.parse(row.values_json) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const result: Record<string, string | boolean> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (typeof item === 'string' || typeof item === 'boolean') result[key] = item
    }
    return result
  } catch {
    return {}
  }
}

export function saveFillState(
  templateId: number,
  values: Record<string, string | boolean>,
  variables: PromptVariable[] = []
): void {
  const sensitive = new Set(
    variables.filter((variable) => variable.sensitive).map((variable) => variable.key)
  )
  const filtered: Record<string, string | boolean> = {}
  for (const [key, value] of Object.entries(values)) {
    if (sensitive.has(key)) continue
    if (typeof value === 'string' || typeof value === 'boolean') filtered[key] = value
  }
  getDb()
    .prepare(
      `INSERT INTO prompt_fill_state (template_id, values_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(template_id) DO UPDATE SET values_json = excluded.values_json, updated_at = excluded.updated_at`
    )
    .run(templateId, JSON.stringify(filtered), Date.now())
}

export function clearFillState(templateId: number): void {
  getDb().prepare('DELETE FROM prompt_fill_state WHERE template_id = ?').run(templateId)
}

// ── 片段 ──────────────────────────────────────────────────

export function listSnippets(): PromptSnippet[] {
  const rows = getDb()
    .prepare('SELECT * FROM prompt_snippets ORDER BY category ASC, title ASC, id ASC')
    .all() as Record<string, unknown>[]
  return rows.map(mapSnippet)
}

export function getSnippet(id: number): PromptSnippet | null {
  const row = getDb().prepare('SELECT * FROM prompt_snippets WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
  return row ? mapSnippet(row) : null
}

export function saveSnippet(input: PromptSnippetInput): PromptSnippet {
  const key = input.key.trim()
  const title = input.title.trim()
  const content = input.content ?? ''
  if (!/^[a-z0-9_-]{1,64}$/i.test(key)) throw new Error('片段 key 只能包含字母、数字、_、-（1~64 位）')
  if (!title) throw new Error('片段名称不能为空')
  if (!content.trim()) throw new Error('片段内容不能为空')
  const db = getDb()
  const now = Date.now()
  if (input.id) {
    const current = getSnippet(input.id)
    if (!current) throw new Error('片段不存在')
    const dup = db.prepare('SELECT id FROM prompt_snippets WHERE key = ? AND id != ?').get(key, input.id)
    if (dup) throw new Error('片段 key 已存在')
    db.prepare(
      `UPDATE prompt_snippets SET key = ?, title = ?, category = ?, content = ?, tags_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(key, title, input.category?.trim() || null, content, serializeTags(input.tags), now, input.id)
    const saved = getSnippet(input.id)
    if (!saved) throw new Error('保存片段失败')
    return saved
  }
  const dup = db.prepare('SELECT id FROM prompt_snippets WHERE key = ?').get(key)
  if (dup) throw new Error('片段 key 已存在')
  const info = db
    .prepare(
      `INSERT INTO prompt_snippets (key, title, category, content, tags_json, builtin_key, use_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?)`
    )
    .run(key, title, input.category?.trim() || null, content, serializeTags(input.tags), now, now)
  const saved = getSnippet(Number(info.lastInsertRowid))
  if (!saved) throw new Error('创建片段失败')
  return saved
}

/** 引用该片段的模板数量（用于删除保护） */
export function countSnippetRefs(key: string): number {
  const db = getDb()
  const rows = db.prepare('SELECT content FROM prompt_templates').all() as { content: string }[]
  const re = new RegExp(`\\{\\{>\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'i')
  return rows.filter((row) => re.test(row.content)).length
}

export function deleteSnippet(id: number): { deleted: boolean; message?: string } {
  const snippet = getSnippet(id)
  if (!snippet) return { deleted: false, message: '片段不存在' }
  const refs = countSnippetRefs(snippet.key)
  if (refs > 0) {
    return { deleted: false, message: `该片段被 ${refs} 个模板引用，请先移除引用` }
  }
  getDb().prepare('DELETE FROM prompt_snippets WHERE id = ?').run(id)
  return { deleted: true }
}

export function snippetsMap(): Record<string, string> {
  const rows = getDb().prepare('SELECT key, content FROM prompt_snippets').all() as {
    key: string
    content: string
  }[]
  const result: Record<string, string> = {}
  for (const row of rows) result[row.key] = row.content
  return result
}

/** 合并变量（供编辑器保存时补齐自动识别的变量） */
export function mergeTemplateVariables(
  content: string,
  variables: PromptVariable[]
): PromptVariable[] {
  return mergeVariables(content, variables, snippetsMap())
}

/** 正文中实际出现的变量名（供表单过滤未使用变量） */
export function templateVariableNames(content: string): string[] {
  return collectVariableNames(content, snippetsMap())
}
