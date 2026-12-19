const Module = require('module')
const path = require('path')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  if (request === './known-hosts') return path.join(BUILD, 'known-hosts.cjs')
  if (request === './logger') return path.join(BUILD, 'logger.cjs')
  return origResolve.call(this, request, ...args)
}

const knownHosts = require(path.join(BUILD, 'known-hosts.cjs'))
const challenge = require(path.join(BUILD, 'host-key-challenge-unit.cjs'))

let pass = 0
let fail = 0
async function ok(name, fn) {
  try {
    await fn()
    console.log('PASS', name)
    pass++
  } catch (e) {
    console.log('FAIL', name, '-', e.message)
    fail++
  }
}

const base = {
  host: 'example.test',
  port: 22,
  keyType: 'ssh-ed25519',
  fingerprint: 'SHA256:AAAA',
  publicKey: 'AAAAB3NzaC1lZDI1NTE5'
}

function reset() {
  challenge.cancelAllHostKeyChallenges()
  challenge.setHostKeyChallengeEmitter(null)
  knownHosts.__reset()
}

async function main() {
  await ok('无渲染窗口监听时 fail-closed', async () => {
    reset()
    assert.strictEqual(await challenge.requestHostKeyChallenge(base), false)
  })

  await ok('同主机同密钥的并发请求合并为一次确认，接受后只持久化一次', async () => {
    reset()
    const seen = []
    const trusted = []
    challenge.setHostKeyChallengeEmitter((c) => seen.push(c))
    knownHosts.__setTrustHandler((entry) => trusted.push(entry))
    const p1 = challenge.requestHostKeyChallenge(base)
    const p2 = challenge.requestHostKeyChallenge({ ...base })
    assert.strictEqual(seen.length, 1)
    assert.strictEqual(challenge.resolveHostKeyChallenge(seen[0].id, true), true)
    assert.deepStrictEqual(await Promise.all([p1, p2]), [true, true])
    assert.strictEqual(trusted.length, 1)
    assert.strictEqual(trusted[0].publicKey, base.publicKey)
  })

  await ok('同主机并发出现不同指纹时拒绝异常请求，不污染原挑战', async () => {
    reset()
    const seen = []
    challenge.setHostKeyChallengeEmitter((c) => seen.push(c))
    const original = challenge.requestHostKeyChallenge(base)
    const conflicting = challenge.requestHostKeyChallenge({ ...base, fingerprint: 'SHA256:BBBB' })
    assert.strictEqual(await conflicting, false)
    assert.strictEqual(seen.length, 1)
    assert.strictEqual(challenge.resolveHostKeyChallenge(seen[0].id, false), false)
    assert.strictEqual(await original, false)
  })

  await ok('用户拒绝或 challengeId 无效时返回 false 且不信任主机', async () => {
    reset()
    const seen = []
    const trusted = []
    challenge.setHostKeyChallengeEmitter((c) => seen.push(c))
    knownHosts.__setTrustHandler((entry) => trusted.push(entry))
    const p = challenge.requestHostKeyChallenge(base)
    assert.strictEqual(challenge.resolveHostKeyChallenge('missing-id', true), false)
    assert.strictEqual(challenge.resolveHostKeyChallenge(null, true), false)
    assert.strictEqual(challenge.resolveHostKeyChallenge(seen[0].id, false), false)
    assert.strictEqual(await p, false)
    assert.strictEqual(trusted.length, 0)
  })

  await ok('持久化失败时拒绝连接，不把内存中的接受结果当作成功', async () => {
    reset()
    const seen = []
    challenge.setHostKeyChallengeEmitter((c) => seen.push(c))
    knownHosts.__setTrustHandler(() => { throw new Error('disk full') })
    const p = challenge.requestHostKeyChallenge(base)
    assert.strictEqual(challenge.resolveHostKeyChallenge(seen[0].id, true), false)
    assert.strictEqual(await p, false)
  })

  await ok('通知窗口抛错时立即失败，不留下悬挂连接', async () => {
    reset()
    challenge.setHostKeyChallengeEmitter(() => { throw new Error('window destroyed') })
    assert.strictEqual(await challenge.requestHostKeyChallenge(base), false)
  })

  await ok('窗口销毁时 cancelAll 会结束全部待确认挑战', async () => {
    reset()
    const seen = []
    challenge.setHostKeyChallengeEmitter((c) => seen.push(c))
    const p1 = challenge.requestHostKeyChallenge(base)
    const p2 = challenge.requestHostKeyChallenge({ ...base, host: 'other.test' })
    assert.strictEqual(seen.length, 2)
    challenge.cancelAllHostKeyChallenges()
    assert.deepStrictEqual(await Promise.all([p1, p2]), [false, false])
    assert.strictEqual(challenge.resolveHostKeyChallenge(seen[0].id, true), false)
  })

  await ok('超时后自动拒绝并完成所有等待中的连接', async () => {
    reset()
    challenge.setHostKeyChallengeEmitter(() => {})
    const started = Date.now()
    assert.strictEqual(await challenge.requestHostKeyChallenge({ ...base, ttlMs: 1000 }), false)
    assert.ok(Date.now() - started >= 900)
  })

  reset()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
