const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')
const esbuild = require('esbuild')
const { normalizeBuiltModule } = require('./build-helpers.cjs')

const out = path.join(__dirname, '.build', 'archive.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'electron/services/archive.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'silent',
  external: ['ssh2', 'electron', './ssh-pool', './logger', './local-fs', './sftp-cli']
})
normalizeBuiltModule(out)
const { archiveFormatOf, isArchiveName, archiveLocalCreate, archiveLocalExtract } = require(out)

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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-archive-'))
fs.writeFileSync(path.join(root, 'a.txt'), 'hello')
fs.writeFileSync(path.join(root, 'b.txt'), 'world')
fs.mkdirSync(path.join(root, 'sub'))
fs.writeFileSync(path.join(root, 'sub', 'c.txt'), 'nested')

;(async () => {
  await ok('archiveFormatOf 识别 zip/tar.gz/tgz/tar，其余为 null', () => {
    assert.strictEqual(archiveFormatOf('a.zip'), 'zip')
    assert.strictEqual(archiveFormatOf('a.TAR.GZ'), 'targz')
    assert.strictEqual(archiveFormatOf('a.tgz'), 'targz')
    assert.strictEqual(archiveFormatOf('a.tar'), 'targz')
    assert.strictEqual(archiveFormatOf('a.rar'), null)
    assert.strictEqual(isArchiveName('backup.zip'), true)
    assert.strictEqual(isArchiveName('notes.txt'), false)
  })

  await ok('本地 zip 压缩→解压 往返（多文件 + 目录）', async () => {
    const dest = path.join(root, 'out.zip')
    await archiveLocalCreate(root, ['a.txt', 'sub'], dest)
    assert.ok(fs.existsSync(dest))
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-unzip-'))
    await archiveLocalExtract(dest, dir2)
    assert.strictEqual(fs.readFileSync(path.join(dir2, 'a.txt'), 'utf8'), 'hello')
    assert.strictEqual(fs.readFileSync(path.join(dir2, 'sub', 'c.txt'), 'utf8'), 'nested')
    fs.rmSync(dir2, { recursive: true, force: true })
  })

  await ok('本地 tar.gz 压缩→解压 往返', async () => {
    const dest = path.join(root, 'out.tar.gz')
    await archiveLocalCreate(root, ['a.txt', 'b.txt', 'sub'], dest)
    assert.ok(fs.existsSync(dest))
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-untar-'))
    await archiveLocalExtract(dest, dir3)
    assert.strictEqual(fs.readFileSync(path.join(dir3, 'b.txt'), 'utf8'), 'world')
    assert.strictEqual(fs.readFileSync(path.join(dir3, 'sub', 'c.txt'), 'utf8'), 'nested')
    fs.rmSync(dir3, { recursive: true, force: true })
  })

  await ok('条目名含路径分隔符 → 拒绝（防逃逸）', async () => {
    await assert.rejects(
      () => archiveLocalCreate(root, ['sub/c.txt'], path.join(root, 'evil.zip')),
      /条目名无效/
    )
    await assert.rejects(
      () => archiveLocalCreate(root, ['..'], path.join(root, 'evil.zip')),
      /条目名无效/
    )
  })

  await ok('不支持的扩展名 → 拒绝', async () => {
    await assert.rejects(
      () => archiveLocalCreate(root, ['a.txt'], path.join(root, 'out.rar')),
      /仅支持/
    )
  })

  await ok('非绝对路径 → 拒绝', async () => {
    await assert.rejects(() => archiveLocalExtract('relative.zip', root), /绝对路径/)
  })

  fs.rmSync(root, { recursive: true, force: true })
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
