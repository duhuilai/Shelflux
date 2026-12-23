const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')

const out = path.join(__dirname, '.build', 'group-order.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/group-order.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'silent'
})

const { moveGroupToIndex, moveGroupRelative } = require(out)

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    console.log('PASS', name)
    pass++
  } catch (error) {
    console.log('FAIL', name, '-', error.message)
    fail++
  }
}

const G = (id) => ({ id, name: `group-${id}`, collapsed: false })
const ids = (groups) => groups.map((group) => group.id).join(',')

ok('上移：与相邻前项交换', () => {
  const groups = [G('a'), G('b'), G('c')]
  assert.strictEqual(ids(moveGroupRelative(groups, 'b', 'a', true)), 'b,a,c')
})

ok('下移：放到相邻后项之后', () => {
  const groups = [G('a'), G('b'), G('c')]
  assert.strictEqual(ids(moveGroupRelative(groups, 'b', 'c', false)), 'a,c,b')
})

ok('拖到目标前方：源项先从原位置移除再定位', () => {
  const groups = [G('a'), G('b'), G('c'), G('d')]
  assert.strictEqual(ids(moveGroupRelative(groups, 'a', 'd', true)), 'b,c,a,d')
  assert.strictEqual(ids(moveGroupRelative(groups, 'd', 'b', true)), 'a,d,b,c')
})

ok('拖到目标后方：跨多项仍保持其余相对顺序', () => {
  const groups = [G('a'), G('b'), G('c'), G('d'), G('e')]
  assert.strictEqual(ids(moveGroupRelative(groups, 'a', 'd', false)), 'b,c,d,a,e')
  assert.strictEqual(ids(moveGroupRelative(groups, 'e', 'b', false)), 'a,b,e,c,d')
})

ok('目标相邻且结果不变时返回原数组引用', () => {
  const groups = [G('a'), G('b'), G('c')]
  assert.strictEqual(moveGroupRelative(groups, 'a', 'b', true), groups)
  assert.strictEqual(moveGroupRelative(groups, 'b', 'a', false), groups)
  assert.strictEqual(moveGroupRelative(groups, 'b', 'c', true), groups)
  assert.strictEqual(moveGroupRelative(groups, 'c', 'b', false), groups)
})

ok('自身、非法 ID 与单分组不会改变顺序', () => {
  const groups = [G('a'), G('b')]
  assert.strictEqual(moveGroupRelative(groups, 'a', 'a', true), groups)
  assert.strictEqual(moveGroupRelative(groups, 'ghost', 'a', true), groups)
  assert.strictEqual(moveGroupRelative(groups, 'a', 'ghost', false), groups)
  assert.strictEqual(moveGroupToIndex(groups, 'a', 0), groups)
  assert.strictEqual(moveGroupToIndex(groups, 'ghost', 1), groups)
  const single = [G('only')]
  assert.strictEqual(moveGroupRelative(single, 'only', 'only', true), single)
  assert.strictEqual(moveGroupToIndex(single, 'only', 0), single)
})

ok('索引移动会钳制越界值并保留对象引用', () => {
  const groups = [G('a'), G('b'), G('c')]
  const first = groups[0]
  const moved = moveGroupToIndex(groups, 'a', 99)
  assert.strictEqual(ids(moved), 'b,c,a')
  assert.strictEqual(moved[2], first)
  assert.strictEqual(ids(moveGroupToIndex(groups, 'c', -10)), 'c,a,b')
  assert.strictEqual(moveGroupToIndex(groups, 'b', Number.NaN), groups)
  assert.strictEqual(moveGroupToIndex(groups, 'ghost', 0), groups)
})

ok('不修改输入数组，连续调整后仍包含全部分组', () => {
  const groups = [G('a'), G('b'), G('c'), G('d')]
  const snapshot = ids(groups)
  let next = moveGroupRelative(groups, 'd', 'a', true)
  next = moveGroupRelative(next, 'a', 'c', false)
  next = moveGroupToIndex(next, 'b', 0)
  assert.strictEqual(ids(groups), snapshot)
  assert.deepStrictEqual(next.map((group) => group.id).sort(), ['a', 'b', 'c', 'd'])
  assert.strictEqual(ids(next), 'b,d,c,a')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
