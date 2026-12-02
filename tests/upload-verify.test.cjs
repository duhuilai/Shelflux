const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const sftp = require(path.join(BUILD, 'sftp.cjs'))
const stub = require(path.join(BUILD, 'ssh-pool.cjs'))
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

function makeLocal(size) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-verify-'))
  const file = path.join(dir, 'data.bin')
  fs.writeFileSync(file, Buffer.alloc(size, 3))
  return { dir, file, data: fs.readFileSync(file) }
}

function useFake(opts = {}) {
  const f = new FakeSftp()
  Object.assign(f, opts)
  stub.__tstate.fake = f
  return f
}

const SERVER = { id: 'srv-verify', host: 'h', port: 22, username: 'u' }

;(async () => {
  await ok('写确认后报错但远端大小一致 → 视为成功（核心修复）', async () => {
    const size = 36 * 1024
    const { dir, file } = makeLocal(size)
    const fake = useFake({ failWriteAfter: '关闭远端文件超时（模拟）' })
    await sftp.sftpUpload(SERVER, file, '/r/data.bin', 'v1', 0, false, 1, false)
    const stored = fake.files.get('/r/data.bin')
    assert.ok(stored && stored.length === size, '远端应已收到完整内容')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('关闭文件报错 → 不提交、旧目标不变、暂存保留；重试直接收尾成功', async () => {
    const size = 20 * 1024
    const { dir, file, data } = makeLocal(size)
    const fake = useFake({ failClose: '关闭远端文件超时（模拟）' })
    const old = Buffer.alloc(size, 0x44)
    fake.files.set('/r/close.bin', old)

    await assert.rejects(
      () => sftp.sftpUpload(SERVER, file, '/r/close.bin', 'v2', 0, false, 1, false),
      /关闭远端文件超时/
    )
    assert.ok(fake.files.get('/r/close.bin').equals(old), '关闭失败时旧目标必须保持原样')
    const part = fake.files.get('/r/.close.bin.shelflux-part')
    assert.ok(part && part.equals(data), '完整暂存应保留，供直接收尾/续传')

    // 模拟通道恢复后用户点“续传”：不再重传数据，只做校验 + 提交
    fake.failClose = null
    fake.calls.length = 0
    await sftp.sftpUpload(SERVER, file, '/r/close.bin', 'v2b', 0, false, 1, true)
    assert.ok(fake.files.get('/r/close.bin').equals(data), '重试后目标内容应完整')
    assert.strictEqual(fake.files.has('/r/.close.bin.shelflux-part'), false, '提交后暂存应清理')
    const writes = fake.calls.filter((c) => c[0] === 'write')
    assert.strictEqual(writes.length, 0, '暂存已完整时不应再写任何数据块')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('真实写失败（未写入）→ 仍判失败并提示原因', async () => {
    const { dir, file } = makeLocal(4096)
    useFake({ failWrite: 'Permission denied' })
    await assert.rejects(
      () => sftp.sftpUpload(SERVER, file, '/r/denied.bin', 'v3', 0, false, 1, false),
      /Permission denied|上传失败/
    )
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('远端暂存大小不一致 → 失败（校验兜底不误判成功），不提交', async () => {
    const { dir, file } = makeLocal(8192)
    const part = '/r/.short.bin.shelflux-part'
    const fake = useFake({ stats: { [part]: { size: 100 } } })
    // 服务端 stat 报 100 字节，实际也只有 100 字节：不是本地文件的有效前缀
    fake.files.set(part, Buffer.alloc(100, 9))
    await assert.rejects(
      () => sftp.sftpUpload(SERVER, file, '/r/short.bin', 'v4', 0, false, 1, false),
      /上传校验失败|上传失败/
    )
    assert.strictEqual(fake.files.has('/r/short.bin'), false, '校验不通过不得提交目标')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  stub.__tstate.fake = null
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
