package com.ziliaoku.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 系统级悬浮字幕。
 *
 * 为什么必须是原生服务：WebView 里画得再漂亮也出不了自己的窗口，
 * 压不到雨课堂/微信/浏览器上面。只能走 WindowManager 加一个系统级窗口。
 *
 * 几个关键取舍：
 * - 用前台服务承载：安卓 8 以后后台进程会被掐，录音还在跑但字幕消失是最难解释的 bug。
 * - 窗口不抢焦点（NOT_FOCUSABLE）：老师正在放 PPT，任何一点焦点转移都会让放映退出全屏。
 * - 隐藏只移除 View，不 stopSelf：重新 addView 是毫秒级，重建服务要几百毫秒且会闪通知。
 * - 拖动/双击都自己算：系统级窗口拿不到正常的手势回调，得在 onTouch 里自己判阈值。
 */
class SubtitleOverlayService : Service() {

    companion object {
        private const val CHANNEL_ID = "ziliaoku-subtitle"
        private const val NOTIFICATION_ID = 40731
        private const val PREF_KEY = "ziliaoku-subtitle-tip"
        private const val EMPTY_IDLE = "打开「录课」并开启悬浮字幕后，这里会实时出现老师说的话"
        private const val EMPTY_LISTENING = "听着呢…"

        @Volatile
        private var instance: SubtitleOverlayService? = null

        @Volatile
        private var pending: String? = null

        fun canDraw(context: Context): Boolean = Settings.canDrawOverlays(context)

        /** 推一条字幕。服务没起来就先启动它，把第一条内容带过去。 */
        fun push(context: Context, json: String) {
            val service = instance
            if (service != null) {
                service.render(json)
                return
            }
            pending = json
            val intent = Intent(context, SubtitleOverlayService::class.java)
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun hide(context: Context) {
            pending = null
            instance?.teardown()
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var windowManager: WindowManager
    private var root: LinearLayout? = null
    private var stateView: TextView? = null
    private var textView: TextView? = null
    private var params: WindowManager.LayoutParams? = null
    private var started = false
    // 缩放：用户拖右下角手柄改窗口宽度，字号随宽度等比缩放
    private var bodySp = 20f
    private var baseWidth = 0

    private var downRawX = 0f
    private var downRawY = 0f
    private var startX = 0
    private var startY = 0
    private var dragging = false
    private var lastTapAt = 0L

    private var recording = false
    private var engineReady = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        startForegroundSafely()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val first = pending
        if (first != null) {
            render(first)
        } else if (root == null) {
            buildOverlay()
        }
        // 用户关掉就别再被系统拉起来：拉起来是个没内容的空壳，反而像 bug
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        instance = null
        removeOverlay()
        super.onDestroy()
    }

    /* ───────────── 渲染 ───────────── */

    private fun render(json: String) {
        handler.post {
            val payload = runCatching { JSONObject(json) }.getOrNull() ?: return@post
            if (root == null) buildOverlay()
            payload.optJSONObject("state")?.let { state ->
                recording = state.optBoolean("recording", false)
                engineReady = state.optBoolean("engineReady", false)
                updateStateText()
            }
            if (payload.has("text")) {
                val text = payload.optString("text", "")
                // 只显示最新一段：不再保留上一句灰字，避免用户看到「上一段内容」
                textView?.text = when {
                    text.isNotEmpty() -> text
                    !recording -> EMPTY_IDLE
                    else -> EMPTY_LISTENING
                }
                textView?.setTextSize(TypedValue.COMPLEX_UNIT_SP, if (text.isEmpty()) 14f else bodySp)
                textView?.setTextColor(if (text.isEmpty()) 0x66FFFFFF else Color.WHITE)
                val done = payload.optBoolean("done", false)
                (root?.background as? GradientDrawable)?.setColor(if (done) 0xBD141416.toInt() else 0xD6141416.toInt())
            }
        }
    }

    private fun updateStateText() {
        stateView?.text = when {
            !recording -> "未在录音"
            engineReady -> "正在识别"
            else -> "在录，引擎未就绪"
        }
    }

    /* ───────────── 窗口 ───────────── */

    private fun buildOverlay() {
        if (root != null) return
        val density = resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val padH = dp(16)
            val padV = dp(10)
            setPadding(padH, padV, padH, padV + dp(2))
            background = GradientDrawable().apply {
                cornerRadius = dp(20).toFloat()
                setColor(0xD6141416.toInt())
                setStroke(max(1, dp(1)), 0x1AFFFFFF)
            }
        }

        // 头部一行：左状态字 + 右关闭按钮（明确可点，不再只靠双击）
        val headRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val head = TextView(this).apply {
            text = "正在识别"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(0x9EFFFFFF.toInt())
            maxLines = 1
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        stateView = head
        val close = TextView(this).apply {
            text = "✕"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTextColor(0xB3FFFFFF.toInt())
            setPadding(dp(10), dp(2), dp(2), dp(2))
            contentDescription = "关闭悬浮字幕"
            setOnClickListener { teardown() }
        }
        headRow.addView(head)
        headRow.addView(close)

        val body = TextView(this).apply {
            text = EMPTY_IDLE
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTextColor(0x66FFFFFF)
            maxLines = 4
            ellipsize = android.text.TextUtils.TruncateAt.END
            setLineSpacing(dp(3).toFloat(), 1.0f)
        }
        textView = body

        // 右下角缩放手柄：拖动改窗口宽度，字号等比缩放
        val resizeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }
        val resize = TextView(this).apply {
            text = "⤢"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTextColor(0x80FFFFFF.toInt())
            setPadding(dp(12), dp(4), dp(2), dp(2))
            contentDescription = "拖动调整字幕大小"
        }
        resizeRow.addView(resize)

        card.addView(headRow)
        card.addView(body)
        card.addView(resizeRow)

        val screenWidth = resources.displayMetrics.widthPixels
        val layoutParams = WindowManager.LayoutParams(
            min((screenWidth * 0.9f).toInt(), dp(760)),
            WindowManager.LayoutParams.WRAP_CONTENT,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            },
            // 不抢焦点：PPT 全屏时焦点一动就会退出放映
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = ((screenWidth - min((screenWidth * 0.9f).toInt(), dp(760))) / 2)
            y = dp(72)
        }

        card.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    startX = layoutParams.x
                    startY = layoutParams.y
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downRawX
                    val dy = event.rawY - downRawY
                    if (!dragging && (abs(dx) > dp(8) || abs(dy) > dp(8))) dragging = true
                    if (dragging) {
                        layoutParams.x = startX + dx.toInt()
                        layoutParams.y = startY + dy.toInt()
                        clamp(layoutParams, card)
                        runCatching { windowManager.updateViewLayout(card, layoutParams) }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!dragging) {
                        val now = SystemClock.uptimeMillis()
                        // 双击关闭：比加个叉更省地方，也不会误触
                        if (now - lastTapAt < 320) {
                            lastTapAt = 0
                            teardown()
                        } else {
                            lastTapAt = now
                        }
                    }
                    true
                }
                else -> false
            }
        }

        baseWidth = layoutParams.width
        var resizeStartX = 0f
        var resizeStartW = 0
        resize.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    resizeStartX = event.rawX
                    resizeStartW = layoutParams.width
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dw = (event.rawX - resizeStartX).toInt()
                    val newW = max(dp(220), min(screenWidth, resizeStartW + dw))
                    layoutParams.width = newW
                    val ratio = newW.toFloat() / baseWidth
                    bodySp = max(14f, min(30f, 20f * ratio))
                    textView?.setTextSize(TypedValue.COMPLEX_UNIT_SP, bodySp)
                    clamp(layoutParams, card)
                    runCatching { windowManager.updateViewLayout(card, layoutParams) }
                    true
                }
                else -> false
            }
        }

        runCatching {
            windowManager.addView(card, layoutParams)
            root = card
            params = layoutParams
            maybeTip()
        }.onFailure {
            // 没授权时会 SecurityException：明确回到未开启，而不是留个假开关
            stopSelf()
        }
    }

    private fun maybeTip() {
        val prefs = getSharedPreferences("ziliaoku", MODE_PRIVATE)
        if (prefs.getBoolean(PREF_KEY, false)) return
        prefs.edit().putBoolean(PREF_KEY, true).apply()
        android.widget.Toast.makeText(this, "拖动移动 · 右上角✕关闭 · 右下角⤢缩放", android.widget.Toast.LENGTH_SHORT).show()
    }

    private fun clamp(layout: WindowManager.LayoutParams, view: View) {
        val metric = resources.displayMetrics
        val width = if (view.width > 0) view.width else layout.width
        val height = if (view.height > 0) view.height else 0
        layout.x = max(0, layout.x)
        layout.x = min(layout.x, max(0, metric.widthPixels - width))
        layout.y = max(0, layout.y)
        if (height > 0) layout.y = min(layout.y, max(0, metric.heightPixels - height))
    }

    private fun removeOverlay() {
        val view = root ?: return
        root = null
        runCatching { windowManager.removeView(view) }
    }

    private fun teardown() {
        removeOverlay()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    private fun startForegroundSafely() {
        if (started) return
        started = true
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "悬浮字幕", NotificationManager.IMPORTANCE_MIN).apply {
                description = "录音时在其他应用上层显示实时字幕"
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }
        val content = Intent(this, MainActivity::class.java)
        val pendingIntent = PendingIntent.getActivity(
            this, 0, content,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("悬浮字幕")
            .setContentText("录音继续，字幕显示在其他应用上层")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pendingIntent)
            .build()
        runCatching {
            // specialUse 是 API 34 才有的类型常量，低版本引用会 NoSuchFieldError，必须按版本分支
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }
    }
}
