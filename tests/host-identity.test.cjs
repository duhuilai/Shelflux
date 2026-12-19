const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')

const out = path.join(__dirname, '.build', 'host-identity.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'electron/services/host-identity.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
})
const { decideHostKey } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const fp = (s) => 'SHA256:' + s
const entry = (over = {}) => ({
  host: '10.0.0.1', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('ALICE'), addedAt: 1,
  ...over
})
const id = (over = {}) => ({ host: '10.0.0.1', port: 22, ...over })
const key = (over = {}) => ({ keyType: 'ssh-ed25519', fingerprint: fp('ALICE'), ...over })

ok('同一主机端口、同一指纹 → accept（与登录账号无关）', () => {
  assert.strictEqual(decideHostKey([entry()], id(), key()).action, 'accept')
})

ok('同一主机端口、同类型不同指纹 → mismatch，并返回旧记录', () => {
  const d = decideHostKey([entry()], id(), key({ fingerprint: fp('EVIL') }))
  assert.strictEqual(d.action, 'mismatch')
  assert.strictEqual(d.stored.fingerprint, fp('ALICE'))
})

ok('同一主机出现新的密钥类型 → unknown（需要单独确认）', () => {
  assert.strictEqual(
    decideHostKey([entry()], id(), key({ keyType: 'ssh-rsa', fingerprint: fp('RSA') })).action,
    'unknown'
  )
})

ok('没有记录 → unknown（不能静默信任）', () => {
  assert.strictEqual(decideHostKey([], id(), key()).action, 'unknown')
})

ok('不同端口视为不同主机', () => {
  assert.strictEqual(
    decideHostKey([entry()], id({ port: 2222 }), key({ fingerprint: fp('OTHER') })).action,
    'unknown'
  )
})

ok('不同主机互不影响', () => {
  assert.strictEqual(
    decideHostKey([entry()], id({ host: '10.0.0.2' }), key({ fingerprint: fp('OTHER') })).action,
    'unknown'
  )
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
