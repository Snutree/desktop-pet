/**
 * MCP 客户端 / 审计 / 幂等结果存储
 *
 * 安全约定：
 *  - Token 只保存 SHA-256 哈希，明文仅在创建或重置时返回一次；
 *  - 审计只写"谁调用了哪个工具、成功与否、简短摘要"，绝不写密码或剪贴板内容；
 *  - 幂等缓存按 client_id + request_id 唯一，重试只回放原成功结果。
 */
import crypto from 'node:crypto'
import { getDb } from '../storage/db'
import {
  isValidMcpScope,
  normalizeMcpScopes,
  type McpAuditEntry,
  type McpClientInfo,
  type McpScope
} from '../../shared/mcp'

const AUDIT_KEEP = 500
const IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface ClientRow {
  id: string
  name: string
  token_hash: string
  scopes_json: string
  created_at: number
  last_used_at: number | null
}

interface AuditRow {
  id: number
  client_id: string
  client_name: string
  tool: string
  request_id: string | null
  ok: number
  summary: string
  created_at: number
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function generateToken(): string {
  return `lingx_${crypto.randomBytes(24).toString('base64url')}`
}

function parseScopes(json: string): McpScope[] {
  try {
    const raw = JSON.parse(json) as unknown
    if (!Array.isArray(raw)) return []
    return normalizeMcpScopes(raw.filter((s): s is string => typeof s === 'string' && isValidMcpScope(s)))
  } catch {
    return []
  }
}

function toClientInfo(row: ClientRow): McpClientInfo {
  return {
    id: row.id,
    name: row.name,
    scopes: parseScopes(row.scopes_json),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null
  }
}

export function listMcpClients(): McpClientInfo[] {
  const rows = getDb()
    .prepare('SELECT * FROM mcp_clients ORDER BY created_at DESC, id DESC')
    .all() as ClientRow[]
  return rows.map(toClientInfo)
}

export function createMcpClient(
  rawName: string,
  rawScopes: readonly string[]
): { ok: true; client: McpClientInfo; token: string } | { ok: false; error: string } {
  const name = String(rawName ?? '').trim()
  if (!name) return { ok: false, error: '请填写客户端名称' }
  if (name.length > 60) return { ok: false, error: '客户端名称最多 60 个字符' }
  const scopes = normalizeMcpScopes(rawScopes)
  if (scopes.length === 0) return { ok: false, error: '至少授予一项权限' }

  const id = crypto.randomUUID()
  const token = generateToken()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO mcp_clients (id, name, token_hash, scopes_json, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(id, name, hashToken(token), JSON.stringify(scopes), now)
  return {
    ok: true,
    token,
    client: { id, name, scopes, createdAt: now, lastUsedAt: null }
  }
}

export function updateMcpClientScopes(id: string, rawScopes: readonly string[]): boolean {
  const scopes = normalizeMcpScopes(rawScopes)
  if (scopes.length === 0) return false
  return (
    getDb()
      .prepare('UPDATE mcp_clients SET scopes_json = ? WHERE id = ?')
      .run(JSON.stringify(scopes), id).changes > 0
  )
}

export function deleteMcpClient(id: string): boolean {
  return getDb().prepare('DELETE FROM mcp_clients WHERE id = ?').run(id).changes > 0
}

export function rotateMcpClientToken(id: string): string | null {
  const exists = getDb().prepare('SELECT id FROM mcp_clients WHERE id = ?').get(id)
  if (!exists) return null
  const token = generateToken()
  getDb().prepare('UPDATE mcp_clients SET token_hash = ? WHERE id = ?').run(hashToken(token), id)
  return token
}

/**
 * 按 Bearer Token 找客户端；找到会顺手更新 last_used_at。
 * 哈希比较由 SQLite 完成；只在这里接触明文 Token，不写日志。
 */
export function findMcpClientByToken(token: string): McpClientInfo | null {
  if (!token) return null
  const row = getDb()
    .prepare('SELECT * FROM mcp_clients WHERE token_hash = ?')
    .get(hashToken(token)) as ClientRow | undefined
  if (!row) return null
  const now = Date.now()
  getDb().prepare('UPDATE mcp_clients SET last_used_at = ? WHERE id = ?').run(now, row.id)
  return { ...toClientInfo(row), lastUsedAt: now }
}

// ── 审计 ──────────────────────────────────────────────────

export interface McpAuditInput {
  clientId: string
  clientName: string
  tool: string
  requestId: string | null
  ok: boolean
  summary: string
}

export function addMcpAudit(input: McpAuditInput): void {
  const db = getDb()
  try {
    db.prepare(
      `INSERT INTO mcp_audit (client_id, client_name, tool, request_id, ok, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.clientId,
      input.clientName,
      input.tool,
      input.requestId,
      input.ok ? 1 : 0,
      String(input.summary ?? '').slice(0, 500),
      Date.now()
    )
    db.prepare(
      `DELETE FROM mcp_audit
       WHERE id NOT IN (SELECT id FROM mcp_audit ORDER BY id DESC LIMIT ?)`
    ).run(AUDIT_KEEP)
  } catch (err) {
    console.warn('[mcp] 写入审计失败：', err)
  }
}

export function listMcpAudit(limit = 80): McpAuditEntry[] {
  const safeLimit = Math.max(1, Math.min(AUDIT_KEEP, Math.floor(limit) || 80))
  const rows = getDb()
    .prepare('SELECT * FROM mcp_audit ORDER BY id DESC LIMIT ?')
    .all(safeLimit) as AuditRow[]
  return rows.map((r) => ({
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    tool: r.tool,
    requestId: r.request_id,
    ok: r.ok === 1,
    summary: r.summary,
    createdAt: r.created_at
  }))
}

export function clearMcpAudit(): void {
  getDb().prepare('DELETE FROM mcp_audit').run()
}

// ── 写工具幂等结果 ─────────────────────────────────────────

export interface McpIdempotentRecord {
  tool: string
  argsHash: string
  resultJson: string
}

export function getMcpIdempotent(
  clientId: string,
  requestId: string
): McpIdempotentRecord | undefined {
  return getDb()
    .prepare(
      'SELECT tool, args_hash AS argsHash, result_json AS resultJson FROM mcp_idempotency WHERE client_id = ? AND request_id = ?'
    )
    .get(clientId, requestId) as McpIdempotentRecord | undefined
}

export function saveMcpIdempotent(
  clientId: string,
  requestId: string,
  tool: string,
  argsHash: string,
  result: unknown
): void {
  const db = getDb()
  const now = Date.now()
  db.prepare(
    `INSERT INTO mcp_idempotency (client_id, request_id, tool, args_hash, result_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(client_id, request_id) DO NOTHING`
  ).run(clientId, requestId, tool, argsHash, JSON.stringify(result), now)
  // 只保留 7 天内的幂等结果，防止表无限增长
  db.prepare('DELETE FROM mcp_idempotency WHERE created_at < ?').run(now - IDEMPOTENCY_TTL_MS)
}
