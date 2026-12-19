const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

// 打包真实 session-log.ts（run.cjs 构建），electron 打桩
const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron-session.cjs')
  return origResolve.call(this, request, ...args)
}
const slog = require(path.join(BUILD, 'session-log.cjs'))
const electronStub = require(path.join(BUILD, 'electron-session.cjs'))

let pass = 0, fail = 0
async function ok(name, fn) {
  try { await fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-log-test-'))

;(async () => {
  await ok('sanitizeLogHost 阻断路径穿越字符', () => {
    assert.strictEqual(slog.sanitizeLogHost('../../etc/passwd'), 'etc_passwd')
    assert.strictEqual(slog.sanitizeLogHost('///'), 'session')
    assert.strictEqual(slog.sanitizeLogHost('a b/c'), 'a_b_c')
    assert.strictEqual(slog.sanitizeLogHost(''), 'session')
    assert.strictEqual(slog.sanitizeLogHost('x'.repeat(100)).length, 64)
    assert.strictEqual(slog.sanitizeLogHost('db-01.internal'), 'db-01.internal')
  })

  await ok('buildLogFileName = host_时间戳.log', () => {
    const name = slog.buildLogFileName('myhost', new Date(2026, 0, 2, 3, 4, 5))
    assert.strictEqual(name, 'myhost_20260102-030405.log')
    const evil = slog.buildLogFileName('../../evil', new Date(2026, 0, 2, 3, 4, 5))
    assert.ok(!evil.includes('..') && !evil.includes('/') && !evil.includes(path.sep))
  })

  await ok('resolveLogDir：默认/波浪号/规范化', () => {
    const expectedDefault = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Logs', 'Shelflux')
      : path.resolve(path.join(os.tmpdir(), 'shelflux-test-userdata', 'session-logs'))
    assert.strictEqual(slog.resolveLogDir(''), expectedDefault)
    assert.strictEqual(slog.resolveLogDir(undefined), expectedDefault)
    assert.strictEqual(slog.resolveLogDir('~'), os.homedir())
    assert.strictEqual(slog.resolveLogDir('~/logs'), path.join(os.homedir(), 'logs'))
    assert.strictEqual(slog.resolveLogDir('/tmp/x/../y'), path.resolve('/tmp/y'))
  })

  await ok('resolveLogDir 拒绝相对路径与非法字符', () => {
    assert.throws(() => slog.resolveLogDir('relative/logs'), /绝对路径/)
    assert.throws(() => slog.resolveLogDir('/tmp/a\0b'), /非法字符/)
  })

  let s1Path
  await ok('startSessionLog：恶意 host 仍被限制在日志目录内', () => {
    const { filePath } = slog.startSessionLog('s1', '../../evil', tmp)
    s1Path = filePath
    assert.ok(filePath.startsWith(path.resolve(tmp) + path.sep), filePath)
    assert.ok(!path.basename(filePath).includes('..'))
    const header = fs.readFileSync(filePath, 'utf8')
    assert.ok(header.startsWith('# Shelflux session log'))
    assert.ok(header.includes('../../evil')) // 头部保留原始 host 供辨识
  })

  await ok('appendSessionLog 异步写入、剥离 ANSI 转义并由 stop 排空', async () => {
    slog.appendSessionLog('s1', '\x1b[31mred\x1b[0m plain\n')
    slog.appendSessionLog('s1', '\x1b]0;title\x07ok\n')
    await slog.stopSessionLog('s1')
    const content = fs.readFileSync(s1Path, 'utf8')
    assert.ok(content.includes('red plain\n'))
    assert.ok(content.includes('ok\n'))
    assert.ok(!content.includes('\x1b'))
  })

  await ok('同秒重名自动加 -2 后缀', () => {
    const a = slog.startSessionLog('dup-a', 'dup', tmp)
    const b = slog.startSessionLog('dup-b', 'dup', tmp)
    assert.notStrictEqual(a.filePath, b.filePath)
    assert.ok(b.filePath.endsWith('-2.log'), b.filePath)
    slog.stopSessionLog('dup-a')
    slog.stopSessionLog('dup-b')
  })

  await ok('stopSessionLog 后不再写入', async () => {
    const before = fs.statSync(s1Path).size
    slog.appendSessionLog('s1', 'should-not-appear')
    await slog.stopSessionLog('s1')
    assert.strictEqual(fs.statSync(s1Path).size, before)
    assert.strictEqual(slog.getSessionLog('s1'), null)
  })

  await ok('getSessionLog 返回活动日志路径', async () => {
    const { filePath } = slog.startSessionLog('s2', 'host2', tmp)
    assert.deepStrictEqual(slog.getSessionLog('s2'), { filePath })
    await slog.stopSessionLog('s2')
  })

  await ok('写入失败只上报一次错误（不重试风暴）', async () => {
    const { filePath } = slog.startSessionLog('s3', 'errhost', tmp)
    // 用目录顶替文件 → appendFile 必然 EISDIR（'a' 标志会重建被删文件，故不用 unlink）
    fs.unlinkSync(filePath)
    fs.mkdirSync(filePath)
    const fakeWin = { webContents: { send: (ch, payload) => electronStub.__state.events.push({ ch, payload }) } }
    electronStub.__state.windows.push(fakeWin)
    slog.appendSessionLog('s3', 'x')
    slog.appendSessionLog('s3', 'y')
    await slog.stopSessionLog('s3')
    const events = electronStub.__state.events.filter((e) => e.ch === 'session-log-error')
    assert.strictEqual(events.length, 1)
    assert.strictEqual(events[0].payload.session_id, 's3')
    electronStub.__state.windows.length = 0
  })

  await ok('openSessionLogDir 只打开活动日志所在目录', async () => {
    const { filePath } = slog.startSessionLog('s4', 'host4', tmp)
    electronStub.__state.opened.length = 0
    await slog.openSessionLogDir('s4')
    assert.deepStrictEqual(electronStub.__state.opened, [path.dirname(filePath)])
    await slog.stopSessionLog('s4')
  })

  await ok('closeAllSessionLogs 排空写入并清空全部活动日志', async () => {
    const { filePath } = slog.startSessionLog('s5', 'host5', tmp)
    slog.appendSessionLog('s5', 'flush-before-exit\n')
    await slog.closeAllSessionLogs()
    assert.strictEqual(slog.getSessionLog('s5'), null)
    assert.ok(fs.readFileSync(filePath, 'utf8').includes('flush-before-exit'))
  })

  await ok('单文件超过 5 MB 自动轮转，历史分片保留', async () => {
    const rotDir = path.join(tmp, 'rotate')
    fs.mkdirSync(rotDir)
    const { filePath } = slog.startSessionLog('rot', 'rot-host', rotDir)
    const chunk = 'x'.repeat(1024 * 1024)
    for (let i = 0; i < 6; i++) slog.appendSessionLog('rot', chunk)
    await slog.stopSessionLog('rot')
    const backup = `${filePath}.1`
    assert.ok(fs.existsSync(backup), '轮转分片应存在')
    assert.ok(fs.statSync(backup).size <= 5 * 1024 * 1024)
    assert.ok(fs.statSync(filePath).size <= 5 * 1024 * 1024)
    assert.ok(fs.statSync(filePath).size > 1_000_000, '剩余内容应写入新分片')
  })

  await ok('日志目录仅保留最近 10 个 Shelflux 日志', async () => {
    const keepDir = path.join(tmp, 'retention')
    fs.mkdirSync(keepDir)
    fs.writeFileSync(path.join(keepDir, 'unrelated.log'), 'keep me')
    for (let i = 0; i < 12; i++) {
      slog.startSessionLog(`keep-${i}`, `keep-host-${i}`, keepDir)
      await slog.stopSessionLog(`keep-${i}`)
    }
    await slog.closeAllSessionLogs()
    const names = fs.readdirSync(keepDir)
    assert.ok(names.includes('unrelated.log'), '不应删除用户自己的日志文件')
    const ours = names.filter((n) => n !== 'unrelated.log')
    assert.strictEqual(ours.length, 10, `应保留 10 个 Shelflux 日志，实际 ${ours.length}`)
  })

  await ok('缺少会话 ID 拒绝开启', () => {
    assert.throws(() => slog.startSessionLog('', 'h', tmp), /会话 ID/)
  })

  await ok('stripAnsi 覆盖 CSI/OSC/字符集序列', () => {
    assert.strictEqual(slog.stripAnsi('\x1b[1;32mok\x1b[0m'), 'ok')
    assert.strictEqual(slog.stripAnsi('\x1b]0;title\x07text'), 'text')
    assert.strictEqual(slog.stripAnsi('\x1b(Bx'), 'x')
    assert.strictEqual(slog.stripAnsi('plain'), 'plain')
  })

  await slog.closeAllSessionLogs()
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('HARNESS ERROR', e)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  process.exit(2)
})
