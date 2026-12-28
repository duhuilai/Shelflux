import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/stores/ui-store'
import { useServerStore, serverDisplayTitle } from '@/stores/server-store'
import { useTabStore, defaultKindForProtocol } from '@/stores/tab-store'
import { api } from '@/lib/ipc'
import type { CredentialFlags, Server } from '@/types'

interface CredentialState {
  id: string
  loading: boolean
  flags?: CredentialFlags
  error?: string
}

export function ServerPicker() {
  const { serverPickerOpen, setServerPickerOpen, openServerForm } = useAppStore()
  const { servers, groups } = useServerStore()
  const openTab = useTabStore((s) => s.openTab)
  const [q, setQ] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [credentialState, setCredentialState] = useState<CredentialState | null>(null)

  const filtered = useMemo(() => {
    const key = q.trim().toLowerCase()
    if (!key) return servers
    return servers.filter(
      (s) =>
        s.host.toLowerCase().includes(key) ||
        (s.username || '').toLowerCase().includes(key) ||
        (s.alias || '').toLowerCase().includes(key)
    )
  }, [q, servers])

  const selected = servers.find((s) => s.id === selectedId) || null

  useEffect(() => {
    if (!serverPickerOpen || !selectedId) {
      setCredentialState(null)
      return
    }
    let active = true
    setCredentialState({ id: selectedId, loading: true })
    api
      .credentialsFlags(selectedId)
      .then((flags) => {
        if (active) setCredentialState({ id: selectedId, loading: false, flags })
      })
      .catch((err: unknown) => {
        if (active) {
          setCredentialState({
            id: selectedId,
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      })
    return () => {
      active = false
    }
  }, [serverPickerOpen, selectedId])

  const open = (s: Server, kind?: 'shell' | 'sftp', forceNew = false) => {
    if (kind === 'shell') {
      const k = s.protocol === 'sftp' ? 'ssh' : s.protocol
      openTab(s, k, { forceNew })
    } else if (kind === 'sftp' || s.protocol === 'sftp') {
      openTab(s, 'sftp', { forceNew })
    } else {
      openTab(s, defaultKindForProtocol(s.protocol), { forceNew })
    }
    setServerPickerOpen(false)
  }

  if (!serverPickerOpen) return null

  const credential = credentialState?.id === selected?.id ? credentialState : null
  const authText = (() => {
    if (!selected) return '无'
    if (credential?.loading) return '读取中…'
    if (credential?.error) return '无法读取凭据状态'
    if (credential?.flags?.privateKey) return '私钥'
    if (credential?.flags?.password) return '密码'
    if (selected.authMode === 'key') return '私钥（尚未保存）'
    if (selected.authMode === 'password') return '密码（尚未保存）'
    return '无'
  })()

  const groupName = (id?: string | null) => groups.find((g) => g.id === id)?.name

  return (
    <div className="modal-overlay" onClick={() => setServerPickerOpen(false)}>
      <div className="modal" style={{ width: 680, height: 480 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">选择服务器</div>
        <div className="modal-body" style={{ display: 'flex', padding: 0, gap: 0, overflow: 'hidden' }}>
          <div
            style={{
              width: 280,
              borderRight: '1px solid var(--line)',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0
            }}
          >
            <div style={{ padding: 10 }}>
              <input
                autoFocus
                style={{ width: '100%' }}
                placeholder="搜索..."
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
              {filtered.length === 0 ? (
                <div style={{ padding: 16, color: 'var(--text-3)', textAlign: 'center' }}>未找到服务器</div>
              ) : (
                filtered.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => setSelectedId(s.id)}
                    onDoubleClick={() => open(s)}
                    style={{
                      padding: '8px 12px',
                      cursor: 'pointer',
                      borderLeft: selectedId === s.id ? '3px solid var(--accent)' : '3px solid transparent',
                      background: selectedId === s.id ? 'var(--accent-soft)' : undefined
                    }}
                  >
                    <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {serverDisplayTitle(s)}
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 3, fontSize: 'var(--fs-xs)' }}>
                      <span className={`badge ${s.protocol}`}>{s.protocol.toUpperCase()}</span>
                      <span style={{ color: 'var(--text-3)' }}>
                        {s.username}@{s.host}:{s.port || '默认'}
                      </span>
                      {s.groupId && (
                        <span style={{ color: 'var(--text-3)' }}>· {groupName(s.groupId)}</span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
            <div style={{ padding: 8, borderTop: '1px solid var(--line)', color: 'var(--text-3)', fontSize: 'var(--fs-xs)' }}>
              双击直接打开
            </div>
          </div>

          <div style={{ flex: 1, padding: 18, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            {!selected ? (
              <div className="empty-state">
                <div style={{ fontWeight: 600, color: 'var(--text)' }}>未选择服务器</div>
                <button
                  className="btn primary"
                  onClick={() => {
                    setServerPickerOpen(false)
                    openServerForm()
                  }}
                >
                  新建服务器
                </button>
              </div>
            ) : (
              <>
                <h2 style={{ fontSize: 'var(--fs-2xl)', marginBottom: 4 }}>{serverDisplayTitle(selected)}</h2>
                <div style={{ color: 'var(--text-2)', marginBottom: 16 }}>
                  {selected.username}@{selected.host}:{selected.port || '默认'}
                </div>
                <div
                  style={{
                    background: 'var(--bg)',
                    border: '1px solid var(--line)',
                    borderRadius: 8,
                    padding: 12,
                    display: 'grid',
                    gap: 8,
                    fontSize: 'var(--fs-md)'
                  }}
                >
                  <Row label="协议" value={selected.protocol.toUpperCase()} />
                  <Row label="主机" value={selected.host} />
                  <Row label="端口" value={selected.port ? String(selected.port) : '默认'} />
                  <Row label="用户名" value={selected.username} />
                  <Row label="认证" value={authText} />
                  {selected.defaultRemotePath && <Row label="远端路径" value={selected.defaultRemotePath} />}
                </div>
                {credential?.flags?.available === false && (
                  <div className="form-hint" style={{ marginTop: 10, color: 'var(--amber)' }}>
                    系统安全存储不可用，暂时无法读取或保存密码与私钥。
                  </div>
                )}
                {credential?.error && (
                  <div className="form-hint" style={{ marginTop: 10, color: 'var(--red)' }}>
                    凭据状态读取失败：{credential.error}
                  </div>
                )}
                <div style={{ flex: 1 }} />
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button className="btn" onClick={() => open(selected, 'shell')}>
                    Shell
                  </button>
                  {(selected.protocol === 'ssh' || selected.protocol === 'sftp') && (
                    <>
                      <button className="btn" onClick={() => open(selected, 'sftp', true)}>
                        新窗口 SFTP
                      </button>
                      <button className="btn primary" onClick={() => open(selected, 'sftp')}>
                        打开 SFTP
                      </button>
                    </>
                  )}
                  {selected.protocol !== 'sftp' && (
                    <button className="btn primary" onClick={() => open(selected)}>
                      打开 {selected.protocol.toUpperCase()}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <span style={{ width: 72, color: 'var(--text-2)' }}>{label}</span>
      <span style={{ wordBreak: 'break-all' }}>{value}</span>
    </div>
  )
}
