import { useEffect, useState } from 'react'
import { useDialogStore, formatPermissions, formatTime } from '@/stores/dialog-store'
import { formatBytes } from '@/lib/path'
import { api } from '@/lib/ipc'
import { toast } from '@/stores/toast-store'

export function DialogHost() {
  const {
    confirm,
    prompt,
    overwrite,
    properties,
    hostKeyQueue,
    closeConfirm,
    closePrompt,
    closeOverwrite,
    closeProperties,
    dismissHostKeyChallenge
  } = useDialogStore()
  const [promptValue, setPromptValue] = useState('')
  const [hostKeyBusy, setHostKeyBusy] = useState(false)
  const hostKey = hostKeyQueue[0] ?? null

  useEffect(() => {
    if (prompt) setPromptValue(prompt.defaultValue ?? '')
  }, [prompt])

  useEffect(() => {
    if (!hostKey) return
    const reject = () => {
      void api.knownHostsTrust(hostKey.id, false).catch(() => {})
      dismissHostKeyChallenge(hostKey.id)
    }
    const delay = Math.max(0, hostKey.expiresAt - Date.now())
    const timer = window.setTimeout(reject, delay)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      reject()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [hostKey, dismissHostKeyChallenge])

  const answerHostKey = async (trust: boolean) => {
    if (!hostKey || hostKeyBusy) return
    setHostKeyBusy(true)
    try {
      await api.knownHostsTrust(hostKey.id, trust)
      if (trust) toast.success('已信任主机密钥', `${hostKey.host}:${hostKey.port}`)
    } catch (err) {
      toast.error('主机密钥确认失败', err instanceof Error ? err.message : String(err))
    } finally {
      dismissHostKeyChallenge(hostKey.id)
      setHostKeyBusy(false)
    }
  }

  return (
    <>
      {confirm && (
        <div className="modal-overlay" onClick={() => closeConfirm(false)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">{confirm.title}</div>
            <div className="modal-body" style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>
              {confirm.message}
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn" onClick={() => closeConfirm(false)}>
                {confirm.cancelText || '取消'}
              </button>
              <button className={`btn ${confirm.danger ? 'danger' : 'primary'}`} onClick={() => closeConfirm(true)}>
                {confirm.confirmText || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {prompt && (
        <div className="modal-overlay" onClick={() => closePrompt(null)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">{prompt.title}</div>
            <div className="modal-body">
              {prompt.message && <p style={{ marginBottom: 10, color: 'var(--text-2)' }}>{prompt.message}</p>}
              <input
                autoFocus
                style={{ width: '100%' }}
                value={promptValue}
                placeholder={prompt.placeholder}
                onChange={(e) => setPromptValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') closePrompt(promptValue)
                  if (e.key === 'Escape') closePrompt(null)
                }}
              />
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn" onClick={() => closePrompt(null)}>
                {prompt.cancelText || '取消'}
              </button>
              <button className="btn primary" onClick={() => closePrompt(promptValue)}>
                {prompt.confirmText || '确定'}
              </button>
            </div>
          </div>
        </div>
      )}

      {overwrite && (
        <div className="modal-overlay" onClick={() => closeOverwrite('skip')}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">{overwrite.title}</div>
            <div className="modal-body">{overwrite.message}</div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn" onClick={() => closeOverwrite('skip')}>
                跳过
              </button>
              <button className="btn" onClick={() => closeOverwrite('rename')}>
                重命名
              </button>
              <button className="btn primary" autoFocus onClick={() => closeOverwrite('overwrite')}>
                覆盖
              </button>
            </div>
          </div>
        </div>
      )}

      {properties && (
        <div className="modal-overlay" onClick={closeProperties}>
          <div className="modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">属性</div>
            <div className="modal-body" style={{ userSelect: 'text' }}>
              <PropRow label="名称" value={properties.name} />
              <PropRow label="路径" value={properties.path} mono />
              <PropRow label="类型" value={properties.kind} />
              <PropRow label="大小" value={formatBytes(properties.size)} />
              <PropRow label="权限" value={formatPermissions(properties.permissions)} mono />
              <PropRow label="属主/组" value={`${properties.uid ?? '?'} / ${properties.gid ?? '?'}`} mono />
              <PropRow label="修改时间" value={formatTime(properties.modified)} />
              {properties.linkTarget && <PropRow label="链接目标" value={properties.linkTarget} mono />}
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button className="btn primary" onClick={closeProperties}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {hostKey && (
        <div className="modal-overlay" role="presentation">
          <div
            className="modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="host-key-title"
            style={{ width: 520, zIndex: 1100 }}
          >
            <div className="modal-header" id="host-key-title">
              确认未知主机密钥
            </div>
            <div className="modal-body" style={{ lineHeight: 1.65 }}>
              <p style={{ color: 'var(--text-2)', marginBottom: 12 }}>
                这是首次连接该地址，或服务器启用了一种新的密钥类型。请先向管理员核对下面的指纹，再决定是否信任。
              </p>
              <PropRow label="主机" value={`${hostKey.host}:${hostKey.port}`} mono />
              <PropRow label="类型" value={hostKey.keyType} mono />
              <PropRow label="指纹" value={hostKey.fingerprint} mono />
              <p style={{ color: 'var(--text-3)', fontSize: 'var(--fs-sm)', marginTop: 12 }}>
                确认后只会记录这一个主机密钥；以后指纹若变化，连接会被直接拒绝。{hostKeyQueue.length > 1 ? ` 后面还有 ${hostKeyQueue.length - 1} 个待确认主机。` : ''}
              </p>
            </div>
            <div className="modal-footer">
              <button className="btn" disabled={hostKeyBusy} onClick={() => void answerHostKey(false)}>
                拒绝连接
              </button>
              <div className="spacer" />
              <button className="btn primary" autoFocus disabled={hostKeyBusy} onClick={() => void answerHostKey(true)}>
                {hostKeyBusy ? '正在保存…' : '核对无误并信任'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function PropRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
      <div style={{ width: 80, color: 'var(--text-2)', flexShrink: 0 }}>{label}</div>
      <div style={{ flex: 1, wordBreak: 'break-all', fontFamily: mono ? 'var(--font-mono)' : undefined }}>{value}</div>
    </div>
  )
}
