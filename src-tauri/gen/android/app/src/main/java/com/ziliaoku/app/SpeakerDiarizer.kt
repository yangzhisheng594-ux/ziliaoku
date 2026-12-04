package com.ziliaoku.app

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.k2fsa.sherpa.onnx.FastClusteringConfig
import com.k2fsa.sherpa.onnx.OfflineSpeakerDiarization
import com.k2fsa.sherpa.onnx.OfflineSpeakerDiarizationConfig
import com.k2fsa.sherpa.onnx.OfflineSpeakerSegmentationModelConfig
import com.k2fsa.sherpa.onnx.OfflineSpeakerSegmentationPyannoteModelConfig
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * 录音结束后的「谁在说话」：pyannote 找换人点，CAM++ 算声纹，快聚类分组。
 *
 * 为什么是离线跑而不是边说边分：
 *   sherpa-onnx 的说话人分离需要拿到**整段音频**做全局聚类，才能保证同一个人
 *   从头到尾是同一个编号。流式识别做不到这件事（0.8.15 之前那个按静音间隔
 *   轮换「说话人一二三四」的假标签，就是这么来的）。所以这里做成录音结束后
 *   点一下按钮，等几秒到几十秒，把文稿重新贴标签。
 *
 * 输入是 LocalAsr 采集时顺手落盘的 16kHz / 16bit / 单声道裸 PCM。
 * 不直接吃 m4a：解码 AAC 要另开 MediaCodec，还会掉精度，不如录的时候多写一份。
 *
 * 与 WebView 的约定（见 src/lib/nativeDiarization.ts）：
 *   JS → 原生：isAvailable() / isRunning() / run(pcmPath, seconds) / cancel()
 *   原生 → JS：window.__nativeDiarEvent({ type: progress|result|error|state })
 */
class SpeakerDiarizer(private val activity: Activity, private val webViewProvider: () -> WebView?) {
  companion object {
    private const val SAMPLE_RATE = 16000
    private const val ASSET_DIR = "diar"
    private const val SEGMENTATION = "$ASSET_DIR/segmentation.onnx"
    private const val EMBEDDING = "$ASSET_DIR/embedding.onnx"
    /**
     * 一次最多分这么多秒。16kHz 单声道 float 是每秒 64KB，
     * 15 分钟 = 57MB 常驻内存，再加 40MB 模型，中端机也扛得住；
     * 整节课 45 分钟一次塞进去要 170MB，容易被系统直接杀掉。
     */
    private const val MAX_SECONDS = 15 * 60
    /** 短于这个长度没有分轨的意义（也分不出来） */
    private const val MIN_SECONDS = 3
  }

  private val main = Handler(Looper.getMainLooper())

  @Volatile private var engine: OfflineSpeakerDiarization? = null
  @Volatile private var running = false
  @Volatile private var cancelled = false

  /** 包里带了两个模型才算可用。 */
  fun isAvailable(): Boolean = try {
    val names = activity.assets.list(ASSET_DIR) ?: emptyArray()
    names.contains("segmentation.onnx") && names.contains("embedding.onnx")
  } catch (_: Exception) { false }

  inner class Bridge {
    @JavascriptInterface fun isAvailable(): Boolean = this@SpeakerDiarizer.isAvailable()
    @JavascriptInterface fun isRunning(): Boolean = running

    /**
     * @param pcmPath LocalAsr 采集时落盘的裸 PCM（16k / 16bit / mono）
     * @param seconds 这段录音有多少秒，只用来判断要不要提示截断
     */
    @JavascriptInterface fun run(pcmPath: String, seconds: Int) {
      if (running) { emit("error", "message" to "上一次分轨还没结束"); return }
      if (!isAvailable()) { emit("error", "message" to "分轨模型缺失"); return }
      running = true
      cancelled = false
      Thread({ work(pcmPath, seconds) }, "ziliaoku-diarization").start()
    }

    @JavascriptInterface fun cancel() { cancelled = true }
  }

  private fun work(path: String, seconds: Int) {
    val started = System.currentTimeMillis()
    try {
      val file = File(path)
      if (!file.isFile || file.length() < MIN_SECONDS * SAMPLE_RATE * 2L) {
        emit("error", "message" to "这段录音太短，分不出说话人"); return
      }
      emit("state", "stage" to "loading")
      val sd = ensure() ?: run { emit("error", "message" to "分轨引擎启动失败"); return }

      val totalSamples = (file.length() / 2).toInt()
      val limit = minOf(totalSamples, SAMPLE_RATE * MAX_SECONDS)
      val floats = FloatArray(limit)
      RandomAccessFile(file, "r").use { raf ->
        val bytes = ByteArray(limit * 2)
        var read = 0
        while (read < bytes.size) {
          val n = raf.read(bytes, read, bytes.size - read)
          if (n <= 0) break
          read += n
        }
        val buffer = ByteBuffer.wrap(bytes, 0, read).order(ByteOrder.LITTLE_ENDIAN)
        val count = read / 2
        for (index in 0 until count) floats[index] = buffer.short.toFloat() / 32768f
      }

      emit("state", "stage" to "processing")
      var lastReported = -1
      val segments = sd.processWithCallback(floats, { done, total, _ ->
        // 每 10% 报一次，别把 WebView 刷爆
        val percent = if (total <= 0) 100 else done * 100 / total
        if (percent >= lastReported + 10 || done >= total) {
          lastReported = percent
          emit("progress", "percent" to percent)
        }
        if (cancelled) 1 else 0
      })

      if (cancelled) { emit("state", "stage" to "idle"); return }

      val array = JSONArray()
      segments.forEach { segment ->
        array.put(
          JSONObject()
            .put("start", Math.round(segment.start * 1000f))
            .put("end", Math.round(segment.end * 1000f))
            .put("speaker", segment.speaker),
        )
      }
      val speakers = segments.map { it.speaker }.distinct().size
      emit(
        "result",
        "segments" to array,
        "speakers" to speakers,
        "truncated" to (totalSamples > limit),
        "elapsedMs" to (System.currentTimeMillis() - started),
        "coveredSeconds" to (limit / SAMPLE_RATE),
        "reportedSeconds" to seconds,
      )
    } catch (error: Throwable) {
      emit("error", "message" to "分轨失败：${error.message ?: "未知错误"}")
    } finally {
      running = false
      emit("state", "stage" to "idle")
    }
  }

  /** 模型 40MB，加载两三秒；失败返回 null 而不是抛出去，前端只需要一句提示。 */
  private fun ensure(): OfflineSpeakerDiarization? {
    engine?.let { return it }
    synchronized(this) {
      engine?.let { return it }
      return try {
        val cores = Runtime.getRuntime().availableProcessors()
        val config = OfflineSpeakerDiarizationConfig(
          segmentation = OfflineSpeakerSegmentationModelConfig(
            pyannote = OfflineSpeakerSegmentationPyannoteModelConfig(model = SEGMENTATION, windowShiftRatio = 0.1f),
            numThreads = (cores / 4).coerceIn(1, 2),
          ),
          embedding = SpeakerEmbeddingExtractorConfig(
            model = EMBEDDING,
            numThreads = (cores / 2).coerceIn(2, 4),
          ),
          clustering = FastClusteringConfig(numClusters = -1, threshold = 0.5f),
          minDurationOn = 0.2f,
          minDurationOff = 0.5f,
        )
        OfflineSpeakerDiarization(assetManager = activity.assets, config = config).also { engine = it }
      } catch (error: Throwable) {
        null
      }
    }
  }

  fun release() {
    cancelled = true
    val current = engine ?: return
    engine = null
    try { current.release() } catch (_: Exception) { /* 已释放 */ }
  }

  private fun emit(type: String, vararg pairs: Pair<String, Any?>) {
    val webView = webViewProvider() ?: return
    val payload = JSONObject().put("type", type)
    for ((key, value) in pairs) payload.put(key, value ?: JSONObject.NULL)
    val script = "window.__nativeDiarEvent && window.__nativeDiarEvent($payload);"
    main.post { webView.evaluateJavascript(script, null) }
  }
}
