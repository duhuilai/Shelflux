import { useState } from 'react'
import { toast } from '@/stores/toast-store'
import type { ForwardKind, ServerTunnel } from '@/types'

const KIND_LABEL: Record<ForwardKind, string> = { local: '本地', remote: '远程', dynamic: '动态' }

export function tunnelDesc(t: ServerTunnel): string {
  if (t.kind === 'dynamic') return `SOCKS5 ${t.bindAddr}:${t.bindPort}`
  return `${t.bindAddr}:${t.bindPort} → ${t.destHost}:${t.destPort}`
}

/**
 * Compact editor for a list of server-bound SSH tunnels.
 * Used inside the server form (Xshell-style "tunnels belong to the connection").
 */
export function TunnelEditor({
  value,
  onChange,
  compact = false
}: {
  value: ServerTunnel[]
  onChange: (next: ServerTunnel[]) => void
  compact?: boolean
}) {
  const [draft, setDraft] = useState<ServerTunnel | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)

  const blank = (): ServerTunnel => ({
    id: crypto.randomUUID(),
    name: '',
    kind: 'local',
    bindAddr: '127.0.0.1',
    bindPort: 18080,
    destHost: '127.0.0.1',
    destPort: 80,
    mode: 'session'
  })

  const validate = (d: ServerTunnel): string | null => {
    const minBind = d.kind === 'remote' ? 0 : 1
    if (!Number.isInteger(d.bindPort) || d.bindPort < minBind || d.bindPort > 65535)
      return d.kind === 'remote' ? '监听端口需在 0–65535（0 表示服务端分配）' : '监听端口需在 1–65535'
    if (!d.bindAddr.trim()) return '监听地址不能为空'
    if (d.kind !== 'dynamic') {
      if (!d.destHost.trim()) return '目标地址不能为空'
      if (!Number.isInteger(d.destPort) || d.destPort < 1 || d.destPort > 65535) return '目标端口需在 1–65535'
    }
    return null
  }

  const commit = () => {
    if (!draft) return
    const err = validate(draft)
    if (err) return err
    const cleaned: ServerTunnel = {
      ...draft,
      name: draft.name.trim() || KIND_LABEL[draft.kind] + '隧道',
      bindAddr: draft.bindAddr.trim(),
      destHost: draft.destHost.trim()
    }
    onChange(
      editingId ? value.map((t) => (t.id === editingId ? cleaned : t)) : [...value, cleaned]
    )
    setDraft(null)
    setEditingId(null)
    return null
  }

  return (
    <div className={`tunnel-editor-list ${compact ? 'compact' : ''}`}>
      {value.length === 0 && !draft && (
        <div className="tunnel-editor-empty">还没有隧道 — 打开此服务器的 Shell / SFTP 时会自动建立这里的隧道</div>
      )}
      {value.map((t) => (
        <div key={t.id} className="tunnel-editor-row">
          <span className={`badge ${t.kind}`}>{KIND_LABEL[t.kind]}</span>
          <div className="tunnel-editor-row-main">
            <strong>{t.name}</strong>
            <code>{tunnelDesc(t)}</code>
          </div>
          <span className="tunnel-mode-tag">{t.mode === 'manual' ? '手动' : '随连接'}</span>
          <button
            className="btn sm ghost"
            onClick={() => {
              setDraft({ ...t })
              setEditingId(t.id)
            }}
          >
            编辑
          </button>
          <button className="btn sm ghost danger-text" onClick={() => onChange(value.filter((x) => x.id !== t.id))}>
            删除
          </button>
        </div>
      ))}

      {draft ? (
        <div className="tunnel-editor-draft">
          <div className="seg-grid-4" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            {(
              [
                ['local', '本地转发'],
                ['remote', '远程转发'],
                ['dynamic', '动态转发']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn sm ${draft.kind === k ? 'primary' : 'outline'}`}
                onClick={() => setDraft({ ...draft, kind: k as ForwardKind })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="tunnel-form-grid">
            <input
              value={draft.name}
              placeholder="名称（可选）"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <input
              type="number"
              title="监听端口"
              value={draft.bindPort}
              min={draft.kind === 'remote' ? 0 : 1}
              max={65535}
              onChange={(e) => setDraft({ ...draft, bindPort: Number(e.target.value) })}
            />
          </div>
          <div className="tunnel-form-grid">
            <input
              value={draft.bindAddr}
              placeholder={draft.kind === 'remote' ? '远端监听地址 127.0.0.1' : '本机监听地址 127.0.0.1'}
              onChange={(e) => setDraft({ ...draft, bindAddr: e.target.value })}
            />
            {draft.kind !== 'dynamic' ? (
              <input
                type="number"
                title="目标端口"
                value={draft.destPort}
                min={1}
                max={65535}
                onChange={(e) => setDraft({ ...draft, destPort: Number(e.target.value) })}
              />
            ) : (
              <div />
            )}
          </div>
          {draft.kind !== 'dynamic' && (
            <input
              value={draft.destHost}
              placeholder={draft.kind === 'remote' ? '回连目标 127.0.0.1（本应用所在机器）' : '远端目标地址 127.0.0.1'}
              onChange={(e) => setDraft({ ...draft, destHost: e.target.value })}
            />
          )}
          <label className="tunnel-check">
            <input
              type="checkbox"
              checked={draft.mode !== 'manual'}
              onChange={(e) => setDraft({ ...draft, mode: e.target.checked ? 'session' : 'manual' })}
            />
            <span>跟随此服务器的连接自动启停（取消则仅可在隧道面板手动控制）</span>
          </label>
          <div className="tunnel-editor-draft-actions">
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setDraft(null)
                setEditingId(null)
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="btn sm primary"
              onClick={() => {
                const err = commit()
                if (err) toast.error('无法添加隧道', err)
              }}
            >
              {editingId ? '保存修改' : '添加隧道'}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn sm outline" onClick={() => setDraft(blank())}>
          ＋ 添加隧道
        </button>
      )}
    </div>
  )
}
