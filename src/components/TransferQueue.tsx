import { useEffect, useRef, useState } from 'react'
import { useTransferStore, aggregateProgress, formatBytes } from '@/stores/transfer-store'
import { api } from '@/lib/ipc'
import { basename, formatEta } from '@/lib/path'
import { removalNeedsCancel, clearShouldNotifyMain } from '@/lib/queue-persist'
import { toast } from '@/stores/toast-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useAppStore } from '@/stores/ui-store'
import { useContextMenuStore, type ContextMenuItem } from '@/stores/context-menu-store'
import type { TransferItem } from '@/types'

/** 默认内容区高度：约 4.5 行，保证「批量 6 项 + 并发 3」时能同时看到运行与排队两类 */
const DEFAULT_QUEUE_BODY_H = 196
const MIN_QUEUE_BODY_H = 96
const QUEUE_H_STORAGE_KEY = 'shelflux.transferQueue.bodyH'

/** 队列最多占窗口 62%，给文件列表留出操作空间 */
function maxQueueBodyH(): number {
  return Math.max(240, Math.round(window.innerHeight * 0.62))
}

function clampQueueBodyH(h: number): number {
  const v = Number.isFinite(h) ? Math.round(h) : DEFAULT_QUEUE_BODY_H
  return Math.max(MIN_QUEUE_BODY_H, Math.min(maxQueueBodyH(), v))
}

function readStoredQueueBodyH(): number {
  try {
    const raw = Number(localStorage.getItem(QUEUE_H_STORAGE_KEY))
    if (Number.isFinite(raw) && raw > 0) return clampQueueBodyH(raw)
  } catch {
    /* 隐私模式/存储禁用时回落默认值 */
  }
  return DEFAULT_QUEUE_BODY_H
}

async function resumeOne(
  t: ReturnType<typeof useTransferStore.getState>['transfers'][number],
  update: (id: string, p: Record<string, unknown>) => void,
  upsert: (item: unknown) => void,
  remove: (id: string) => void
): Promise<void> {
  if (!t.sourcePath || !t.destPath || !t.server) {
    update(t.id, { canResume: false, message: '缺少服务器信息，无法续传' })
    return
  }
  const preserve = useSettingsStore.getState().transfers.preserveTimestamps
  const taskId = crypto.randomUUID()
  upsert({
    id: taskId,
    name: t.name,
    direction: t.direction,
    transferred: 0,
    total: t.total,
    speed: 0,
    status: 'running',
    sourcePath: t.sourcePath,
    destPath: t.destPath,
    server: t.server,
    preserveMtime: t.preserveMtime ?? preserve,
    canResume: false
  })
  // 立刻移除旧的失败行：避免续传期间残留两条同路径任务（重启后看起来像重复任务）
  remove(t.id)
  try {
    // 续传位置由主进程根据暂存文件与来源身份决定；UI 保存的进度可能已过期
    if (t.direction === 'upload') {
      await api.sftpUpload(
        t.server,
        t.sourcePath,
        t.destPath,
        taskId,
        0,
        t.preserveMtime ?? preserve,
        useSettingsStore.getState().transfers.concurrency,
        true
      )
    } else if (t.direction === 'download') {
      await api.sftpDownload(
        t.server,
        t.sourcePath,
        t.destPath,
        taskId,
        0,
        useSettingsStore.getState().transfers.concurrency,
        t.preserveMtime ?? preserve,
        true
      )
    } else {
      update(taskId, { status: 'error', message: '该类型不支持续传' })
      return
    }
    update(taskId, { status: 'done' })
    setTimeout(() => remove(taskId), 8000)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    update(taskId, { status: 'error', canResume: true, message: msg })
  }
}

/* ---------- 线性 SVG 图标（批次 3：禁 emoji） ---------- */

const UpSvg = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M8 13V3.5M4 7l4-4 4 4" />
  </svg>
)
const DownSvg = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M8 3v9.5M4 9l4 4 4-4" />
  </svg>
)
const CopySvg = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinejoin="round"
  >
    <rect x="2.5" y="2.5" width="7" height="7" rx="1" />
    <path d="M6.5 10.5v3h7v-7h-3" />
  </svg>
)
const MoveSvg = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.2 1.5h4.8a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
    <path d="M6.5 9.5h4M8.8 7.8 10.5 9.5l-1.7 1.7" />
  </svg>
)
const TrashSvg = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.8 9.5h6.4L12 4M6.5 6.8v4M9.5 6.8v4" />
  </svg>
)
const PauseSvg = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M5.5 3v10M10.5 3v10" />
  </svg>
)
const PlaySvg = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
    <path d="M4.5 2.8v10.4L13 8z" />
  </svg>
)
const ArchiveSvg = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinejoin="round"
  >
    <path d="M2 5h12v9H2z" />
    <path d="M1.5 2.5h13V5h-13z" />
    <path d="M6.5 8.5h3" />
  </svg>
)
const GaugeSvg = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
  >
    <path d="M2.5 11.5a6 6 0 1 1 11 0" />
    <path d="M8 11.5L10.5 7" />
  </svg>
)

const DIR_LABEL: Record<string, string> = {
  upload: '上传',
  download: '下载',
  copy: '复制',
  delete: '删除',
  archive: '归档'
}

const STATUS_LABEL: Record<TransferItem['status'], string> = {
  running: '进行中',
  done: '已完成',
  error: '失败',
  cancelled: '已取消',
  paused: '已暂停',
  queued: '排队中'
}

/** 队列行对应的本地路径：上传取源文件，下载取落盘目标；远端操作没有本地路径 */
function localPathOf(t: TransferItem): string | undefined {
  if (t.direction === 'upload') return t.sourcePath
  if (t.direction === 'download') return t.destPath
  return undefined
}

/** 队列行对应的远端路径：上传取目标，下载取来源；远端复制/移动优先取目标 */
function remotePathOf(t: TransferItem): string | undefined {
  if (t.direction === 'upload') return t.destPath
  if (t.direction === 'download') return t.sourcePath
  return t.destPath || t.sourcePath
}

const PAUSABLE_DIRECTIONS = new Set<TransferItem['direction']>(['upload', 'download', 'copy'])

export function TransferQueue() {
  const {
    transfers,
    collapsed,
    setCollapsed,
    remove,
    update,
    upsert,
    clearFinished,
    restoredIds,
    consumeRestoredId,
    clearRestoredIds
  } = useTransferStore()
  const speedLimitKBs = useSettingsStore((s) => s.transfers.speedLimitKBs)
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)
  const [bodyH, setBodyH] = useState<number>(() => readStoredQueueBodyH())
  /** 大批量失败时只保留失败行；瞬态，不持久化，避免重启后任务被隐藏 */
  const [onlyFailed, setOnlyFailed] = useState(false)
  /** 队列使用 roving tabindex：只有活动行进入 Tab 序列，方向键负责换行 */
  const [activeId, setActiveId] = useState<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  const menuOriginRef = useRef<{ id: string; index: number } | null>(null)
  const menuOpen = useContextMenuStore((s) => s.open)
  const bodyHRef = useRef(bodyH)
  bodyHRef.current = bodyH
  const dragRef = useRef<{ startY: number; startH: number } | null>(null)

  useEffect(() => {
    // 窗口变矮时把已存高度收回可用范围，避免队列把文件列表挤没
    const onWinResize = () => setBodyH((h) => clampQueueBodyH(h))
    window.addEventListener('resize', onWinResize)
    return () => window.removeEventListener('resize', onWinResize)
  }, [])

  useEffect(() => {
    // 最后一个失败项被续传/移除后自动回到全部视图，避免停在一个空筛选里
    if (!transfers.some((t) => t.status === 'error')) setOnlyFailed(false)
  }, [transfers])

  useEffect(() => {
    // 菜单动作移除当前行后，焦点不能掉到 body：回到原位置的下一条，没有则回到末尾。
    // 动作若打开了对话框，activeElement 已在对话框内，这里不会抢焦点。
    if (menuOpen || !menuOriginRef.current) return
    const origin = menuOriginRef.current
    menuOriginRef.current = null
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (active && active !== document.body) return
      const list = useTransferStore
        .getState()
        .transfers.filter((t) => !onlyFailed || t.status === 'error')
      if (!list.length) return
      const originAt = list.findIndex((t) => t.id === origin.id)
      const index = originAt >= 0 ? originAt : Math.min(origin.index, list.length - 1)
      const target = rowRefs.current.get(list[index].id)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    })
  }, [menuOpen, onlyFailed])

  const applyBodyH = (h: number, persist = false) => {
    const next = clampQueueBodyH(h)
    setBodyH(next)
    bodyHRef.current = next
    if (persist) {
      try {
        localStorage.setItem(QUEUE_H_STORAGE_KEY, String(next))
      } catch {
        /* 存储不可用时仅本次会话生效 */
      }
    }
  }

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { startY: e.clientY, startH: bodyHRef.current }
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'
    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d) return
      // 面板贴底：向上拖 = 变高
      applyBodyH(d.startH + (d.startY - ev.clientY))
    }
    const onUp = () => {
      dragRef.current = null
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      applyBodyH(bodyHRef.current, true)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const onResizeKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      applyBodyH(bodyHRef.current + step, true)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      applyBodyH(bodyHRef.current - step, true)
    } else if (e.key === 'Home') {
      e.preventDefault()
      applyBodyH(DEFAULT_QUEUE_BODY_H, true)
    }
  }
  // 全局副作用（落盘/恢复/通知/限速同步）由 App 的 useTransferGlobals 统一负责；
  // 多开 SFTP 页签不再重复通知或重复写队列文件（#91）
  const restored = restoredIds.length

  if (!transfers.length) return null

  const running = transfers.filter((t) => t.status === 'running')
  const queued = transfers.filter((t) => t.status === 'queued')
  const paused = transfers.filter((t) => t.status === 'paused')
  const resumable = transfers.filter((t) => t.status === 'error' && t.canResume)
  const failed = transfers.filter((t) => t.status === 'error').length
  const agg = aggregateProgress(transfers)
  // 头部汇总：总速度 + 整批剩余时间。单条任务的 ETA 意义不大，
  // 用户真正想知道的是"这批还要多久"。
  const totalSpeed = running.reduce((sum, t) => sum + (Number.isFinite(t.speed) ? Math.max(0, t.speed) : 0), 0)
  const remainingBytes = [...running, ...queued, ...paused].reduce(
    (sum, t) => sum + (t.total > 0 ? Math.max(0, t.total - t.transferred) : 0),
    0
  )
  const queueEta = formatEta(0, remainingBytes, totalSpeed)
  const hasDelete = transfers.some((t) => t.direction === 'delete')
  const multiServer = new Set(transfers.map((t) => t.server?.id || '')).size > 1
  const visibleTransfers = onlyFailed ? transfers.filter((t) => t.status === 'error') : transfers
  const effectiveActiveId = visibleTransfers.some((t) => t.id === activeId)
    ? activeId
    : (visibleTransfers[0]?.id ?? null)

  const pauseOne = async (t: (typeof transfers)[number]) => {
    // 还在排队的条目主进程根本没收到任务，不需要登记暂停闸门；
    // 否则会留下一个永远不会被消费的 gate。
    if (t.started !== false) await api.transferPause(t.id).catch(() => {})
    const id = t.id
    update(id, { status: 'paused', speed: 0 })
  }
  const resumeOneInPlace = async (id: string) => {
    await api.transferResume(id).catch(() => {})
    update(id, { status: 'running' })
  }
  /** 取消/移除一条：运行中先取消（销毁流、保留暂存），排队中直接丢掉 */
  const cancelRow = (t: (typeof transfers)[number]) => {
    if (t.status === 'running') {
      void api.cancelTransfer(t.id).catch(() => {})
      update(t.id, { status: 'cancelled', speed: 0 })
      setTimeout(() => remove(t.id), 2500)
      return
    }
    if (t.started === false && t.status === 'paused') {
      // 排队时的暂停没有登记过闸门，直接移除即可
      remove(t.id)
      return
    }
    if (t.status === 'queued') {
      // 排队项从未发往主进程：从队列移除即可，不发无意义的取消
      remove(t.id)
      return
    }
    if (removalNeedsCancel(t.status)) {
      void api.cancelTransfer(t.id).catch(() => {})
    }
    remove(t.id)
  }

  const pauseAll = async () => {
    for (const t of [...running, ...queued]) await pauseOne(t)
  }
  // 「全部恢复」：重启恢复项（主进程任务已死）走续传重新发起；本次会话暂停走闸门恢复
  const resumeRow = async (t: (typeof transfers)[number]) => {
    if (restoredIds.includes(t.id)) {
      consumeRestoredId(t.id)
      await resumeOne(t, update as never, upsert as never, remove)
    } else if (t.started === false) {
      // 排队时暂停：回到队列原位，等调度器按并发启动
      update(t.id, { status: 'queued' })
    } else {
      await resumeOneInPlace(t.id)
    }
  }
  const resumeAll = async () => {
    for (const t of paused) await resumeRow(t)
    for (const t of resumable) {
      if (restoredIds.includes(t.id)) {
        consumeRestoredId(t.id)
        await resumeOne(t, update as never, upsert as never, remove)
      }
    }
    if (restored > 0) clearRestoredIds()
  }
  const retryAll = async () => {
    const concurrency = useSettingsStore.getState().transfers.concurrency || 3
    const items = resumable
    for (let i = 0; i < items.length; i += concurrency) {
      await Promise.all(
        items.slice(i, i + concurrency).map((t) => resumeOne(t, update as never, upsert as never, remove))
      )
    }
  }
  const clearRestored = () => {
    for (const t of transfers) {
      if (t.status === 'paused' || (t.status === 'error' && t.canResume)) {
        // #88：与 × 按钮同判定。重启幽灵条目（store.restoredIds 内）主进程无任务可跳过；
        // 本会话真暂停/排队条目必须先 cancelTransfer 唤醒闸门，否则永久挂起
        if (clearShouldNotifyMain(t.status, restoredIds.includes(t.id))) {
          void api.cancelTransfer(t.id).catch(() => {})
        }
        remove(t.id)
      }
    }
    clearRestoredIds()
  }

  /** 批量清掉尚未开始的排队任务：不触碰主进程，也不影响正在传输的条目 */
  const clearQueued = () => {
    const n = queued.length
    if (!n) return
    for (const t of queued) remove(t.id)
    toast.success(`已移除 ${n} 个排队任务`, '这些任务尚未开始，未向服务器发送任何请求')
  }

  const copyPath = (label: string, value?: string) => {
    if (!value) return
    void api
      .copyToClipboard(value)
      .then(() => toast.success(`已复制${label}`, value))
      .catch((err) => toast.error(`复制${label}失败`, err instanceof Error ? err.message : String(err)))
  }

  const revealLocal = (t: TransferItem) => {
    const p = localPathOf(t)
    if (!p) return
    void api
      .revealInFolder(p)
      .then((r) => {
        if (r?.ok) toast.success('已在文件管理器中定位', t.name)
        else toast.error('无法定位文件', r?.message || '文件可能已被移动或删除')
      })
      .catch((err) => toast.error('无法定位文件', err instanceof Error ? err.message : String(err)))
  }

  /** 已完成任务用系统默认应用打开；文件被移动/没有默认应用时给出可执行提示 */
  const openLocal = (path: string, name: string) => {
    if (!path) return
    void api
      .openWithDefaultApp(path)
      .then((r) => {
        if (r?.ok) toast.success('已交给系统默认应用打开', name)
        else
          toast.error(
            '无法打开文件',
            `${r?.message || '系统没有可打开该类型的应用'}。可在「设置 › 默认应用」中指定打开方式，或先定位文件确认它仍存在`
          )
      })
      .catch((err) => toast.error('无法打开文件', err instanceof Error ? err.message : String(err)))
  }

  /** 行右键菜单：动作按状态/方向生成，不出现无意义的禁用项 */
  const buildRowMenu = (t: TransferItem): ContextMenuItem[] => {
    const items: ContextMenuItem[] = []
    const pausable = PAUSABLE_DIRECTIONS.has(t.direction)
    if ((t.status === 'running' || t.status === 'queued') && pausable) {
      items.push({ label: '暂停', action: () => void pauseOne(t) })
    }
    if (t.status === 'paused') {
      items.push({ label: '恢复', action: () => void resumeRow(t) })
    }
    if (t.status === 'running') {
      items.push({
        label: '取消传输',
        danger: true,
        title: '取消后已传部分保留为可续传的暂存文件',
        action: () => cancelRow(t)
      })
    }
    if (t.status === 'queued') {
      items.push({
        label: '取消排队',
        danger: true,
        title: '仅从队列移除；该任务不会发送到服务器',
        action: () => cancelRow(t)
      })
    }
    if (t.status === 'error' && t.canResume) {
      items.push({
        label: '续传',
        action: () => {
          void resumeOne(t, update as never, upsert as never, remove).then(() => toast.info('已开始续传', t.name))
        }
      })
    }
    if (t.status !== 'running' && t.status !== 'queued') {
      if (items.length) items.push({ divider: true })
      items.push({ label: '从队列移除', action: () => cancelRow(t) })
    }

    const localPath = localPathOf(t)
    const remotePath = remotePathOf(t)
    if (localPath || remotePath) {
      if (items.length) items.push({ divider: true })
      if (localPath) {
        items.push({ label: '复制本地路径', hint: '本地', action: () => copyPath('本地路径', localPath) })
      }
      if (remotePath) {
        items.push({ label: '复制远端路径', hint: '远端', action: () => copyPath('远端路径', remotePath) })
      }
      if (t.status === 'done' && localPath) {
        const sourceFile = t.direction === 'upload'
        items.push({ label: sourceFile ? '在文件夹中显示源文件' : '在文件夹中显示', action: () => revealLocal(t) })
        items.push({ label: sourceFile ? '打开源文件' : '打开本地文件', action: () => openLocal(localPath, t.name) })
      }
    }

    if (t.status === 'error' && t.message) {
      if (items.length) items.push({ divider: true })
      items.push({ label: '复制错误信息', action: () => copyPath('错误信息', t.message) })
    }
    if (!items.length) {
      items.push({ label: '复制名称', action: () => copyPath('名称', t.name) })
    }
    return items
  }

  const openRowMenu = (t: TransferItem, x: number, y: number) => {
    const items = buildRowMenu(t)
    if (!items.length) return
    menuOriginRef.current = { id: t.id, index: visibleTransfers.findIndex((v) => v.id === t.id) }
    // 鼠标右键也把活动行同步到当前项，Esc 关闭菜单后能准确回到这一行
    setActiveId(t.id)
    rowRefs.current.get(t.id)?.focus({ preventScroll: true })
    useContextMenuStore.getState().show(x, y, items)
  }

  /** 把键盘焦点与 roving tabindex 一起移动到指定行 */
  const focusRowAt = (index: number) => {
    const t = visibleTransfers[index]
    if (!t) return
    setActiveId(t.id)
    const el = rowRefs.current.get(t.id)
    if (!el) return
    el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'nearest' })
  }

  /** Delete：非运行项安全移除；运行项必须走菜单，避免键盘误触中断传输 */
  const removeByKeyboard = (t: TransferItem, index: number) => {
    if (t.status === 'running') {
      toast.info('进行中的任务不会用 Delete 直接取消', '先按 Enter 打开菜单，选择「暂停」或「取消传输」')
      return
    }
    const nextId = visibleTransfers[index + 1]?.id ?? visibleTransfers[index - 1]?.id ?? null
    cancelRow(t)
    if (!nextId) return
    setActiveId(nextId)
    // 等 store 更新、行重排后再恢复焦点；没有下一行时自动回落到相邻项
    requestAnimationFrame(() =>
      requestAnimationFrame(() => rowRefs.current.get(nextId)?.focus({ preventScroll: true }))
    )
  }

  return (
    <div
      className="transfer-queue"
      style={{
        borderTop: '1px solid var(--line)',
        background: 'var(--surface)',
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        height: collapsed ? 36 : 36 + bodyH,
        minHeight: collapsed ? 36 : 36 + bodyH,
        maxHeight: collapsed ? 36 : 36 + bodyH,
        zIndex: 5,
        boxShadow: '0 -8px 24px rgba(0,0,0,0.12)'
      }}
    >
      {!collapsed && (
        <div
          className="queue-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整传输队列高度"
          aria-valuemin={MIN_QUEUE_BODY_H}
          aria-valuemax={maxQueueBodyH()}
          aria-valuenow={bodyH}
          tabIndex={0}
          data-testid="queue-resize"
          title="拖动调整队列高度 · 双击复位"
          onMouseDown={startResize}
          onDoubleClick={() => applyBodyH(DEFAULT_QUEUE_BODY_H, true)}
          onKeyDown={onResizeKey}
        />
      )}
      <div
        className="queue-head"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          height: 36,
          flexShrink: 0,
          minWidth: 0
        }}
      >
        <button className="btn ghost sm" onClick={() => setCollapsed(!collapsed)} title={collapsed ? '展开' : '折叠'}>
          {collapsed ? '▸' : '▾'}
        </button>
        <span className="queue-head-title" style={{ fontWeight: 600, fontSize: 'var(--fs-sm)' }}>
          {hasDelete ? '任务队列' : '传输队列'}
        </span>
        <span className="queue-head-title" style={{ color: 'var(--text-3)', fontSize: 'var(--fs-sm)' }}>
          ({transfers.length})
        </span>
        {speedLimitKBs > 0 && (
          <button
            onClick={() => setSettingsOpen(true, 'transfer')}
            title="全局传输限速：点击打开设置 · 文件传输"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              height: 20,
              padding: '0 8px',
              borderRadius: 99,
              background: 'var(--surface-2)',
              color: 'var(--text-2)',
              fontSize: 'var(--fs-sm)',
              border: '1px solid var(--line)',
              cursor: 'pointer'
            }}
          >
            <GaugeSvg />
            <span style={{ fontFamily: 'var(--font-mono)' }}>{speedLimitKBs} KB/s</span>
          </button>
        )}
        {running.length > 0 && (
          <span className="queue-head-title" style={{ color: 'var(--accent)', fontSize: 'var(--fs-sm)' }}>
            {running.length} 进行中
          </span>
        )}
        {failed > 0 && (
          <button
            type="button"
            data-testid="queue-failed-filter"
            aria-pressed={onlyFailed}
            onClick={() => setOnlyFailed((v) => !v)}
            title={onlyFailed ? '显示全部任务' : '只看失败任务'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: 20,
              padding: '0 7px',
              borderRadius: 99,
              border: `1px solid ${onlyFailed ? 'rgba(251,113,133,0.55)' : 'transparent'}`,
              background: onlyFailed ? 'rgba(251,113,133,0.16)' : 'transparent',
              color: 'var(--danger-text)',
              fontSize: 'var(--fs-sm)',
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            {failed} 失败
          </button>
        )}
        {(queued.length > 0 || paused.length > 0 || totalSpeed > 0) && (
          <span
            data-testid="queue-stats"
            title={`总速度 ${formatBytes(totalSpeed)}/s · 待传 ${formatBytes(remainingBytes)}${queueEta ? ` · 预计剩余 ${queueEta}` : ''}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              minWidth: 0,
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              fontSize: 'var(--fs-sm)',
              color: 'var(--text-2)'
            }}
          >
            {totalSpeed > 0 && <span style={{ fontFamily: 'var(--font-mono)' }}>{formatBytes(totalSpeed)}/s</span>}
            {queueEta && <span className="queue-eta">剩 {queueEta}</span>}
            {queued.length > 0 && <span className="queue-count">{queued.length} 排队</span>}
            {paused.length > 0 && <span className="queue-count">{paused.length} 暂停</span>}
          </span>
        )}
        <div style={{ flex: 1 }} />
        {queued.length > 0 && (
          <button
            className="btn sm ghost"
            data-testid="queue-clear-queued"
            onClick={clearQueued}
            title={`仅移除尚未开始的 ${queued.length} 个排队任务，不影响进行中任务`}
          >
            清除排队
          </button>
        )}
        {running.length + queued.length > 0 && (
          <button className="btn sm" onClick={pauseAll} title="暂停全部进行中任务">
            全部暂停
          </button>
        )}
        {paused.length > 0 && (
          <button className="btn sm" onClick={resumeAll} title="恢复全部暂停任务">
            全部恢复
          </button>
        )}
        {resumable.length > 0 && (
          <button className="btn sm" onClick={retryAll}>
            全部重试
          </button>
        )}
        <button className="btn sm ghost" onClick={clearFinished}>
          清空
        </button>
      </div>

      {!collapsed && (
        <div
          data-testid="queue-list"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '0 10px 8px',
            borderTop: '1px solid var(--line)'
          }}
        >
          {restored > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                height: 32,
                marginTop: 8,
                padding: '0 10px',
                background: 'var(--surface-2)',
                borderLeft: '3px solid var(--accent)',
                borderRadius: 6,
                fontSize: 'var(--fs-sm)',
                color: 'var(--text)',
                flexShrink: 0
              }}
            >
              <span style={{ flex: 1, minWidth: 0 }}>已恢复上次退出的 {restored} 个未完成任务</span>
              <button className="btn sm primary" onClick={resumeAll}>
                全部恢复
              </button>
              <button className="btn sm ghost" onClick={clearRestored}>
                清空
              </button>
            </div>
          )}
          {onlyFailed ? (
            <div
              data-testid="queue-failed-banner"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                margin: '10px 0 8px',
                padding: '0 10px',
                height: 30,
                borderRadius: 6,
                background: 'rgba(251,113,133,0.1)',
                border: '1px solid rgba(251,113,133,0.35)',
                fontSize: 'var(--fs-sm)',
                color: 'var(--danger-text)'
              }}
            >
              <span style={{ flex: 1, minWidth: 0 }}>仅显示失败 · {visibleTransfers.length} 项</span>
              <button
                className="btn sm"
                onClick={() => setOnlyFailed(false)}
                style={{
                  height: 22,
                  border: '1px solid rgba(251,113,133,0.45)',
                  background: 'transparent',
                  color: 'var(--danger-text)'
                }}
              >
                显示全部
              </button>
            </div>
          ) : (
            /* 整批进度条单独给出标题，避免和每行自己的进度条混在一起看不懂 */
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 8px' }}>
              <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                整批 {Math.round(agg * 100)}%
              </span>
              <div className="progress-bar" style={{ flex: 1, minWidth: 0 }}>
                <div style={{ width: `${Math.round(agg * 100)}%` }} />
              </div>
            </div>
          )}
          {visibleTransfers.length === 0 && (
            <div style={{ padding: '18px 10px', fontSize: 'var(--fs-sm)', color: 'var(--text-3)' }}>
              当前没有失败任务。
              <button className="btn sm ghost" style={{ marginLeft: 8 }} onClick={() => setOnlyFailed(false)}>
                显示全部
              </button>
            </div>
          )}
          <div
            role="listbox"
            aria-label="传输队列"
            aria-multiselectable={false}
            data-testid="queue-listbox"
            style={{ minWidth: 0 }}
          >
            {visibleTransfers.map((t, index) => {
              const pct = t.total > 0 ? Math.min(100, (t.transferred / t.total) * 100) : t.status === 'done' ? 100 : 0
              const indeterminate = t.status === 'running' && t.total === 0 && t.direction !== 'delete'
              const isPaused = t.status === 'paused'
              const eta = t.status === 'running' ? formatEta(t.transferred, t.total, t.speed) : ''
              return (
                <div
                  key={t.id}
                  data-testid="queue-row"
                  data-name={t.name}
                  data-status={t.status}
                  data-direction={t.direction}
                  data-local-path={localPathOf(t) || ''}
                  data-remote-path={remotePathOf(t) || ''}
                  className="queue-row"
                  role="option"
                  tabIndex={effectiveActiveId === t.id ? 0 : -1}
                  aria-selected={effectiveActiveId === t.id}
                  aria-posinset={index + 1}
                  aria-setsize={visibleTransfers.length}
                  aria-label={`${t.name}，${STATUS_LABEL[t.status]}，按 Enter 查看更多操作`}
                  title="↑↓ 切换任务 · Enter 打开操作菜单 · Delete 移除"
                  ref={(el) => {
                    if (el) rowRefs.current.set(t.id, el)
                    else rowRefs.current.delete(t.id)
                  }}
                  onFocus={() => setActiveId(t.id)}
                  onMouseDown={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return
                    setActiveId(t.id)
                    e.currentTarget.focus({ preventScroll: true })
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    openRowMenu(t, e.clientX, e.clientY)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                      e.preventDefault()
                      e.stopPropagation()
                      const r = e.currentTarget.getBoundingClientRect()
                      openRowMenu(t, r.left + 24, r.top + 18)
                      return
                    }
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
                      e.preventDefault()
                      e.stopPropagation()
                      if (e.key === 'Home') focusRowAt(0)
                      else if (e.key === 'End') focusRowAt(visibleTransfers.length - 1)
                      else focusRowAt(index + (e.key === 'ArrowDown' ? 1 : -1))
                      return
                    }
                    if (e.key === 'Enter' && e.target === e.currentTarget) {
                      e.preventDefault()
                      e.stopPropagation()
                      const r = e.currentTarget.getBoundingClientRect()
                      openRowMenu(t, r.left + 24, r.top + 18)
                      return
                    }
                    if (e.key === 'Delete' && e.target === e.currentTarget) {
                      e.preventDefault()
                      e.stopPropagation()
                      removeByKeyboard(t, index)
                    }
                  }}
                  style={{
                    marginBottom: 0,
                    paddingBottom: 8,
                    flexShrink: 0,
                    borderBottom: '1px solid var(--line)',
                    outlineOffset: 2
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-sm)' }}>
                    <span
                      style={{
                        width: 18,
                        display: 'inline-flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        color:
                          t.direction === 'upload'
                            ? 'var(--violet)'
                            : t.direction === 'download'
                              ? 'var(--accent)'
                              : t.direction === 'copy' || t.direction === 'move'
                                ? 'var(--cyan)'
                                : t.direction === 'archive'
                                  ? 'var(--amber)'
                                  : 'var(--coral)'
                      }}
                    >
                      {t.direction === 'upload' ? (
                        <UpSvg />
                      ) : t.direction === 'download' ? (
                        <DownSvg />
                      ) : t.direction === 'move' ? (
                        <MoveSvg />
                      ) : t.direction === 'copy' ? (
                        <CopySvg />
                      ) : t.direction === 'archive' ? (
                        <ArchiveSvg />
                      ) : (
                        <TrashSvg />
                      )}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
                        {multiServer && (
                          <span
                            style={{ color: 'var(--text-2)', flexShrink: 0 }}
                            title={t.server ? `${t.server.username}@${t.server.host}` : '本机'}
                          >
                            [{t.server?.alias || t.server?.host || '本机'}]
                          </span>
                        )}
                        <div
                          style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={t.message || t.name}
                        >
                          {t.name}
                        </div>
                      </div>
                      {t.status === 'error' && t.message && (
                        <div
                          style={{
                            fontSize: 'var(--fs-sm)',
                            color: 'var(--danger-text)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}
                          title={t.message}
                        >
                          {t.message}
                        </div>
                      )}
                    </div>
                    <span style={{ color: 'var(--text-3)', flexShrink: 0 }}>
                      {t.direction === 'delete'
                        ? `${t.transferred} / ${t.total || '…'} 项`
                        : t.direction === 'archive'
                          ? t.status === 'done'
                            ? '完成'
                            : t.status === 'error'
                              ? '失败'
                              : '处理中…'
                          : t.direction === 'move'
                            ? t.status === 'done'
                              ? '完成'
                              : t.status === 'error'
                                ? '失败'
                                : t.total > 0
                                  ? `${formatBytes(t.transferred)} / ${formatBytes(t.total)}`
                                  : '移动中'
                            : t.direction === 'copy' && t.total === 0
                              ? '复制中'
                              : t.total > 0
                                ? `${formatBytes(t.transferred)} / ${formatBytes(t.total)}`
                                : `${formatBytes(t.transferred)} / —`}
                    </span>
                    <span style={{ color: isPaused ? 'var(--amber)' : 'var(--text-3)', minWidth: 72, flexShrink: 0 }}>
                      {t.status === 'running'
                        ? t.direction === 'delete'
                          ? '· 删除中'
                          : t.direction === 'archive'
                            ? '· 归档中'
                            : t.direction === 'move'
                              ? '· 移动中'
                              : t.direction === 'copy'
                                ? '· 复制中'
                                : `· ${formatBytes(t.speed)}/s${eta ? ` · 剩 ${eta}` : ''}`
                        : t.status === 'paused'
                          ? '· 已暂停'
                          : t.status === 'queued'
                            ? '· 排队中'
                            : t.status === 'done'
                              ? '· 完成'
                              : t.status === 'error'
                                ? '· 失败'
                                : '· 已取消'}
                    </span>
                    {(t.status === 'running' || t.status === 'queued') &&
                      t.direction !== 'delete' &&
                      t.direction !== 'archive' &&
                      t.direction !== 'move' && (
                        <button
                          className="icon-btn"
                          tabIndex={-1}
                          aria-label="暂停该传输"
                          title="暂停"
                          onClick={() => void pauseOne(t)}
                          style={{ width: 24, height: 24, flexShrink: 0 }}
                        >
                          <PauseSvg />
                        </button>
                      )}
                    {t.status === 'running' && (
                      <button
                        className="icon-btn"
                        tabIndex={-1}
                        aria-label="取消该传输"
                        title="取消（已传部分保留为可续传的暂存文件）"
                        onClick={() => cancelRow(t)}
                        style={{ width: 24, height: 24, flexShrink: 0, fontSize: 'var(--fs-xl)', lineHeight: 1 }}
                      >
                        ×
                      </button>
                    )}
                    {isPaused && (
                      <button
                        className="icon-btn"
                        tabIndex={-1}
                        aria-label="恢复该传输"
                        title="恢复"
                        onClick={() => void resumeRow(t)}
                        style={{ width: 24, height: 24, flexShrink: 0 }}
                      >
                        <PlaySvg />
                      </button>
                    )}
                    {t.status === 'error' && t.message && (
                      <button
                        className="icon-btn"
                        tabIndex={-1}
                        aria-label="复制错误"
                        title="复制错误"
                        onClick={() => {
                          void api
                            .copyToClipboard(t.message as string)
                            .then(() => toast.success('已复制错误信息'))
                            .catch(() => {})
                        }}
                        style={{ width: 24, height: 24, flexShrink: 0 }}
                      >
                        <CopySvg />
                      </button>
                    )}
                    {t.status === 'error' && t.canResume && (
                      <button
                        className="btn sm"
                        tabIndex={-1}
                        onClick={async () => {
                          await resumeOne(t, update as never, upsert as never, remove)
                          toast.info('已开始续传', t.name)
                        }}
                      >
                        续传
                      </button>
                    )}
                    {t.status !== 'running' && (
                      <button
                        className="btn ghost sm"
                        tabIndex={-1}
                        // #59：paused/queued 条目先通知主进程取消（markCancelled+resumeTask
                        // 唤醒闸门、释放 SFTP 流），否则条目从 UI 消失后永久挂起；
                        // 已完成/失败项主进程本无任务，保持只删 store
                        onClick={() => cancelRow(t)}
                        style={{ flexShrink: 0 }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                  {t.direction === 'delete' && t.status === 'running' && t.message && (
                    <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', marginLeft: 26, marginTop: 2 }}>
                      正在删除: {basename(t.message)}
                    </div>
                  )}
                  <div
                    className={`progress-bar ${t.status === 'done' ? 'success' : ''} ${t.direction === 'delete' ? 'danger' : ''}`}
                    style={{ marginTop: 4 }}
                  >
                    <div
                      style={{
                        width: indeterminate ? '40%' : `${pct}%`,
                        opacity: indeterminate || isPaused ? 0.5 : 1,
                        animation: indeterminate ? 'indeterminate 1.2s ease-in-out infinite' : undefined
                      }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
