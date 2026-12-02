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
  host: '10.0.0.1', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('ALICE'), addedAt: 1, username: 'alice',
  ...over
})
const id = (over = {}) => ({ host: '10.0.0.1', port: 22, username: 'alice', ...over })
const key = (over = {}) => ({ keyType: 'ssh-ed25519', fingerprint: fp('ALICE'), ...over })

ok('同 IP 不同账号：新账号首次连接 → 独立记录（不再撞旧指纹）', () => {
  const entries = [entry()]
  const d = decideHostKey(entries, id({ username: 'bob' }), key({ fingerprint: fp('BOB') }))
  assert.strictEqual(d.action, 'store')
})

ok('同 IP 不同账号：已有各自记录后互不影响', () => {
  const entries = [entry(), entry({ username: 'bob', fingerprint: fp('BOB') })]
  assert.strictEqual(decideHostKey(entries, id(), key()).action, 'accept')
  assert.strictEqual(decideHostKey(entries, id({ username: 'bob' }), key({ fingerprint: fp('BOB') })).action, 'accept')
})

ok('本身份指纹一致 → accept', () => {
  assert.strictEqual(decideHostKey([entry()], id(), key()).action, 'accept')
})

ok('本身份同密钥类型指纹不同 → reject（不自动覆盖）', () => {
  const d = decideHostKey([entry()], id(), key({ fingerprint: fp('EVIL') }))
  assert.strictEqual(d.action, 'reject')
  assert.strictEqual(d.stored.fingerprint, fp('ALICE'))
})

ok('本身份新增密钥类型 → store（TOFU 追加）', () => {
  const d = decideHostKey([entry()], id(), key({ keyType: 'ssh-rsa', fingerprint: fp('RSA') }))
  assert.strictEqual(d.action, 'store')
})

ok('无任何记录 → store', () => {
  assert.strictEqual(decideHostKey([], id(), key()).action, 'store')
})

ok('旧版通用记录指纹一致 → upgrade 补账号', () => {
  const legacy = entry({ username: undefined })
  const d = decideHostKey([legacy], id(), key())
  assert.strictEqual(d.action, 'upgrade')
  assert.strictEqual(d.entry.fingerprint, fp('ALICE'))
})

ok('旧版通用记录同类型指纹不同 → reject（需用户删旧记录）', () => {
  const d = decideHostKey([entry({ username: undefined })], id(), key({ fingerprint: fp('EVIL') }))
  assert.strictEqual(d.action, 'reject')
})

ok('旧版通用记录为其他密钥类型 → store', () => {
  const d = decideHostKey([entry({ username: undefined })], id(), key({ keyType: 'ssh-rsa', fingerprint: fp('RSA') }))
  assert.strictEqual(d.action, 'store')
})

ok('其他账号的记录不参与本身份判定', () => {
  const entries = [entry({ username: 'bob', fingerprint: fp('BOB') })]
  const d = decideHostKey(entries, id(), key({ fingerprint: fp('ALICE2') }))
  assert.strictEqual(d.action, 'store')
})

ok('用户名首尾空白归一；空用户视作旧版身份（不匹配他人账号）', () => {
  const entries = [entry()]
  assert.strictEqual(decideHostKey(entries, id({ username: '  alice ' }), key()).action, 'accept')
  const d = decideHostKey([entry()], id({ username: '   ' }), key({ fingerprint: fp('X') }))
  assert.strictEqual(d.action, 'store')
})

ok('不同端口视为不同主机', () => {
  const d = decideHostKey([entry()], id({ port: 2222 }), key({ fingerprint: fp('OTHER') }))
  assert.strictEqual(d.action, 'store')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)