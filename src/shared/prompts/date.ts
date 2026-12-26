/** 模板库日期工具（本地时区，不依赖第三方库） */

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 本地日期 YYYY-MM-DD */
export function toIsoDate(date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 本地日期 YYYY年M月D日 */
export function toChineseDate(date = new Date()): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

/** 解析 YYYY-MM-DD / YYYY/MM/DD / Date；失败返回 null */
export function parseDate(input: string | Date | null | undefined): Date | null {
  if (!input) return null
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input
  const normalized = input.trim().replace(/\//g, '-')
  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

/** 任意日期输入 → YYYY年M月D日；无法解析时原样返回 */
export function formatDateCn(input: string | Date | null | undefined): string {
  if (!input) return ''
  const date = parseDate(input)
  if (!date) return String(input)
  return toChineseDate(date)
}

export function weekdayCn(input: string | Date = new Date()): string {
  const date = parseDate(input) ?? new Date()
  return `星期${WEEKDAYS[date.getDay()]}`
}

/** 系统变量（每次渲染实时生成） */
export function buildDateSystemVariables(now = new Date()): Record<string, string> {
  return {
    _today: toIsoDate(now),
    _today_cn: toChineseDate(now),
    _year: String(now.getFullYear()),
    _month: String(now.getMonth() + 1),
    _day: String(now.getDate()),
    _weekday: weekdayCn(now)
  }
}
