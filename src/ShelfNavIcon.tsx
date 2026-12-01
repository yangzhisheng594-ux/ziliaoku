export function ShelfNavIcon({ kind }: { kind: 'book' | 'stack' | 'planet' | 'person' }) {
  return <svg className={`shelf-nav-icon nav-${kind}`} width="24" height="24" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'book' && <><path className="nav-detail" d="M16 8.2c-2.8-1.9-5.7-2.4-8.6-2.4V24c2.9 0 5.8.5 8.6 2.4 2.8-1.9 5.7-2.4 8.6-2.4V5.8c-2.9 0-5.8.5-8.6 2.4Z" /><path d="M16 8.2v18" /></>}
    {kind === 'stack' && <><path className="nav-detail" d="M16 5 28 11.4 16 17.8 4 11.4Z" /><path d="M4 16.6 16 23l12-6.4" /><path d="M4 21.6 16 28l12-6.4" /></>}
    {kind === 'planet' && <><circle className="nav-fill" cx="16" cy="16" r="10.5" /><ellipse className="nav-detail" cx="16" cy="16" rx="16" ry="5" transform="rotate(-35 16 16)" /></>}
    {kind === 'person' && <><circle cx="16" cy="10.5" r="5.2" /><path d="M6.2 27c.4-5.2 4.4-8.2 9.8-8.2s9.4 3 9.8 8.2" /></>}
  </svg>
}
