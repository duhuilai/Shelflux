const path = require('path')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const ipc = require(path.join(BUILD, 'ipc-security-unit.cjs'))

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

ok('IPC 仅信任当前窗口主 frame，拒绝子 frame、失效窗口与其他 sender', () => {
  const mainFrame = { id: 'main' }
  const contents = { isDestroyed: () => false, mainFrame }
  assert.strictEqual(ipc.isTrustedIpcEvent({ sender: contents, senderFrame: mainFrame }, contents), true)
  assert.strictEqual(ipc.isTrustedIpcEvent({ sender: contents, senderFrame: { id: 'iframe' } }, contents), false)
  assert.strictEqual(ipc.isTrustedIpcEvent({ sender: {}, senderFrame: mainFrame }, contents), false)
  assert.strictEqual(ipc.isTrustedIpcEvent({ sender: contents }, contents), false)
  assert.strictEqual(ipc.isTrustedIpcEvent(null, contents), false)
  assert.strictEqual(ipc.isTrustedIpcEvent({ sender: contents, senderFrame: mainFrame }, null), false)
  const destroyed = { isDestroyed: () => true, mainFrame }
  assert.strictEqual(ipc.isTrustedIpcEvent({ sender: destroyed, senderFrame: mainFrame }, destroyed), false)
})

ok('外部链接只允许 http/https 协议', () => {
  assert.strictEqual(ipc.isExternalHttpUrl('https://github.com/duhuilai/Shelflux'), true)
  assert.strictEqual(ipc.isExternalHttpUrl('http://example.test/path?q=1'), true)
  assert.strictEqual(ipc.isExternalHttpUrl('file:///etc/passwd'), false)
  assert.strictEqual(ipc.isExternalHttpUrl('javascript:alert(1)'), false)
  assert.strictEqual(ipc.isExternalHttpUrl('mailto:test@example.test'), false)
  assert.strictEqual(ipc.isExternalHttpUrl('not a url'), false)
  assert.strictEqual(ipc.isExternalHttpUrl(''), false)
})

ok('应用导航仅允许当前入口或开发服务器同源地址', () => {
  const current = 'file:///Applications/Shelflux.app/Contents/Resources/app.asar/out/renderer/index.html'
  assert.strictEqual(ipc.isAllowedAppNavigation(current, current), true)
  assert.strictEqual(
    ipc.isAllowedAppNavigation(
      'file:///Applications/Shelflux.app/Contents/Resources/app.asar/out/renderer/index.html?tab=1',
      current
    ),
    true
  )
  assert.strictEqual(ipc.isAllowedAppNavigation('file:///tmp/evil.html', current), false)
  assert.strictEqual(
    ipc.isAllowedAppNavigation('http://localhost:5173/src/main.tsx', 'http://localhost:5173/', 'http://localhost:5173/'),
    true
  )
  assert.strictEqual(
    ipc.isAllowedAppNavigation('http://localhost:5174/', 'http://localhost:5173/', 'http://localhost:5173/'),
    false
  )
  assert.strictEqual(ipc.isAllowedAppNavigation('https://github.com', current), false)
  assert.strictEqual(ipc.isAllowedAppNavigation('not a url', current), false)
})

ok('本地路径兼容 POSIX / Windows 盘符 / UNC，拒绝相对与非法路径', () => {
  assert.strictEqual(ipc.isLocalAbsolutePath('/Users/alice/file.txt'), true)
  assert.strictEqual(ipc.isLocalAbsolutePath('C:\\Users\\alice\\file.txt'), true)
  assert.strictEqual(ipc.isLocalAbsolutePath('D:/work/file.txt'), true)
  assert.strictEqual(ipc.isLocalAbsolutePath('\\\\server\\share\\file.txt'), true)
  assert.strictEqual(ipc.isLocalAbsolutePath('//server/share/file.txt'), true)
  assert.strictEqual(ipc.isLocalAbsolutePath('relative/file.txt'), false)
  assert.strictEqual(ipc.isLocalAbsolutePath('C:relative.txt'), false)
  assert.strictEqual(ipc.isLocalAbsolutePath('\\\\server'), false)
  assert.strictEqual(ipc.isLocalAbsolutePath('//server'), false)
  assert.strictEqual(ipc.isLocalAbsolutePath('/tmp/bad\u0000name'), false)
  assert.strictEqual(ipc.isLocalAbsolutePath('/' + 'a'.repeat(ipc.MAX_PATH_LENGTH)), false)
  assert.strictEqual(ipc.isLocalAbsolutePath(null), false)
})

ok('远端 SFTP 路径只接受 POSIX 绝对路径', () => {
  assert.strictEqual(ipc.isRemotePosixAbsolutePath('/var/log/auth.log'), true)
  assert.strictEqual(ipc.isRemotePosixAbsolutePath('relative/path'), false)
  assert.strictEqual(ipc.isRemotePosixAbsolutePath('C:\\Windows\\System32'), false)
  assert.strictEqual(ipc.isRemotePosixAbsolutePath('/tmp/bad\nname'), false)
  assert.strictEqual(ipc.isRemotePosixAbsolutePath(''), false)
  assert.strictEqual(ipc.isRemotePosixAbsolutePath(undefined), false)
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
