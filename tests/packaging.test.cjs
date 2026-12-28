const fs = require('fs')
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

if (fail > 0) {
  console.error(`\n✖ packaging.tests: ${fail} 条失败`)
  process.exit(1)
}
console.log(`\n✓ packaging.tests: ${pass} 条通过`)
