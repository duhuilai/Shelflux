const path = require('path')
const assert = require('assert')

const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'reconnect.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/reconnect.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent'
})
const { ReconnectController, RECONNECT_MAX_ATTEMPTS, reconnectDelayMs } = require(out)

let pass = 0, fail = 0
async function ok(name, fn) {
  try { await fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

// 假时钟：定时器不真实等待，手动触发
function fakeClock() {
  const timers = new Map()
  let nextId = 1
  return {
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id },
    clearTimer: (id) => { timers.delete(id) },
    get pending() { return [...timers.values()] },
    pendingMs: () => [...timers.values()].map((t) => t.ms),
    fireFirst: () => {
      const e = [...timers.entries()][0]
      if (!e) return false
      const [id, t] = e
      timers.delete(id)
      t.fn()
      return true
    },
    clear: () => timers.clear()
  }
}
const flush = () => new Promise((r) => setTimeout(r, 0))

function harness(outcomes) {
  const clock = fakeClock()
  const ticks = []
  const ends = []
  const attempts = []
  const c = new ReconnectController({
    onTick: (n) => ticks.push(n),
    onEnd: (reason) => ends.push(reason),
    runAttempt: async (n) => {
      attempts.push(n)
      const o = outcomes[n]
      if (o === 'throw') throw new Error('boom')
      return !!o
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    delayFn: undefined
  })
  return { c, clock, ticks, ends, attempts }
}

async function main() {
  await ok('退避序列：1s/2s/4s/8s/16s，第 6 次起封顶 30s，非法值兜底', () => {
    assert.deepStrictEqual([1, 2, 3, 4, 5].map(reconnectDelayMs), [1000, 2000, 4000, 8000, 16000])
    assert.strictEqual(reconnectDelayMs(6), 30000)
    assert.strictEqual(reconnectDelayMs(99), 30000)
    assert.strictEqual(reconnectDelayMs(0), 1000)
    assert.strictEqual(reconnectDelayMs(NaN), 1000)
    assert.strictEqual(reconnectDelayMs(2.7), 2000)
  })

  await ok('max 5 次全部失败 → onEnd("exhausted")，等待间隔严格指数退避', async () => {
    const h = harness({})
    h.c.start()
    assert.deepStrictEqual(h.ticks, [1], 'start 立即播报第 1 次')
    for (let i = 1; i <= RECONNECT_MAX_ATTEMPTS; i++) {
      assert.deepStrictEqual(h.clock.pendingMs(), [reconnectDelayMs(i)], `第 ${i} 次前的等待`)
      h.clock.fireFirst()
      await flush()
    }
    assert.deepStrictEqual(h.attempts, [1, 2, 3, 4, 5])
    assert.deepStrictEqual(h.ends, ['exhausted'])
    assert.strictEqual(h.c.isActive, false)
    assert.strictEqual(h.clock.pending.length, 0, '终态后不留定时器')
  })

  await ok('第 2 次成功 → onEnd("success") 并停止后续尝试', async () => {
    const h = harness({ 1: false, 2: true })
    h.c.start()
    h.clock.fireFirst(); await flush()   // 尝试 1 失败
    h.clock.fireFirst(); await flush()   // 尝试 2 成功
    assert.deepStrictEqual(h.attempts, [1, 2])
    assert.deepStrictEqual(h.ends, ['success'])
    assert.strictEqual(h.clock.pending.length, 0)
  })

  await ok('runAttempt 抛异常按失败处理，不中断循环', async () => {
    const h = harness({ 1: 'throw', 2: true })
    h.c.start()
    h.clock.fireFirst(); await flush()
    h.clock.fireFirst(); await flush()
    assert.deepStrictEqual(h.attempts, [1, 2])
    assert.deepStrictEqual(h.ends, ['success'])
  })

  await ok('等待期间 cancel → 立刻 onEnd("cancelled")，定时器清除，后续触发无效', async () => {
    const h = harness({})
    h.c.start()
    h.c.cancel()
    assert.deepStrictEqual(h.ends, ['cancelled'])
    assert.strictEqual(h.clock.pending.length, 0)
    assert.strictEqual(h.c.isActive, false)
    h.clock.fireFirst() // 手动再触发（模拟竞态）也不应执行尝试
    await flush()
    assert.deepStrictEqual(h.attempts, [])
    assert.deepStrictEqual(h.ends, ['cancelled'], '不双发')
  })

  await ok('在途 attempt 期间 cancel → 不立即发 onEnd；attempt 落定后补发且仅一次', async () => {
    const clock = fakeClock()
    const ends = []
    let resolveAttempt
    const c = new ReconnectController({
      onTick: () => {},
      onEnd: (r) => ends.push(r),
      runAttempt: () => new Promise((r) => { resolveAttempt = r }),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })
    c.start()
    clock.fireFirst() // 进入在途 attempt
    await flush()
    c.cancel()
    assert.deepStrictEqual(ends, [], '在途期间不抢发，避免与 attempt 收尾双发')
    resolveAttempt(true) // attempt 迟到返回“成功”，但已被取消：结果必须被忽略
    await flush()
    assert.deepStrictEqual(ends, ['cancelled'])
    assert.strictEqual(clock.pending.length, 0)
  })

  await ok('start 幂等：循环进行中重复 start 不叠加', async () => {
    const h = harness({})
    h.c.start()
    h.c.start()
    assert.deepStrictEqual(h.ticks, [1])
    assert.strictEqual(h.clock.pending.length, 1)
  })

  await ok('手动重连语义：exhausted 后再次 start → 重新从第 1 次计（5 次新预算）', async () => {
    const h = harness({})
    h.c.start()
    for (let i = 0; i < RECONNECT_MAX_ATTEMPTS; i++) { h.clock.fireFirst(); await flush() }
    assert.deepStrictEqual(h.ends, ['exhausted'])
    h.c.start()
    assert.deepStrictEqual(h.ticks, [1, 2, 3, 4, 5, 1], '新一轮从 1 开始')
    assert.strictEqual(h.clock.pendingMs()[0], 1000)
  })

  await ok('RECONNECT_MAX_ATTEMPTS = 5（与状态文案「重连中 (n/5)」一致）', () => {
    assert.strictEqual(RECONNECT_MAX_ATTEMPTS, 5)
  })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

main()
