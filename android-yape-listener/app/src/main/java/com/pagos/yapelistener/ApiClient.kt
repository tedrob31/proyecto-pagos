package com.pagos.yapelistener

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.provider.Settings
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

data class RemoteYapePayment(
    val amount: Double,
    val senderName: String,
    val securityCode: String?,
    val receivedAtIso: String,
    val matchStatus: String
)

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

    fun fetchRecentPaymentsAsync(
        context: Context,
        onResult: (List<RemoteYapePayment>?) -> Unit
    ) {
        executor.execute {
            val appCtx = context.applicationContext
            val baseUrl = Prefs.getServerUrl(appCtx)
            val token = Prefs.getDeviceToken(appCtx)
            if (baseUrl.isBlank() || token.isBlank()) {
                onResult(null)
                return@execute
            }

            var conn: HttpURLConnection? = null
            try {
                val url = URL("$baseUrl/api/webhooks/recent")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 8_000
                    readTimeout = 8_000
                    setRequestProperty("x-device-token", token)
                }
                if (conn.responseCode in 200..299) {
                    val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                    val json = JSONObject(body)
                    val arr = json.optJSONArray("payments")
                    val items = mutableListOf<RemoteYapePayment>()
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val obj = arr.getJSONObject(i)
                            items.add(
                                RemoteYapePayment(
                                    amount = obj.optDouble("amount", 0.0),
                                    senderName = obj.optString("sender_name", "Remitente"),
                                    securityCode = obj.optString("security_code", "").takeIf { it.isNotBlank() && it != "null" },
                                    receivedAtIso = obj.optString("received_at", ""),
                                    matchStatus = obj.optString("match_status", "unmatched")
                                )
                            )
                        }
                    }
                    onResult(items)
                } else {
                    onResult(null)
                }
            } catch (_: Exception) {
                onResult(null)
            } finally {
                conn?.disconnect()
            }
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
