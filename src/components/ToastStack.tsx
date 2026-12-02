import { useToastStore } from '@/stores/toast-store'

export function ToastStack() {
  const items = useToastStore((s) => s.items)
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.level}`}>
          <div className="toast-title">{t.title}</div>
          {t.detail && <div className="toast-detail">{t.detail}</div>}
        </div>
      ))}
    </div>
  )
}
