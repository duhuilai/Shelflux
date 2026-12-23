const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')
const { EventEmitter } = require('events')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  return origResolve.call(this, request, ...args)
}
const electron = require(path.join(BUILD, 'electron.cjs'))
const system = require(path.join(BUILD, 'system-unit.cjs'))

let pass = 0
let fail = 0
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

async function main() {
  await ok('Windows 打开方式只允许 .exe / .com 绝对路径', () => {
    assert.strictEqual(system.isAllowedWindowsProgramPath('C:\\Windows\\notepad.exe'), true)
    assert.strictEqual(system.isAllowedWindowsProgramPath('C:\\Tools\\app.COM'), true)
    assert.strictEqual(system.isAllowedWindowsProgramPath('\\\\server\\share\\app.exe'), true)
    assert.strictEqual(system.isAllowedWindowsProgramPath('C:\\temp\\evil.bat'), false)
    assert.strictEqual(system.isAllowedWindowsProgramPath('C:\\temp\\evil.cmd'), false)
    assert.strictEqual(system.isAllowedWindowsProgramPath('C:\\temp\\evil.ps1'), false)
    assert.strictEqual(system.isAllowedWindowsProgramPath('notepad.exe'), false)
    assert.strictEqual(system.isAllowedWindowsProgramPath('C:\\temp\\app.exe\n'), false)
  })

  await ok('解析注册表 open 命令：支持引号路径与无引号路径，拒绝脚本与不完整引号', () => {
    assert.strictEqual(
      system.parseWindowsCommandExecutable('"C:\\Program Files\\Microsoft VS Code\\Code.exe" "%1"'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe'
    )
    assert.strictEqual(
      system.parseWindowsCommandExecutable('C:\\Windows\\notepad.exe %1'),
      'C:\\Windows\\notepad.exe'
    )
    assert.strictEqual(
      system.parseWindowsCommandExecutable('"%LOCALAPPDATA%\\Programs\\App\\app.exe" "%1"', {
        LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local'
      }),
      'C:\\Users\\me\\AppData\\Local\\Programs\\App\\app.exe'
    )
    assert.strictEqual(system.parseWindowsCommandExecutable('"C:\\temp\\evil.bat" "%1"'), null)
    assert.strictEqual(system.parseWindowsCommandExecutable('"C:\\Program Files\\App\\app.exe'), null)
    assert.strictEqual(system.parseWindowsCommandExecutable(''), null)
  })

  await ok('从 .lnk 二进制中只提取可执行程序路径', () => {
    const lnk = Buffer.concat([
      Buffer.from('junk', 'utf16le'),
      Buffer.from('C:\\Program Files\\App\\app.exe\0', 'utf16le'),
      Buffer.from('\0C:\\temp\\script.bat\0', 'utf16le')
    ])
    const found = system.extractExecutablePathsFromShellLink(lnk)
    assert.ok(found.includes('C:\\Program Files\\App\\app.exe'))
    assert.ok(!found.some((p) => /\.bat$/i.test(p)))
  })

  await ok('打开方式校验：Windows 拒绝脚本程序，非 Windows 允许 .app', () => {
    const file = '/tmp/demo.txt'
    assert.strictEqual(
      system.validateOpenWithProgram(file, 'C:\\Windows\\System32\\notepad.exe', 'win32'),
      null
    )
    assert.ok(
      system.validateOpenWithProgram(file, 'C:\\temp\\run.bat', 'win32'),
      'Windows 必须拒绝 .bat'
    )
    assert.ok(
      system.validateOpenWithProgram(file, 'C:\\temp\\run.cmd', 'win32'),
      'Windows 必须拒绝 .cmd'
    )
    assert.ok(
      system.validateOpenWithProgram(file, 'C:\\temp\\run.ps1', 'win32'),
      'Windows 必须拒绝 .ps1'
    )
    assert.strictEqual(system.validateOpenWithProgram(file, '/Applications/Preview.app', 'darwin'), null)
    assert.ok(system.validateOpenWithProgram('relative/file.txt', '/Applications/Preview.app', 'darwin'))
  })

  await ok('启动选项固定为 shell:false + windowsHide:true，且不可篡改', () => {
    assert.strictEqual(system.programSpawnOptions.shell, false)
    assert.strictEqual(system.programSpawnOptions.windowsHide, true)
    assert.strictEqual(system.programSpawnOptions.detached, true)
    assert.strictEqual(Object.isFrozen(system.programSpawnOptions), true)
    assert.throws(() => {
      'use strict'
      system.programSpawnOptions.shell = true
    })
  })

  await ok('openWithProgram 使用无 shell 的方式启动外部应用', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-open-'))
    const file = path.join(dir, 'sample.txt')
    const program = path.join(dir, 'viewer.exe')
    fs.writeFileSync(file, 'hello')
    fs.writeFileSync(program, 'fake-program')
    const cp = require('child_process')
    const origSpawn = cp.spawn
    const calls = []
    cp.spawn = (cmd, args, options) => {
      calls.push({ cmd, args, options })
      const child = new EventEmitter()
      child.unref = () => {}
      process.nextTick(() => child.emit('spawn'))
      return child
    }
    try {
      await system.openWithProgram(file, program, 'win32')
    } finally {
      cp.spawn = origSpawn
      fs.rmSync(dir, { recursive: true, force: true })
    }
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].cmd, program)
    assert.deepStrictEqual(calls[0].args, [file])
    assert.strictEqual(calls[0].options.shell, false)
    assert.strictEqual(calls[0].options.windowsHide, true)
  })

  await ok('openWithProgram 拒绝不存在的应用并给出可执行错误', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-open-'))
    const file = path.join(dir, 'sample.txt')
    fs.writeFileSync(file, 'hello')
    try {
      await assert.rejects(
        () => system.openWithProgram(file, path.join(dir, 'missing.exe'), 'win32'),
        /应用不存在或已被移动/
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  await ok('revealInFolder：文件存在时定位文件，文件缺失时退一步打开父目录', async () => {
    electron.__reset()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-reveal-'))
    const file = path.join(dir, 'a.txt')
    fs.writeFileSync(file, 'x')
    try {
      const r1 = await system.revealInFolder(file)
      assert.strictEqual(r1.ok, true)
      assert.deepStrictEqual(electron.__state.revealed, [file])

      const missing = path.join(dir, 'gone.txt')
      const r2 = await system.revealInFolder(missing)
      assert.strictEqual(r2.ok, true)
      assert.deepStrictEqual(electron.__state.opened, [dir])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  await ok('应用展示版本：内部 0.2.0 展示为 0.02', () => {
    assert.strictEqual(system.APP_DISPLAY_VERSION, '0.02')
    assert.strictEqual(system.getAppInfo().version, '0.02')
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
