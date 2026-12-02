const path = require('path')
const assert = require('assert')

// pane 树纯操作（§2.3 分屏）：现场编译 src/lib/pane-tree.ts
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'pane-tree.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/pane-tree.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  absWorkingDir: path.join(__dirname, '..')
})
const {
  makeLeaf, makeSplit, splitLeaf, removeLeaf, nextLeafId, setRatio,
  leavesOf, paneCount, findLeaf, patchLeaf, rectsOf, canSplit, ratioFromPointer,
  PANE_DIVIDER, MIN_PANE_W, MIN_PANE_H, MIN_WINDOW_W, RATIO_MIN, RATIO_MAX
} = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const ids = (node) => leavesOf(node).map((l) => l.id)

ok('makeLeaf/splitLeaf：叶子一分为二，新 pane 落后半侧（垂直）', () => {
  const root = makeLeaf('a')
  const next = splitLeaf(root, 'a', 'vertical', 'b', 's1')
  assert.strictEqual(next.kind, 'split')
  assert.strictEqual(next.direction, 'vertical')
  assert.deepStrictEqual(ids(next), ['a', 'b'])
  assert.strictEqual(next.children[1].id, 'b')
})

ok('splitLeaf：嵌套分割定位到目标叶子，其余子树引用不变', () => {
  let root = splitLeaf(makeLeaf('a'), 'a', 'vertical', 'b', 's1')
  const leftBefore = root.children[0]
  root = splitLeaf(root, 'b', 'horizontal', 'c', 's2')
  assert.deepStrictEqual(ids(root), ['a', 'b', 'c'])
  assert.strictEqual(root.children[0], leftBefore, '未触碰的兄弟子树保持引用相等（不可变更新）')
  assert.strictEqual(paneCount(root), 3)
})

ok('splitLeaf：paneId 不存在返回原树引用', () => {
  const root = makeLeaf('a')
  assert.strictEqual(splitLeaf(root, 'ghost', 'vertical', 'b', 's1'), root)
})

ok('removeLeaf：父分割被兄弟子树收缩替换，nextFocus=兄弟首叶', () => {
  let root = splitLeaf(makeLeaf('a'), 'a', 'vertical', 'b', 's1')
  root = splitLeaf(root, 'b', 'horizontal', 'c', 's2')
  // 关闭 c：s2 收缩为 b
  const r = removeLeaf(root, 'c')
  assert.deepStrictEqual(ids(r.root), ['a', 'b'])
  assert.strictEqual(r.root.kind, 'split')
  assert.strictEqual(r.nextFocus, 'b')
  // 关闭 a：根分割收缩为另一侧子树
  const r2 = removeLeaf(root, 'a')
  assert.deepStrictEqual(ids(r2.root), ['b', 'c'])
  assert.strictEqual(r2.nextFocus, 'b')
})

ok('removeLeaf：唯一叶子返回 null（调用方走关闭页签）', () => {
  const r = removeLeaf(makeLeaf('a'), 'a')
  assert.strictEqual(r.root, null)
  assert.strictEqual(r.nextFocus, null)
})

ok('removeLeaf：不在树中的 id → 原树引用 + 原焦点', () => {
  const root = makeLeaf('a')
  const r = removeLeaf(root, 'ghost')
  assert.strictEqual(r.root, root)
  assert.strictEqual(r.nextFocus, 'a')
})

ok('nextLeafId：⌘]/⌘[ 按视觉顺序循环', () => {
  let root = splitLeaf(makeLeaf('a'), 'a', 'vertical', 'b', 's1')
  root = splitLeaf(root, 'b', 'vertical', 'c', 's2')
  assert.strictEqual(ids(root).join(''), 'abc')
  assert.strictEqual(nextLeafId(root, 'a', 1), 'b')
  assert.strictEqual(nextLeafId(root, 'c', 1), 'a', '末尾 → 回绕')
  assert.strictEqual(nextLeafId(root, 'a', -1), 'c', '开头 ← 回绕')
  assert.strictEqual(nextLeafId(root, 'ghost', 1), 'a')
})

ok('setRatio：按 split id 更新并钳制 0.1–0.9', () => {
  let root = splitLeaf(makeLeaf('a'), 'a', 'vertical', 'b', 's1')
  root = splitLeaf(root, 'a', 'vertical', 'c', 's2')
  const r1 = setRatio(root, 's1', 0.7)
  assert.ok(r1 !== root, '命中的分割线被替换为新引用')
  assert.strictEqual(setRatio(root, 'ghost', 0.5), root)
  const clampedHi = setRatio(root, root.id, 1.5)
  assert.strictEqual(clampedHi.ratio, RATIO_MAX)
  const clampedLo = setRatio(root, root.id, -3)
  assert.strictEqual(clampedLo.ratio, RATIO_MIN)
  const nanSafe = setRatio(root, root.id, NaN)
  assert.strictEqual(nanSafe.ratio, 0.5, '非有限值回落默认 0.5')
})

ok('patchLeaf：外观覆盖写到指定叶子', () => {
  let root = splitLeaf(makeLeaf('a'), 'a', 'vertical', 'b', 's1')
  root = patchLeaf(root, 'b', { cursorStyle: 'bar', colorScheme: 'solarized' })
  assert.strictEqual(findLeaf(root, 'b').cursorStyle, 'bar')
  assert.strictEqual(findLeaf(root, 'a').cursorStyle, undefined)
  assert.strictEqual(patchLeaf(root, 'ghost', { cursorStyle: 'bar' }), root)
})

ok('rectsOf：比例数学含分割线占位，铺满不重叠', () => {
  const root = makeSplit('vertical', makeLeaf('a'), makeLeaf('b'), 's1', 0.5)
  const rs = rectsOf(root, 1000, 600)
  assert.strictEqual(rs.a.w, 1000 * 0.5 - PANE_DIVIDER / 2)
  assert.strictEqual(rs.b.x, rs.a.w + PANE_DIVIDER)
  assert.strictEqual(rs.b.w, 1000 - rs.a.w - PANE_DIVIDER)
  assert.strictEqual(rs.b.h, 600)
})

ok('canSplit：窗口 <900 一律禁止（MIN_WINDOW_W）', () => {
  assert.strictEqual(canSplit({ winW: MIN_WINDOW_W - 1, paneW: 2000, paneH: 2000 }, 'vertical'), false)
  assert.strictEqual(canSplit({ winW: MIN_WINDOW_W, paneW: 2000, paneH: 2000 }, 'vertical'), true)
})

ok('canSplit：分割后任一侧低于最小宽/高禁止', () => {
  // 垂直：floor(paneW/2)-4 ≥ 280 才允许
  assert.strictEqual(canSplit({ winW: 1600, paneW: 2 * (MIN_PANE_W + PANE_DIVIDER) - 1, paneH: 800 }, 'vertical'), false)
  assert.strictEqual(canSplit({ winW: 1600, paneW: 2 * (MIN_PANE_W + PANE_DIVIDER), paneH: 800 }, 'vertical'), true)
  assert.strictEqual(canSplit({ winW: 1600, paneW: 1000, paneH: MIN_PANE_H - 1 }, 'vertical'), false)
  // 水平：floor(paneH/2)-4 ≥ 160
  assert.strictEqual(canSplit({ winW: 1600, paneW: 1000, paneH: 2 * (MIN_PANE_H + PANE_DIVIDER) }, 'horizontal'), true)
  assert.strictEqual(canSplit({ winW: 1600, paneW: MIN_PANE_W - 1, paneH: 1000 }, 'horizontal'), false)
})

ok('ratioFromPointer：坐标换算 + 钳制 + 非法尺寸回落', () => {
  assert.strictEqual(ratioFromPointer('vertical', 300, 100, 400), 0.5)
  assert.strictEqual(ratioFromPointer('vertical', 0, 100, 400), RATIO_MIN)
  assert.strictEqual(ratioFromPointer('horizontal', 900, 100, 400), RATIO_MAX)
  assert.strictEqual(ratioFromPointer('vertical', 10, 0, 0), 0.5)
  assert.strictEqual(ratioFromPointer('vertical', NaN, 0, 100), 0.5)
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
