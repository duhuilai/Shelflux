/**
 * pane 快捷键守卫纯函数（审查 #53/#54 回归修复）。
 *
 * 背景：批次 5 曾在 window 捕获期用 `ctrlKey || metaKey` 拦 d/w/[ 等组合，
 * 早于 xterm 与一切输入框，把终端控制字符（Ctrl+W 删词 / Ctrl+D EOF / Ctrl+[ vi Esc）
 * 永久劫持，且弹窗开着时 ⌘W 会关掉背后的 pane。
 *
 * 现策略：
 * 1) 只响应 `metaKey && !ctrlKey && !altKey`（Ctrl 组合全部还给终端/输入框，
 *    与 PaneTerminal.tsx:378-388「避免抢占终端内的正常输入」同一思路）；
 * 2) 弹窗（dialog-store 确认框 + 可见 .modal/.qc-palette）打开时不响应；
 * 3) 焦点在输入框（INPUT/TEXTAREA/contenteditable，含终端搜索条、快捷命令面板
 *    输入框）时不响应；xterm 终端本体例外放行 —— Cmd 组合不与 xterm 输入冲突，
 *    §2.3 要求 ⌘D/⌘W/⌘[/⌘] 在终端聚焦时可用（见下方 isTerminalTarget 注释）。
 */

export type PaneHotkeyAction =
  | 'split-vertical'
  | 'split-horizontal'
  | 'close-pane'
  | 'focus-prev'
  | 'focus-next'

/** 与 KeyboardEvent 的相关字段兼容（node 测试可直接传普通对象） */
export interface HotkeyEventLike {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/** 键 → 动作映射；不满足「仅 Cmd」条件时返回 null（不吞事件） */
export function paneHotkeyAction(e: HotkeyEventLike): PaneHotkeyAction | null {
  if (!e.metaKey || e.ctrlKey || e.altKey) return null
  const k = e.key
  if (k === 'd' || k === 'D') return e.shiftKey ? 'split-horizontal' : 'split-vertical'
  if (k === 'w' || k === 'W') return 'close-pane'
  if (k === '[') return 'focus-prev'
  if (k === ']') return 'focus-next'
  return null
}

/**
 * 焦点是否在 xterm 终端本体（含其内部 helper textarea）。
 * 终端本体 + 仅 Cmd 组合 ⇒ 无冲突，pane 快捷键应放行；
 * 这也是 §2.3「⌘D 在终端聚焦时直接分屏」成立的前提。
 */
export function isTerminalTarget(target: unknown): boolean {
  const el = target as Element | null
  return !!(el && typeof (el as Element).closest === 'function' && el!.closest('.xterm'))
}

/** 可编辑目标：INPUT/TEXTAREA/SELECT/contenteditable（终端搜索条、⌘K 面板输入框都在此列） */
export function isEditableTarget(target: unknown): boolean {
  const el = target as (HTMLElement & { tagName?: string; isContentEditable?: boolean }) | null
  if (!el || typeof el.tagName !== 'string') return false
  const tag = el.tagName.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return el.isContentEditable === true
}

export interface PaneHotkeyGuardFlags {
  /** dialog-store 的确认/输入/覆盖/属性对话框之一打开 */
  dialogOpen: boolean
  /** 存在可见的 .modal / .qc-palette（同步向导、设置、QuickLook、批量重命名、⌘K 面板） */
  overlayOpen: boolean
}

/**
 * pane 快捷键是否应被抑制（返回 true 则事件原样放行给 xterm / App 冒泡层）。
 * 弹窗 > 一切；输入框 > 一切；终端本体在仅 Cmd 前提下放行。
 */
export function paneHotkeyBlocked(target: unknown, flags: PaneHotkeyGuardFlags): boolean {
  if (flags.dialogOpen || flags.overlayOpen) return true
  if (isTerminalTarget(target)) return false
  return isEditableTarget(target)
}

/** 浏览器环境：是否存在可见的模态/面板覆盖层（与 App.tsx 焦点陷阱同一判定口径） */
export function visibleOverlayOpen(): boolean {
  if (typeof document === 'undefined') return false
  const els = Array.from(
    document.querySelectorAll<HTMLElement>('.modal, .qc-palette')
  ).filter((el) => el.offsetParent !== null)
  return els.length > 0
}

/* ---------- ⌘W 全局路由（审查 #87：App 冒泡层与 TerminalView 捕获层共用同一判定） ---------- */

export type CloseIntent =
  /** 弹窗/浮层/输入框在场：什么都不关（#87 核心：确认框开着再按 ⌘W 不得绕过） */
  | 'ignore'
  /** 终端页签最后一个 pane → 确认后关页签 */
  | 'confirm-close-tab'
  /** 终端页签多 pane → 只关聚焦 pane */
  | 'close-pane'
  /** 非终端页签（SFTP 等，无长会话）→ 维持既有直接关页签 */
  | 'close-tab'

export interface CloseIntentGuards {
  dialogOpen: boolean
  overlayOpen: boolean
  /** 焦点在输入控件（App 既有 inField 判定） */
  editableTarget: boolean
}

/**
 * ⌘W 路由判定（纯函数，node 可测）。
 * tabKind 取 TabKind：'sftp' 为文件面板，其余（ssh/telnet/rlogin/local）走 TerminalView。
 */
export function resolveCloseIntent(
  tabKind: string,
  paneCount: number,
  guards: CloseIntentGuards
): CloseIntent {
  if (guards.dialogOpen || guards.overlayOpen || guards.editableTarget) return 'ignore'
  if (tabKind === 'sftp') return 'close-tab'
  return paneCount <= 1 ? 'confirm-close-tab' : 'close-pane'
}

/**
 * 关闭页签确认文案（审查 #89：按 kind 区分本机/远程）。
 * 在途传输提示未加：传输队列与页签无归属关联（全局队列），不易取，按任务卡略。
 */
export function closeTabConfirmMessage(kind: string): { title: string; message: string } {
  return kind === 'local'
    ? { title: '关闭页签', message: '关闭本机会话将终止该终端，确认关闭？' }
    : { title: '关闭页签', message: '关闭页签将断开该远程会话，确认关闭？' }
}
