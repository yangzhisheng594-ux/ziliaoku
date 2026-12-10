package com.ziliaoku.overlay

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * 悬浮字幕的「自动翻译」。
 *
 * 不走 Google 的 ML Kit：国内设备下不了它的语言模型。
 * 走用户自己填的 OpenAI 兼容接口（豆包方舟 / 自建中转站都行），只翻定稿句，不翻正在跳的半句，
 * 省流量也不让译文跟原文打架。
 */
object TranslatePrefs {
    private const val FILE = "zlk_translate"

    /** 悬浮窗和设置页共用同一份目标语言列表，别两边各写一半。 */
    val TARGETS = listOf("中文", "English", "日本語", "한국어", "Français", "Deutsch", "Español")

    data class Config(
        val enabled: Boolean = false,
        val endpoint: String = "",
        val key: String = "",
        val model: String = "",
        val target: String = "中文",
    ) {
        val usable: Boolean get() = enabled && endpoint.isNotBlank() && key.isNotBlank() && model.isNotBlank()
    }

    fun read(ctx: Context): Config {
        val p = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        return Config(
            enabled = p.getBoolean("enabled", false),
            endpoint = p.getString("endpoint", "") ?: "",
            key = p.getString("key", "") ?: "",
            model = p.getString("model", "") ?: "",
            target = p.getString("target", "中文") ?: "中文",
        )
    }

    fun write(ctx: Context, json: String) {
        val o = runCatching { JSONObject(json) }.getOrNull() ?: return
        ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().apply {
            if (o.has("enabled")) putBoolean("enabled", o.optBoolean("enabled", false))
            if (o.has("endpoint")) putString("endpoint", o.optString("endpoint", "").trim())
            if (o.has("key")) putString("key", o.optString("key", "").trim())
            if (o.has("model")) putString("model", o.optString("model", "").trim())
            if (o.has("target")) putString("target", o.optString("target", "中文").ifBlank { "中文" })
        }.apply()
    }

    fun asJson(ctx: Context): String {
        val c = read(ctx)
        return JSONObject()
            .put("enabled", c.enabled)
            .put("endpoint", c.endpoint)
            .put("key", c.key)
            .put("model", c.model)
            .put("target", c.target)
            .toString()
    }
}

object TranslateClient {
    /** 接口地址可能只填到 /v1，这里补成标准 chat/completions。 */
    private fun chatUrl(endpoint: String): String {
        val base = endpoint.trim().trimEnd('/')
        return when {
            base.endsWith("/chat/completions") -> base
            base.endsWith("/v1") -> "$base/chat/completions"
            else -> "$base/v1/chat/completions"
        }
    }

    /** 后台线程调用；onDone 回到主线程由调用方自己切。失败给 null。 */
    fun translate(cfg: TranslatePrefs.Config, text: String): String? {
        if (!cfg.usable || text.isBlank()) return null
        val body = JSONObject().apply {
            put("model", cfg.model)
            put("temperature", 0)
            put("stream", false)
            put("messages", JSONArray().apply {
                put(JSONObject().apply {
                    put("role", "system")
                    put("content", "你是字幕翻译。把用户这句话翻成${cfg.target}，只输出译文，不要解释、不要引号。口语、简短。")
                })
                put(JSONObject().apply {
                    put("role", "user")
                    put("content", text)
                })
            })
        }.toString()

        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(chatUrl(cfg.endpoint)).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 15000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer ${cfg.key}")
            }
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: return null
            if (code !in 200..299) return null
            val content = JSONObject(raw)
                .optJSONArray("choices")?.optJSONObject(0)
                ?.optJSONObject("message")?.optString("content", "")
                ?: return null
            content.trim().trim('"').take(300).ifBlank { null }
        } catch (t: Throwable) {
            null
        } finally {
            conn?.disconnect()
        }
    }
}
