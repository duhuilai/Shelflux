const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')

const out = path.join(__dirname, '.build', 'errors.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/errors.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  alias: { '@': path.join(__dirname, '..', 'src') }
})
const { friendlyNetError } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

ok('ECONNRESET → 可执行文案（含本地网络与端口转发提示）', () => {
  const msg = friendlyNetError("Error invoking remote method 'ssh_shell_connect': Error: read ECONNRESET")
  assert.ok(/ECONNRESET/.test(msg))
  assert.ok(/本地网络/.test(msg))
  assert.ok(/AllowTcpForwarding|端口转发/.test(msg))
})

ok('主机密钥变更 → 提示删除对应记录（不泄露原始错误细节为唯一信息）', () => {
  const msg = friendlyNetError('Host denied (verification failed)')
  assert.ok(/主机密钥/.test(msg))
  assert.ok(/设置 → 安全/.test(msg))
})

ok('认证失败 → 检查用户名/密码/私钥', () => {
  const msg = friendlyNetError('All configured authentication methods failed')
  assert.ok(/认证失败/.test(msg))
  assert.ok(/用户名|密码|私钥/.test(msg))
})

ok('未知错误原样保留（不吞信息）', () => {
  assert.match(friendlyNetError('some weird failure'), /some weird failure/)
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)