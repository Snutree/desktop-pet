/**
 * 模板库内置内容（seed）
 *
 * - 只在 prompt_seed_v1 未写入时执行；用户改过的内置模板不会被覆盖
 * - 内置模板用 builtin_key 去重，删除后可通过「恢复内置模板」显式补回
 */
import type Database from 'better-sqlite3'
import type { PromptVariable } from '../../shared/prompts/types'

interface BuiltinTemplate {
  builtinKey: string
  title: string
  description: string
  category: string
  tags: string[]
  content: string
  variables: PromptVariable[]
  /** 内置排序：数字越小越靠前 */
  sortOrder: number
}

const TEMPLATES: BuiltinTemplate[] = [
  {
    builtinKey: 'builtin.sales-contract.v1',
    title: '销售合同生成',
    description: '根据交易信息起草标准销售合同',
    category: '合同',
    tags: ['合同', '销售', '高频'],
    sortOrder: 10,
    variables: [
      {
        key: 'contract_type',
        label: '合同类型',
        type: 'select',
        group: '基本信息',
        required: true,
        default: '销售合同',
        options: [
          { label: '销售合同', value: '销售合同' },
          { label: '采购合同', value: '采购合同' },
          { label: '服务合同', value: '服务合同' }
        ]
      },
      { key: 'party_a', label: '甲方（买方）', type: 'text', group: '双方信息', required: true, placeholder: '公司全称，与营业执照一致' },
      { key: 'party_b', label: '乙方（卖方）', type: 'text', group: '双方信息', required: true, placeholder: '公司全称' },
      { key: 'subject', label: '合同标的', type: 'textarea', group: '交易信息', required: true, placeholder: '例如：企业知识库系统一套（含部署与一年运维）' },
      { key: 'amount', label: '合同金额', type: 'currency', group: '交易信息', required: true, placeholder: '不含税金额，单位：元' },
      { key: 'amount_cn', label: '金额大写', type: 'derived', group: '交易信息', derive: { from: 'amount', fn: 'rmb' } },
      {
        key: 'payment_terms',
        label: '付款方式',
        type: 'text',
        group: '交易信息',
        default: '合同签订后 3 日内预付 30%，验收后 7 日内付清余款'
      },
      { key: 'start_date', label: '开始日期', type: 'date', group: '履约期限' },
      { key: 'end_date', label: '结束日期', type: 'date', group: '履约期限' },
      { key: 'has_confidentiality', label: '含保密条款', type: 'checkbox', group: '条款选择' },
      { key: 'has_ip', label: '含知识产权条款', type: 'checkbox', group: '条款选择' },
      { key: 'confidential_years', label: '保密期限（年）', type: 'number', group: '条款选择', default: '3', help: '仅在勾选保密条款时使用' }
    ],
    content: `# 角色
你是一名有 10 年经验、专注{{contract_type}}的执业律师，熟悉《民法典》合同编及常见商业惯例。

# 任务
根据下方交易信息，起草一份条款完整、表述严谨、可直接进入法务审核的{{contract_type}}。

# 交易信息
- 甲方（买方）：{{party_a}}
- 乙方（卖方）：{{party_b}}
- 合同标的：{{subject}}
- 合同金额：人民币 {{amount}} 元（大写：{{amount_cn}}）
- 付款方式：{{payment_terms}}
- 履行期限：{{start_date}} 至 {{end_date}}

# 条款要求
{{> clause_payment}}
{{> clause_acceptance}}
{{#if has_confidentiality}}
{{> clause_confidentiality}}
{{/if}}
{{#if has_ip}}
{{> clause_ip}}
{{/if}}
{{> clause_breach}}
{{> clause_dispute}}

# 输出要求
1. 使用规范法律用语，条款编号连续（第一条、第二条……）。
2. 输出 Markdown；每一条先写标题，再写正文。
3. 金额、日期、比例必须与上方信息一致，不得自行编造。
4. 信息不足时，在对应条款后用【待确认：…】标出，不要臆造。
5. 末尾附「风险提示」：列出 3 条签署前需重点确认的事项。

# 合规
- 不得生成违反法律、行政法规强制性规定的条款。
- 本内容为合同草稿，不构成法律意见；签署前应由执业律师审核。`
  },
  {
    builtinKey: 'builtin.nda.v1',
    title: 'NDA 保密协议',
    description: '双向保密协议，适合商务洽谈前签署',
    category: '合同',
    tags: ['合同', '保密'],
    sortOrder: 20,
    variables: [
      { key: 'party_a', label: '甲方', type: 'text', group: '双方信息', required: true, placeholder: '公司全称' },
      { key: 'party_b', label: '乙方', type: 'text', group: '双方信息', required: true, placeholder: '公司全称' },
      { key: 'purpose', label: '合作场景', type: 'text', group: '基本信息', required: true, default: '产品选型与商务合作洽谈' },
      { key: 'confidential_years', label: '保密期限（年）', type: 'number', group: '核心条款', default: '3' },
      { key: 'start_date', label: '生效日期', type: 'date', group: '核心条款' }
    ],
    content: `# 角色
你是一名专注商业秘密保护的执业律师，熟悉《反不正当竞争法》与商业秘密司法解释。

# 任务
起草一份{{purpose}}场景下的双向保密协议（NDA），双方互为披露方与接收方。

# 双方
- 甲方：{{party_a}}
- 乙方：{{party_b}}

# 核心条款
{{> clause_confidentiality}}
{{> clause_breach}}
{{> clause_dispute}}

# 参数
- 保密期限：{{confidential_years}} 年
- 生效日期：{{start_date}}

# 输出要求
1. 输出 Markdown，条款编号连续。
2. 明确保密信息范围、例外情形、返还与销毁义务。
3. 信息不足处标【待确认：…】，不要编造。
4. 末尾附「风险提示」。`
  },
  {
    builtinKey: 'builtin.meeting-minutes.v1',
    title: '会议纪要',
    description: '把讨论整理成结论、待办与风险',
    category: '办公',
    tags: ['办公', '会议'],
    sortOrder: 30,
    variables: [
      { key: 'meeting_title', label: '会议主题', type: 'text', group: '会议信息', required: true, placeholder: '例如：Q4 产品规划评审' },
      { key: 'meeting_date', label: '会议时间', type: 'date', group: '会议信息' },
      { key: 'attendees', label: '参会人', type: 'text', group: '会议信息', placeholder: '姓名用顿号分隔' },
      { key: 'agenda', label: '讨论议题', type: 'textarea', group: '内容', required: true, placeholder: '每行一个议题' },
      { key: 'decisions', label: '已定事项', type: 'textarea', group: '内容', placeholder: '每行一条结论' },
      { key: 'actions', label: '待办', type: 'textarea', group: '内容', placeholder: '事项 / 负责人 / 截止时间' }
    ],
    content: `# 角色
你是一名专业的会议记录员，擅长把零散讨论整理成可执行的纪要。

# 任务
根据以下信息，整理一份结构清晰、可执行的会议纪要。

# 会议信息
- 主题：{{meeting_title}}
- 时间：{{meeting_date}}
- 参会人：{{attendees}}

# 讨论议题
{{agenda}}

# 已定事项
{{decisions}}

# 待办
{{actions}}

# 输出要求
1. 分「结论 / 待办 / 风险」三部分。
2. 待办必须有负责人与截止时间；没有就写【待确认】。
3. 不超过 800 字，先结论后细节。`
  }
]

interface BuiltinSnippet {
  key: string
  title: string
  category: string
  content: string
}

const SNIPPETS: BuiltinSnippet[] = [
  {
    key: 'clause_payment',
    title: '付款',
    category: '合同条款',
    content:
      '付款条款：写明付款节点、每期比例与触发条件；明确发票类型与税率；约定逾期付款利息（日万分之五）；列明收款账户信息。'
  },
  {
    key: 'clause_acceptance',
    title: '验收',
    category: '合同条款',
    content:
      '验收条款：约定验收标准（可量化）、验收期限、书面异议方式；逾期未提异议视为验收通过；验收不合格的整改与复验安排。'
  },
  {
    key: 'clause_confidentiality',
    title: '保密',
    category: '合同条款',
    content:
      '保密条款：明确保密信息范围与例外（已公开、独立开发、法定披露）；保密期限 {{confidential_years:3}} 年；违约救济与返还/销毁义务。'
  },
  {
    key: 'clause_ip',
    title: '知识产权',
    category: '合同条款',
    content:
      '知识产权条款：约定成果归属、许可范围（地域/期限/用途）、第三方权利瑕疵担保、侵权责任承担与抗辩协助。'
  },
  {
    key: 'clause_breach',
    title: '违约责任',
    category: '合同条款',
    content:
      '违约责任：分别约定逾期付款、逾期交付、质量不合格三类情形的违约金计算方式；违约金上限建议不超过合同总价的 30%（可由用户调整）；明确损失赔偿范围与减损义务。'
  },
  {
    key: 'clause_dispute',
    title: '争议解决',
    category: '合同条款',
    content:
      '争议解决：协商前置（15 日）；协商不成提交合同签订地有管辖权的人民法院；适用中华人民共和国法律。'
  },
  {
    key: 'clause_force_majeure',
    title: '不可抗力',
    category: '合同条款',
    content:
      '不可抗力：定义、通知义务与期限（5 日）、证明文件；持续超过 {{fm_days:30}} 日的解除权与已履行部分结算。'
  },
  {
    key: 'clause_termination',
    title: '解除',
    category: '合同条款',
    content:
      '解除条款：约定解除情形、通知期、已完成工作的结算方式、资料与账号的交接、善后义务。'
  }
]

const SEED_MARKER = 'prompt_seed_v1'
const DEFAULT_CATEGORY = '我的模板'

function ensureCategory(db: Database.Database, name: string, isDefault: boolean): number {
  const row = db.prepare('SELECT id FROM prompt_categories WHERE name = ?').get(name) as
    | { id: number }
    | undefined
  if (row) return row.id
  const info = db
    .prepare('INSERT INTO prompt_categories (name, is_default, sort_order, created_at) VALUES (?, ?, ?, ?)')
    .run(name, isDefault ? 1 : 0, isDefault ? 0 : 100, Date.now())
  return Number(info.lastInsertRowid)
}

function insertTemplate(db: Database.Database, item: BuiltinTemplate, categoryId: number): number {
  const now = Date.now()
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO prompt_templates
        (title, description, category_id, tags_json, content, variables_json, format, empty_mode,
         is_favorite, sort_order, use_count, last_used_at, current_version, source, builtin_key,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'markdown', 'placeholder', 0, ?, 0, NULL, 1, 'builtin', ?, ?, ?)`
    )
    .run(
      item.title,
      item.description,
      categoryId,
      JSON.stringify(item.tags),
      item.content,
      JSON.stringify(item.variables),
      item.sortOrder,
      item.builtinKey,
      now,
      now
    )
  if (info.changes === 0) {
    // 旧库补排序（只补 sort_order=0 的内置项，不覆盖用户排序）
    db.prepare(
      'UPDATE prompt_templates SET sort_order = ? WHERE builtin_key = ? AND sort_order = 0'
    ).run(item.sortOrder, item.builtinKey)
    return 0
  }
  const id = Number(info.lastInsertRowid)
  const contentHash = `${item.builtinKey}:1`
  db.prepare(
    `INSERT INTO prompt_template_versions
      (template_id, version, title, content, variables_json, format, empty_mode, content_hash, note, rating, is_pinned, created_at)
     VALUES (?, 1, ?, ?, ?, 'markdown', 'placeholder', ?, '内置初版', NULL, 1, ?)`
  ).run(id, item.title, item.content, JSON.stringify(item.variables), contentHash, now)
  return id
}

function insertSnippet(db: Database.Database, item: BuiltinSnippet): number {
  const now = Date.now()
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO prompt_snippets
        (key, title, category, content, tags_json, builtin_key, use_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, '[]', ?, 0, ?, ?)`
    )
    .run(item.key, item.title, item.category, item.content, `builtin.${item.key}`, now, now)
  return info.changes > 0 ? 1 : 0
}

/**
 * 写入内置分类/模板/片段。幂等；force=true 时只补缺失项，不覆盖用户修改。
 */
export function seedPromptData(
  db: Database.Database,
  force = false
): { categories: number; templates: number; snippets: number } {
  const marker = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(SEED_MARKER) as
    | { value: string }
    | undefined
  if (marker && !force) return { categories: 0, templates: 0, snippets: 0 }

  let categories = 0
  const defaultId = ensureCategory(db, DEFAULT_CATEGORY, true)
  const categoryIds = new Map<string, number>([
    ['合同', ensureCategory(db, '合同', false)],
    ['办公', ensureCategory(db, '办公', false)],
    ['我的模板', defaultId]
  ])

  let templates = 0
  for (const item of TEMPLATES) {
    const categoryId = categoryIds.get(item.category) ?? defaultId
    if (insertTemplate(db, item, categoryId) > 0) templates += 1
  }
  let snippets = 0
  for (const item of SNIPPETS) snippets += insertSnippet(db, item)

  if (!marker) {
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(SEED_MARKER, '1')
  }
  if (categories === 0) categories = categoryIds.size
  return { categories, templates, snippets }
}
