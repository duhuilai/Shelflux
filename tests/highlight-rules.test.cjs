const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'highlight-rules.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/highlight-rules.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  alias: { '@': path.join(__dirname, '..', 'src') }
})
const {
  compileHighlightRules, matchHighlightRule, sanitizeHighlightRules,
  validateHighlightPattern, newHighlightRule, moveHighlightRule, HIGHLIGHT_COLORS
} = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const rule = (over = {}) => ({
  id: over.id || 'r1', pattern: 'error', color: 'red', regex: false, enabled: true, ...over
})

ok('字面量关键字不区分大小写', () => {
  const rules = compileHighlightRules([rule()])
  assert.ok(matchHighlightRule('ERROR: disk full', rules))
  assert.ok(matchHighlightRule('request Error', rules))
})

ok('字面量中的正则元字符按普通字符处理', () => {
  const rules = compileHighlightRules([rule({ pattern: 'a+b' })])
  assert.ok(matchHighlightRule('x a+b y', rules))
  assert.strictEqual(matchHighlightRule('aaab', rules), null)
})

ok('正则模式命中并忽略大小写', () => {
  const rules = compileHighlightRules([rule({ pattern: 'err(or)?\\s+\\d+', regex: true })])
  assert.ok(matchHighlightRule('ERROR 502', rules))
})

ok('非法正则被跳过而不是抛错', () => {
  const rules = compileHighlightRules([rule({ id: 'bad', pattern: '([', regex: true }), rule({ id: 'ok' })])
  assert.strictEqual(rules.length, 1)
  assert.strictEqual(rules[0].rule.id, 'ok')
})

ok('禁用规则与全局关闭都不生效', () => {
  assert.strictEqual(compileHighlightRules([rule({ enabled: false })]).length, 0)
  assert.strictEqual(compileHighlightRules([rule()], false).length, 0)
})

ok('首条命中生效（顺序稳定）', () => {
  const rules = compileHighlightRules([
    rule({ id: 'first', pattern: 'fail', color: 'amber' }),
    rule({ id: 'second', pattern: 'error', color: 'red' })
  ])
  assert.strictEqual(matchHighlightRule('error and fail', rules).rule.id, 'first')
})

ok('空文本不匹配', () => {
  assert.strictEqual(matchHighlightRule('', compileHighlightRules([rule()])), null)
})

ok('校验给出可执行错误文案', () => {
  assert.strictEqual(validateHighlightPattern({ pattern: '  ', regex: false }).ok, false)
  const bad = validateHighlightPattern({ pattern: '([', regex: true })
  assert.strictEqual(bad.ok, false)
  assert.ok(bad.error.includes('正则无效'))
})

ok('持久化清洗：去空/去重/拒非法色', () => {
  const outRules = sanitizeHighlightRules([
    rule(),
    rule(),
    rule({ id: 'blank', pattern: '   ' }),
    rule({ id: 'badcolor', color: 'pink' }),
    rule({ id: 'ok2', pattern: 'warn', color: 'amber', regex: true })
  ])
  assert.deepStrictEqual(outRules.map((r) => r.id), ['r1', 'ok2'])
  assert.strictEqual(outRules[1].regex, true)
})

ok('持久化清洗：非数组回退空列表', () => {
  assert.deepStrictEqual(sanitizeHighlightRules(null), [])
  assert.deepStrictEqual(sanitizeHighlightRules({}), [])
})

ok('新规则默认启用且 id 唯一', () => {
  const a = newHighlightRule()
  const b = newHighlightRule()
  assert.ok(a.id && b.id && a.id !== b.id)
  assert.strictEqual(a.enabled, true)
})

ok('规则可上移/下移调整优先级，且越界不变', () => {
  const rules = [rule({ id: 'a' }), rule({ id: 'b' }), rule({ id: 'c' })]
  assert.deepStrictEqual(moveHighlightRule(rules, 'c', -1).map((r) => r.id), ['a', 'c', 'b'])
  assert.deepStrictEqual(moveHighlightRule(rules, 'a', 1).map((r) => r.id), ['b', 'a', 'c'])
  assert.deepStrictEqual(moveHighlightRule(rules, 'a', -1).map((r) => r.id), ['a', 'b', 'c'])
  assert.deepStrictEqual(moveHighlightRule(rules, 'missing', 1), rules)
})

ok('六种语义色在亮暗主题都有前景与背景', () => {
  for (const c of Object.keys(HIGHLIGHT_COLORS)) {
    const p = HIGHLIGHT_COLORS[c]
    for (const mode of ['dark', 'light']) {
      assert.match(p[mode].fg, /^#[0-9a-f]{6}$/i)
      assert.match(p[mode].bg, /^#[0-9a-f]{6}$/i)
      assert.notStrictEqual(p[mode].fg, p[mode].bg)
    }
  }
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
