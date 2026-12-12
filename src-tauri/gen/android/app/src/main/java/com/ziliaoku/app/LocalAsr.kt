package com.ziliaoku.app

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioPlaybackCaptureConfiguration
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.media.projection.MediaProjectionConfig
import android.os.Build
import android.util.Log
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt

/**
 * 手机上的离线录音转写：自带模型，不依赖任何系统语音服务。
 *
 * 之前手机版走系统 SpeechRecognizer，国产 ROM 上没有 Google 语音服务时
 * isRecognitionAvailable() 直接 false，界面只能显示「无系统语音服务」，录音等于废的。
 * 这里把 sherpa-onnx 的中文流式 zipformer 模型打进 APK assets，
 * 自己开 AudioRecord 采音：一路喂识别，一路编码成 m4a，麦克风只有一个占用者。
 *
 * 线程模型（0.8.14 起分开，之前挤在一条线程上）：
 *   - 采集线程：开麦 → 写 AAC → 把 PCM 丢进队列。只做轻活，永远不被模型拖住。
 *   - 解码线程：加载模型（200 多 MB，手机上要好几秒）→ 从队列取 PCM 喂识别。
 *   以前是「先加载模型，再开麦」，首次点开始后的前十几秒既没录音也没转写，
 *   用户对着手机说话一个字都不出——这就是「根本没法用」的直接原因。
 *
 * 与 WebView 的约定（见 src/lib/nativeAsr.ts）：
 *   JS → 原生：isAvailable() / engineName() / isEngineReady() / warmup()
 *              start() / pause() / resume() / stop() / cancel()
 *              audioChunk(path, offset, length) / audioDelete(path)
 *   原生 → JS：window.__nativeAsrEvent({ type: partial|final|rms|state|audio|error|permission|engine })
 */
class LocalAsr(private val activity: Activity, private val webViewProvider: () -> WebView?) {
  companion object {
    const val PERMISSION_CODE = 4212
    /** 内录（播放捕获）的系统授权请求码，由 MainActivity.onActivityResult 转回来 */
    const val PROJECTION_CODE = 4213
    private const val SAMPLE_RATE = 16000
    /** 播放捕获按 48k 开，再线性重采样到 16k——直接要 16k 很多机型初始化会失败 */
    private const val PLAYBACK_RATE = 48000
    private const val ASSET_DIR = "asr"
    private const val CHUNK_FRAMES = 1600 // 100ms
    /** 采集缓冲 2 秒：系统调度抖一下，不会把还没读走的音频冲掉（以前只有 400ms） */
    private const val CAPTURE_BUFFER_SECONDS = 2
    /** 等解码的音频最多攒 30 秒；手机慢到积压超过这个数就丢最旧的，不然延迟只会越滚越大 */
    private const val MAX_QUEUE_SECONDS = 30
    private const val QUEUE_CHUNKS = MAX_QUEUE_SECONDS * 10
    /** 停止后等解码线程把积压和最后半句处理完的上限 */
    private const val DECODE_JOIN_MS = 20_000L
  }

  private val main = Handler(Looper.getMainLooper())

  @Volatile private var recognizer: OnlineRecognizer? = null
  @Volatile private var stream: OnlineStream? = null
  @Volatile private var running = false
  @Volatile private var paused = false
  private val engineLoading = AtomicBoolean(false)
  private var worker: Thread? = null
  private var decoder: Thread? = null
  /** 采集 → 解码 之间的 PCM 队列，每块 100ms */
  private val pending = LinkedBlockingQueue<ByteArray>(QUEUE_CHUNKS)
  private var audioFile: File? = null
  /**
   * 采集时顺手落一份裸 PCM（16k / 16bit / mono）。
   * 说话人分离要拿整段波形做聚类，而 m4a 是 AAC 有损压缩、还得再开一个解码器，
   * 不如录的时候多写一份。30 分钟约 57MB，分完轨就删。
   */
  private var pcmFile: File? = null
  private var lastRmsAt = 0L

  // ---- 手机内录：AudioPlaybackCapture + MediaProjection ----
  private val projectionManager by lazy { activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager }
  private var projection: MediaProjection? = null
  @Volatile private var captureSystem = false
  private var silenceMs = 0
  private var warnedSilence = false

  /** 模型在包里就算可用；有没有系统语音服务与此无关。 */
  fun isAvailable(): Boolean = try {
    val names = activity.assets.list(ASSET_DIR) ?: emptyArray()
    names.contains("encoder.int8.onnx") && names.contains("decoder.onnx") && names.contains("joiner.int8.onnx") && names.contains("tokens.txt")
  } catch (_: Exception) { false }

  fun onPermissionResult(requestCode: Int, grantResults: IntArray) {
    if (requestCode != PERMISSION_CODE) return
    val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
    emit("permission", "granted" to granted)
    if (granted) { beginSession(); return }
    captureSystem = false
    emit("error", "code" to 27, "message" to "没有麦克风权限，内录也用不了")
  }

  /**
   * MainActivity.onActivityResult 转回来。
   * Android 14 起：先把 mediaProjection 类型的前台服务跑起来，再取 MediaProjection，否则抛 SecurityException。
   */
  fun onProjectionResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
    if (requestCode != PROJECTION_CODE) return false
    if (resultCode != Activity.RESULT_OK || data == null) {
      emit("capture", "granted" to false, "message" to "没有授权内录")
      return true
    }
    try {
      RecordForegroundService.start(activity, true)
      val created = projectionManager.getMediaProjection(resultCode, data)
        ?: throw IllegalStateException("授权已失效")
      created.registerCallback(object : MediaProjection.Callback() {
        override fun onStop() {
          projection = null
          if (captureSystem && running) {
            emit("error", "code" to 26, "message" to "系统收回了内录授权")
            main.post { finishSession(true) }
          }
        }
      }, main)
      projection = created
      Log.i("ZlkAsr", "projection granted")
      emit("capture", "granted" to true)
    } catch (error: Throwable) {
      Log.e("ZlkAsr", "projection failed: " + error.message)
      emit("capture", "granted" to false, "message" to (error.message ?: "内录授权失败"))
    }
    return true
  }
  inner class Bridge {
    @JavascriptInterface fun isAvailable(): Boolean = this@LocalAsr.isAvailable()
    @JavascriptInterface fun engineName(): String = "本机离线识别"
    @JavascriptInterface fun isEngineReady(): Boolean = recognizer != null

    /**
     * 进录音页就先把模型读进内存，别等用户点了「开始」再让他干等。
     * 已经加载过或在加载中就什么都不做。
     */
    @JavascriptInterface fun warmup() {
      if (recognizer != null || engineLoading.get()) return
      Thread({ ensureRecognizer() }, "ziliaoku-asr-warmup").start()
    }

    @JavascriptInterface fun requestPermission(): Boolean {
      if (hasPermission()) return true
      main.post { ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_CODE) }
      return false
    }

    @JavascriptInterface fun start() {
      main.post {
        captureSystem = false
        if (!hasPermission()) {
          emit("permission-needed")
          ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_CODE)
          return@post
        }
        beginSession()
      }
    }

    /** 内录是否可用：Android 10（Q）起才有 AudioPlaybackCapture */
    @JavascriptInterface fun isCaptureSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    /** 已经拿到系统内录授权没有 */
    @JavascriptInterface fun isCaptureReady(): Boolean = projection != null

    /** 拉起系统「允许录制或投放屏幕」对话框；授权后 isCaptureReady() 变 true */
    @JavascriptInterface fun requestCapture(): Boolean {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
      main.post {
        try {
          // Android 14 起默认会先让人选「单个应用」，选完还要再确认，绕。指定「整个屏幕」直接一步同意，
          // 抓的是全局播放声音，切哪个 App 都有声。
          val intent = if (Build.VERSION.SDK_INT >= 34) {
            projectionManager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
          } else {
            projectionManager.createScreenCaptureIntent()
          }
          activity.startActivityForResult(intent, PROJECTION_CODE)
        } catch (error: Throwable) {
          emit("capture", "granted" to false, "message" to "这台手机不支持内录授权")
        }
      }
      return true
    }

    /** 内录会话：先 requestCapture 拿到授权，再调这个 */
    @JavascriptInterface fun startSystem() {
      main.post {
        if (projection == null) { emit("error", "code" to 24, "message" to "还没拿到内录授权"); return@post }
        captureSystem = true
        // 播放捕获也走 AudioRecord，一样要 RECORD_AUDIO；没授权就先要权限，授权回来再接上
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

  /** 点了开始：麦克风和编码立刻起来，模型加载交给解码线程，开头一个字都不会丢。 */
  private fun beginSession() {
    if (running) return
    if (!isAvailable()) { emit("error", "code" to 20, "message" to "本机识别模型缺失"); return }
    val directory = File(activity.filesDir, "recordings").apply { mkdirs() }
    val stamp = System.currentTimeMillis()
    audioFile = File(directory, "rec-$stamp.m4a")
    pcmFile = File(directory, "rec-$stamp.pcm")
    paused = false
    running = true
    // 先把前台服务拉起来再开麦：锁屏/切后台时系统不会把采音线程当后台进程掐掉
    RecordForegroundService.start(activity, captureSystem)
    pending.clear()
    emit("state", "listening" to true)
    val decode = Thread({ runDecode() }, "ziliaoku-local-asr-decode")
    decoder = decode
    decode.start()
    val capture = Thread({ runCapture() }, "ziliaoku-local-asr-capture")
    worker = capture
    capture.start()
  }

  /**
   * 加载模型。预热线程和解码线程都可能进来，用 CAS 保证只加载一次；
   * 后来者等先来的加载完，不会各自再读一份 200 多 MB。
   */
  private fun ensureRecognizer(): Boolean {
    recognizer?.let { return true }
    if (!engineLoading.compareAndSet(false, true)) {
      while (engineLoading.get()) {
        try { Thread.sleep(50) } catch (_: InterruptedException) { return recognizer != null }
      }
      return recognizer != null
    }
    emit("engine", "state" to "loading")
    return try {
      val cores = Runtime.getRuntime().availableProcessors()
      val config = OnlineRecognizerConfig(
        featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
        modelConfig = OnlineModelConfig(
          // 流式识别换成中文 zipformer transducer（2025-06-30 int8）：
          // 同体积档里比 paraformer int8 准一档，仍是边说边出字，模型还小 66MB。
          transducer = OnlineTransducerModelConfig(
            encoder = "$ASSET_DIR/encoder.int8.onnx",
            decoder = "$ASSET_DIR/decoder.onnx",
            joiner = "$ASSET_DIR/joiner.int8.onnx",
          ),
          tokens = "$ASSET_DIR/tokens.txt",
          modelType = "zipformer2",
          // 八核给四线程，四核给两线程：解码追得上实时，又不和界面抢成一团
          numThreads = (cores / 2).coerceIn(2, 4),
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
      Log.e("ZlkAsr", "engine init failed: " + error.message, error)
      emit("error", "code" to 21, "message" to "本机识别引擎启动失败")
      emit("engine", "state" to "failed")
      false
    } finally {
      engineLoading.set(false)
    }
  }

  /**
   * 采集线程：一路 AAC、一路队列。
   * 两种源：麦克风（VOICE_RECOGNITION）和手机内录（AudioPlaybackCapture，抓其他 App 的播放声音）。
   * 内录固定按 48k 开，再重采样到 16k 喂识别——sherpa 只认 16k。
   */
  private fun runCapture() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    var record: AudioRecord? = null
    var encoder: AacEncoder? = null
    var pcmOut: java.io.OutputStream? = null
    val useSystem = captureSystem && projection != null
    val rate = if (useSystem) PLAYBACK_RATE else SAMPLE_RATE
    try {
      val minBuffer = AudioRecord.getMinBufferSize(
        rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
      )
      val bufferSize = maxOf(minBuffer, rate * 2 * CAPTURE_BUFFER_SECONDS)
      record = if (useSystem) {
        buildPlaybackRecord(projection!!, rate, bufferSize)
      } else {
        AudioRecord(
          MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufferSize,
        )
      }
      if (record.state != AudioRecord.STATE_INITIALIZED) {
        emit("error", "code" to 22, "message" to if (useSystem) "内录打不开" else "麦克风打不开")
        running = false
        return
      }
      encoder = audioFile?.let { AacEncoder(it) }
      pcmOut = try { pcmFile?.outputStream()?.buffered(64 * 1024) } catch (_: Exception) { null }
      record.startRecording()
      Log.i("ZlkAsr", "capture start system=" + useSystem + " rate=" + rate + " state=" + record.state)
      val bytes = ByteArray(rate / 10 * 2) // 100ms
      var fedSamples = 0L
      while (running) {
        val read = record.read(bytes, 0, bytes.size)
        if (read <= 0) {
          if (read < 0) { try { Thread.sleep(10) } catch (_: InterruptedException) { break } }
          continue
        }
        if (paused) continue
        val pcm16 = if (useSystem) resampleTo16k(bytes, read) else bytes
        val pcmLen = if (useSystem) pcm16.size else read
        if (pcmLen < 2) continue
        encoder?.write(pcm16, pcmLen, fedSamples)
        try { pcmOut?.write(pcm16, 0, pcmLen) } catch (_: Exception) { pcmOut = null }
        fedSamples += pcmLen / 2
        pushRms(pcm16, pcmLen)
        if (useSystem) watchSilence(pcm16, pcmLen)
        val chunk = pcm16.copyOf(pcmLen)
        // 解码追不上就丢最旧的一段：宁可少识别几秒，也不能让采集停下来
        while (!pending.offer(chunk)) { if (pending.poll() == null) break }
      }
    } catch (error: Throwable) {
      emit("error", "code" to 23, "message" to "录音中断")
    } finally {
      try { record?.stop() } catch (_: Exception) { /* 已停 */ }
      try { record?.release() } catch (_: Exception) { /* 已释放 */ }
      try { pcmOut?.flush(); pcmOut?.close() } catch (_: Exception) { /* 写盘失败就放弃这份 PCM */ }
      val file = encoder?.finish()
      try { decoder?.join(DECODE_JOIN_MS) } catch (_: InterruptedException) { /* 收尾不等了 */ }
      emit("state", "listening" to false)
      if (file != null && file.isFile && file.length() > 0) {
        emit(
          "audio",
          "path" to file.absolutePath,
          "size" to file.length(),
          "mime" to "audio/mp4",
          "pcmPath" to (pcmFile?.takeIf { it.isFile }?.absolutePath ?: ""),
        )
      } else {
        emit("audio", "path" to "", "size" to 0, "mime" to "audio/mp4", "pcmPath" to "")
      }
    }
  }

  /** 内录专用：AudioRecord 走播放捕获配置，只收 USAGE_MEDIA/GAME/UNKNOWN 这几种播放声音。 */
  private fun buildPlaybackRecord(proj: MediaProjection, rate: Int, bufferSize: Int): AudioRecord {
    val config = AudioPlaybackCaptureConfiguration.Builder(proj)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
      .addMatchingUsage(AudioAttributes.USAGE_GAME)
      .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
      .build()
    return AudioRecord.Builder()
      .setAudioPlaybackCaptureConfig(config)
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(rate)
          .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
          .build(),
      )
      .setBufferSizeInBytes(bufferSize)
      .build()
  }

  /** 48k → 16k 单声道 int16 线性插值。 */
  private fun resampleTo16k(bytes: ByteArray, read: Int): ByteArray {
    val inCount = read / 2
    if (inCount < 2) return ByteArray(0)
    val src = ByteBuffer.wrap(bytes, 0, read).order(ByteOrder.LITTLE_ENDIAN)
    val outCount = inCount * SAMPLE_RATE / PLAYBACK_RATE
    if (outCount < 2) return ByteArray(0)
    val out = ByteArray(outCount * 2)
    val dst = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
    for (index in 0 until outCount) {
      val pos = index.toDouble() * PLAYBACK_RATE / SAMPLE_RATE
      val base = pos.toInt().coerceIn(0, inCount - 2)
      val frac = pos - base
      val a = src.getShort(base * 2).toDouble()
      val b = src.getShort((base + 1) * 2).toDouble()
      dst.putShort((a + (b - a) * frac).toInt().toShort())
    }
    return out
  }

  /**
   * 内录连续 4 秒全静音：多半是目标 App 禁止了声音捕获（Android 的 per-app 限制，改不了）。
   * 明说出来，别让用户以为识别坏了。
   */
  private fun watchSilence(bytes: ByteArray, read: Int) {
    var peak = 0
    val count = read / 2
    val buffer = ByteBuffer.wrap(bytes, 0, read).order(ByteOrder.LITTLE_ENDIAN)
    for (index in 0 until count) {
      val value = kotlin.math.abs(buffer.getShort(index * 2).toInt())
      if (value > peak) peak = value
    }
    if (peak < 40) {
      silenceMs += 100
      if (silenceMs >= 4000 && !warnedSilence) {
        warnedSilence = true
        emit("error", "code" to 25, "message" to "抓不到声音：目标应用可能禁止内录，或授权时只选了个别应用")
      }
    } else {
      if (silenceMs > 0) Log.i("ZlkAsr", "sound detected peak=" + peak)
      silenceMs = 0
    }
  }
  /** 解码线程：加载模型 → 从队列取 PCM 喂识别。录音结束后把队列清空、把最后半句定稿再退。 */
  private fun runDecode() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
    var localStream: OnlineStream? = null
    try {
      val ok = ensureRecognizer()
      val engine = recognizer
      if (ok && engine != null) {
        localStream = engine.createStream()
        stream = localStream
      }
      while (true) {
        // 录音进行中：最多等 200ms 再看一眼 running；录音已结束：把剩下的全部消化掉再退
        val chunk = if (running) pending.poll(200, TimeUnit.MILLISECONDS) else pending.poll()
        if (chunk == null) {
          if (!running) break
          continue
        }
        if (engine != null && localStream != null) feed(engine, localStream, chunk, chunk.size)
      }
      // 收尾：把嘴里最后半句定稿
      if (engine != null && localStream != null) {
        try {
          localStream.inputFinished()
          while (engine.isReady(localStream)) engine.decode(localStream)
          val tail = engine.getResult(localStream).text.trim()
          if (tail.isNotEmpty()) emit("final", "text" to tail)
        } catch (_: Exception) { /* 引擎已释放 */ }
      }
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    } catch (_: Throwable) {
      emit("error", "code" to 23, "message" to "识别中断")
    } finally {
      try { localStream?.release() } catch (_: Exception) { /* 已释放 */ }
      stream = null
    }
  }

  private fun feed(engine: OnlineRecognizer, localStream: OnlineStream, bytes: ByteArray, length: Int) {
    val floats = FloatArray(length / 2)
    val pcm = ByteBuffer.wrap(bytes, 0, length).order(ByteOrder.LITTLE_ENDIAN)
    for (index in floats.indices) floats[index] = pcm.short.toFloat() / 32768f
    localStream.acceptWaveform(floats, SAMPLE_RATE)
    while (engine.isReady(localStream)) engine.decode(localStream)
    val endpoint = engine.isEndpoint(localStream)
    val text = engine.getResult(localStream).text.trim()
    if (text.isNotEmpty()) emit(if (endpoint) "final" else "partial", "text" to text)
    if (endpoint) engine.reset(localStream)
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
    // 不管走哪条分支，录音结束了前台服务都要收，否则通知栏会一直挂着「正在录音」
    // 先把标记清掉再 stop()：stop() 会同步回调 onStop，慢一步就会被当成「系统收回授权」
    captureSystem = false
    silenceMs = 0
    warnedSilence = false
    val closed = projection
    projection = null
    RecordForegroundService.stop(activity)
    try { closed?.stop() } catch (_: Exception) { /* 已释放 */ }
    if (!running) {
      if (!keepAudio) { audioFile?.delete() }
      emit("state", "listening" to false)
      if (!keepAudio) emit("audio", "path" to "", "size" to 0, "mime" to "audio/mp4", "pcmPath" to "")
      return
    }
    running = false
    if (!keepAudio) {
      val file = audioFile
      worker?.let { thread ->
        Thread({
          try { thread.join(4000) } catch (_: InterruptedException) { /* 忽略 */ }
          try { file?.delete() } catch (_: Exception) { /* 已删 */ }
          // pcm 不在这里删：分说话人要拿它跑聚类，删了这条录音就永远分不了。
          // 它在用户主动删录音时清（DeleteRecording → pcmDelete）。
        }, "ziliaoku-asr-discard").start()
      }
    }
  }

  fun release() {
    running = false
    captureSystem = false
    val closed = projection
    projection = null
    try { closed?.stop() } catch (_: Exception) { /* 已释放 */ }
    try { worker?.join(1500) } catch (_: InterruptedException) { /* 忽略 */ }
    try { decoder?.interrupt(); decoder?.join(3000) } catch (_: InterruptedException) { /* 忽略 */ }
    // 解码线程还活着就不碰引擎：宁可漏掉这几个对象，也不能释放它正在用的内存
    if (decoder?.isAlive != true) {
      try { stream?.release() } catch (_: Exception) { /* 已释放 */ }
      try { recognizer?.release() } catch (_: Exception) { /* 已释放 */ }
      recognizer = null
    }
    stream = null
    worker = null
    decoder = null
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

