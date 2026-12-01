package com.ziliaoku.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * 安卓本机语音识别桥（手机版的「AI 录音转写」）。
 *
 * 桌面版跑的是 127.0.0.1:39743 的 Python sidecar；安卓上没有任何 sidecar，
 * 所以这里直接用系统 RecognitionService（小米/华为/OPPO/vivo 自带语音引擎，
 * 有 GMS 的机器走 Google）。全程本机，不上传音频到我们自己的服务器。
 *
 * 与 WebView 的约定（见 src/lib/nativeAsr.ts）：
 *   JS → 原生：window.NativeAsr.isAvailable() / start() / stop() / cancel()
 *   原生 → JS：window.__nativeAsrEvent({ type, text, code, message, ... })
 */
class NativeAsr(private val activity: Activity, private val webViewProvider: () -> WebView?) {
  companion object {
    const val PERMISSION_CODE = 4210
    private const val RESTART_DELAY_MS = 420L
    private const val BUSY_RESTART_DELAY_MS = 1200L
  }

  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var continuous = false
  private var lastRmsAt = 0L
  private var restartToken = 0

  private val listener = object : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) { emit("state", "listening" to true) }
    override fun onBeginningOfSpeech() { emit("state", "speaking" to true) }
    override fun onBufferReceived(buffer: ByteArray?) = Unit

    override fun onRmsChanged(rmsdB: Float) {
      val now = System.currentTimeMillis()
      if (now - lastRmsAt < 110) return
      lastRmsAt = now
      emit("rms", "rms" to rmsdB.toDouble())
    }

    override fun onEndOfSpeech() { emit("state", "speaking" to false, "listening" to false) }

    override fun onError(error: Int) {
      emit("error", "code" to error, "message" to errorText(error))
      // 引擎报音频/busy 错误时先彻底释放再续，否则会一直卡在占用状态
      if (error == SpeechRecognizer.ERROR_AUDIO || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) releaseRecognizer()
      // 静音超时/没听清属于正常停顿：连续录音时自动续上；权限/引擎类错误直接停。
      if (continuous && recoverable(error)) scheduleRestart(error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY)
    }

    override fun onResults(results: Bundle?) {
      val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
      if (text.isNotBlank()) emit("final", "text" to text)
      else emit("state", "listening" to false)
      if (continuous) scheduleRestart()
    }

    override fun onPartialResults(partialResults: Bundle?) {
      val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
      if (text.isNotBlank()) emit("partial", "text" to text)
    }

    override fun onEvent(eventType: Int, params: Bundle?) = Unit
  }

  fun isAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(activity)

  fun onPermissionResult(requestCode: Int, grantResults: IntArray) {
    if (requestCode != PERMISSION_CODE) return
    val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
    emit("permission", "granted" to granted)
    if (granted && continuous) begin()
  }

  inner class Bridge {
    @JavascriptInterface fun isAvailable(): Boolean = isAvailable()

    @JavascriptInterface fun requestPermission(): Boolean {
      if (hasPermission()) return true
      main.post { ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_CODE) }
      return false
    }

    @JavascriptInterface fun start() {
      main.post {
        continuous = true
        if (!hasPermission()) {
          emit("permission-needed")
          ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_CODE)
          return@post
        }
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
          emit("error", "code" to 9, "message" to "本机没有可用的语音识别服务")
          return@post
        }
        begin()
      }
    }

    @JavascriptInterface fun stop() {
      main.post {
        continuous = false
        cancelRestart()
        try { recognizer?.stopListening() } catch (_: Exception) { /* 未在监听 */ }
        // 给引擎一点时间收尾再释放麦克风，避免下一次开始录音立刻报占用
        main.postDelayed({ releaseRecognizer() }, 450)
      }
    }

    @JavascriptInterface fun cancel() {
      main.post {
        continuous = false
        cancelRestart()
        try { recognizer?.cancel() } catch (_: Exception) { /* 未在监听 */ }
        emit("state", "listening" to false)
        main.postDelayed({ releaseRecognizer() }, 300)
      }
    }
  }

  private fun releaseRecognizer() {
    try { recognizer?.destroy() } catch (_: Exception) { /* 已销毁 */ }
    recognizer = null
  }

  fun release() {
    continuous = false
    cancelRestart()
    main.post { releaseRecognizer() }
  }

  private fun hasPermission(): Boolean =
    ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  private fun begin() {
    cancelRestart()
    // 每次会话都重新建 recognizer：部分国产语音引擎在 stop/error 之后会卡在 busy，
    // 复用旧实例就会一直报「麦克风被占用」/「语音服务忙」。
    releaseRecognizer()
    recognizer = SpeechRecognizer.createSpeechRecognizer(activity).also { it.setRecognitionListener(listener) }
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, activity.packageName)
      // 优先用手机自带的离线识别（有没有离线模型由系统语音服务决定，没网时也可能失败——前端文案已如实说明）
      putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
    }
    try {
      recognizer?.startListening(intent)
    } catch (error: Exception) {
      emit("error", "code" to -1, "message" to "启动语音识别失败：${error.message}")
    }
  }

  private fun scheduleRestart(busy: Boolean = false) {
    cancelRestart()
    restartToken += 1
    val token = restartToken
    val delay = if (busy) BUSY_RESTART_DELAY_MS else RESTART_DELAY_MS
    main.postDelayed({ if (continuous && token == restartToken) begin() }, delay)
  }

  private fun cancelRestart() { restartToken += 1 }

  private fun recoverable(error: Int): Boolean = when (error) {
    SpeechRecognizer.ERROR_NO_MATCH,
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY,
    SpeechRecognizer.ERROR_CLIENT -> true
    else -> false
  }

  private fun errorText(error: Int): String = when (error) {
    SpeechRecognizer.ERROR_AUDIO -> "麦克风读取失败"
    SpeechRecognizer.ERROR_CLIENT -> "识别客户端异常"
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "缺少麦克风权限"
    SpeechRecognizer.ERROR_NETWORK -> "语音服务网络异常"
    SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "语音服务连接超时"
    SpeechRecognizer.ERROR_NO_MATCH -> "这段没听清"
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "语音服务忙"
    SpeechRecognizer.ERROR_SERVER -> "语音服务返回错误"
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "静音超时"
    else -> "识别错误（$error）"
  }

  private fun emit(type: String, vararg pairs: Pair<String, Any?>) {
    val webView = webViewProvider() ?: return
    val payload = JSONObject().put("type", type)
    for ((key, value) in pairs) payload.put(key, value ?: JSONObject.NULL)
    val script = "window.__nativeAsrEvent && window.__nativeAsrEvent($payload);"
    webView.post { webView.evaluateJavascript(script, null) }
  }
}
