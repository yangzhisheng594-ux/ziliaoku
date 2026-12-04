import './Loading.css'

type LoadingSize = 'sm' | 'md' | 'lg'
type LoadingVariant = 'ring' | 'dots' | 'book'

/**
 * 统一加载指示器（纯 CSS，零依赖，颜色跟随 currentColor）。
 * ring：双环错相缩放旋转，像呼吸，不是硬转圈 —— 取自 ldrs 的 ring。
 * dots：三点波浪，用在按钮内和文字旁。
 * book：书页翻动，只用在大文件打开（PDF / 幻灯片）。
 */
export function Loading({
  size = 'md',
  variant = 'ring',
  label,
}: {
  size?: LoadingSize
  variant?: LoadingVariant
  label?: string
}) {
  return (
    <span
      className={`loading loading-${variant} loading-${size}`}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {variant === 'dots' && (
        <>
          <i />
          <i />
          <i />
        </>
      )}
      {variant === 'book' && (
        <>
          <i />
          <i />
        </>
      )}
    </span>
  )
}
