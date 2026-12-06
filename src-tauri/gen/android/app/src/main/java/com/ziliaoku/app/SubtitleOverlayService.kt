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
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 系统级悬浮字幕。
 *
 * 手势/关闭/缩放架构参考 EyeOpener-Translator (Apache-2.0)：
 * 根容器 [OverlayRootLayout] 旁路观察触摸，按钮用真实 click 监听（✕ 一定能关），
 * 拖动/缩放由观察者状态机驱动并在进入手势后拦截，互不抢事件。
 * 轻点窗体或⚙打开个性化设置（字号/透明度/字色），右下角热区缩放，整窗可拖。
 */
class SubtitleOverlayService : Service() {

    companion object {
        private const val CHANNEL_ID = "ziliaoku-subtitle"
        private const val NOTIFICATION_ID = 40731
        private const val PREF_TIP = "ziliaoku-subtitle-tip"
        private const val PREF_UI = "ziliaoku-overlay-ui"
        private const val EMPTY_IDLE = "打开「录课」并开启悬浮字幕后，这里会实时出现老师说的话"
        private const val MAX_ROWS = 5
        private const val EMPTY_LISTENING = "听着呢…"

        @Volatile private var instance: SubtitleOverlayService? = null
        @Volatile private var pending: String? = null
        // 用户主动✕/前端关闭后记下来：录音的周期推送不许把浮窗偷偷重建（否则✕像关不掉）
        @Volatile private var userClosed = false
        // 由 MainActivity 注入：把「用户关了浮窗」回传 WebView，让前端开关同步复位
        @Volatile var jsEvaluator: ((String) -> Unit)? = null

        fun canDraw(context: Context): Boolean = Settings.canDrawOverlays(context)

        fun push(context: Context, json: String) {
            val show = runCatching { JSONObject(json).optBoolean("show", false) }.getOrDefault(false)
            if (show) userClosed = false
            else if (userClosed) return
            val service = instance
            if (service != null) { service.render(json); return }
            pending = json
            runCatching {
                ContextCompat.startForegroundService(context, Intent(context, SubtitleOverlayService::class.java))
            }
        }

        fun hide(context: Context) {
            pending = null
            userClosed = true
            instance?.teardown()
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var windowManager: WindowManager
    private var root: OverlayRootLayout? = null
    private var card: LinearLayout? = null
    private var stateView: TextView? = null
    private var badgeView: TextView? = null
    private var subtitleScroll: android.widget.ScrollView? = null
    private var subtitleList: LinearLayout? = null
    private var settingsPanel: LinearLayout? = null
    private var fontSeek: SeekBar? = null
    private var fontValue: TextView? = null
    private var alphaSeek: SeekBar? = null
    private var params: WindowManager.LayoutParams? = null
    private var started = false

    // 个性化（持久化）
    private var bodySp = 20f
    private var bgAlpha = 0.84f
    private var fontColor = Color.WHITE
    private var baseWidth = 0

    private var recording = false
    private var engineReady = false
    private var lastText = ""

    // 多行字幕（视觉参考 EyeOpener-Translator, Apache-2.0）：最新一条固定最下沿最亮，历史向上变暗
    private class Line(var text: String, var done: Boolean)
    private class Row(val root: LinearLayout, val tv: TextView)
    private val lines = mutableListOf<Line>()
    private val rows = mutableListOf<Row>()
    private var lastBottom = ""
    private var sliding = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        loadUiPrefs()
        startForegroundSafely()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val first = pending
        if (first != null) render(first) else if (root == null) buildOverlay()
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
                val done = payload.optBoolean("done", false)
                if (text.isEmpty() && lines.isEmpty()) {
                    lines.add(Line(if (!recording) EMPTY_IDLE else EMPTY_LISTENING, true))
                } else if (text.isNotEmpty()) {
                    val tail = lines.lastOrNull()
                    if (tail == null || tail.done) lines.add(Line(text, done))
                    else { tail.text = text; tail.done = done }
                    while (lines.size > MAX_ROWS) lines.removeAt(0)
                }
                lastText = text
                refreshRows()
                (card?.background as? GradientDrawable)?.setColor(bgColor(if (done) 0.90f else 0.84f))
            }
        }
    }

    /** 视图复用：行数不变只改文本/颜色；新一条落位整列上滑（参考 EyeOpener）。 */
    private fun refreshRows() {
        val list = subtitleList ?: return
        if (rows.size != lines.size) {
            list.removeAllViews(); rows.clear()
            val density = resources.displayMetrics.density
            for (i in lines.indices) {
                val row = buildRow(density)
                row.root.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = if (i == 0) 0 else (8 * density).toInt() }
                list.addView(row.root); rows.add(row)
            }
        }
        for (i in lines.indices) {
            val row = rows[i]; val line = lines[i]
            val isLatest = i == lines.lastIndex
            if (row.tv.text.toString() != line.text) row.tv.text = line.text
            row.tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, if (line.text == EMPTY_IDLE || line.text == EMPTY_LISTENING) 14f else bodySp)
            val color = when {
                line.text == EMPTY_IDLE || line.text == EMPTY_LISTENING -> 0x66FFFFFF
                isLatest -> fontColor
                else -> 0x99FFFFFF.toInt()
            }
            if (row.tv.currentTextColor != color) row.tv.setTextColor(color)
        }
        val bottom = lines.lastOrNull()?.text ?: ""
        val isNewRow = bottom.isNotEmpty() && !bottom.startsWith(lastBottom) && lastBottom.isNotEmpty()
        lastBottom = bottom
        if (isNewRow) slideUp()
        scrollToBottom()
    }

    /** 一行＝蓝绿渐变侧边条＋文本（EyeOpener 同款）。 */
    private fun buildRow(density: Float): Row {
        val tv = TextView(this).apply {
            setLineSpacing((3 * density), 1.0f)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = (8 * density).toInt() }
        }
        val bar = View(this).apply {
            layoutParams = LinearLayout.LayoutParams((4 * density).toInt(), LinearLayout.LayoutParams.MATCH_PARENT)
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(Color.parseColor("#4DD0E1"), Color.parseColor("#81C784"))).apply { cornerRadius = 2 * density }
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(bar); addView(tv)
        }
        return Row(root, tv)
    }

    private fun slideUp() {
        val list = subtitleList ?: return
        list.post {
            if (sliding) return@post
            val shift = (rows.lastOrNull()?.root?.height ?: 0).takeIf { it > 0 }?.toFloat() ?: (24 * resources.displayMetrics.density)
            sliding = true
            list.translationY = shift
            list.animate().translationY(0f).setDuration(200).setInterpolator(DecelerateInterpolator()).withEndAction { sliding = false }.start()
        }
    }

    private fun scrollToBottom() {
        subtitleScroll?.post { subtitleScroll?.scrollTo(0, subtitleList?.height ?: 0) }
    }

    private fun updateStateText() {
        stateView?.text = when {
            !recording -> "未在录音"
            engineReady -> "正在识别"
            else -> "在录，引擎未就绪"
        }
    }

    /* ───────────── 个性化 ───────────── */

    private fun loadUiPrefs() {
        val p = getSharedPreferences(PREF_UI, MODE_PRIVATE)
        bodySp = p.getFloat("font", 20f)
        bgAlpha = p.getFloat("alpha", 0.84f)
        fontColor = p.getInt("color", Color.WHITE)
    }

    private fun saveUiPrefs() {
        getSharedPreferences(PREF_UI, MODE_PRIVATE).edit()
            .putFloat("font", bodySp).putFloat("alpha", bgAlpha).putInt("color", fontColor).apply()
    }

    private fun bgColor(mult: Float): Int {
        val a = ((0.4f + bgAlpha * 0.6f) * mult * 255).roundToInt().coerceIn(0, 255)
        return (a shl 24) or 0x141416
    }

    private fun applyPersonalization() {
        refreshRows()
        (card?.background as? GradientDrawable)?.setColor(bgColor(0.84f))
        badgeView?.text = bodySp.roundToInt().toString()
        fontValue?.text = bodySp.roundToInt().toString()
    }

    /* ───────────── 窗口 ───────────── */

    private fun buildOverlay() {
        if (root != null) return
        val density = resources.displayMetrics.density
        fun dp(v: Int) = (v * density).toInt()
        val screenWidth = resources.displayMetrics.widthPixels

        val container = OverlayRootLayout(this)

        val cardView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(8), dp(14), dp(8))
            background = GradientDrawable().apply {
                cornerRadius = dp(20).toFloat()
                setColor(bgColor(0.84f))
                setStroke(max(1, dp(1)), 0x1AFFFFFF)
            }
        }
        card = cardView

        // 顶部功能区：字号徽标 + 状态 + 设置/返回/取消（真实 click，✕ 必能关）
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val badge = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(0xFF9EC9FF.toInt())
            background = GradientDrawable().apply { cornerRadius = dp(8).toFloat(); setColor(0x331A73E8) }
            setPadding(dp(8), dp(3), dp(8), dp(3))
            text = bodySp.roundToInt().toString()
        }
        badgeView = badge
        val state = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(0x9EFFFFFF.toInt())
            maxLines = 1
            setPadding(dp(8), 0, 0, 0)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        stateView = state
        fun actionBtn(glyph: String, desc: String, onClick: () -> Unit): TextView =
            TextView(this).apply {
                text = glyph
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                setTextColor(0xB3FFFFFF.toInt())
                gravity = Gravity.CENTER
                minWidth = dp(40); minHeight = dp(36)
                contentDescription = desc
                setOnClickListener { onClick() }
            }
        val settingsBtn = actionBtn("⚙", "字幕设置") { toggleSettings() }
        val backBtn = actionBtn("←", "返回应用") { goApp() }
        val cancelBtn = actionBtn("✕", "关闭悬浮字幕") { teardown() }
        topRow.addView(badge)
        topRow.addView(state)
        topRow.addView(settingsBtn)
        topRow.addView(backBtn)
        topRow.addView(cancelBtn)

        // 多行字幕区（EyeOpener 同款）：滚动容器＋行列表，最新贴底
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        subtitleList = list
        val scroll = android.widget.ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            addView(list, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(150)).apply { topMargin = dp(6) }
        }
        subtitleScroll = scroll
        list.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom -> if (bottom - top != oldBottom - oldTop) scrollToBottom() }

        // 个性化设置面板（默认收起，⚙ 或轻点窗体展开）
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(0, dp(8), 0, dp(4))
        }
        settingsPanel = panel
        val fontRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val fontLabel = TextView(this).apply { text = "字号"; setTextColor(0x9EFFFFFF.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f) }
        val fSeek = SeekBar(this).apply {
            max = 20; progress = (bodySp - 12f).roundToInt().coerceIn(0, 20)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        fontSeek = fSeek
        val fVal = TextView(this).apply { text = bodySp.roundToInt().toString(); setTextColor(0xFF9EC9FF.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f); minWidth = dp(28); gravity = Gravity.END }
        fontValue = fVal
        fSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                bodySp = (12 + p).toFloat(); applyPersonalization(); saveUiPrefs()
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })
        fontRow.addView(fontLabel); fontRow.addView(fSeek); fontRow.addView(fVal)

        val alphaRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(6), 0, 0) }
        val alphaLabel = TextView(this).apply { text = "透明"; setTextColor(0x9EFFFFFF.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f) }
        val aSeek = SeekBar(this).apply {
            max = 60; progress = ((bgAlpha - 0.4f) * 100).roundToInt().coerceIn(0, 60)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        alphaSeek = aSeek
        aSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                bgAlpha = 0.4f + p / 100f; applyPersonalization(); saveUiPrefs()
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })
        alphaRow.addView(alphaLabel); alphaRow.addView(aSeek)

        val colorRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(8), 0, 0) }
        val colorLabel = TextView(this).apply { text = "字色"; setTextColor(0x9EFFFFFF.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f); setPadding(0, 0, dp(8), 0) }
        colorRow.addView(colorLabel)
        val swatches = intArrayOf(0xFF8B7FD8.toInt(), 0xFF1A73E8.toInt(), 0xFF2EB89A.toInt(), 0xFFFF8F00.toInt(), 0xFFE53935.toInt(), 0xFFFFFFFF.toInt())
        for (c in swatches) {
            val sw = View(this).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(c) }
                layoutParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(10) }
                setOnClickListener { fontColor = c; applyPersonalization(); saveUiPrefs() }
            }
            colorRow.addView(sw)
        }
        panel.addView(fontRow); panel.addView(alphaRow); panel.addView(colorRow)

        // 右下角缩放 affordance（实际热区由手势状态机判定）
        val resizeRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
        val resizeGlyph = TextView(this).apply {
            text = "⤢"; setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f); setTextColor(0x80FFFFFF.toInt())
            setPadding(dp(12), dp(2), dp(2), dp(2))
        }
        resizeRow.addView(resizeGlyph)

        cardView.addView(topRow)
        cardView.addView(scroll)
        cardView.addView(panel)
        cardView.addView(resizeRow)
        container.addView(cardView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        val defaultW = min((screenWidth * 0.9f).toInt(), dp(760))
        val layoutParams = WindowManager.LayoutParams(
            defaultW,
            WindowManager.LayoutParams.WRAP_CONTENT,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (screenWidth - defaultW) / 2
            y = dp(72)
        }
        baseWidth = defaultW

        setupGesture(container, layoutParams)
        container.onTapListener = { x, y -> onOverlayTap(x, y) }

        runCatching {
            windowManager.addView(container, layoutParams)
            root = container
            params = layoutParams
            applyPersonalization()
            maybeTip()
        }.onFailure { stopSelf() }
    }

    /** 拖动/缩放状态机：右下角 48dp 热区起手为缩放，其余为拖动；进入手势后拦截。 */
    private fun setupGesture(rootView: OverlayRootLayout, layoutParams: WindowManager.LayoutParams) {
        val density = resources.displayMetrics.density
        val resizeSize = (48 * density).toInt()
        val threshold = (8 * density).toInt()
        val screenWidth = resources.displayMetrics.widthPixels
        var startRawX = 0f; var startRawY = 0f
        var startX = 0; var startY = 0; var startW = 0
        var dragging = false; var resizing = false; var mayResize = false
        rootView.shouldIntercept = { dragging || resizing }
        rootView.touchObserver = { event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    startRawX = event.rawX; startRawY = event.rawY
                    startX = layoutParams.x; startY = layoutParams.y; startW = layoutParams.width
                    dragging = false; resizing = false
                    val w = rootView.width; val h = rootView.height
                    mayResize = w > 0 && h > 0 && event.x >= w - resizeSize && event.y >= h - resizeSize
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - startRawX; val dy = event.rawY - startRawY
                    if (!dragging && !resizing && dx * dx + dy * dy > threshold * threshold) {
                        if (mayResize) resizing = true else dragging = true
                    }
                    if (resizing) {
                        val newW = (startW + dx.toInt()).coerceIn((220 * density).toInt(), screenWidth)
                        layoutParams.width = newW
                        bodySp = (20f * newW / baseWidth).coerceIn(14f, 32f)
                        applyPersonalization()
                    } else if (dragging) {
                        layoutParams.x = startX + dx.toInt()
                        layoutParams.y = startY + dy.toInt()
                    }
                    if (dragging || resizing) {
                        clamp(layoutParams, rootView)
                        runCatching { windowManager.updateViewLayout(rootView, layoutParams) }
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (resizing) saveUiPrefs()
                    dragging = false; resizing = false; mayResize = false
                }
            }
        }
    }

    /** 轻点：落在顶部按钮/设置面板交给子 view；其余切换设置面板。 */
    private fun onOverlayTap(x: Float, y: Float) {
        val panel = settingsPanel ?: return
        val cardView = card ?: return
        // 顶部一行与设置面板区域内的轻点不切换（按钮/滑条自己处理）
        val topRow = cardView.getChildAt(0)
        if (y <= topRow.bottom) return
        if (panel.visibility == View.VISIBLE && y >= panel.top && y <= panel.bottom) return
        toggleSettings()
    }

    private fun toggleSettings() {
        val panel = settingsPanel ?: return
        panel.visibility = if (panel.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        params?.let { p -> root?.let { r -> clamp(p, r); runCatching { windowManager.updateViewLayout(r, p) } } }
    }

    private fun goApp() {
        runCatching {
            startActivity(Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            })
        }
    }

    private fun maybeTip() {
        val prefs = getSharedPreferences("ziliaoku", MODE_PRIVATE)
        if (prefs.getBoolean(PREF_TIP, false)) return
        prefs.edit().putBoolean(PREF_TIP, true).apply()
        android.widget.Toast.makeText(this, "拖动移动 · ✕关闭 · ⚙设置 · 右下角缩放", android.widget.Toast.LENGTH_SHORT).show()
    }

    private fun clamp(layout: WindowManager.LayoutParams, view: View) {
        val metric = resources.displayMetrics
        val width = if (view.width > 0) view.width else layout.width
        val height = if (view.height > 0) view.height else 0
        layout.x = max(0, min(layout.x, max(0, metric.widthPixels - width)))
        layout.y = max(0, layout.y)
        if (height > 0) layout.y = min(layout.y, max(0, metric.heightPixels - height))
    }

    private fun removeOverlay() {
        val view = root ?: return
        root = null
        runCatching { windowManager.removeView(view) }
    }

    private fun teardown() {
        userClosed = true
        removeOverlay()
        jsEvaluator?.invoke("window.__zlkSubtitleClosed && window.__zlkSubtitleClosed()")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
        else @Suppress("DEPRECATION") stopForeground(true)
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
        val pendingIntent = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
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
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }
    }
}