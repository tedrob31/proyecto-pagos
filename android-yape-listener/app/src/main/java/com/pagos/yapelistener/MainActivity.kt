package com.pagos.yapelistener

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var statusText: TextView
    private lateinit var urlInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var autoClearSwitch: Switch
    private lateinit var logsText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = ScrollView(this)
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 40, 40, 40)
        }
        root.addView(container)

        val title = TextView(this).apply {
            text = "Yape Receptor — Panel de Dispositivo"
            textSize = 20f
            setPadding(0, 0, 0, 24)
        }
        container.addView(title)

        statusText = TextView(this).apply {
            textSize = 14f
            setPadding(0, 0, 0, 24)
        }
        container.addView(statusText)

        urlInput = EditText(this).apply {
            hint = "URL del servidor (ej: https://pagos.tudominio.com)"
            setText(Prefs.getServerUrl(this@MainActivity))
        }
        container.addView(urlInput)

        tokenInput = EditText(this).apply {
            hint = "Token del dispositivo (generado en el panel web)"
            setText(Prefs.getDeviceToken(this@MainActivity))
        }
        container.addView(tokenInput)

        autoClearSwitch = Switch(this).apply {
            text = "Auto-limpiar notificaciones Yape (evita saturacion)"
            isChecked = Prefs.isAutoClearEnabled(this@MainActivity)
            setPadding(0, 20, 0, 24)
        }
        container.addView(autoClearSwitch)

        val btnNotifPerm = Button(this).apply {
            text = "1. Otorgar permiso de Notificaciones"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }
        container.addView(btnNotifPerm)

        val btnBattery = Button(this).apply {
            text = "2. Desactivar ahorro de bateria"
            setOnClickListener {
                requestIgnoreBatteryOptimizations()
            }
        }
        container.addView(btnBattery)

        val btnSaveStart = Button(this).apply {
            text = "3. Guardar e Iniciar Servicio"
            setOnClickListener {
                Prefs.setServerUrl(this@MainActivity, urlInput.text.toString())
                Prefs.setDeviceToken(this@MainActivity, tokenInput.text.toString())
                Prefs.setAutoClearEnabled(this@MainActivity, autoClearSwitch.isChecked)
                startKeepAlive()
                ApiClient.sendHeartbeatAsync(this@MainActivity)
                ApiClient.flushQueueAsync(this@MainActivity) {
                    runOnUiThread { refreshUi() }
                }
                Toast.makeText(this@MainActivity, "Configuracion guardada y servicio activo", Toast.LENGTH_SHORT).show()
                refreshUi()
            }
        }
        container.addView(btnSaveStart)

        val btnTest = Button(this).apply {
            text = "Enviar Pago de Prueba (S/ 0.10)"
            setOnClickListener {
                val parsed = YapeParser.parse(
                    "Yape!",
                    "PRUEBA SISTEMA te envió un pago por S/ 0.10. El cód. de seguridad es: 999",
                    System.currentTimeMillis()
                )
                if (parsed != null) {
                    LocalQueueDb(this@MainActivity).enqueue(parsed)
                    ApiClient.flushQueueAsync(this@MainActivity) {
                        runOnUiThread {
                            refreshUi()
                            Toast.makeText(this@MainActivity, "Prueba procesada", Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
        }
        container.addView(btnTest)

        val logsTitle = TextView(this).apply {
            text = "\nUltimos pagos capturados:"
            textSize = 16f
            setPadding(0, 24, 0, 12)
        }
        container.addView(logsTitle)

        logsText = TextView(this).apply {
            textSize = 13f
        }
        container.addView(logsText)

        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        refreshUi()
    }

    private fun startKeepAlive() {
        val intent = Intent(this, KeepAliveService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }

    private fun requestIgnoreBatteryOptimizations() {
        val pm = getSystemService(PowerManager::class.java)
        if (!pm.isIgnoringBatteryOptimizations(packageName)) {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } else {
            Toast.makeText(this, "Ahorro de bateria ya desactivado", Toast.LENGTH_SHORT).show()
        }
    }

    private fun refreshUi() {
        val enabledListeners = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: ""
        val hasNotifPerm = enabledListeners.contains(packageName)
        val pm = getSystemService(PowerManager::class.java)
        val batteryOk = pm.isIgnoringBatteryOptimizations(packageName)

        statusText.text = buildString {
            append("Permiso Notificaciones: ${if (hasNotifPerm) "ACTIVO" else "PENDIENTE"}\n")
            append("Ahorro de bateria: ${if (batteryOk) "DESACTIVADO (OK)" else "PENDIENTE"}\n")
            append("Auto-limpieza Yape: ${if (Prefs.isAutoClearEnabled(this@MainActivity)) "ACTIVA" else "DESACTIVADA"}")
        }

        val recent = LocalQueueDb(this).getRecent(15)
        logsText.text = if (recent.isEmpty()) {
            "Sin pagos capturados todavia."
        } else {
            recent.joinToString("\n\n") { item ->
                val state = if (item.synced) "[ENVIADO]" else "[PENDIENTE x${item.retryCount}]"
                val code = item.securityCode?.let { " | Cod: $it" } ?: ""
                "$state S/ ${String.format(Locale.US, "%.2f", item.amount)} - ${item.senderName}$code\n${item.receivedAtIso}"
            }
        }
    }
}
