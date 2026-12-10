package com.ziliaoku.app

import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File

/**
 * 应用内更新：下载 APK、显示进度、交给系统安装器。
 *
 * 不静默安装——Android 要求用户确认，这是系统红线。
 * 这里只把「下载 → 校验文件存在 → 打开安装器」做成一条链，用户点两下就能升级。
 */
class UpdateManager(private val activity: Activity, private val trusted: () -> Boolean = { true }) {
  private val downloads = activity.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
  private val updateDir: File
    get() = (activity.getExternalFilesDir("updates") ?: File(activity.filesDir, "updates")).apply { mkdirs() }

  inner class Bridge {
    /** 返回 DownloadManager 的下载 id；空字符串表示参数不合法。 */
    @JavascriptInterface fun download(url: String, version: String): String {
      if (!trusted() || url.isBlank()) return ""
      val safeVersion = version.replace(Regex("[^0-9A-Za-z._-]"), "_").ifBlank { "latest" }
      val fileName = "ziliaoku-$safeVersion.apk"
      val file = File(updateDir, fileName)
      if (file.exists()) file.delete()
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle("资料哭 v$version")
        .setDescription("正在下载更新包")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        .setDestinationInExternalFilesDir(activity, "updates", fileName)
        .setMimeType("application/vnd.android.package-archive")
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(false)
      return runCatching { downloads.enqueue(request).toString() }.getOrDefault("")
    }

    /** 返回 {status, bytes, total, path}；status = pending/running/paused/successful/failed/unknown。 */
    @JavascriptInterface fun progress(id: String): String {
      if (!trusted()) return JSONObject().put("status", "unknown").toString()
      val downloadId = id.toLongOrNull() ?: return JSONObject().put("status", "unknown").toString()
      val cursor = downloads.query(DownloadManager.Query().setFilterById(downloadId)) ?: return JSONObject().put("status", "unknown").toString()
      cursor.use {
        if (!it.moveToFirst()) return JSONObject().put("status", "unknown").toString()
        val status = when (it.getInt(it.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
          DownloadManager.STATUS_PENDING -> "pending"
          DownloadManager.STATUS_RUNNING -> "running"
          DownloadManager.STATUS_PAUSED -> "paused"
          DownloadManager.STATUS_SUCCESSFUL -> "successful"
          DownloadManager.STATUS_FAILED -> "failed"
          else -> "unknown"
        }
        val bytes = it.getLong(it.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
        val total = it.getLong(it.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
        val localUri = it.getString(it.getColumnIndexOrThrow(DownloadManager.COLUMN_LOCAL_URI)) ?: ""
        return JSONObject()
          .put("status", status)
          .put("bytes", bytes)
          .put("total", total)
          .put("path", uriToPath(localUri))
          .toString()
      }
    }

    @JavascriptInterface fun cancel(id: String) {
      if (!trusted()) return
      id.toLongOrNull()?.let { downloads.remove(it) }
    }

    /** 下载完成后核对 GitHub Release 的 sha256；没有摘要时返回 ok，不阻塞旧版本发布。 */
    @JavascriptInterface fun verify(id: String, expected: String): String {
      if (!trusted()) return "missing"
      if (expected.isBlank()) return "ok"
      val file = fileOf(id.toLongOrNull()) ?: return "missing"
      val normalized = expected.trim().lowercase().removePrefix("sha256:")
      val actual = runCatching {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
          java.security.DigestInputStream(input, digest).use { hashed ->
            val buffer = ByteArray(64 * 1024)
            while (hashed.read(buffer) != -1) { /* 只算摘要，不占内存 */ }
          }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
      }.getOrDefault("")
      return if (actual == normalized) "ok" else "mismatch"
    }

    /** true = 已允许安装未知来源；false = 还需去系统设置开一次。 */
    @JavascriptInterface fun canInstall(): String =
      if (!trusted()) "0" else if (Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()) "1" else "0"

    @JavascriptInterface fun openInstallSettings() {
      if (!trusted() || Build.VERSION.SDK_INT < 26) return
      activity.runOnUiThread {
        runCatching {
          activity.startActivity(
            Intent(
              Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
              Uri.parse("package:${activity.packageName}")
            )
          )
        }.onFailure {
          runCatching {
            activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
          }
        }
      }
    }

    /**
     * 打开系统安装器。返回 ok / permission / missing。
     * permission 表示应用还没有「安装未知应用」权限，已跳设置页；用户回来后需要再点一次安装。
     */
    @JavascriptInterface fun install(id: String): String {
      if (!trusted()) return "missing"
      val file = fileOf(id.toLongOrNull()) ?: return "missing"
      if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
        openInstallSettings()
        return "permission"
      }
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        clipData = android.content.ClipData.newRawUri(file.name, uri)
      }
      return runCatching {
        activity.startActivity(intent)
        "ok"
      }.getOrElse { "missing" }
    }
  }

  private fun fileOf(id: Long?): File? {
    if (id == null) return null
    val cursor = downloads.query(DownloadManager.Query().setFilterById(id)) ?: return null
    cursor.use {
      if (!it.moveToFirst()) return null
      val status = it.getInt(it.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
      if (status != DownloadManager.STATUS_SUCCESSFUL) return null
      val localUri = it.getString(it.getColumnIndexOrThrow(DownloadManager.COLUMN_LOCAL_URI)) ?: return null
      val path = uriToPath(localUri)
      val file = File(path)
      return if (file.isFile && file.length() > 0) file else null
    }
  }

  private fun uriToPath(uri: String): String {
    if (uri.isBlank()) return ""
    return runCatching { File(Uri.parse(uri).path ?: "").absolutePath }.getOrDefault("")
  }
}
