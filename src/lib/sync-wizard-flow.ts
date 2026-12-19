/**
 * SyncWizard「比较」阶段纯状态机（审查 #55 回归修复；响应 #82「事件→状态映射抽纯 reducer」）。
 *
 * #55 根因：startCompare 不推进 step，而扫描 UI（indeterminate 进度 + 已扫描 N + 取消）
 * 位于 step===2 && cmpRunning 分支 → 两态互斥永不渲染，深目录树下模态表现像死掉。
 * 修复：比较开始即进入 step2 首帧扫描态；错误/取消回落 step1（错误横幅在 step1）。
 *
 * 不变式（单测断言）：任何 running===true 的状态，其有效 step 必为 2。
 */

export type WizardStep = 1 | 2 | 3

export interface CmpTransition {
  /** null = 不改变当前 step */
  step: WizardStep | null
  running: boolean
  scanned: number
  error: string | null
}

/** 点击「比较预览 →」：立即进 step2，扫描态在 step2 首帧可达（§2.2 Step-2） */
export function cmpStartTransition(): CmpTransition {
  return { step: 2, running: true, scanned: 0, error: null }
}

/** scanning 事件：仅刷新已扫描目录数，保持扫描态 */
export function cmpScannedTransition(scanned: number): CmpTransition {
  return { step: null, running: true, scanned: Number.isFinite(scanned) ? scanned : 0, error: null }
}

/** plan 事件：原地切清单（step 仍为 2），比较结束 */
export function cmpPlanTransition(): CmpTransition {
  return { step: 2, running: false, scanned: 0, error: null }
}

/**
 * done 事件收尾：
 * - cancelled → 回落 step1（用户回到方向与目录表单）
 * - error → 回落 step1（错误横幅 + 重试在 step1）
 * - 正常（plan 之后的收尾 done）→ 不动 step
 */
export function cmpDoneTransition(ev: { cancelled?: boolean; error?: string }): CmpTransition {
  if (ev.cancelled) return { step: 1, running: false, scanned: 0, error: null }
  if (ev.error) return { step: 1, running: false, scanned: 0, error: ev.error }
  return { step: null, running: false, scanned: 0, error: null }
}

/** invoke 直接抛错（参数校验/通道异常）：回落 step1 并展示错误 */
export function cmpFailedTransition(message: string): CmpTransition {
  return { step: 1, running: false, scanned: 0, error: message || '比较失败' }
}

export interface SyncDirectionState {
  direction: 'localToRemote' | 'remoteToLocal'
  localDir: string
  remoteDir: string
}

/**
 * 切换同步方向只改变传输方向，不应交换两侧目录：
 * 左侧输入框始终是本地目录，右侧始终是远端目录，交换后会把本机路径当远端路径。
 */
export function changeSyncDirection(
  state: SyncDirectionState,
  next: SyncDirectionState['direction']
): SyncDirectionState {
  if (state.direction === next) return state
  return { direction: next, localDir: state.localDir, remoteDir: state.remoteDir }
}
