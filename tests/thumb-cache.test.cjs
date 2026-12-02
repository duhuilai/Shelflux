const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')

// thumb/preview 打包产物依赖 electron（app.getPath），统一走测试桩
const BUILD = path.join(__dirname, '.build')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...args) {
  if (request === 'electron') return path.join(BUILD, 'electron-session.cjs')
  return origResolve.call(this, request, ...args)
}
const thumb = require(path.join(BUILD, 'thumb.cjs'))
const preview = require(path.join(BUILD, 'preview.cjs'))

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const keyA = (m, s) => 'a'.repeat(29) + (m % 10) + (s % 10)
const hexKey = (n) => n.toString(16).padStart(32, '0').slice(-32)

ok('thumbKeyOf：mtime/size 变化会产生不同 key（#63/#64 基础）', () => {
  const a = thumb.thumbKeyOf('/a/b.png', 100, 200)
  const b = thumb.thumbKeyOf('/a/b.png', 100, 201)
  const c = thumb.thumbKeyOf('/a/b.png', 101, 200)
  assert.match(a, /^[0-9a-f]{32}$/)
  assert.notStrictEqual(a, b)
  assert.notStrictEqual(a, c)
  assert.strictEqual(a, thumb.thumbKeyOf('/a/b.png', 100, 200))
})

ok('remotePreviewKey：同文件内容稳定、mtime/size 变化即变（#63 命中修复）', () => {
  const a = preview.remotePreviewKey('h', 22, '/p.png', 100, 200)
  const same = preview.remotePreviewKey('h', 22, '/p.png', 100, 200)
  const changed = preview.remotePreviewKey('h', 22, '/p.png', 100, 201)
  const otherPort = preview.remotePreviewKey('h', 2222, '/p.png', 100, 200)
  assert.strictEqual(a, same)
  assert.notStrictEqual(a, changed)
  assert.notStrictEqual(a, otherPort)
})

ok('pruneThumbCache：超限时按最旧优先删除，只动缓存产物', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-thumb-'))
  try {
    // 3 个 400B 缓存文件（最旧 → 最新）+ 1 个非缓存文件
    const specs = [
      { name: hexKey(1) + '.png', size: 400, age: 300 },
      { name: hexKey(2) + '.png', size: 400, age: 200 },
      { name: hexKey(3) + '.png', size: 400, age: 100 }
    ]
    for (const s of specs) {
      const p = path.join(dir, s.name)
      fs.writeFileSync(p, Buffer.alloc(s.size))
      const t = new Date(Date.now() - s.age * 1000)
      fs.utimesSync(p, t, t)
    }
    const keep = path.join(dir, 'README.txt')
    fs.writeFileSync(keep, 'keep')

    const removed = thumb.pruneThumbCache(dir, 1000)
    const names = fs.readdirSync(dir)
    const total = names
      .filter((n) => n.endsWith('.png'))
      .reduce((s, n) => s + fs.statSync(path.join(dir, n)).size, 0)
    assert.ok(removed >= 1, `应至少删除 1 个，实际 ${removed}`)
    assert.ok(total <= 1000, `总量应回到上限内，实际 ${total}`)
    assert.ok(!names.includes(specs[0].name), '最旧的文件应先被删除')
    assert.ok(names.includes('README.txt'), '非缓存文件不得删除')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

ok('pruneThumbCache：未超限不删除', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-thumb-'))
  try {
    const p = path.join(dir, hexKey(9) + '.png')
    fs.writeFileSync(p, Buffer.alloc(100))
    assert.strictEqual(thumb.pruneThumbCache(dir, 1024), 0)
    assert.ok(fs.existsSync(p))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)