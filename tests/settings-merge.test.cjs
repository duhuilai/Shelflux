const path = require('path')
const assert = require('assert')

// 纯前端模块，直接用 esbuild 现场编译为 CJS 后加载（@ 别名指向 src）
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'settings-merge.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/settings-merge.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  alias: { '@': path.join(__dirname, '..', 'src') }
})
const { mergeSettings } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

// v1.0.5 时代的旧配置：没有任何 v1.1 新字段
const legacy = {
  theme: 'midnight',
  terminal: {
    fontSize: 16, fontFamily: 'Menlo', foreground: '#ffffff', background: '#000000',
    cursorColor: '#ff0000', cursorBlink: false
  },
  transfers: { confirmOverwrite: false, preserveTimestamps: false, concurrency: 5 },
  defaultApps: { txt: '/usr/bin/vim' },
  favoriteFolders: ['/var/log'],
  hideDotFiles: false
}

ok('旧配置补齐全部 v1.1 终端默认值', () => {
  const s = mergeSettings(legacy)
  assert.strictEqual(s.terminal.cursorStyle, 'bar')
  assert.strictEqual(s.terminal.scrollback, 10000)
  assert.strictEqual(s.terminal.keepaliveInterval, 10)
  assert.strictEqual(s.terminal.keepaliveCount, 6)
  assert.strictEqual(s.terminal.autoReconnect, false)
  assert.strictEqual(s.terminal.autoLog, false)
  assert.strictEqual(s.terminal.highlightEnabled, true)
  assert.strictEqual(s.terminal.highlightRules.length, 3)
})

ok('旧配置保留自定义高亮规则并清洗非法项', () => {
  const s = mergeSettings({
    terminal: {
      highlightRules: [
        { id: 'custom', pattern: 'panic', color: 'purple', regex: false, enabled: true },
        { id: 'bad', pattern: 'x', color: 'neon', regex: false, enabled: true }
      ]
    }
  })
  assert.deepStrictEqual(s.terminal.highlightRules.map((r) => r.id), ['custom'])
  assert.strictEqual(s.terminal.highlightRules[0].color, 'purple')
})

ok('旧配置补齐传输/快捷命令默认值', () => {
  const s = mergeSettings(legacy)
  assert.strictEqual(s.transfers.speedLimitKBs, 0)
  assert.strictEqual(s.transfers.notifyOnComplete, false)
  assert.strictEqual(s.transfers.notifySound, false)
  assert.deepStrictEqual(s.quickCommands, [])
})

ok('旧配置中用户已有值不被覆盖', () => {
  const s = mergeSettings(legacy)
  assert.strictEqual(s.theme, 'midnight')
  assert.strictEqual(s.terminal.fontSize, 16)
  assert.strictEqual(s.terminal.fontFamily, 'Menlo')
  assert.strictEqual(s.terminal.cursorBlink, false)
  assert.strictEqual(s.transfers.concurrency, 5)
  assert.strictEqual(s.transfers.confirmOverwrite, false)
  assert.strictEqual(s.hideDotFiles, false)
  // 旧键 `txt` 迁移为统一带点的 `.txt`，默认应用才查得到
  assert.deepStrictEqual(s.defaultApps, { '.txt': '/usr/bin/vim' })
  assert.deepStrictEqual(s.favoriteFolders, ['/var/log'])
})

ok('默认应用扩展名键归一化：js / .JS / .js 合并为 .js，非法项丢弃', () => {
  const s = mergeSettings({ defaultApps: { js: '/a', '.JS': '/b', md: '/c', '': '/d', '.': '/e', '  ': '/f', x: 42 } })
  assert.deepStrictEqual(s.defaultApps, { '.js': '/b', '.md': '/c' })
})

ok('空/非法持久化数据回退完整默认', () => {
  for (const v of [null, undefined, 42, 'oops', []]) {
    const s = mergeSettings(v)
    assert.strictEqual(s.theme, 'graphite')
    assert.strictEqual(s.terminal.fontSize, 14)
    assert.strictEqual(s.terminal.keepaliveInterval, 10)
    assert.strictEqual(s.transfers.concurrency, 3)
  }
})

ok('嵌套缺失字段按默认补齐（深合并）', () => {
  const s = mergeSettings({ terminal: { fontSize: 12 } })
  assert.strictEqual(s.terminal.fontSize, 12)
  assert.strictEqual(s.terminal.cursorBlink, true)
  assert.strictEqual(s.terminal.scrollback, 10000)
  assert.strictEqual(s.transfers.concurrency, 3)
})

ok('损坏数值被钳制/回退', () => {
  const s = mergeSettings({
    terminal: {
      fontSize: 'abc', scrollback: NaN, keepaliveInterval: -3, keepaliveCount: 500,
      cursorStyle: 'wat'
    },
    transfers: { concurrency: 'x', speedLimitKBs: -9 }
  })
  assert.strictEqual(s.terminal.fontSize, 14)
  assert.strictEqual(s.terminal.scrollback, 10000)
  assert.strictEqual(s.terminal.keepaliveInterval, 0)
  assert.strictEqual(s.terminal.keepaliveCount, 100)
  assert.strictEqual(s.terminal.cursorStyle, 'bar')
  assert.strictEqual(s.transfers.concurrency, 3)
  assert.strictEqual(s.transfers.speedLimitKBs, 0)
})

ok('fontSize 越界钳制到 8..40', () => {
  assert.strictEqual(mergeSettings({ terminal: { fontSize: 999 } }).terminal.fontSize, 40)
  assert.strictEqual(mergeSettings({ terminal: { fontSize: 2 } }).terminal.fontSize, 8)
})

ok('类型不匹配保留默认（terminal 为字符串）', () => {
  const s = mergeSettings({ terminal: 'oops' })
  assert.strictEqual(s.terminal.fontSize, 14)
  assert.strictEqual(s.terminal.keepaliveInterval, 10)
})

ok('旧主题 id 迁移', () => {
  assert.strictEqual(mergeSettings({ theme: 'dark' }).theme, 'graphite')
  assert.strictEqual(mergeSettings({ theme: 'light' }).theme, 'sand')
  assert.strictEqual(mergeSettings({ theme: 'solarized' }).theme, 'sand')
  assert.strictEqual(mergeSettings({ theme: 'neon' }).theme, 'graphite')
  assert.strictEqual(mergeSettings({ theme: 'nord' }).theme, 'nord')
})

ok('可选字段 logDirectory/colorScheme 持久化保留', () => {
  const s = mergeSettings({ terminal: { logDirectory: '/tmp/logs', colorScheme: 'dracula' } })
  assert.strictEqual(s.terminal.logDirectory, '/tmp/logs')
  assert.strictEqual(s.terminal.colorScheme, 'dracula')
})

ok('空白 logDirectory 归一为 undefined', () => {
  const s = mergeSettings({ terminal: { logDirectory: '   ', colorScheme: '' } })
  assert.strictEqual(s.terminal.logDirectory, undefined)
  assert.strictEqual(s.terminal.colorScheme, undefined)
})

ok('quickCommands 清洗：去重/去非法/补 appendNewline', () => {
  const s = mergeSettings({
    quickCommands: [
      { id: 'a', name: '查看日志', content: 'tail -f /var/log/syslog' },
      { id: 'a', name: '重复 id', content: 'dup' },
      { id: 'b', name: '无内容' },
      { id: 3, name: '非法 id', content: 'x' },
      { id: 'c', name: '不换行', content: 'top', appendNewline: false },
      'not-an-object'
    ]
  })
  assert.strictEqual(s.quickCommands.length, 2)
  assert.deepStrictEqual(s.quickCommands[0], { id: 'a', name: '查看日志', content: 'tail -f /var/log/syslog', appendNewline: true })
  assert.deepStrictEqual(s.quickCommands[1], { id: 'c', name: '不换行', content: 'top', appendNewline: false })
})

ok('quickCommands 非数组回退空列表', () => {
  assert.deepStrictEqual(mergeSettings({ quickCommands: { a: 1 } }).quickCommands, [])
})

ok('favoriteFolders 过滤非字符串', () => {
  const s = mergeSettings({ favoriteFolders: ['/ok', 42, null, '/two'] })
  assert.deepStrictEqual(s.favoriteFolders, ['/ok', '/two'])
})

ok('终端前景色默认跟随主题（空串）', () => {
  assert.strictEqual(mergeSettings({}).terminal.foreground, '')
})

ok('终端前景色迁移：旧默认 #e6e8ef → 跟随主题', () => {
  assert.strictEqual(mergeSettings({ terminal: { foreground: '#e6e8ef' } }).terminal.foreground, '')
})

ok('终端前景色迁移：自定义颜色保留', () => {
  assert.strictEqual(mergeSettings({ terminal: { foreground: '#123456' } }).terminal.foreground, '#123456')
  assert.strictEqual(mergeSettings({ terminal: { foreground: '#ffffff' } }).terminal.foreground, '#ffffff')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
