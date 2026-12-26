/**
 * 人民币金额大写（模板库 derived 变量使用）
 *
 * 规则：0 ≤ n < 1e12，四舍五入到分；空值/非法值返回空字符串，
 * 由渲染器按「未填」处理，不抛异常。
 */
const DIGITS = '零壹贰叁肆伍陆柒捌玖'
const UNITS = ['', '拾', '佰', '仟']
const BIG_UNITS = ['', '万', '亿']

export function toChineseAmount(input: number | string | null | undefined): string {
  const raw = String(input ?? '')
    .replace(/,/g, '')
    .trim()
  if (!raw) return ''
  if (!/^\d+(\.\d+)?$/.test(raw)) return ''

  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return ''

  const cents = Math.round(n * 100)
  let intPart = Math.floor(cents / 100)
  const jiao = Math.floor((cents % 100) / 10)
  const fen = cents % 10

  if (intPart === 0 && jiao === 0 && fen === 0) return '零元整'

  let result = ''
  if (intPart > 0) {
    const groups: number[] = []
    while (intPart > 0) {
      groups.push(intPart % 10000)
      intPart = Math.floor(intPart / 10000)
    }

    let zeroPending = false
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      const group = groups[gi]
      if (group === 0) {
        zeroPending = true
        continue
      }
      if (result && (zeroPending || group < 1000)) result += '零'

      let groupText = ''
      const digits = [
        Math.floor(group / 1000),
        Math.floor(group / 100) % 10,
        Math.floor(group / 10) % 10,
        group % 10
      ]
      let zero = false
      for (let i = 0; i < 4; i++) {
        if (digits[i] === 0) {
          if (groupText) zero = true
          continue
        }
        if (zero) {
          groupText += '零'
          zero = false
        }
        groupText += DIGITS[digits[i]] + UNITS[3 - i]
      }
      result += groupText + BIG_UNITS[gi]
      zeroPending = false
    }
    result += '元'
  }

  if (jiao === 0 && fen === 0) {
    result += '整'
  } else {
    if (jiao > 0) {
      result += DIGITS[jiao] + '角'
    } else if (result) {
      result += '零'
    }
    if (fen > 0) result += DIGITS[fen] + '分'
  }
  return result
}

/** 千分位（展示用；空值返回空） */
export function formatAmount(input: number | string | null | undefined): string {
  const raw = String(input ?? '')
    .replace(/,/g, '')
    .trim()
  if (!raw) return ''
  const n = Number(raw)
  if (!Number.isFinite(n)) return ''
  const [int, dec] = raw.split('.')
  const sign = int.startsWith('-') ? '-' : ''
  const digits = sign ? int.slice(1) : int
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${grouped}${dec ? `.${dec}` : ''}`
}
