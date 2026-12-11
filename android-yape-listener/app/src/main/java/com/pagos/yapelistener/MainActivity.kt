package com.pagos.yapelistener

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var btnTabPagos: Button
    private lateinit var btnTabConfig: Button
    private lateinit var pagosPanel: LinearLayout
    private lateinit var configPanel: LinearLayout

    private lateinit var pagosSummaryText: TextView
    private lateinit var pagosListContainer: LinearLayout

    private lateinit var statusText: TextView
    private lateinit var urlInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var autoClearSwitch: Switch
    private lateinit var delayMinutesInput: EditText

    private val peruZone = ZoneId.of("America/Lima")
    private val timeFormatter = DateTimeFormatter.ofPattern("dd/MM hh:mm a", Locale("es", "PE"))

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F8FAFC"))
        }

        // Barra superior de pestañas (Pagos / Configuracion)
        val tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(24, 24, 24, 16)
            setBackgroundColor(Color.WHITE)
        }

        btnTabPagos = Button(this).apply {
            text = "Pagos"
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = 12
            }
            setOnClickListener { switchTab(showPagos = true) }
        }
        btnTabConfig = Button(this).apply {
            text = "Configuración"
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            setOnClickListener { switchTab(showPagos = false) }
        }
        tabBar.addView(btnTabPagos)
        tabBar.addView(btnTabConfig)
        root.addView(tabBar)

        val scroll = ScrollView(this)
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 24, 32, 40)
        }
        scroll.addView(body)
        root.addView(scroll)

        // ==========================================
        // PANEL 1: PAGOS RECIBIDOS (PANTALLA PRINCIPAL)
        // ==========================================
        pagosPanel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, 16)
        }
        pagosSummaryText = TextView(this).apply {
            text = "Últimos pagos Yape"
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val btnRefresh = Button(this).apply {
            text = "Actualizar"
            setOnClickListener { loadPaymentsView() }
        }
        topRow.addView(pagosSummaryText)
        topRow.addView(btnRefresh)
        pagosPanel.addView(topRow)

        pagosListContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        pagosPanel.addView(pagosListContainer)
        body.addView(pagosPanel)

        // ==========================================
        // PANEL 2: CONFIGURACION DEL DISPOSITIVO
        // ==========================================
        configPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }

        statusText = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, 0, 0, 20)
        }
        configPanel.addView(statusText)

        urlInput = EditText(this).apply {
            hint = "URL del servidor (ej: https://pagos.r4tlabs.com)"
            setText(Prefs.getServerUrl(this@MainActivity))
        }
        configPanel.addView(urlInput)

        tokenInput = EditText(this).apply {
            hint = "Token del dispositivo"
            setText(Prefs.getDeviceToken(this@MainActivity))
        }
        configPanel.addView(tokenInput)

        autoClearSwitch = Switch(this).apply {
            text = "Auto-limpiar notificaciones Yape"
            isChecked = Prefs.isAutoClearEnabled(this@MainActivity)
            setPadding(0, 20, 0, 12)
        }
        configPanel.addView(autoClearSwitch)

        val delayLabel = TextView(this).apply {
            text = "Minutos antes de limpiar cada notificación (0 = inmediato, 10 = recomendado):"
            textSize = 13f
            setTextColor(Color.parseColor("#475569"))
        }
        configPanel.addView(delayLabel)

        delayMinutesInput = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(Prefs.getClearDelayMinutes(this@MainActivity).toString())
        }
        configPanel.addView(delayMinutesInput)

        val btnNotifPerm = Button(this).apply {
            text = "1. Otorgar permiso de Notificaciones"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }
        configPanel.addView(btnNotifPerm)

        val btnBattery = Button(this).apply {
            text = "2. Desactivar ahorro de batería"
            setOnClickListener { requestIgnoreBatteryOptimizations() }
        }
        configPanel.addView(btnBattery)

        val btnSaveStart = Button(this).apply {
            text = "3. Guardar e Iniciar Servicio"
            setOnClickListener {
                Prefs.setServerUrl(this@MainActivity, urlInput.text.toString())
                Prefs.setDeviceToken(this@MainActivity, tokenInput.text.toString())
                Prefs.setAutoClearEnabled(this@MainActivity, autoClearSwitch.isChecked)
                val mins = delayMinutesInput.text.toString().toIntOrNull() ?: 10
                Prefs.setClearDelayMinutes(this@MainActivity, mins)
                startKeepAlive()
                ApiClient.sendHeartbeatAsync(this@MainActivity)
                ApiClient.flushQueueAsync(this@MainActivity) {
                    runOnUiThread {
                        refreshConfigStatus()
                        loadPaymentsView()
                    }
                }
                Toast.makeText(this@MainActivity, "Configuración guardada y servicio activo", Toast.LENGTH_SHORT).show()
                refreshConfigStatus()
            }
        }
        configPanel.addView(btnSaveStart)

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
                            loadPaymentsView()
                            Toast.makeText(this@MainActivity, "Prueba enviada", Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
        }
        configPanel.addView(btnTest)

        body.addView(configPanel)
        setContentView(root)

        // Si aun no tiene URL/Token configurados, abrir directo en Configuracion
        val isConfigured = Prefs.getServerUrl(this).isNotBlank() && Prefs.getDeviceToken(this).isNotBlank()
        switchTab(showPagos = isConfigured)
    }

    override fun onResume() {
        super.onResume()
        refreshConfigStatus()
        loadPaymentsView()
    }

    private fun switchTab(showPagos: Boolean) {
        pagosPanel.visibility = if (showPagos) View.VISIBLE else View.GONE
        configPanel.visibility = if (showPagos) View.GONE else View.VISIBLE
        btnTabPagos.setBackgroundColor(if (showPagos) Color.parseColor("#7C3AED") else Color.parseColor("#E2E8F0"))
        btnTabPagos.setTextColor(if (showPagos) Color.WHITE else Color.parseColor("#334155"))
        btnTabConfig.setBackgroundColor(if (!showPagos) Color.parseColor("#7C3AED") else Color.parseColor("#E2E8F0"))
        btnTabConfig.setTextColor(if (!showPagos) Color.WHITE else Color.parseColor("#334155"))
        if (showPagos) loadPaymentsView() else refreshConfigStatus()
    }

    private fun loadPaymentsView() {
        pagosSummaryText.text = "Actualizando pagos..."
        ApiClient.fetchRecentPaymentsAsync(this) { remoteList ->
            runOnUiThread {
                pagosListContainer.removeAllViews()
                if (remoteList != null) {
                    val matchedCount = remoteList.count { it.matchStatus == "matched" }
                    pagosSummaryText.text = "Últimos ${remoteList.size} pagos ($matchedCount validados)"
                    if (remoteList.isEmpty()) {
                        addEmptyText("Aún no hay pagos Yape registrados.")
                    } else {
                        remoteList.forEach { item ->
                            addPaymentCard(
                                amount = item.amount,
                                sender = item.senderName,
                                code = item.securityCode,
                                isoTime = item.receivedAtIso,
                                badgeText = if (item.matchStatus == "matched") "VALIDADO" else "SIN VOUCHER",
                                badgeColor = if (item.matchStatus == "matched") "#059669" else "#64748B"
                            )
                        }
                    }
                } else {
                    // Fallback offline: mostrar cola SQLite local
                    val local = LocalQueueDb(this).getRecent(20)
                    pagosSummaryText.text = "Vista local (${local.size} pagos — sin conexión)"
                    if (local.isEmpty()) {
                        addEmptyText("Sin pagos capturados todavía.")
                    } else {
                        local.forEach { item ->
                            addPaymentCard(
                                amount = item.amount,
                                sender = item.senderName,
                                code = item.securityCode,
                                isoTime = item.receivedAtIso,
                                badgeText = if (item.synced) "ENVIADO" else "PENDIENTE",
                                badgeColor = if (item.synced) "#2563EB" else "#D97706"
                            )
                        }
                    }
                }
            }
        }
    }

    private fun addEmptyText(msg: String) {
        pagosListContainer.addView(TextView(this).apply {
            text = msg
            textSize = 14f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(16, 32, 16, 32)
        })
    }

    private fun addPaymentCard(
        amount: Double,
        sender: String,
        code: String?,
        isoTime: String,
        badgeText: String,
        badgeColor: String
    ) {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            setPadding(28, 22, 28, 22)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = 16
            }
        }

        val headerRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val amountView = TextView(this).apply {
            text = "S/ ${String.format(Locale.US, "%.2f", amount)}"
            textSize = 18f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val badgeView = TextView(this).apply {
            text = badgeText
            textSize = 11f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor(badgeColor))
            setPadding(16, 6, 16, 6)
        }
        headerRow.addView(amountView)
        headerRow.addView(badgeView)
        card.addView(headerRow)

        val codeStr = code?.let { "  ·  Cód: $it" } ?: ""
        card.addView(TextView(this).apply {
            text = "$sender$codeStr"
            textSize = 14f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, 6, 0, 4)
        })

        card.addView(TextView(this).apply {
            text = formatIsoTime(isoTime)
            textSize = 12f
            setTextColor(Color.parseColor("#64748B"))
        })

        pagosListContainer.addView(card)
    }

    private fun formatIsoTime(iso: String): String {
        return try {
            Instant.parse(iso).atZone(peruZone).format(timeFormatter)
        } catch (_: Exception) {
            iso
        }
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
            Toast.makeText(this, "Ahorro de batería ya desactivado", Toast.LENGTH_SHORT).show()
        }
    }

    private fun refreshConfigStatus() {
        val enabledListeners = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: ""
        val hasNotifPerm = enabledListeners.contains(packageName)
        val pm = getSystemService(PowerManager::class.java)
        val batteryOk = pm.isIgnoringBatteryOptimizations(packageName)
        val delayMin = Prefs.getClearDelayMinutes(this)

        statusText.text = buildString {
            append("Permiso Notificaciones: ${if (hasNotifPerm) "ACTIVO" else "PENDIENTE"}\n")
            append("Ahorro de batería: ${if (batteryOk) "DESACTIVADO (OK)" else "PENDIENTE"}\n")
            append("Auto-limpieza Yape: ${if (Prefs.isAutoClearEnabled(this@MainActivity)) "ACTIVA (espera ${delayMin} min)" else "DESACTIVADA"}")
        }
    }
}
