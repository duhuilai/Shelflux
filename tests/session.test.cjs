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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

const server = {
  id: 'srvA',
  protocol: 'ssh',
  host: 'h',
  port: 22,
  username: 'u',
  tunnels: [
    { id: 's1', name: 'db', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19001, destHost: '10.0.0.5', destPort: 3306, mode: 'session' },
    { id: 's2', name: 'proxy', kind: 'dynamic', bindAddr: '127.0.0.1', bindPort: 19002, destHost: '', destPort: 0, mode: 'session' }
  ]
}

;(async () => {
  await tf.sessionOpened(server)
  await ok('sessionOpened: 拉起全部随连接隧道', () => {
    const l = tf.listForwards()
    assert(l.length === 2 && l.every((f) => f.owner === 'session'), JSON.stringify(l.map((f) => [f.id, f.owner])))
  })

  const before = pool.__state.clients.length
  await tf.sessionOpened(server)
  await ok('第二个页签不重复建连', () => assert(pool.__state.clients.length === before, pool.__state.clients.length + ' vs ' + before))

  await tf.sessionClosed('srvA')
  await ok('关闭一个页签仍保留隧道', () => assert(tf.listForwards().length === 2))

  await tf.sessionClosed('srvA')
  await sleep(50)
  await ok('最后一个页签关闭后回收', () => assert(tf.listForwards().length === 0, JSON.stringify(tf.listForwards())))

  const manualServer = { id: 'srvB', protocol: 'ssh', host: 'b', port: 22, username: 'u' }
  await tf.forwardStart(manualServer, { id: 'm1', name: 'manual', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19003, destHost: 'd', destPort: 80 }, 'global')
  await tf.sessionOpened({
    ...manualServer,
    tunnels: [{ id: 'm1', name: 'manual', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19003, destHost: 'd', destPort: 80, mode: 'manual' }]
  })
  await tf.sessionClosed('srvB')
  await ok('manual 隧道不受连接生命周期影响', () => {
    const f = tf.listForwards().find((x) => x.id === 'm1')
    assert(f && f.state === 'running')
  })

  await tf.sessionClosed('ghost')
  await ok('未知服务器的 sessionClosed 无害', () => assert(tf.listForwards().length === 1))

  // 删除服务器后引用计数应一并清理
  const srvC = {
    id: 'srvC',
    protocol: 'ssh',
    host: 'c',
    port: 22,
    username: 'u',
    tunnels: [{ id: 'c1', name: 'c', kind: 'local', bindAddr: '127.0.0.1', bindPort: 19004, destHost: 'd', destPort: 80, mode: 'session' }]
  }
  await tf.sessionOpened(srvC)
  tf.forwardStopForMissingServers(new Set())
  await sleep(80)
  await tf.sessionOpened(srvC)
  await tf.sessionClosed('srvC')
  await sleep(80)
  await ok('GC 清理 session 引用计数', () => assert(tf.listForwards().length === 0, JSON.stringify(tf.listForwards().map((f) => f.id))))


  await tf.forwardStopAll()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('HARNESS ERROR', e)
  process.exit(2)
})
