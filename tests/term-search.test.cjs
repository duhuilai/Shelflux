const path = require('path')
const assert = require('assert')

// 纯前端模块，直接用 esbuild 现场编译为 CJS 后加载
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'term-search.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/term-search.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
})
const { escapeRegExp, buildSearchRegex, logicalLines, countBufferMatches, serializeScrollback } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

// 最小 IBuffer 桩：lines = [{ text, wrapped? }]
function makeBuffer(lines) {
  return {
    length: lines.length,
    getLine(i) {
      const l = lines[i]
      if (!l) return undefined
      return { translateToString: () => l.text, isWrapped: !!l.wrapped }
    }
  }
}
const L = (text, wrapped) => ({ text, wrapped })

ok('escapeRegExp 转义全部元字符', () => {
  assert.strictEqual(escapeRegExp('a.b*c'), 'a\\.b\\*c')
  assert.strictEqual(escapeRegExp('[x](y)'), '\\[x\\]\\(y\\)')
})

ok('字面量模式：点号不匹配任意字符', () => {
  const r = buildSearchRegex('a.b', { caseSensitive: false, regex: false })
  assert.strictEqual(r.ok, true)
  assert.ok(r.re.test('a.b'))
  r.re.lastIndex = 0
  assert.ok(!r.re.test('axb'))
})

ok('默认大小写不敏感，Aa 开启后敏感', () => {
  const ci = buildSearchRegex('ERROR', { caseSensitive: false, regex: false })
  assert.ok(ci.ok && ci.re.test('error'))
  const cs = buildSearchRegex('ERROR', { caseSensitive: true, regex: false })
  assert.ok(cs.ok && !cs.re.test('error'))
})

ok('正则模式：err|warn 可用', () => {
  const r = buildSearchRegex('err|warn', { caseSensitive: false, regex: true })
  assert.strictEqual(r.ok, true)
  assert.ok(r.re.test('WARN'))
  r.re.lastIndex = 0
  assert.ok(r.re.test('error'))
})

ok('非法正则返回错误而非抛出', () => {
  const r = buildSearchRegex('[', { caseSensitive: false, regex: true })
  assert.strictEqual(r.ok, false)
  assert.ok(typeof r.error === 'string' && r.error.length > 0)
})

ok('空搜索词返回错误', () => {
  assert.strictEqual(buildSearchRegex('', { caseSensitive: false, regex: false }).ok, false)
})

ok('logicalLines 合并折行', () => {
  const buf = makeBuffer([L('hello '), L('world', true), L('next')])
  assert.deepStrictEqual(logicalLines(buf), ['hello world', 'next'])
})

ok('countBufferMatches 跨行统计（大小写不敏感）', () => {
  const buf = makeBuffer([L('error one'), L('Error two'), L('ok')])
  const r = buildSearchRegex('error', { caseSensitive: false, regex: false })
  assert.strictEqual(countBufferMatches(buf, r.re), 2)
})

ok('countBufferMatches 折行内的匹配不漏计', () => {
  const buf = makeBuffer([L('hello '), L('world', true)])
  const r = buildSearchRegex('hello world', { caseSensitive: false, regex: false })
  assert.strictEqual(countBufferMatches(buf, r.re), 1)
})

ok('零宽匹配（a*）不死循环', () => {
  const buf = makeBuffer([L('bbb')])
  const r = buildSearchRegex('a*', { caseSensitive: false, regex: true })
  assert.strictEqual(countBufferMatches(buf, r.re), 4)
})

ok('serializeScrollback 合并折行并去掉尾部空行', () => {
  const buf = makeBuffer([L('line1'), L('part-', false), L('joined', true), L(''), L('   ')])
  assert.strictEqual(serializeScrollback(buf), 'line1\npart-joined\n')
})

ok('空缓冲区导出为空字符串', () => {
  assert.strictEqual(serializeScrollback(makeBuffer([])), '')
  assert.strictEqual(serializeScrollback(makeBuffer([L(''), L('')]))  , '')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)