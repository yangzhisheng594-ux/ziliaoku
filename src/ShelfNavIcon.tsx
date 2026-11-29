export function ShelfNavIcon({ kind }: { kind: 'book' | 'stack' | 'planet' | 'person' }) {
  return <svg className={`shelf-nav-icon nav-${kind}`} width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'book' && <><rect className="nav-fill" x="5" y="3.5" width="22" height="25" rx="6" /><path className="nav-detail" d="M5 22h7q3 0 4 2 1-2 4-2h7" /></>}
    {kind === 'stack' && <><path className="nav-fill" d="M27 5H9a4 4 0 0 0 0 8h18c-3-2-3-6 0-8Z" /><path className="nav-fill" d="M5 19h18a4 4 0 0 1 0 8H5c3-2 3-6 0-8Z" /></>}
    {kind === 'planet' && <><circle className="nav-fill" cx="16" cy="16" r="10.5" /><ellipse className="nav-detail" cx="16" cy="16" rx="16" ry="5" transform="rotate(-35 16 16)" /></>}
    {kind === 'person' && <path className="nav-fill" d="M16 3c-4 0-6 3-6 7 0 3 2 5 3 7 1 2-1 4-4 5-4 2-6 3-6 6h26c0-3-2-4-6-6-3-1-5-3-4-5 1-2 3-4 3-7 0-4-2-7-6-7Z" />}
  </svg>
}
