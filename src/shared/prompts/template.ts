/**
 * 提示词模板解析 / 渲染 / 体检（纯函数，无 Electron / DOM 依赖）
 *
 * 语法：
 *   {{变量}}            变量占位
 *   {{变量:默认值}}      内联默认值（兼容全角冒号）
 *   {{#if 变量}}…{{else}}…{{/if}}  条件块（可嵌套）
 *   {{> 片段key}}        引入条款片段（深度 ≤ 3，循环引用报错）
 *   \{{                 转义为字面量 {{
 *
 * 设计取舍：不做循环、表达式、函数调用；模板是给人读的，不是脚本。
 */
import type {
  PromptEmptyMode,
  PromptLintIssue,
  PromptRenderResult,
  PromptRenderStats,
  PromptVariable
} from './types'
import { toChineseAmount } from './rmb'
import { formatDateCn } from './date'

const VARIABLE_RE = /^[A-Za-z0-9_\u4e00-\u9fa5]{1,32}$/
const SNIPPET_KEY_RE = /^[a-z0-9_-]{1,64}$/i

/** 高亮标记：渲染文本时用控制字符包住「已填值 / 待填写」，展示层再转 HTML */
export const MARK_VALUE_START = '\u0001'
export const MARK_VALUE_END = '\u0002'
export const MARK_MISSING_START = '\u0003'
export const MARK_MISSING_END = '\u0004'

export interface PromptParseResult {
  nodes: PromptNode[]
  errors: string[]
  variables: string[]
  snippets: string[]
  maxIfDepth: number
}

export type PromptNode =
  | { type: 'text'; value: string }
  | { type: 'var'; key: string; defaultValue?: string }
  | { type: 'if'; key: string; then: PromptNode[]; else: PromptNode[] }
  | { type: 'snippet'; key: string }

export interface PromptRenderOptions {
  values?: Record<string, string | number | boolean | null | undefined>
  variables?: PromptVariable[]
  snippets?: Record<string, string>
  emptyMode?: PromptEmptyMode
  system?: Record<string, string>
  /** 为 true 时在输出中插入高亮控制字符（仅展示用） */
  markers?: boolean
}

/**
 * 解析模板为 AST。语法错误会记录在 errors，但仍返回已解析部分，
 * 便于编辑器边写边提示。
 */
export function parseTemplate(source: string): PromptParseResult {
  const root: PromptNode[] = []
  const errors: string[] = []
  const variables: string[] = []
  const snippets: string[] = []
  const stack: { node: { type: 'if'; key: string; then: PromptNode[]; else: PromptNode[] }; branch: 'then' | 'else' }[] = []
  let maxIfDepth = 0
  let current: PromptNode[] = root
  let i = 0
  let text = ''

  const addVariable = (key: string): void => {
    if (!variables.includes(key)) variables.push(key)
  }
  const addSnippet = (key: string): void => {
    if (!snippets.includes(key)) snippets.push(key)
  }
  const flush = (): void => {
    if (!text) return
    current.push({ type: 'text', value: text })
    text = ''
  }
  const currentContainer = (): PromptNode[] => {
    if (stack.length === 0) return root
    const frame = stack[stack.length - 1]
    return frame.branch === 'then' ? frame.node.then : frame.node.else
  }

  while (i < source.length) {
    // 转义：\{{ 输出字面量 {{
    if (source[i] === '\\' && source.startsWith('{{', i + 1)) {
      text += '{{'
      i += 3
      continue
    }
    if (source.startsWith('{{', i)) {
      const end = source.indexOf('}}', i + 2)
      if (end < 0) {
        errors.push('存在未闭合的 {{ 占位符')
        text += source.slice(i)
        i = source.length
        break
      }
      const raw = source.slice(i + 2, end).trim()
      i = end + 2
      flush()

      if (!raw) {
        errors.push('存在空的 {{}} 占位符')
        continue
      }

      const ifMatch = raw.match(/^#if\s+(.+)$/)
      if (ifMatch) {
        const key = ifMatch[1].trim()
        if (!VARIABLE_RE.test(key)) {
          errors.push(`条件块变量名不合法：${key}`)
          continue
        }
        const node: Extract<PromptNode, { type: 'if' }> = { type: 'if', key, then: [], else: [] }
        current.push(node)
        addVariable(key)
        stack.push({ node, branch: 'then' })
        current = node.then
        maxIfDepth = Math.max(maxIfDepth, stack.length)
        continue
      }
      if (raw === '#if') {
        errors.push('条件块缺少变量名：{{#if}}')
        continue
      }
      if (raw === 'else') {
        const frame = stack[stack.length - 1]
        if (!frame) {
          errors.push('{{else}} 没有对应的 {{#if}}')
          continue
        }
        frame.branch = 'else'
        current = frame.node.else
        continue
      }
      if (raw === '/if') {
        const frame = stack.pop()
        if (!frame) {
          errors.push('{{/if}} 没有对应的 {{#if}}')
          continue
        }
        current = currentContainer()
        continue
      }
      if (raw.startsWith('>')) {
        const key = raw.slice(1).trim()
        if (!SNIPPET_KEY_RE.test(key)) {
          errors.push(`片段 key 不合法：${key}`)
          continue
        }
        current.push({ type: 'snippet', key })
        addSnippet(key)
        continue
      }

      const match = raw.match(/^([A-Za-z0-9_\u4e00-\u9fa5]{1,32})(?:[:：]([\s\S]*))?$/)
      if (!match) {
        errors.push(`无法识别的占位符：{{${raw}}}`)
        continue
      }
      current.push({ type: 'var', key: match[1], defaultValue: match[2] })
      addVariable(match[1])
      continue
    }
    text += source[i]
    i += 1
  }

  flush()
  if (stack.length > 0) {
    errors.push(`条件块未闭合：${stack.map((frame) => frame.node.key).join('、')}`)
  }

  return { nodes: root, errors, variables, snippets, maxIfDepth }
}

/** 收集模板 + 片段里的所有变量（排除系统变量 `_xxx`） */
export function collectVariableNames(
  source: string,
  snippets: Record<string, string> = {}
): string[] {
  const parsed = parseTemplate(source)
  const names: string[] = []
  const seen = new Set<string>()
  const visitedSnippets = new Set<string>()

  const add = (key: string): void => {
    if (key.startsWith('_') || seen.has(key)) return
    seen.add(key)
    names.push(key)
  }
  for (const key of parsed.variables) add(key)

  const visit = (keys: string[], depth: number): void => {
    if (depth > 3) return
    for (const key of keys) {
      if (visitedSnippets.has(key)) continue
      visitedSnippets.add(key)
      const content = snippets[key]
      if (!content) continue
      const sub = parseTemplate(content)
      for (const name of sub.variables) add(name)
      visit(sub.snippets, depth + 1)
    }
  }
  visit(parsed.snippets, 0)
  return names
}

/** 仅保留正文/片段中实际使用的变量（derived 始终保留） */
export function activeVariables(
  variables: PromptVariable[],
  source: string,
  snippets: Record<string, string> = {}
): PromptVariable[] {
  const names = new Set(collectVariableNames(source, snippets))
  return variables.filter((variable) => variable.type === 'derived' || names.has(variable.key))
}

/** 给没写元数据的变量补默认类型；已有元数据保持原样 */
export function mergeVariables(
  source: string,
  declared: PromptVariable[],
  snippets: Record<string, string> = {}
): PromptVariable[] {
  const result = declared.map((variable) => ({ ...variable }))
  const seen = new Set(result.map((variable) => variable.key))
  for (const key of collectVariableNames(source, snippets)) {
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ key, label: key, type: inferVariableType(key), group: '基本信息' })
  }
  return result
}

export function inferVariableType(key: string): PromptVariable['type'] {
  if (/^(has|is|need|include|enable|with)_/i.test(key) || /^(含|是否|需要)/.test(key)) return 'checkbox'
  if (/(date|_at$|日期|时间)/i.test(key)) return 'date'
  if (/(amount|price|fee|cost|金额|价格|费用|总价|单价)/i.test(key)) return 'currency'
  return 'text'
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  return false
}

function truthy(value: unknown): boolean {
  if (value === true) return true
  if (value === false || value === undefined || value === null) return false
  if (typeof value === 'number') return value !== 0
  const text = String(value).trim()
  return text !== '' && text !== '0' && text.toLowerCase() !== 'false' && text !== '否'
}

/** 计算 derived 变量（rmb / date_cn / upper / trim） */
export function computeDerivedValues(
  values: Record<string, unknown>,
  variables: PromptVariable[]
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...values }
  for (const variable of variables) {
    if (variable.type !== 'derived' || !variable.derive) continue
    const source = result[variable.derive.from]
    switch (variable.derive.fn) {
      case 'rmb':
        result[variable.key] = toChineseAmount(source as string)
        break
      case 'date_cn':
        result[variable.key] = formatDateCn(source as string)
        break
      case 'upper':
        result[variable.key] = String(source ?? '').toUpperCase()
        break
      case 'trim':
        result[variable.key] = String(source ?? '').trim()
        break
    }
  }
  return result
}

/** 渲染模板。语法错误不会抛异常，返回 errors 由调用方决定是否阻断复制。 */
export function renderTemplate(
  source: string,
  options: PromptRenderOptions = {}
): PromptRenderResult {
  const parsed = parseTemplate(source)
  const errors = [...parsed.errors]
  const variables = options.variables ?? []
  const snippets = options.snippets ?? {}
  const system = options.system ?? {}
  const emptyMode: PromptEmptyMode = options.emptyMode ?? 'placeholder'
  const markers = options.markers === true
  const metaMap = new Map(variables.map((variable) => [variable.key, variable]))
  const values = computeDerivedValues((options.values ?? {}) as Record<string, unknown>, variables)
  const missing = new Set<string>()
  const usedSnippets = new Set<string>()
  const snippetStack = new Set<string>()

  const rawValue = (key: string): unknown => {
    let value = values[key]
    const meta = metaMap.get(key)
    if (isEmpty(value) && meta?.default) value = meta.default
    if (isEmpty(value) && system[key] !== undefined) value = system[key]
    return value
  }

  const resolveVar = (key: string, defaultValue?: string): string => {
    const meta = metaMap.get(key)
    let value = rawValue(key)
    if (isEmpty(value) && defaultValue !== undefined) value = defaultValue
    if (isEmpty(value) && meta?.default) value = meta.default
    if (isEmpty(value) && system[key] !== undefined) value = system[key]

    if (isEmpty(value)) {
      // 派生变量没有源值时保持空，不重复计入“未填”
      if (meta?.type === 'derived') return ''
      if (emptyMode === 'remove') return ''
      if (emptyMode === 'keep') return `{{${key}}}`
      missing.add(key)
      const label = meta?.label || key
      return markers
        ? `${MARK_MISSING_START}【待填写：${label}】${MARK_MISSING_END}`
        : `【待填写：${label}】`
    }
    return markers ? `${MARK_VALUE_START}${String(value)}${MARK_VALUE_END}` : String(value)
  }

  const evalSnippet = (key: string, depth: number): string => {
    if (snippetStack.has(key)) {
      errors.push(`片段循环引用：${key}`)
      return `【片段缺失：${key}】`
    }
    if (depth >= 3) {
      errors.push(`片段嵌套超过 3 层：${key}`)
      return `【片段缺失：${key}】`
    }
    const content = snippets[key]
    if (!content) {
      errors.push(`片段不存在：${key}`)
      return `【片段缺失：${key}】`
    }
    const sub = parseTemplate(content)
    if (sub.errors.length > 0) errors.push(...sub.errors.map((message) => `片段 ${key}：${message}`))
    usedSnippets.add(key)
    snippetStack.add(key)
    const text = evalNodes(sub.nodes, depth + 1)
    snippetStack.delete(key)
    return text
  }

  const evalNodes = (nodes: PromptNode[], depth: number): string => {
    let output = ''
    for (const node of nodes) {
      if (node.type === 'text') {
        output += node.value
      } else if (node.type === 'var') {
        output += resolveVar(node.key, node.defaultValue)
      } else if (node.type === 'if') {
        output += truthy(rawValue(node.key))
          ? evalNodes(node.then, depth)
          : evalNodes(node.else, depth)
      } else if (node.type === 'snippet') {
        output += evalSnippet(node.key, depth)
      }
    }
    return output
  }

  let text = evalNodes(parsed.nodes, 0)
  // 条件块/片段裁剪后清理多余空行；不改变用户刻意保留的单空行
  text = text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '')

  return {
    text,
    missing: [...missing],
    errors,
    usedSnippets: [...usedSnippets],
    stats: textStats(text)
  }
}

export function textStats(text: string): PromptRenderStats {
  const chars = [...text].length
  const cjk = (text.match(/[\u3400-\u9fff]/g) ?? []).length
  const tokens = Math.ceil(cjk * 1.5 + Math.max(0, chars - cjk) / 4)
  return { chars, cjk, tokens }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 把带高亮控制字符的渲染文本转成安全 HTML（值已转义） */
export function renderHighlightHtml(text: string): string {
  return escapeHtml(text)
    .replace(new RegExp(MARK_VALUE_START, 'g'), '<mark>')
    .replace(new RegExp(MARK_VALUE_END, 'g'), '</mark>')
    .replace(new RegExp(MARK_MISSING_START, 'g'), '<span class="prompt-miss">')
    .replace(new RegExp(MARK_MISSING_END, 'g'), '</span>')
}

/** 模板体检（编辑器保存前调用） */
export function lintTemplate(
  source: string,
  variables: PromptVariable[],
  snippets: Record<string, string> = {},
  options: { category?: string } = {}
): PromptLintIssue[] {
  const issues: PromptLintIssue[] = []
  const parsed = parseTemplate(source)
  for (const message of parsed.errors) issues.push({ level: 'error', message })
  for (const key of parsed.snippets) {
    if (!snippets[key]) issues.push({ level: 'error', message: `片段不存在：${key}`, key })
  }
  if (!source.trim()) issues.push({ level: 'error', message: '模板正文不能为空' })

  const names = collectVariableNames(source, snippets)
  const declared = new Set(variables.map((variable) => variable.key))
  for (const name of names) {
    if (!declared.has(name)) {
      issues.push({ level: 'info', message: `变量「${name}」还没有标签和类型`, key: name })
    }
  }
  for (const variable of variables) {
    if (variable.type === 'derived') continue
    if (!names.includes(variable.key)) {
      issues.push({
        level: 'warning',
        message: `变量「${variable.label || variable.key}」未在正文中使用`,
        key: variable.key
      })
    }
  }
  if (parsed.maxIfDepth > 2) {
    issues.push({ level: 'warning', message: `条件块嵌套 ${parsed.maxIfDepth} 层，建议不超过 2 层` })
  }
  if ([...source].length > 6000) {
    issues.push({ level: 'warning', message: '正文超过 6000 字，部分模型可能超出舒适输入区' })
  }
  if (options.category === '合同') {
    if (!/违约|赔偿|逾期/.test(source)) {
      issues.push({ level: 'warning', message: '合同模板建议包含违约责任条款（可用片段引入）' })
    }
    if (!/争议|管辖|仲裁/.test(source)) {
      issues.push({ level: 'warning', message: '合同模板建议包含争议解决条款（可用片段引入）' })
    }
    if (!/不构成法律意见|律师审核/.test(source)) {
      issues.push({ level: 'info', message: '合同模板建议保留免责声明' })
    }
  }
  return issues
}

/** 从模板正文 + 片段中提取所有片段 key（去重） */
export function collectSnippetKeys(source: string, snippets: Record<string, string> = {}): string[] {
  const parsed = parseTemplate(source)
  const keys = [...parsed.snippets]
  const visited = new Set<string>()
  const visit = (list: string[], depth: number): void => {
    if (depth > 3) return
    for (const key of list) {
      if (visited.has(key)) continue
      visited.add(key)
      if (!keys.includes(key)) keys.push(key)
      const content = snippets[key]
      if (content) visit(parseTemplate(content).snippets, depth + 1)
    }
  }
  visit(parsed.snippets, 0)
  return keys
}
