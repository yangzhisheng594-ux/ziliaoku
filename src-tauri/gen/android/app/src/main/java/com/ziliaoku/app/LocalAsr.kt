package com.ziliaoku.app

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineParaformerModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

/**
 * 手机上的离线录音转写：自带模型，不依赖任何系统语音服务。
 *
 * 之前手机版走系统 SpeechRecognizer，国产 ROM 上没有 Google 语音服务时
 * isRecognitionAvailable() 直接 false，界面只能显示「无系统语音服务」，录音等于废的。
 * 这里把桌面版同一套 sherpa-onnx 流式 paraformer 模型打进 APK assets，
 * 自己开 AudioRecord 采音：一路喂识别，一路编码成 m4a，麦克风只有一个占用者。
 *
 * 与 WebView 的约定（见 src/lib/nativeAsr.ts）：
 *   JS → 原生：isAvailable() / engineName() / start() / pause() / resume() / stop() / cancel()
 *              audioChunk(path, offset, length) / audioDelete(path)
 *   原生 → JS：window.__nativeAsrEvent({ type: partial|final|rms|state|audio|error|permission })
 */
class LocalAsr(private val activity: Activity, private val webViewProvider: () -> WebView?) {
  companion object {
    const val PERMISSION_CODE = 4212
    private const val SAMPLE_RATE = 16000
    private const val ASSET_DIR = "asr"
    private const val CHUNK_FRAMES = 1600 // 100ms
  }

  private val main = Handler(Looper.getMainLooper())

  @Volatile private var recognizer: OnlineRecognizer? = null
  @Volatile private var stream: OnlineStream? = null
  @Volatile private var running = false
  @Volatile private var paused = false
  @Volatile private var engineLoading = false
  private var worker: Thread? = null
  private var audioFile: File? = null
  private var lastRmsAt = 0L

  /** 模型在包里就算可用；有没有系统语音服务与此无关。 */
  fun isAvailable(): Boolean = try {
    val names = activity.assets.list(ASSET_DIR) ?: emptyArray()
    names.contains("encoder.int8.onnx") && names.contains("decoder.int8.onnx") && names.contains("tokens.txt")
  } catch (_: Exception) { false }

  fun onPermissionResult(requestCode: Int, grantResults: IntArray) {
    if (requestCode != PERMISSION_CODE) return
    val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
    emit("permission", "granted" to granted)
    if (granted) beginSession()
  }

  inner class Bridge {
    @JavascriptInterface fun isAvailable(): Boolean = this@LocalAsr.isAvailable()
    @JavascriptInterface fun engineName(): String = "本机离线识别"

    @JavascriptInterface fun requestPermission(): Boolean {
      if (hasPermission()) return true
      main.post { ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_CODE) }
      return false
    }

    @JavascriptInterface fun start() {
      main.post {
        if (!hasPermission()) {
          emit("permission-needed")
          ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_CODE)
          return@post
        }
        beginSession()
      }
    }

    @JavascriptInterface fun pause() { paused = true; emit("state", "listening" to false) }
    @JavascriptInterface fun resume() { paused = false; emit("state", "listening" to true) }

    @JavascriptInterface fun stop() { main.post { finishSession(true) } }
    @JavascriptInterface fun cancel() { main.post { finishSession(false) } }

    /** 音频按块传给前端，避免一次性把几十 MB 塞进 evaluateJavascript。 */
    @JavascriptInterface fun audioChunk(path: String, offset: Int, length: Int): String {
      return try {
        val file = File(path)
        if (!file.isFile) return ""
        RandomAccessFile(file, "r").use { raf ->
          val size = minOf(length.toLong(), raf.length() - offset).toInt()
          if (size <= 0) return ""
          val buffer = ByteArray(size)
          raf.seek(offset.toLong())
          raf.readFully(buffer)
          Base64.encodeToString(buffer, Base64.NO_WRAP)
        }
      } catch (_: Exception) { "" }
    }

    @JavascriptInterface fun audioDelete(path: String) {
      try { File(path).delete() } catch (_: Exception) { /* 已删 */ }
    }
  }

  private fun hasPermission(): Boolean =
    ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  private fun beginSession() {
    if (running) return
    if (!isAvailable()) { emit("error", "code" to 20, "message" to "本机识别模型缺失"); return }
    val directory = File(activity.filesDir, "recordings").apply { mkdirs() }
    audioFile = File(directory, "rec-${System.currentTimeMillis()}.m4a")
    paused = false
    running = true
    emit("state", "listening" to true)
    val thread = Thread({ runSession() }, "ziliaoku-local-asr")
    worker = thread
    thread.start()
  }

  private fun ensureRecognizer(): Boolean {
    if (recognizer != null) return true
    if (engineLoading) return false
    engineLoading = true
    emit("engine", "state" to "loading")
    return try {
      val config = OnlineRecognizerConfig(
        featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
        modelConfig = OnlineModelConfig(
          paraformer = OnlineParaformerModelConfig(
            encoder = "$ASSET_DIR/encoder.int8.onnx",
            decoder = "$ASSET_DIR/decoder.int8.onnx",
          ),
          tokens = "$ASSET_DIR/tokens.txt",
          numThreads = 2,
          provider = "cpu",
        ),
        endpointConfig = EndpointConfig(
          rule1 = EndpointRule(false, 2.4f, 0f),
          rule2 = EndpointRule(true, 1.2f, 0f),
          rule3 = EndpointRule(false, 0f, 20f),
        ),
        enableEndpoint = true,
      )
      recognizer = OnlineRecognizer(activity.assets, config)
      emit("engine", "state" to "ready")
      true
    } catch (error: Throwable) {
      emit("error", "code" to 21, "message" to "本机识别引擎启动失败")
      emit("engine", "state" to "failed")
      false
    } finally {
      engineLoading = false
    }
  }

  private fun runSession() {
    var record: AudioRecord? = null
    var encoder: AacEncoder? = null
    var localStream: OnlineStream? = null
    try {
      val ok = ensureRecognizer()
      val engine = recognizer
      if (ok && engine != null) {
        localStream = engine.createStream()
        stream = localStream
      }
      val minBuffer = AudioRecord.getMinBufferSize(
        SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
      )
      val bufferSize = maxOf(minBuffer, CHUNK_FRAMES * 2 * 4)
      record = AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufferSize,
      )
      if (record.state != AudioRecord.STATE_INITIALIZED) {
        emit("error", "code" to 22, "message" to "麦克风打不开")
        running = false
        return
      }
      encoder = audioFile?.let { AacEncoder(it) }
      record.startRecording()
      val bytes = ByteArray(CHUNK_FRAMES * 2)
      var fedSamples = 0L
      while (running) {
        val read = record.read(bytes, 0, bytes.size)
        if (read <= 0) continue
        if (paused) continue
        encoder?.write(bytes, read, fedSamples)
        fedSamples += read / 2
        pushRms(bytes, read)
        if (engine != null && localStream != null) {
          val floats = FloatArray(read / 2)
          val pcm = ByteBuffer.wrap(bytes, 0, read).order(ByteOrder.LITTLE_ENDIAN)
          for (index in floats.indices) floats[index] = pcm.short.toFloat() / 32768f
          localStream.acceptWaveform(floats, SAMPLE_RATE)
          while (engine.isReady(localStream)) engine.decode(localStream)
          val endpoint = engine.isEndpoint(localStream)
          val text = engine.getResult(localStream).text.trim()
          if (text.isNotEmpty()) emit(if (endpoint) "final" else "partial", "text" to text)
          if (endpoint) engine.reset(localStream)
        }
      }
      // 收尾：把嘴里最后半句定稿，再封音频文件
      if (engine != null && localStream != null) {
        try {
          localStream.inputFinished()
          while (engine.isReady(localStream)) engine.decode(localStream)
          val tail = engine.getResult(localStream).text.trim()
          if (tail.isNotEmpty()) emit("final", "text" to tail)
        } catch (_: Exception) { /* 引擎已释放 */ }
      }
    } catch (error: Throwable) {
      emit("error", "code" to 23, "message" to "录音中断")
    } finally {
      try { record?.stop() } catch (_: Exception) { /* 已停 */ }
      try { record?.release() } catch (_: Exception) { /* 已释放 */ }
      val file = encoder?.finish()
      try { localStream?.release() } catch (_: Exception) { /* 已释放 */ }
      stream = null
      running = false
      emit("state", "listening" to false)
      if (file != null && file.isFile && file.length() > 0) {
        emit("audio", "path" to file.absolutePath, "size" to file.length(), "mime" to "audio/mp4")
      } else {
        emit("audio", "path" to "", "size" to 0, "mime" to "audio/mp4")
      }
    }
  }

  private fun pushRms(bytes: ByteArray, read: Int) {
    val now = System.currentTimeMillis()
    if (now - lastRmsAt < 110) return
    lastRmsAt = now
    val pcm = ByteBuffer.wrap(bytes, 0, read).order(ByteOrder.LITTLE_ENDIAN)
    var sum = 0.0
    val count = read / 2
    for (index in 0 until count) { val value = pcm.short.toDouble() / 32768.0; sum += value * value }
    val rms = sqrt(sum / maxOf(1, count))
    emit("rms", "rms" to (20 * Math.log10(maxOf(rms, 1e-6))))
  }

  private fun finishSession(keepAudio: Boolean) {
    if (!running) {
      if (!keepAudio) audioFile?.delete()
      emit("state", "listening" to false)
      if (!keepAudio) emit("audio", "path" to "", "size" to 0, "mime" to "audio/mp4")
      return
    }
    running = false
    if (!keepAudio) {
      val file = audioFile
      worker?.let { thread ->
        Thread({
          try { thread.join(4000) } catch (_: InterruptedException) { /* 忽略 */ }
          try { file?.delete() } catch (_: Exception) { /* 已删 */ }
        }, "ziliaoku-asr-discard").start()
      }
    }
  }

  fun release() {
    running = false
    try { worker?.join(1500) } catch (_: InterruptedException) { /* 忽略 */ }
    worker = null
    try { stream?.release() } catch (_: Exception) { /* 已释放 */ }
    stream = null
    try { recognizer?.release() } catch (_: Exception) { /* 已释放 */ }
    recognizer = null
  }

  /** PCM → AAC/m4a。录音一小时也只有十几 MB，比 WAV 省得多。 */
  private class AacEncoder(private val output: File) {
    private val mime = MediaFormat.MIMETYPE_AUDIO_AAC
    private val codec: MediaCodec = MediaCodec.createEncoderByType(mime)
    private val muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    private var track = -1
    private var started = false
    private var failed = false
    private val info = MediaCodec.BufferInfo()

    init {
      val format = MediaFormat.createAudioFormat(mime, SAMPLE_RATE, 1).apply {
        setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        setInteger(MediaFormat.KEY_BIT_RATE, 32000)
        setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
      }
      codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()
    }

    fun write(bytes: ByteArray, length: Int, fedSamples: Long) {
      if (failed) return
      try {
        val index = codec.dequeueInputBuffer(10000)
        if (index >= 0) {
          val buffer: ByteBuffer = codec.getInputBuffer(index) ?: return
          buffer.clear()
          buffer.put(bytes, 0, length)
          codec.queueInputBuffer(index, 0, length, fedSamples * 1_000_000L / SAMPLE_RATE, 0)
        }
        drain(false)
      } catch (_: Exception) { failed = true }
    }

    private fun drain(endOfStream: Boolean) {
      val deadline = System.currentTimeMillis() + 3000
      while (true) {
        val index = codec.dequeueOutputBuffer(info, if (endOfStream) 10000 else 0)
        if (index == MediaCodec.INFO_TRY_AGAIN_LATER) {
          if (!endOfStream || System.currentTimeMillis() > deadline) return
          continue
        }
        if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          track = muxer.addTrack(codec.outputFormat)
          muxer.start()
          started = true
          continue
        }
        if (index < 0) return
        val buffer = codec.getOutputBuffer(index)
        if (buffer != null && started && info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
          buffer.position(info.offset)
          buffer.limit(info.offset + info.size)
          muxer.writeSampleData(track, buffer, info)
        }
        codec.releaseOutputBuffer(index, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
      }
    }

    fun finish(): File? {
      try {
        if (!failed) {
          val index = codec.dequeueInputBuffer(20000)
          if (index >= 0) codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
          drain(true)
        }
      } catch (_: Exception) { /* 收尾失败也要把文件交出去 */ }
      try { codec.stop() } catch (_: Exception) { /* 已停 */ }
      try { codec.release() } catch (_: Exception) { /* 已释放 */ }
      try { if (started) muxer.stop() } catch (_: Exception) { /* 没写过样本 */ }
      try { muxer.release() } catch (_: Exception) { /* 已释放 */ }
      return if (output.isFile && output.length() > 0) output else null
    }
  }

  private fun emit(type: String, vararg pairs: Pair<String, Any?>) {
    val webView = webViewProvider() ?: return
    val payload = JSONObject().put("type", type)
    for ((key, value) in pairs) payload.put(key, value ?: JSONObject.NULL)
    val script = "window.__nativeAsrEvent && window.__nativeAsrEvent($payload);"
    main.post { webView.evaluateJavascript(script, null) }
  }
}