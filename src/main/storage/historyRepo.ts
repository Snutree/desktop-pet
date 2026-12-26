/**
 * 剪贴历史数据访问层（阶段 2）
 * 基于 better-sqlite3（同步 API），仅在主进程调用。
 */
import { getDb } from './db'
import { deleteImageFiles } from './imageStore'

/** 列表只给渲染层传预览文本，避免把大段剪贴内容经 IPC 全量送过去 */
const LIST_PREVIEW_CHARS = 200

/** 剪贴板记录（对应 clip_history 表行，渲染进程共享此类型） */
export interface ClipRecord {
  id: number
  content_type: 'text' | 'image'
  text_content: string | null
  image_path: string | null
  thumbnail_path: string | null
  image_width: number | null
  image_height: number | null
  content_hash: string
  is_favorite: number
  source_app: string | null
  created_at: number
  updated_at: number
}

/** 入库输入（由监听模块构造） */
export interface NewClipInput {
  contentType: 'text' | 'image'
  contentHash: string
  textContent: string | null
  imagePath: string | null
  thumbnailPath: string | null
  imageWidth: number | null
  imageHeight: number | null
  sourceApp?: string | null
}

/** 本地日期（yyyy-MM-dd）的起点与次日零点，按本地时区计算（兼容夏令时） */
function localDayBounds(ts: number): { start: number; end: number } {
  const d = new Date(ts)
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
  return { start, end }
}

/** yyyy-MM-dd → 本地日期 [00:00, 次日 00:00) 的毫秒范围；非法日期返回 null */
function parseLocalDateRange(dateStr: string): { start: number; end: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  const startDate = new Date(y, mo, d)
  if (startDate.getFullYear() !== y || startDate.getMonth() !== mo || startDate.getDate() !== d) {
    return null
  }
  return {
    start: startDate.getTime(),
    end: new Date(y, mo, d + 1).getTime()
  }
}

/**
 * 同日去重查询：同 hash 当天（本地日期）是否已有记录
 * 用本地日期的毫秒边界比较 created_at（而不是把 date() 套在列上），可走索引。
 */
export function findSameDayClip(contentHash: string): { id: number } | undefined {
  const { start, end } = localDayBounds(Date.now())
  return getDb()
    .prepare(
      `SELECT id FROM clip_history
       WHERE content_hash = ?
         AND created_at >= ? AND created_at < ?
       LIMIT 1`
    )
    .get(contentHash, start, end) as { id: number } | undefined
}

/** 插入新记录，返回完整行 */
export function insertClip(input: NewClipInput): ClipRecord {
  const now = Date.now()
  const db = getDb()
  const info = db
    .prepare(
      `INSERT INTO clip_history
        (content_type, text_content, image_path, thumbnail_path,
         image_width, image_height, content_hash, is_favorite,
         source_app, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    )
    .run(
      input.contentType,
      input.textContent,
      input.imagePath,
      input.thumbnailPath,
      input.imageWidth,
      input.imageHeight,
      input.contentHash,
      input.sourceApp ?? null,
      now,
      now
    )
  const record = getClipById(Number(info.lastInsertRowid))
  if (!record) throw new Error('插入剪贴记录后读取失败')
  return record
}

/** 按 id 查询 */
export function getClipById(id: number): ClipRecord | undefined {
  return getDb().prepare('SELECT * FROM clip_history WHERE id = ?').get(id) as
    | ClipRecord
    | undefined
}

/** 同日去重命中：刷新时间戳（created_at=now → 排序置顶） */
export function touchClip(id: number): ClipRecord | undefined {
  const now = Date.now()
  getDb()
    .prepare('UPDATE clip_history SET created_at = ?, updated_at = ? WHERE id = ?')
    .run(now, now, id)
  return getClipById(id)
}

/** 倒序查询历史（最新在前；created_at 相同时按 id 倒序兜底） */
export function listClips(limit = 100): ClipRecord[] {
  return getDb()
    .prepare('SELECT * FROM clip_history ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(limit) as ClipRecord[]
}

/**
 * 历史列表用摘要：与 listClips 同一排序，但 text_content 只截取前 201 个字符
 * （前端用 200 字预览 + 省略号显示）。复制/导出仍按 id 从数据库读取全文。
 */
export function listClipSummaries(limit = 100): ClipRecord[] {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit) || 100))
  return getDb()
    .prepare(
      `SELECT id, content_type, substr(text_content, 1, ?) AS text_content,
              image_path, thumbnail_path, image_width, image_height, content_hash,
              is_favorite, source_app, created_at, updated_at
       FROM clip_history
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
    .all(LIST_PREVIEW_CHARS + 1, safeLimit) as ClipRecord[]
}

/**
 * 删除单条历史记录（含对应图片文件）。
 * 返回是否删除成功。
 */
export function deleteClip(id: number): boolean {
  const record = getClipById(id)
  const info = getDb().prepare('DELETE FROM clip_history WHERE id = ?').run(id)
  if (info.changes > 0 && record) {
    // 先删记录、后删文件，防止记录删除异常时误删文件
    deleteImageFiles(record.image_path, record.thumbnail_path)
  }
  return info.changes > 0
}

/**
 * 清空指定本地日期（yyyy-MM-dd）的非收藏历史。
 * 收藏记录（is_favorite=1）受保护保留，与自动过期清理语义一致。
 * 返回删除条数。
 */
export function clearClipsByDate(dateStr: string): number {
  const range = parseLocalDateRange(dateStr)
  if (!range) return 0
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT id, image_path, thumbnail_path FROM clip_history
       WHERE created_at >= ? AND created_at < ? AND is_favorite = 0`
    )
    .all(range.start, range.end) as ClipRecord[]
  const info = db
    .prepare(
      `DELETE FROM clip_history
       WHERE created_at >= ? AND created_at < ? AND is_favorite = 0`
    )
    .run(range.start, range.end)
  for (const r of rows) {
    deleteImageFiles(r.image_path, r.thumbnail_path)
  }
  return info.changes
}

// ── 阶段 6：每日记录回溯 ─────────────────────────────────

/**
 * 查询指定本地日期（yyyy-MM-dd）的全部记录（倒序，最新在前）。
 * 含收藏记录（导出 / 按日期查看时应完整呈现）。
 */
export function listClipsByDate(dateStr: string): ClipRecord[] {
  const range = parseLocalDateRange(dateStr)
  if (!range) return []
  return getDb()
    .prepare(
      `SELECT * FROM clip_history
       WHERE created_at >= ? AND created_at < ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(range.start, range.end) as ClipRecord[]
}

/** 存在剪贴记录的本地日期列表（倒序，最新在前）——日期筛选下拉用 */
export function getClipDates(): string[] {
  // 查询计划：SCAN ... USING COVERING INDEX idx_clip_created + TEMP B-TREE DISTINCT
  return (
    getDb()
      .prepare(
        `SELECT DISTINCT date(created_at / 1000, 'unixepoch', 'localtime') AS d
         FROM clip_history
         ORDER BY d DESC`
      )
      .all() as { d: string }[]
  ).map((r) => r.d)
}

/**
 * 过期清理（保留最近 days 天，含今天；共 days 个日历日）。
 * 仅删除 is_favorite=0 的记录；收藏记录受保护保留。
 * 例：days=7，今天 9/14 → 保留 9/8~9/14，删除 9/7 及更早。
 * 删除前收集图片路径，事务删记录后删文件。
 * 返回删除条数。
 */
export function clearClipsOlderThan(days: number): number {
  const db = getDb()
  // cutoff = 今天往前 days-1 天的本地零点；created_at < cutoff 即过期
  const now = new Date()
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (Math.max(1, days) - 1)).getTime()
  const rows = db
    .prepare(
      `SELECT id, image_path, thumbnail_path FROM clip_history
       WHERE is_favorite = 0 AND created_at < ?`
    )
    .all(cutoff) as ClipRecord[]
  const info = db
    .prepare(
      `DELETE FROM clip_history WHERE is_favorite = 0 AND created_at < ?`
    )
    .run(cutoff)
  for (const r of rows) {
    deleteImageFiles(r.image_path, r.thumbnail_path)
  }
  return info.changes
}
