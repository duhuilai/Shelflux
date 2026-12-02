const path = require('path')
const assert = require('assert')

// 同侧拖拽移动计划器（§SFTP 拖拽移动）：现场编译 src/lib/move-plan.ts
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'move-plan.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/move-plan.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  absWorkingDir: path.join(__dirname, '..')
})
const { planMove, isSameOrInside, moveSkipMessage } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const f = (p) => ({ path: p, name: p.split('/').pop(), kind: 'file' })
const d = (p) => ({ path: p, name: p.split('/').pop(), kind: 'dir' })

ok('单个文件移动：from/to 正确', () => {
  const r = planMove([f('/Users/demo/a.zip')], '/Users/demo/Projects')
  assert.strictEqual(r.skipped.length, 0)
  assert.deepStrictEqual(r.moves.map((m) => [m.from, m.to, m.kind]), [
    ['/Users/demo/a.zip', '/Users/demo/Projects/a.zip', 'file']
  ])
})

ok('文件夹移动：kind 保留 dir', () => {
  const r = planMove([d('/srv/assets')], '/srv/backup')
  assert.strictEqual(r.moves.length, 1)
  assert.strictEqual(r.moves[0].kind, 'dir')
  assert.strictEqual(r.moves[0].to, '/srv/backup/assets')
})

ok('多选整组移动：每一项都生成操作', () => {
  const r = planMove([f('/Users/demo/local.txt'), f('/Users/demo/deploy.sh')], '/Users/demo/Projects')
  assert.deepStrictEqual(r.moves.map((m) => m.name), ['local.txt', 'deploy.sh'])
})

ok('拖到自身：拒绝并给出 self 原因', () => {
  const r = planMove([d('/var/www/config')], '/var/www/config')
  assert.strictEqual(r.moves.length, 0)
  assert.strictEqual(r.skipped[0].reason, 'self')
  assert.match(moveSkipMessage(r.skipped[0].reason, 'config'), /不能移动到它自己里面/)
})

ok('拖到自身子目录：拒绝并给出 inside-self', () => {
  const r = planMove([d('/var/www/assets')], '/var/www/assets/2026')
  assert.strictEqual(r.moves.length, 0)
  assert.strictEqual(r.skipped[0].reason, 'inside-self')
})

ok('拖到原目录：no-op 跳过（same-parent）', () => {
  const r = planMove([f('/Users/demo/a.txt')], '/Users/demo')
  assert.strictEqual(r.moves.length, 0)
  assert.strictEqual(r.skipped[0].reason, 'same-parent')
})

ok('同前缀但不同目录不算子项：/srv/assets2 不是 /srv/assets 内', () => {
  assert.strictEqual(isSameOrInside('/srv/assets2', '/srv/assets'), false)
  const r = planMove([d('/srv/assets')], '/srv/assets2')
  assert.strictEqual(r.moves.length, 1)
  assert.strictEqual(r.moves[0].to, '/srv/assets2/assets')
})

ok('父子项同时选中：只移动顶层，子项标记 nested', () => {
  const r = planMove([d('/srv/www'), f('/srv/www/a.js')], '/srv/backup')
  assert.strictEqual(r.moves.length, 1)
  assert.strictEqual(r.moves[0].from, '/srv/www')
  assert.strictEqual(r.skipped.length, 1)
  assert.strictEqual(r.skipped[0].reason, 'nested')
})

ok('重复项去重：同一路径只生成一次', () => {
  const r = planMove([f('/srv/a.txt'), f('/srv/a.txt')], '/srv/dst')
  assert.strictEqual(r.moves.length, 1)
})

ok('空目标目录：全部 invalid，不产生操作', () => {
  const r = planMove([f('/srv/a.txt')], '   ')
  assert.strictEqual(r.moves.length, 0)
  assert.strictEqual(r.skipped[0].reason, 'invalid')
})

ok('非法名称：拒绝 . / .. / 带分隔符', () => {
  const r = planMove(
    [{ path: '/srv/..', name: '..', kind: 'dir' }, { path: '/srv/x', name: 'a/b', kind: 'file' }],
    '/srv/dst'
  )
  assert.strictEqual(r.moves.length, 0)
  assert.strictEqual(r.skipped.length, 2)
  assert.ok(r.skipped.every((s) => s.reason === 'invalid'))
})

ok('尾部斜杠与 Windows 大小写：目标等价时跳过', () => {
  const r = planMove([{ path: 'C:\\Demo\\A.txt', name: 'A.txt', kind: 'file' }], 'c:/demo/')
  assert.strictEqual(r.moves.length, 0)
  assert.strictEqual(r.skipped[0].reason, 'same-parent')
})

ok('根目录下的项移动：/etc → /srv', () => {
  const r = planMove([d('/etc')], '/srv')
  assert.strictEqual(r.moves[0].to, '/srv/etc')
})

ok('空输入：不抛错，返回空计划', () => {
  const r = planMove([], '/srv')
  assert.deepStrictEqual(r, { moves: [], skipped: [] })
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
