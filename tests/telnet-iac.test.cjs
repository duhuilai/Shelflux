#!/usr/bin/env node
const assert = require('assert')
const path = require('path')
const fs = require('fs')
const esbuild = require('esbuild')

const out = path.join(__dirname, '.build', 'telnet-iac.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'electron/services/telnet-iac.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'silent'
})
const { TelnetCodec } = require(out)

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    console.log('PASS', name)
    pass++
  } catch (err) {
    console.log('FAIL', name, '-', err.message)
    fail++
  }
}

const IAC = 255
const SE = 240
const SB = 250
const WILL = 251
const WONT = 252
const DO = 253
const DONT = 254
const bytes = (...v) => Buffer.from(v)

ok('普通数据直通，IAC IAC 还原为单个 0xFF', () => {
  const c = new TelnetCodec()
  const out = c.decode(bytes(65, IAC, IAC, 66))
  assert.deepStrictEqual(out.data, bytes(65, 255, 66))
  assert.strictEqual(out.replies.length, 0)
})

ok('WILL/DO 被拒绝，WONT/DONT 不回复，跨 chunk 状态保持', () => {
  const c = new TelnetCodec()
  const a = c.decode(bytes(IAC, WILL))
  assert.strictEqual(a.data.length, 0)
  assert.strictEqual(a.replies.length, 0)
  const b = c.decode(bytes(1, IAC, DO, 3, IAC, WONT, 5, IAC, DONT, 34, 65))
  assert.deepStrictEqual(b.replies, bytes(IAC, DONT, 1, IAC, WONT, 3))
  assert.deepStrictEqual(b.data, bytes(65))
})

ok('子协商整段过滤，包含跨 chunk 的 IAC SE 与转义 0xFF', () => {
  const c = new TelnetCodec()
  assert.deepStrictEqual(c.decode(bytes(65, IAC, SB, 24, 1, IAC)).data, bytes(65))
  assert.deepStrictEqual(c.decode(bytes(IAC, 24, IAC)).data, Buffer.alloc(0))
  const out = c.decode(bytes(SE, 66))
  assert.deepStrictEqual(out.data, bytes(66))
  assert.strictEqual(out.replies.length, 0)
})

ok('单字节 Telnet 命令不进入终端输出', () => {
  const c = new TelnetCodec()
  const out = c.decode(bytes(65, IAC, 249, IAC, 241, 66))
  assert.deepStrictEqual(out.data, bytes(65, 66))
})

ok('发送方向转义 0xFF，普通文本原样发送', () => {
  const c = new TelnetCodec()
  assert.deepStrictEqual(c.encode('echo ok'), Buffer.from('echo ok'))
  assert.deepStrictEqual(c.encode(Buffer.from([1, 255, 2])), Buffer.from([1, 255, 255, 2]))
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
