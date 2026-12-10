package com.pagos.yapelistener

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class YapeNotificationListenerService : NotificationListenerService() {

    companion object {
        const val YAPE_PACKAGE = "com.bcp.innovacxion.yapeapp"
    }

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

        // 2. Auto-limpiar la notificacion de Yape para evitar saturacion de la bandeja Android
        if (Prefs.isAutoClearEnabled(applicationContext)) {
            try {
                cancelNotification(sbn.key)
            } catch (_: Exception) {
                // Ignorar si ya fue descartada
            }
        }

        // 3. Enviar al backend de forma asincrona
        ApiClient.flushQueueAsync(applicationContext)
    }
}
