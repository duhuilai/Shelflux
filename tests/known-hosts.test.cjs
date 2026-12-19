const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
let renameHook = null
const originalRenameSync = fs.renameSync
fs.renameSync = (...args) => (renameHook ? renameHook(originalRenameSync, ...args) : originalRenameSync(...args))
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron-session.cjs')
  return origResolve.call(this, request, ...args)
}
const kh = require(path.join(BUILD, 'known-hosts-real.cjs'))

const DATA_DIR = path.join(os.tmpdir(), 'shelflux-test-userdata')
const FILE = path.join(DATA_DIR, 'known_hosts.json')
fs.mkdirSync(DATA_DIR, { recursive: true })
for (const name of fs.readdirSync(DATA_DIR)) {
  if (name.startsWith('known_hosts.json')) {
    try { fs.unlinkSync(path.join(DATA_DIR, name)) } catch { /* ignore */ }
  }
}

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const fp = (s) => 'SHA256:' + s

ok('同一主机+端口+密钥类型重复信任 → 更新而非追加', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.1.0.5', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('A') })
  kh.trustHost({ host: '10.1.0.5', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('A2') })
  const list = kh.knownHostsFor('10.1.0.5', 22)
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].fingerprint, fp('A2'))
})

ok('同一主机不同密钥类型 → 分别记录', () => {
  kh.trustHost({ host: '10.1.0.5', port: 22, keyType: 'ssh-rsa', fingerprint: fp('RSA') })
  assert.strictEqual(kh.knownHostsFor('10.1.0.5', 22).length, 2)
})

ok('不同端口独立记录', () => {
  kh.trustHost({ host: '10.1.0.5', port: 2222, keyType: 'ssh-ed25519', fingerprint: fp('P') })
  assert.strictEqual(kh.knownHostsFor('10.1.0.5', 2222).length, 1)
  assert.strictEqual(kh.knownHostsFor('10.1.0.5', 22).length, 2)
})

ok('历史 username 字段会被迁移移除，并按主机+端口+类型去重', () => {
  const migrated = kh.normalizeKnownHosts([
    { host: '10.2.0.9', port: 22, username: 'alice', keyType: 'ssh-ed25519', fingerprint: fp('OLD'), addedAt: 1 },
    { host: '10.2.0.9', port: 22, username: 'bob', keyType: 'ssh-ed25519', fingerprint: fp('NEW'), publicKey: 'AAAA', addedAt: 2 }
  ])
  assert.strictEqual(migrated.changed, true)
  assert.strictEqual(migrated.entries.length, 1)
  assert.strictEqual(migrated.entries[0].fingerprint, fp('NEW'))
  assert.strictEqual(migrated.entries[0].publicKey, 'AAAA')
  assert.strictEqual('username' in migrated.entries[0], false)
})

ok('删除主机端口 → 删除该地址端口全部密钥类型，不影响其他端口', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.4.0.1', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('E') })
  kh.trustHost({ host: '10.4.0.1', port: 22, keyType: 'ssh-rsa', fingerprint: fp('R') })
  kh.trustHost({ host: '10.4.0.1', port: 2222, keyType: 'ssh-ed25519', fingerprint: fp('P') })
  kh.removeKnownHost('10.4.0.1', 22)
  assert.strictEqual(kh.knownHostsFor('10.4.0.1', 22).length, 0)
  assert.strictEqual(kh.knownHostsFor('10.4.0.1', 2222).length, 1)
})

ok('按密钥类型精确删除', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: '10.6.0.1', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('E') })
  kh.trustHost({ host: '10.6.0.1', port: 22, keyType: 'ssh-rsa', fingerprint: fp('R') })
  kh.removeKnownHost('10.6.0.1', 22, 'ssh-rsa')
  const list = kh.knownHostsFor('10.6.0.1', 22)
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].keyType, 'ssh-ed25519')
})

ok('写入为原子替换（tmp 不残留）', () => {
  assert.ok(fs.existsSync(FILE))
  assert.ok(!fs.existsSync(FILE + '.tmp'))
  assert.ok(!fs.readdirSync(DATA_DIR).some((name) => name.startsWith('known_hosts.json.') && name.endsWith('.tmp')))
})

ok('连续信任不会丢失记录，且不会遗留随机临时文件', () => {
  kh.clearKnownHosts()
  for (let i = 0; i < 20; i++) {
    kh.trustHost({ host: `10.90.0.${i}`, port: 22, keyType: 'ssh-ed25519', fingerprint: fp(`S${i}`) })
  }
  assert.strictEqual(kh.listKnownHosts().length, 20)
  assert.ok(!fs.readdirSync(DATA_DIR).some((name) => name.startsWith('known_hosts.json.') && name.endsWith('.tmp')))
})

ok('known_hosts 损坏时备份原文件后返回空，不覆盖原始证据', () => {
  kh.clearKnownHosts()
  fs.writeFileSync(FILE, '{corrupt-json', 'utf8')
  assert.deepStrictEqual(kh.listKnownHosts(), [])
  const backups = fs.readdirSync(DATA_DIR).filter((name) => name.startsWith('known_hosts.json.corrupt-'))
  assert.strictEqual(backups.length, 1)
  assert.strictEqual(fs.readFileSync(path.join(DATA_DIR, backups[0]), 'utf8'), '{corrupt-json')
  assert.strictEqual(fs.existsSync(FILE), false)
  fs.unlinkSync(path.join(DATA_DIR, backups[0]))
})

ok('known_hosts 损坏且无法备份时 fail-closed，不返回空列表', () => {
  fs.writeFileSync(FILE, '{corrupt-json', 'utf8')
  renameHook = (original, from, to) => {
    if (from === FILE && String(to).includes('.corrupt-')) {
      const err = new Error('backup denied')
      err.code = 'EACCES'
      throw err
    }
    return original(from, to)
  }
  try {
    assert.throws(() => kh.listKnownHosts(), /已损坏且无法备份/)
    assert.strictEqual(fs.readFileSync(FILE, 'utf8'), '{corrupt-json')
  } finally {
    renameHook = null
    fs.unlinkSync(FILE)
  }
})

ok('替换失败时回滚旧 known_hosts 并清理临时文件', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: 'stable.test', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('STABLE') })
  const before = fs.readFileSync(FILE, 'utf8')
  let injected = false
  renameHook = (original, from, to) => {
    if (to === FILE && String(from).includes('.tmp')) {
      injected = true
      throw new Error('replace blocked')
    }
    return original(from, to)
  }
  try {
    assert.throws(() => kh.trustHost({ host: 'new.test', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('NEW') }), /replace blocked/)
  } finally {
    renameHook = null
  }
  assert.strictEqual(injected, true)
  assert.strictEqual(fs.readFileSync(FILE, 'utf8'), before)
  assert.ok(!fs.readdirSync(DATA_DIR).some((name) => name.startsWith('known_hosts.json.') && name.endsWith('.tmp')))
})

ok('CLI known_hosts 只接受带公钥的可信记录', () => {
  kh.clearKnownHosts()
  kh.trustHost({ host: 'example.test', port: 2222, keyType: 'ssh-ed25519', fingerprint: fp('X') })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-kh-'))
  assert.throws(() => kh.writeCliKnownHostsFile({ id: 's1', host: 'example.test', port: 2222 }, dir), /可信主机密钥/)
  kh.trustHost({ host: 'example.test', port: 2222, keyType: 'ssh-ed25519', fingerprint: fp('X'), publicKey: 'AAAAB3NzaC1lZDI1NTE5' })
  const file = kh.writeCliKnownHostsFile({ id: 's1', host: 'example.test', port: 2222 }, dir)
  const content = fs.readFileSync(file, 'utf8')
  assert.ok(content.includes('[example.test]:2222 ssh-ed25519 AAAAB3NzaC1lZDI1NTE5'))
  fs.rmSync(dir, { recursive: true, force: true })
})

kh.clearKnownHosts()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
