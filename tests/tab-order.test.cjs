const path = require('path')
const assert = require('assert')

// 纯前端模块，直接用 esbuild 现场编译为 CJS 后加载
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'tab-order.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/tab-order.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
})
const { pinnedCount, applyPin, moveTab } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const T = (id, pinned) => ({ id, pinned: !!pinned })
const ids = (tabs) => tabs.map((t) => t.id).join(',')

ok('pinnedCount 只统计前导固定区', () => {
  assert.strictEqual(pinnedCount([T('a', true), T('b', true), T('c'), T('d', true)]), 2)
  assert.strictEqual(pinnedCount([T('a'), T('b', true)]), 0)
  assert.strictEqual(pinnedCount([]), 0)
})

ok('固定页签移到固定区末尾（最左区域）', () => {
  // 输入满足不变量：固定页签始终在前
  const tabs = [T('b', true), T('a'), T('c'), T('d')]
  const next = applyPin(tabs, 'd', true)
  assert.strictEqual(ids(next), 'b,d,a,c')
  assert.strictEqual(next[1].pinned, true)
})

ok('取消固定移到自由区最前', () => {
  const tabs = [T('a', true), T('b', true), T('c'), T('d')]
  const next = applyPin(tabs, 'a', false)
  assert.strictEqual(ids(next), 'b,a,c,d')
  assert.strictEqual(next[1].pinned, false)
})

ok('未知 id 的固定操作原样返回', () => {
  const tabs = [T('a'), T('b')]
  assert.strictEqual(applyPin(tabs, 'ghost', true), tabs)
})

ok('自由页签正常拖拽排序', () => {
  const tabs = [T('a'), T('b'), T('c'), T('d')]
  assert.strictEqual(ids(moveTab(tabs, 'd', 1)), 'a,d,b,c')
  assert.strictEqual(ids(moveTab(tabs, 'a', 3)), 'b,c,d,a')
})

ok('固定页签不能拖出固定区（钳制）', () => {
  const tabs = [T('a', true), T('b', true), T('c'), T('d')]
  const next = moveTab(tabs, 'a', 3)
  assert.strictEqual(ids(next), 'b,a,c,d')
  assert.strictEqual(pinnedCount(next), 2)
})

ok('自由页签不能拖入固定区（钳制）', () => {
  const tabs = [T('a', true), T('b'), T('c'), T('d')]
  const next = moveTab(tabs, 'c', 0)
  assert.strictEqual(ids(next), 'a,c,b,d')
  assert.strictEqual(pinnedCount(next), 1)
})

ok('固定区内部可互相排序', () => {
  const tabs = [T('a', true), T('b', true), T('c', true), T('d')]
  assert.strictEqual(ids(moveTab(tabs, 'c', 0)), 'c,a,b,d')
})

ok('原地移动/未知 id/单页签返回原数组', () => {
  const tabs = [T('a'), T('b'), T('c')]
  assert.strictEqual(moveTab(tabs, 'b', 1), tabs)
  assert.strictEqual(moveTab(tabs, 'ghost', 0), tabs)
  const single = [T('a')]
  assert.strictEqual(moveTab(single, 'a', 0), single)
})

ok('任意操作后固定区始终在前（不变量）', () => {
  let tabs = [T('a'), T('b'), T('c'), T('d'), T('e')]
  tabs = applyPin(tabs, 'c', true)
  tabs = applyPin(tabs, 'e', true)
  tabs = moveTab(tabs, 'e', 99)
  tabs = moveTab(tabs, 'a', 0)
  tabs = applyPin(tabs, 'c', false)
  const pins = pinnedCount(tabs)
  assert.strictEqual(pins, 1)
  assert.strictEqual(tabs[0].id, 'e')
  assert.ok(tabs.slice(1).every((t) => !t.pinned))
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)