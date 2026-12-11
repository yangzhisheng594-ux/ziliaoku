package com.ziliaoku.app

import android.os.Bundle
import android.os.Build
import com.ziliaoku.overlay.TranslatePrefs
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import android.Manifest
import android.app.Activity
import android.webkit.ConsoleMessage
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebSettings
import android.content.pm.PackageManager
import android.content.ClipboardManager
import android.content.ClipData
import android.content.Context
import android.widget.Toast
import android.os.SystemClock
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import android.provider.OpenableColumns
import android.provider.Settings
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
  /**
   * 只允许应用自己的页面调用原生桥。
   * 外部网页被加载进同一个 WebView 时，url 会变成 http/https，这里直接拒绝。
   */
  private fun trustedCaller(): Boolean {
    val current = webViewRef?.url ?: return false
    return current.startsWith("tauri://localhost") ||
      current.startsWith("http://tauri.localhost") ||
      current.startsWith("https://tauri.localhost") ||
      current.startsWith("http://localhost:1420") ||
      current.startsWith("http://127.0.0.1:1420") ||
      current.startsWith("http://localhost:4197") ||
      current.startsWith("http://127.0.0.1:4197")
  }

  private var pendingOpenPage: String? = null
  private var nativeAsr: NativeAsr? = null
  private var localAsr: LocalAsr? = null
  private var speakerDiarizer: SpeakerDiarizer? = null
  private val incoming = mutableMapOf<String, PendingImport>()
  private val exports = mutableMapOf<String, File>()
  data class PendingImport(val file: File, val mime: String, val hash: String)
  /** WebView 的 navigator.clipboard 在部分机型上静默失败，复制直接交给系统剪贴板。 */
  inner class ClipboardBridge {
    @JavascriptInterface fun copy(text: String): Boolean {
      if (!trustedCaller()) return false
      if (text.isEmpty()) return false
      return try {
        val manager = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        // 同步写，不再 runOnUiThread：异步时 JS 已经提示「已复制」，系统剪贴板可能还没写进去
        manager.setPrimaryClip(ClipData.newPlainText("资料哭文稿", text))
        true
      } catch (error: Exception) {
        false
      }
    }
    /** 只用于自检：确认写进去的字真能从系统剪贴板读回来。 */
    @JavascriptInterface fun read(): String {
      if (!trustedCaller()) return ""
      return try {
        val manager = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        manager.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
      } catch (error: Exception) {
        ""
      }
    }
  }
  /** 通知写好后直接拉起系统分享面板，发微信/QQ 不经过网页。 */
  inner class ShareBridge {
    @JavascriptInterface fun text(text: String, title: String): String {
      if (!trustedCaller()) return "0"
      if (text.isEmpty()) return "0"
      runOnUiThread {
        try {
          val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
            putExtra(Intent.EXTRA_SUBJECT, title)
          }
          startActivity(Intent.createChooser(send, "分享通知"))
        } catch (error: Exception) {
          Toast.makeText(this@MainActivity, "没有可用的分享应用", Toast.LENGTH_SHORT).show()
        }
      }
      return "1"
    }
  }
  inner class ImportBridge {
    @JavascriptInterface fun beginExport(name: String): String {
      if (!trustedCaller()) return ""
      val id = java.util.UUID.randomUUID().toString()
      val directory = File(cacheDir, "exports/$id").apply { mkdirs() }
      synchronized(exports) { exports[id] = File(directory, name.replace(Regex("[/\\\\]"), "_").takeLast(180)) }
      return id
    }
    @JavascriptInterface fun exportChunk(id: String, data: String) {
      if (!trustedCaller()) return
      synchronized(exports) { exports[id]?.appendBytes(Base64.decode(data, Base64.DEFAULT)) }
    }
    @JavascriptInterface fun openExport(id: String) {
      if (!trustedCaller()) return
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
        val grant = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        val view = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, mime)
          addFlags(grant)
          // 只加 flag 不够：授权必须挂在 clipData 上才跟着 Intent 一起传。
          // 缺这一句，WPS 收到 content:// 读不了，会弹「当前应用未给予WPS文件打开权限」。
          clipData = android.content.ClipData.newRawUri(file.name, uri)
          putExtra(Intent.EXTRA_STREAM, uri)
        }
        // 再显式授给 WPS：它跑在独立进程，部分 ROM 不认 Intent 上带的临时授权
        try { grantUriPermission("cn.wps.moffice_eng", uri, grant) } catch (_: Exception) { /* 没装 WPS */ }
        // 装了 WPS 就直接交给它（微信同款）；它不接这个类型再回退到系统选择器
        try {
          startActivity(Intent(view).setPackage("cn.wps.moffice_eng"))
          return@runOnUiThread
        } catch (_: Exception) { /* 没装 WPS 或 WPS 不认这个 mime */ }
        try { startActivity(Intent.createChooser(view, "用其他应用打开")) }
        catch (error: Exception) { Toast.makeText(this@MainActivity, "没有可打开此文件的应用，装个 WPS 就行", Toast.LENGTH_LONG).show() }
      }
    }
    @JavascriptInterface fun pending(): String {
      // 这个方法每 800ms 被前端轮询一次。WebView 重载 / Activity 重建的瞬间，
      // incoming 里的缓存文件可能已经被系统清掉，抛异常会被前端显示成一整条红色报错。
      // 桥里自己兜住：拿不到就返回空数组，前端当「没有待导入文件」。
      if (!trustedCaller()) return "[]"
      return try {
        synchronized(incoming) {
          val list = JSONArray()
          for ((id, value) in incoming) {
            try {
              list.put(JSONObject().put("id", id).put("name", value.file.name).put("size", value.file.length())
                .put("type", value.mime).put("path", value.file.absolutePath).put("hash", value.hash))
            } catch (error: Exception) {
              // 单个文件读不到就跳过，不影响其它待导入文件
            }
          }
          list.toString()
        }
      } catch (error: Exception) {
        "[]"
      }
    }
    @JavascriptInterface fun acknowledge(id: String) {
      if (!trustedCaller()) return
      synchronized(incoming) { incoming.remove(id)?.file?.delete() }
    }
    @JavascriptInterface fun discard(id: String) { acknowledge(id) }
    @JavascriptInterface fun pick() {
      if (!trustedCaller()) return
      runOnUiThread {
      // 用 ACTION_GET_CONTENT 而不是 ACTION_OPEN_DOCUMENT：
      // 后者在国产 ROM 上会默认停在「图片」分类，看着就像只能选照片。
      // GET_CONTENT 打开的是「最近文件」混排列表，文档、PDF、照片都在一屏，能直接挑。
      val picker = Intent(Intent.ACTION_GET_CONTENT).apply {
        type = "*/*"
        addCategory(Intent.CATEGORY_OPENABLE)
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        // 让文件管理器显示「内部存储」入口，能自己翻目录
        putExtra("android.content.extra.SHOW_ADVANCED", true)
      }
      launchActivityForResult(picker) { result -> result?.data?.let { acceptFiles(it) } }
    } }
  }
  inner class BuildBridge {
    /** 给前端做「安装包 vs 界面」自检：更新后如果还显示旧版本，能立刻看出是缓存还是装错包。 */
    @JavascriptInterface fun info(): String {
      if (!trustedCaller()) return "{}"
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
      if (!trustedCaller()) return
      runOnUiThread {
        webViewRef?.clearCache(true)
        webViewRef?.settings?.cacheMode = WebSettings.LOAD_NO_CACHE
        webViewRef?.reload()
      }
    }
  }

  /**
   * 全盘文档：Android 11+ 想要「打开 app 就能看到手机里所有文档」，只有一条路——
   * 申请 MANAGE_EXTERNAL_STORAGE（所有文件访问权限），由用户自己在系统设置里开一次。
   * 开了就走这里直接扫盘列文件；不开就退回系统选择器，一次给一个文件。
   */
  inner class FilesBridge {
    private val docExtensions = setOf(
      "pdf", "doc", "docx", "docm", "dot", "dotx", "xls", "xlsx", "xlsm", "xlsb",
      "ppt", "pptx", "pptm", "pps", "ppsx", "wps", "et", "dps", "rtf",
      "odt", "ods", "odp", "pages", "numbers", "key",
      "txt", "md", "markdown", "csv", "tsv", "json", "xml", "html", "htm", "yaml", "yml", "ini", "log", "tex",
      "epub", "mobi", "azw", "azw3", "fb2", "caj", "ofd", "djvu", "chm", "xmind", "mmap",
      "zip", "rar", "7z", "tar", "gz", "srt", "vtt", "ass",
    )

    @JavascriptInterface fun hasAccess(): Boolean =
      trustedCaller() && (android.os.Build.VERSION.SDK_INT < 30 || android.os.Environment.isExternalStorageManager())

    @JavascriptInterface fun requestAccess() {
      if (!trustedCaller()) return
      runOnUiThread {
      if (android.os.Build.VERSION.SDK_INT < 30) return@runOnUiThread
      try {
        startActivity(Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, android.net.Uri.parse("package:$packageName")))
      } catch (_: Exception) {
        try { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) } catch (_: Exception) {}
      }
    } }

    /** 扫描结果通过 window.__localDocs(json, denied) 回给前端；扫描在后台线程，不卡界面。 */
    @JavascriptInterface fun scan() {
      if (!trustedCaller()) return
      Thread {
      if (android.os.Build.VERSION.SDK_INT >= 30 && !android.os.Environment.isExternalStorageManager()) {
        reply("[]", true)
        return@Thread
      }
      val found = mutableListOf<File>()
      val root = android.os.Environment.getExternalStorageDirectory()
      fun walk(dir: File, depth: Int) {
        if (depth > 8 || found.size >= 800) return
        val children = dir.listFiles() ?: return
        for (child in children) {
          if (found.size >= 800) return
          val name = child.name
          if (name.startsWith(".")) continue
          if (child.isDirectory) {
            // Android/data、Android/obb 是别的 app 私有区，扫了也没用还慢
            if (name.equals("Android", ignoreCase = true)) continue
            walk(child, depth + 1)
          } else {
            val ext = name.substringAfterLast('.', "").lowercase()
            if (ext in docExtensions && child.length() > 0) found.add(child)
          }
        }
      }
      try { walk(root, 0) } catch (_: Exception) { /* 个别目录没权限，跳过继续 */ }
      val result = JSONArray()
      found.sortedByDescending { it.lastModified() }.take(800).forEach { file ->
        result.put(JSONObject()
          .put("name", file.name)
          .put("path", file.absolutePath)
          .put("size", file.length())
          .put("mtime", file.lastModified())
          .put("ext", file.extension.lowercase()))
      }
      reply(result.toString(), false)
    }.start() }

    private fun reply(json: String, denied: Boolean) {
      webViewRef?.post {
        webViewRef?.evaluateJavascript("window.__localDocs && window.__localDocs(${JSONObject.quote(json)}, $denied)", null)
      }
    }

    /** 把选中的原始路径复制进导入暂存区，之后走和分享导入同一条 pending 轮询。 */
    @JavascriptInterface fun importPaths(pathsJson: String) {
      if (!trustedCaller()) return
      Thread {
      try {
        val array = JSONArray(pathsJson)
        for (index in 0 until array.length()) {
          val source = File(array.getString(index))
          if (!source.isFile || source.length() == 0L) continue
          val id = java.util.UUID.randomUUID().toString()
          val directory = File(cacheDir, "imports/$id").apply { mkdirs() }
          val file = File(directory, source.name.replace(Regex("[/\\\\]"), "_").takeLast(180))
          val digest = java.security.MessageDigest.getInstance("SHA-256")
          source.inputStream().use { input ->
            java.security.DigestInputStream(input, digest).use { hashed ->
              file.outputStream().use { output -> hashed.copyTo(output) }
            }
          }
          val hash = digest.digest().joinToString("") { "%02x".format(it) }
          val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
            ?: "application/octet-stream"
          synchronized(incoming) { incoming[id] = PendingImport(file, mime, hash) }
        }
      } catch (_: Exception) { /* 单个文件读不了就跳过 */ }
    }.start() }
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
        val scheme = uri.scheme ?: continue
        // QQ / 微信的「在更多应用打开」有的给 content://，有的给 file://；
        // 以前只认 content，file:// 直接被跳过，用户看到的就是「打开了但没导进来」。
        if (scheme != "content" && scheme != "file") continue
        try {
          val sourceFile = if (scheme == "file") uri.path?.let { File(Uri.decode(it)) } else null
          if (sourceFile != null && (!sourceFile.isFile || sourceFile.length() == 0L)) continue
          var name = sourceFile?.name ?: "资料"
          if (sourceFile == null) {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor -> if (cursor.moveToFirst()) name = cursor.getString(0) }
          }
          val id = java.util.UUID.randomUUID().toString()
          val directory = File(cacheDir, "imports/$id").apply { mkdirs() }
          val file = File(directory, name.replace(Regex("[/\\\\]"), "_").takeLast(180))
          val digest = java.security.MessageDigest.getInstance("SHA-256")
          val input = sourceFile?.inputStream() ?: contentResolver.openInputStream(uri)
          input?.use { stream ->
            java.security.DigestInputStream(stream, digest).use { hashed ->
              file.outputStream().use { output -> hashed.copyTo(output) }
            }
          } ?: continue
          val hash = digest.digest().joinToString("") { "%02x".format(it) }
          // 很多相册/文件管理器不给类型（返回 null 或 octet-stream），照片就被前端当文本渲染成乱码。
          // 这里先拿 provider 的声明，再按后缀兜一层。
          val declared = if (sourceFile == null) contentResolver.getType(uri) else null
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
   * 后台运行桥：录音要锁屏不断，得让用户把电池优化关掉、通知放行。
   * 只做「查状态 + 跳系统页」，不静默申请、不做任何写操作。
   */
  inner class PowerBridge {
    /** "1" = 已被系统排除在电池优化外（不会被掐），"0" = 还被管着 */
    @JavascriptInterface fun batteryIgnored(): String {
      val manager = getSystemService(POWER_SERVICE) as android.os.PowerManager
      return if (manager.isIgnoringBatteryOptimizations(packageName)) "1" else "0"
    }

    /** 弹系统原生的「允许后台运行」对话框；国产 ROM 若拦了，退回应用详情页 */
    @JavascriptInterface fun requestIgnoreBattery() {
      runOnUiThread {
        val direct = runCatching {
          startActivity(
            Intent(
              Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
              Uri.parse("package:$packageName")
            )
          )
        }.isSuccess
        if (!direct) {
          runCatching {
            startActivity(
              Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:$packageName")
              )
            )
          }.onFailure {
            Toast.makeText(this@MainActivity, "请到系统设置里把「资料哭」的电池优化关掉", Toast.LENGTH_LONG).show()
          }
        }
      }
    }

    /** 通知是否放行：录音状态靠常驻通知展示，被禁了用户会以为没在录 */
    @JavascriptInterface fun notificationsEnabled(): String {
      val allowed = if (Build.VERSION.SDK_INT >= 33) {
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
      } else true
      return if (allowed) "1" else "0"
    }

    @JavascriptInterface fun requestNotifications() {
      if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        runOnUiThread { requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4212) }
      }
    }
  }

  /**
   * 悬浮字幕桥。前端只管调 update(json)，具体怎么画、画在哪由 SubtitleOverlayService 决定。
   * 这里刻意不做任何渲染，也不持有 View——录音过程中页面会被重建，桥跟着 Activity 走，窗口不能跟着走。
   */
  inner class SubtitleBridge {
    @JavascriptInterface fun supported(): String = "1"

    @JavascriptInterface fun canDraw(): String =
      if (SubtitleOverlayService.canDraw(this@MainActivity)) "1" else "0"

    /** 跳「显示在其他应用上层」的系统设置页。国产 ROM 的入口名字不一样，但 Intent 是标准的。 */
    @JavascriptInterface fun requestPermission() {
      runOnUiThread {
        runCatching {
          startActivity(
            Intent(
              Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
              Uri.parse("package:$packageName")
            )
          )
        }.onFailure {
          Toast.makeText(this@MainActivity, "请到系统设置里手动开启「显示在其他应用上层」", Toast.LENGTH_LONG).show()
        }
      }
    }

    /** payload = { state?: {recording, engineReady}, prev?: string, text?: string, done?: boolean } */
    @JavascriptInterface fun update(payload: String) {
      if (!SubtitleOverlayService.canDraw(this@MainActivity)) return
      SubtitleOverlayService.push(this@MainActivity, payload)
    }

    @JavascriptInterface fun close() {
      SubtitleOverlayService.hide(this@MainActivity)
    }
  }

  /** 悬浮字幕的自动翻译配置：存在 SharedPreferences，overlay 服务和设置页共用同一份。 */
  inner class TranslateBridge {
    @JavascriptInterface fun get(): String = TranslatePrefs.asJson(this@MainActivity)

    @JavascriptInterface fun set(json: String): Boolean {
      if (!trustedCaller()) return false
      TranslatePrefs.write(this@MainActivity, json)
      return true
    }
  }

  /**
   * WebView 默认不允许网页拿麦克风：不实现 onPermissionRequest 时 getUserMedia 一定抛
   * NotAllowedError，前端只能统一报「被其他应用占用」——用户看到的假故障就是这么来的。
   * 这里只放行麦克风/摄像头，文件选择统一走下面的 openAnyFileChooser。
   */
  /**
   * WebView 的 <input type="file"> 统一走这里：ACTION_GET_CONTENT + 所有文件，
   * 不再按 accept 过滤。国产 ROM 会按 accept 把「最近」筛成只剩 txt，
   * PDF、图片全看不见；打开所有文件的「最近文件」混排页，文档、PDF、照片都在一屏。
   */
  private fun openAnyFileChooser(callback: ValueCallback<Array<Uri>>?, multiple: Boolean) {
    if (callback == null) return
    val picker = Intent(Intent.ACTION_GET_CONTENT).apply {
      type = "*/*"
      addCategory(Intent.CATEGORY_OPENABLE)
      putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
      // 让文件管理器显示「内部存储」入口，能自己翻目录
      putExtra("android.content.extra.SHOW_ADVANCED", true)
    }
    launchActivityForResult(picker) { result ->
      val data = result?.data
      val uris = mutableListOf<Uri>()
      if (result?.resultCode == Activity.RESULT_OK && data != null) {
        data.clipData?.let { clip -> for (index in 0 until clip.itemCount) uris.add(clip.getItemAt(index).uri) }
        data.data?.let { uris.add(it) }
      }
      callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }
  }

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
    override fun onShowFileChooser(webView: WebView?, callback: ValueCallback<Array<Uri>>?, params: FileChooserParams?): Boolean {
      activity.openAnyFileChooser(callback, params?.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
      return true
    }
    override fun onConsoleMessage(message: ConsoleMessage?): Boolean =
      if (delegate != null) delegate.onConsoleMessage(message) else super.onConsoleMessage(message)
  }

  private fun ensureMicPermission() {
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 4211)
    }
  }

  override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); acceptFiles(intent); openPageFromIntent(intent) }

  /** 悬浮窗「返回」带上来的页面：等前端挂载好了再切，不然 evaluate 时 window.__zlkOpenPage 还没挂上 */
  private fun openPageFromIntent(intent: Intent?) {
    val target = intent?.getStringExtra("zlkOpenPage") ?: return
    pendingOpenPage = target
    webViewRef?.postDelayed({
      pendingOpenPage?.let { page ->
        pendingOpenPage = null
        webViewRef?.evaluateJavascript("window.__zlkOpenPage && window.__zlkOpenPage(${org.json.JSONObject.quote(page)})", null)
      }
    }, 900)
  }
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    // 冷启动直接由悬浮窗「返回」拉起来的，这条要等 WebView 建好才有人接
    pendingOpenPage?.let { page ->
      webView.postDelayed({
        pendingOpenPage = null
        webView.evaluateJavascript("window.__zlkOpenPage && window.__zlkOpenPage(${org.json.JSONObject.quote(page)})", null)
      }, 1200)
    }
    // 一加 / OPPO 的「小布识屏」（传送门）会抢长按：手指按住卡片 300ms 本该弹菜单、
    // 继续按住进拖拽，结果系统先一步把屏幕内容 OCR 出来盖住界面。
    // 把 WebView 自己的长按吃掉并关掉长按震动，能少一大半误触发；
    // 前端的两段长按走 pointer 事件 + 定时器，不依赖系统 longClick，不受影响。
    webView.isLongClickable = false
    webView.setOnLongClickListener { true }
    webView.isHapticFeedbackEnabled = false
    webView.settings.setSupportZoom(false)
    webView.settings.builtInZoomControls = false
    // 悬浮窗被用户✕关掉时，回传 WebView 让前端字幕开关同步复位
    SubtitleOverlayService.jsEvaluator = { js -> webView.post { webView.evaluateJavascript(js, null) } }
    // 覆盖安装后最怕 WebView 还端着旧 index.html；内嵌资源直接禁用缓存，启动即是最新包内容
    webView.settings.cacheMode = WebSettings.LOAD_NO_CACHE
    webView.settings.mediaPlaybackRequiresUserGesture = false
    webView.webChromeClient = MicPermissionClient(this, webView.webChromeClient)
    webView.clearCache(true)
    // 只要包被重新安装过就「清缓存 + 重载」一次。
    // 钥匙必须用 lastUpdateTime 而不是 versionName：同版本号重打包（开发期天天发生）
    // versionName 不变，旧逻辑就跳过 reload，首次加载抢在 LOAD_NO_CACHE 生效前读了旧缓存，
    // 于是新包永远显示旧前端 —— 2026-12-06 白屏事故就是这么来的。
    val installStamp = packageManager.getPackageInfo(packageName, 0).lastUpdateTime
    val prefs = getSharedPreferences("ziliaoku", MODE_PRIVATE)
    if (prefs.getLong("seenInstall", 0L) != installStamp) {
      prefs.edit().putLong("seenInstall", installStamp).apply()
      webView.postDelayed({
        webView.clearCache(true)
        webView.reload()
      }, 150)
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
    webView.addJavascriptInterface(ClipboardBridge(), "ZlkClipboard")
    webView.addJavascriptInterface(ShareBridge(), "ZlkShare")
    webView.addJavascriptInterface(FilesBridge(), "LocalFiles")
    // 应用内更新：下载 APK + 系统安装器；检查更新走 GitHub Release API
    webView.addJavascriptInterface(UpdateManager(this) { trustedCaller() }.Bridge(), "ZlkUpdate")
    // 悬浮字幕：WebView 里的 DOM 出不了自己的窗口，必须由原生服务往系统层画
    webView.addJavascriptInterface(SubtitleBridge(), "ZlkSubtitle")
    webView.addJavascriptInterface(TranslateBridge(), "ZlkTranslate")
    // 后台运行：录音锁屏不断，靠电池优化白名单 + 通知放行
    webView.addJavascriptInterface(PowerBridge(), "ZlkPower")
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
    // 打不开的白屏只能靠 DevTools 看；release 里不再开启远程调试，
    // 仅 debug 构建保留这条排障通道。
    android.webkit.WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    bustWebViewCacheOnUpdate()
    super.onCreate(savedInstanceState)
    acceptFiles(intent)
    openPageFromIntent(intent)
  }

  /**
   * 升级 / 重装后清掉 WebView 的 HTTP 缓存。
   * 2026-12-06 白屏事故根因之一：旧 index.html 命中缓存，新包里的新前端永远加载不出来，
   * 而前端那套「版本号不一致才清缓存」在同版本重打包时根本不会触发。
   * 这里用 lastUpdateTime 当钥匙：只要包被重新安装过就清一次，只删缓存目录，
   * 不碰 localStorage / IndexedDB / 数据库 / 资料文件。
   */
  private fun bustWebViewCacheOnUpdate() {
    runCatching {
      val prefs = getSharedPreferences("zlk-webview", MODE_PRIVATE)
      val stamp = packageManager.getPackageInfo(packageName, 0).lastUpdateTime
      if (prefs.getLong("lastUpdate", 0L) == stamp) return
      prefs.edit().putLong("lastUpdate", stamp).apply()
      cacheDir.deleteRecursively()
      val webViewDir = java.io.File(applicationInfo.dataDir, "app_webview")
      java.io.File(webViewDir, "Cache").deleteRecursively()
      java.io.File(webViewDir, "Code Cache").deleteRecursively()
      java.io.File(webViewDir, "GPUCache").deleteRecursively()
    }
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    nativeAsr?.onPermissionResult(requestCode, grantResults)
    localAsr?.onPermissionResult(requestCode, grantResults)
  }

  /** MediaProjection 的授权结果从这里回到 LocalAsr（内录）。 */
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    localAsr?.onProjectionResult(requestCode, resultCode, data)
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



