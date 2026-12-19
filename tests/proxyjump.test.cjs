const Module = require('module')
const path = require('path')
const assert = require('assert')
const net = require('net')
const { EventEmitter } = require('events')

// ── 假 TCP：让 dialServerSocket / tcpDial 立即“连上”，不产生任何真实网络行为 ──
class FakeSock extends EventEmitter {
  constructor() {
    super()
    this.destroyed = false
  }
  setTimeout(_ms, cb) {
    if (cb) cb()
    return this
  }
  setNoDelay() { return this }
  setKeepAlive() { return this }
  ref() { return this }
  unref() { return this }
  unshift() { return this }
  write() { return true }
  destroy() { this.destroyed = true }
}
net.connect = function () {
  const s = new FakeSock()
  process.nextTick(() => s.emit('connect'))
  return s
}

// ── 加载真实 ssh-pool（.build/ssh-pool-real.cjs），依赖打桩 ──
const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'ssh2') return path.join(__dirname, 'stubs', 'ssh2-jump.cjs')
  const m = request.match(/^\.\/(known-hosts|ssh-system|logger)(\.cjs)?$/)
  if (m) return path.join(BUILD, `${m[1]}.cjs`)
  return origResolve.call(this, request, ...args)
}
const pool = require(path.join(BUILD, 'ssh-pool-real.cjs'))
const { __ctrl: ctrl } = require(path.join(__dirname, 'stubs', 'ssh2-jump.cjs'))

let pass = 0, fail = 0
async function ok(name, fn) {
  try { await fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const jump = { id: 'jmp1', protocol: 'ssh', host: 'jump.example.com', port: 22, username: 'jump' }
const target = { id: 'srv1', protocol: 'ssh', host: '10.0.0.5', port: 22, username: 'target', jumpServerId: 'jmp1' }

const clientByUser = (u) => ctrl.clients.filter((c) => c.cfg && c.cfg.username === u)

async function main() {
  // ── 连接池 key ──
  await ok('poolKey：无跳板与有跳板必须是不同条目', () => {
    const direct = pool.poolKeyForTest({ ...target, jumpServerId: undefined })
    const viaJump = pool.poolKeyForTest(target)
    assert.notStrictEqual(direct, viaJump)
    assert.ok(direct.endsWith('|j:'), '直连 key 以空跳板结尾')
    assert.ok(viaJump.endsWith(`|j:${target.jumpServerId}`))
  })
  await ok('poolKey：不同跳板互不复用', () => {
    assert.notStrictEqual(pool.poolKeyForTest({ ...target, jumpServerId: 'a' }), pool.poolKeyForTest({ ...target, jumpServerId: 'b' }))
  })
  await ok('poolKey：无 id 时按 host:port:user 兜底并附加跳板', () => {
    const k = pool.poolKeyForTest({ id: '', protocol: 'ssh', host: 'h', port: 22022, username: 'u', jumpServerId: 'j9' })
    assert.strictEqual(k, 'h:22022:u|j:j9')
  })

  // ── SSH Agent 配置构建 ──
  await ok('buildConnectConfig：私钥模式 + agentForwarding + SSH_AUTH_SOCK → agent 与 agentForward 成对设置', () => {
    const saved = process.env.SSH_AUTH_SOCK
    process.env.SSH_AUTH_SOCK = '/tmp/test-agent.sock'
    try {
      const cfg = pool.buildConnectConfig({ ...target, authMode: 'key', agentForwarding: true })
      assert.strictEqual(cfg.agent, '/tmp/test-agent.sock')
      assert.strictEqual(cfg.agentForward, true)
    } finally {
      if (saved === undefined) delete process.env.SSH_AUTH_SOCK
      else process.env.SSH_AUTH_SOCK = saved
    }
  })
  await ok('buildConnectConfig：缺 SSH_AUTH_SOCK 时绝不设置 agentForward（ssh2 会直接抛错）', () => {
    const saved = process.env.SSH_AUTH_SOCK
    delete process.env.SSH_AUTH_SOCK
    try {
      const cfg = pool.buildConnectConfig({ ...target, authMode: 'key', agentForwarding: true })
      assert.strictEqual(cfg.agent, undefined)
      assert.strictEqual(cfg.agentForward, undefined)
    } finally {
      if (saved !== undefined) process.env.SSH_AUTH_SOCK = saved
    }
  })
  await ok('buildConnectConfig：缺少 authMode 时不自动注入本机 Agent', () => {
    const saved = process.env.SSH_AUTH_SOCK
    process.env.SSH_AUTH_SOCK = '/tmp/test-agent.sock'
    try {
      const cfg = pool.buildConnectConfig(target)
      assert.strictEqual(cfg.agent, undefined)
      assert.strictEqual(cfg.agentForward, undefined)
    } finally {
      if (saved === undefined) delete process.env.SSH_AUTH_SOCK
      else process.env.SSH_AUTH_SOCK = saved
    }
  })
  await ok('buildConnectConfig：密码模式即使开启转发/存在 Agent 也不启用 Agent 认证', () => {
    const saved = process.env.SSH_AUTH_SOCK
    process.env.SSH_AUTH_SOCK = '/tmp/test-agent.sock'
    try {
      const cfg = pool.buildConnectConfig({
        ...target,
        authMode: 'password',
        password: 'pw',
        privateKey: 'KEY',
        passphrase: 'pp',
        agentForwarding: true
      })
      assert.strictEqual(cfg.password, 'pw')
      assert.strictEqual(cfg.privateKey, undefined, '密码模式不得携带私钥')
      assert.strictEqual(cfg.passphrase, undefined)
      assert.strictEqual(cfg.agent, undefined)
      assert.strictEqual(cfg.agentForward, undefined)
    } finally {
      if (saved === undefined) delete process.env.SSH_AUTH_SOCK
      else process.env.SSH_AUTH_SOCK = saved
    }
  })
  await ok('buildConnectConfig：私钥模式带显式私钥时不自动切到 Agent，并过滤残留密码', () => {
    const saved = process.env.SSH_AUTH_SOCK
    process.env.SSH_AUTH_SOCK = '/tmp/test-agent.sock'
    try {
      const cfg = pool.buildConnectConfig({
        ...target,
        authMode: 'key',
        privateKey: 'KEY',
        passphrase: 'pp',
        password: 'pw'
      })
      assert.strictEqual(cfg.privateKey, 'KEY')
      assert.strictEqual(cfg.passphrase, 'pp')
      assert.strictEqual(cfg.password, undefined)
      assert.strictEqual(cfg.agent, undefined)
      assert.strictEqual(cfg.agentForward, undefined)
    } finally {
      if (saved === undefined) delete process.env.SSH_AUTH_SOCK
      else process.env.SSH_AUTH_SOCK = saved
    }
  })
  await ok('buildConnectConfig：私钥模式无显式私钥且 Agent 可用时使用 Agent', () => {
    const saved = process.env.SSH_AUTH_SOCK
    process.env.SSH_AUTH_SOCK = '/tmp/test-agent.sock'
    try {
      const cfg = pool.buildConnectConfig({ ...target, authMode: 'key' })
      assert.strictEqual(cfg.agent, '/tmp/test-agent.sock')
      assert.strictEqual(cfg.privateKey, undefined)
      assert.strictEqual(cfg.agentForward, undefined)
    } finally {
      if (saved === undefined) delete process.env.SSH_AUTH_SOCK
      else process.env.SSH_AUTH_SOCK = saved
    }
  })
  await ok('buildConnectConfig：Agent 不可用时私钥模式不设置 agent / agentForward', () => {
    const saved = process.env.SSH_AUTH_SOCK
    delete process.env.SSH_AUTH_SOCK
    try {
      const cfg = pool.buildConnectConfig({ ...target, authMode: 'key', agentForwarding: true })
      assert.strictEqual(cfg.agent, undefined)
      assert.strictEqual(cfg.agentForward, undefined)
    } finally {
      if (saved !== undefined) process.env.SSH_AUTH_SOCK = saved
    }
  })

  // ── ProxyJump 成功路径 ──
  await ok('testConnection 经跳板成功：先连跳板，direct-tcpip 指向目标 host:port，目标 cfg.sock=转发流', async () => {
    ctrl.reset()
    const res = await pool.testConnection(target, jump)
    assert.strictEqual(res.success, true, res.message)
    assert.strictEqual(ctrl.forwardCalls.length, 1)
    assert.deepStrictEqual(ctrl.forwardCalls[0], { origIp: '127.0.0.1', origPort: 0, destHost: target.host, destPort: 22 })
    const jumpClient = clientByUser('jump')[0]
    const targetClient = clientByUser('target')[0]
    assert.ok(jumpClient, '跳板客户端已连接')
    assert.ok(jumpClient.cfg.sock, '跳板自身经 TCP sock 连接')
    assert.strictEqual(jumpClient.cfg.host, undefined)
    assert.strictEqual(targetClient.cfg.sock, ctrl.streams[0], '目标使用 forwardOut 返回的流')
    assert.strictEqual(targetClient.cfg.host, undefined)
    assert.strictEqual(targetClient.cfg.port, undefined)
    assert.strictEqual(jumpClient.ended, true, '测试结束后跳板客户端已释放')
    assert.strictEqual(targetClient.ended, true)
  })

  // ── ProxyJump 错误文案 ──
  await ok('跳板连不上 → 错误文案「跳板连接失败：…」', async () => {
    ctrl.reset()
    ctrl.failConnectByUsername = 'jump'
    const res = await pool.testConnection(target, jump)
    assert.strictEqual(res.success, false)
    assert.ok(/^跳板连接失败：/.test(res.message), res.message)
    assert.strictEqual(ctrl.forwardCalls.length, 0, '跳板未就绪不应发起转发')
  })
  await ok('跳板拒绝转发 → 错误文案「跳板拒绝转发：…」且跳板客户端已释放', async () => {
    ctrl.reset()
    ctrl.failForward = 'Administratively prohibited'
    const res = await pool.testConnection(target, jump)
    assert.strictEqual(res.success, false)
    assert.ok(/^跳板拒绝转发：Administratively prohibited/.test(res.message), res.message)
    const jumpClient = clientByUser('jump')[0]
    assert.strictEqual(jumpClient.ended, true, '转发被拒时跳板客户端必须 end，避免泄漏')
  })

  // ── usableJump 防护 ──
  await ok('跳板指向自身 → 回落直连，不发起 forwardOut', async () => {
    ctrl.reset()
    const selfJump = { ...target, jumpServerId: target.id }
    const res = await pool.testConnection(selfJump, selfJump)
    assert.strictEqual(res.success, true, res.message)
    assert.strictEqual(ctrl.forwardCalls.length, 0)
  })
  await ok('服务器未配置 jumpServerId → 即使传入 jump 也直连', async () => {
    ctrl.reset()
    const direct = { ...target, jumpServerId: undefined }
    const res = await pool.testConnection(direct, jump)
    assert.strictEqual(res.success, true, res.message)
    assert.strictEqual(ctrl.forwardCalls.length, 0)
    assert.ok(clientByUser('jump').length === 0, '不应创建跳板客户端')
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main()
