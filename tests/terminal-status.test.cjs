const Module = require('module')
const path = require('path')
const assert = require('assert')

// 纯前端模块，直接用 esbuild 现场编译为 CJS 后加载
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'terminal-status.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/terminal-status.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
})
const m = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

ok('断开态必须展示重连浮层', () => assert.strictEqual(m.shouldShowReconnect('closed'), true))
ok('失败态必须展示重连浮层', () => assert.strictEqual(m.shouldShowReconnect('error'), true))
ok('连接中/已连接不展示浮层', () => {
  assert.strictEqual(m.shouldShowReconnect('connecting'), false)
  assert.strictEqual(m.shouldShowReconnect('connected'), false)
})
ok('浮层标题区分失败与断开', () => {
  assert.strictEqual(m.reconnectTitle('error'), '连接失败')
  assert.strictEqual(m.reconnectTitle('closed'), '连接已关闭')
})
ok('顶部状态文案完整', () => {
  assert.strictEqual(m.statusLabel('connecting'), '连接中...')
  assert.strictEqual(m.statusLabel('connected'), '已连接')
  assert.strictEqual(m.statusLabel('error'), '连接失败')
  assert.strictEqual(m.statusLabel('closed'), '已断开')
})
ok('断开提示包含重连指引与快捷键', () => {
  assert(/重新连接/.test(m.CLOSED_HINT))
  assert(/Ctrl\/Cmd\+R/.test(m.CLOSED_HINT))
})
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
