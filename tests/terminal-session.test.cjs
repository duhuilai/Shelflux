const path = require('path')
const assert = require('assert')

// 会话注册表 + 广播（§2.3 分屏后按 pane 登记）：
// zustand store 在 node 下以 vanilla 方式使用（只调 getState）
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'terminal-session-store.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/stores/terminal-session-store.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  absWorkingDir: path.join(__dirname, '..')
})
const {
  useTerminalSessionStore,
  sessionKey,
  broadcastTargetCount,
  broadcastWrite,
  resolveSendTarget
} = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

const S = useTerminalSessionStore
function reset() {
  S.setState({ handles: {}, tabPane: {}, broadcast: false })
}
/** 以 pane 粒度注册句柄（tabId+paneId），返回派生 key */
function reg(tabId, paneId, sink) {
  const key = sessionKey(tabId, paneId)
  S.getState().register({ key, tabId, paneId, write: (data) => sink && sink.push(`${key}:${data}`) })
  return key
}

ok('sessionKey：tab:pane 复合键唯一区分同页签多 pane', () => {
  assert.strictEqual(sessionKey('t1', 'p1'), 't1:p1')
  assert.notStrictEqual(sessionKey('t1', 'p2'), sessionKey('t2', 'p1'))
})

ok('注册表即目标集合：同页签两个 pane 计两个目标', () => {
  reset()
  const sink = []
  reg('t1', 'p1', sink)
  reg('t1', 'p2', sink)
  reg('t2', 'p1', sink)
  assert.strictEqual(broadcastTargetCount(), 3)
})

ok('广播写入：按 key 排除发起 pane，其余全部收到', () => {
  reset()
  const sink = []
  const k1 = reg('t1', 'p1', sink)
  reg('t1', 'p2', sink)
  reg('t2', 'p1', sink)
  const n = broadcastWrite('ls\r', k1)
  assert.strictEqual(n, 2)
  assert.deepStrictEqual(sink, ['t1:p2:ls\r', 't2:p1:ls\r'])
})

ok('已关闭会话（unregister 后）不再是广播目标', () => {
  reset()
  const sink = []
  const k1 = reg('t1', 'p1', sink)
  reg('t2', 'p1', sink)
  S.getState().unregister(sessionKey('t2', 'p1'))
  const n = broadcastWrite('A', k1)
  assert.strictEqual(n, 0)
  assert.deepStrictEqual(sink, [])
})

ok('单个 pane 写入抛错不阻断其余广播', () => {
  reset()
  const sink = []
  S.getState().register({ key: 'boom:p1', tabId: 'boom', paneId: 'p1', write: () => { throw new Error('pty gone') } })
  reg('t2', 'p1', sink)
  const n = broadcastWrite('x', 't1:p1')
  assert.strictEqual(n, 1)
  assert.deepStrictEqual(sink, ['t2:p1:x'])
})

ok('目标不足两个时广播自动关闭（分屏后按 pane 计数）', () => {
  reset()
  reg('t1', 'p1', [])
  reg('t1', 'p2', [])
  S.getState().setBroadcast(true)
  S.getState().unregister(sessionKey('t1', 'p2'))
  assert.strictEqual(S.getState().broadcast, false)
})

ok('仍有 ≥2 pane 目标时广播开关不受 unregister 影响', () => {
  reset()
  reg('t1', 'p1', [])
  reg('t1', 'p2', [])
  reg('t2', 'p1', [])
  S.getState().setBroadcast(true)
  S.getState().unregister(sessionKey('t2', 'p1'))
  assert.strictEqual(S.getState().broadcast, true)
})

ok('setTabPane/clearTabPane：聚焦 pane 指向可维护且引用稳定', () => {
  reset()
  S.getState().setTabPane('t1', 'p2')
  assert.strictEqual(S.getState().tabPane.t1, 'p2')
  const prev = S.getState().tabPane
  S.getState().setTabPane('t1', 'p2') // 同值不重建
  assert.strictEqual(S.getState().tabPane, prev)
  S.getState().clearTabPane('t1')
  assert.strictEqual(S.getState().tabPane.t1, undefined)
  S.getState().clearTabPane('ghost') // 不存在不报错
})

ok('resolveSendTarget：命中活动页签聚焦 pane', () => {
  reset()
  reg('t1', 'p1', [])
  reg('t1', 'p2', [])
  S.getState().setTabPane('t1', 'p2')
  const h = resolveSendTarget('t1')
  assert.strictEqual(h.paneId, 'p2')
})

ok('resolveSendTarget：聚焦 pane 未在册时回落同页签任一在册会话', () => {
  reset()
  reg('t1', 'p1', [])
  S.getState().setTabPane('t1', 'p2') // p2 连接中尚未注册
  const h = resolveSendTarget('t1')
  assert.strictEqual(h.paneId, 'p1')
})

ok('resolveSendTarget：无活动页签 / 全未注册返回 undefined', () => {
  reset()
  assert.strictEqual(resolveSendTarget(null), undefined)
  assert.strictEqual(resolveSendTarget('ghost'), undefined)
})

ok('unregister 清除该页签的过期聚焦指向（防止 ⌘K 打空）', () => {
  reset()
  reg('t1', 'p1', [])
  S.getState().setTabPane('t1', 'p1')
  S.getState().unregister(sessionKey('t1', 'p1'))
  assert.strictEqual(S.getState().tabPane.t1, undefined)
})

ok('unregister 幂等：重复注销不改变状态、不重置广播', () => {
  reset()
  reg('t1', 'p1', [])
  reg('t2', 'p1', [])
  S.getState().setBroadcast(true)
  S.getState().unregister('nope')
  assert.strictEqual(broadcastTargetCount(), 2)
  assert.strictEqual(S.getState().broadcast, true)
  S.getState().unregister(sessionKey('t1', 'p1'))
  const prev = S.getState().handles
  S.getState().unregister(sessionKey('t1', 'p1'))
  assert.strictEqual(S.getState().handles, prev, '重复注销返回原引用')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
