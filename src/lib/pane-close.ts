/**
 * 终端页签关闭统一入口（审查 #87：TerminalView 捕获层与 App 冒泡层共用同一确认链路）。
 *
 * 语义（§2.3）：关闭最后一个 pane = 关闭页签，且必须经确认；多 pane 时只关 pane 不确认。
 * 文案按 kind 区分本机/远程（#89）。
 */
import { useTabStore } from '@/stores/tab-store'
import { askConfirm } from '@/stores/dialog-store'
import { paneCount } from '@/lib/pane-tree'
import { closeTabConfirmMessage } from '@/lib/hotkey-guards'

/**
 * 关闭 paneId（缺省 = 该页签聚焦 pane）。
 * paneId 是最后一个 pane 时 → askConfirm 后 closeTab；否则直接 closePane。
 */
export async function requestClosePaneOrTab(tabId: string, paneId?: string): Promise<void> {
  const t = useTabStore.getState().tabs.find((x) => x.id === tabId)
  if (!t) return
  const target = paneId ?? t.focusedPaneId ?? ''
  if (!target) return
  if (!t.panes || paneCount(t.panes) <= 1) {
    const ok = await askConfirm({
      ...closeTabConfirmMessage(t.kind),
      confirmText: '关闭',
      danger: true
    })
    if (!ok) return
    useTabStore.getState().closeTab(tabId)
    return
  }
  useTabStore.getState().closePane(tabId, target)
}
