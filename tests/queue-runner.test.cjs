const path = require('path')
const assert = require('assert')
const esbuild = require('esbuild')
const fs = require('fs')

// 队列调度器（v1.11.3 传输队列全量可见）：现场编译 src/lib/queue-runner.ts
const out = path.join(__dirname, '.build', 'queue-runner.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/queue-runner.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  absWorkingDir: path.join(__dirname, '..')
})
const { runTransferQueue, clampConcurrency } = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { console.log('PASS', name); pass++ })
    .catch((e) => { console.log('FAIL', name, '-', e.message); fail++ })
}
const tick = () => new Promise((r) => setTimeout(r, 0))

function harness(ids, opts = {}) {
  const states = new Map(ids.map((id) => [id, 'queued']))
  const started = []
  const settled = []
  let active = 0
  let peak = 0
  const hooks = {
    concurrency: opts.concurrency || 3,
    stateOf: (id) => (states.has(id) ? states.get(id) : null),
    start: async (id) => {
      states.set(id, 'running')
      started.push(id)
      active++
      peak = Math.max(peak, active)
      if (opts.gate) await opts.gate(id)
      else await tick()
      active--
      if (opts.failOn && opts.failOn.includes(id)) {
        states.set(id, 'error')
        throw new Error('boom:' + id)
      }
      states.set(id, 'done')
    },
    onSettled: (id, err) => settled.push([id, err ? String(err.message) : '']),
    sleep: opts.sleep
  }
  return { states, started, settled, hooks, peak: () => peak }
}

;(async () => {
  await ok('并发上限：10 条任务最多同时跑 3 条，且全部执行', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => 't' + i)
    const h = harness(ids, { concurrency: 3 })
    await runTransferQueue(ids, h.hooks)
    assert.strictEqual(h.started.length, 10)
    assert.ok(h.peak() <= 3, `peak=${h.peak()}`)
    assert.ok(h.peak() >= 2, `并发没用满 peak=${h.peak()}`)
  })

  await ok('FIFO：启动顺序与入队顺序一致', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    const h = harness(ids, { concurrency: 2 })
    await runTransferQueue(ids, h.hooks)
    assert.deepStrictEqual(h.started, ids)
  })

  await ok('排队时取消：移除的条目永不启动，其余照常完成', async () => {
    const ids = ['a', 'b', 'c', 'd']
    const h = harness(ids, { concurrency: 1 })
    const origStart = h.hooks.start
    let removed = false
    h.hooks.start = async (id) => {
      if (!removed) {
        removed = true
        h.states.delete('c') // 模拟用户点 × 移除排队项 c
      }
      return origStart(id)
    }
    await runTransferQueue(ids, h.hooks)
    assert.deepStrictEqual(h.started, ['a', 'b', 'd'])
    assert.ok(!h.started.includes('c'))
  })

  await ok('排队时暂停：原位等待，恢复前不启动；期间其它 worker 继续', async () => {
    const ids = ['a', 'b', 'c']
    const h = harness(ids, { concurrency: 2, sleep: () => tick() })
    const orig = h.hooks.start
    let paused = true
    const order = []
    h.hooks.stateOf = (id) => {
      if (id === 'a' && paused) return 'paused'
      return h.states.has(id) ? h.states.get(id) : null
    }
    h.hooks.start = async (id) => {
      order.push(id)
      // 第一次进入时让 a 保持暂停，稍后恢复
      if (!paused) return orig(id)
      return orig(id)
    }
    const p = runTransferQueue(ids, h.hooks)
    await tick(); await tick()
    assert.deepStrictEqual(order, ['b', 'c'], 'a 暂停时 b/c 应先跑')
    paused = false
    await p
    assert.deepStrictEqual(order, ['b', 'c', 'a'])
  })

  await ok('单项失败不中断整批，onSettled 收到错误', async () => {
    const ids = ['a', 'b', 'c']
    const h = harness(ids, { concurrency: 2, failOn: ['b'] })
    await runTransferQueue(ids, h.hooks)
    assert.deepStrictEqual(h.started, ['a', 'b', 'c'])
    const b = h.settled.find(([id]) => id === 'b')
    assert.ok(b && b[1].includes('boom'), 'b 的错误应上报')
  })

  await ok('暂停期间被移除：等待结束并跳过，不卡死', async () => {
    const ids = ['a', 'b']
    const h = harness(ids, { concurrency: 1, sleep: () => tick() })
    h.hooks.stateOf = (id) => (id === 'a' ? (h.states.has('a') ? 'paused' : null) : h.states.get(id))
    h.states.delete('a')
    await runTransferQueue(ids, h.hooks)
    assert.deepStrictEqual(h.started, ['b'])
  })

  await ok('并发夹紧：0/负数/超限/NaN 都落在 1–10', async () => {
    assert.strictEqual(clampConcurrency(0), 1)
    assert.strictEqual(clampConcurrency(-5), 1)
    assert.strictEqual(clampConcurrency(99), 10)
    assert.strictEqual(clampConcurrency(NaN), 3)
  })

  await ok('空列表直接返回', async () => {
    let called = false
    await runTransferQueue([], { concurrency: 3, stateOf: () => 'queued', start: async () => { called = true } })
    assert.strictEqual(called, false)
  })

  console.log(`\nqueue-runner: ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
