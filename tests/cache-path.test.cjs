const Module = require('module')
const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')
const os = require('os')

// local-fs 依赖 electron（app.getPath），用桩替换后再编译
const stubDir = path.join(__dirname, '.build')
fs.mkdirSync(stubDir, { recursive: true })
fs.writeFileSync(
  path.join(stubDir, 'stub-local-fs-electron.cjs'),
  `module.exports = { app: { getPath: () => ${JSON.stringify(os.tmpdir())} } }\n`
)
const out = path.join(stubDir, 'cache-path.cjs')
const run = async () => {
await esbuild.build({
  entryPoints: [path.join(__dirname, '..', 'electron/services/local-fs.ts')],
  bundle: true, platform: 'node', format: 'cjs',
  external: ['electron', 'ssh2'],
  alias: {},
  plugins: [{
    name: 'stub-electron',
    setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: path.join(stubDir, 'stub-local-fs-electron.cjs') }))
    }
  }],
  outfile: out, logLevel: 'silent'
})
const { cachePathFor } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

ok('同目录同名文件 → 同一缓存', () => {
  const a = cachePathFor('s1', '/app/x/index.html')
  const b = cachePathFor('s1', '/app/x/index.html')
  assert.strictEqual(a, b)
})

ok('不同目录同名文件 → 不同缓存（核心修复）', () => {
  const a = cachePathFor('s1', '/app/admin/index.html')
  const b = cachePathFor('s1', '/app/user/index.html')
  assert.notStrictEqual(a, b, '同名不同目录必须分开')
})

ok('下划线形态相同但路径不同 → 不同缓存', () => {
  const a = cachePathFor('s1', '/a/b_c/main.js')
  const b = cachePathFor('s1', '/a_b/c/main.js')
  assert.notStrictEqual(a, b, '/a/b_c 与 /a_b/c 不能共用缓存')
})

ok('不同服务器同路径 → 不同缓存', () => {
  const a = cachePathFor('s1', '/app/index.html')
  const b = cachePathFor('s2', '/app/index.html')
  assert.notStrictEqual(a, b)
})

ok('缓存文件名保留可读后缀', () => {
  const p = cachePathFor('s1', '/app/deep/report.xlsx')
  assert(/report\.xlsx$/.test(p), p)
})

ok('中文/空格路径安全', () => {
  const p = cachePathFor('s1', '/数据 目录/报告 2026.docx')
  assert(p.includes('报告'), p)
  assert(!p.includes(' '), '缓存文件名不应含空格')
})

ok("服务器名为 '..' 不会逃逸缓存目录", () => {
  const p = cachePathFor('..', '/a/b.txt')
  assert(!p.includes(`${path.sep}..${path.sep}`), p)
  assert(p.includes(`${path.sep}x${path.sep}`), '应归一为 x 目录: ' + p)
})

ok("服务器名为 '.' 不会逃逸缓存目录", () => {
  const p = cachePathFor('.', '/a/b.txt')
  assert(p.includes(`${path.sep}x${path.sep}`), p)
})

ok("远端文件名为 '..' 时缓存名安全", () => {
  const p = cachePathFor('s1', '/a/..')
  assert(!p.endsWith(`${path.sep}..`), p)
  assert(!p.includes(`${path.sep}..${path.sep}`), p)
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
}
run().catch((e) => { console.error('HARNESS', e); process.exit(2) })
