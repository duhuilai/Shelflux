const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

// run.cjs 已将 electron/services/sftp.ts 打包为 .build/sftp.cjs（依赖打桩）
const sftp = require(path.join(__dirname, '.build', 'sftp.cjs'))
const stub = require(path.join(__dirname, '.build', 'ssh-pool.cjs'))
const { FakeSftp } = stub

let pass = 0, fail = 0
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

function makeLocal(size, fill = 7) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-upload-'))
  const file = path.join(dir, 'data.bin')
  fs.writeFileSync(file, Buffer.alloc(size, fill))
  return { dir, file, data: fs.readFileSync(file) }
}

const PART = '/remote/.data.bin.shelflux-part'

function fake(opts = {}) {
  const f = new FakeSftp()
  Object.assign(f, opts)
  return f
}

const speedRef = () => ({ last: Date.now(), bytes: 0, speed: 0 })
const call = (api, file, remote = '/remote/data.bin', overwrite = false) =>
  sftp.uploadFile(api, file, remote, 't', fs.statSync(file).size, 0, speedRef(), false, overwrite)

;(async () => {
  await ok('全量上传：写入同目录临时文件，成功后原子提交到目标', async () => {
    const { dir, file, data } = makeLocal(300 * 1024)
    const api = fake()
    await call(api, file)
    const stored = api.files.get('/remote/data.bin')
    assert.ok(stored, '目标应存在')
    assert.ok(stored.equals(data), '内容应与本地一致')
    assert.strictEqual(api.files.has(PART), false, '提交后临时文件应消失')
    const writes = api.calls.filter((c) => c[0] === 'write')
    let expected = 0
    for (const w of writes) {
      assert.strictEqual(w[1], expected)
      expected += w[2]
    }
    assert.strictEqual(expected, data.length)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('断点续传：暂存内容与本地前缀一致 → 从 100KB 继续，不重复', async () => {
    const size = 300 * 1024
    const { dir, file, data } = makeLocal(size)
    const api = fake()
    api.files.set(PART, data.subarray(0, 100 * 1024))
    await call(api, file)
    const writes = api.calls.filter((c) => c[0] === 'write')
    assert.strictEqual(writes[0][1], 100 * 1024, '首块应从未传部分开始')
    assert.ok(api.files.get('/remote/data.bin').equals(data))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('续传时 overwrite=true 只允许替换目标，不丢弃可复用暂存', async () => {
    const size = 300 * 1024
    const { dir, file, data } = makeLocal(size)
    const api = fake()
    api.files.set(PART, data.subarray(0, 100 * 1024))
    await call(api, file, '/remote/data.bin', true)
    const writes = api.calls.filter((c) => c[0] === 'write')
    assert.strictEqual(writes[0][1], 100 * 1024, '应从已确认的 100KB 继续')
    assert.ok(api.files.get('/remote/data.bin').equals(data))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('暂存同大小但内容不同 → 丢弃重传，绝不拼接', async () => {
    const size = 120 * 1024
    const { dir, file, data } = makeLocal(size, 7)
    const api = fake()
    api.files.set(PART, Buffer.alloc(100 * 1024, 0x99))
    await call(api, file)
    const writes = api.calls.filter((c) => c[0] === 'write')
    assert.strictEqual(writes[0][1], 0, '应从 0 重新开始')
    assert.ok(api.files.get('/remote/data.bin').equals(data))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('目标已有同大小但内容不同的旧文件 → 明确允许覆盖时完整替换', async () => {
    const size = 64 * 1024
    const { dir, file, data } = makeLocal(size, 5)
    const api = fake()
    api.files.set('/remote/data.bin', Buffer.alloc(size, 0x11))
    await call(api, file, '/remote/data.bin', true)
    assert.ok(api.files.get('/remote/data.bin').equals(data))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('默认不覆盖：目标已存在时拒绝上传且旧文件保持不变', async () => {
    const size = 32 * 1024
    const { dir, file } = makeLocal(size, 6)
    const api = fake()
    const old = Buffer.alloc(size, 0x11)
    api.files.set('/remote/data.bin', old)
    await assert.rejects(() => call(api, file, '/remote/data.bin', false), /目标文件已存在，未覆盖/)
    assert.ok(api.files.get('/remote/data.bin').equals(old), '拒绝时不得改动旧目标')
    assert.strictEqual(api.calls.filter((c) => c[0] === 'write').length, 0, '拒绝时不得白传数据')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('r+ 不被支持时回退为全量 w 上传', async () => {
    const size = 50 * 1024
    const { dir, file, data } = makeLocal(size)
    const api = fake({ rplusUnsupported: true })
    api.files.set(PART, data.subarray(0, 10 * 1024))
    await call(api, file)
    const opens = api.calls.filter((c) => c[0] === 'open').map((c) => c[2])
    assert.deepStrictEqual(opens, ['r+', 'w'])
    const writes = api.calls.filter((c) => c[0] === 'write')
    assert.strictEqual(writes[0][1], 0)
    assert.ok(api.files.get('/remote/data.bin').equals(data))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('写确认错误 → 上传失败，旧目标不被破坏，暂存保留可续传', async () => {
    const size = 10 * 1024
    const { dir, file } = makeLocal(size)
    const api = fake({ failWrite: 'reply was never sent' })
    const old = Buffer.alloc(size, 0x22)
    api.files.set('/remote/data.bin', old)
    await assert.rejects(() => call(api, file, '/remote/data.bin', true), /reply was never sent/)
    assert.ok(api.files.get('/remote/data.bin').equals(old), '旧目标应保持不变')
    assert.ok(api.files.has(PART), '暂存文件应保留以便续传')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('关闭后暂存大小不一致 → 校验失败，不提交', async () => {
    const size = 10 * 1024
    const { dir, file } = makeLocal(size)
    const api = fake()
    api.files.set(PART, Buffer.alloc(size))
    api.stats = { [PART]: { size: size - 100 } }
    await assert.rejects(() => call(api, file), /上传校验失败/)
    assert.strictEqual(api.files.has('/remote/data.bin'), false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('关闭文件报错 → 上传失败，不提交', async () => {
    const size = 4096
    const { dir, file } = makeLocal(size)
    const api = fake({ failClose: 'Channel closed' })
    await assert.rejects(() => call(api, file), /Channel closed/)
    assert.strictEqual(api.files.has('/remote/data.bin'), false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
