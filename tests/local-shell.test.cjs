const Module = require('module')
const path = require('path')
const assert = require('assert')

const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron.cjs')
  return origResolve.call(this, request, ...args)
}
const { resolveLocalShell } = require(path.join(BUILD, 'local-shell-unit.cjs'))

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

ok('macOS 优先使用存在且为绝对路径的 $SHELL', () => {
  const spec = resolveLocalShell(
    'darwin',
    { SHELL: '/opt/homebrew/bin/fish' },
    (p) => p === '/opt/homebrew/bin/fish'
  )
  assert.deepStrictEqual(spec, { file: '/opt/homebrew/bin/fish', args: ['-l'] })
})

ok('macOS $SHELL 不存在 → 回退 /bin/zsh', () => {
  const spec = resolveLocalShell(
    'darwin',
    { SHELL: '/missing/shell' },
    (p) => p === '/bin/zsh'
  )
  assert.deepStrictEqual(spec, { file: '/bin/zsh', args: ['-l'] })
})

ok('macOS $SHELL 为相对路径（如 fish）→ 拒绝，回退 /bin/zsh', () => {
  const spec = resolveLocalShell('darwin', { SHELL: 'fish' }, () => true)
  assert.strictEqual(spec.file, '/bin/zsh')
})

ok('Linux 无 $SHELL → 优先 /bin/bash，再回退 /bin/sh', () => {
  assert.strictEqual(resolveLocalShell('linux', {}, (p) => p === '/bin/bash').file, '/bin/bash')
  assert.strictEqual(resolveLocalShell('linux', {}, (p) => p === '/bin/sh').file, '/bin/sh')
  assert.strictEqual(resolveLocalShell('linux', {}, () => false).file, '/bin/sh')
})

ok('Linux $SHELL 合法绝对路径优先', () => {
  const spec = resolveLocalShell(
    'linux',
    { SHELL: '/usr/bin/zsh' },
    (p) => p === '/usr/bin/zsh'
  )
  assert.deepStrictEqual(spec, { file: '/usr/bin/zsh', args: ['-l'] })
})

ok('Windows 优先系统 PowerShell 绝对路径', () => {
  const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32' }
  const expected = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  const spec = resolveLocalShell('win32', env, (p) => p === expected)
  assert.strictEqual(spec.file, expected)
  assert.deepStrictEqual(spec.args, ['-NoLogo'])
})

ok('Windows 无 PowerShell 时回退 pwsh', () => {
  const env = {
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
    PATH: 'C:\\Windows\\System32'
  }
  const expected = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
  const spec = resolveLocalShell('win32', env, (p) => p === expected)
  assert.strictEqual(spec.file, expected)
  assert.deepStrictEqual(spec.args, ['-NoLogo'])
})

ok('Windows PowerShell / pwsh 都不可用时回退 cmd（不带 -NoLogo）', () => {
  const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\Custom\\Bin' }
  const expected = 'C:\\Custom\\Bin\\cmd.exe'
  const spec = resolveLocalShell('win32', env, (p) => p === expected)
  assert.strictEqual(spec.file, expected)
  assert.deepStrictEqual(spec.args, [])
})

ok('Windows 全部候选不存在 → 仍回退 powershell.exe（由系统 PATH 解析）', () => {
  const spec = resolveLocalShell('win32', { SystemRoot: 'C:\\Windows' }, () => false)
  assert.deepStrictEqual(spec, { file: 'powershell.exe', args: ['-NoLogo'] })
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
