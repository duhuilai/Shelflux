#!/usr/bin/env node
/**
 * 批次 4 · 视图与预览单测：
 *  - viewMode 默认合并与清洗（缺省/非法值 → details，零回归）
 *  - 缩略图缓存 key / 路径校验 / 失败标记（不重试风暴）
 *  - UTF-8 头部截断（QuickLook 只读前 256KB 的字节安全裁剪）
 *  - QuickLook 类型分派与缩略图候选判定
 *  - 同目录上/下一个文件切换（跳过目录）
 *  - 网格列数/分行与选择索引映射
 *  - visibleEntries 过滤与排序（面板与预览共用）
 */
const path = require('path')
const fs = require('fs')
const os = require('os')
const assert = require('assert')
const esbuild = require('esbuild')

const BUILD = path.join(__dirname, '.build')
const ROOT = path.join(__dirname, '..')
fs.mkdirSync(BUILD, { recursive: true })

const thumb = require(path.join(BUILD, 'thumb.cjs'))
const preview = require(path.join(BUILD, 'preview.cjs'))

function fe(mod, outName) {
  const out = path.join(BUILD, `b4-${outName || mod}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, `src/lib/${mod}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') }
  })
  return require(out)
}
const { mergeSettings } = fe('settings-merge')
const ql = fe('quicklook')
const gv = fe('grid-view')
const el = fe('entry-list')

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

// ---------- viewMode 默认合并 ----------
ok('viewMode 缺省 → details（旧配置零回归）', () => {
  assert.strictEqual(mergeSettings({}).viewMode, 'details')
  assert.strictEqual(mergeSettings({ theme: 'nord' }).viewMode, 'details')
})
ok('viewMode 合法值保留', () => {
  assert.strictEqual(mergeSettings({ viewMode: 'grid' }).viewMode, 'grid')
  assert.strictEqual(mergeSettings({ viewMode: 'list' }).viewMode, 'list')
})
ok('viewMode 非法值/类型错误 → details', () => {
  assert.strictEqual(mergeSettings({ viewMode: 'column' }).viewMode, 'details')
  assert.strictEqual(mergeSettings({ viewMode: 42 }).viewMode, 'details')
  assert.strictEqual(mergeSettings({ viewMode: null }).viewMode, 'details')
})

// ---------- 缩略图缓存 key / 失败标记 ----------
ok('thumbKeyOf 确定性且为 32 位十六进制', () => {
  const k1 = thumb.thumbKeyOf('/a/b.png', 1000, 2000)
  const k2 = thumb.thumbKeyOf('/a/b.png', 1000, 2000)
  assert.strictEqual(k1, k2)
  assert.ok(/^[0-9a-f]{32}$/.test(k1))
  assert.ok(thumb.isThumbKey(k1))
})
ok('thumbKeyOf 路径/mtime/size 任一变化即换 key', () => {
  const base = thumb.thumbKeyOf('/a/b.png', 1000, 2000)
  assert.notStrictEqual(thumb.thumbKeyOf('/a/c.png', 1000, 2000), base)
  assert.notStrictEqual(thumb.thumbKeyOf('/a/b.png', 1001, 2000), base)
  assert.notStrictEqual(thumb.thumbKeyOf('/a/b.png', 1000, 2001), base)
})
ok('isThumbKey 拒绝逃逸/非法 key', () => {
  assert.strictEqual(thumb.isThumbKey('../etc'), false)
  assert.strictEqual(thumb.isThumbKey('ZZ000000000000000000000000000000'), false)
  assert.strictEqual(thumb.isThumbKey(''), false)
})
ok('thumbPathsFor 非 hex key 抛错（缓存不逃逸）', () => {
  assert.throws(() => thumb.thumbPathsFor('/tmp/x', '../../evil'), /无效缓存键/)
})
ok('readThumbCache：空目录 → null（需生成）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-thumb-'))
  assert.strictEqual(thumb.readThumbCache(dir, thumb.thumbKeyOf('/a.png', 1, 1)), null)
})
ok('readThumbCache：png 命中 → ok dataUrl', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-thumb-'))
  const key = thumb.thumbKeyOf('/a.png', 1, 1)
  fs.writeFileSync(path.join(dir, `${key}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const r = thumb.readThumbCache(dir, key)
  assert.strictEqual(r.status, 'ok')
  assert.ok(r.dataUrl.startsWith('data:image/png;base64,'))
})
ok('失败标记：写 .fail 后命中 fail，不再触发生成', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelflux-thumb-'))
  const key = thumb.thumbKeyOf('/b.heic', 2, 2)
  thumb.writeThumbFail(dir, key)
  const r = thumb.readThumbCache(dir, key)
  assert.strictEqual(r.status, 'fail')
  assert.ok(fs.existsSync(path.join(dir, `${key}.fail`)))
})
ok('readThumbCache：非法 key → fail 不触碰文件系统', () => {
  assert.strictEqual(thumb.readThumbCache('/tmp', 'nope').status, 'fail')
})

// ---------- UTF-8 头部截断 ----------
ok('stripPartialUtf8：完整多字节不裁剪', () => {
  const buf = Buffer.from('中文abc', 'utf8')
  assert.strictEqual(preview.stripPartialUtf8(buf).toString('utf8'), '中文abc')
})
ok('stripPartialUtf8：尾部半个汉字被裁掉', () => {
  const full = Buffer.from('hi 你好', 'utf8')
  const cut = full.subarray(0, full.length - 1) // 截掉「好」的最后一个字节
  const r = preview.stripPartialUtf8(cut).toString('utf8')
  assert.strictEqual(r, 'hi 你')
})
ok('stripPartialUtf8：尾部半个 emoji（4 字节）被裁掉', () => {
  const full = Buffer.from('ok😀', 'utf8')
  const cut = full.subarray(0, full.length - 2)
  assert.strictEqual(preview.stripPartialUtf8(cut).toString('utf8'), 'ok')
})
ok('stripPartialUtf8：纯 ASCII 原样', () => {
  const buf = Buffer.from('plain text', 'utf8')
  assert.strictEqual(preview.stripPartialUtf8(buf).toString('utf8'), 'plain text')
})

// ---------- QuickLook 类型分派 ----------
ok('previewKind：图片/文本/其他', () => {
  assert.strictEqual(ql.previewKind('photo.JPG'), 'image')
  assert.strictEqual(ql.previewKind('a.heic'), 'image')
  assert.strictEqual(ql.previewKind('notes.md'), 'text')
  assert.strictEqual(ql.previewKind('app.config.json'), 'text')
  assert.strictEqual(ql.previewKind('x.log'), 'text')
  assert.strictEqual(ql.previewKind('disk.dmg'), 'other')
  assert.strictEqual(ql.previewKind('archive.zip'), 'other')
  assert.strictEqual(ql.previewKind('LICENSE'), 'other')
})
ok('isThumbCandidate：本地图片全收，远端限 5MB 且需已知大小', () => {
  assert.strictEqual(ql.isThumbCandidate('a.png', undefined, false), true)
  assert.strictEqual(ql.isThumbCandidate('a.txt', undefined, false), false)
  assert.strictEqual(ql.isThumbCandidate('a.png', 1024, true), true)
  assert.strictEqual(ql.isThumbCandidate('a.png', 5 * 1024 * 1024, true), true)
  assert.strictEqual(ql.isThumbCandidate('a.png', 5 * 1024 * 1024 + 1, true), false)
  assert.strictEqual(ql.isThumbCandidate('a.png', undefined, true), false)
})
ok('neighborFile：跳过目录、边界返回 null', () => {
  const entries = [
    { kind: 'dir', path: '/d1' },
    { kind: 'file', path: '/a.txt' },
    { kind: 'dir', path: '/d2' },
    { kind: 'file', path: '/b.txt' },
    { kind: 'file', path: '/c.txt' }
  ]
  assert.strictEqual(ql.neighborFile(entries, '/a.txt', 1).path, '/b.txt')
  assert.strictEqual(ql.neighborFile(entries, '/b.txt', -1).path, '/a.txt')
  assert.strictEqual(ql.neighborFile(entries, '/a.txt', -1), null)
  assert.strictEqual(ql.neighborFile(entries, '/c.txt', 1), null)
  assert.strictEqual(ql.neighborFile(entries, '/d1', 1), null)
})

// ---------- 网格列数 / 分行 / 选择索引映射 ----------
ok('gridCols：按宽度换算列数', () => {
  assert.strictEqual(gv.gridCols(480), 4) // (480-24+8)/104 = 4.46 → 4
  assert.strictEqual(gv.gridCols(224), 2)
  assert.strictEqual(gv.gridCols(120), 1)
  assert.strictEqual(gv.gridCols(0), 1)
  assert.strictEqual(gv.gridCols(NaN), 1)
})
ok('chunkRows：按列分块，余数成短行，空表返回单空行', () => {
  const items = [1, 2, 3, 4, 5]
  const rows = gv.chunkRows(items, 2)
  assert.deepStrictEqual(rows, [[1, 2], [3, 4], [5]])
  assert.deepStrictEqual(gv.chunkRows([], 3), [[]])
  assert.strictEqual(gv.chunkRows(items, 0).length, 5) // cols 下限 1
})
ok('gridIndex：行列 → 条目索引', () => {
  assert.strictEqual(gv.gridIndex(0, 0, 4), 0)
  assert.strictEqual(gv.gridIndex(2, 1, 4), 9)
})

// ---------- visibleEntries：过滤 + 目录优先排序 ----------
const E = (name, kind, size, modified) => ({
  name, kind, path: `/${name}`, size, modified
})
const mixed = [
  E('zeta.txt', 'file', 300, 5),
  E('sub', 'dir', 0, 9),
  E('Alpha.md', 'file', 100, 7),
  E('.hidden', 'file', 1, 1),
  E('beta.log', 'file', 200, 3)
]
ok('visibleEntries：隐藏点文件 + 目录永远在前', () => {
  const out = el.visibleEntries(mixed, '', true, 'name', true)
  assert.deepStrictEqual(out.map((e) => e.name), ['sub', 'Alpha.md', 'beta.log', 'zeta.txt'])
})
ok('visibleEntries：搜索过滤大小写不敏感（目录同样参与过滤）', () => {
  const out = el.visibleEntries(mixed, 'AL', false, 'name', true)
  assert.deepStrictEqual(out.map((e) => e.name), ['Alpha.md'])
  const out2 = el.visibleEntries(mixed, 'sub', false, 'name', true)
  assert.deepStrictEqual(out2.map((e) => e.name), ['sub'])
})
ok('visibleEntries：size/modified 排序与方向', () => {
  const asc = el.visibleEntries(mixed, '', true, 'size', true)
  assert.deepStrictEqual(asc.filter((e) => e.kind !== 'dir').map((e) => e.name), ['Alpha.md', 'beta.log', 'zeta.txt'])
  const desc = el.visibleEntries(mixed, '', true, 'modified', false)
  assert.deepStrictEqual(desc.filter((e) => e.kind !== 'dir').map((e) => e.name), ['Alpha.md', 'zeta.txt', 'beta.log'])
})

console.log(`\n✓ view-preview: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
