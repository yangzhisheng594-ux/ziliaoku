/**
 * 书架 / 资料库 / 真题 一行纯文字。
 * 只负责发 zlk-goto 事件，页面切换交给 App 里的监听，避免一路传 setPage。
 */
const ITEMS = [
  ['home', '书架'],
  ['documents', '资料库'],
  ['quiz', '真题'],
] as const

export function ShelfTabs({ current }: { current: 'home' | 'documents' | 'quiz' }) {
  return <div className="shelf-tabs" role="tablist" aria-label="资料分区">
    {ITEMS.map(([id, label]) =>
      <button key={id} role="tab" aria-selected={current === id} className={current === id ? 'active' : ''} onClick={() => window.dispatchEvent(new CustomEvent('zlk-goto', { detail: id }))}>{label}</button>)}
  </div>
}
