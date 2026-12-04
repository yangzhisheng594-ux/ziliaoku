package com.ziliaoku.app

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import android.Manifest
import android.webkit.ConsoleMessage
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebSettings
import android.content.pm.PackageManager
import android.widget.Toast
import android.os.SystemClock
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import android.provider.OpenableColumns
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override val handleBackNavigation = false
  private var lastBack = 0L
  private var webViewRef: WebView? = null
  private var nativeAsr: NativeAsr? = null
  private var localAsr: LocalAsr? = null
  private var speakerDiarizer: SpeakerDiarizer? = null
  private val incoming = mutableMapOf<String, PendingImport>()
  private val exports = mutableMapOf<String, File>()
  data class PendingImport(val file: File, val mime: String, val hash: String)
  inner class ImportBridge {
    @JavascriptInterface fun beginExport(name: String): String {
      val id = java.util.UUID.randomUUID().toString()
      val directory = File(cacheDir, "exports/$id").apply { mkdirs() }
      synchronized(exports) { exports[id] = File(directory, name.replace(Regex("[/\\\\]"), "_").takeLast(180)) }
      return id
    }
    @JavascriptInterface fun exportChunk(id: String, data: String) { synchronized(exports) { exports[id]?.appendBytes(Base64.decode(data, Base64.DEFAULT)) } }
    @JavascriptInterface fun openExport(id: String) {
      val file = synchronized(exports) { exports.remove(id) } ?: return
      runOnUiThread {
        val uri = androidx.core.content.FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
        val extension = file.extension.lowercase()
        // MimeTypeMap 对 Office 扩展名经常返回 null，落到 octet-stream 就没有应用认领，选择器里自然看不到 WPS
        val mime = when (extension) {
          "doc" -> "application/msword"
          "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          "xls" -> "application/vnd.ms-excel"
          "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          "ppt" -> "application/vnd.ms-powerpoint"
          "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          "pdf" -> "application/pdf"
          "txt" -> "text/plain"
          "csv" -> "text/csv"
          else -> android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        }
        val view = Intent(Intent.ACTION_VIEW)
          .setDataAndType(uri, mime)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        // 装了 WPS 就直接交给它（微信同款）；它不接这个类型再回退到系统选择器
        try {
          startActivity(Intent(view).setPackage("cn.wps.moffice_eng"))
          return@runOnUiThread
        } catch (_: Exception) { /* 没装 WPS 或 WPS 不认这个 mime */ }
        try { startActivity(Intent.createChooser(view, "用其他应用打开")) }
        catch (error: Exception) { Toast.makeText(this@MainActivity, "没有可打开此文件的应用，装个 WPS 就行", Toast.LENGTH_LONG).show() }
      }
    }
    @JavascriptInterface fun pending(): String = synchronized(incoming) {
      JSONArray(incoming.map { (id, value) -> JSONObject().put("id", id).put("name", value.file.name).put("size", value.file.length()).put("type", value.mime).put("path", value.file.absolutePath).put("hash", value.hash) }).toString()
    }
    @JavascriptInterface fun acknowledge(id: String) { synchronized(incoming) { incoming.remove(id)?.file?.delete() } }
    @JavascriptInterface fun discard(id: String) { acknowledge(id) }
    @JavascriptInterface fun pick() { runOnUiThread {
      val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        type = "*/*"
        addCategory(Intent.CATEGORY_OPENABLE)
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        // 直接定位到内部存储根目录，用户可以完整浏览所有目录，而不是只能看“最近”
        putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, android.provider.DocumentsContract.buildRootUri("com.android.externalstorage.documents", "primary"))
      }
      launchActivityForResult(picker) { result -> result?.data?.let { acceptFiles(it) } }
    } }
  }
  inner class BuildBridge {
    /** 给前端做「安装包 vs 界面」自检：更新后如果还显示旧版本，能立刻看出是缓存还是装错包。 */
    @JavascriptInterface fun info(): String {
      val pkg = packageManager.getPackageInfo(packageName, 0)
      val code = if (android.os.Build.VERSION.SDK_INT >= 28) pkg.longVersionCode else @Suppress("DEPRECATION") pkg.versionCode.toLong()
      return JSONObject()
        .put("packageName", packageName)
        .put("versionName", pkg.versionName ?: "")
        .put("versionCode", code)
        .put("firstInstallTime", pkg.firstInstallTime)
        .put("lastUpdateTime", pkg.lastUpdateTime)
        .toString()
    }

    /** 覆盖安装后 WebView 可能还端着旧 index.html 的缓存，这里强制清一次并重载。 */
    @JavascriptInterface fun clearWebCache() {
      runOnUiThread {
        webViewRef?.clearCache(true)
        webViewRef?.settings?.cacheMode = WebSettings.LOAD_NO_CACHE
        webViewRef?.reload()
      }
    }
  }

  private fun acceptFiles(data: Intent) {
    val uris = mutableListOf<Uri>()
    data.clipData?.let { clip -> for (index in 0 until clip.itemCount) uris.add(clip.getItemAt(index).uri) }
    data.data?.let { uris.add(it) }
    @Suppress("DEPRECATION")
    if (data.action == Intent.ACTION_SEND) data.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris.add(it) }
    @Suppress("DEPRECATION")
    if (data.action == Intent.ACTION_SEND_MULTIPLE) data.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris.addAll(it) }
    Thread {
      for (uri in uris.distinct()) {
        if (uri.scheme != "content") continue
        try {
          var name = "资料"
          contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor -> if (cursor.moveToFirst()) name = cursor.getString(0) }
          val id = java.util.UUID.randomUUID().toString()
          val directory = File(cacheDir, "imports/$id").apply { mkdirs() }
          val file = File(directory, name.replace(Regex("[/\\\\]"), "_"))
          val digest = java.security.MessageDigest.getInstance("SHA-256")
          contentResolver.openInputStream(uri)?.use { input ->
            java.security.DigestInputStream(input, digest).use { hashed ->
              file.outputStream().use { output -> hashed.copyTo(output) }
            }
          } ?: continue
          val hash = digest.digest().joinToString("") { "%02x".format(it) }
          // 很多相册/文件管理器不给类型（返回 null 或 octet-stream），照片就被前端当文本渲染成乱码。
          // 这里先拿 provider 的声明，再按后缀兜一层。
          val declared = contentResolver.getType(uri)
          val byExtension = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
          val mime = when {
            declared != null && declared != "application/octet-stream" -> declared
            byExtension != null -> byExtension
            else -> "application/octet-stream"
          }
          synchronized(incoming) { incoming[id] = PendingImport(file, mime, hash) }
        } catch (error: Exception) { runOnUiThread { Toast.makeText(this, "无法读取分享文件", Toast.LENGTH_LONG).show() } }
      }
    }.start()
  }
  /**
   * WebView 默认不允许网页拿麦克风：不实现 onPermissionRequest 时 getUserMedia 一定抛
   * NotAllowedError，前端只能统一报「被其他应用占用」——用户看到的假故障就是这么来的。
   * 这里只放行麦克风/摄像头，其余请求（含文件选择）原样交给 Tauri 原来的 client，
   * 保证 <input type="file"> 还能正常弹系统选择器。
   */
  private class MicPermissionClient(private val activity: MainActivity, private val delegate: WebChromeClient?) : WebChromeClient() {
    override fun onPermissionRequest(request: PermissionRequest) {
      val allowed = request.resources.filter {
        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
      }
      if (allowed.isEmpty()) { request.deny(); return }
      // 麦克风权限只在用户真的开始录音时才申请（不再一打开 App 就弹系统授权框）。
      // 这一次网页请求先拒绝，同时把系统授权框弹出来；用户同意后再点一次开始即可。
      // 注意：这是嵌套类（非 inner），拿不到 this@MainActivity，必须显式传 activity 进来。
      if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in allowed &&
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        request.deny()
        activity.ensureMicPermission()
        return
      }
      request.grant(allowed.toTypedArray())
    }
    override fun onShowFileChooser(webView: WebView?, callback: ValueCallback<Array<Uri>>?, params: FileChooserParams?): Boolean =
      delegate?.onShowFileChooser(webView, callback, params) ?: false
    override fun onConsoleMessage(message: ConsoleMessage?): Boolean =
      if (delegate != null) delegate.onConsoleMessage(message) else super.onConsoleMessage(message)
  }

  private fun ensureMicPermission() {
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 4211)
    }
  }

  override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); acceptFiles(intent) }
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    // 覆盖安装后最怕 WebView 还端着旧 index.html；内嵌资源直接禁用缓存，启动即是最新包内容
    webView.settings.cacheMode = WebSettings.LOAD_NO_CACHE
    webView.settings.mediaPlaybackRequiresUserGesture = false
    webView.webChromeClient = MicPermissionClient(this, webView.webChromeClient)
    webView.clearCache(true)
    // 版本变了再补一次「清缓存 + 重载」，防止首次加载抢在设置生效之前读了旧资源
    val installedVersion = packageManager.getPackageInfo(packageName, 0).versionName ?: ""
    val prefs = getSharedPreferences("ziliaoku", MODE_PRIVATE)
    if (prefs.getString("seenVersion", "") != installedVersion) {
      prefs.edit().putString("seenVersion", installedVersion).apply()
      webView.postDelayed({
        webView.clearCache(true)
        webView.reload()
      }, 200)
    }
    webView.addJavascriptInterface(BuildBridge(), "BuildInfo")
    // 自带离线模型优先：国产 ROM 没有系统语音服务时，系统 SpeechRecognizer 直接不可用，
    // 以前这里只能显示「无系统语音服务」，录音等于废的。模型在包里就永远走本机引擎。
    val local = LocalAsr(this) { webViewRef }
    if (local.isAvailable()) {
      localAsr = local
      webView.addJavascriptInterface(local.Bridge(), "NativeAsr")
    } else {
      val asr = NativeAsr(this) { webViewRef }
      nativeAsr = asr
      webView.addJavascriptInterface(asr.Bridge(), "NativeAsr")
    }
    // 说话人分离：录音结束后单独跑，不参与实时识别。模型在包里才挂这个桥。
    val diarizer = SpeakerDiarizer(this) { webViewRef }
    if (diarizer.isAvailable()) {
      speakerDiarizer = diarizer
      webView.addJavascriptInterface(diarizer.Bridge(), "NativeDiarization")
    }
    // 系统栏高度交给前端做布局（CSS 变量 --safe-top），避免 WebView padding 与 fixed 元素互相打架
    val rootView = findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(rootView) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val topDp = (bars.top / resources.displayMetrics.density).toInt()
      val bottomDp = (bars.bottom / resources.displayMetrics.density).toInt()
      webView.post { webView.evaluateJavascript("window.__safeInsets && window.__safeInsets($topDp, $bottomDp)", null) }
      insets
    }
    ViewCompat.requestApplyInsets(rootView)
    webView.addJavascriptInterface(ImportBridge(), "LibraryImport")
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.libraryBack ? window.libraryBack() : true") { handled ->
          if (handled == "true") { lastBack = 0L; return@evaluateJavascript }
          val now = SystemClock.elapsedRealtime()
          if (lastBack != 0L && now - lastBack < 1800) finish()
          else { lastBack = now; Toast.makeText(this@MainActivity, "再返回一次退出", Toast.LENGTH_SHORT).show() }
        }
      }
    })
  }
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    acceptFiles(intent)
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    nativeAsr?.onPermissionResult(requestCode, grantResults)
    localAsr?.onPermissionResult(requestCode, grantResults)
  }

  override fun onDestroy() {
    nativeAsr?.release()
    nativeAsr = null
    localAsr?.release()
    localAsr = null
    speakerDiarizer?.release()
    speakerDiarizer = null
    webViewRef = null
    super.onDestroy()
  }
}



