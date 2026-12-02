const path = require('path')
const assert = require('assert')

// 审查 #55 回归：SyncWizard「比较」阶段纯状态机（事件→状态映射）
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'sync-wizard-flow.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/sync-wizard-flow.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  absWorkingDir: path.join(__dirname, '..')
})
const {
  cmpStartTransition,
  cmpScannedTransition,
  cmpPlanTransition,
  cmpDoneTransition,
  cmpFailedTransition
} = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

/** 复刻组件的 applyCmp：step null = 不改动 */
function makeSim() {
  const state = { step: 1, running: false, scanned: 0, error: null }
  return {
    state,
    apply(t) {
      if (t.step !== null) state.step = t.step
      state.running = t.running
      state.scanned = t.scanned
      state.error = t.error
    }
  }
}
/** 扫描 UI（进度条/已扫描 N/取消）渲染条件：step===2 && cmpRunning */
const scanUiVisible = (s) => s.step === 2 && s.running

ok('#55 核心回归：点「比较预览」即进 step2，扫描 UI 首帧可达', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  assert.strictEqual(s.state.step, 2)
  assert.strictEqual(s.state.running, true)
  assert.ok(scanUiVisible(s.state), 'step===2 && cmpRunning 必须同时成立')
})

ok('scanning 事件：保持扫描态并刷新已扫描目录数', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  s.apply(cmpScannedTransition(7))
  assert.ok(scanUiVisible(s.state))
  assert.strictEqual(s.state.scanned, 7)
  s.apply(cmpScannedTransition(NaN)) // 异常入参回落 0，不破坏状态
  assert.strictEqual(s.state.scanned, 0)
})

ok('plan 事件：原地切清单（step2 非扫描分支），比较结束', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  s.apply(cmpPlanTransition())
  assert.strictEqual(s.state.step, 2)
  assert.strictEqual(s.state.running, false)
  assert.strictEqual(s.state.error, null)
})

ok('done(cancelled)：回落 step1，扫描态解除（取消按钮的出口）', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  s.apply(cmpDoneTransition({ cancelled: true }))
  assert.strictEqual(s.state.step, 1)
  assert.strictEqual(s.state.running, false)
})

ok('done(error)：回落 step1 并展示错误（错误横幅在 step1，可重试）', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  s.apply(cmpDoneTransition({ error: 'permission denied' }))
  assert.strictEqual(s.state.step, 1)
  assert.strictEqual(s.state.running, false)
  assert.strictEqual(s.state.error, 'permission denied')
})

ok('done(收尾，plan 之后)：不动 step，只结束 running', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  s.apply(cmpPlanTransition())
  s.apply(cmpDoneTransition({}))
  assert.strictEqual(s.state.step, 2) // step null = 保持清单视图
  assert.strictEqual(s.state.running, false)
})

ok('invoke 抛错：回落 step1 + 错误文案；空消息有兜底', () => {
  const t = cmpFailedTransition('bad path')
  assert.deepStrictEqual(t, { step: 1, running: false, scanned: 0, error: 'bad path' })
  assert.strictEqual(cmpFailedTransition('').error, '比较失败')
})

ok('不变式：任何 running===true 时刻，有效 step 恒为 2（#55 永不复发）', () => {
  const seqs = [
    [cmpStartTransition(), cmpScannedTransition(3), cmpPlanTransition(), cmpDoneTransition({})],
    [cmpStartTransition(), cmpScannedTransition(9), cmpDoneTransition({ cancelled: true })],
    [cmpStartTransition(), cmpDoneTransition({ error: 'boom' })],
    [cmpStartTransition(), cmpFailedTransition('throw')]
  ]
  for (const seq of seqs) {
    const s = makeSim()
    for (const t of seq) {
      s.apply(t)
      if (s.state.running) assert.strictEqual(s.state.step, 2, 'running 时 step 必须为 2')
    }
    assert.strictEqual(s.state.running, false, '序列结束后必须脱离 running')
  }
})

ok('取消后可重开比较：再次 start 重新进入可达扫描态', () => {
  const s = makeSim()
  s.apply(cmpStartTransition())
  s.apply(cmpDoneTransition({ cancelled: true }))
  s.apply(cmpStartTransition())
  assert.ok(scanUiVisible(s.state))
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
