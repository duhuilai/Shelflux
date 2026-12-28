const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('assert')

// 打包布局回归：electron-builder 的 asarUnpack 只显式声明原生模块与辅助可执行文件，
// 不对 node-pty / ssh2 / cpu-features 做整包解包声明；运行时由 Electron 通过 app.asar 虚拟路径
// 加载 JS，并把原生模块与 spawn-helper 映射到 app.asar.unpacked。
const ROOT = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const patterns = pkg.build.asarUnpack || []

function globToRegExp(glob) {
  let re = '^'
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else {
          re += '.*'
        }
      } else {
        re += '[^/]*'
      }
    } else if (ch === '?') {
      re += '[^/]'
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(re + '$')
}

const rules = patterns.map(globToRegExp)
const isUnpacked = (rel) => rules.some((re) => re.test(rel))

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

ok('asarUnpack 不显式整包解包 node-pty', () => {
  assert.strictEqual(pkg.build.asar, true)
  assert.strictEqual(isUnpacked('node_modules/node-pty/lib/unixTerminal.js'), false)
  assert.strictEqual(isUnpacked('node_modules/node-pty/package.json'), false)
})

ok('node-pty 原生模块与 spawn-helper 会解包', () => {
  assert.strictEqual(isUnpacked('node_modules/node-pty/build/Release/pty.node'), true)
  assert.strictEqual(isUnpacked('node_modules/node-pty/build/Release/spawn-helper'), true)
  assert.strictEqual(isUnpacked('node_modules/node-pty/prebuilds/darwin-arm64/pty.node'), true)
  assert.strictEqual(isUnpacked('node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'), true)
  assert.strictEqual(isUnpacked('node_modules/node-pty/prebuilds/win32-x64/conpty.node'), true)
  assert.strictEqual(isUnpacked('node_modules/node-pty/prebuilds/win32-x64/winpty-agent.exe'), true)
})

ok('ssh2 / cpu-features 仅解包原生模块', () => {
  assert.strictEqual(isUnpacked('node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node'), true)
  assert.strictEqual(isUnpacked('node_modules/cpu-features/build/Release/cpufeatures.node'), true)
  assert.strictEqual(isUnpacked('node_modules/ssh2/lib/client.js'), false)
  assert.strictEqual(isUnpacked('node_modules/cpu-features/lib/index.js'), false)
})

ok('postinstall 已接入 spawn-helper 权限修复脚本', () => {
  assert.strictEqual(pkg.scripts.postinstall, 'node scripts/ensure-pty-executable.cjs')
  assert.strictEqual(fs.existsSync(path.join(ROOT, 'scripts', 'ensure-pty-executable.cjs')), true)
})

ok('macOS 打包后接入完整 ad-hoc 签名脚本', () => {
  assert.strictEqual(pkg.build.afterPack, 'scripts/sign-mac-adhoc.cjs')
  const scriptPath = path.join(ROOT, 'scripts', 'sign-mac-adhoc.cjs')
  assert.strictEqual(fs.existsSync(scriptPath), true)
  const source = fs.readFileSync(scriptPath, 'utf8')
  assert.match(source, /--force'[\s\S]*--deep'[\s\S]*--sign'/)
  assert.match(source, /--verify'[\s\S]*--deep'[\s\S]*--strict'/)
  assert.match(source, /Info\.plist=not bound/)
  assert.match(source, /Sealed Resources=none/)
})

ok('ad-hoc 签名脚本对非 macOS 平台保持无操作', () => {
  const { afterPack } = require('../scripts/sign-mac-adhoc.cjs')
  assert.strictEqual(typeof afterPack, 'function')
  assert.doesNotThrow(() => afterPack({ electronPlatformName: 'win32' }))
})

ok('ensureSpawnHelperExecutable 补齐 prebuilds 的 spawn-helper 可执行位', () => {
  const { ensureSpawnHelperExecutable } = require('../scripts/ensure-pty-executable.cjs')
  assert.strictEqual(typeof ensureSpawnHelperExecutable, 'function')
  if (process.platform === 'win32') {
    assert.deepStrictEqual(ensureSpawnHelperExecutable(path.join(ROOT, 'node_modules', 'node-pty'), 'win32'), [])
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-pty-perm-'))
  try {
    const helper = path.join(tmp, 'prebuilds', 'darwin-arm64', 'spawn-helper')
    const buildHelper = path.join(tmp, 'build', 'Release', 'spawn-helper')
    const ptyNode = path.join(tmp, 'prebuilds', 'darwin-arm64', 'pty.node')
    fs.mkdirSync(path.dirname(helper), { recursive: true })
    fs.mkdirSync(path.dirname(buildHelper), { recursive: true })
    fs.writeFileSync(helper, '#!/bin/sh\n')
    fs.writeFileSync(buildHelper, '#!/bin/sh\n')
    fs.writeFileSync(ptyNode, 'not-a-real-node')
    fs.chmodSync(helper, 0o644)
    fs.chmodSync(buildHelper, 0o644)
    const changed = ensureSpawnHelperExecutable(tmp, 'darwin')
    assert.strictEqual(changed.length, 2)
    assert.strictEqual(fs.statSync(helper).mode & 0o111, 0o111)
    assert.strictEqual(fs.statSync(buildHelper).mode & 0o111, 0o111)
    assert.strictEqual(fs.statSync(ptyNode).mode & 0o111, 0)
    assert.deepStrictEqual(ensureSpawnHelperExecutable(tmp, 'darwin'), [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

if (fail > 0) {
  console.error(`\n✖ packaging.tests: ${fail} 条失败`)
  process.exit(1)
}
console.log(`\n✓ packaging.tests: ${pass} 条通过`)
