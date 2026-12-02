/**
 * 远端同服务器复制（sftpCopy）回归：
 * - 先写同目录隐藏暂存，校验字节数后再提交，失败不破坏旧目标
 * - 目录递归复制跳过内部暂存/备份文件与符号链接（链接成环会无限递归）
 */
const path = require('path')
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

const SERVER = { id: 'srv-cp', host: 'h', port: 22, username: 'u' }

function useFake(opts = {}) {
  const f = new FakeSftp()
  Object.assign(f, opts)
  stub.__tstate.fake = f
  return f
}

function partOf(target) {
  return `${path.posix.dirname(target)}/.${path.posix.basename(target)}.shelflux-part`
}

async function rejects(promise, re) {
  let err = null
  try {
    await promise
  } catch (e) {
    err = e
  }
  assert.ok(err, '应当抛错')
  if (re) assert.ok(re.test(err.message), `错误信息应匹配 ${re}，实际：${err.message}`)
  return err
}

;(async () => {
  await ok('复制文件：暂存 → 校验 → 原子提交，暂存不残留', async () => {
    const data = Buffer.alloc(300 * 1024, 7)
    const fake = useFake()
    fake.files.set('/r/a.bin', data)
    await sftp.sftpCopy(SERVER, '/r/a.bin', '/t/a.bin', 'c1')
    assert.ok(fake.files.get('/t/a.bin')?.equals(data), '目标内容应一致')
    assert.strictEqual(fake.files.has(partOf('/t/a.bin')), false, '暂存应已提交消失')
    const names = fake.calls.map((c) => c[0])
    assert.ok(names.includes('writeStream'), '应通过写流写暂存')
    assert.ok(names.includes('ext_rename'), '应使用 posix-rename 原子提交')
  })

  await ok('覆盖已存在目标：内容替换且无备份残留', async () => {
    const data = Buffer.alloc(64 * 1024, 9)
    const fake = useFake()
    fake.files.set('/r/a.bin', data)
    fake.files.set('/t/a.bin', Buffer.from('OLD-CONTENT'))
    await sftp.sftpCopy(SERVER, '/r/a.bin', '/t/a.bin')
    assert.ok(fake.files.get('/t/a.bin').equals(data))
    assert.strictEqual(fake.files.has('/t/.a.bin.shelflux-bak'), false, '提交后不应留下备份')
  })

  await ok('写入失败：旧目标保持完整，错误向上抛出', async () => {
    const fake = useFake({ failWriteStream: 'Connection lost' })
    fake.files.set('/r/a.bin', Buffer.alloc(120 * 1024, 3))
    fake.files.set('/t/a.bin', Buffer.from('KEEP-ME'))
    await rejects(sftp.sftpCopy(SERVER, '/r/a.bin', '/t/a.bin'), /Connection lost/)
    assert.strictEqual(fake.files.get('/t/a.bin').toString(), 'KEEP-ME', '旧目标不得被破坏')
  })

  await ok('暂存大小与源不一致：报错、删除坏暂存、旧目标不变', async () => {
    const fake = useFake()
    fake.files.set('/r/a.bin', Buffer.alloc(50 * 1024, 1))
    fake.files.set('/t/a.bin', Buffer.from('OLD'))
    fake.stats = { [partOf('/t/a.bin')]: { size: 1 } }
    await rejects(sftp.sftpCopy(SERVER, '/r/a.bin', '/t/a.bin'), /复制校验失败/)
    assert.strictEqual(fake.files.get('/t/a.bin').toString(), 'OLD')
    assert.strictEqual(fake.files.has(partOf('/t/a.bin')), false, '坏暂存应清理')
  })

  await ok('源与目标相同 → 直接拒绝，不写任何字节', async () => {
    const fake = useFake()
    fake.files.set('/r/a.bin', Buffer.from('x'))
    await rejects(sftp.sftpCopy(SERVER, '/r/a.bin', '/r/a.bin'), /源和目标相同/)
    assert.strictEqual(fake.calls.filter((c) => c[0] === 'writeStream').length, 0)
  })

  await ok('顶层符号链接 → 拒绝复制（不跟随目标）', async () => {
    const fake = useFake()
    fake.symlinks.add('/r/link')
    await rejects(sftp.sftpCopy(SERVER, '/r/link', '/t/link'), /符号链接/)
  })

  await ok('目录复制：递归复制子目录，跳过内部产物与嵌套符号链接', async () => {
    const fake = useFake()
    fake.dirs.add('/r')
    fake.dirs.add('/r/sub')
    fake.files.set('/r/a.txt', Buffer.from('A'))
    fake.files.set('/r/.a.txt.shelflux-part', Buffer.from('PARTIAL'))
    fake.files.set('/r/.a.txt.shelflux-bak', Buffer.from('BAK'))
    fake.files.set('/r/sub/c.txt', Buffer.from('C'))
    fake.symlinks.add('/r/loop') // 指向父目录的环
    await sftp.sftpCopy(SERVER, '/r', '/new', 'c2')
    assert.strictEqual(fake.files.get('/new/a.txt')?.toString(), 'A')
    assert.strictEqual(fake.files.get('/new/sub/c.txt')?.toString(), 'C')
    assert.strictEqual(fake.files.has('/new/.a.txt.shelflux-part'), false, '内部暂存不得复制')
    assert.strictEqual(fake.files.has('/new/.a.txt.shelflux-bak'), false, '内部备份不得复制')
    assert.strictEqual(fake.files.has('/new/loop'), false, '符号链接不得复制')
    assert.ok(fake.dirs.has('/new/sub'), '应创建子目录')
  })

  if (fail) {
    console.error(`\n✖ copy-remote: ${fail} 项失败`)
    process.exit(1)
  }
  console.log(`\n${pass} passed, 0 failed`)
})()
