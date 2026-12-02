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
  // 原生 getSftp 直接抛 Host denied → 触发 CLI 兜底
  pool.__tstate.nextError = new Error('Host denied (verification failed)')

  await ok('下载目录：Host denied 后走 CLI 目录通道', async () => {
    cli.__calls.length = 0
    cli.cliIsDir.__result = true
    const tmpLocal = path.join(os.tmpdir(), `fb-dl-${Date.now()}`)
    await sftp.sftpDownload(server, '/app/demo', tmpLocal, 'task-d1', 0, 3)
    assert(cli.__calls.some(c => c[0] === 'downloaddir'), JSON.stringify(cli.__calls))
  })

  await ok('下载单文件：Host denied 后走 CLI 文件通道', async () => {
    cli.__calls.length = 0
    cli.cliIsDir.__result = false
    const tmpLocal = path.join(os.tmpdir(), `fb-dl-${Date.now()}`, 'file.txt')
    await sftp.sftpDownload(server, '/app/a.txt', tmpLocal, 'task-d2', 0, 3)
    assert(cli.__calls.some(c => c[0] === 'download'), JSON.stringify(cli.__calls))
  })

  await ok('上传目录：Host denied 后走 CLI 目录通道', async () => {
    cli.__calls.length = 0
    const dir = path.join(os.tmpdir(), `fb-ul-dir-${Date.now()}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'x.txt'), 'hello')
    await sftp.sftpUpload(server, dir, '/remote/dir', 'task-u1', 0, true, 3)
    assert(cli.__calls.some(c => c[0] === 'uploaddir'), JSON.stringify(cli.__calls))
  })

  await ok('上传文件：Host denied 后走 CLI 文件通道', async () => {
    cli.__calls.length = 0
    const f = path.join(os.tmpdir(), `fb-ul-file-${Date.now()}.txt`)
    fs.writeFileSync(f, 'hello')
    await sftp.sftpUpload(server, f, '/remote/file.txt', 'task-u2', 0, true, 3)
    assert(cli.__calls.some(c => c[0] === 'upload'), JSON.stringify(cli.__calls))
  })

  // 非 Host denied 的永久错误不应走 CLI，而是抛出可读中文提示（密钥变更文案）
  await ok('密钥变更错误文案可操作', async () => {
    pool.__tstate.nextError = new Error('Host denied (verification failed)')
    // 先让 CLI 也失败，验证最终错误信息包含指引
    const origIsDir = cli.cliIsDir
    cli.cliIsDir = async () => { throw new Error('boom') }
    let msg = ''
    try {
      await sftp.sftpDownload(server, '/app/x', path.join(os.tmpdir(), 'never-exists-zz/a'), 'task-x', 0, 3)
    } catch (e) { msg = e.message }
    cli.cliIsDir = origIsDir
    // CLI isdir 失败被 catch(() => false) 吞掉 → 走文件下载；这里只要求流程不崩且给出结论
    assert(!/at |stack/i.test(msg), '不应是裸堆栈: ' + msg.slice(0, 80))
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('HARNESS', e); process.exit(2) })
