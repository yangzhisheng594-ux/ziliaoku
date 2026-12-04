import './Skeleton.css'

type SkeletonVariant = 'list' | 'grid' | 'text' | 'post'

/**
 * 骨架屏：只占位，不显示文字，读屏器忽略。
 * 延迟出现（120ms）由 CSS 控制，避免快接口闪一下，也不用 JS 计时。
 */
export function Skeleton({ variant = 'list', rows = 4 }: { variant?: SkeletonVariant; rows?: number }) {
  return (
    <div className={`skeleton skeleton-${variant}`} aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <i className="skeleton-row" key={index} />
      ))}
    </div>
  )
}
