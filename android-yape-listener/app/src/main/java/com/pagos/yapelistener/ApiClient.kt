package com.pagos.yapelistener

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.provider.Settings
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

object ApiClient {
    private val executor = Executors.newSingleThreadExecutor()

    fun flushQueueAsync(context: Context, onDone: (() -> Unit)? = null) {
        executor.execute {
            flushQueueSync(context.applicationContext)
            onDone?.invoke()
        }
    }

    fun flushQueueSync(context: Context) {
        val baseUrl = Prefs.getServerUrl(context)
        val token = Prefs.getDeviceToken(context)
        if (baseUrl.isBlank() || token.isBlank()) return

        val db = LocalQueueDb(context)
        val pending = db.getPending()
        for (item in pending) {
            val payload = JSONObject().apply {
                put("amount", item.amount)
                put("sender_name", item.senderName)
                put("security_code", item.securityCode ?: JSONObject.NULL)
                put("received_at", item.receivedAtIso)
                put("idempotency_key", item.idempotencyKey)
                put("raw_title", item.rawTitle)
                put("raw_text", item.rawText)
            }
            val ok = postJson("$baseUrl/api/webhooks/yape", token, payload.toString())
            if (ok) {
                db.markSynced(item.id)
            } else {
                db.incrementRetry(item.id)
                break // Reintentar en el siguiente ciclo si no hay red
            }
        }
        db.pruneOldSynced()
    }

    fun sendHeartbeatAsync(context: Context) {
        executor.execute {
            val appCtx = context.applicationContext
            val baseUrl = Prefs.getServerUrl(appCtx)
            val token = Prefs.getDeviceToken(appCtx)
            if (baseUrl.isBlank() || token.isBlank()) return@execute

            val batteryStatus = appCtx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val level = batteryStatus?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = batteryStatus?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            val batteryPct = if (level >= 0 && scale > 0) (level * 100 / scale) else 0
            val status = batteryStatus?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
            val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

            val enabledListeners = Settings.Secure.getString(appCtx.contentResolver, "enabled_notification_listeners") ?: ""
            val listenerActive = enabledListeners.contains(appCtx.packageName)

            val payload = JSONObject().apply {
                put("battery_level", batteryPct)
                put("is_charging", isCharging)
                put("listener_active", listenerActive)
                put("app_version", "1.0.0")
            }
            postJson("$baseUrl/api/webhooks/heartbeat", token, payload.toString())
        }
    }

    private fun postJson(urlStr: String, token: String, jsonBody: String): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL(urlStr)
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = 10_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("x-device-token", token)
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(jsonBody)
                writer.flush()
            }
            val code = conn.responseCode
            code in 200..299
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }
}
