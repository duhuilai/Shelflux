const path = require('path')
const assert = require('assert')

const auth = require(path.join(__dirname, '.build', 'server-auth-unit.cjs'))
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

ok('旧配置认证推断仅在凭据唯一时有效，双凭据保持歧义', () => {
  assert.strictEqual(auth.inferLegacyAuthMode({ password: true, privateKey: false }), 'password')
  assert.strictEqual(auth.inferLegacyAuthMode({ password: false, privateKey: true }), 'key')
  assert.strictEqual(auth.inferLegacyAuthMode({ password: true, privateKey: true }), null)
  assert.strictEqual(auth.inferLegacyAuthMode({ password: false, privateKey: false }), null)
  assert.strictEqual(auth.inferLegacyAuthMode(null), null)
  assert.strictEqual(auth.hasAmbiguousLegacyCredentials({ password: true, privateKey: true }), true)
  assert.strictEqual(auth.hasAmbiguousLegacyCredentials({ password: true, privateKey: false }), false)
})

ok('切换认证模式时清除旧模式凭据，避免界面与真实登录方式错位', () => {
  const toPassword = auth.planAuthCredentials({
    previousMode: 'key',
    currentMode: 'password',
    input: { password: 'new-password' },
    savedFlags: { password: false, privateKey: true, passphrase: true, proxyPassword: false, available: true },
    agentAvailable: false
  })
  assert.deepStrictEqual(toPassword, { patch: { privateKey: null, passphrase: null, password: 'new-password' } })

  const toKey = auth.planAuthCredentials({
    previousMode: 'password',
    currentMode: 'key',
    input: { privateKey: 'KEY', passphrase: 'PP' },
    savedFlags: { password: true, privateKey: false, passphrase: false, proxyPassword: false, available: true },
    agentAvailable: false
  })
  assert.deepStrictEqual(toKey, { patch: { password: null, privateKey: 'KEY', passphrase: 'PP' } })
})

ok('同模式下输入新凭据也会清理残留的旧模式秘密', () => {
  const plan = auth.planAuthCredentials({
    previousMode: 'password',
    currentMode: 'password',
    input: { password: 'pw', proxyPassword: 'proxy' },
    savedFlags: { password: true, privateKey: true, passphrase: true, proxyPassword: false, available: true },
    agentAvailable: false
  })
  assert.deepStrictEqual(plan, { patch: { privateKey: null, passphrase: null, password: 'pw', proxyPassword: 'proxy' } })
})

ok('私钥模式缺少私钥且 Agent 不可用时给出可执行错误', () => {
  const plan = auth.planAuthCredentials({
    previousMode: 'key',
    currentMode: 'key',
    input: {},
    savedFlags: { password: false, privateKey: false, passphrase: false, proxyPassword: false, available: true },
    agentAvailable: false
  })
  assert.deepStrictEqual(plan.patch, {})
  assert.match(plan.error, /粘贴登录私钥.*SSH Agent/)
})

ok('私钥模式允许复用已保存私钥或使用可用 Agent', () => {
  const saved = auth.planAuthCredentials({
    previousMode: 'key',
    currentMode: 'key',
    input: {},
    savedFlags: { password: false, privateKey: true, passphrase: true, proxyPassword: false, available: true },
    agentAvailable: false
  })
  assert.deepStrictEqual(saved, { patch: {} })
  const agent = auth.planAuthCredentials({
    previousMode: 'key',
    currentMode: 'key',
    input: {},
    savedFlags: { password: false, privateKey: false, passphrase: false, proxyPassword: false, available: true },
    agentAvailable: true
  })
  assert.deepStrictEqual(agent, { patch: {} })
})

ok('输入新私钥但不填口令时清空旧口令，不猜测复用', () => {
  const plan = auth.planAuthCredentials({
    previousMode: 'key',
    currentMode: 'key',
    input: { privateKey: 'NEW-KEY' },
    savedFlags: { password: false, privateKey: true, passphrase: true, proxyPassword: false, available: true },
    agentAvailable: true
  })
  assert.deepStrictEqual(plan, { patch: { privateKey: 'NEW-KEY', passphrase: null } })
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
