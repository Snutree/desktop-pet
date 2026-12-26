<script setup lang="ts">
/**
 * 模板编辑器（全屏弹层）
 *
 * 左侧正文 + 右侧变量元数据；保存时自动补齐正文里新出现的变量。
 */
import { computed, nextTick, ref } from 'vue'
import type {
  PromptCategory,
  PromptEmptyMode,
  PromptFormat,
  PromptInput,
  PromptSnippet,
  PromptTemplate,
  PromptVariable
} from '../../../../shared/prompts/types'
import {
  collectVariableNames,
  lintTemplate,
  mergeVariables
} from '../../../../shared/prompts/template'

const props = defineProps<{
  template: PromptTemplate | null
  categories: PromptCategory[]
  snippets: PromptSnippet[]
  defaultCategoryId?: number
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved', template: PromptTemplate): void
}>()

interface Draft {
  title: string
  description: string
  categoryId: number
  tags: string
  content: string
  variables: PromptVariable[]
  format: PromptFormat
  emptyMode: PromptEmptyMode
}

const snippetMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {}
  for (const snippet of props.snippets) map[snippet.key] = snippet.content
  return map
})

function cloneVariables(variables: PromptVariable[]): PromptVariable[] {
  return JSON.parse(JSON.stringify(variables)) as PromptVariable[]
}

function createDraft(): Draft {
  const source = props.template
  return {
    title: source?.title ?? '未命名模板',
    description: source?.description ?? '',
    categoryId: source?.category_id ?? props.defaultCategoryId ?? 0,
    tags: (source?.tags ?? []).join('、'),
    content: source?.content ?? '',
    variables: cloneVariables(source?.variables ?? []),
    format: source?.format ?? 'markdown',
    emptyMode: source?.empty_mode ?? 'placeholder'
  }
}

const draft = ref<Draft>(createDraft())
const sourceRef = ref<HTMLTextAreaElement | null>(null)
const snippetToInsert = ref('')
const saving = ref(false)
const errorMessage = ref('')
const showAllIssues = ref(false)

function initVariables(): void {
  draft.value.variables = mergeVariables(
    draft.value.content,
    draft.value.variables,
    snippetMap.value
  )
}
initVariables()

const categoryName = computed(() => {
  return props.categories.find((category) => category.id === draft.value.categoryId)?.name ?? ''
})

const usedNames = computed(() => collectVariableNames(draft.value.content, snippetMap.value))

const issues = computed(() =>
  lintTemplate(draft.value.content, draft.value.variables, snippetMap.value, {
    category: categoryName.value
  })
)
const errors = computed(() => issues.value.filter((issue) => issue.level === 'error'))
const warnings = computed(() => issues.value.filter((issue) => issue.level === 'warning'))
const infos = computed(() => issues.value.filter((issue) => issue.level === 'info'))
const visibleIssues = computed(() => (showAllIssues.value ? issues.value : issues.value.slice(0, 4)))

function onContentInput(): void {
  initVariables()
}

function insertAtCursor(text: string): void {
  const textarea = sourceRef.value
  if (!textarea) {
    draft.value.content += text
    initVariables()
    return
  }
  const start = textarea.selectionStart ?? draft.value.content.length
  const end = textarea.selectionEnd ?? start
  draft.value.content =
    draft.value.content.slice(0, start) + text + draft.value.content.slice(end)
  initVariables()
  void nextTick(() => {
    const position = start + text.length
    textarea.focus()
    textarea.selectionStart = position
    textarea.selectionEnd = position
  })
}

function insertVariable(): void {
  const key = window.prompt('变量名（字母/数字/下划线/中文，1~32 位）')
  const trimmed = key?.trim() ?? ''
  if (!trimmed) return
  if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{1,32}$/.test(trimmed)) {
    errorMessage.value = '变量名不合法'
    return
  }
  insertAtCursor(`{{${trimmed}}}`)
}

function insertSnippet(): void {
  if (!snippetToInsert.value) return
  insertAtCursor(`{{> ${snippetToInsert.value}}}`)
  snippetToInsert.value = ''
}

function insertSkeleton(): void {
  const skeleton = `# 角色
你是一名……

# 任务
……

# 输入
{{input}}

# 输出要求
1. 使用 Markdown 输出。
2. 信息不足时用【待确认：…】标出，不要臆造。`
  if (draft.value.content.trim()) {
    const ok = window.confirm('当前正文不为空，确定在末尾追加通用骨架？')
    if (!ok) return
    draft.value.content += `\n\n${skeleton}`
  } else {
    draft.value.content = skeleton
  }
  initVariables()
}

function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，;；\s]+/).map((tag) => tag.trim()).filter(Boolean))]
}

function optionsText(variable: PromptVariable): string {
  return (variable.options ?? [])
    .map((option) => (option.label === option.value ? option.value : `${option.label}|${option.value}`))
    .join('\n')
}

function setOptions(variable: PromptVariable, raw: string): void {
  variable.options = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, value] = line.split('|')
      const safeLabel = (label ?? '').trim()
      const safeValue = (value ?? safeLabel).trim()
      return { label: safeLabel || safeValue, value: safeValue || safeLabel }
    })
}

function variableUsed(variable: PromptVariable): boolean {
  return variable.type === 'derived' || usedNames.value.includes(variable.key)
}

async function save(): Promise<void> {
  errorMessage.value = ''
  if (!draft.value.title.trim()) {
    errorMessage.value = '模板名称不能为空'
    return
  }
  if (!draft.value.content.trim()) {
    errorMessage.value = '模板正文不能为空'
    return
  }
  if (errors.value.length > 0) {
    errorMessage.value = '存在语法错误，请先修复'
    return
  }
  saving.value = true
  try {
    initVariables()
    const input: PromptInput = {
      title: draft.value.title.trim(),
      description: draft.value.description.trim() || null,
      category_id: draft.value.categoryId || null,
      tags: parseTags(draft.value.tags),
      content: draft.value.content,
      variables: cloneVariables(draft.value.variables),
      format: draft.value.format,
      empty_mode: draft.value.emptyMode
    }
    const result = props.template
      ? await window.promptApi.update(props.template.id, input)
      : await window.promptApi.create(input)
    if (!result.ok || !result.data) {
      errorMessage.value = result.error ?? '保存失败'
      return
    }
    emit('saved', result.data)
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

function onOverlayClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) emit('close')
}
</script>

<template>
  <div class="editor-overlay" @click.self="onOverlayClick">
    <div class="editor-modal" @keydown.esc="emit('close')">
      <header class="editor-head">
        <div class="head-main">
          <input v-model="draft.title" class="title-input" placeholder="模板名称" />
          <div class="head-fields">
            <select v-model="draft.categoryId" class="mini-select">
              <option :value="0">未分类</option>
              <option v-for="category in categories" :key="category.id" :value="category.id">
                {{ category.name }}
              </option>
            </select>
            <input v-model="draft.tags" class="mini-input" placeholder="标签，用、或逗号分隔" />
            <select v-model="draft.format" class="mini-select">
              <option value="markdown">Markdown</option>
              <option value="text">纯文本</option>
            </select>
            <select v-model="draft.emptyMode" class="mini-select" title="空值处理">
              <option value="placeholder">空值→【待填写】</option>
              <option value="keep">空值保留占位符</option>
              <option value="remove">空值直接删除</option>
            </select>
          </div>
        </div>
        <div class="head-actions">
          <button class="ghost-btn" @click="emit('close')">取消</button>
          <button class="primary-btn" :disabled="saving" @click="save">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </div>
      </header>

      <div class="editor-body">
        <section class="source-pane">
          <div class="editor-tools">
            <button class="ghost-btn" @click="insertVariable">＋ 变量</button>
            <div class="snippet-insert">
              <select v-model="snippetToInsert" class="mini-select">
                <option value="">选择片段…</option>
                <option v-for="snippet in snippets" :key="snippet.key" :value="snippet.key">
                  {{ snippet.title }}（{{ snippet.key }}）
                </option>
              </select>
              <button class="ghost-btn" :disabled="!snippetToInsert" @click="insertSnippet">插入</button>
            </div>
            <button class="ghost-btn" @click="insertSkeleton">插入骨架</button>
          </div>

          <textarea
            ref="sourceRef"
            v-model="draft.content"
            class="source-area"
            spellcheck="false"
            placeholder="在这里写提示词模板，使用 {{变量}} 占位；条款用 {{> 片段key}} 引入。"
            @input="onContentInput"
          />

          <div class="lint-box" :class="{ bad: errors.length > 0 }">
            <div class="lint-title">
              <b v-if="errors.length">{{ errors.length }} 个错误</b>
              <b v-else>语法正常</b>
              <span>{{ usedNames.length }} 个变量 · {{ draft.variables.length }} 条元数据</span>
              <button v-if="issues.length > 4" class="link-btn" @click="showAllIssues = !showAllIssues">
                {{ showAllIssues ? '收起' : '全部' }}
              </button>
            </div>
            <ul class="lint-list">
              <li v-for="(issue, index) in visibleIssues" :key="index" :class="issue.level">
                {{ issue.message }}
              </li>
            </ul>
          </div>
        </section>

        <aside class="var-pane">
          <div class="var-pane-head">
            <span>变量</span>
            <span class="var-count">{{ draft.variables.length }}</span>
          </div>
          <div class="var-list">
            <div
              v-for="variable in draft.variables"
              :key="variable.key"
              class="var-card"
              :class="{ unused: !variableUsed(variable) }"
            >
              <div class="var-card-head">
                <code>{{ variable.key }}</code>
                <span v-if="!variableUsed(variable)" class="unused-badge">未使用</span>
              </div>

              <input v-model="variable.label" class="var-input" placeholder="表单标签" />

              <div class="var-row">
                <select v-model="variable.type" class="var-select">
                  <option value="text">单行文本</option>
                  <option value="textarea">多行文本</option>
                  <option value="select">下拉选择</option>
                  <option value="date">日期</option>
                  <option value="number">数字</option>
                  <option value="currency">金额</option>
                  <option value="checkbox">勾选</option>
                  <option value="derived">派生（只读）</option>
                </select>
                <input v-model="variable.group" class="var-input" placeholder="分组" />
              </div>

              <div v-if="variable.type === 'derived'" class="var-derived">
                由 {{ variable.derive?.from || '?' }} 生成（{{ variable.derive?.fn || '未配置' }}）
              </div>
              <template v-else>
                <div v-if="variable.type === 'select'" class="var-options-wrap">
                  <textarea
                    class="var-input var-options"
                    :value="optionsText(variable)"
                    placeholder="下拉选项，每行一个；可用 标签|值"
                    @input="setOptions(variable, ($event.target as HTMLTextAreaElement).value)"
                  />
                </div>
                <div class="var-row">
                  <input v-model="variable.default" class="var-input" placeholder="默认值" />
                  <label class="var-check">
                    <input v-model="variable.required" type="checkbox" />
                    必填
                  </label>
                  <label class="var-check">
                    <input v-model="variable.sensitive" type="checkbox" />
                    敏感
                  </label>
                </div>
              </template>
            </div>
            <div v-if="!draft.variables.length" class="var-empty">
              正文里输入 <code v-pre>{{变量}}</code> 后会自动出现在这里。
            </div>
          </div>
        </aside>
      </div>

      <footer class="editor-foot">
        <span v-if="errorMessage" class="editor-error">{{ errorMessage }}</span>
        <span v-else class="editor-hint">
          保存会自动生成版本；正文里用 <code v-pre>\{{</code> 转义字面量花括号。
        </span>
        <div class="spacer"></div>
        <button class="ghost-btn" @click="emit('close')">取消</button>
        <button class="primary-btn" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存模板' }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.editor-overlay {
  position: fixed;
  inset: 0;
  background: rgba(20, 22, 24, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 320;
}

.editor-modal {
  width: min(1120px, 94vw);
  height: min(760px, 92vh);
  background: var(--card, #fff);
  border-radius: 14px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.28);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text, #1a1b1c);
}

.editor-head {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border, rgba(0, 0, 0, 0.08));
}

.head-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.title-input {
  border: none;
  border-bottom: 1px solid transparent;
  font-size: 17px;
  font-weight: 650;
  font-family: inherit;
  color: var(--text, #1a1b1c);
  outline: none;
  padding: 2px 0;
  background: transparent;
}

.title-input:focus {
  border-bottom-color: var(--accent, #e8a87c);
}

.head-fields {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.mini-input,
.mini-select {
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  border-radius: 7px;
  padding: 5px 8px;
  font-size: 11.5px;
  font-family: inherit;
  color: var(--text, #1a1b1c);
  background: #fff;
  outline: none;
}

.mini-input {
  flex: 1;
  min-width: 180px;
}

.mini-select:focus,
.mini-input:focus {
  border-color: var(--accent, #e8a87c);
}

.head-actions {
  flex: 0 0 auto;
  display: flex;
  gap: 6px;
}

.editor-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.source-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 14px;
  gap: 8px;
}

.editor-tools {
  flex: 0 0 auto;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.snippet-insert {
  display: flex;
  gap: 4px;
}

.source-area {
  flex: 1;
  min-height: 0;
  resize: none;
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.12));
  border-radius: 9px;
  padding: 14px 16px;
  font-family: 'Cascadia Code', Consolas, 'Microsoft YaHei', monospace;
  font-size: 12.5px;
  line-height: 1.75;
  background: #fbfbfd;
  color: var(--text, #1a1b1c);
  outline: none;
  box-sizing: border-box;
}

.source-area:focus {
  border-color: var(--accent, #e8a87c);
  background: #fff;
}

.lint-box {
  flex: 0 0 auto;
  border: 1px solid rgba(82, 196, 26, 0.28);
  background: rgba(82, 196, 26, 0.06);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 11.5px;
}

.lint-box.bad {
  border-color: rgba(234, 102, 104, 0.35);
  background: rgba(234, 102, 104, 0.06);
}

.lint-title {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #3f7d1c;
}

.lint-box.bad .lint-title {
  color: var(--red, #b02a2a);
}

.lint-title span {
  color: var(--text-secondary, #6b7280);
}

.lint-list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--text-secondary, #6b7280);
}

.lint-list li::before {
  content: '· ';
}

.lint-list li.error {
  color: var(--red, #b02a2a);
}

.lint-list li.warning {
  color: var(--accent-deep, #b26b2a);
}

.var-pane {
  flex: 0 0 292px;
  border-left: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  background: #fbfbfd;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.var-pane-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  font-size: 12px;
  font-weight: 600;
  border-bottom: 1px solid var(--border, rgba(0, 0, 0, 0.08));
}

.var-count {
  color: var(--text-secondary, #9aa3b5);
  font-weight: 400;
}

.var-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.var-card {
  background: #fff;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  border-radius: 8px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.var-card.unused {
  opacity: 0.7;
}

.var-card-head {
  display: flex;
  align-items: center;
  gap: 5px;
}

.var-card-head code {
  font-size: 11px;
  color: var(--accent-deep, #b06a3a);
  overflow: hidden;
  text-overflow: ellipsis;
}

.unused-badge {
  margin-left: auto;
  font-size: 9.5px;
  color: var(--accent-deep, #b26b2a);
  background: var(--accent-bg, rgba(232, 168, 124, 0.14));
  border-radius: 4px;
  padding: 1px 4px;
}

.var-input,
.var-select {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.1));
  border-radius: 6px;
  padding: 5px 6px;
  font-size: 11px;
  font-family: inherit;
  background: #fff;
  color: var(--text, #1a1b1c);
  outline: none;
  box-sizing: border-box;
}

.var-input:focus,
.var-select:focus {
  border-color: var(--accent, #e8a87c);
}

.var-row {
  display: flex;
  gap: 5px;
  align-items: center;
}

.var-check {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--text-secondary, #6b7280);
  white-space: nowrap;
}

.var-check input {
  accent-color: var(--accent, #e8a87c);
}

.var-derived {
  font-size: 10.5px;
  color: var(--text-secondary, #9aa3b5);
  background: #f7f8fa;
  border-radius: 5px;
  padding: 4px 6px;
}

.var-options-wrap {
  display: flex;
}

.var-options {
  min-height: 54px;
  resize: vertical;
  line-height: 1.5;
}

.var-empty {
  font-size: 11.5px;
  color: var(--text-secondary, #9aa3b5);
  line-height: 1.7;
  padding: 12px 6px;
}

.var-empty code,
.editor-hint code {
  background: #f1f2f6;
  border-radius: 3px;
  padding: 0 3px;
}

.editor-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  border-top: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  background: #fff;
}

.editor-hint {
  font-size: 11px;
  color: var(--text-secondary, #9aa3b5);
}

.editor-error {
  font-size: 11.5px;
  color: var(--red, #b02a2a);
}

.spacer {
  flex: 1;
}

.ghost-btn {
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  background: #fff;
  color: var(--text, #1a1b1c);
  border-radius: 7px;
  padding: 6px 10px;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
}

.ghost-btn:hover {
  border-color: var(--accent, #e8a87c);
  color: var(--accent-deep, #b06a3a);
}

.ghost-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.primary-btn {
  border: 1px solid var(--accent, #e8a87c);
  background: var(--accent, #e8a87c);
  color: #fff;
  border-radius: 7px;
  padding: 6px 14px;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
}

.primary-btn:hover {
  filter: brightness(0.97);
}

.primary-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.link-btn {
  margin-left: auto;
  border: none;
  background: transparent;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
  font-family: inherit;
  font-size: 11px;
}
</style>
