/**
 * 模板库主进程服务：系统变量 / 复制 / 恢复内置内容
 */
import { clipboard } from 'electron'
import { getSetting } from '../storage/settings'
import { recordUse } from '../storage/promptRepo'
import { suppressClipboardHash } from '../clipboard/monitor'
import { hashText } from '../clipboard/hash'
import { buildDateSystemVariables } from '../../shared/prompts/date'
import type { PromptSeedResult } from '../../shared/prompts/types'
import { getDb } from '../storage/db'
import { seedPromptData } from './seed'

interface PromptProfile {
  name?: string
  company?: string
  phone?: string
  email?: string
}

function readProfile(): PromptProfile {
  const raw = getSetting('prompt.profile_json')
  if (!raw) return {}
  try {
    const value = JSON.parse(raw) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const record = value as Record<string, unknown>
    return {
      name: typeof record.name === 'string' ? record.name : undefined,
      company: typeof record.company === 'string' ? record.company : undefined,
      phone: typeof record.phone === 'string' ? record.phone : undefined,
      email: typeof record.email === 'string' ? record.email : undefined
    }
  } catch {
    return {}
  }
}

/** 系统变量：每次渲染实时生成，不需要用户填写 */
export function getPromptSystemVariables(): Record<string, string> {
  const profile = readProfile()
  return {
    ...buildDateSystemVariables(),
    _me: profile.name ?? '',
    _company: profile.company ?? '',
    _phone: profile.phone ?? '',
    _email: profile.email ?? ''
  }
}

/** 复制渲染结果到剪贴板；按设置决定是否写入剪贴板历史 */
export function copyPromptResult(
  templateId: number,
  text: string
): { ok: boolean; charCount: number } {
  if (!text) return { ok: false, charCount: 0 }
  if (getSetting('prompt.copy_to_history') === 'false') {
    suppressClipboardHash(hashText(text))
  }
  clipboard.writeText(text)
  if (Number.isInteger(templateId) && templateId > 0) recordUse(templateId)
  return { ok: true, charCount: [...text].length }
}

/** 恢复内置模板/片段（只补缺失项，不覆盖用户修改） */
export function resetPromptSeed(): PromptSeedResult {
  return seedPromptData(getDb(), true)
}
