package com.ziliaoku.overlay

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.RelativeLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 系统级悬浮字幕窗。
 *
 * 视觉与手势照 EyeOpener-Translator (Apache-2.0, github.com/zt-Fang/EyeOpener-Translator)
 * 的 FloatingSubtitleService 1:1 复刻：
 *  - 窗体：#A6000000 纯色 + 20dp 圆角，无描边，根 padding 8dp / 内层 12dp
 *  - 顶部：36×3dp 居中拖动条 + 右侧三组「22dp 图标 + 11sp 文字」（设置 / 返回 / 取消）
 *  - 字幕：每行 4dp 蓝绿渐变侧边条，最新贴底最亮，历史向上变暗，新行 200ms 上滑
 *  - 右下：48dp 热区起手＝缩放（宽高同改），其余＝拖动，8dp 阈值区分轻点
 *  - 轻点窗体（非按钮区）：切换顶部功能区与缩放弧显隐
 *
 * 与 App 的关系：本类只知道 OverlayBridge 传进来的 json 字符串，不引用 App 内任何类。
 */
class SubtitleOverlayService : Service() {

    companion object {
        private const val CHANNEL_ID = "ziliaoku-subtitle"
        private const val NOTIFICATION_ID = 40731
        private const val PREF_TIP = "ziliaoku-subtitle-tip"
        private const val PREF_UI = "ziliaoku-overlay-ui-v3"

        /** 最小窗口 140×150dp。高度下限必须能装下一条完整字幕（16sp×1.6×2 行 ≈ 51dp）
            ＋ 顶栏 44dp ＋ 内外 padding 40dp，否则滚到底也只能露半行。 */
        private const val MIN_WIDTH_DP = 140
        private const val MIN_HEIGHT_DP = 150
        private const val COMPACT_HEIGHT_DP = 112
        private const val RESIZE_TOUCH_DP = 48
        private const val LINE_ROW_GAP_DP = 10
        private const val DEFAULT_HEIGHT_RATIO = 0.20f
        private const val DEFAULT_WIDTH_RATIO = 0.90f
        /** 只留最近 3 条：窗口最多长到 3 条的高度，历史再往前就不占地方了。
            原来留 10 条靠 ScrollView 兜，真机上滚动到底部经常停不稳，后面的字反而看不到。 */
        private const val MAX_ROWS = 3
        /** 窗口最多长到 3 条的高度，再多也不长了 */
        private const val FIT_MAX_ROWS = 3
        private const val DEFAULT_FONT_SP = 16f
        /** 窗口默认高度：屏高 20%，但至少 220dp，否则放不下顶栏 + 两三条字幕 */
        private const val MIN_WINDOW_HEIGHT_DP = 220

        private const val EMPTY_IDLE = "打开「录课」并开启悬浮字幕后，这里会实时出现老师说的话"
        private const val EMPTY_LISTENING = "听着呢…"
        private const val EMPTY_NO_ENGINE = "在录，引擎未就绪"

        private const val COLOR_HISTORY = 0xB3FFFFFF.toInt()
        private const val COLOR_HINT = 0x66FFFFFF.toInt()
        private const val COLOR_ACCENT = 0xFF4DD0E1.toInt()

        /** 只留 4 个颜色，跟侧边条的蓝绿一个调子，不摆一堆。 */
        private val SWATCHES = intArrayOf(
            0xFFFFFFFF.toInt(), // 白
            0xFFFFE082.toInt(), // 暖黄
            0xFF4DD0E1.toInt(), // 青
            0xFF81C784.toInt()  // 绿
        )

        @Volatile private var instance: SubtitleOverlayService? = null
        /** 服务还没起来时暂存推送：必须按队列存，单值会被后一条覆盖、再被晚到的
            onStartCommand 补渲染到最后，顺序就乱了（AAA 跑到 DDD 后面）。 */
        private val pendingQueue = java.util.ArrayDeque<String>()

        /** onCreate 里 flushPending 跑完才置 true：此前推送一律进队列，保证顺序 */
        @Volatile private var ready = false
        /** 用户主动✕/前端关闭后记下来：录音的周期推送不许把浮窗偷偷重建 */
        @Volatile private var userClosed = false
        @Volatile var jsEvaluator: ((String) -> Unit)? = null

        fun canDraw(context: Context): Boolean = Settings.canDrawOverlays(context)

        fun push(context: Context, json: String) {
            val show = runCatching { JSONObject(json).optBoolean("show", false) }.getOrDefault(false)
            if (show) userClosed = false
            else if (userClosed) return
            val service = instance
            if (service != null && ready) { service.render(json); return }
            synchronized(pendingQueue) { pendingQueue.addLast(json) }
            val live = instance
            if (live != null) { live.flushPending(); return }
            runCatching {
                ContextCompat.startForegroundService(context, Intent(context, SubtitleOverlayService::class.java))
            }
        }

        fun hide(context: Context) {
            synchronized(pendingQueue) { pendingQueue.clear() }
            userClosed = true
            instance?.teardown()
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var windowManager: WindowManager

    private var root: OverlayRootLayout? = null
    private var card: LinearLayout? = null
    private var topArea: RelativeLayout? = null
    private var resizeHandle: View? = null
    private var subtitleScroll: android.widget.ScrollView? = null
    private var subtitleList: LinearLayout? = null
    private var settingsPanel: LinearLayout? = null
    private var settingsScroll: android.widget.ScrollView? = null
    private var onTranslateChanged: (() -> Unit)? = null
    // 只有这三个按钮算「控件区」，顶部其余空白一律算拖动区
    private var btnSettings: View? = null
    private var btnBack: View? = null
    private var btnCancel: View? = null
    private var fontSeek: SeekBar? = null
    private var fontValue: TextView? = null
    private var params: WindowManager.LayoutParams? = null
    private var started = false

    // 个性化（持久化）
    private var bodySp = DEFAULT_FONT_SP
    private var bgAlpha = 0.92f
    /** 用户手动拖过右下角后就不再自动贴合内容高度 */
    private var userSized = false
    private var fontColor = Color.WHITE
    private var swatchViews = mutableListOf<View>()

    private var recording = false
    private var engineReady = false

    private class Line(var text: String, var done: Boolean, var translated: String? = null)
    private class Row(val root: LinearLayout, val tv: TextView, val tvTrans: TextView, val bar: View)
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
        // 立刻消费启动期攒下的推送：等到 onStartCommand 才消费的话，
        // 这段窗口期里后续推送会直接 render 插到队头，第一条反而最后补渲染（顺序颠倒）
        flushPending()
    }

    /** 把启动期暂存的推送按原顺序补渲染。 */
    private fun flushPending() {
        val queued = synchronized(pendingQueue) {
            val list = pendingQueue.toList()
            pendingQueue.clear()
            list
        }
        queued.forEach { render(it) }
        if (queued.isEmpty() && root == null) buildOverlay()
        ready = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // 兜底：onCreate 之后才到的推送也按原顺序补渲染
        flushPending()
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
                refreshRows()
            }
            if (payload.has("text")) {
                val text = payload.optString("text", "")
                val done = payload.optBoolean("done", false)
                if (text.isEmpty() && lines.isEmpty()) {
                    lines.add(Line(emptyHint(), true))
                } else if (text.isNotEmpty()) {
                    val tail = lines.lastOrNull()
                    if (tail == null || tail.done) lines.add(Line(text, done))
                    else { tail.text = text; tail.done = done }
                    while (lines.size > MAX_ROWS) lines.removeAt(0)
                }
                refreshRows()
                // 定稿一句就翻一句；半句跳字不翻，省流量也不让译文跟原文打架
                val cfg = TranslatePrefs.read(this)
                if (cfg.usable) {
                    val last = lines.lastOrNull()
                    if (last != null && last.done && last.text.isNotBlank() && last.translated == null) maybeTranslate(cfg, last)
                }
            }
        }
    }

    /** 翻过的句子记下来，避免同一句反复请求。译文直接挂在那一行上，不新开一行。 */
    private val translated = HashSet<String>()

    private fun maybeTranslate(cfg: TranslatePrefs.Config, line: Line) {
        val src = line.text
        if (!translated.add(src)) return
        Thread {
            val out = TranslateClient.translate(cfg, src)
            handler.post {
                if (out.isNullOrBlank() || root == null) return@post
                line.translated = out
                refreshRows()
            }
        }.apply { isDaemon = true }.start()
    }

    private fun emptyHint(): String = when {
        !recording -> EMPTY_IDLE
        !engineReady -> EMPTY_NO_ENGINE
        else -> EMPTY_LISTENING
    }

    /** 视图复用：行数不变只改文本/颜色；新一条落位整列上滑。 */
    private fun refreshRows() {
        if (subtitleList == null) return
        // 空态文案要跟着录音/引擎状态变
        if (lines.size == 1 && (lines[0].text == EMPTY_IDLE || lines[0].text == EMPTY_LISTENING || lines[0].text == EMPTY_NO_ENGINE)) {
            val hint = emptyHint()
            if (lines[0].text != hint) lines[0].text = hint
        }
        if (rows.size != lines.size) rebuildRows()
        updateRowContents()
        val bottom = lines.lastOrNull()?.text ?: ""
        val isNewRow = bottom.isNotEmpty() && !bottom.startsWith(lastBottom) && lastBottom.isNotEmpty()
        lastBottom = bottom
        if (isNewRow) slideUp()
        // 内容变了就贴底：最新一条永远在下沿，超出一屏由 ScrollView 向上滚
        scrollToBottom()
    }

    private fun rebuildRows() {
        val list = subtitleList ?: return
        // 上一次的整列滑动动画可能还没结束，先归零——否则 translationY 会卡在
        // 位移值上把内容整体顶出视口（实测卡在 204px，底部最新一条被裁掉）
        list.animate().cancel()
        list.translationY = 0f
        sliding = false
        list.removeAllViews()
        rows.clear()
        val density = resources.displayMetrics.density
        for (i in lines.indices) {
            val row = buildRow(density)
            row.root.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = if (i == 0) 0 else (LINE_ROW_GAP_DP * density).toInt() }
            list.addView(row.root)
            rows.add(row)
        }
    }

    private fun updateRowContents() {
        val d = resources.displayMetrics.density
        // 文本可用宽度：优先量真实控件宽；还没布局就用窗口宽兜底
        val measured = subtitleList?.width ?: 0
        val winW = if (measured > 0) measured else (params?.width ?: resources.displayMetrics.widthPixels)
        val chromePx = (16 + 24) * d + 4 * d + 8 * d
        val textW = (winW - chromePx).coerceAtLeast(120f)
        var sumH = 0
        for (i in lines.indices) {
            val row = rows.getOrNull(i) ?: continue
            val line = lines[i]
            val isLatest = i == lines.lastIndex
            val isHint = line.text == EMPTY_IDLE || line.text == EMPTY_LISTENING || line.text == EMPTY_NO_ENGINE
            val sizeSp = if (isHint) 14f else bodySp
            val lineCount = if (isHint) 1 else 2
            // 真机上 maxLines 不稳（实测 lineCount=7），数据层先掐到能放下的字数：
            // 中文按 1 字宽＝1 个字号，英文数字按 0.55 个字宽折算，再留一个字余量。
            val charPx = sizeSp * d
            val perLine = ((textW / charPx).toInt() - 1).coerceAtLeast(4)
            val budget = perLine * lineCount
            val shown = if (charBudgetOverflow(line.text, budget)) tailOf(line.text, budget) else line.text
            if (row.tv.text.toString() != shown) row.tv.text = shown
            row.tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            // 译文：小一档、压暗，原文下面跟一行
            val trans = line.translated
            var transH = 0
            if (trans.isNullOrBlank() || isHint) {
                if (row.tvTrans.visibility != View.GONE) row.tvTrans.visibility = View.GONE
            } else {
                row.tvTrans.visibility = View.VISIBLE
                val tSizeSp = (sizeSp * 0.82f).coerceAtLeast(11f)
                row.tvTrans.setTextSize(TypedValue.COMPLEX_UNIT_SP, tSizeSp)
                val tPerLine = ((textW / (tSizeSp * d)).toInt() - 1).coerceAtLeast(4)
                val tBudget = tPerLine * 2
                val tShown = if (charBudgetOverflow(trans, tBudget)) tailOf(trans, tBudget) else trans
                if (row.tvTrans.text.toString() != tShown) row.tvTrans.text = tShown
                val tColor = if (isLatest) 0xCCFFFFFF.toInt() else 0x99FFFFFF.toInt()
                if (row.tvTrans.currentTextColor != tColor) row.tvTrans.setTextColor(tColor)
                transH = (tSizeSp * d * 1.6f * 2 + 2 * d).toInt()
            }
            // 行高也写死：不靠 TextView 自动测量。
            val rowH = (sizeSp * d * 1.6f * lineCount).toInt() + transH
            val rlp = row.root.layoutParams as? LinearLayout.LayoutParams
            if (rlp != null && rlp.height != rowH) {
                rlp.height = rowH
                row.root.layoutParams = rlp
            }

            val color = when {
                isHint -> COLOR_HINT
                isLatest -> fontColor
                else -> COLOR_HISTORY
            }
            if (row.tv.currentTextColor != color) row.tv.setTextColor(color)
            // 侧边条跟着变：只有最新一行是亮渐变，历史行压暗
            row.bar.alpha = if (isHint) 0.35f else if (isLatest) 1f else 0.55f
            sumH += rowH
            if (i > 0) sumH += (LINE_ROW_GAP_DP * d).toInt()
        }
        fitHeightToContent(sumH)
    }

    /**
     * 没手动拖过尺寸时，窗口高度贴着字幕内容走。
     * 一行字就一张小卡片，两段就高一截——和 EyeOpener 一样，不留大片空白。
     */
    private fun fitHeightToContent(contentH: Int) {
        if (userSized) return
        if (settingsPanel?.visibility == View.VISIBLE) return
        val p = params ?: return
        val d = resources.displayMetrics.density
        val chrome = (8 * 2 + 12 * 2 + 44 + 8) * d
        // 自动贴合最多长到 FIT_MAX_ROWS 条的高度：再多窗口就不长了，交给 ScrollView 内部滚动。
        // 不封顶的话窗口会一直长到屏幕底，永远轮不到滚动。
        val capContent = ((bodySp * d * 1.6f * 2 + bodySp * 0.82f * d * 1.6f * 2) * FIT_MAX_ROWS +
            LINE_ROW_GAP_DP * d * (FIT_MAX_ROWS - 1)).toInt()
        val want = (contentH.coerceAtMost(capContent) + chrome).toInt()
            .coerceIn((MIN_HEIGHT_DP * d).toInt(), resources.displayMetrics.heightPixels - p.y)
        if (abs(want - p.height) > d * 2) {
            p.height = want
            root?.let { runCatching { windowManager.updateViewLayout(it, p) } }
        }
    }

    /** 按「中文 1、英文 0.55」折算宽度，判断这句放不放得下。 */
    private fun charBudgetOverflow(text: String, budget: Int): Boolean {
        var used = 0f
        for (ch in text) {
            used += if (ch.code < 128) 0.55f else 1f
            if (used > budget) return true
        }
        return false
    }

    /** 超了就从尾部留最近的字——用户要看的是刚说出口那句的结尾。 */
    private fun tailOf(text: String, budget: Int): String {
        var used = 0f
        var start = text.length
        while (start > 0) {
            val ch = text[start - 1]
            val w = if (ch.code < 128) 0.55f else 1f
            if (used + w > budget - 1) break
            used += w
            start -= 1
        }
        return "…" + text.substring(start)
    }

    /** 滚到内容最底部（ScrollView 自己会收敛到合法范围）——EyeOpener 同款。 */
    private fun scrollToBottom() {
        subtitleScroll?.post { subtitleScroll?.scrollTo(0, subtitleList?.height ?: 0) }
    }

    /** 一行＝4dp 蓝绿渐变侧边条＋文本（EyeOpener 同款）。 */
    private fun buildRow(density: Float): Row {
        val tv = TextView(this).apply {
            setLineSpacing(3 * density, 1.0f)
            maxLines = 2
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            includeFontPadding = true
        }
        // 译文单独一行，字号小一档、颜色压暗——和通义千问的悬浮字幕一样：原文在上，译文在下
        val tvTrans = TextView(this).apply {
            setLineSpacing(2 * density, 1.0f)
            maxLines = 2
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { topMargin = (2 * density).toInt() }
            includeFontPadding = true
        }
        val bar = View(this)
        bar.layoutParams = LinearLayout.LayoutParams((4 * density).toInt(), LinearLayout.LayoutParams.MATCH_PARENT)
        ContextCompat.getDrawable(this, R.drawable.zlk_sidebar_gradient)?.let { bar.background = it }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                .apply { marginStart = (8 * density).toInt() }
            addView(tv); addView(tvTrans)
        }
        val rowRoot = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(bar); addView(column)
        }
        return Row(rowRoot, tv, tvTrans, bar)
    }

    /** 新一条落位：只让「最新那一行」淡入上浮，不整列位移。
        整列 translationY 动画会被随后的 removeAllViews 打断并卡住（实测卡 204px）。 */
    private fun slideUp() {
        val list = subtitleList ?: return
        list.post {
            val row = rows.lastOrNull()?.root ?: return@post
            val lift = 10 * resources.displayMetrics.density
            row.alpha = 0.2f
            row.translationY = lift
            row.animate().alpha(1f).translationY(0f)
                .setDuration(180)
                .setInterpolator(DecelerateInterpolator())
                .start()
        }
    }

    /* ───────────── 个性化 ───────────── */

    private fun loadUiPrefs() {
        val p = getSharedPreferences(PREF_UI, MODE_PRIVATE)
        bodySp = p.getFloat("font", DEFAULT_FONT_SP)
        bgAlpha = p.getFloat("alpha", 0.92f)
        userSized = p.getBoolean("userSized", false)
        fontColor = p.getInt("color", Color.WHITE)
    }

    private fun saveUiPrefs() {
        getSharedPreferences(PREF_UI, MODE_PRIVATE).edit()
            .putFloat("font", bodySp).putFloat("alpha", bgAlpha).putInt("color", fontColor).apply()
    }

    private fun bgColor(): Int {
        val a = (bgAlpha * 255).roundToInt().coerceIn(0, 255)
        return (a shl 24)
    }

    private fun applyPersonalization() {
        refreshRows()
        card?.background = GradientDrawable().apply {
            cornerRadius = 20 * resources.displayMetrics.density
            setColor(bgColor())
        }
        fontValue?.text = bodySp.roundToInt().toString()
        val density = resources.displayMetrics.density
        for (i in swatchViews.indices) {
            val active = i < SWATCHES.size && SWATCHES[i] == fontColor
            swatchViews[i].alpha = if (active) 1f else 0.40f
            (swatchViews[i].background as? GradientDrawable)?.let {
                it.setStroke(if (active) (2 * density).roundToInt() else 0, 0x99FFFFFF.toInt())
            }
        }
    }

    /* ───────────── 窗口 ───────────── */

    private fun buildOverlay() {
        if (root != null) return
        val density = resources.displayMetrics.density
        fun dp(v: Int) = (v * density).toInt()
        val screenWidth = resources.displayMetrics.widthPixels
        val screenHeight = resources.displayMetrics.heightPixels

        val container = LayoutInflater.from(this).inflate(R.layout.zlk_overlay, null) as OverlayRootLayout
        val cardView = container.findViewById<LinearLayout>(R.id.zlk_card)
        val top = container.findViewById<RelativeLayout>(R.id.zlk_top_area)
        val handle = container.findViewById<View>(R.id.zlk_resize_handle)
        val scroll = container.findViewById<android.widget.ScrollView>(R.id.zlk_subtitle_scroll)
        val list = container.findViewById<LinearLayout>(R.id.zlk_subtitle_list)

        card = cardView
        topArea = top
        resizeHandle = handle
        subtitleScroll = scroll
        subtitleList = list

        // 真机上这几层默认的裁剪不生效（字幕会往上画到按钮上），全部显式打开
        cardView.clipChildren = true
        scroll.clipChildren = true
        scroll.clipToPadding = true
        list.clipChildren = true
        list.clipToPadding = true

        // 视口高度变化（缩放 / 收放功能区）后重新贴底，保证最新一条始终在下沿
        scroll.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (bottom - top != oldBottom - oldTop) scrollToBottom()
        }
        // 内容高度变化（新一条上屏）后同样贴底 —— EyeOpener 原样
        list.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (bottom - top != oldBottom - oldTop) scrollToBottom()
        }

        container.findViewById<View>(R.id.zlk_btn_settings).apply { setOnClickListener { toggleSettings() }; btnSettings = this }
        container.findViewById<View>(R.id.zlk_btn_back).apply { setOnClickListener { goApp() }; btnBack = this }
        container.findViewById<View>(R.id.zlk_btn_cancel).apply { setOnClickListener { teardown() }; btnCancel = this }

        // 翻译入口保留位置，但 1.0 不开放：点一下只提示尚未开发
        val trBtn = container.findViewById<TextView>(R.id.zlk_btn_translate)
        fun refreshTranslateChip() {
            trBtn.text = "译"
            trBtn.alpha = 0.55f
        }
        trBtn.setOnClickListener {
            android.widget.Toast.makeText(this, "悬浮字幕自动翻译尚未开发，敬请期待", android.widget.Toast.LENGTH_SHORT).show()
        }
        trBtn.setOnLongClickListener {
            if (settingsScroll?.visibility != View.VISIBLE) toggleSettings()
            android.widget.Toast.makeText(this, "翻译尚未开发，敬请期待", android.widget.Toast.LENGTH_SHORT).show()
            true
        }
        refreshTranslateChip()
        onTranslateChanged = { refreshTranslateChip() }

        // 设置面板：原地展开，不跳页。外面套一层可滚动容器：
        // 窗口缩到再小，字号/背景/字色/翻译也能上下滚到，不会被裁掉。
        val panel = buildSettingsPanel()
        settingsPanel = panel
        val panelScroll = android.widget.ScrollView(this).apply {
            isFillViewport = false
            isVerticalScrollBarEnabled = false
            visibility = View.GONE
            addView(panel, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
        }
        settingsScroll = panelScroll
        cardView.addView(panelScroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))

        // 背景用代码设一次，才能让「透明」滑条生效（与 XML 的 #A6000000/20dp 完全等价）
        cardView.background = GradientDrawable().apply {
            cornerRadius = dp(20).toFloat()
            setColor(bgColor())
        }

        val minW = dp(MIN_WIDTH_DP)
        val minH = dp(MIN_HEIGHT_DP)
        val defaultW = (screenWidth * DEFAULT_WIDTH_RATIO).toInt().coerceIn(minW, screenWidth)
        val defaultH = (screenHeight * DEFAULT_HEIGHT_RATIO).toInt()
            .coerceAtLeast(dp(MIN_WINDOW_HEIGHT_DP))
            .coerceAtMost(screenHeight - dp(72))

        val ui = getSharedPreferences(PREF_UI, MODE_PRIVATE)
        val savedW = ui.getInt("winW", 0)
        val savedH = ui.getInt("winH", 0)
        val width = if (savedW in minW..screenWidth) savedW else defaultW
        val height = if (savedH in minH..screenHeight) savedH else defaultH

        val layoutParams = WindowManager.LayoutParams(
            width,
            height,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = ui.getInt("winX", (screenWidth - width) / 2)
            y = ui.getInt("winY", dp(72))
        }
        clamp(layoutParams, screenWidth, screenHeight, minW, minH)

        setupGesture(container, layoutParams, minW, minH)
        container.onTapListener = { x, y -> onOverlayTap(x, y) }

        runCatching {
            windowManager.addView(container, layoutParams)
            root = container
            params = layoutParams
            applyPersonalization()
            maybeTip()
        }.onFailure { stopSelf() }
    }

    private fun buildSettingsPanel(): LinearLayout {
        val density = resources.displayMetrics.density
        fun dp(v: Int) = (v * density).toInt()

        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(0, dp(10), 0, 0)
        }

        fun label(text: String) = TextView(this).apply {
            this.text = text
            setTextColor(0x9EFFFFFF.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        }

        fun bar(progress: Int, maxValue: Int) = SeekBar(this).apply {
            this.max = maxValue
            this.progress = progress
            layoutParams = LinearLayout.LayoutParams(0, dp(28), 1f)
            progressTintList = ColorStateList.valueOf(COLOR_ACCENT)
            thumbTintList = ColorStateList.valueOf(COLOR_ACCENT)
            // 别让 SeekBar 抢了整窗拖动手势
            setPadding(dp(2), 0, dp(2), 0)
        }

        val fontRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val fSeek = bar((bodySp - 12f).roundToInt().coerceIn(0, 24), 24)
        fontSeek = fSeek
        val fVal = TextView(this).apply {
            text = bodySp.roundToInt().toString()
            setTextColor(COLOR_ACCENT)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            minWidth = dp(28)
            gravity = Gravity.END
        }
        fontValue = fVal
        fSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                bodySp = (12 + p).toFloat(); applyPersonalization(); saveUiPrefs()
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })
        fontRow.addView(label("字号"))
        fontRow.addView(fSeek)
        fontRow.addView(fVal)

        val alphaRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(2), 0, 0)
        }
        val aSeek = bar(((bgAlpha - 0.2f) * 100).roundToInt().coerceIn(0, 80), 80)
        aSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(sb: SeekBar?, p: Int, fromUser: Boolean) {
                if (!fromUser) return
                bgAlpha = 0.2f + p / 100f; applyPersonalization(); saveUiPrefs()
            }
            override fun onStartTrackingTouch(sb: SeekBar?) {}
            override fun onStopTrackingTouch(sb: SeekBar?) {}
        })
        alphaRow.addView(label("背景"))
        alphaRow.addView(aSeek)

        val colorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(8), 0, dp(4))
        }
        colorRow.addView(label("字色").apply { setPadding(0, 0, dp(10), 0) })
        swatchViews.clear()
        for (c in SWATCHES) {
            // 视觉 34dp 的圆，外面套 48dp 的点击区：
            // 34dp 在手里根本点不准，无障碍规范要求热区不小于 48dp。
            val hit = android.widget.FrameLayout(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginEnd = dp(2) }
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    fontColor = c; applyPersonalization(); saveUiPrefs()
                }
            }
            val dot = View(this).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(c)
                }
                layoutParams = android.widget.FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER)
                isClickable = false
            }
            swatchViews.add(dot)
            hit.addView(dot)
            colorRow.addView(hit)
        }

        panel.addView(fontRow)
        panel.addView(alphaRow)
        // 字色横排：窗口窄的时候横向滚，别把后面几个色号挤没
        panel.addView(HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(colorRow)
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        // 翻译只保留占位：1.0 尚未开发，点一下明确告知
        val transRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(12), 0, dp(6))
        }
        transRow.addView(label("悬浮字幕自动翻译"))
        transRow.addView(TextView(this).apply {
            text = "尚未开发，敬请期待"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(0x99FFFFFF.toInt())
            gravity = Gravity.END
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        })
        transRow.setOnClickListener {
            android.widget.Toast.makeText(this, "悬浮字幕自动翻译尚未开发，敬请期待", android.widget.Toast.LENGTH_SHORT).show()
        }
        panel.addView(transRow)
        return panel
    }

    /** 拖动/缩放状态机：右下 48dp 热区起手＝缩放（宽高同改），其余＝拖动。 */
    private fun setupGesture(
        rootView: OverlayRootLayout,
        layoutParams: WindowManager.LayoutParams,
        minW: Int,
        minH: Int
    ) {
        val density = resources.displayMetrics.density
        val resizeSize = (RESIZE_TOUCH_DP * density).toInt()
        val threshold = (4 * density).toInt()
        val metric = resources.displayMetrics
        val dragHandle = rootView.findViewById<View>(R.id.zlk_drag_handle)
        // 默认半透明；手指一按就亮起来，给一个“这里能拖”的即时反馈，而不是等拖起来才发现。
        dragHandle?.alpha = 0.72f
        var startRawX = 0f
        var startRawY = 0f
        var startX = 0
        var startY = 0
        var startW = 0
        var startH = 0
        var dragging = false
        var resizing = false
        var mayResize = false
        var inControls = false
        // 按下点落在非控件区时，从 DOWN 起就由根容器独占手势。
        // 只靠 MOVE 时再拦截不够：子 view（ScrollView / TextView）已经吃掉了 DOWN，
        // 圆角外沿、内边距这些空白处又没有子 view 认领，表现就是「只有一部分区域能拖」。
        var ownGesture = false

        rootView.shouldIntercept = { ownGesture || dragging || resizing }
        rootView.touchObserver = { event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    startRawX = event.rawX; startRawY = event.rawY
                    startX = layoutParams.x; startY = layoutParams.y
                    startW = layoutParams.width; startH = layoutParams.height
                    dragging = false; resizing = false
                    // 只有三个按钮和设置面板让给子 view；顶部那条 44dp 的空白（含拖动条两侧）
                    // 也要能拖——以前整块 topArea 都被当控件区，用户抓着拖动条反而拖不动。
                    inControls = hit(btnSettings, rootView, event.x, event.y) ||
                        hit(btnBack, rootView, event.x, event.y) ||
                        hit(btnCancel, rootView, event.x, event.y) ||
                        hit(settingsPanel, rootView, event.x, event.y)
                    ownGesture = !inControls
                    if (ownGesture) {
                        dragHandle?.animate()?.alpha(1f)?.scaleX(1.12f)?.scaleY(1.12f)?.setDuration(100)?.start()
                    }
                    val w = rootView.width
                    val h = rootView.height
                    mayResize = !inControls && w > 0 && h > 0 &&
                        event.x >= w - resizeSize && event.y >= h - resizeSize
                    // EyeOpener 的操作逻辑：按下去就能拖，字幕区同样算拖动区，
                    // 不再把中段整块让给 ScrollView（那才导致只有边角能拖）
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - startRawX
                    val dy = event.rawY - startRawY
                    if (!dragging && !resizing && !inControls && dx * dx + dy * dy > threshold * threshold) {
                        if (mayResize) resizing = true else dragging = true
                        if (dragging) {
                            rootView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                            rootView.animate().alpha(0.96f).setDuration(90).start()
                        }
                    }
                    if (resizing) {
                        layoutParams.width = (startW + dx.toInt()).coerceIn(minW, metric.widthPixels)
                        val compact = topArea?.visibility != View.VISIBLE
                        val floor = if (compact) (COMPACT_HEIGHT_DP * density).toInt() else minH
                        layoutParams.height = (startH + dy.toInt()).coerceIn(floor, metric.heightPixels - layoutParams.y)
                    } else if (dragging) {
                        layoutParams.x = startX + dx.toInt()
                        layoutParams.y = startY + dy.toInt()
                    }
                    if (dragging || resizing) {
                        clamp(layoutParams, metric.widthPixels, metric.heightPixels, minW, minH)
                        runCatching { windowManager.updateViewLayout(rootView, layoutParams) }
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (resizing) userSized = true
                    if (resizing || dragging) {
                        getSharedPreferences(PREF_UI, MODE_PRIVATE).edit()
                            .putInt("winW", layoutParams.width)
                            .putInt("winH", layoutParams.height)
                            .putInt("winX", layoutParams.x)
                            .putInt("winY", layoutParams.y)
                            .putBoolean("userSized", userSized)
                            .apply()
                    }
                    dragging = false; resizing = false; mayResize = false; ownGesture = false
                    dragHandle?.animate()?.alpha(0.72f)?.scaleX(1f)?.scaleY(1f)?.setDuration(140)?.start()
                    rootView.animate().alpha(1f).setDuration(120).start()
                }
            }
        }
    }

    /** 轻点：按钮/面板自己处理，其余区域切换顶部功能区显隐（EyeOpener 同行为）。 */
    private fun onOverlayTap(x: Float, y: Float) {
        val container = root ?: return
        if (hit(topArea, container, x, y)) return
        if (hit(settingsPanel, container, x, y)) return
        toggleChrome()
    }

    private fun hit(view: View?, container: android.view.ViewGroup, x: Float, y: Float): Boolean {
        if (view == null || view.visibility != View.VISIBLE) return false
        val rect = Rect()
        view.getDrawingRect(rect)
        container.offsetDescendantRectToMyCoords(view, rect)
        return rect.contains(x.toInt(), y.toInt())
    }

    private fun toggleChrome() {
        val area = topArea ?: return
        val show = area.visibility != View.VISIBLE
        area.visibility = if (show) View.VISIBLE else View.GONE
        resizeHandle?.visibility = if (show) View.VISIBLE else View.GONE
    }

    private fun toggleSettings() {
        val panel = settingsPanel ?: return
        val panelScroll = settingsScroll ?: return
        val opening = panelScroll.visibility != View.VISIBLE
        panelScroll.visibility = if (opening) View.VISIBLE else View.GONE
        panel.visibility = View.VISIBLE
        // 面板和字幕二选一占满剩余高度：窗口再小也不靠自动撑高，交给面板自己滚
        subtitleScroll?.visibility = if (opening) View.GONE else View.VISIBLE
    }

    /** 回宿主 App（launcher intent，singleTask 下保持原页面＝录音页）。 */
    private fun goApp() {
        runCatching {
            packageManager.getLaunchIntentForPackage(packageName)?.let {
                it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                // 悬浮窗是在别的应用上看的字幕，点「返回」要回到录音那一页，
                // 不是回到书架（2026-12-09 用户报的就是这个）
                it.putExtra("zlkOpenPage", "record")
                startActivity(it)
            }
        }
    }

    private fun maybeTip() {
        val prefs = getSharedPreferences("ziliaoku", MODE_PRIVATE)
        if (prefs.getBoolean(PREF_TIP, false)) return
        prefs.edit().putBoolean(PREF_TIP, true).apply()
        android.widget.Toast.makeText(this, "按住拖动 · 右下角缩放 · 点⚙调字色字号", android.widget.Toast.LENGTH_SHORT).show()
    }

    private fun clamp(layout: WindowManager.LayoutParams, screenW: Int, screenH: Int, minW: Int, minH: Int) {
        layout.width = layout.width.coerceIn(minW, screenW)
        layout.height = layout.height.coerceIn(minH, screenH)
        layout.x = max(0, min(layout.x, max(0, screenW - layout.width)))
        layout.y = max(0, min(layout.y, max(0, screenH - layout.height)))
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
            this, 0,
            packageManager.getLaunchIntentForPackage(packageName) ?: Intent(),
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
