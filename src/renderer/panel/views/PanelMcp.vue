<script setup lang="ts">
/**
 * AI 接入（MCP）
 *
 * 本地 Streamable HTTP MCP 服务：给豆包 / Dify 等 AI 提供任务读写与密码本「只复制」能力。
 * 页面负责：开关 / 端口 / 客户端 Token 与权限 / 调用审计。
 */
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import {
  MCP_SCOPES,
  MCP_SCOPE_LABELS,
  toggleMcpScope,
  type McpClientInfo,
  type McpScope,
  type McpState
} from '../../../shared/mcp'

const state = ref<McpState | null>(null)
const busy = ref(false)
const loading = ref(true)
const portInput = ref(8765)
const portInitialized = ref(false)
const newName = ref('')
const newScopes = ref<McpScope[]>(['tasks:read', 'tasks:write'])
const revealed = ref<{ clientId: string; clientName: string; token: string } | null>(null)
const confirming = ref<string | null>(null)
const toast = ref('')
let toastTimer: number | undefined
let confirmTimer: number | undefined
let refreshTimer: number | undefined

const clients = computed(() => state.value?.clients ?? [])
const audit = computed(() => state.value?.audit ?? [])
const url = computed(() => state.value?.url ?? '')

const toolGroups = [
  {
    name: '任务读取',
    scope: 'tasks:read',
    tools: 'task_list · task_get · task_statuses_list'
  },
  {
    name: '任务读写',
    scope: 'tasks:write',
    tools: 'task_create · task_update · task_set_status · task_add_log · task_delete'
  },
  {
    name: '启动中心',
    scope: 'launcher:read',
    tools:
      'launcher_groups_list · launcher_list · launcher_get · launcher_group_create / rename / delete · launcher_create / update / delete / run'
  },
  {
    name: '模板库',
    scope: 'prompts:read',
    tools:
      'prompt_categories_list · prompt_list · prompt_get · prompt_render · prompt_versions_list · prompt_snippets_list · prompt_create / update / delete / duplicate · prompt_version_restore · prompt_snippet_save / delete'
  },
  {
    name: '密码本搜索',
    scope: 'vault:search',
    tools: 'vault_search（只返回名称、分类、账号、网址等元信息）'
  },
  {
    name: '密码本复制',
    scope: 'vault:copy',
    tools: 'vault_copy（复制密码 / 账号到剪贴板，30 秒自动清空，不返回明文）'
  },
  {
    name: 'API 配置',
    scope: 'api:read',
    tools:
      'api_status · api_connectors_list · api_connector_create / update / delete（token、Header 值、请求体内容不回显）'
  }
] as const

function showToast(msg: string): void {
  toast.value = msg
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = ''
  }, 2200)
}

async function refresh(silent = false): Promise<void> {
  if (document.visibilityState === 'hidden') return
  try {
    const s = await window.panelApi.mcpState()
    state.value = s
    if (!portInitialized.value) {
      portInput.value = s.port
      portInitialized.value = true
    }
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : String(e))
  } finally {
    if (!silent) loading.value = false
  }
}

function setState(s: McpState | undefined): void {
  if (s) state.value = s
}

async function toggleEnabled(): Promise<void> {
  if (!state.value || busy.value) return
  busy.value = true
  try {
    const r = await window.panelApi.mcpSetEnabled(!state.value.enabled)
    setState(r.state)
    if (r.ok) {
      showToast(state.value?.enabled ? 'MCP 服务已启用' : 'MCP 服务已停用')
    } else {
      showToast(r.error ?? 'MCP 服务启动失败')
    }
  } finally {
    busy.value = false
  }
}

async function savePort(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const r = await window.panelApi.mcpSetPort(Number(portInput.value))
    setState(r.state)
    if (r.ok) showToast('端口已保存')
    else showToast(r.error ?? '端口保存失败')
  } finally {
    busy.value = false
  }
}

async function copyText(text: string, okMsg: string): Promise<void> {
  try {
    const ok = await window.panelApi.mcpCopyText(text)
    showToast(ok ? okMsg : '复制失败')
  } catch {
    showToast('复制失败')
  }
}

function toggleNewScope(s: McpScope): void {
  newScopes.value = toggleMcpScope(newScopes.value, s)
}

async function createClient(): Promise<void> {
  const name = newName.value.trim()
  if (!name) {
    showToast('请填写客户端名称')
    return
  }
  if (newScopes.value.length === 0) {
    showToast('至少授予一项权限')
    return
  }
  if (busy.value) return
  busy.value = true
  try {
    const r = await window.panelApi.mcpCreateClient(name, [...newScopes.value])
    setState(r.state)
    if (r.ok && r.client && r.token) {
      revealed.value = { clientId: r.client.id, clientName: r.client.name, token: r.token }
      newName.value = ''
      newScopes.value = ['tasks:read', 'tasks:write']
      showToast('已创建客户端，请立即复制 Token')
    } else {
      showToast(r.error ?? '创建失败')
    }
  } finally {
    busy.value = false
  }
}

async function toggleClientScope(c: McpClientInfo, s: McpScope): Promise<void> {
  const next = toggleMcpScope(c.scopes, s)
  if (next.length === 0) {
    showToast('至少保留一项权限')
    return
  }
  const r = await window.panelApi.mcpUpdateScopes(c.id, next)
  setState(r.state)
  if (!r.ok) showToast(r.error ?? '权限更新失败')
}

function armConfirm(key: string): boolean {
  if (confirming.value === key) {
    confirming.value = null
    if (confirmTimer) window.clearTimeout(confirmTimer)
    return true
  }
  confirming.value = key
  if (confirmTimer) window.clearTimeout(confirmTimer)
  confirmTimer = window.setTimeout(() => {
    confirming.value = null
  }, 3000)
  return false
}

async function rotateToken(c: McpClientInfo): Promise<void> {
  if (!armConfirm(`rotate:${c.id}`)) return
  try {
    const r = await window.panelApi.mcpRotateToken(c.id)
    setState(r.state)
    if (r.ok && r.token) {
      revealed.value = { clientId: c.id, clientName: c.name, token: r.token }
      showToast('Token 已重置，旧 Token 立即失效')
    } else {
      showToast(r.error ?? '重置失败')
    }
  } catch {
    showToast('重置失败')
  }
}

async function deleteClient(c: McpClientInfo): Promise<void> {
  if (!armConfirm(`delete:${c.id}`)) return
  try {
    const r = await window.panelApi.mcpDeleteClient(c.id)
    setState(r.state)
    if (revealed.value?.clientId === c.id) revealed.value = null
    showToast(r.ok ? '客户端已删除' : '删除失败')
  } catch {
    showToast('删除失败')
  }
}

async function clearAudit(): Promise<void> {
  if (!armConfirm('clear-audit')) return
  const r = await window.panelApi.mcpClearAudit()
  setState(r.state)
  showToast('审计记录已清空')
}

function configJson(token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        lingx: {
          type: 'streamable-http',
          url: url.value,
          headers: { Authorization: `Bearer ${token}` }
        }
      }
    },
    null,
    2
  )
}

function fmtTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

onMounted(async () => {
  await refresh()
  refreshTimer = window.setInterval(() => {
    void refresh(true)
  }, 2500)
})

onBeforeUnmount(() => {
  if (refreshTimer) window.clearInterval(refreshTimer)
  if (toastTimer) window.clearTimeout(toastTimer)
  if (confirmTimer) window.clearTimeout(confirmTimer)
})

onDeactivated(() => {
  // 页面用 KeepAlive 缓存：离开页面时不再保留已显示过的 Token
  revealed.value = null
  confirming.value = null
})
</script>

<template>
  <div class="mcp-page">
    <div v-if="loading || !state" class="empty">正在加载…</div>

    <template v-else>
      <div class="intro-card" :class="{ on: state.running, err: state.enabled && state.error }">
        <div class="intro-head">
          <div>
            <div class="intro-title">
              <span class="dot" :class="{ on: state.running, err: state.error && state.enabled }"></span>
              MCP 服务{{ state.running ? '运行中' : state.enabled ? '未启动' : '未启用' }}
            </div>
            <div class="intro-sub">
              让支持 MCP 的 AI 读取项目进度、更新任务、管理启动项、使用模板库与 API 连接器；密码本只允许复制到剪贴板。
            </div>
          </div>
          <button class="toggle-btn" :class="{ off: state.enabled, on: !state.enabled }" :disabled="busy" @click="toggleEnabled">
            {{ state.enabled ? '停用 MCP 服务' : '启用 MCP 服务' }}
          </button>
        </div>

        <div v-if="state.error" class="alert error">{{ state.error }}</div>

        <div class="endpoint-row">
          <span class="label">MCP 地址</span>
          <code class="url">{{ state.url }}</code>
          <button class="mini-btn" @click="copyText(state.url, '已复制 MCP 地址')">复制地址</button>
          <span class="hint">仅监听 127.0.0.1；云端 Dify / 豆包请用 HTTPS 隧道转到这个地址</span>
        </div>
        <div class="endpoint-row">
          <span class="label">传输类型</span>
          <span class="value">Streamable HTTP · 鉴权 Header：<code>Authorization: Bearer &lt;Token&gt;</code></span>
          <span class="port-edit">
            端口
            <input v-model.number="portInput" class="port-input" type="number" min="1024" max="65535" :disabled="busy" />
            <button class="mini-btn" :disabled="busy" @click="savePort">保存端口</button>
          </span>
        </div>
      </div>

      <div class="group">
        <div class="group-head">
          <div>
            <div class="group-title">客户端与权限</div>
            <div class="group-sub">每个 AI 用独立 Token；权限随时可改，停用或删除客户端立即失效。</div>
          </div>
          <button class="mini-btn" @click="refresh()">刷新</button>
        </div>

        <!-- 只显示一次 Token -->
        <div v-if="revealed" class="token-box">
          <div class="token-head">
            <span>「{{ revealed.clientName }}」的 Token（只显示这一次，请立即复制保存）</span>
            <button class="mini-btn" @click="revealed = null">关闭</button>
          </div>
          <code class="token">{{ revealed.token }}</code>
          <div class="token-actions">
            <button class="btn primary" @click="copyText(revealed.token, '已复制 Token（未写入剪贴板历史）')">复制 Token</button>
            <button class="btn" @click="copyText(configJson(revealed.token), '已复制客户端配置 JSON')">复制配置 JSON</button>
            <span class="hint">过一会忘了也没关系：可在客户端上重置 Token。</span>
          </div>
        </div>

        <div class="add-card">
          <div class="add-title">新建客户端</div>
          <div class="add-row">
            <input v-model="newName" class="name-input" maxlength="60" placeholder="名称，如：豆包电脑版 / Dify 项目助理" @keydown.enter.prevent="createClient" />
            <button class="btn primary" :disabled="busy" @click="createClient">新建并生成 Token</button>
          </div>
          <div class="scope-row">
            <label v-for="s in MCP_SCOPES" :key="s" class="scope-chip" :class="{ on: newScopes.includes(s) }">
              <input type="checkbox" :checked="newScopes.includes(s)" @change="toggleNewScope(s)" />
              <span>{{ MCP_SCOPE_LABELS[s] }}</span>
            </label>
          </div>
          <div class="scope-hint">写权限自动包含对应的读权限（任务 / 启动中心 / 模板库 / API）；复制密码自动包含搜索密码本。建议只授予 AI 需要的权限。</div>
        </div>

        <div v-if="clients.length === 0" class="empty small">还没有客户端。新建一个并勾选所需权限。</div>
        <div v-else class="client-list">
          <div v-for="c in clients" :key="c.id" class="client-card">
            <div class="client-top">
              <div class="client-name">{{ c.name }}</div>
              <div class="client-meta">
                创建 {{ fmtTime(c.createdAt) }} · {{ c.lastUsedAt ? `最近使用 ${fmtTime(c.lastUsedAt)}` : '尚未使用' }}
              </div>
              <div class="client-actions">
                <button class="mini-btn danger" @click="rotateToken(c)">
                  {{ confirming === `rotate:${c.id}` ? '再点一次确认重置' : '重置 Token' }}
                </button>
                <button class="mini-btn danger" @click="deleteClient(c)">
                  {{ confirming === `delete:${c.id}` ? '再点一次确认删除' : '删除' }}
                </button>
              </div>
            </div>
            <div class="scope-row client-scopes">
              <label v-for="s in MCP_SCOPES" :key="s" class="scope-chip" :class="{ on: c.scopes.includes(s) }">
                <input type="checkbox" :checked="c.scopes.includes(s)" @change="toggleClientScope(c, s)" />
                <span>{{ MCP_SCOPE_LABELS[s] }}</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div class="group">
        <div class="group-title">给 AI 的工具</div>
        <div class="tool-grid">
          <div v-for="g in toolGroups" :key="g.scope" class="tool-card">
            <div class="tool-name">{{ g.name }}</div>
            <div class="tool-desc">{{ g.tools }}</div>
          </div>
        </div>
        <div class="rules">
          <p>· 修改任务：先用 <code>task_get</code> 拿到 <code>rev</code>，<code>task_update</code> / <code>task_set_status</code> 都带 <code>expected_rev</code>；冲突会返回最新任务，不会静默覆盖。</p>
          <p>· 写操作建议带 <code>request_id</code>（幂等键），网络重试不会重复建任务 / 重复写进度。<code>task_add_log</code> 追加进度不需要 rev，可并发。</p>
          <p>· 密码本：先在控制板里解锁；<code>vault_search</code> 只返回元信息；<code>vault_copy</code> 只把密码 / 账号放进系统剪贴板（30 秒自动清空），模型拿不到明文。</p>
          <p>· 启动中心：<code>launcher_run</code> 会真实启动本地程序，等同双击（管理员启动会触发 UAC）；<code>launcher_create</code> 的文件路径必须是本机已存在的 .exe / .bat / .cmd。</p>
          <p>· 模板库：<code>prompt_render</code> 只渲染文本，不写剪贴板；写入模板 / 片段 / 版本恢复使用 <code>prompts:write</code>。API 连接器的 token 与请求头只写不读。</p>
        </div>
      </div>

      <div class="group">
        <div class="group-head">
          <div>
            <div class="group-title">最近调用</div>
            <div class="group-sub">最多保留 500 条；只记动作摘要，不记密码或剪贴板内容。</div>
          </div>
          <button class="mini-btn danger" @click="clearAudit">
            {{ confirming === 'clear-audit' ? '再点一次确认清空' : '清空记录' }}
          </button>
        </div>
        <div v-if="audit.length === 0" class="empty small">暂无调用记录</div>
        <div v-else class="audit-list">
          <div v-for="a in audit" :key="a.id" class="audit-row">
            <span class="audit-time">{{ fmtTime(a.createdAt) }}</span>
            <span class="audit-client">{{ a.clientName }}</span>
            <code class="audit-tool">{{ a.tool }}</code>
            <span class="audit-ok" :class="{ bad: !a.ok }">{{ a.ok ? '成功' : '失败' }}</span>
            <span class="audit-summary" :title="a.summary">{{ a.summary }}</span>
          </div>
        </div>
      </div>
    </template>

    <transition name="toast">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.mcp-page {
  height: 100%;
  overflow-y: auto;
  padding: 18px 22px 40px;
  font-size: 13px;
  color: #1f2430;
}

.empty {
  text-align: center;
  color: #8a94a6;
  padding: 34px 10px;
}
.empty.small {
  padding: 16px 10px;
  font-size: 12.5px;
}

.intro-card,
.group {
  background: #fff;
  border: 1px solid #e7e9ef;
  border-radius: 12px;
  padding: 16px 18px;
  margin-bottom: 14px;
}
.intro-card {
  border-left: 4px solid #c7cbd5;
}
.intro-card.on {
  border-left-color: #52c41a;
}
.intro-card.err {
  border-left-color: #ea6668;
}
.intro-head {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: flex-start;
}
.intro-title {
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #b8bfcc;
  display: inline-block;
}
.dot.on {
  background: #52c41a;
}
.dot.err {
  background: #ea6668;
}
.intro-sub,
.group-sub {
  color: #7b8494;
  font-size: 12px;
  margin-top: 6px;
  line-height: 1.6;
}
.toggle-btn {
  border: none;
  border-radius: 8px;
  padding: 8px 16px;
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.toggle-btn.on {
  background: #20242f;
  color: #fff;
}
.toggle-btn.off {
  background: #eef0f4;
  color: #4b5563;
  border: 1px solid #d5d9e2;
}
.toggle-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.alert.error {
  margin-top: 10px;
  background: #fff1f0;
  border: 1px solid #ffa39e;
  color: #b02a2a;
  border-radius: 8px;
  padding: 8px 12px;
}
.endpoint-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 11px;
  flex-wrap: wrap;
}
.endpoint-row .label {
  color: #7b8494;
  font-size: 12px;
  width: 62px;
  flex: 0 0 62px;
}
.endpoint-row .value {
  color: #3d4655;
  font-size: 12.5px;
}
.url,
code {
  font-family: Consolas, 'Cascadia Code', monospace;
}
.url {
  background: #f4f5f8;
  border: 1px solid #e3e6ed;
  border-radius: 6px;
  padding: 5px 9px;
  font-size: 12.5px;
}
.hint {
  color: #8c95a6;
  font-size: 11.5px;
}
.port-edit {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: #7b8494;
}
.port-input {
  width: 76px;
  border: 1px solid #dfe2e9;
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 12px;
  font-family: inherit;
}
.group-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
  margin-bottom: 8px;
}
.group-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 4px;
}
.mini-btn {
  border: 1px solid #d8dce5;
  background: #fff;
  color: #3d4655;
  border-radius: 6px;
  padding: 4px 10px;
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.mini-btn:hover {
  background: #f5f7fa;
}
.mini-btn.danger {
  color: #b02a2a;
  border-color: #f0b8b8;
}
.mini-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.btn {
  border: 1px solid #d8dce5;
  background: #fff;
  color: #3d4655;
  border-radius: 7px;
  padding: 7px 14px;
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.btn.primary {
  background: #ff9a3c;
  border-color: #ff9a3c;
  color: #fff;
  font-weight: 600;
}
.btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.add-card {
  border: 1px dashed #d8dce5;
  border-radius: 10px;
  padding: 12px 14px;
  background: #fafbfd;
  margin-bottom: 12px;
}
.add-title {
  font-weight: 600;
  font-size: 12.5px;
  margin-bottom: 8px;
}
.add-row {
  display: flex;
  gap: 8px;
}
.name-input {
  flex: 1;
  min-width: 0;
  border: 1px solid #dfe2e9;
  border-radius: 7px;
  padding: 7px 10px;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  background: #fff;
}
.name-input:focus {
  border-color: #ff9a3c;
}
.scope-row {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 9px;
}
.scope-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #e0e4eb;
  border-radius: 999px;
  padding: 3px 10px 3px 7px;
  font-size: 11.5px;
  color: #8a94a6;
  background: #fff;
  cursor: pointer;
  user-select: none;
}
.scope-chip.on {
  color: #1a5c7a;
  border-color: #a9d7ee;
  background: #edf8fd;
}
.scope-chip input {
  accent-color: #ff9a3c;
}
.scope-hint {
  color: #8a94a6;
  font-size: 11.5px;
  margin-top: 7px;
}
.client-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.client-card {
  border: 1px solid #e7e9ef;
  border-radius: 10px;
  padding: 10px 12px;
  background: #fff;
}
.client-top {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.client-name {
  font-weight: 600;
  font-size: 13px;
}
.client-meta {
  color: #8a94a6;
  font-size: 11.5px;
}
.client-actions {
  margin-left: auto;
  display: flex;
  gap: 6px;
}
.client-scopes {
  margin-top: 8px;
}
.token-box {
  border: 1px solid #ffd591;
  background: #fffbe6;
  border-radius: 10px;
  padding: 12px 14px;
  margin-bottom: 12px;
}
.token-head {
  font-size: 12.5px;
  font-weight: 600;
  color: #874d00;
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: center;
}
.token {
  display: block;
  background: #fff;
  border: 1px solid #ffe7ba;
  border-radius: 6px;
  padding: 8px 10px;
  margin: 8px 0;
  font-size: 12.5px;
  word-break: break-all;
  user-select: all;
}
.token-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.tool-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 8px;
}
.tool-card {
  border: 1px solid #e7e9ef;
  border-radius: 8px;
  padding: 9px 12px;
  background: #fafbfd;
}
.tool-name {
  font-weight: 600;
  font-size: 12.5px;
  margin-bottom: 4px;
}
.tool-desc {
  color: #6f7888;
  font-size: 11.5px;
  line-height: 1.55;
  word-break: break-word;
}
.rules {
  margin-top: 10px;
  color: #6f7888;
  font-size: 12px;
  line-height: 1.8;
}
.rules p {
  margin: 0;
}
.rules code,
.tool-desc code {
  background: #f1f3f7;
  border-radius: 4px;
  padding: 1px 4px;
  font-size: 11.5px;
  color: #3d4655;
}
.audit-list {
  max-height: 290px;
  overflow-y: auto;
  border: 1px solid #eef0f4;
  border-radius: 8px;
}
.audit-row {
  display: grid;
  grid-template-columns: 110px 110px 150px 36px 1fr;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid #f1f3f7;
  align-items: center;
  font-size: 11.5px;
}
.audit-row:last-child {
  border-bottom: none;
}
.audit-time {
  color: #8a94a6;
  font-variant-numeric: tabular-nums;
}
.audit-client {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.audit-tool {
  color: #1a5c7a;
}
.audit-ok {
  color: #1a6b52;
}
.audit-ok.bad {
  color: #b02a2a;
}
.audit-summary {
  color: #6f7888;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.toast {
  position: fixed;
  left: 50%;
  bottom: 28px;
  transform: translateX(-50%);
  background: rgba(26, 27, 28, 0.9);
  color: #fff;
  font-size: 13px;
  padding: 8px 18px;
  border-radius: 999px;
  z-index: 400;
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.2s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
}
</style>
