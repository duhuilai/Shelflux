const path = require('path')
const assert = require('assert')

// 现场编译 toast store（zustand 直接可跑，无需 React 渲染）
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'toast-store.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/stores/toast-store.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  absWorkingDir: path.join(__dirname, '..'),
  logLevel: 'silent'
})
const { useToastStore, truncate } = require(out)

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    console.log('PASS', name)
    pass++
  } catch (e) {
    console.log('FAIL', name, '-', e.message)
    fail++
  }
}

const state = () => useToastStore.getState()
const reset = () => {
  const ids = state().items.map((t) => t.id)
  for (const id of ids) state().dismiss(id)
}

ok('连续提示最多保留 4 条，保留最新的', () => {
  reset()
  for (let i = 0; i < 7; i++) state().push('info', `t${i}`)
  const items = state().items
  assert.strictEqual(items.length, 4)
  assert.deepStrictEqual(items.map((t) => t.title), ['t3', 't4', 't5', 't6'])
})

ok('提示级联保留级别与详情', () => {
  reset()
  state().push('error', '移动未全部完成', '已移动 1 项，失败 1 项')
  const t = state().items[0]
  assert.strictEqual(t.level, 'error')
  assert.strictEqual(t.detail, '已移动 1 项，失败 1 项')
})

ok('dismiss 只移除指定条目', () => {
  reset()
  state().push('success', 'a')
  state().push('warn', 'b')
  const first = state().items[0]
  state().dismiss(first.id)
  assert.deepStrictEqual(state().items.map((t) => t.title), ['b'])
})

ok('truncate 超长名称加省略号', () => {
  assert.strictEqual(truncate('abcdef', 4), 'abcd…')
  assert.strictEqual(truncate('abc', 4), 'abc')
})

if (fail) {
  console.error(`\n✖ toast-store: ${fail} failed`)
  process.exit(1)
}
console.log(`\n${pass} passed, 0 failed`)
// push 会注册 4s 自动消失定时器，测试结束不等它
process.exit(0)
