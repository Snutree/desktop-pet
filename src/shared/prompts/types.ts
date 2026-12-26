/**
 * 模板库共享类型（主进程 / preload / renderer 共用）
 *
 * 设计文档：docs/prompt-template-feature-design.md
 */

/** 变量类型：text 文本；textarea 多行；select 下拉；date 日期；
 * number 数字；currency 金额（自动大写）；checkbox 勾选；derived 派生（只读） */
export type PromptVariableType =
  | 'text'
  | 'textarea'
  | 'select'
  | 'date'
  | 'number'
  | 'currency'
  | 'checkbox'
  | 'entity'
  | 'derived'

export interface PromptVariableOption {
  label: string
  value: string
}

export interface PromptVariable {
  key: string
  label: string
  type: PromptVariableType
  required?: boolean
  default?: string
  placeholder?: string
  help?: string
  /** 表单分组，默认「基本信息」 */
  group?: string
  /** 不写入上次填写值 */
  sensitive?: boolean
  options?: PromptVariableOption[]
  /** entity 类型预留 */
  entityKind?: 'party' | 'person' | 'company'
  /** derived 类型：由哪个字段派生、用什么函数 */
  derive?: {
    from: string
    fn: 'rmb' | 'date_cn' | 'upper' | 'trim'
  }
}

export type PromptFormat = 'markdown' | 'text'
export type PromptEmptyMode = 'placeholder' | 'keep' | 'remove'

export interface PromptCategory {
  id: number
  name: string
  is_default: number
  sort_order: number
  created_at: number
  count?: number
}

export interface PromptTemplateSummary {
  id: number
  title: string
  description: string | null
  category_id: number | null
  category_name?: string | null
  tags: string[]
  format: PromptFormat
  empty_mode: PromptEmptyMode
  is_favorite: number
  sort_order: number
  use_count: number
  last_used_at: number | null
  current_version: number
  source: 'builtin' | 'user' | 'imported'
  created_at: number
  updated_at: number
  /** 表单变量数量（不含 derived） */
  variable_count?: number
}

export interface PromptTemplate extends PromptTemplateSummary {
  content: string
  variables: PromptVariable[]
}

export interface PromptInput {
  title: string
  description?: string | null
  category_id?: number | null
  tags?: string[]
  content: string
  variables?: PromptVariable[]
  format?: PromptFormat
  empty_mode?: PromptEmptyMode
}

export interface PromptListFilter {
  categoryId?: number | null
  keyword?: string
  favoriteOnly?: boolean
}

export interface PromptVersionSummary {
  id: number
  template_id: number
  version: number
  note: string | null
  rating: number | null
  is_pinned: number
  created_at: number
}

export interface PromptVersion extends PromptVersionSummary {
  title: string
  content: string
  variables: PromptVariable[]
  format: PromptFormat
  empty_mode: PromptEmptyMode
}

export interface PromptSnippet {
  id: number
  key: string
  title: string
  category: string | null
  content: string
  tags: string[]
  builtin_key: string | null
  use_count: number
  created_at: number
  updated_at: number
}

export interface PromptSnippetInput {
  id?: number
  key: string
  title: string
  category?: string | null
  content: string
  tags?: string[]
}

export interface PromptFillState {
  templateId: number
  values: Record<string, string | boolean>
  updatedAt: number
}

export interface PromptRenderStats {
  chars: number
  cjk: number
  tokens: number
}

/** 渲染结果（共享引擎返回；renderer 直接使用） */
export interface PromptRenderResult {
  text: string
  missing: string[]
  errors: string[]
  usedSnippets: string[]
  stats: PromptRenderStats
}

export interface PromptLintIssue {
  level: 'error' | 'warning' | 'info'
  message: string
  key?: string
}

export interface PromptSeedResult {
  categories: number
  templates: number
  snippets: number
}
