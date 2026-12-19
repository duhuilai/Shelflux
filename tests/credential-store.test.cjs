const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  return origResolve.call(this, request, ...args)
}
const electron = require(path.join(BUILD, 'electron.cjs'))
const store = require(path.join(BUILD, 'credential-store-unit.cjs'))

let pass = 0
let fail = 0
function ok(name, fn) {
  const originalIsAvailable = electron.safeStorage.isEncryptionAvailable
  const originalEncrypt = electron.safeStorage.encryptString
  const originalDecrypt = electron.safeStorage.decryptString
  try {
    fn()
    console.log('PASS', name)
    pass++
  } catch (e) {
    console.log('FAIL', name, '-', e.message)
    fail++
  } finally {
    electron.safeStorage.isEncryptionAvailable = originalIsAvailable
    electron.safeStorage.encryptString = originalEncrypt
    electron.safeStorage.decryptString = originalDecrypt
  }
}

function withUserDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-cred-'))
  const old = electron.__state.userData
  electron.__state.userData = dir
  try {
    fn(dir)
  } finally {
    electron.__state.userData = old
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

ok('系统安全存储不可用时拒绝保存明文凭据且不落盘', () => {
  withUserDir((dir) => {
    electron.safeStorage.isEncryptionAvailable = () => false
    assert.strictEqual(store.credentialsAvailable(), false)
    assert.throws(() => store.saveServerCredentials('srv1', { password: 'secret' }), /安全存储当前不可用/)
    assert.strictEqual(fs.existsSync(path.join(dir, 'credentials.json')), false)
  })
})

ok('保存、读取、字段清除与删除全程加密且自动创建安全目录', () => {
  withUserDir((dir) => {
    const flags = store.saveServerCredentials('srv1', {
      password: 'p@ss',
      privateKey: 'PRIVATE-KEY',
      passphrase: 'pp',
      proxyPassword: 'proxy-secret'
    })
    assert.deepStrictEqual(flags, {
      password: true, privateKey: true, passphrase: true, proxyPassword: true, available: true
    })
    const file = path.join(dir, 'credentials.json')
    const raw = fs.readFileSync(file, 'utf8')
    assert.ok(!raw.includes('p@ss'))
    assert.ok(!raw.includes('PRIVATE-KEY'))
    assert.ok(!raw.includes('proxy-secret'))
    assert.deepStrictEqual(store.getServerCredentials('srv1'), {
      password: 'p@ss', privateKey: 'PRIVATE-KEY', passphrase: 'pp', proxyPassword: 'proxy-secret'
    })
    const afterClear = store.saveServerCredentials('srv1', { password: null })
    assert.strictEqual(afterClear.password, false)
    assert.strictEqual(afterClear.privateKey, true)
    assert.strictEqual(store.getServerCredentials('srv1').password, undefined)
    assert.strictEqual(store.deleteServerCredentials('srv1'), true)
    assert.strictEqual(fs.existsSync(file), false)
  })
})

ok('危险 ID 与非字符串秘密被拒绝', () => {
  withUserDir(() => {
    assert.throws(() => store.saveServerCredentials('__proto__', { password: 'x' }), /无效服务器 ID/)
    assert.throws(() => store.deleteServerCredentials('bad\nid'), /无效服务器 ID/)
    assert.deepStrictEqual(store.getCredentialFlags('bad\nid'), {
      password: false, privateKey: false, passphrase: false, proxyPassword: false, available: true
    })
    assert.throws(() => store.saveServerCredentials('srv1', { password: 123 }), /无效的password字段/)
  })
})

ok('凭据文件损坏时 fail-closed，不把损坏内容覆盖为空', () => {
  withUserDir((dir) => {
    const file = path.join(dir, 'credentials.json')
    fs.writeFileSync(file, '{broken-json')
    assert.throws(() => store.getCredentialFlags('srv1'), /本地凭据库已损坏/)
    assert.throws(() => store.saveServerCredentials('srv1', { password: 'new' }), /本地凭据库已损坏/)
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{broken-json')
  })
})

ok('批量导入先完成全部校验再原子写入，失败时不留下半导入数据', () => {
  withUserDir((dir) => {
    assert.throws(() => store.saveServerCredentialsBatch([
      { id: 'srv-a', secrets: { password: 'ok' } },
      { id: '__proto__', secrets: { password: 'bad' } }
    ]), /无效服务器 ID/)
    assert.strictEqual(fs.existsSync(path.join(dir, 'credentials.json')), false)
  })
})

ok('旧明文迁移不覆盖已有加密凭据，并报告系统存储不可用', () => {
  withUserDir(() => {
    store.saveServerCredentials('srv1', { password: 'current' })
    const kept = store.migrateLegacyCredentials([{ id: 'srv1', password: 'stale' }])
    assert.deepStrictEqual(kept, { ok: true, migrated: 0 })
    assert.strictEqual(store.getServerCredentials('srv1').password, 'current')

    const added = store.migrateLegacyCredentials([{ id: 'srv1', privateKey: 'KEY' }])
    assert.deepStrictEqual(added, { ok: true, migrated: 1 })
    assert.strictEqual(store.getServerCredentials('srv1').privateKey, 'KEY')

    electron.safeStorage.isEncryptionAvailable = () => false
    const unavailable = store.migrateLegacyCredentials([{ id: 'srv2', password: 'x' }])
    assert.strictEqual(unavailable.ok, false)
    assert.strictEqual(unavailable.migrated, 0)
  })
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
