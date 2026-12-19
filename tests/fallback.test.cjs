const Module = require('module')
const path = require('path')
const assert = require('assert')
const fs = require('fs')
const os = require('os')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  if (request === './ssh-pool') return path.join(BUILD, 'ssh-pool.cjs')
  if (request === './logger') return path.join(BUILD, 'logger.cjs')
  if (request === './local-fs') return path.join(BUILD, 'local-fs.cjs')
  if (request === './sftp-cli') return path.join(BUILD, 'sftp-cli.cjs')
  return origResolve.call(this, request, ...args)
}
const sftp = require(path.join(BUILD, 'sftp.cjs'))
const pool = require(path.join(BUILD, 'ssh-pool.cjs'))
const cli = require(path.join(BUILD, 'sftp-cli.cjs'))

let pass = 0, fail = 0
async function ok(name, fn) {
  try { await fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

;(async () => {
  const server = { id: 'fb1', protocol: 'sftp', host: 'h', port: 22, username: 'u' }
  const canFallback = process.platform === 'darwin'
  const fallbackError = 'Channel open failure: subsystem request failed'
  const dir = path.join(os.tmpdir(), `fb-ul-dir-${Date.now()}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'x.txt'), 'hello')
  const file = path.join(os.tmpdir(), `fb-ul-file-${Date.now()}.txt`)
  fs.writeFileSync(file, 'hello')

  await ok('下载目录：SFTP 子系统不可用时走 CLI 目录通道并保留覆盖选项', async () => {
    if (!canFallback) return
    pool.__tstate.nextError = new Error(fallbackError)
    cli.__calls.length = 0
    cli.cliIsDir.__result = true
    const tmpLocal = path.join(os.tmpdir(), `fb-dl-${Date.now()}`)
    await sftp.sftpDownload(server, '/app/demo', tmpLocal, 'task-d1', 0, 3, true)
    const call = cli.__calls.find(c => c[0] === 'downloaddir')
    assert.ok(call, JSON.stringify(cli.__calls))
    assert.strictEqual(call[3], true, '覆盖参数应传给 CLI')
  })

  await ok('下载单文件：SFTP 子系统不可用时走 CLI 文件通道', async () => {
    if (!canFallback) return
    pool.__tstate.nextError = new Error(fallbackError)
    cli.__calls.length = 0
    cli.cliIsDir.__result = false
    const tmpLocal = path.join(os.tmpdir(), `fb-dl-${Date.now()}`, 'file.txt')
    await sftp.sftpDownload(server, '/app/a.txt', tmpLocal, 'task-d2', 0, 3, true)
    const call = cli.__calls.find(c => c[0] === 'download')
    assert.ok(call, JSON.stringify(cli.__calls))
    assert.strictEqual(call[3], true)
  })

  await ok('上传目录：SFTP 子系统不可用时走 CLI 目录通道', async () => {
    if (!canFallback) return
    pool.__tstate.nextError = new Error(fallbackError)
    cli.__calls.length = 0
    await sftp.sftpUpload(server, dir, '/remote/dir', 'task-u1', 0, true, 3)
    const call = cli.__calls.find(c => c[0] === 'uploaddir')
    assert.ok(call, JSON.stringify(cli.__calls))
    assert.strictEqual(call[3], false)
  })

  await ok('上传文件：SFTP 子系统不可用时走 CLI 文件通道并保留覆盖选项', async () => {
    if (!canFallback) return
    pool.__tstate.nextError = new Error(fallbackError)
    cli.__calls.length = 0
    await sftp.sftpUpload(server, file, '/remote/file.txt', 'task-u2', 0, true, 3, true)
    const call = cli.__calls.find(c => c[0] === 'upload')
    assert.ok(call, JSON.stringify(cli.__calls))
    assert.strictEqual(call[3], true)
  })

  await ok('主机密钥错误绝不回退 CLI，并返回可操作中文提示', async () => {
    pool.__tstate.nextError = new Error('Host denied (verification failed)')
    cli.__calls.length = 0
    await assert.rejects(
      () => sftp.sftpDownload(server, '/app/x', path.join(os.tmpdir(), 'never-exists-zz/a'), 'task-x', 0, 3),
      /主机密钥已变更.*设置.*安全/s
    )
    assert.strictEqual(cli.__calls.length, 0, '主机密钥失败不得调用 CLI 兜底')
  })

  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(file, { force: true })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('HARNESS', e); process.exit(2) })
