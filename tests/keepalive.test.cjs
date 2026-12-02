const Module = require('module')
const path = require('path')
const assert = require('assert')

// 打包真实 ssh-pool.ts（run.cjs 构建为 ssh-pool-real.cjs），依赖打桩。
// 注意：不能覆盖 .build/ssh-pool.cjs —— 那是其它套件用的 FakeClient 桩。
const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'ssh2') return path.join(BUILD, 'ssh2.cjs')
  if (request === './known-hosts') return path.join(BUILD, 'known-hosts.cjs')
  if (request === './ssh-system') return path.join(BUILD, 'ssh-system.cjs')
  if (request === './logger') return path.join(BUILD, 'logger.cjs')
  return origResolve.call(this, request, ...args)
}
const pool = require(path.join(BUILD, 'ssh-pool-real.cjs'))

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const server = { id: 's1', protocol: 'ssh', host: 'example.com', port: 22, username: 'u' }

ok('默认 keepalive = 10s × 6（与 v1.0.5 行为一致）', () => {
  const cfg = pool.buildConnectConfig(server)
  assert.strictEqual(cfg.keepaliveInterval, 10000)
  assert.strictEqual(cfg.keepaliveCountMax, 6)
})

ok('setKeepaliveSettings 生效于 buildConnectConfig', () => {
  pool.setKeepaliveSettings({ interval: 30, count: 3 })
  const cfg = pool.buildConnectConfig(server)
  assert.strictEqual(cfg.keepaliveInterval, 30000)
  assert.strictEqual(cfg.keepaliveCountMax, 3)
})

ok('interval = 0 → keepaliveInterval 0（禁用探测）', () => {
  pool.setKeepaliveSettings({ interval: 0, count: 5 })
  const cfg = pool.buildConnectConfig(server)
  assert.strictEqual(cfg.keepaliveInterval, 0)
  assert.strictEqual(cfg.keepaliveCountMax, 5)
})

ok('越界值钳制：interval ≤ 3600，count ≤ 100，负数归 0', () => {
  pool.setKeepaliveSettings({ interval: 99999, count: 500 })
  assert.deepStrictEqual(pool.getKeepaliveSettings(), { interval: 3600, count: 100 })
  pool.setKeepaliveSettings({ interval: -5, count: -1 })
  assert.deepStrictEqual(pool.getKeepaliveSettings(), { interval: 0, count: 0 })
})

ok('非有限数值被忽略（保留原值）', () => {
  pool.setKeepaliveSettings({ interval: 20, count: 4 })
  pool.setKeepaliveSettings({ interval: NaN, count: Infinity })
  assert.deepStrictEqual(pool.getKeepaliveSettings(), { interval: 20, count: 4 })
})

ok('部分更新只改传入字段', () => {
  pool.setKeepaliveSettings({ interval: 20, count: 4 })
  pool.setKeepaliveSettings({ count: 9 })
  assert.deepStrictEqual(pool.getKeepaliveSettings(), { interval: 20, count: 9 })
})

ok('getKeepaliveSettings 返回副本，外部修改不污染内部状态', () => {
  pool.setKeepaliveSettings({ interval: 15, count: 7 })
  const snap = pool.getKeepaliveSettings()
  snap.interval = 999
  assert.strictEqual(pool.getKeepaliveSettings().interval, 15)
})

ok('小数四舍五入为整秒', () => {
  pool.setKeepaliveSettings({ interval: 12.6, count: 2.4 })
  assert.deepStrictEqual(pool.getKeepaliveSettings(), { interval: 13, count: 2 })
})

ok('keepalive 不影响其它连接参数', () => {
  pool.setKeepaliveSettings({ interval: 25, count: 8 })
  const cfg = pool.buildConnectConfig({ ...server, port: 2222, password: 'p' })
  assert.strictEqual(cfg.host, 'example.com')
  assert.strictEqual(cfg.port, 2222)
  assert.strictEqual(cfg.username, 'u')
  assert.strictEqual(cfg.password, 'p')
  assert.strictEqual(cfg.keepaliveInterval, 25000)
  assert.strictEqual(cfg.keepaliveCountMax, 8)
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)