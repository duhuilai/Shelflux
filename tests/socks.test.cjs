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
  const seen = []
  pool.FakeClient.prototype.forwardOut = function (sh, sp, dh, dp, cb) {
    seen.push([dh, dp])
    const { PassThrough } = require('stream')
    const s = new PassThrough()
    s.on('data', () => {})
    setImmediate(() => cb(null, s))
  }
  const server = { id: 's', protocol: 'ssh', host: 'h', port: 22, username: 'u' }
  await tf.forwardStart(server, { id: 'd1', name: '', kind: 'dynamic', bindAddr: '127.0.0.1', bindPort: 19888, destHost: '', destPort: 0 })

  const req = (buf) =>
    new Promise((resolve) => {
      const c = net.connect(19888, '127.0.0.1')
      let out = Buffer.alloc(0)
      c.on('data', (d) => (out = Buffer.concat([out, d])))
      c.once('connect', () => c.write(buf))
      setTimeout(() => resolve(out), 300)
    })

  let r = await req(Buffer.from([5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, 0x46, 0x73]))
  await ok('socks: IPv4 目标解析', () => {
    assert.strictEqual(r[1], 0)
    assert.deepStrictEqual(seen[seen.length - 1], ['127.0.0.1', 18035])
  })

  const host = Buffer.from('example.com')
  r = await req(Buffer.concat([Buffer.from([5, 1, 0, 5, 1, 0, 3, host.length]), host, Buffer.from([0x1f, 0x90])]))
  await ok('socks: 域名目标解析', () => {
    assert.strictEqual(r[1], 0)
    assert.deepStrictEqual(seen[seen.length - 1], ['example.com', 8080])
  })

  const v6 = Buffer.alloc(16)
  v6[15] = 1
  r = await req(Buffer.concat([Buffer.from([5, 1, 0, 5, 1, 0, 4]), v6, Buffer.from([0x00, 0x50])]))
  await ok('socks: IPv6 目标解析', () => {
    assert.strictEqual(r[1], 0)
    assert.strictEqual(seen[seen.length - 1][0], '0:0:0:0:0:0:0:1')
    assert.strictEqual(seen[seen.length - 1][1], 80)
  })

  // 分片到达：请求头跨两个 TCP 段，不能被误判为不支持的地址类型而断开
  const reqSplit = (b1, b2) =>
    new Promise((resolve) => {
      const c = net.connect(19888, '127.0.0.1')
      let out = Buffer.alloc(0)
      c.on('data', (d) => (out = Buffer.concat([out, d])))
      c.once('connect', () => {
        c.write(b1)
        setTimeout(() => c.write(b2), 60)
      })
      setTimeout(() => resolve(out), 400)
    })
  r = await reqSplit(Buffer.from([5, 1, 0, 5, 1, 0, 1, 127]), Buffer.from([0, 0, 1, 0x46, 0x73]))
  await ok('socks: 请求头分片到达仍能完成握手', () => {
    assert.strictEqual(r[3], 0)
    assert.deepStrictEqual(seen[seen.length - 1], ['127.0.0.1', 18035])
  })

  const beforeCmd = seen.length
  r = await req(Buffer.from([5, 1, 0, 5, 2, 0, 1, 127, 0, 0, 1, 0x00, 0x50]))
  await ok('socks: 非 CONNECT 命令返回 0x07 且不转发', () => {
    // r[0..1] 是认证应答 [5,0]，连接应答从 r[2] 开始，rep 在 r[3]
    assert.strictEqual(r[3], 7)
    assert.strictEqual(seen.length, beforeCmd)
  })

  r = await req(Buffer.from([5, 1, 0, 5, 1, 0, 5]))
  await ok('socks: 不支持的地址类型返回 0x08', () => {
    assert.strictEqual(r[3], 8)
  })

  await tf.forwardStop('d1')
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('HARNESS ERROR', e)
  process.exit(2)
})
