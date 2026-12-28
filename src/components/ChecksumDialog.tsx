import { useEffect, useState } from 'react'
import { api } from '@/lib/ipc'

export interface ChecksumTarget {
  side: 'local' | 'remote'
  name: string
  path: string
}

interface Props {
  open: boolean
  server: unknown
  /** 主目标 */
  target: ChecksumTarget | null
  /** 对照文件（对面面板同名文件），可选 */
  counterpart: ChecksumTarget | null
  onClose: () => void
}

type Algo = 'md5' | 'sha256'

interface Row {
  algo: Algo
  label: string
  main?: string
  other?: string
  error?: string
  otherError?: string
}

function hashOne(t: ChecksumTarget, server: unknown, algo: Algo): Promise<string> {
  return t.side === 'local' ? api.checksumLocal(t.path, algo) : api.checksumRemote(server, t.path, algo)
}

export function ChecksumDialog({ open, server, target, counterpart, onClose }: Props) {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(false)
  const [expected, setExpected] = useState('')

  useEffect(() => {
    if (!open || !target) return
    let cancelled = false
    setLoading(true)
    setExpected('')
    const algos: { algo: Algo; label: string }[] = [
      { algo: 'md5', label: 'MD5' },
      { algo: 'sha256', label: 'SHA-256' }
    ]
    void (async () => {
      const out: Row[] = []
      for (const a of algos) {
        const r: Row = { algo: a.algo, label: a.label }
        try {
          r.main = await hashOne(target, server, a.algo)
        } catch (err) {
          r.error = err instanceof Error ? err.message : String(err)
        }
        if (counterpart) {
          try {
            r.other = await hashOne(counterpart, server, a.algo)
          } catch (err) {
            r.otherError = err instanceof Error ? err.message : String(err)
          }
        }
        out.push(r)
        if (!cancelled) setRows([...out])
      }
      if (!cancelled) setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [open, target, counterpart, server])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || !target) return null

  const exp = expected.trim().toLowerCase()
  const expLen = exp.length === 32 ? 'md5' : exp.length === 64 ? 'sha256' : null

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">校验和 · {target.name}</div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={target.path}>
            {target.side === 'local' ? '本地' : '远端'}：{target.path}
          </div>
          {counterpart && (
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={counterpart.path}>
              对照（{counterpart.side === 'local' ? '本地' : '远端'}）：{counterpart.path}
            </div>
          )}

          {loading && !rows.length && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>
              <span className="status-dot running" />
              计算中…
            </div>
          )}

          {rows.map((r) => {
            const match = r.main && r.other ? r.main === r.other : null
            const expMatch = expLen === r.algo && r.main ? r.main.toLowerCase() === exp : null
            return (
              <div key={r.algo} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)' }}>{r.label}</div>
                {r.error ? (
                  <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--danger-text)' }}>{r.error}</div>
                ) : (
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 'var(--fs-sm)',
                      padding: '6px 8px',
                      background: 'var(--surface-2)',
                      border: '1px solid var(--line)',
                      borderRadius: 6,
                      wordBreak: 'break-all'
                    }}
                  >
                    {r.main}
                  </div>
                )}
                {counterpart && !r.error && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-sm)' }}>
                    {r.other ? (
                      <>
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-3)', wordBreak: 'break-all' }}>{r.other}</span>
                        <span className={`badge ${match ? 'dynamic' : ''}`} style={match ? undefined : { background: 'var(--coral-soft)', color: 'var(--danger-text)', flexShrink: 0 }}>
                          {match ? '校验一致' : '不一致：文件可能已损坏或被修改'}
                        </span>
                      </>
                    ) : (
                      <span style={{ color: 'var(--danger-text)' }}>{r.otherError || '对照文件读取失败'}</span>
                    )}
                  </div>
                )}
                {expLen === r.algo && (
                  <div
                    className="badge"
                    style={{
                      alignSelf: 'flex-start',
                      background: expMatch ? 'var(--mint-soft)' : 'var(--coral-soft)',
                      color: expMatch ? 'var(--mint)' : 'var(--danger-text)'
                    }}
                  >
                    {expMatch ? '与期望值一致' : '与期望值不一致'}
                  </div>
                )}
              </div>
            )
          })}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-2)', flexShrink: 0 }}>期望值</span>
            <input
              style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)' }}
              placeholder="粘贴 32/64 位十六进制摘要进行比对"
              value={expected}
              onChange={(e) => setExpected(e.target.value)}
            />
          </div>
        </div>
        <div className="modal-footer">
          <div className="spacer" />
          <button
            className="btn"
            onClick={() => {
              const first = rows.find((r) => r.main)
              if (first?.main) void api.copyToClipboard(first.main)
            }}
            disabled={!rows.some((r) => r.main)}
          >
            复制 MD5/SHA
          </button>
          <button className="btn primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
