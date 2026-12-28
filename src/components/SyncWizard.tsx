import { useEffect, useMemo, useRef, useState } from 'react'
import { api, on } from '@/lib/ipc'
import { askConfirm } from '@/stores/dialog-store'
import { formatBytes } from '@/lib/path'
import { isLocalAbsolutePath, isRemotePosixAbsolutePath } from '@/lib/local-path'
import {
  changeSyncDirection,
  cmpDoneTransition,
  cmpFailedTransition,
  cmpPlanTransition,
  cmpScannedTransition,
  cmpStartTransition,
  type CmpTransition
} from '@/lib/sync-wizard-flow'
import { VirtualList } from '@/components/VirtualList'
import type {
  Server,
  SyncEvent,
  SyncOptions,
  SyncPreviewEntry,
  SyncRunItem
} from '@/types'
import './SyncWizard.css'

interface Props {
  open: boolean
  server: Server
  /** 面板当前路径预填（可改） */
  initialLocalDir: string
  initialRemoteDir: string
  onClose: () => void
}

type Step = 1 | 2 | 3
type RunPhase = 'idle' | 'running' | 'finished' | 'cancelled' | 'error'

const genTaskId = () => `sync-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/* ---------- 线性图标（14/12，currentColor 继承行色） ---------- */
const Svg = ({ d, size = 14 }: { d: string; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ flexShrink: 0 }}
  >
    <path d={d} />
  </svg>
)
const PlusSvg = () => <Svg d="M12 5v14M5 12h14" />
const MinusSvg = () => <Svg d="M5 12h14" />
const TildeSvg = () => <Svg d="M4 10c2 0 2 4 4 4s2-4 4-4 2 4 4 4 2-4 4-4" />
const EqualsSvg = () => <Svg d="M5 9h14M5 15h14" />
const CheckSvg = ({ size = 12 }: { size?: number }) => <Svg size={size} d="M4 12.5l5 5L20 6.5" />
const XSvg = ({ size = 12 }: { size?: number }) => <Svg size={size} d="M6 6l12 12M18 6L6 18" />
const WarnSvg = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
    <path d="M12 3l10 18H2z" />
    <path d="M12 10v5" />
    <path d="M12 18.2v.3" />
  </svg>
)
const SpinSvg = ({ size = 14 }: { size?: number }) => (
  <svg
    className="sync-spin"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M8 1.5a6.5 6.5 0 1 1-6.5 6.5" />
  </svg>
)
const SyncGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 11a8 8 0 0 0-14.9-3M4 13a8 8 0 0 0 14.9 3" />
    <path d="M4 4v4h4M20 20v-4h-4" />
  </svg>
)

const STEP_LABELS = ['方向与目录', '比较预览', '执行']

function StepIndicator({ step }: { step: Step }) {
  return (
    <div className="sync-steps" role="group" aria-label="同步步骤">
      {STEP_LABELS.map((label, i) => {
        const n = (i + 1) as Step
        const cls = n < step ? 'done' : n === step ? 'active' : ''
        return (
          <div key={label} className={`sync-step ${cls}`}>
            <span className="n" aria-hidden>{n < step ? <CheckSvg /> : i + 1}</span>
            <span>{label}</span>
            {n < 3 && <span className="sync-step-line" />}
          </div>
        )
      })}
    </div>
  )
}

export function SyncWizard({ open, server, initialLocalDir, initialRemoteDir, onClose }: Props) {
  const [step, setStep] = useState<Step>(1)
  const [direction, setDirection] = useState<SyncOptions['direction']>('localToRemote')
  const [localDir, setLocalDir] = useState(initialLocalDir)
  const [remoteDir, setRemoteDir] = useState(initialRemoteDir)
  const [deleteMode, setDeleteMode] = useState<SyncOptions['deleteMode']>('keep')

  // 比较
  const [cmpTask, setCmpTask] = useState<string | null>(null)
  const [cmpRunning, setCmpRunning] = useState(false)
  const [cmpScanned, setCmpScanned] = useState(0)
  const [cmpError, setCmpError] = useState<string | null>(null)
  const [entries, setEntries] = useState<SyncPreviewEntry[]>([])

  // 确认
  const [confirmDel, setConfirmDel] = useState(false)

  // 执行
  const [runTask, setRunTask] = useState<string | null>(null)
  const [runPhase, setRunPhase] = useState<RunPhase>('idle')
  const [runItems, setRunItems] = useState<SyncRunItem[]>([])
  // 执行清单为大列表：超过 400 项时只渲染最近部分 + 全部失败/进行中项（失败项仍可展开查看原因）
  const runRows = useMemo(() => {
    const MAX = 400
    if (runItems.length <= MAX) return runItems
    const important = runItems.filter((i) => i.status !== 'done' && i.status !== 'cancelled')
    const others = runItems.filter((i) => i.status === 'done' || i.status === 'cancelled')
    const keepOthers = others.slice(-Math.max(0, MAX - important.length))
    const keep = new Set([...important, ...keepOthers])
    return runItems.filter((i) => keep.has(i))
  }, [runItems])
  const [prog, setProg] = useState({ completed: 0, failed: 0, total: 0, speed: 0 })
  const [runError, setRunError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const entryByPath = useRef<Map<string, SyncPreviewEntry>>(new Map())

  /** 比较状态转移统一入口（纯状态机见 @/lib/sync-wizard-flow，#55） */
  const applyCmp = (t: CmpTransition) => {
    if (t.step !== null) setStep(t.step)
    setCmpRunning(t.running)
    setCmpScanned(t.scanned)
    setCmpError(t.error)
  }

  // 打开时重置（面板路径预填）
  useEffect(() => {
    if (!open) return
    setStep(1)
    setLocalDir(initialLocalDir)
    setRemoteDir(initialRemoteDir)
    setEntries([])
    setConfirmDel(false)
    setCmpRunning(false)
    setCmpError(null)
    setRunPhase('idle')
    setRunItems([])
    setRunError(null)
    setExpanded(new Set())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const opts: SyncOptions = useMemo(
    () => ({ direction, localDir, remoteDir, deleteMode }),
    [direction, localDir, remoteDir, deleteMode]
  )

  // Esc：比较/执行进行中不允许关闭（层级规则：进行中模态优先保护自身）
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cmpRunning && runPhase !== 'running') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, cmpRunning, runPhase, onClose])

  // 比较事件流
  useEffect(() => {
    if (!cmpTask) return
    const off = on(`folder-sync-${cmpTask}`, (...args: unknown[]) => {
      const ev = args[0] as SyncEvent
      if (ev.kind === 'scanning') {
        applyCmp(cmpScannedTransition(ev.scanned))
      } else if (ev.kind === 'plan') {
        entryByPath.current = new Map(ev.entries.map((e) => [e.path, e]))
        setEntries(ev.entries)
        setConfirmDel(false)
        applyCmp(cmpPlanTransition())
        setCmpTask(null)
      } else if (ev.kind === 'done') {
        applyCmp(cmpDoneTransition(ev))
        setCmpTask(null)
      }
    })
    return off
  }, [cmpTask])

  // 执行事件流
  useEffect(() => {
    if (!runTask) return
    const off = on(`folder-sync-${runTask}`, (...args: unknown[]) => {
      const ev = args[0] as SyncEvent
      if (ev.kind === 'item') {
        setRunItems((prev) =>
          prev.map((it) => (it.path === ev.path ? { ...it, status: ev.status, error: ev.error } : it))
        )
      } else if (ev.kind === 'progress') {
        setProg({ completed: ev.completed, failed: ev.failed, total: ev.total, speed: ev.speed })
      } else if (ev.kind === 'done') {
        setRunPhase(ev.error ? 'error' : ev.cancelled ? 'cancelled' : 'finished')
        if (ev.error) setRunError(ev.error)
        setRunTask(null)
      }
    })
    return off
  }, [runTask])

  // 关闭时仍在执行 → 静默取消，避免主进程孤儿任务
  const phaseRef = useRef<RunPhase>('idle')
  phaseRef.current = runPhase
  const runTaskRef = useRef<string | null>(null)
  runTaskRef.current = runTask
  // 比较中卸载同理：cmpTask 非空 = 遍历未结束（plan/done 后都会置 null）
  const cmpTaskRef = useRef<string | null>(null)
  cmpTaskRef.current = cmpTask
  useEffect(() => {
    return () => {
      if (phaseRef.current === 'running' && runTaskRef.current) void api.syncCancel(runTaskRef.current)
      if (cmpTaskRef.current) void api.syncCancel(cmpTaskRef.current)
    }
  }, [])

  if (!open) return null

  const counts = {
    add: entries.filter((e) => e.action === 'add').length,
    upd: entries.filter((e) => e.action === 'update').length,
    del: entries.filter((e) => e.action === 'delete').length,
    skip: entries.filter((e) => e.action === 'skip').length
  }
  const actionable = entries.filter((e) => e.action === 'add' || e.action === 'update')
  const deletable = entries.filter((e) => e.action === 'delete')
  const dirError = cmpError
  const dirsValid = isLocalAbsolutePath(localDir) && isRemotePosixAbsolutePath(remoteDir)

  const startCompare = async () => {
    if (!dirsValid) return
    // #55：立即进 step2 扫描态（进度/已扫描/取消可达）
    applyCmp(cmpStartTransition())
    const taskId = genTaskId()
    setCmpTask(taskId)
    try {
      await api.syncCompareStart(server, opts, taskId)
    } catch (err) {
      applyCmp(cmpFailedTransition(err instanceof Error ? err.message : String(err)))
      setCmpTask(null)
    }
  }

  const cancelCompare = () => {
    if (cmpTask) void api.syncCancel(cmpTask)
  }

  const startRun = (list: SyncPreviewEntry[]) => {
    if (!list.length) return
    const fresh = new Map(list.map((e) => [e.path, e]))
    entryByPath.current = new Map([...entryByPath.current, ...fresh])
    setRunItems((prev) => {
      const byPath = new Map(prev.map((it) => [it.path, it]))
      for (const e of list) byPath.set(e.path, { ...e, status: 'pending' })
      // 首次执行按队列顺序；重试保持原行序
      return prev.length ? [...byPath.values()] : list.map((e) => ({ ...e, status: 'pending' as const }))
    })
    setProg({ completed: 0, failed: 0, total: list.length, speed: 0 })
    setRunError(null)
    setRunPhase('running')
    setStep(3)
    const taskId = genTaskId()
    setRunTask(taskId)
    void api.syncRunStart(server, opts, list, taskId, confirmDel).catch((err: unknown) => {
      setRunPhase('error')
      setRunTask(null)
      setRunError(err instanceof Error ? err.message : String(err))
    })
  }

  const runFromStep2 = () => {
    startRun([...actionable, ...(counts.del ? deletable : [])])
  }

  const retryOne = (path: string) => {
    const e = entryByPath.current.get(path)
    if (e) startRun([e])
  }

  const retryFailed = () => {
    const failedEntries = runItems
      .filter((it) => it.status === 'failed')
      .map((it) => entryByPath.current.get(it.path))
      .filter((e): e is SyncPreviewEntry => !!e)
    if (failedEntries.length) startRun(failedEntries)
  }

  const cancelRun = async () => {
    if (!runTask) return
    const ok = await askConfirm({
      title: '取消同步',
      message: '停止后已完成部分保留，未完成条目将终止。确定停止？',
      confirmText: '停止同步'
    })
    if (ok) void api.syncCancel(runTask)
  }

  const browseLocal = async () => {
    const dir = await api.selectDirectory()
    if (dir) setLocalDir(dir)
  }

  const switchDirection = (d: SyncOptions['direction']) => {
    if (d === direction) return
    const next = changeSyncDirection({ direction, localDir, remoteDir }, d)
    setDirection(next.direction)
    setLocalDir(next.localDir)
    setRemoteDir(next.remoteDir)
  }

  const pct = prog.total ? Math.min(100, Math.round(((prog.completed + prog.failed) / prog.total) * 100)) : 0
  const allOk = runPhase === 'finished' && prog.failed === 0
  const running = runPhase === 'running'

  return (
    <div
      className="modal-overlay"
      onClick={() => {
        if (!cmpRunning && !running) onClose()
      }}
    >
      <div className="modal sync-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="文件夹同步">
        <div className="modal-header">
          <span>文件夹同步</span>
          <StepIndicator step={step} />
        </div>

        {step === 1 && (
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
            <div className="sync-form-row">
              <span className="sync-form-label">方向</span>
              <div className="sync-seg" role="group" aria-label="同步方向">
                <button
                  className={`btn ${direction === 'localToRemote' ? 'primary' : 'ghost'}`}
                  aria-pressed={direction === 'localToRemote'}
                  onClick={() => switchDirection('localToRemote')}
                >
                  本地 → 远端
                </button>
                <button
                  className={`btn ${direction === 'remoteToLocal' ? 'primary' : 'ghost'}`}
                  aria-pressed={direction === 'remoteToLocal'}
                  onClick={() => switchDirection('remoteToLocal')}
                >
                  远端 → 本地
                </button>
              </div>
            </div>
            <div className="sync-form-row">
              <span className="sync-form-label">本地目录</span>
              <input
                className="sync-dir-input"
                value={localDir}
                onChange={(e) => setLocalDir(e.target.value)}
                placeholder="/Users/me/site"
                spellCheck={false}
              />
              <button className="btn sm outline" onClick={() => void browseLocal()}>
                浏览…
              </button>
            </div>
            <div className="sync-form-row">
              <span className="sync-form-label">远端目录</span>
              <input
                className="sync-dir-input"
                value={remoteDir}
                onChange={(e) => setRemoteDir(e.target.value)}
                placeholder="/var/www/site"
                spellCheck={false}
              />
            </div>
            <div className="sync-form-row" style={{ alignItems: 'flex-start' }}>
              <span className="sync-form-label" style={{ paddingTop: 6 }}>
                删除策略
              </span>
              <div className="sync-mirror-row" role="radiogroup" aria-label="删除策略">
                <label className="sync-mirror-opt">
                  <input type="radio" name="sync-del" checked={deleteMode === 'keep'} onChange={() => setDeleteMode('keep')} />
                  不删除目标多余文件
                </label>
                <label className={`sync-mirror-opt ${deleteMode === 'mirror' ? 'warnish' : ''}`}>
                  <input type="radio" name="sync-del" checked={deleteMode === 'mirror'} onChange={() => setDeleteMode('mirror')} />
                  {deleteMode === 'mirror' && (
                    <span className="sync-ic err">
                      <WarnSvg />
                    </span>
                  )}
                  <span className="txt">镜像删除目标多余文件（不可恢复）</span>
                </label>
              </div>
            </div>
            <div className="sync-hint">按修改时间 + 大小比较，只传输有变化的文件</div>
            {dirError && (
              <div className="sync-error">
                <span className="sync-ic err">
                  <WarnSvg />
                </span>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{dirError}</span>
                <button className="btn sm" onClick={startCompare}>
                  重试
                </button>
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
            {cmpRunning ? (
              <div className="sync-scan">
                <div className="sync-scan-track" role="progressbar" aria-label="正在比较" />
                <div className="sync-scan-text">
                  正在比较… 已扫描 <span className="num">{cmpScanned}</span> 个目录
                </div>
                <div>
                  <button className="btn sm ghost" onClick={cancelCompare}>
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="sync-chips" aria-label="比较统计">
                  <span className="sync-chip add">
                    <PlusSvg /> 新增 <span className="num">{counts.add}</span>
                  </span>
                  <span className="sync-chip upd">
                    <TildeSvg /> 更新 <span className="num">{counts.upd}</span>
                  </span>
                  <span className="sync-chip del">
                    <MinusSvg /> 删除 <span className="num">{counts.del}</span>
                  </span>
                  <span className="sync-chip skip">
                    <EqualsSvg /> 跳过 <span className="num">{counts.skip}</span>
                  </span>
                </div>
                {counts.del > 0 && (
                  <div className="sync-warn" role="alert">
                    <span className="w-ic">
                      <WarnSvg />
                    </span>
                    <div className="sync-warn-main">
                      <div className="sync-warn-text">
                        将删除{direction === 'localToRemote' ? '远端' : '本地'} {counts.del} 个文件，此操作不可恢复。
                      </div>
                      <label className="sync-warn-check">
                        <input type="checkbox" checked={confirmDel} onChange={(e) => setConfirmDel(e.target.checked)} />
                        我已核对删除清单
                      </label>
                    </div>
                  </div>
                )}
                {entries.length === 0 ? (
                  <div className="empty-state" style={{ flex: 1 }}>
                    <div>两侧已一致，无需同步</div>
                  </div>
                ) : (
                  <div className="sync-list">
                    <VirtualList
                      items={entries}
                      rowHeight={32}
                      renderRow={(e) => {
                        const cls =
                          e.action === 'add' ? 'add' : e.action === 'update' ? 'upd' : e.action === 'delete' ? 'del' : ''
                        return (
                          <div className={`srow ${cls}`} title={`${e.path}${e.reason ? ` · ${e.reason}` : ''}`}>
                            <span className="t-ic">
                              {e.action === 'add' ? <PlusSvg /> : e.action === 'update' ? <TildeSvg /> : e.action === 'delete' ? <MinusSvg /> : <EqualsSvg />}
                            </span>
                            <span className="path">{e.path}</span>
                            <span className="meta">
                              {e.size > 0 ? `${formatBytes(e.size)} · ` : ''}
                              {e.reason}
                            </span>
                          </div>
                        )
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
            <div className={`progress-bar ${allOk ? 'success' : ''}`} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${pct}%` }} />
            </div>
            <div className="sync-stats">
              <span>
                完成 {prog.completed}/{prog.total}
              </span>
              <span>·</span>
              <span>失败 {prog.failed}</span>
              <span>·</span>
              <span>速度 {running ? `${formatBytes(prog.speed)}/s` : '—'}</span>
            </div>
            {runError && (
              <div className="sync-error" role="alert">
                <span className="sync-ic err">
                  <WarnSvg />
                </span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  同步中断：{runError}。检查连接后可重试
                </span>
                <button className="btn sm" onClick={retryFailed} disabled={!runItems.some((it) => it.status === 'failed')}>
                  重试
                </button>
              </div>
            )}
            <div className="sync-run-list">
              {runRows.length < runItems.length && (
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', padding: '4px 2px' }}>
                  仅显示最近 {runRows.length}/{runItems.length} 项（失败与进行中全部显示）
                </div>
              )}
              {runRows.map((it) => {
                const isFail = it.status === 'failed'
                const isOpen = expanded.has(it.path)
                return (
                  <div key={it.path}>
                    <div
                      className={`sync-run-row ${isFail ? 'fail' : ''}`}
                      onClick={
                        isFail
                          ? () =>
                              setExpanded((prev) => {
                                const n = new Set(prev)
                                if (n.has(it.path)) n.delete(it.path)
                                else n.add(it.path)
                                return n
                              })
                          : undefined
                      }
                    >
                      <span className={`sync-ic ${it.status === 'done' ? 'ok' : it.status === 'failed' ? 'err' : it.status === 'running' ? 'run' : 'wait'}`}>
                        {it.status === 'done' ? <CheckSvg /> : it.status === 'failed' ? <XSvg /> : it.status === 'running' ? <SpinSvg /> : it.status === 'cancelled' ? <MinusSvg /> : <EqualsSvg />}
                      </span>
                      <span className="path">{it.path}</span>
                      <span className="st">
                        {it.status === 'pending'
                          ? '等待'
                          : it.status === 'running'
                            ? '传输中'
                            : it.status === 'done'
                              ? '完成'
                              : it.status === 'cancelled'
                                ? '已取消'
                                : '失败'}
                      </span>
                      {isFail && (
                        <button
                          className="btn sm ghost"
                          onClick={(e) => {
                            e.stopPropagation()
                            retryOne(it.path)
                          }}
                        >
                          重试
                        </button>
                      )}
                    </div>
                    {isFail && isOpen && (
                      <div className="sync-run-err">
                        <span className="msg" title={it.error}>
                          {it.error || '未知错误'}
                        </span>
                        <button className="btn sm" onClick={() => retryOne(it.path)}>
                          重试
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div className="modal-footer">
          {step === 1 && (
            <>
              <button className="btn ghost" onClick={onClose}>
                取消
              </button>
              <div className="spacer" />
              <button
                className="btn primary"
                disabled={!dirsValid || cmpRunning}
                title={dirsValid ? undefined : '请先填写两侧目录'}
                onClick={() => void startCompare()}
              >
                比较预览 →
              </button>
            </>
          )}
          {step === 2 && !cmpRunning && (
            <>
              <button className="btn ghost" onClick={() => setStep(1)}>
                ← 上一步
              </button>
              <div className="spacer" />
              {actionable.length === 0 && counts.del === 0 ? (
                <button className="btn primary" onClick={onClose}>
                  完成
                </button>
              ) : (
                <button
                  className={`btn ${counts.del > 0 ? 'danger' : 'primary'}`}
                  disabled={(counts.del > 0 && !confirmDel) || (actionable.length === 0 && counts.del === 0)}
                  title={counts.del > 0 && !confirmDel ? '请先勾选「我已核对删除清单」' : undefined}
                  onClick={runFromStep2}
                >
                  {`开始同步${counts.del > 0 ? `（含 ${counts.del} 项删除）` : ''}`}
                </button>
              )}
            </>
          )}
          {step === 3 && (
            <>
              {running ? (
                <>
                  <div className="spacer" />
                  <button className="btn ghost" onClick={() => void cancelRun()}>
                    取消同步
                  </button>
                </>
              ) : (
                <>
                  <button className="btn ghost" onClick={() => setStep(2)}>
                    ← 查看清单
                  </button>
                  <div className="spacer" />
                  {runItems.some((it) => it.status === 'failed') && (
                    <button className="btn" onClick={retryFailed}>
                      重试失败项
                    </button>
                  )}
                  <button className="btn primary" onClick={onClose}>
                    关闭
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
