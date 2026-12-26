<script setup lang="ts">
/**
 * 条款片段库管理（全屏弹层）
 *
 * 片段是可复用的二级模板，用 {{> key}} 引入；改一处，所有引用模板生效。
 */
import { ref } from 'vue'
import type { PromptSnippet } from '../../../../shared/prompts/types'

const props = defineProps<{
  snippets: PromptSnippet[]
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'changed'): void
}>()

interface Draft {
  id: number | null
  key: string
  title: string
  category: string
  content: string
}

const draft = ref<Draft>({
  id: null,
  key: '',
  title: '',
  category: '合同条款',
  content: ''
})
const selectedId = ref<number | null>(null)
const isNew = ref(true)
const saving = ref(false)
const errorMessage = ref('')
const refCount = ref(0)

function selectSnippet(snippet: PromptSnippet): void {
  selectedId.value = snippet.id
  isNew.value = false
  errorMessage.value = ''
  draft.value = {
    id: snippet.id,
    key: snippet.key,
    title: snippet.title,
    category: snippet.category ?? '',
    content: snippet.content
  }
  void window.promptApi.snippetRefs(snippet.key).then((count) => {
    refCount.value = count
  })
}

function newSnippet(): void {
  selectedId.value = null
  isNew.value = true
  errorMessage.value = ''
  refCount.value = 0
  draft.value = {
    id: null,
    key: '',
    title: '',
    category: '合同条款',
    content: ''
  }
}

async function save(): Promise<void> {
  errorMessage.value = ''
  if (!draft.value.key.trim()) {
    errorMessage.value = '片段 key 不能为空'
    return
  }
  if (!draft.value.title.trim()) {
    errorMessage.value = '片段名称不能为空'
    return
  }
  if (!draft.value.content.trim()) {
    errorMessage.value = '片段内容不能为空'
    return
  }
  saving.value = true
  try {
    const result = await window.promptApi.saveSnippet({
      id: draft.value.id ?? undefined,
      key: draft.value.key.trim(),
      title: draft.value.title.trim(),
      category: draft.value.category.trim() || null,
      content: draft.value.content
    })
    if (!result.ok || !result.data) {
      errorMessage.value = result.error ?? '保存失败'
      return
    }
    selectedId.value = result.data.id
    isNew.value = false
    draft.value = {
      id: result.data.id,
      key: result.data.key,
      title: result.data.title,
      category: result.data.category ?? '',
      content: result.data.content
    }
    emit('changed')
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function remove(): Promise<void> {
  if (!draft.value.id) return
  const ok = window.confirm(
    refCount.value > 0
      ? `该片段被 ${refCount.value} 个模板引用。删除前请先移除引用，确定尝试删除？`
      : `确定删除片段「${draft.value.title}」？`
  )
  if (!ok) return
  const result = await window.promptApi.deleteSnippet(draft.value.id)
  if (!result.ok) {
    errorMessage.value = result.error ?? '删除失败'
    return
  }
  newSnippet()
  emit('changed')
}

function onOverlayClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) emit('close')
}
</script>

<template>
  <div class="snippet-overlay" @click.self="onOverlayClick">
    <div class="snippet-modal">
      <header class="snippet-head">
        <div>
          <h3>条款片段库</h3>
          <p>用 <code v-pre>{{&gt; key}}</code> 引入；改一处，所有引用它的模板立即生效。</p>
        </div>
        <div class="head-actions">
          <button class="ghost-btn" @click="emit('close')">关闭</button>
        </div>
      </header>

      <div class="snippet-body">
        <aside class="snippet-list">
          <button class="new-snippet" @click="newSnippet">＋ 新建片段</button>
          <button
            v-for="snippet in snippets"
            :key="snippet.id"
            class="snippet-item"
            :class="{ active: selectedId === snippet.id }"
            @click="selectSnippet(snippet)"
          >
            <span class="snippet-title">{{ snippet.title }}</span>
            <code>{{ snippet.key }}</code>
            <span v-if="snippet.builtin_key" class="builtin">内置</span>
          </button>
          <div v-if="!snippets.length" class="snippet-empty">还没有片段。</div>
        </aside>

        <section class="snippet-form">
          <div class="form-row">
            <label>
              名称
              <input v-model="draft.title" class="field-input" placeholder="例如：违约责任" />
            </label>
            <label>
              key
              <input v-model="draft.key" class="field-input mono" placeholder="clause_breach" />
            </label>
          </div>
          <div class="form-row">
            <label>
              分类
              <input v-model="draft.category" class="field-input" placeholder="合同条款" />
            </label>
            <div class="refs">
              <span v-if="isNew">新片段</span>
              <span v-else>被 {{ refCount }} 个模板引用</span>
            </div>
          </div>

          <label class="content-label">
            片段内容（可含 <code v-pre>{{变量}}</code>）
            <textarea
              v-model="draft.content"
              class="content-area"
              spellcheck="false"
              placeholder="写给 AI 的条款起草要求，例如：违约责任：分别约定逾期付款、逾期交付……"
            />
          </label>

          <p v-if="errorMessage" class="form-error">{{ errorMessage }}</p>

          <div class="form-foot">
            <button
              v-if="!isNew"
              class="danger-btn"
              :disabled="refCount > 0"
              :title="refCount > 0 ? '被模板引用时不能删除' : '删除片段'"
              @click="remove"
            >
              删除
            </button>
            <div class="spacer"></div>
            <button class="ghost-btn" @click="emit('close')">关闭</button>
            <button class="primary-btn" :disabled="saving" @click="save">
              {{ saving ? '保存中…' : '保存片段' }}
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.snippet-overlay {
  position: fixed;
  inset: 0;
  background: rgba(20, 22, 24, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 330;
}

.snippet-modal {
  width: min(920px, 92vw);
  height: min(620px, 86vh);
  background: var(--card, #fff);
  border-radius: 14px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.28);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text, #1a1b1c);
}

.snippet-head {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border, rgba(0, 0, 0, 0.08));
}

.snippet-head h3 {
  margin: 0;
  font-size: 15px;
}

.snippet-head p {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--text-secondary, #6b7280);
}

.snippet-head code,
.snippet-item code {
  background: #f1f2f6;
  border-radius: 3px;
  padding: 0 3px;
  font-size: 10.5px;
}

.head-actions {
  margin-left: auto;
}

.snippet-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.snippet-list {
  flex: 0 0 240px;
  border-right: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  background: #fbfbfd;
  padding: 8px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.new-snippet {
  border: 1px dashed var(--border-strong, rgba(0, 0, 0, 0.18));
  background: #fff;
  color: var(--text-secondary, #6b7280);
  border-radius: 7px;
  padding: 7px;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  margin-bottom: 4px;
}

.new-snippet:hover {
  border-color: var(--accent, #e8a87c);
  color: var(--accent-deep, #b06a3a);
}

.snippet-item {
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 7px;
  padding: 7px 8px;
  font-family: inherit;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  color: var(--text, #1a1b1c);
}

.snippet-item:hover {
  background: #fff;
  border-color: var(--border, rgba(0, 0, 0, 0.08));
}

.snippet-item.active {
  background: var(--accent-bg, rgba(232, 168, 124, 0.14));
  border-color: var(--accent, #e8a87c);
}

.snippet-title {
  font-size: 12px;
  font-weight: 600;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.builtin {
  font-size: 9px;
  color: var(--text-secondary, #9aa3b5);
  border: 1px solid var(--border, rgba(0, 0, 0, 0.08));
  border-radius: 3px;
  padding: 0 3px;
}

.snippet-empty {
  padding: 18px 8px;
  text-align: center;
  color: var(--text-secondary, #9aa3b5);
  font-size: 11.5px;
}

.snippet-form {
  flex: 1;
  min-width: 0;
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow-y: auto;
}

.form-row {
  display: flex;
  gap: 10px;
}

.form-row label {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary, #6b7280);
}

.field-input {
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  border-radius: 7px;
  padding: 7px 8px;
  font-size: 12px;
  font-family: inherit;
  color: var(--text, #1a1b1c);
  outline: none;
  background: #fff;
}

.field-input:focus {
  border-color: var(--accent, #e8a87c);
}

.mono {
  font-family: 'Cascadia Code', Consolas, monospace;
}

.refs {
  flex: 0 0 auto;
  align-self: flex-end;
  font-size: 10.5px;
  color: var(--text-secondary, #9aa3b5);
  padding-bottom: 8px;
}

.content-label {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary, #6b7280);
}

.content-area {
  flex: 1;
  min-height: 160px;
  resize: vertical;
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  border-radius: 8px;
  padding: 10px 12px;
  font-family: 'Cascadia Code', Consolas, 'Microsoft YaHei', monospace;
  font-size: 12px;
  line-height: 1.7;
  background: #fbfbfd;
  color: var(--text, #1a1b1c);
  outline: none;
  box-sizing: border-box;
}

.content-area:focus {
  border-color: var(--accent, #e8a87c);
  background: #fff;
}

.form-error {
  margin: 0;
  font-size: 11.5px;
  color: var(--red, #b02a2a);
}

.form-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 4px;
}

.spacer {
  flex: 1;
}

.ghost-btn,
.danger-btn {
  border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.14));
  background: #fff;
  color: var(--text, #1a1b1c);
  border-radius: 7px;
  padding: 6px 12px;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
}

.ghost-btn:hover {
  border-color: var(--accent, #e8a87c);
  color: var(--accent-deep, #b06a3a);
}

.danger-btn {
  color: var(--red, #b02a2a);
  border-color: rgba(234, 102, 104, 0.4);
}

.danger-btn:hover:not(:disabled) {
  background: var(--red-bg, rgba(234, 102, 104, 0.1));
}

.danger-btn:disabled {
  opacity: 0.4;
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

.primary-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
