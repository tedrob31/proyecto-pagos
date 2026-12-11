package com.pagos.yapelistener

import android.content.Context

object Prefs {
    private const val PREF_NAME = "yape_receptor_prefs"
    private const val KEY_SERVER_URL = "server_url"
    private const val KEY_DEVICE_TOKEN = "device_token"
    private const val KEY_AUTO_CLEAR = "auto_clear_notifications"
    private const val KEY_CLEAR_DELAY_MIN = "clear_delay_minutes"

    fun getServerUrl(context: Context): String {
        val raw = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getString(KEY_SERVER_URL, "") ?: ""
        return raw.trim().trimEnd('/')
    }

    fun setServerUrl(context: Context, url: String) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, url.trim().trimEnd('/'))
            .apply()
    }

    fun getDeviceToken(context: Context): String {
        return (context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getString(KEY_DEVICE_TOKEN, "") ?: "").trim()
    }

    fun setDeviceToken(context: Context, token: String) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_DEVICE_TOKEN, token.trim())
            .apply()
    }

    fun isAutoClearEnabled(context: Context): Boolean {
        return context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_AUTO_CLEAR, true)
    }

    fun setAutoClearEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_AUTO_CLEAR, enabled)
            .apply()
    }

    fun getClearDelayMinutes(context: Context): Int {
        return context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .getInt(KEY_CLEAR_DELAY_MIN, 10)
    }

    fun setClearDelayMinutes(context: Context, minutes: Int) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_CLEAR_DELAY_MIN, minutes.coerceIn(0, 60))
            .apply()
    }
}
