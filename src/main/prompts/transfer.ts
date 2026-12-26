/**
 * 模板库导入导出（JSON，可回导）
 *
 * 只迁移模板/片段/分类；填写缓存、版本历史、收藏状态不导出。
 * 导入按 title / snippet key 去重，重复项跳过，不覆盖现有内容。
 */
import { getDb } from '../storage/db'
import {
  addCategory,
  createTemplate,
  getTemplate,
  listCategories,
  listSnippets,
  listTemplates,
  saveSnippet
} from '../storage/promptRepo'
import type {
  PromptEmptyMode,
  PromptFormat,
  PromptVariable
} from '../../shared/prompts/types'

export const PROMPT_TRANSFER_FORMAT = 'lingxi.prompt/v1'

interface TransferTemplate {
  title: string
  description: string | null
  category: string | null
  tags: string[]
  format: PromptFormat
  emptyMode: PromptEmptyMode
  content: string
  variables: PromptVariable[]
}

interface TransferSnippet {
  key: string
  title: string
  category: string | null
  content: string
}

export interface PromptTransferFile {
  format: typeof PROMPT_TRANSFER_FORMAT
  exportedAt: number
  templates: TransferTemplate[]
  snippets: TransferSnippet[]
}

export function exportPromptData(ids?: number[]): PromptTransferFile {
  const summaries = ids?.length
    ? listTemplates({}).filter((item) => ids.includes(item.id))
    : listTemplates({})
  const templates: TransferTemplate[] = []
  for (const summary of summaries) {
    const template = getTemplate(summary.id)
    if (!template) continue
    templates.push({
      title: template.title,
      description: template.description,
      category: template.category_name ?? null,
      tags: template.tags,
      format: template.format,
      emptyMode: template.empty_mode,
      content: template.content,
      variables: template.variables
    })
  }
  const snippets: TransferSnippet[] = listSnippets().map((snippet) => ({
    key: snippet.key,
    title: snippet.title,
    category: snippet.category,
    content: snippet.content
  }))
  return {
    format: PROMPT_TRANSFER_FORMAT,
    exportedAt: Date.now(),
    templates,
    snippets
  }
}

function normalizeFormat(value: unknown): PromptFormat {
  return value === 'text' ? 'text' : 'markdown'
}

function normalizeEmptyMode(value: unknown): PromptEmptyMode {
  return value === 'keep' || value === 'remove' ? value : 'placeholder'
}

function normalizeVariables(value: unknown): PromptVariable[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (item): item is PromptVariable =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as PromptVariable).key === 'string' &&
      typeof (item as PromptVariable).type === 'string'
  )
}

export function importPromptData(raw: unknown): {
  importedTemplates: number
  importedSnippets: number
  skipped: number
} {
  if (!raw || typeof raw !== 'object') throw new Error('文件内容不是有效的模板包')
  const payload = raw as Partial<PromptTransferFile>
  if (payload.format !== PROMPT_TRANSFER_FORMAT) {
    throw new Error('不支持的模板包格式（需要 lingxi.prompt/v1）')
  }

  const categoryIds = new Map<string, number>()
  for (const category of listCategories()) categoryIds.set(category.name, category.id)
  const ensureCategory = (name: string | null | undefined): number | null => {
    const trimmed = (name ?? '').trim()
    if (!trimmed) return null
    const existing = categoryIds.get(trimmed)
    if (existing) return existing
    const created = addCategory(trimmed)
    categoryIds.set(created.name, created.id)
    return created.id
  }

  const db = getDb()
  let importedTemplates = 0
  let importedSnippets = 0
  let skipped = 0

  const existingSnippetKeys = new Set(listSnippets().map((snippet) => snippet.key))
  for (const snippet of Array.isArray(payload.snippets) ? payload.snippets : []) {
    if (!snippet || typeof snippet !== 'object') {
      skipped += 1
      continue
    }
    const key = typeof snippet.key === 'string' ? snippet.key.trim() : ''
    const title = typeof snippet.title === 'string' ? snippet.title.trim() : ''
    const content = typeof snippet.content === 'string' ? snippet.content : ''
    if (!key || !title || !content.trim() || existingSnippetKeys.has(key)) {
      skipped += 1
      continue
    }
    saveSnippet({
      key,
      title,
      category: typeof snippet.category === 'string' ? snippet.category : null,
      content
    })
    existingSnippetKeys.add(key)
    importedSnippets += 1
  }

  for (const template of Array.isArray(payload.templates) ? payload.templates : []) {
    if (!template || typeof template !== 'object') {
      skipped += 1
      continue
    }
    const title = typeof template.title === 'string' ? template.title.trim() : ''
    const content = typeof template.content === 'string' ? template.content : ''
    if (!title || !content.trim()) {
      skipped += 1
      continue
    }
    const duplicate = db
      .prepare('SELECT id FROM prompt_templates WHERE title = ? LIMIT 1')
      .get(title) as { id: number } | undefined
    if (duplicate) {
      skipped += 1
      continue
    }
    createTemplate({
      title,
      description: typeof template.description === 'string' ? template.description : null,
      category_id: ensureCategory(template.category),
      tags: Array.isArray(template.tags)
        ? template.tags.filter((tag): tag is string => typeof tag === 'string')
        : [],
      content,
      variables: normalizeVariables(template.variables),
      format: normalizeFormat(template.format),
      empty_mode: normalizeEmptyMode(template.emptyMode)
    })
    importedTemplates += 1
  }

  return { importedTemplates, importedSnippets, skipped }
}
