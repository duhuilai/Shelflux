const path = require('path')
const assert = require('assert')

// 审查 #53/#54 回归：pane 快捷键守卫纯函数
const esbuild = require('esbuild')
const fs = require('fs')
const out = path.join(__dirname, '.build', 'hotkey-guards.cjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src/lib/hotkey-guards.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  absWorkingDir: path.join(__dirname, '..')
})
const {
  paneHotkeyAction,
  isEditableTarget,
  isTerminalTarget,
  paneHotkeyBlocked,
  visibleOverlayOpen,
  resolveCloseIntent,
  closeTabConfirmMessage
} = require(out)

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); console.log('PASS', name); pass++ }
  catch (e) { console.log('FAIL', name, '-', e.message); fail++ }
}

/** KeyboardEvent 相关字段的最小桩 */
const kev = (key, m = {}) => ({
  key, metaKey: !!m.meta, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt
})
/** DOM 元素桩：closestSel 指定 closest() 能命中的选择器 */
const el = (tagName, { editable = false, closestSel = null } = {}) => ({
  tagName,
  isContentEditable: editable,
  closest: (sel) => (closestSel === sel ? {} : null)
})

ok('paneHotkeyAction：仅 ⌘ 组合映射动作（§2.3 快捷键全保留）', () => {
  assert.strictEqual(paneHotkeyAction(kev('d', { meta: true })), 'split-vertical')
  assert.strictEqual(paneHotkeyAction(kev('D', { meta: true, shift: true })), 'split-horizontal')
  assert.strictEqual(paneHotkeyAction(kev('w', { meta: true })), 'close-pane')
  assert.strictEqual(paneHotkeyAction(kev('W', { meta: true })), 'close-pane')
  assert.strictEqual(paneHotkeyAction(kev('[', { meta: true })), 'focus-prev')
  assert.strictEqual(paneHotkeyAction(kev(']', { meta: true })), 'focus-next')
})

ok('paneHotkeyAction：纯 Ctrl 组合返回 null（Ctrl+W/D/[ 归还 xterm，#53 核心）', () => {
  assert.strictEqual(paneHotkeyAction(kev('w', { ctrl: true })), null)
  assert.strictEqual(paneHotkeyAction(kev('d', { ctrl: true })), null)
  assert.strictEqual(paneHotkeyAction(kev('[', { ctrl: true })), null)
  // Ctrl+⌘ 同时按下也不抢（保守：终端控制字符优先）
  assert.strictEqual(paneHotkeyAction(kev('d', { ctrl: true, meta: true })), null)
  // ⌥ 组合让位系统
  assert.strictEqual(paneHotkeyAction(kev('d', { meta: true, alt: true })), null)
  // 无修饰键
  assert.strictEqual(paneHotkeyAction(kev('d')), null)
})

ok('paneHotkeyAction：无关键返回 null（⌘K/⌘F 等走各自通道）', () => {
  assert.strictEqual(paneHotkeyAction(kev('k', { meta: true })), null)
  assert.strictEqual(paneHotkeyAction(kev('f', { meta: true })), null)
  assert.strictEqual(paneHotkeyAction(kev(',', { meta: true })), null)
})

ok('isEditableTarget：输入控件与 contenteditable 判可编辑', () => {
  assert.strictEqual(isEditableTarget(el('INPUT')), true)
  assert.strictEqual(isEditableTarget(el('input')), true) // 小写 tagName 兼容
  assert.strictEqual(isEditableTarget(el('TEXTAREA')), true)
  assert.strictEqual(isEditableTarget(el('SELECT')), true)
  assert.strictEqual(isEditableTarget(el('DIV', { editable: true })), true)
  assert.strictEqual(isEditableTarget(el('DIV')), false)
  assert.strictEqual(isEditableTarget(null), false)
  assert.strictEqual(isEditableTarget(undefined), false)
  assert.strictEqual(isEditableTarget('not-an-element'), false)
})

ok('isTerminalTarget：closest(.xterm) 命中即终端本体', () => {
  assert.strictEqual(isTerminalTarget(el('TEXTAREA', { closestSel: '.xterm' })), true)
  assert.strictEqual(isTerminalTarget(el('DIV', { closestSel: '.xterm' })), true)
  assert.strictEqual(isTerminalTarget(el('TEXTAREA')), false)
  assert.strictEqual(isTerminalTarget(null), false)
  assert.strictEqual(isTerminalTarget({}), false) // 无 closest 方法
})

ok('paneHotkeyBlocked：弹窗优先（#54：⌘K/设置/向导开着不关背后 pane）', () => {
  const termTa = el('TEXTAREA', { closestSel: '.xterm' })
  assert.strictEqual(paneHotkeyBlocked(termTa, { dialogOpen: true, overlayOpen: false }), true)
  assert.strictEqual(paneHotkeyBlocked(termTa, { dialogOpen: false, overlayOpen: true }), true)
  assert.strictEqual(paneHotkeyBlocked(el('BODY'), { dialogOpen: true, overlayOpen: false }), true)
})

ok('paneHotkeyBlocked：终端本体放行（⌘D 在终端聚焦可用），输入框抑制', () => {
  const flags = { dialogOpen: false, overlayOpen: false }
  // xterm helper textarea：TEXTAREA 但属终端上下文 → 放行
  assert.strictEqual(paneHotkeyBlocked(el('TEXTAREA', { closestSel: '.xterm' }), flags), false)
  // 终端搜索条 / ⌘K 面板输入框：不在 .xterm 内的 INPUT → 抑制
  assert.strictEqual(paneHotkeyBlocked(el('INPUT'), flags), true)
  assert.strictEqual(paneHotkeyBlocked(el('INPUT', { closestSel: '.term-search-bar' }), flags), true)
  // contenteditable → 抑制
  assert.strictEqual(paneHotkeyBlocked(el('DIV', { editable: true }), flags), true)
  // 普通页面主体 → 放行（全局快捷键语义）
  assert.strictEqual(paneHotkeyBlocked(el('BODY'), flags), false)
  assert.strictEqual(paneHotkeyBlocked(null, flags), false)
})

ok('visibleOverlayOpen：node 环境无 document 时安全返回 false', () => {
  assert.strictEqual(visibleOverlayOpen(), false)
})

ok('resolveCloseIntent：确认框开着时 ⌘W 不关闭任何东西（#87 绕过路径封堵）', () => {
  assert.strictEqual(
    resolveCloseIntent('ssh', 1, { dialogOpen: true, overlayOpen: false, editableTarget: false }),
    'ignore'
  )
  assert.strictEqual(
    resolveCloseIntent('ssh', 3, { dialogOpen: true, overlayOpen: false, editableTarget: false }),
    'ignore'
  )
  // 向导/⌘K 等浮层同样拦截
  assert.strictEqual(
    resolveCloseIntent('ssh', 1, { dialogOpen: false, overlayOpen: true, editableTarget: false }),
    'ignore'
  )
  // 输入框焦点维持既有 inField 语义
  assert.strictEqual(
    resolveCloseIntent('ssh', 1, { dialogOpen: false, overlayOpen: false, editableTarget: true }),
    'ignore'
  )
})

ok('resolveCloseIntent：终端页签路由到 pane-aware 入口（单 pane 走确认 / 多 pane 只关 pane）', () => {
  const open = { dialogOpen: false, overlayOpen: false, editableTarget: false }
  assert.strictEqual(resolveCloseIntent('ssh', 1, open), 'confirm-close-tab')
  assert.strictEqual(resolveCloseIntent('local', 1, open), 'confirm-close-tab')
  assert.strictEqual(resolveCloseIntent('ssh', 2, open), 'close-pane')
  assert.strictEqual(resolveCloseIntent('ssh', 3, open), 'close-pane')
  assert.strictEqual(resolveCloseIntent('telnet', 0, open), 'confirm-close-tab')
})

ok('resolveCloseIntent：非终端页签（SFTP）维持既有直关行为，不新增确认', () => {
  const open = { dialogOpen: false, overlayOpen: false, editableTarget: false }
  assert.strictEqual(resolveCloseIntent('sftp', 1, open), 'close-tab')
  assert.strictEqual(resolveCloseIntent('sftp', 9, open), 'close-tab')
})

ok('closeTabConfirmMessage：本机/远程文案按 kind 区分（#89）', () => {
  const local = closeTabConfirmMessage('local')
  assert.match(local.message, /关闭本机会话将终止该终端/)
  assert.doesNotMatch(local.message, /远程/)
  for (const k of ['ssh', 'telnet', 'rlogin']) {
    const remote = closeTabConfirmMessage(k)
    assert.match(remote.message, /关闭页签将断开该远程会话/)
  }
  assert.strictEqual(local.title, '关闭页签')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
