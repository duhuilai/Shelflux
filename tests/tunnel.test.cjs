const Module = require('module')
const path = require('path')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  if (request === './ssh-pool') return path.join(BUILD, 'ssh-pool.cjs')
  if (request === './logger') return path.join(BUILD, 'logger.cjs')
  return origResolve.call(this, request, ...args)
}

const tf = require(path.join(BUILD, 'port-forward.cjs'))
const pool = require(path.join(BUILD, 'ssh-pool.cjs'))
const net = require('net')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const server = { id: 'srv1', protocol: 'ssh', host: 'h', port: 22, username: 'u' }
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

;(async () => {
  // ---------- 校验 ----------
  await ok('validation: 非法监听端口被拒绝', async () => {
    let threw = false
    try {
      await tf.forwardStart(server, { id: 'v1', name: '', kind: 'local', bindAddr: '127.0.0.1', bindPort: 99999, destHost: 'x', destPort: 8 })
    } catch {
      threw = true
    }
    assert(threw, '应抛错')
    assert(!tf.listForwards().find((f) => f.id === 'v1'))
  })

  await ok('validation: 本地/动态端口 0 被拒绝', async () => {
    for (const kind of ['local', 'dynamic']) {
      let threw = false
      try {
        await tf.forwardStart(server, { id: 'v' + kind, name: '', kind, bindAddr: '127.0.0.1', bindPort: 0, destHost: 'x', destPort: 8 })
      } catch {
        threw = true
      }
      assert(threw, kind + ' 应拒绝端口 0')
    }
  })

  await ok('validation: 动态转发禁止绑定非回环地址', async () => {
    let msg = ''
    try {
      await tf.forwardStart(server, { id: 'vdyn', name: '', kind: 'dynamic', bindAddr: '0.0.0.0', bindPort: 19889, destHost: '', destPort: 0 })
    } catch (e) {
      msg = e.message
    }
    assert(/回环/.test(msg), msg || '应拒绝 0.0.0.0')
  })

  // ---------- 本地转发 ----------
  const lrt = await tf.forwardStart(server, { id: 't1', name: 'web', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19333, destHost: '127.0.0.1', destPort: 80 })
  await ok('local: 状态 running 且持有独立连接', () => {
    assert(lrt.state === 'running' && lrt.active)
    assert(pool.__state.clients.length >= 1)
  })
  const sock = net.connect(19333, '127.0.0.1')
  await new Promise((r) => sock.once('connect', r))
  sock.write(Buffer.alloc(100, 97))
  await sleep(80)
  await ok('local: 连接数与字节统计', () => {
    const l = tf.listForwards().find((f) => f.id === 't1')
    assert(l.connections === 1 && l.totalConnections === 1, JSON.stringify(l))
    assert(l.bytesOut >= 100, 'bytesOut=' + l.bytesOut)
  })
  sock.destroy()
  await sleep(80)
  await ok('local: 断开后连接数归零', () => {
    const l = tf.listForwards().find((f) => f.id === 't1')
    assert(l.connections === 0, l.connections)
  })
  await tf.forwardStop('t1')
  await ok('local: 停止后从列表移除', () => assert(!tf.listForwards().find((f) => f.id === 't1')))

  // ---------- 远程转发（端口 0，服务端分配） ----------
  const rrt = await tf.forwardStart(server, { id: 'r0', name: 'auto', kind: 'remote', bindAddr: '127.0.0.1', bindPort: 0, destHost: '127.0.0.1', destPort: 18098 })
  await ok('remote: 允许端口 0 并记录分配端口', () => {
    assert(rrt.state === 'running', rrt.state)
    assert(rrt.remoteBoundPort === 18111, 'bound=' + rrt.remoteBoundPort)
  })
  await tf.forwardStop('r0')
  await ok('remote: 按服务端分配端口解绑', () => {
    const c = pool.__state.clients[pool.__state.clients.length - 1]
    const last = c.unforwardInCalls[c.unforwardInCalls.length - 1]
    assert.deepStrictEqual(last, ['127.0.0.1', 18111], JSON.stringify(last))
  })

  // ---------- 远程转发（指定端口 + 事件过滤） ----------
  const tgt = net.createServer((s) => s.on('data', () => {}))
  await new Promise((r) => tgt.listen(18097, '127.0.0.1', r))
  const r2 = await tf.forwardStart(server, { id: 'r2', name: '', kind: 'remote', bindAddr: '127.0.0.1', bindPort: 19555, destHost: '127.0.0.1', destPort: 18097 })
  const c2 = pool.__state.clients[pool.__state.clients.length - 1]
  await ok('remote: forwardIn 使用配置端口', () => assert(c2.forwardInCalls.some(([, p]) => p === 19555)))
  const { PassThrough } = require('stream')
  c2.emit('tcp connection', { srcIP: '1.2.3.4', srcPort: 5, destIP: '127.0.0.1', destPort: 19555 }, () => new PassThrough())
  await sleep(120)
  await ok('remote: 本隧道连接被计数', () => {
    const l = tf.listForwards().find((f) => f.id === 'r2')
    assert(l.connections === 1, l.connections)
  })
  c2.emit('tcp connection', { srcIP: 'x', srcPort: 1, destIP: 'y', destPort: 9999 }, () => new PassThrough())
  await sleep(60)
  await ok('remote: 其他端口事件被忽略', () => {
    const l = tf.listForwards().find((f) => f.id === 'r2')
    assert(l.connections === 1, l.connections)
  })
  await tf.forwardStop('r2')
  tgt.close()
  await ok('remote: 停止时解绑', () => assert(c2.unforwardInCalls.length === 1, JSON.stringify(c2.unforwardInCalls)))

  // ---------- 断线重连 ----------
  await tf.forwardStart(server, { id: 't2', name: '', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19444, destHost: 'd', destPort: 80 })
  const c3 = pool.__state.clients[pool.__state.clients.length - 1]
  c3.emit('close')
  await sleep(60)
  await ok('reconnect: 进入 reconnecting', () => {
    const l = tf.listForwards().find((f) => f.id === 't2')
    assert(l.state === 'reconnecting', l.state)
  })
  await sleep(1400)
  await ok('reconnect: 自动恢复 running', () => {
    const l = tf.listForwards().find((f) => f.id === 't2')
    assert(l.state === 'running', l.state)
  })
  const back = net.connect(19444, '127.0.0.1')
  await new Promise((r) => back.once('connect', r))
  back.destroy()
  await ok('reconnect: 本地监听端口保持可用', () => assert(true))
  await tf.forwardStop('t2')

  // ---------- 启动中被停止（竞态） ----------
  pool.__state.delayMs = 150
  const pending = tf.forwardStart(server, { id: 'race', name: '', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19666, destHost: 'd', destPort: 80 })
  await sleep(20)
  await tf.forwardStop('race')
  const raceRt = await pending
  pool.__state.delayMs = 0
  await ok('race: 启动中停止后不会回到 running', () => {
    assert(!tf.listForwards().find((f) => f.id === 'race'), '记录应已删除')
    assert(raceRt.state === 'stopped', 'state=' + raceRt.state)
  })

  // ---------- 重连中被停止 ----------
  await tf.forwardStart(server, { id: 't6', name: '', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19667, destHost: 'd', destPort: 80 })
  const c6 = pool.__state.clients[pool.__state.clients.length - 1]
  pool.__state.delayMs = 200
  c6.emit('close')
  await sleep(1100) // 重连定时器已触发，bringUp 正在等连接
  await tf.forwardStop('t6')
  await sleep(400)
  pool.__state.delayMs = 0
  await ok('race: 重连中被停止不会残留监听', async () => {
    assert(!tf.listForwards().find((f) => f.id === 't6'))
    const alive = await new Promise((resolve) => {
      const c = net.connect(19667, '127.0.0.1')
      c.once('connect', () => {
        c.destroy()
        resolve(true)
      })
      c.once('error', () => resolve(false))
    })
    assert.strictEqual(alive, false, '端口不应仍在监听')
  })

  // ---------- 错误表面 ----------
  pool.__state.failNextConnect = new Error('auth failed')
  let started = false
  try {
    await tf.forwardStart(server, { id: 't4', name: '', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19777, destHost: 'd', destPort: 80 })
    started = true
  } catch (e) {
    assert(/auth failed/.test(e.message))
  }
  await ok('error: 连接失败时记录 error 状态', () => {
    assert(!started)
    const l = tf.listForwards().find((f) => f.id === 't4')
    assert(l && l.state === 'error' && /auth failed/.test(l.error || ''), JSON.stringify(l))
  })
  await tf.forwardStop('t4')

  // ---------- 全部停止 ----------
  await tf.forwardStart(server, { id: 't5', name: '', kind: 'dynamic', bindAddr: '127.0.0.1', bindPort: 19778, destHost: '', destPort: 0 })
  await tf.forwardStopAll()
  await ok('stopAll: 清空所有隧道', () => assert(tf.listForwards().length === 0, JSON.stringify(tf.listForwards())))

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('HARNESS ERROR', e)
  process.exit(2)
})
