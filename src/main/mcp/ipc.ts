/** 「AI 接入（MCP）」页面用 IPC：开关 / 客户端管理 / 审计 / 端口 / 安全复制 */
import { clipboard, ipcMain } from 'electron'
import { hashText } from '../clipboard/hash'
import { suppressClipboardHash } from '../clipboard/monitor'
import {
  createMcpClient,
  deleteMcpClient,
  listMcpClients,
  listMcpAudit,
  clearMcpAudit,
  rotateMcpClientToken,
  updateMcpClientScopes
} from './store'
import {
  getMcpState,
  setMcpEnabled,
  setMcpPort,
  getMcpPort
} from './server'

export function registerMcpIpc(): void {
  ipcMain.handle('mcp:state', () => getMcpState())

  ipcMain.handle('mcp:setEnabled', async (_e, enabled: boolean) => {
    const state = await setMcpEnabled(Boolean(enabled))
    return { ok: state.error === null, error: state.error ?? undefined, state }
  })

  ipcMain.handle('mcp:setPort', async (_e, port: number) => setMcpPort(Number(port)))

  ipcMain.handle('mcp:createClient', (_e, name: string, scopes: string[]) => {
    const res = createMcpClient(name, Array.isArray(scopes) ? scopes : [])
    if (!res.ok) return { ok: false, error: res.error, state: getMcpState() }
    return { ok: true, client: res.client, token: res.token, state: getMcpState() }
  })

  ipcMain.handle('mcp:updateScopes', (_e, id: string, scopes: string[]) => {
    const ok = updateMcpClientScopes(String(id), Array.isArray(scopes) ? scopes : [])
    return { ok, error: ok ? undefined : '未更新（至少保留一项权限）', state: getMcpState() }
  })

  ipcMain.handle('mcp:rotateToken', (_e, id: string) => {
    const token = rotateMcpClientToken(String(id))
    return token
      ? { ok: true, token, state: getMcpState() }
      : { ok: false, error: '客户端不存在', state: getMcpState() }
  })

  ipcMain.handle('mcp:deleteClient', (_e, id: string) => {
    const ok = deleteMcpClient(String(id))
    return { ok, state: getMcpState() }
  })

  ipcMain.handle('mcp:clearAudit', () => {
    clearMcpAudit()
    return { ok: true, state: getMcpState() }
  })

  // 页面显示 Token / 地址时使用：经主进程写入剪贴板，并抑制它进入剪贴板历史
  ipcMain.handle('mcp:copyText', (_e, text: string) => {
    const value = String(text ?? '')
    if (!value) return false
    suppressClipboardHash(hashText(value))
    clipboard.writeText(value)
    return true
  })

  ipcMain.handle('mcp:getConfig', () => ({
    port: getMcpPort(),
    url: `http://127.0.0.1:${getMcpPort()}/mcp`
  }))

  // 初始化时确认状态读取表已存在（迁移在 initDatabase 已完成）
  void listMcpClients()
  void listMcpAudit(1)
}
