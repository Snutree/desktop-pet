<script setup lang="ts">
/**
 * 模板库页面（v1.2）
 *
 * 左侧分类 / 中间模板列表 / 右侧填写·预览·历史
 * 编辑器与片段库使用全屏弹层，避免详情区过窄。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  PromptCategory,
  PromptTemplate,
  PromptTemplateSummary,
  PromptVariable,
  PromptVersionSummary,
  PromptSnippet
} from '../../../shared/prompts/types'
import {
  activeVariables,
  computeDerivedValues,
  renderHighlightHtml,
  renderTemplate,
  textStats
} from '../../../shared/prompts/template'
import { formatDateCn } from '../../../shared/prompts/date'
import CategoryNav from '../../components/CategoryNav.vue'
import ConfirmDialog from '../../components/ConfirmDialog.vue'
import PromptEditorModal from '../components/prompts/PromptEditorModal.vue'
import SnippetManagerModal from '../components/prompts/SnippetManagerModal.vue'

type Tab = 'fill' | 'preview' | 'history'

const categories = ref<PromptCategory[]>([])
const templates = ref<PromptTemplateSummary[]>([])
const current = ref<PromptTemplate | null>(null)
const activeCategoryId = ref(0)
const keyword = ref('')
const favoriteOnly = ref(false)
const loading = ref(true)
const tab = ref<Tab>('fill')

const values = ref<Record<string, string | boolean>>({})
const systemVars = ref<Record<string, string>>({})
const snippets = ref<PromptSnippet[]>([])
const versions = ref<PromptVersionSummary[]>([])
const versionsLoading = ref(false)

const editorOpen = ref(false)
const editorTemplate = ref<PromptTemplate | null>(null)
const snippetOpen = ref(false)
const confirmDelete = ref<PromptTemplate | null>(null)
const confirmCategory = ref<PromptCategory | null>(null)
const toast = ref('')
let toastTimer: number | undefined
let searchTimer: number | undefined
let fillTimer: number | undefined

const tempEditing = ref(false)
const tempText = ref('')

const snippetMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {}
  for (const snippet of snippets.value) map[snippet.key] = snippet.content
  return map
})

const variables = computed<PromptVariable[]>(() => {
  if (!current.value) return []
  return activeVariables(current.value.variables, current.value.content, snippetMap.value)
})

const formVariables = computed(() => variables.value)
const editableVariables = computed(() =>
  variables.value.filter((variable) => variable.type !== 'derived')
)

const formGroups = computed(() => {
  const groups: { name: string; items: PromptVariable[] }[] = []
  for (const variable of formVariables.value) {
    const name = variable.group || '基本信息'
    let group = groups.find((item) => item.name === name)
    if (!group) {
      group = { name, items: [] }
      groups.push(group)
    }
    group.items.push(variable)
  }
  return groups
})

const derivedValues = computed(() => {
  if (!current.value) return {} as Record<string, unknown>
  return computeDerivedValues(values.value, variables.value)
})

const previewResult = computed(() => {
  if (!current.value) return null
  return renderTemplate(current.value.content, {
    values: values.value,
    variables: variables.value,
    snippets: snippetMap.value,
    emptyMode: current.value.empty_mode,
    system: systemVars.value
  })
})

const previewMarkup = computed(() => {
  if (!current.value) return ''
  const result = renderTemplate(current.value.content, {
    values: values.value,
    variables: variables.value,
    snippets: snippetMap.value,
    emptyMode: current.value.empty_mode,
    system: systemVars.value,
    markers: true
  })
  return renderHighlightHtml(result.text)
})

const missingCount = computed(() => previewResult.value?.missing.length ?? 0)
const stats = computed(() => previewResult.value?.stats ?? textStats(''))
const renderErrors = computed(() => previewResult.value?.errors ?? [])
const hasErrors = computed(() => renderErrors.value.length > 0)

const categoryItems = computed(() => {
  const total = categories.value.reduce((sum, category) => sum + (category.count ?? 0), 0)
  return [
    { id: 0, name: '全部模板', count: total, isDefault: false },
    ...categories.value.map((category) => ({
      id: category.id,
      name: category.name,
      count: category.count ?? 0,
      isDefault: category.is_default === 1
    }))
  ]
})

function showToast(message: string, duration = 2200): void {
  toast.value = message
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = ''
  }, duration)
}

function formatTime(ms: number | null): string {
  if (!ms) return '从未使用'
  const date = new Date(ms)
  const now = new Date()
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (date.toDateString() === now.toDateString()) return `今天 ${hm}`
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function initValues(template: PromptTemplate, state: Record<string, string | boolean>): void {
  const next: Record<string, string | boolean> = {}
  for (const variable of activeVariables(template.variables, template.content, snippetMap.value)) {
    if (variable.type === 'derived') continue
    const stored = state[variable.key]
    if (variable.type === 'checkbox') {
      next[variable.key] =
        typeof stored === 'boolean' ? stored : String(stored ?? variable.default ?? '') === 'true'
    } else {
      next[variable.key] =
        stored != null && String(stored) !== '' ? String(stored) : String(variable.default ?? '')
    }
  }
  values.value = next
}

async function loadCategories(): Promise<void> {
  categories.value = await window.promptApi.listCategories()
}

async function loadTemplates(selectFirst = true): Promise<void> {
  templates.value = await window.promptApi.list({
    categoryId: activeCategoryId.value || null,
    keyword: keyword.value,
    favoriteOnly: favoriteOnly.value
  })
  if (current.value && templates.value.some((item) => item.id === current.value?.id)) return
  if (selectFirst && templates.value[0]) {
    await selectTemplate(templates.value[0].id)
  } else if (!templates.value.length) {
    current.value = null
  }
}

async function selectTemplate(id: number): Promise<void> {
  const template = await window.promptApi.get(id)
  if (!template) {
    showToast('模板不存在')
    return
  }
  current.value = template
  tab.value = 'fill'
  tempEditing.value = false
  tempText.value = ''
  const state = await window.promptApi.getFillState(id)
  initValues(template, state)
}

async function loadVersions(): Promise<void> {
  if (!current.value) return
  versionsLoading.value = true
  try {
    versions.value = await window.promptApi.listVersions(current.value.id)
  } finally {
    versionsLoading.value = false
  }
}

function scheduleFillSave(): void {
  if (!current.value) return
  if (fillTimer) window.clearTimeout(fillTimer)
  fillTimer = window.setTimeout(() => {
    const template = current.value
    if (!template) return
    // 传给 IPC 前转成普通对象：Vue reactive proxy 不能结构化克隆
    const plainValues = JSON.parse(JSON.stringify(values.value)) as Record<string, string | boolean>
    const plainVariables = JSON.parse(JSON.stringify(variables.value)) as PromptVariable[]
    void window.promptApi.saveFillState(template.id, plainValues, plainVariables)
  }, 300)
}

function setValue(key: string, value: string | boolean): void {
  values.value = { ...values.value, [key]: value }
  scheduleFillSave()
}

function setTab(next: Tab): void {
  tab.value = next
  if (next === 'history') void loadVersions()
}

function selectCategory(id: string | number): void {
  activeCategoryId.value = Number(id)
  void loadTemplates()
}

async function addCategory(name: string): Promise<void> {
  const result = await window.promptApi.addCategory(name)
  if (!result.ok) {
    showToast(result.error ?? '新建分类失败')
    return
  }
  await loadCategories()
}

async function renameCategory(id: string | number, name: string): Promise<void> {
  const result = await window.promptApi.renameCategory(Number(id), name)
  if (!result.ok) {
    showToast(result.error ?? '重命名失败')
    return
  }
  await loadCategories()
}

function askRemoveCategory(id: string | number): void {
  confirmCategory.value = categories.value.find((category) => category.id === Number(id)) ?? null
}

async function doRemoveCategory(): Promise<void> {
  const category = confirmCategory.value
  confirmCategory.value = null
  if (!category) return
  const result = await window.promptApi.removeCategory(category.id)
  if (!result.ok) {
    showToast(result.error ?? '删除分类失败')
    return
  }
  if (activeCategoryId.value === category.id) activeCategoryId.value = 0
  await loadCategories()
  await loadTemplates()
  showToast('分类已删除，模板已移动到默认分类')
}

async function toggleFavorite(): Promise<void> {
  if (!current.value) return
  const result = await window.promptApi.toggleFavorite(current.value.id)
  if (!result.ok) {
    showToast(result.error ?? '操作失败')
    return
  }
  current.value.is_favorite = result.data ?? 0
  await loadTemplates(false)
}

async function duplicateCurrent(): Promise<void> {
  if (!current.value) return
  const result = await window.promptApi.duplicate(current.value.id)
  if (!result.ok || !result.data) {
    showToast(result.error ?? '复制失败')
    return
  }
  await loadCategories()
  await loadTemplates(false)
  await selectTemplate(result.data.id)
  showToast('已另存为副本')
}

async function deleteCurrent(): Promise<void> {
  const target = confirmDelete.value
  confirmDelete.value = null
  if (!target) return
  const result = await window.promptApi.delete(target.id)
  if (!result.ok) {
    showToast(result.error ?? '删除失败')
    return
  }
  current.value = null
  await loadCategories()
  await loadTemplates()
  showToast('模板已删除')
}

function openNew(): void {
  editorTemplate.value = null
  editorOpen.value = true
}

function openEdit(): void {
  if (!current.value) return
  editorTemplate.value = current.value
  editorOpen.value = true
}

async function onEditorSaved(template: PromptTemplate): Promise<void> {
  editorOpen.value = false
  await loadCategories()
  await loadTemplates(false)
  await selectTemplate(template.id)
  showToast('模板已保存')
}

async function onSnippetsChanged(): Promise<void> {
  snippets.value = await window.promptApi.listSnippets()
  if (current.value) {
    const fresh = await window.promptApi.get(current.value.id)
    if (fresh) current.value = fresh
  }
}

async function copyPrompt(): Promise<void> {
  if (!current.value || !previewResult.value) return
  if (hasErrors.value) {
    showToast('模板存在语法错误，请先编辑修复', 3000)
    return
  }
  const text = tempEditing.value ? tempText.value : previewResult.value.text
  if (!text.trim()) {
    showToast('没有可复制的内容')
    return
  }
  if (!tempEditing.value && missingCount.value > 0) {
    const ok = window.confirm(`还有 ${missingCount.value} 项未填写，可能生成不完整内容。仍要复制吗？`)
    if (!ok) return
  }
  const result = await window.promptApi.copy(current.value.id, text)
  if (!result.ok) {
    showToast('复制失败')
    return
  }
  showToast(
    missingCount.value > 0
      ? `已复制 ${result.charCount} 字 · 仍有 ${missingCount.value} 项待填写`
      : `已复制 ${result.charCount} 字 · ${editableVariables.value.length} 个变量`
  )
  await loadTemplates(false)
}

function startTempEdit(): void {
  if (!previewResult.value) return
  tempText.value = previewResult.value.text
  tempEditing.value = true
}

function resetTempEdit(): void {
  tempEditing.value = false
  tempText.value = ''
}

async function restoreVersion(versionId: number): Promise<void> {
  const result = await window.promptApi.restoreVersion(versionId)
  if (!result.ok || !result.data) {
    showToast(result.error ?? '恢复失败')
    return
  }
  await selectTemplate(result.data.id)
  await loadVersions()
  showToast('已恢复为该版本（生成了新版本，可再退回）')
}

async function rateVersion(versionId: number, rating: number): Promise<void> {
  const result = await window.promptApi.rateVersion(versionId, rating)
  if (!result.ok) {
    showToast(result.error ?? '评分失败')
    return
  }
  await loadVersions()
}

async function resetSeed(): Promise<void> {
  const result = await window.promptApi.resetSeed()
  if (!result.ok) {
    showToast(result.error ?? '恢复内置模板失败')
    return
  }
  await loadCategories()
  await loadTemplates()
  showToast('已恢复缺失的内置模板/片段')
}

async function importTemplates(): Promise<void> {
  const result = await window.promptApi.importData()
  if (!result.ok) {
    if (!result.canceled) showToast(result.error ?? '导入失败')
    return
  }
  await loadCategories()
  snippets.value = await window.promptApi.listSnippets()
  await loadTemplates()
  const skipped = result.skipped ? `，跳过 ${result.skipped} 个重复项` : ''
  showToast(`导入 ${result.importedTemplates ?? 0} 个模板、${result.importedSnippets ?? 0} 个片段${skipped}`)
}

async function exportTemplates(): Promise<void> {
  const result = await window.promptApi.exportData()
  if (!result.ok) {
    if (!result.canceled) showToast(result.error ?? '导出失败')
    return
  }
  showToast(`已导出 ${result.templates ?? 0} 个模板、${result.snippets ?? 0} 个片段`)
}

function onSearchInput(): void {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    void loadTemplates()
  }, 200)
}

function onFormKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    const target = event.target as HTMLElement | null
    // 编辑器/片段库内 Ctrl+Enter 不触发模板复制
    if (target?.closest('.editor-modal, .snippet-modal')) return
    event.preventDefault()
    void copyPrompt()
  }
}

watch(favoriteOnly, () => {
  void loadTemplates()
})

watch(tab, (next) => {
  if (next === 'history') void loadVersions()
  if (next !== 'preview') resetTempEdit()
})

onMounted(async () => {
  try {
    const [categoryList, snippetList, system] = await Promise.all([
      window.promptApi.listCategories(),
      window.promptApi.listSnippets(),
      window.promptApi.getSystemVars()
    ])
    categories.value = categoryList
    snippets.value = snippetList
    systemVars.value = system
    await loadTemplates()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '模板库加载失败')
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  if (toastTimer) window.clearTimeout(toastTimer)
  if (searchTimer) window.clearTimeout(searchTimer)
  if (fillTimer) window.clearTimeout(fillTimer)
})

const formValue = (variable: PromptVariable): string => String(values.value[variable.key] ?? '')
const derivedText = (variable: PromptVariable): string => {
  const value = derivedValues.value[variable.key]
  if (value == null || value === '') return ''
  if (variable.key === 'amount_cn') return String(value)
  return String(value)
}
const datePreview = (variable: PromptVariable): string => {
  const value = values.value[variable.key]
  return typeof value === 'string' ? formatDateCn(value) : ''
}
function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString()
}
</script>

<template>
  <div class="prompts-page" @keydown="onFormKeydown">
    <CategoryNav
      title="分类"
      :items="categoryItems"
      :active-id="activeCategoryId"
      allow-add
      add-placeholder="新建分类"
      allow-rename
      allow-delete
      :can-rename="(item) => Number(item.id) !== 0"
      :can-delete="(item) => {
        const category = categories.find((entry) => entry.id === Number(item.id))
        return Number(item.id) !== 0 && category?.is_default !== 1
      }"
      @select="selectCategory"
      @add="addCategory"
      @rename="renameCategory"
      @delete="askRemoveCategory"
    />

    <section class="list-pane">
      <div class="list-tools">
        <div class="search-row">
          <input
            v-model="keyword"
            class="search"
            placeholder="搜索标题、正文、标签…"
            @input="onSearchInput"
          />
          <button class="icon-btn" title="管理条款片段" @click="snippetOpen = true">片段</button>
        </div>
        <div class="list-actions">
          <button class="new-btn" @click="openNew">＋ 新建模板</button>
          <label class="fav-toggle">
            <input v-model="favoriteOnly" type="checkbox" />
            仅收藏
          </label>
        </div>
        <div class="list-meta">
          <span>{{ templates.length }} 个模板<span v-if="loading"> · 加载中…</span></span>
          <span class="io-links">
            <button class="text-btn" @click="importTemplates">导入</button>
            <button class="text-btn" @click="exportTemplates">导出</button>
          </span>
        </div>
      </div>

      <div class="template-list">
        <button
          v-for="item in templates"
          :key="item.id"
          class="tpl-row"
          :class="{ active: current?.id === item.id }"
          @click="selectTemplate(item.id)"
        >
          <div class="tpl-title">
            <span class="tpl-name">{{ item.title }}</span>
            <span v-if="item.is_favorite" class="star">★</span>
          </div>
          <div class="tpl-desc">{{ item.description || '未填写描述' }}</div>
          <div class="tpl-meta">
            <span>{{ item.variable_count ?? 0 }} 变量</span>
            <span>v{{ item.current_version }}</span>
            <span>{{ formatTime(item.last_used_at) }}</span>
          </div>
          <div v-if="item.tags.length" class="tags">
            <span v-for="tag in item.tags.slice(0, 3)" :key="tag" class="tag">{{ tag }}</span>
          </div>
        </button>

        <div v-if="!loading && !templates.length" class="empty">
          <p>没有匹配的模板</p>
          <p class="hint">换个筛选条件，或新建一个模板。</p>
          <button class="ghost-btn" @click="resetSeed">恢复内置模板</button>
        </div>
      </div>
    </section>

    <section v-if="current" class="detail-pane">
      <header class="detail-head">
        <div class="detail-title-row">
          <div class="detail-title-main">
            <h2>{{ current.title }}</h2>
            <div class="detail-meta">
              <span>{{ current.category_name || '未分类' }}</span>
              <span>·</span>
              <span>{{ editableVariables.length }} 个变量</span>
              <span>·</span>
              <span>v{{ current.current_version }}</span>
              <span>·</span>
              <span>{{ formatTime(current.last_used_at) }}使用</span>
              <span v-for="tag in current.tags" :key="tag" class="tag">{{ tag }}</span>
            </div>
          </div>
          <div class="detail-actions">
            <button class="icon-btn" @click="toggleFavorite">
              {{ current.is_favorite ? '★ 已收藏' : '☆ 收藏' }}
            </button>
            <button class="icon-btn" @click="duplicateCurrent">另存为</button>
            <button class="icon-btn" @click="openEdit">编辑</button>
            <button class="icon-btn danger" @click="confirmDelete = current">删除</button>
          </div>
        </div>

        <div class="tabs">
          <button class="tab" :class="{ active: tab === 'fill' }" @click="setTab('fill')">
            填写<span class="tab-n">{{ missingCount ? `${missingCount} 待填` : '完整' }}</span>
          </button>
          <button class="tab" :class="{ active: tab === 'preview' }" @click="setTab('preview')">
            预览
          </button>
          <button class="tab" :class="{ active: tab === 'history' }" @click="setTab('history')">
            历史<span class="tab-n">{{ versions.length || '' }}</span>
          </button>
        </div>
      </header>

      <div class="detail-body">
        <div v-if="hasErrors" class="banner error">
          <b>模板语法错误：</b>{{ renderErrors.join('；') }}
          <button class="link-btn" @click="openEdit">去修复</button>
        </div>

        <template v-if="tab === 'fill'">
          <div v-for="group in formGroups" :key="group.name" class="group">
            <div class="group-title">{{ group.name }}</div>
            <div class="form-grid">
              <div
                v-for="variable in group.items"
                :key="variable.key"
                class="field"
                :class="{
                  full: variable.type === 'textarea',
                  checkfield: variable.type === 'checkbox',
                  missing:
                    variable.type !== 'checkbox' &&
                    variable.required &&
                    !String(values[variable.key] ?? '').trim()
                }"
              >
                <label v-if="variable.type !== 'checkbox'">
                  {{ variable.label || variable.key }}
                  <em v-if="variable.required">*</em>
                  <span v-if="variable.help" class="field-help">{{ variable.help }}</span>
                </label>

                <textarea
                  v-if="variable.type === 'textarea'"
                  class="input textarea"
                  :value="formValue(variable)"
                  :placeholder="variable.placeholder"
                  @input="setValue(variable.key, ($event.target as HTMLTextAreaElement).value)"
                />
                <select
                  v-else-if="variable.type === 'select'"
                  class="input"
                  :value="formValue(variable)"
                  @change="setValue(variable.key, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">请选择</option>
                  <option v-for="option in variable.options || []" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
                <label v-else-if="variable.type === 'checkbox'" class="checkbox-field">
                  <input
                    type="checkbox"
                    :checked="!!values[variable.key]"
                    @change="setValue(variable.key, ($event.target as HTMLInputElement).checked)"
                  />
                  {{ variable.label || variable.key }}
                </label>
                <div v-else-if="variable.type === 'derived'" class="derived">
                  {{ derivedText(variable) || '填写后自动生成' }}
                </div>
                <input
                  v-else
                  class="input"
                  :type="variable.type === 'date' ? 'date' : variable.type === 'number' || variable.type === 'currency' ? 'number' : 'text'"
                  :step="variable.type === 'currency' ? '0.01' : undefined"
                  :value="formValue(variable)"
                  :placeholder="variable.placeholder"
                  @input="setValue(variable.key, ($event.target as HTMLInputElement).value)"
                />

                <div v-if="variable.type === 'date' && formValue(variable)" class="field-extra">
                  {{ datePreview(variable) }}
                </div>
              </div>
            </div>
          </div>
          <div v-if="!formGroups.length" class="empty-inline">
            该模板没有需要填写的变量，可直接预览复制。
          </div>
        </template>

        <template v-else-if="tab === 'preview'">
          <div class="preview-toolbar">
            <span>渲染结果</span>
            <span class="legend">
              <i class="swatch val"></i>已填值
              <i class="swatch miss"></i>待填写
            </span>
            <div class="spacer"></div>
            <button v-if="!tempEditing" class="ghost-btn" @click="startTempEdit">临时编辑</button>
            <button v-else class="ghost-btn" @click="resetTempEdit">恢复渲染</button>
          </div>
          <textarea
            v-if="tempEditing"
            v-model="tempText"
            class="temp-editor"
            spellcheck="false"
          />
          <pre v-else class="preview" v-html="previewMarkup"></pre>
        </template>

        <template v-else>
          <div class="history">
            <div class="history-hint">
              每次保存自动生成快照；内容无变化不重复记录；最多保留 50 条。
            </div>
            <div v-if="versionsLoading" class="empty-inline">正在加载…</div>
            <div
              v-for="version in versions"
              :key="version.id"
              class="version-row"
              :class="{ current: version.version === current.current_version }"
            >
              <div class="version-main">
                <b>v{{ version.version }}</b>
                <span v-if="version.version === current.current_version" class="tag">当前</span>
                <span class="version-date">{{ formatDateTime(version.created_at) }}</span>
                <span class="stars">
                  {{ '★'.repeat(version.rating || 0) }}{{ '☆'.repeat(5 - (version.rating || 0)) }}
                </span>
                <span class="version-note">{{ version.note || '' }}</span>
              </div>
              <div class="version-actions">
                <button class="ghost-btn" @click="rateVersion(version.id, 5)">标记好用</button>
                <button
                  class="ghost-btn"
                  :disabled="version.version === current.current_version"
                  @click="restoreVersion(version.id)"
                >
                  恢复
                </button>
              </div>
            </div>
            <div v-if="!versionsLoading && !versions.length" class="empty-inline">
              还没有版本记录。
            </div>
          </div>
        </template>
      </div>

      <footer class="detail-foot">
        <div class="stats">
          <span v-if="missingCount" class="warn">未填 <b>{{ missingCount }}</b> 项</span>
          <span v-else class="ok">已完整</span>
          <span class="sep">·</span><b>{{ stats.chars.toLocaleString() }}</b> 字
          <span class="sep">·</span>约 <b>{{ stats.tokens.toLocaleString() }}</b> tokens
        </div>
        <div class="foot-actions">
          <button class="ghost-btn" @click="setTab('preview')">预览</button>
          <button class="primary-btn" @click="copyPrompt">复制 <kbd>Ctrl+↵</kbd></button>
        </div>
      </footer>
    </section>

    <section v-else class="detail-empty">
      <p>选择左侧模板开始</p>
      <p class="hint">没有合适的？新建一个，或从片段库拼一个。</p>
    </section>

    <PromptEditorModal
      v-if="editorOpen"
      :template="editorTemplate"
      :categories="categories"
      :snippets="snippets"
      :default-category-id="activeCategoryId || undefined"
      @close="editorOpen = false"
      @saved="onEditorSaved"
    />
    <SnippetManagerModal
      v-if="snippetOpen"
      :snippets="snippets"
      @close="snippetOpen = false"
      @changed="onSnippetsChanged"
    />
    <ConfirmDialog
      v-if="confirmCategory"
      title="删除分类"
      :message="`确定删除分类「${confirmCategory.name}」？分类下的模板会移动到默认分类，不会删除模板。`"
      confirm-text="删除"
      danger
      @confirm="doRemoveCategory"
      @cancel="confirmCategory = null"
    />
    <ConfirmDialog
      v-if="confirmDelete"
      title="删除模板"
      :message="`确定删除「${confirmDelete.title}」？版本历史会一并删除，且不可恢复。`"
      confirm-text="删除"
      danger
      @confirm="deleteCurrent"
      @cancel="confirmDelete = null"
    />
    <transition name="toast">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.prompts-page {
  display: flex;
  gap: 14px;
  height: 100%;
  min-height: 0;
  padding: 14px 22px 20px;
  box-sizing: border-box;
}

.list-pane {
  flex: 0 0 278px;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  border-radius: 12px;
  overflow: hidden;
}

.list-tools {
  flex: 0 0 auto;
  padding: 12px 12px 10px;
  border-bottom: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.search-row {
  display: flex;
  gap: 6px;
}

.search {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.12));
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
  background: #fbfbfd;
  color: var(--text, #1a1b1c);
}

.search:focus {
  border-color: var(--accent, #e8a87c);
  background: #fff;
}

.list-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.new-btn {
  flex: 1;
  border: 1px solid var(--accent, #e8a87c);
  background: var(--accent-bg, rgba(232, 168, 124, 0.12));
  color: var(--accent-deep, #b06a3a);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 12.5px;
  font-family: inherit;
  font-weight: 600;
  cursor: pointer;
}

.new-btn:hover {
  background: var(--accent-bg, rgba(232, 168, 124, 0.2));
}

.fav-toggle {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-secondary, #6b7280);
  cursor: pointer;
}

.fav-toggle input {
  accent-color: var(--accent, #e8a87c);
}

.list-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
  color: var(--text-secondary, #9aa3b5);
}

.io-links {
  display: flex;
  gap: 6px;
}

.text-btn {
  border: none;
  background: transparent;
  color: var(--accent-deep, #b06a3a);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  padding: 0;
}

.text-btn:hover {
  text-decoration: underline;
}

.template-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 7px;
}

.tpl-row {
  width: 100%;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 9px;
  padding: 9px 10px;
  margin-bottom: 3px;
  cursor: pointer;
  font-family: inherit;
  color: var(--text, #1a1b1c);
}

.tpl-row:hover {
  background: #fafafb;
  border-color: var(--border, rgba(0, 0, 0, 0.06));
}

.tpl-row.active {
  background: var(--accent-bg, rgba(232, 168, 124, 0.14));
  border-color: var(--accent, #e8a87c);
}

.tpl-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  font-size: 13px;
}

.tpl-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.star {
  color: var(--accent, #e8a87c);
  font-size: 11px;
}

.tpl-desc {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-secondary, #6b7280);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tpl-meta {
  display: flex;
  gap: 8px;
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--text-secondary, #9aa3b5);
}

.tags {
  display: flex;
  gap: 4px;
  margin-top: 5px;
  flex-wrap: wrap;
}

.tag {
  display: inline-block;
  font-size: 10px;
  color: var(--text-secondary, #6b7280);
  background: var(--head-bg, #f1f2f6);
  border-radius: 4px;
  padding: 1px 5px;
}

.detail-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  border-radius: 12px;
  overflow: hidden;
}

.detail-head {
  flex: 0 0 auto;
  padding: 14px 18px 0;
  border-bottom: 1px solid var(--border, rgba(0, 0, 0, 0.08));
}

.detail-title-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.detail-title-main {
  min-width: 0;
  flex: 1;
}

.detail-title-main h2 {
  font-size: 16px;
  font-weight: 650;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 5px;
  font-size: 11px;
  color: var(--text-secondary, #6b7280);
}

.detail-actions {
  flex: 0 0 auto;
  display: flex;
  gap: 5px;
}

.icon-btn {
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  background: #fff;
  color: var(--text-secondary, #6b7280);
  border-radius: 7px;
  padding: 5px 8px;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
}

.icon-btn:hover {
  border-color: var(--accent, #e8a87c);
  color: var(--accent-deep, #b06a3a);
}

.icon-btn.danger:hover {
  border-color: var(--red, #ea6668);
  color: var(--red, #b02a2a);
  background: var(--red-bg, rgba(234, 102, 104, 0.08));
}

.tabs {
  display: flex;
  gap: 18px;
  margin-top: 12px;
}

.tab {
  border: none;
  background: transparent;
  padding: 7px 0 9px;
  font-family: inherit;
  font-size: 12.5px;
  color: var(--text-secondary, #6b7280);
  cursor: pointer;
  position: relative;
}

.tab:hover {
  color: var(--text, #1a1b1c);
}

.tab.active {
  color: var(--accent-deep, #b06a3a);
  font-weight: 650;
}

.tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent, #e8a87c);
}

.tab-n {
  font-size: 10px;
  color: var(--text-secondary, #9aa3b5);
  margin-left: 3px;
}

.detail-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 20px;
}

.group {
  margin-bottom: 14px;
}

.group-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--text-secondary, #9aa3b5);
  letter-spacing: 1px;
  margin: 4px 0 8px;
}

.group-title::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border, rgba(0, 0, 0, 0.08));
}

.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 14px;
}

.field {
  min-width: 0;
}

.field.full {
  grid-column: 1 / -1;
}

.field.checkfield {
  padding-top: 18px;
}

.field label {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-secondary, #6b7280);
  margin-bottom: 4px;
}

.field label em {
  color: var(--red, #ea6668);
  font-style: normal;
}

.field-help {
  font-size: 10px;
  color: var(--text-secondary, #9aa3b5);
}

.input {
  width: 100%;
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  border-radius: 8px;
  padding: 7px 9px;
  font-size: 12.5px;
  font-family: inherit;
  background: #fff;
  color: var(--text, #1a1b1c);
  outline: none;
  box-sizing: border-box;
}

.input:focus {
  border-color: var(--accent, #e8a87c);
  box-shadow: 0 0 0 3px var(--accent-bg, rgba(232, 168, 124, 0.14));
}

.textarea {
  min-height: 64px;
  resize: vertical;
  line-height: 1.5;
}

.field.missing .input,
.field.missing .textarea {
  border-color: var(--red, #ea6668);
  background: #fffafa;
}

.checkbox-field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text, #1a1b1c);
  cursor: pointer;
  padding-top: 4px;
}

.checkbox-field input {
  accent-color: var(--accent, #e8a87c);
  width: 15px;
  height: 15px;
}

.derived {
  min-height: 34px;
  display: flex;
  align-items: center;
  padding: 0 10px;
  border: 1px dashed var(--border-strong, rgba(0, 0, 0, 0.14));
  border-radius: 8px;
  color: var(--accent-deep, #b06a3a);
  background: var(--accent-bg, rgba(232, 168, 124, 0.06));
  font-size: 12.5px;
  box-sizing: border-box;
}

.field-extra {
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--accent-deep, #b06a3a);
}

.banner {
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.5;
  margin-bottom: 12px;
}

.banner.error {
  background: var(--red-bg, rgba(234, 102, 104, 0.08));
  border: 1px solid rgba(234, 102, 104, 0.3);
  color: var(--red, #b02a2a);
}

.link-btn {
  border: none;
  background: transparent;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  margin-left: 6px;
}

.preview-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-secondary, #6b7280);
  margin-bottom: 8px;
}

.preview-toolbar .spacer {
  flex: 1;
}

.legend {
  display: flex;
  align-items: center;
  gap: 6px;
}

.swatch {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  display: inline-block;
  margin-left: 6px;
}

.swatch.val {
  background: var(--accent-bg, rgba(232, 168, 124, 0.3));
  border: 1px solid rgba(232, 168, 124, 0.6);
}

.swatch.miss {
  background: rgba(234, 102, 104, 0.16);
  border: 1px dashed rgba(234, 102, 104, 0.6);
}

.preview {
  white-space: pre-wrap;
  word-break: break-word;
  font-family: 'Cascadia Code', Consolas, 'Microsoft YaHei', monospace;
  font-size: 12px;
  line-height: 1.7;
  background: #fbfbfd;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  border-radius: 9px;
  padding: 14px 16px;
  margin: 0;
  min-height: 300px;
}

.preview :deep(mark) {
  background: var(--accent-bg, rgba(232, 168, 124, 0.24));
  color: var(--accent-deep, #7a4313);
  border-radius: 3px;
  padding: 0 2px;
}

.preview :deep(.prompt-miss) {
  background: rgba(234, 102, 104, 0.12);
  color: var(--red, #b02a2a);
  border-bottom: 1px dashed rgba(234, 102, 104, 0.65);
  border-radius: 3px;
  padding: 0 2px;
}

.temp-editor {
  width: 100%;
  min-height: 380px;
  resize: vertical;
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  border-radius: 9px;
  padding: 14px 16px;
  font-family: 'Cascadia Code', Consolas, 'Microsoft YaHei', monospace;
  font-size: 12px;
  line-height: 1.7;
  background: #fbfbfd;
  color: var(--text, #1a1b1c);
  outline: none;
  box-sizing: border-box;
}

.temp-editor:focus {
  border-color: var(--accent, #e8a87c);
  background: #fff;
}

.history-hint {
  font-size: 11px;
  color: var(--text-secondary, #9aa3b5);
  margin-bottom: 10px;
}

.version-row {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  border-radius: 9px;
  padding: 10px 12px;
  margin-bottom: 7px;
}

.version-row.current {
  border-color: var(--accent, #e8a87c);
  background: var(--accent-bg, rgba(232, 168, 124, 0.06));
}

.version-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
}

.version-date,
.version-note {
  color: var(--text-secondary, #6b7280);
}

.version-note {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}

.stars {
  color: var(--accent, #e8a87c);
  letter-spacing: 1px;
  font-size: 10px;
}

.version-actions {
  flex: 0 0 auto;
  display: flex;
  gap: 5px;
}

.detail-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 18px;
  border-top: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  background: #fff;
}

.stats {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-secondary, #6b7280);
}

.stats b {
  color: var(--text, #1a1b1c);
}

.stats .warn {
  color: var(--accent-deep, #b26b2a);
}

.stats .ok {
  color: #3f7d1c;
}

.stats .sep {
  color: var(--border-strong, #dfe2e9);
}

.foot-actions {
  margin-left: auto;
  display: flex;
  gap: 7px;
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
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
}

.primary-btn:hover {
  filter: brightness(0.97);
}

.primary-btn kbd {
  font-size: 9.5px;
  opacity: 0.85;
  margin-left: 4px;
  border: 1px solid rgba(255, 255, 255, 0.5);
  border-radius: 3px;
  padding: 0 3px;
}

.detail-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-secondary, #9aa3b5);
  font-size: 13px;
  background: #fff;
  border: 1px dashed var(--border-strong, rgba(0, 0, 0, 0.12));
  border-radius: 12px;
}

.detail-empty .hint,
.empty .hint {
  font-size: 11.5px;
  color: var(--text-secondary, #9aa3b5);
}

.empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--text-secondary, #6b7280);
  font-size: 12px;
  line-height: 1.8;
}

.empty-inline {
  padding: 18px 4px;
  text-align: center;
  color: var(--text-secondary, #9aa3b5);
  font-size: 12px;
}

.toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  background: #20242f;
  color: #fff;
  border-radius: 8px;
  padding: 9px 14px;
  font-size: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
  z-index: 400;
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.16s;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
}
</style>
