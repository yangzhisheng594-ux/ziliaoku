package com.k2fsa.sherpa.onnx

import android.content.res.AssetManager

/**
 * 说话人分离的 Kotlin 封装。
 *
 * 为什么自己写：项目里用的 sherpa-onnx.aar 是从老版本打的包，JNI 层（libsherpa-onnx-jni.so）
 * 已经导出了 Java_com_k2fsa_sherpa_onnx_OfflineSpeakerDiarization_* 全部符号，
 * 但 classes.jar 里没带对应的 Kotlin 类，直接 import 会编译不过。
 * 这里按官方 kotlin-api/OfflineSpeakerDiarization.kt 原样补齐，字段名必须与
 * jni/offline-speaker-diarization.cc 里 GetFieldID 读的名字一致，改一个字母就崩。
 *
 * 对应 so 的构造签名：OfflineSpeakerDiarizationSegment(FFIF)V → start/end/speaker/confidence。
 */

data class OfflineSpeakerSegmentationPyannoteModelConfig(
  var model: String = "",
  var windowShiftRatio: Float = 0.1f,
)

data class OfflineSpeakerSegmentationModelConfig(
  var pyannote: OfflineSpeakerSegmentationPyannoteModelConfig = OfflineSpeakerSegmentationPyannoteModelConfig(),
  var numThreads: Int = 1,
  var debug: Boolean = false,
  var provider: String = "cpu",
)

/** 声纹提取器配置。只被说话人分离内部读取，本身不单独建对象。 */
data class SpeakerEmbeddingExtractorConfig(
  var model: String = "",
  var numThreads: Int = 1,
  var debug: Boolean = false,
  var provider: String = "cpu",
)

data class FastClusteringConfig(
  var numClusters: Int = -1,
  var threshold: Float = 0.5f,
  var computeConfidence: Boolean = false,
)

data class OfflineSpeakerDiarizationConfig(
  var segmentation: OfflineSpeakerSegmentationModelConfig = OfflineSpeakerSegmentationModelConfig(),
  var embedding: SpeakerEmbeddingExtractorConfig = SpeakerEmbeddingExtractorConfig(),
  var clustering: FastClusteringConfig = FastClusteringConfig(),
  var minDurationOn: Float = 0.2f,
  var minDurationOff: Float = 0.5f,
)

/**
 * 一个说话人片段。
 *
 * 注意只有 3 个字段：so 里的构造签名是 `(FFI)V`。
 * 官方 master 上的 Kotlin 源码已经加了第 4 个字段 `confidence`（签名 `(FFIF)V`），
 * 直接照抄会在 JNI `GetMethodID` 处拿不到构造方法，报 `mid == null` 然后 SIGABRT。
 * 这个包里的 so 是加 confidence 之前的版本，字段数必须按 so 来。
 */
data class OfflineSpeakerDiarizationSegment(
  /** 秒 */
  val start: Float,
  /** 秒 */
  val end: Float,
  /** 说话人编号，从 0 开始 */
  val speaker: Int,
)

class OfflineSpeakerDiarization(
  assetManager: AssetManager? = null,
  val config: OfflineSpeakerDiarizationConfig,
) {
  private var ptr: Long

  init {
    ptr = if (assetManager != null) {
      newFromAsset(assetManager, config)
    } else {
      newFromFile(config)
    }
    require(ptr != 0L) {
      "Invalid OfflineSpeakerDiarizationConfig: failed to create native OfflineSpeakerDiarization"
    }
  }

  protected fun finalize() {
    if (ptr != 0L) {
      delete(ptr)
      ptr = 0
    }
  }

  fun release() = finalize()

  /** 只有 clustering 字段生效，其余忽略。 */
  fun setConfig(config: OfflineSpeakerDiarizationConfig) = setConfig(ptr, config)

  fun sampleRate() = getSampleRate(ptr)

  fun process(samples: FloatArray) = process(ptr, samples)

  /**
   * 带进度回调：返回非 0 表示中断。
   * 长音频几十秒才跑完，没进度用户会以为卡死。
   */
  fun processWithCallback(
    samples: FloatArray,
    callback: (numProcessedChunks: Int, numTotalChunks: Int, arg: Long) -> Int,
    arg: Long = 0,
  ) = processWithCallback(ptr, samples, callback, arg)

  private external fun delete(ptr: Long)

  private external fun newFromAsset(
    assetManager: AssetManager,
    config: OfflineSpeakerDiarizationConfig,
  ): Long

  private external fun newFromFile(
    config: OfflineSpeakerDiarizationConfig,
  ): Long

  private external fun setConfig(ptr: Long, config: OfflineSpeakerDiarizationConfig)

  private external fun getSampleRate(ptr: Long): Int

  private external fun process(
    ptr: Long,
    samples: FloatArray,
  ): Array<OfflineSpeakerDiarizationSegment>

  private external fun processWithCallback(
    ptr: Long,
    samples: FloatArray,
    callback: (numProcessedChunks: Int, numTotalChunks: Int, arg: Long) -> Int,
    arg: Long,
  ): Array<OfflineSpeakerDiarizationSegment>

  companion object {
    init {
      System.loadLibrary("sherpa-onnx-jni")
    }
  }
}
