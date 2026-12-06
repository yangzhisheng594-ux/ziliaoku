package com.ziliaoku.overlay

import android.content.Context
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.FrameLayout

/**
 * 浮窗根容器：旁路观察触摸事件，用于识别轻点与拖动/缩放。
 *
 * 参考 EyeOpener-Translator (Apache-2.0, github.com/zt-Fang/EyeOpener-Translator)
 * 的 OverlayRootLayout：子 view（按钮/文本）会消费事件，根容器在 dispatch 里
 * 先观察完整手势，再决定是否拦截，保证「按钮可点」与「整窗可拖」互不抢事件。
 */
class OverlayRootLayout
    @JvmOverloads
    constructor(
        context: Context,
        attrs: AttributeSet? = null,
    ) : FrameLayout(context, attrs) {

        /** 轻点回调，参数为浮窗内坐标。 */
        var onTapListener: ((x: Float, y: Float) -> Unit)? = null

        /** 每个触摸事件的观察者（event.x/y 为浮窗内坐标）。 */
        var touchObserver: ((MotionEvent) -> Unit)? = null

        /** 是否已进入拖拽/缩放：为 true 时拦截后续事件，手势不被子 view 抢走。 */
        var shouldIntercept: (() -> Boolean)? = null

        private var downX = 0f
        private var downY = 0f
        private var downAtMs = 0L
        private val touchSlopPx = ViewConfiguration.get(context).scaledTouchSlop

        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = ev.x
                    downY = ev.y
                    downAtMs = ev.eventTime
                }
                MotionEvent.ACTION_UP -> {
                    val dx = ev.x - downX
                    val dy = ev.y - downY
                    val isTap =
                        dx * dx + dy * dy <= touchSlopPx * touchSlopPx &&
                            ev.eventTime - downAtMs <= TAP_TIMEOUT_MS
                    if (isTap) onTapListener?.invoke(downX, downY)
                }
            }
            // 观察在 super 之前：即使子 view 随后消费事件，也能看到完整手势
            touchObserver?.invoke(ev)
            return super.dispatchTouchEvent(ev)
        }

        override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
            if (ev.actionMasked == MotionEvent.ACTION_DOWN) return false
            return shouldIntercept?.invoke() == true
        }

        /** 浮窗自己吃掉窗口内触摸，保证拖拽能收到 MOVE/UP。 */
        override fun onTouchEvent(ev: MotionEvent): Boolean = true

        private companion object {
            const val TAP_TIMEOUT_MS = 300L
        }
    }
