package com.ziliaoku.overlay

import android.content.Context

/**
 * 悬浮字幕模块的**唯一**对外出口。
 *
 * 主 App 只知道这 4 个成员，不知道里面怎么画、有几个 View、用什么颜色。
 * 想换掉整个实现（甚至换成别的开源方案），只要这个接口不变，App 一行都不用改。
 */
object OverlayBridge {

    /** 关窗等事件回传给宿主（宿主一般在这里 evaluateJavascript）。 */
    @Volatile
    var jsEvaluator: ((String) -> Unit)? = null
        set(value) {
            field = value
            SubtitleOverlayService.jsEvaluator = value
        }

    /** 有没有悬浮窗权限。 */
    fun canDraw(context: Context): Boolean = SubtitleOverlayService.canDraw(context)

    /**
     * 推一帧数据。json 形如：
     * {"show":true,"state":{"recording":true,"engineReady":true},"text":"...","done":false}
     */
    fun push(context: Context, json: String) = SubtitleOverlayService.push(context, json)

    /** 立刻收起悬浮窗（不改变前端开关状态，前端自己管）。 */
    fun hide(context: Context) = SubtitleOverlayService.hide(context)
}
