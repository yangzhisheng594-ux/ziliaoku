package com.ziliaoku.app

import android.content.Context
import com.ziliaoku.overlay.OverlayBridge

/**
 * 兼容门面。
 *
 * 悬浮字幕的实现在独立模块 :zlk-overlay（com.ziliaoku.overlay.*），
 * 这里只是把 App 内既有调用点（MainActivity 的 ZlkSubtitle 桥）原样转过去，
 * 保证业务层永远看不到浮窗内部实现。整个模块删掉也不会影响 App 编译之外的其他功能。
 */
object SubtitleOverlayService {

    fun canDraw(context: Context): Boolean = OverlayBridge.canDraw(context)

    fun push(context: Context, json: String) = OverlayBridge.push(context, json)

    fun hide(context: Context) = OverlayBridge.hide(context)

    var jsEvaluator: ((String) -> Unit)?
        get() = OverlayBridge.jsEvaluator
        set(value) { OverlayBridge.jsEvaluator = value }
}
