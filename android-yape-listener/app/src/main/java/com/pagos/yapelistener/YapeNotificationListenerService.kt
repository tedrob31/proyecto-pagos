package com.pagos.yapelistener

import android.app.Notification
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class YapeNotificationListenerService : NotificationListenerService() {

    companion object {
        const val YAPE_PACKAGE = "com.bcp.innovacxion.yapeapp"
        private const val MAX_ACTIVE_YAPE_NOTIFS = 15
    }

    private val handler = Handler(Looper.getMainLooper())

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName != YAPE_PACKAGE) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
        val text = bigText ?: extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: ""

        if (title.isBlank() && text.isBlank()) return

        val parsed = YapeParser.parse(title, text, sbn.postTime) ?: return

        // 1. Guardar inmediatamente en cola SQLite local (seguro ante cortes de red)
        val db = LocalQueueDb(applicationContext)
        db.enqueue(parsed)

        // 2. Auto-limpiar esta notificacion individual (por su sbn.key unico) sin afectar nuevas
        if (Prefs.isAutoClearEnabled(applicationContext)) {
            val keyToCancel = sbn.key
            val delayMin = Prefs.getClearDelayMinutes(applicationContext)
            if (delayMin <= 0) {
                safeCancel(keyToCancel)
            } else {
                handler.postDelayed({ safeCancel(keyToCancel) }, delayMin * 60_000L)
            }

            // Valvula de seguridad anti-saturacion: si en hora pico hay >15 notificaciones activas de Yape, limpiar las mas antiguas
            pruneIfNearSaturation()
        }

        // 3. Enviar al backend de forma asincrona
        ApiClient.flushQueueAsync(applicationContext)
    }

    private fun safeCancel(key: String) {
        try {
            cancelNotification(key)
        } catch (_: Exception) {
            // Ya fue descartada manualmente o por el sistema
        }
    }

    private fun pruneIfNearSaturation() {
        try {
            val yapeActive = activeNotifications
                ?.filter { it.packageName == YAPE_PACKAGE }
                ?.sortedBy { it.postTime }
                ?: return
            if (yapeActive.size > MAX_ACTIVE_YAPE_NOTIFS) {
                val excess = yapeActive.size - MAX_ACTIVE_YAPE_NOTIFS
                yapeActive.take(excess).forEach { safeCancel(it.key) }
            }
        } catch (_: Exception) {
            // Ignorar si no hay permiso activo temporalmente
        }
    }
}
