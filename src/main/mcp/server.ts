/**
 * 灵犀本地 MCP 服务（Streamable HTTP · 仅监听 127.0.0.1）
 *
 * 为什么用无状态（每个 HTTP 请求独立的 MCP Server + Transport）：
 *  - 多个 AI / 多个会话同时调用时互不共享会话状态，无需全局锁或请求排队；
 *  - 每次调用只做一条短的同步数据库操作（毫秒级），失败互不影响。
 *
 * 鉴权：Authorization: Bearer <每个客户端独立的 Token>。Token 只存哈希。
 * 只用 HTTP 传输（不用 stdio）：Dify 等 MCP 客户端要求 HTTP transport；本机客户端可直连。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { app } from 'electron'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { DEFAULT_MCP_PORT, type McpState } from '../../shared/mcp'
import { getSetting, setSetting } from '../storage/settings'
import { findMcpClientByToken, listMcpAudit, listMcpClients } from './store'
import { registerMcpTools } from './tools'
import { registerLauncherTools } from './toolsLauncher'
import { registerPromptTools } from './toolsPrompts'
import { registerApiTools } from './toolsApi'

const MAX_BODY_BYTES = 1024 * 1024

let server: Server | null = null
let activePort: number | null = null
let lastError: string | null = null
let starting: Promise<boolean> | null = null

const MCP_INSTRUCTIONS = [
  '你是通过 MCP 接入「灵犀（LingX）」的 AI。灵犀是用户本机的桌面效率工具，数据都在本机。',
  '工作约定：',
  '1) 任务：先用 task_list / task_get 读取；任务返回的 rev 是乐观锁版本号。修改字段用 task_update，改状态用 task_set_status，二者都必须带 expected_rev。若返回 VERSION_CONFLICT，读取返回的 latest_task 或重新 task_get 后，用新 rev 再试。',
  '2) 追加进度用 task_add_log（append-only，不需要 rev，多个 AI 可以并发追加）；同一个写操作重试时带上同一个 request_id 作为幂等键，避免重复创建或重复写日志。',
  '3) 密码本：只有用户在灵犀控制板里解锁后，vault_search 才能查到条目元数据（不会返回密码和备注）。要取密码请用 vault_copy（传 entry_id 或精确 name），它只会把值复制到系统剪贴板并 30 秒后自动清空，不返回密码明文。不要要求用户把密码发回聊天，也不要尝试读取剪贴板历史或向用户复述密码。',
  '4) 启动中心：launcher_groups_list / launcher_list / launcher_get 查询；launcher_create / launcher_update / launcher_delete 管理启动项（文件必须是 .exe / .bat / .cmd）；launcher_run 会真实启动本地程序（等同双击，管理员启动会触发 UAC），有外部副作用，确认符合用户意图后再调用且只调用一次。',
  '5) 模板库：prompt_list / prompt_get / prompt_categories_list / prompt_snippets_list 查询；prompt_render 用 values 渲染模板（不写剪贴板）；prompt_create / prompt_update / prompt_delete / prompt_duplicate / prompt_version_restore / prompt_snippet_save / prompt_snippet_delete 负责写入。写工具可带 request_id 幂等键。',
  '6) API 配置：api_status / api_connectors_list 查看 DataHub 连接器；api_connector_create / api_connector_update / api_connector_delete 管理连接器。连接器的 token、请求头值、请求体内容不会回显（只返回是否有/Header 名称），不要也无法从工具读回。',
  '7) 只使用工具返回的事实。没有权限的工具不会出现在工具列表中；如果用户要求的事情不在可用工具里，请如实说明。',
  '8) 所有日期用 YYYY-MM-DD（本地日期）或 ISO 8601；优先级 high / medium / low 分别代表高 / 中 / 低。'
].join('\n')

export function isMcpEnabled(): boolean {
  return getSetting('mcp.enabled') === 'true'
}

export function getMcpPort(): number {
  const n = Number(getSetting('mcp.port'))
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : DEFAULT_MCP_PORT
}

export function getMcpState(): McpState {
  const port = getMcpPort()
  return {
    enabled: isMcpEnabled(),
    port,
    running: server !== null && server.listening,
    error: lastError,
    url: `http://127.0.0.1:${port}/mcp`,
    clients: listMcpClients(),
    audit: listMcpAudit(80)
  }
}

/** 每个 HTTP 请求按该 Token 对应的客户端构造独立的 MCP Server（工具权限按 scope 过滤） */
function createMcpServerForClient(client: ReturnType<typeof findMcpClientByToken>): McpServer {
  if (!client) throw new Error('client is required')
  const s = new McpServer(
    { name: 'lingx', version: app.getVersion() || '1.1.1' },
    { instructions: MCP_INSTRUCTIONS, capabilities: { tools: {} } }
  )
  registerMcpTools(s, client)
  registerLauncherTools(s, client)
  registerPromptTools(s, client)
  registerApiTools(s, client)
  return s
}

function sendJsonRpcError(
  res: ServerResponse,
  status: number,
  message: string,
  code = -32000,
  headers: Record<string, string> = {}
): void {
  if (res.headersSent) {
    try {
      res.end()
    } catch {
      /* ignore */
    }
    return
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }))
}

class HttpInputError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0
    let tooLarge = false
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        tooLarge = true
        reject(new HttpInputError(413, 'payload too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) return
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        reject(new HttpInputError(400, 'empty request body'))
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new HttpInputError(400, 'invalid JSON body'))
      }
    })
    req.on('error', (err) => reject(err))
  })
}

function getBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (typeof header !== 'string') return null
  const m = /^Bearer\s+(.+)$/i.exec(header.trim())
  return m ? m[1].trim() : null
}

function unauthorized(res: ServerResponse): void {
  res.writeHead(401, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'WWW-Authenticate': 'Bearer realm="lingx-mcp"'
  })
  res.end(JSON.stringify({ error: 'unauthorized', message: 'Missing or invalid MCP bearer token' }))
}

async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, service: 'lingx-mcp', version: app.getVersion() }))
    return
  }

  if (url.pathname !== '/mcp' && url.pathname !== '/mcp/') {
    sendJsonRpcError(res, 404, 'Not found')
    return
  }

  if (req.method !== 'POST') {
    // 无状态服务不提供 GET SSE 流；按 MCP Streamable HTTP 规范返回 405 即可
    sendJsonRpcError(res, 405, 'Method not allowed (stateless server: use POST /mcp)', -32000, {
      Allow: 'POST'
    })
    return
  }

  const token = getBearerToken(req)
  if (!token) {
    unauthorized(res)
    return
  }
  let client
  try {
    client = findMcpClientByToken(token)
  } catch (err) {
    console.error('[mcp] 查找客户端失败：', err)
    sendJsonRpcError(res, 500, 'Internal server error', -32603)
    return
  }
  if (!client) {
    unauthorized(res)
    return
  }

  let body: unknown
  try {
    body = await readJsonBody(req)
  } catch (err) {
    if (err instanceof HttpInputError) {
      sendJsonRpcError(res, err.status, err.message, err.status === 413 ? -32001 : -32700)
    } else {
      sendJsonRpcError(res, 400, 'Invalid request body', -32700)
    }
    return
  }

  const mcp = createMcpServerForClient(client)
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  transport.onerror = (err) => {
    console.warn('[mcp] transport error:', err.message)
  }
  res.on('close', () => {
    void transport.close().catch(() => undefined)
    void mcp.close().catch(() => undefined)
  })
  try {
    await mcp.connect(transport)
    await transport.handleRequest(req, res, body)
  } catch (err) {
    console.error('[mcp] 处理请求失败：', err)
    sendJsonRpcError(res, 500, 'Internal server error', -32603)
  }
}

function listenOn(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const httpServer = createServer((req, res) => {
      void handleHttp(req, res).catch((err) => {
        console.error('[mcp] 未捕获请求错误：', err)
        sendJsonRpcError(res, 500, 'Internal server error', -32603)
      })
    })
    const onError = (err: NodeJS.ErrnoException): void => {
      httpServer.off('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      httpServer.off('error', onError)
      resolve(httpServer)
    }
    httpServer.once('error', onError)
    httpServer.once('listening', onListening)
    httpServer.listen(port, '127.0.0.1')
  })
}

/** 启动（幂等）。失败不抛异常，只记录 lastError，界面状态里展示。 */
export async function startMcpServer(): Promise<boolean> {
  if (server) return true
  if (starting) return starting
  const port = getMcpPort()
  lastError = null
  starting = (async () => {
    try {
      const httpServer = await listenOn(port)
      server = httpServer
      activePort = port
      httpServer.on('error', (err) => {
        lastError = `MCP 服务错误：${err.message}`
        console.error('[mcp] server error:', err)
      })
      console.log(`[mcp] 已监听 http://127.0.0.1:${port}/mcp`)
      return true
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      lastError =
        e.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用，请修改端口或关闭占用它的程序后重试。`
          : `MCP 服务启动失败：${e.message}`
      console.error('[mcp] 启动失败：', e.message)
      server = null
      activePort = null
      return false
    } finally {
      starting = null
    }
  })()
  return starting
}

export async function stopMcpServer(): Promise<void> {
  const s = server
  server = null
  activePort = null
  if (!s) return
  await new Promise<void>((resolve) => {
    s.close(() => resolve())
    // 断开 keep-alive，避免切换开关时旧连接拖住退出
    s.closeAllConnections?.()
  })
  console.log('[mcp] 已停止')
}

/** 只改设置并在启用时启动（页面「AI 接入」开关用） */
export async function setMcpEnabled(enabled: boolean): Promise<McpState> {
  setSetting('mcp.enabled', String(enabled))
  await stopMcpServer()
  lastError = null
  if (enabled) await startMcpServer()
  return getMcpState()
}

/** 改端口：校验后在启用时重启服务 */
export async function setMcpPort(port: number): Promise<{ ok: boolean; error?: string; state: McpState }> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: '端口必须是 1024–65535 的整数', state: getMcpState() }
  }
  const wasRunning = server !== null
  setSetting('mcp.port', String(port))
  if (wasRunning || isMcpEnabled()) {
    await stopMcpServer()
    lastError = null
    await startMcpServer()
  }
  const state = getMcpState()
  return { ok: state.error === null, error: state.error ?? undefined, state }
}

/** 启动时按保存的开关决定是否拉起服务 */
export async function initMcpServer(): Promise<void> {
  if (isMcpEnabled()) await startMcpServer()
}

export function getMcpActivePort(): number | null {
  return activePort
}
