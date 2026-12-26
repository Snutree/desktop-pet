/**
 * 模板库共享引擎单测（node 运行，不需要 Electron）
 *
 * 用法：npm run test:prompt
 * 通过 esbuild 把 src/shared/prompts/index.ts 打成临时 CJS 再断言，
 * 避免引入 vitest/tsx 之类的新测试框架。
 */
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const dir = await mkdtemp(path.join(tmpdir(), 'lingxi-prompt-test-'))
const bundle = path.join(dir, 'prompts.cjs')
let failed = 0

function assert(condition, message) {
  if (condition) {
    console.log(`ok - ${message}`)
  } else {
    failed += 1
    console.error(`FAIL - ${message}`)
  }
}

try {
  await build({
    entryPoints: [path.resolve('src/shared/prompts/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundle,
    logLevel: 'silent'
  })
  const {
    toChineseAmount,
    formatDateCn,
    parseTemplate,
    renderTemplate,
    collectVariableNames,
    mergeVariables,
    lintTemplate,
    renderHighlightHtml
  } = require(bundle)

  // 人民币大写
  assert(toChineseAmount('0') === '零元整', 'rmb 0')
  assert(toChineseAmount('0.5') === '伍角', 'rmb 0.5')
  assert(toChineseAmount('100') === '壹佰元整', 'rmb 100')
  assert(toChineseAmount('1001') === '壹仟零壹元整', 'rmb 1001')
  assert(toChineseAmount('10010') === '壹万零壹拾元整', 'rmb 10010')
  assert(toChineseAmount('100000000') === '壹亿元整', 'rmb 1e8')
  assert(
    toChineseAmount('123456789.01') === '壹亿贰仟叁佰肆拾伍万陆仟柒佰捌拾玖元零壹分',
    'rmb decimal'
  )
  assert(toChineseAmount('abc') === '', 'rmb invalid')

  // 日期
  assert(formatDateCn('2026-11-14') === '2026年11月14日', 'date cn')

  // 解析
  const parsed = parseTemplate('{{#if a}}A{{else}}B{{/if}} {{> clause_x}} {{name:默认}}')
  assert(parsed.errors.length === 0, 'parse valid template')
  assert(parsed.variables.includes('a') && parsed.variables.includes('name'), 'parse variables')
  assert(parsed.snippets.includes('clause_x'), 'parse snippet key')
  const broken = parseTemplate('{{#if a}}x')
  assert(broken.errors.some((message) => message.includes('未闭合')), 'parse unclosed if')

  const variables = [
    { key: 'name', label: '姓名', type: 'text', required: true },
    { key: 'amount', label: '金额', type: 'currency' },
    { key: 'amount_cn', label: '大写', type: 'derived', derive: { from: 'amount', fn: 'rmb' } },
    { key: 'has_x', label: '含 X', type: 'checkbox' }
  ]
  const snippets = {
    clause_x: '条款：{{name}} / {{amount}} / {{amount_cn}}',
    clause_cond: '{{#if has_x}}有{{else}}无{{/if}}'
  }
  const source =
    '甲方：{{name}}\n金额：{{amount}}（{{amount_cn}}）\n{{#if has_x}}{{> clause_x}}{{else}}不含{{/if}}\n{{> clause_cond}}\n\\{{literal}}'
  const rendered = renderTemplate(source, {
    values: { name: '甲公司', amount: '1000', has_x: true },
    variables,
    snippets
  })
  assert(!/\{\{(name|amount|amount_cn|has_x)\}\}/.test(rendered.text), 'render no unresolved braces')
  assert(rendered.text.includes('壹仟元整'), 'render derived rmb')
  assert(rendered.text.includes('条款：甲公司'), 'render snippet')
  assert(rendered.text.includes('有'), 'render nested conditional')
  assert(rendered.text.includes('{{literal}}'), 'render escape')
  assert(rendered.errors.length === 0, 'render no errors')
  assert(rendered.stats.chars > 0 && rendered.stats.tokens > 0, 'render stats')

  const missing = renderTemplate('你好 {{name}} {{unknown}}', {
    values: {},
    variables
  })
  assert(missing.text.includes('【待填写：姓名】'), 'render placeholder')
  assert(missing.text.includes('【待填写：unknown】'), 'render unknown placeholder')
  assert(missing.missing.includes('name') && missing.missing.includes('unknown'), 'render missing list')

  const keep = renderTemplate('{{name}}', { values: {}, variables, emptyMode: 'keep' })
  assert(keep.text === '{{name}}', 'render emptyMode keep')
  const remove = renderTemplate('A{{name}}B', { values: {}, variables, emptyMode: 'remove' })
  assert(remove.text === 'AB', 'render emptyMode remove')

  const condition = renderTemplate('{{#if flag}}Y{{else}}N{{/if}}', {
    values: { flag: false }
  })
  assert(condition.text === 'N', 'render false condition')
  const nested = renderTemplate('{{#if a}}{{#if b}}AB{{else}}A{{/if}}{{else}}N{{/if}}', {
    values: { a: true, b: false }
  })
  assert(nested.text === 'A', 'render nested condition')

  const vars = collectVariableNames(source, snippets)
  assert(vars.includes('name') && vars.includes('amount') && vars.includes('has_x'), 'collect vars')
  const merged = mergeVariables('{{new_var}}', variables, snippets)
  assert(merged.some((variable) => variable.key === 'new_var'), 'merge auto variable')

  const issues = lintTemplate('{{#if a}}x', variables, snippets, { category: '合同' })
  assert(issues.some((issue) => issue.level === 'error'), 'lint parse error')
  const contractIssues = lintTemplate('你好 {{name}}', variables, snippets, { category: '合同' })
  assert(contractIssues.some((issue) => issue.message.includes('违约责任')), 'lint contract hint')

  const html = renderHighlightHtml('\u0001值\u0002 \u0003缺\u0004')
  assert(html.includes('<mark>值</mark>') && html.includes('prompt-miss'), 'highlight html')
} catch (error) {
  failed += 1
  console.error(error)
} finally {
  await rm(dir, { recursive: true, force: true })
}

if (failed > 0) {
  console.error(`\n${failed} checks failed`)
  process.exitCode = 1
} else {
  console.log('\nall prompt engine checks passed')
}
