const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const sftp = require(path.join(BUILD, 'sftp.cjs'))
const stub = require(path.join(BUILD, 'ssh-pool.cjs'))
const localFs = require(path.join(BUILD, 'local-fs.cjs'))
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

const SERVER = { id: 'srv-dl', host: 'h', port: 22, username: 'u' }
const MTIME_S = 1700000000

function tmpDir(tag = 'dl') {
  return fs.mkdtempSync(path.join(os.tmpdir(), `shelflux-${tag}-`))
}

function useFake(opts = {}) {
  const f = new FakeSftp()
  Object.assign(f, opts)
  stub.__tstate.fake = f
  return f
}

function partOf(target) {
  return `${path.dirname(target)}/.${path.basename(target)}.shelflux-part`
}

function metaOf(target) {
  return `${partOf(target)}.json`
}

function writeMeta(target, { size, mtimeMs = MTIME_S * 1000, remote = '/r/file.bin' }) {
  fs.writeFileSync(
    metaOf(target),
    JSON.stringify({
      v: 1,
      direction: 'download',
      sourceSize: size,
      sourceMtimeMs: mtimeMs,
      remotePath: remote,
      createdAt: Date.now()
    })
  )
}

const download = (remote, local, taskId, concurrency = 2, overwrite = false, preserveMtime = false) =>
  sftp.sftpDownload(SERVER, remote, local, taskId, 0, concurrency, overwrite, preserveMtime)

;(async () => {
  await ok('新下载：写暂存 → 校验 → 原子替换目标，暂存与元数据清理干净', async () => {
    const dir = tmpDir('dl-new')
    const target = path.join(dir, 'file.bin')
    const data = Buffer.alloc(200 * 1024, 5)
    const fake = useFake()
    fake.files.set('/r/file.bin', data)
    fake.mtimes.set('/r/file.bin', MTIME_S)
    fs.writeFileSync(target, 'OLD')

    await download('/r/file.bin', target, 'd1', 2, true)
    assert.ok(fs.readFileSync(target).equals(data), '目标内容应与远端一致')
    assert.strictEqual(fs.existsSync(partOf(target)), false, '暂存应已清理')
    assert.strictEqual(fs.existsSync(metaOf(target)), false, '暂存元数据应已清理')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('默认不覆盖：本地目标已存在时拒绝下载且原文件保持不变', async () => {
    const dir = tmpDir('dl-no-overwrite')
    const target = path.join(dir, 'file.bin')
    const fake = useFake()
    fake.files.set('/r/file.bin', Buffer.alloc(32 * 1024, 5))
    fake.mtimes.set('/r/file.bin', MTIME_S)
    const old = Buffer.from('KEEP-ME')
    fs.writeFileSync(target, old)

    await assert.rejects(
      () => download('/r/file.bin', target, 'd1-no-overwrite'),
      /目标文件已存在，未覆盖/
    )
    assert.ok(fs.readFileSync(target).equals(old), '拒绝时旧目标必须保持完整')
    assert.strictEqual(fake.readCalls.length, 0, '拒绝时不应开始下载')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('续传：暂存前缀与远端一致 → 范围流从 100KB 开始，不重复下载', async () => {
    const dir = tmpDir('dl-resume')
    const target = path.join(dir, 'file.bin')
    const data = Buffer.alloc(300 * 1024, 7)
    const fake = useFake()
    fake.files.set('/r/file.bin', data)
    fake.mtimes.set('/r/file.bin', MTIME_S)
    fs.writeFileSync(partOf(target), data.subarray(0, 100 * 1024))
    writeMeta(target, { size: data.length, remote: '/r/file.bin' })

    await download('/r/file.bin', target, 'd2', 2, true)
    assert.ok(fs.readFileSync(target).equals(data), '续传后内容应完整')
    // 第一次读取是续传前的尾部一致性校验；真正下载的范围流在最后
    assert.strictEqual(fake.readCalls[fake.readCalls.length - 1].start, 100 * 1024, '下载流应从已确认偏移开始')
    assert.strictEqual(fs.existsSync(partOf(target)), false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('远端同大小但 mtime/内容已变 → 丢弃暂存，从头下载（绝不拼接）', async () => {
    const dir = tmpDir('dl-stale')
    const target = path.join(dir, 'file.bin')
    const data = Buffer.alloc(64 * 1024, 8)
    const fake = useFake()
    fake.files.set('/r/file.bin', data)
    fake.mtimes.set('/r/file.bin', MTIME_S + 60)
    // 旧暂存同大小、内容不同，元数据记录的是旧 mtime
    fs.writeFileSync(partOf(target), Buffer.alloc(data.length, 0x33))
    writeMeta(target, { size: data.length, mtimeMs: MTIME_S * 1000, remote: '/r/file.bin' })

    await download('/r/file.bin', target, 'd3')
    assert.strictEqual(fake.readCalls[0].start, 0, '来源变化必须从头读取')
    assert.ok(fs.readFileSync(target).equals(data), '目标应是新内容')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('读取中途失败 → 旧目标不被破坏，暂存保留已落盘字节可续传', async () => {
    const dir = tmpDir('dl-fail')
    const target = path.join(dir, 'file.bin')
    const data = Buffer.alloc(128 * 1024, 9)
    const fake = useFake({ failReadAlways: 'EACCES: permission denied', failReadAfterBytes: 32 * 1024 })
    fake.files.set('/r/file.bin', data)
    fake.mtimes.set('/r/file.bin', MTIME_S)
    const old = Buffer.from('OLD-VERSION')
    fs.writeFileSync(target, old)

    await assert.rejects(
      () => download('/r/file.bin', target, 'd4', 2, true),
      /permission denied|下载失败/
    )
    assert.ok(fs.readFileSync(target).equals(old), '失败时旧目标必须保持完整')
    assert.strictEqual(fs.statSync(partOf(target)).size, 32 * 1024, '已确认字节应留在暂存中')
    assert.ok(fs.existsSync(metaOf(target)), '暂存元数据应保留以支持续传')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('目录并发下载：全局并发不超过设置值', async () => {
    const dir = tmpDir('dl-conc')
    const fake = useFake({ readDelayMs: 12, readChunkSize: 8 * 1024 })
    fake.dirs.add('/r/dir')
    for (let i = 0; i < 8; i++) {
      const p = `/r/dir/f${i}.bin`
      fake.files.set(p, Buffer.alloc(24 * 1024, i))
      fake.mtimes.set(p, MTIME_S)
    }
    await download('/r/dir', dir, 'd5', 2)
    assert.ok(fake.maxActiveReads <= 2, `并发峰值 ${fake.maxActiveReads} 应 ≤ 2`)
    for (let i = 0; i < 8; i++) {
      assert.ok(fs.readFileSync(path.join(dir, `f${i}.bin`)).equals(Buffer.alloc(24 * 1024, i)))
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('目录完成进度：done 的 transferred/total 等于真实总字节', async () => {
    const dir = tmpDir('dl-progress')
    const taskId = 'd6'
    const fake = useFake()
    fake.dirs.add('/r/prog')
    fake.files.set('/r/prog/a.bin', Buffer.alloc(10 * 1024, 1))
    fake.files.set('/r/prog/b.bin', Buffer.alloc(20 * 1024, 2))
    fake.mtimes.set('/r/prog/a.bin', MTIME_S)
    fake.mtimes.set('/r/prog/b.bin', MTIME_S)

    await download('/r/prog', dir, taskId, 2)
    const done = localFs.__seen
      .filter((e) => e[0] === 'progress' && e[1] === taskId && e[5] === 'done')
      .pop()
    assert.ok(done, '应有 done 进度事件')
    assert.strictEqual(done[2], 30 * 1024, 'done 已传字节应等于总字节')
    assert.strictEqual(done[3], 30 * 1024, 'done 总量应等于总字节')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('符号链接不跟随：目录下载不递归链接目标', async () => {
    const dir = tmpDir('dl-link')
    const fake = useFake()
    fake.dirs.add('/r/tree')
    fake.files.set('/r/tree/a.bin', Buffer.alloc(4 * 1024, 3))
    fake.symlinks.add('/r/tree/linkdir')
    fake.mtimes.set('/r/tree/a.bin', MTIME_S)

    await download('/r/tree', dir, 'd7', 2)
    assert.ok(fs.existsSync(path.join(dir, 'a.bin')), '普通文件应下载')
    assert.strictEqual(fs.existsSync(path.join(dir, 'linkdir')), false, '符号链接不应被复制')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await ok('目录下载跳过内部暂存/备份文件，文件列表也不暴露它们', async () => {
    const dir = tmpDir('dl-artifact')
    const fake = useFake()
    fake.dirs.add('/r/art')
    fake.files.set('/r/art/keep.bin', Buffer.alloc(2048, 4))
    fake.files.set('/r/art/.x.bin.shelflux-part', Buffer.alloc(1024, 6))
    fake.files.set('/r/art/.y.bin.shelflux-bak', Buffer.alloc(1024, 7))
    fake.files.set('/r/art/.z.bin.shelflux-bak-abc123', Buffer.alloc(1024, 8))
    fake.mtimes.set('/r/art/keep.bin', MTIME_S)

    const listed = (await sftp.sftpList(SERVER, '/r/art')).map((e) => e.name)
    assert.deepStrictEqual(listed, ['keep.bin'], '列表应只显示用户文件')

    await download('/r/art', dir, 'd8', 2)
    assert.deepStrictEqual(fs.readdirSync(dir), ['keep.bin'], '内部产物不应被同步到本地')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  stub.__tstate.fake = null
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
