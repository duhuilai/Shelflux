const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')

const out = path.join(__dirname, '.build', 'term-theme.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/term-theme.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  alias: { '@': path.join(__dirname, '..', 'src') }
})
const { buildTermTheme } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

ok('浅色主题默认前景为深色 #24292f（Sand 可比）', () => {
  assert.strictEqual(buildTermTheme({ dark: false }).foreground, '#24292f')
})

ok('深色主题默认前景为浅色 #e6edf3', () => {
  assert.strictEqual(buildTermTheme({ dark: true }).foreground, '#e6edf3')
})

ok('空串前景 = 跟随主题（P1 回归）', () => {
  assert.strictEqual(buildTermTheme({ dark: false, foreground: '' }).foreground, '#24292f')
  assert.strictEqual(buildTermTheme({ dark: true, foreground: '' }).foreground, '#e6edf3')
})

ok('自定义前景色优先于主题默认', () => {
  assert.strictEqual(buildTermTheme({ dark: false, foreground: '#123456' }).foreground, '#123456')
  assert.strictEqual(buildTermTheme({ dark: true, foreground: '#123456' }).foreground, '#123456')
})

ok('背景 transparent 不覆盖主题底色', () => {
  assert.strictEqual(buildTermTheme({ dark: false, background: 'transparent' }).background, undefined)
  assert.strictEqual(buildTermTheme({ dark: false, background: '#000000' }).background, '#000000')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)