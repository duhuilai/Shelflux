const path = require('path')
const assert = require('assert')

// 纯前端模块，esbuild 现场编译（quick-commands.ts 仅有类型导入，无运行时依赖）
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'quick-commands.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/quick-commands.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
})
const m = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const CMD = (over) => ({ id: 'c1', name: 'n', content: 'df -h', appendNewline: true, ...over })

ok('发送规则：appendNewline=true 追加一个换行', () => {
  assert.strictEqual(m.buildSendPayload({ content: 'df -h', appendNewline: true }), 'df -h\n')
})
ok('发送规则：appendNewline=false 原文发送、不补换行', () => {
  assert.strictEqual(m.buildSendPayload({ content: 'vim .', appendNewline: false }), 'vim .')
})
ok('发送规则：内容内已有换行不受影响，只在末尾追加', () => {
  assert.strictEqual(m.buildSendPayload({ content: 'a\nb', appendNewline: true }), 'a\nb\n')
})

ok('搜索：空关键词返回全量', () => {
  const list = [CMD({ id: 'a' }), CMD({ id: 'b' })]
  assert.deepStrictEqual(m.matchQuickCommands(list, '  '), list)
})
ok('搜索：名称/内容匹配且大小写不敏感', () => {
  const list = [
    CMD({ id: 'a', name: 'Disk', content: 'df -h' }),
    CMD({ id: 'b', name: 'logs', content: 'tail -F /var/log SYSLOG' })
  ]
  assert.deepStrictEqual(m.matchQuickCommands(list, 'disk').map((c) => c.id), ['a'])
  assert.deepStrictEqual(m.matchQuickCommands(list, 'SYSLOG').map((c) => c.id), ['b'])
  assert.deepStrictEqual(m.matchQuickCommands(list, '-f').map((c) => c.id), ['b'])
})

ok('校验：名称/内容为空（含纯空白）返回错误文案', () => {
  assert.strictEqual(m.validateQuickCommand({ name: '', content: 'x' }), '名称不能为空')
  assert.strictEqual(m.validateQuickCommand({ name: '  ', content: 'x' }), '名称不能为空')
  assert.strictEqual(m.validateQuickCommand({ name: 'x', content: '' }), '内容不能为空')
  assert.strictEqual(m.validateQuickCommand({ name: 'x', content: 'y' }), null)
})

ok('upsert：新条目追加、同 id 原位替换、不改动入参数组', () => {
  const a = CMD({ id: 'a', name: 'A' })
  const list = [a, CMD({ id: 'b', name: 'B' })]
  const added = m.upsertQuickCommand(list, CMD({ id: 'c', name: 'C' }))
  assert.deepStrictEqual(added.map((c) => c.id), ['a', 'b', 'c'])
  const rep = m.upsertQuickCommand(list, CMD({ id: 'a', name: 'A2' }))
  assert.deepStrictEqual(rep.map((c) => c.id), ['a', 'b'], '替换保持原顺序')
  assert.strictEqual(rep[0].name, 'A2')
  assert.strictEqual(list.length, 2, '原数组未被修改')
})

ok('remove：按 id 过滤，未知 id 原样内容', () => {
  const list = [CMD({ id: 'a' }), CMD({ id: 'b' })]
  assert.deepStrictEqual(m.removeQuickCommand(list, 'a').map((c) => c.id), ['b'])
  assert.strictEqual(m.removeQuickCommand(list, 'zz').length, 2)
})

ok('newQuickCommand：默认 appendNewline=true 且生成唯一 id', () => {
  const c = m.newQuickCommand()
  assert.strictEqual(c.appendNewline, true)
  assert.strictEqual(c.name, '')
  assert.ok(c.id)
  assert.notStrictEqual(m.newQuickCommand().id, c.id)
  const d = m.newQuickCommand({ name: 'x', appendNewline: false })
  assert.strictEqual(d.appendNewline, false)
  assert.strictEqual(d.name, 'x')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
