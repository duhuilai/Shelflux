const Module = require('module')
const path = require('path')
const fs = require('fs')
const assert = require('assert')

// run.cjs 打包真实 known-hosts.ts；electron 的 app.getPath 走测试桩
const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron-session.cjs')
  return origResolve.call(this, request, ...args)
}
const kh = require(path.join(BUILD, 'known-hosts-real.cjs'))

const DATA_DIR = '/tmp/shelflux-test-userdata'
const FILE = path.join(DATA_DIR, 'known_hosts.json')
fs.mkdirSync(DATA_DIR, { recursive: true })
try { fs.unlinkSync(FILE) } catch { /* ignore */ }

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const fp = (s) => 'SHA256:' + s

ok('同 IP 不同账号分别落盘（核心修复）', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.1.0.5', port: 22, username: 'alice', keyType: 'ssh-ed25519', fingerprint: fp('A') })
  kh.trustHost({ host: '10.1.0.5', port: 22, username: 'bob', keyType: 'ssh-ed25519', fingerprint: fp('B') })
  const list = kh.knownHostsFor('10.1.0.5', 22)
  assert.strictEqual(list.length, 2)
  assert.strictEqual(kh.findKnownHost('10.1.0.5', 22, 'alice').fingerprint, fp('A'))
  assert.strictEqual(kh.findKnownHost('10.1.0.5', 22, 'bob').fingerprint, fp('B'))
})

ok('同账号同类型重复信任 → 更新而非追加', () => {
  kh.trustHost({ host: '10.1.0.5', port: 22, username: 'alice', keyType: 'ssh-ed25519', fingerprint: fp('A2') })
  assert.strictEqual(kh.knownHostsFor('10.1.0.5', 22).length, 2)
  assert.strictEqual(kh.findKnownHost('10.1.0.5', 22, 'alice').fingerprint, fp('A2'))
})

ok('同账号不同密钥类型 → 追加一条', () => {
  kh.trustHost({ host: '10.1.0.5', port: 22, username: 'alice', keyType: 'ssh-rsa', fingerprint: fp('RSA') })
  assert.strictEqual(kh.knownHostsFor('10.1.0.5', 22).length, 3)
})

ok('旧版通用记录升级为指定账号', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.2.0.9', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('L') })
  const legacy = kh.knownHostsFor('10.2.0.9', 22)[0]
  assert.strictEqual(legacy.username, undefined)
  kh.upgradeKnownHost(legacy, 'carol')
  const list = kh.knownHostsFor('10.2.0.9', 22)
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].username, 'carol')
  assert.strictEqual(kh.findKnownHost('10.2.0.9', 22, 'carol').fingerprint, fp('L'))
})

ok('升级时若目标账号已有同类型记录 → 丢弃旧记录', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.3.0.9', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('L') })
  kh.trustHost({ host: '10.3.0.9', port: 22, username: 'dave', keyType: 'ssh-ed25519', fingerprint: fp('L') })
  const legacy = kh.knownHostsFor('10.3.0.9', 22).find((e) => e.username === undefined)
  kh.upgradeKnownHost(legacy, 'dave')
  assert.strictEqual(kh.knownHostsFor('10.3.0.9', 22).length, 1)
})

ok('删除指定账号不影响其他账号', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.4.0.1', port: 22, username: 'alice', keyType: 'ssh-ed25519', fingerprint: fp('A') })
  kh.trustHost({ host: '10.4.0.1', port: 22, username: 'bob', keyType: 'ssh-ed25519', fingerprint: fp('B') })
  kh.removeKnownHost('10.4.0.1', 22, 'alice')
  assert.strictEqual(kh.findKnownHost('10.4.0.1', 22, 'alice'), undefined)
  assert.strictEqual(kh.findKnownHost('10.4.0.1', 22, 'bob').fingerprint, fp('B'))
})

ok('不带账号删除 → 只删旧版通用记录', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.5.0.1', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('L') })
  kh.trustHost({ host: '10.5.0.1', port: 22, username: 'alice', keyType: 'ssh-ed25519', fingerprint: fp('A') })
  kh.removeKnownHost('10.5.0.1', 22)
  const list = kh.knownHostsFor('10.5.0.1', 22)
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].username, 'alice')
})

ok('按密钥类型精确删除', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.6.0.1', port: 22, username: 'alice', keyType: 'ssh-ed25519', fingerprint: fp('E') })
  kh.trustHost({ host: '10.6.0.1', port: 22, username: 'alice', keyType: 'ssh-rsa', fingerprint: fp('R') })
  kh.removeKnownHost('10.6.0.1', 22, 'alice', 'ssh-rsa')
  const list = kh.knownHostsFor('10.6.0.1', 22)
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].keyType, 'ssh-ed25519')
})

ok('写入为原子替换（tmp 不残留）', () => {
  assert.ok(fs.existsSync(FILE))
  assert.ok(!fs.existsSync(FILE + '.tmp'))
})

kh.clearKnownHosts()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)