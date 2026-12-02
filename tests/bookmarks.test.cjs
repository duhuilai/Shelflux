const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')

const out = path.join(__dirname, '.build', 'bookmarks.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/bookmarks.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  alias: { '@': path.join(__dirname, '..', 'src') }
})
const { moveBookmark, renameBookmark } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const list = [
  { id: 'a', name: 'A', side: 'remote', path: '/a' },
  { id: 'b', name: 'B', side: 'remote', path: '/b' },
  { id: 'c', name: 'C', side: 'local', path: '/c' }
]
const ids = (l) => l.map((x) => x.id).join('')

ok('下移一位', () => assert.strictEqual(ids(moveBookmark(list, 'a', 1)), 'bac'))
ok('上移一位', () => assert.strictEqual(ids(moveBookmark(list, 'c', -1)), 'acb'))
ok('首位上移越界 → 原样', () => assert.strictEqual(moveBookmark(list, 'a', -1), list))
ok('末位下移越界 → 原样', () => assert.strictEqual(moveBookmark(list, 'c', 1), list))
ok('未知 id → 原样', () => assert.strictEqual(moveBookmark(list, 'zz', 1), list))
ok('不修改原数组（不可变）', () => {
  const before = ids(list)
  moveBookmark(list, 'a', 1)
  assert.strictEqual(ids(list), before)
})
ok('重命名命中项', () => {
  const next = renameBookmark(list, 'b', '  备份目录  ')
  assert.strictEqual(next[1].name, '备份目录')
  assert.strictEqual(next[0].name, 'A')
})
ok('空名忽略（原样返回）', () => {
  assert.strictEqual(renameBookmark(list, 'b', '   '), list)
})
ok('名称截断到 80 字符', () => {
  const next = renameBookmark(list, 'a', 'x'.repeat(200))
  assert.strictEqual(next[0].name.length, 80)
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)