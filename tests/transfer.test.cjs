const Module = require('module')
const path = require('path')
const assert = require('assert')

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

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    console.log('PASS', name)
    pass++
  } catch (e) {
    console.log('FAIL', name, '-', e.message)
    fail++
  }
}

ok('续传：远端小于本地 → 从远端大小继续', () => {
  assert.strictEqual(sftp.computeUploadStart(1000, 400), 400)
})
ok('续传：远端不小于本地 → 从头覆盖（防止脏数据）', () => {
  assert.strictEqual(sftp.computeUploadStart(1000, 1000), 0)
  assert.strictEqual(sftp.computeUploadStart(1000, 1500), 0)
})
ok('续传：远端不存在 → 从头', () => {
  assert.strictEqual(sftp.computeUploadStart(1000, 0), 0)
})
ok('下载续传：本地部分 < 远端 → 断点继续', () => {
  assert.strictEqual(sftp.computeDownloadStart(300, 900), 300)
})
ok('下载续传：本地已完整或超出 → 重新下载', () => {
  assert.strictEqual(sftp.computeDownloadStart(900, 900), 0)
  assert.strictEqual(sftp.computeDownloadStart(1200, 900), 0)
})
ok('瞬时错误判定：连接重置/超时/管道断裂应重试', () => {
  for (const msg of ['read ECONNRESET', 'connect ETIMEDOUT', 'write EPIPE', 'Broken pipe', 'Connection lost', 'Channel closed', 'reply was never sent', 'Channel not open', 'Bad message (protocol error)', '上传收尾超时（等待写入完成超过 15 秒）', '上传停滞超过 60 秒无进展', '写入确认超时（30 秒）：服务器未确认数据块', '上传校验失败：远端 10 字节，本地 20 字节', '写入不完整（第 0 字节起：0/1024）']) {
    assert(sftp.isTransientTransferError(new Error(msg)), msg)
  }
})
ok('永久错误判定：权限/路径类不重试', () => {
  for (const msg of ['Permission denied', 'No such file', 'Failure', 'Host denied (verification failed)', 'TRANSFER_CANCELLED']) {
    assert(!sftp.isTransientTransferError(new Error(msg)), msg)
  }
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
