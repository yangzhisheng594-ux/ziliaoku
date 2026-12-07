package com.ziliaoku.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * 录音前台服务。
 *
 * 为什么必须有：安卓 8 以后，后台进程会被系统掐；安卓 14 起对后台麦克风更严，
 * 没有前台服务，用户锁屏或切到微信，录音线程会被静音甚至杀掉，回来一看时间在走、声音没了。
 *
 * 做法：录音开始即 startForeground（类型 microphone），带一条常驻通知；
 * 停止或取消录音时关掉。通知故意做得低调（IMPORTANCE_LOW，不响不弹）。
 *
 * 注意：microphone 类型的 FGS 只能从可见界面启动，所以这里由录音按钮触发，
 * 不在后台自启；Android 14 起还要求声明 FOREGROUND_SERVICE_MICROPHONE 权限。
 */
class RecordForegroundService : Service() {

    companion object {
        private const val CHANNEL_ID = "ziliaoku-recording"
        private const val NOTIFICATION_ID = 40732
        private const val EXTRA_PROJECTION = "projection"

        /** projection=true 表示这轮抓的是别的 App 的播放声音（内录），前台服务类型要跟着换 */
        fun start(context: Context, projection: Boolean = false) {
            val intent = Intent(context, RecordForegroundService::class.java).putExtra(EXTRA_PROJECTION, projection)
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun stop(context: Context) {
            runCatching { context.stopService(Intent(context, RecordForegroundService::class.java)) }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundSafely(intent?.getBooleanExtra(EXTRA_PROJECTION, false) == true)
        return START_NOT_STICKY
    }

    private fun startForegroundSafely(capture: Boolean) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "课堂录音", NotificationManager.IMPORTANCE_LOW).apply {
                description = "录音时保持后台采集，锁屏也不断"
                setShowBadge(false)
                setSound(null, null)
            }
            manager.createNotificationChannel(channel)
        }
        val content = Intent(this, MainActivity::class.java)
        val pendingIntent = PendingIntent.getActivity(
            this, 1, content,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(if (capture) "正在内录手机声音" else "正在录音")
            .setContentText(if (capture) "抓取其他应用正在播放的声音，音频只存本机" else "锁屏或切到其他应用也会继续录，音频只存本机")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pendingIntent)
            .build()
        runCatching {
            val type = if (capture) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                       else ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, type)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, type)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }
    }
}
