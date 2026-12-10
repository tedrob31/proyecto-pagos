package com.pagos.yapelistener

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

data class QueuedPayment(
    val id: Long,
    val amount: Double,
    val senderName: String,
    val securityCode: String?,
    val receivedAtIso: String,
    val idempotencyKey: String,
    val rawTitle: String,
    val rawText: String,
    val synced: Boolean,
    val retryCount: Int
)

class LocalQueueDb(context: Context) : SQLiteOpenHelper(context, "yape_queue.db", null, 1) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE payments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                amount REAL NOT NULL,
                sender_name TEXT NOT NULL,
                security_code TEXT,
                received_at TEXT NOT NULL,
                idempotency_key TEXT NOT NULL UNIQUE,
                raw_title TEXT,
                raw_text TEXT,
                synced INTEGER NOT NULL DEFAULT 0,
                retry_count INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Migraciones futuras
    }

    fun enqueue(payment: ParsedYapePayment): Long {
        val values = ContentValues().apply {
            put("amount", payment.amount)
            put("sender_name", payment.senderName)
            put("security_code", payment.securityCode)
            put("received_at", payment.receivedAtIso)
            put("idempotency_key", payment.idempotencyKey)
            put("raw_title", payment.rawTitle)
            put("raw_text", payment.rawText)
            put("synced", 0)
            put("retry_count", 0)
            put("created_at", System.currentTimeMillis())
        }
        return writableDatabase.insertWithOnConflict("payments", null, values, SQLiteDatabase.CONFLICT_IGNORE)
    }

    fun getPending(limit: Int = 25): List<QueuedPayment> {
        val list = mutableListOf<QueuedPayment>()
        readableDatabase.rawQuery(
            "SELECT id, amount, sender_name, security_code, received_at, idempotency_key, raw_title, raw_text, synced, retry_count FROM payments WHERE synced = 0 ORDER BY id ASC LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                list.add(
                    QueuedPayment(
                        id = c.getLong(0),
                        amount = c.getDouble(1),
                        senderName = c.getString(2),
                        securityCode = c.getString(3),
                        receivedAtIso = c.getString(4),
                        idempotencyKey = c.getString(5),
                        rawTitle = c.getString(6) ?: "",
                        rawText = c.getString(7) ?: "",
                        synced = c.getInt(8) == 1,
                        retryCount = c.getInt(9)
                    )
                )
            }
        }
        return list
    }

    fun getRecent(limit: Int = 20): List<QueuedPayment> {
        val list = mutableListOf<QueuedPayment>()
        readableDatabase.rawQuery(
            "SELECT id, amount, sender_name, security_code, received_at, idempotency_key, raw_title, raw_text, synced, retry_count FROM payments ORDER BY id DESC LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                list.add(
                    QueuedPayment(
                        id = c.getLong(0),
                        amount = c.getDouble(1),
                        senderName = c.getString(2),
                        securityCode = c.getString(3),
                        receivedAtIso = c.getString(4),
                        idempotencyKey = c.getString(5),
                        rawTitle = c.getString(6) ?: "",
                        rawText = c.getString(7) ?: "",
                        synced = c.getInt(8) == 1,
                        retryCount = c.getInt(9)
                    )
                )
            }
        }
        return list
    }

    fun markSynced(id: Long) {
        val values = ContentValues().apply { put("synced", 1) }
        writableDatabase.update("payments", values, "id = ?", arrayOf(id.toString()))
    }

    fun incrementRetry(id: Long) {
        writableDatabase.execSQL("UPDATE payments SET retry_count = retry_count + 1 WHERE id = ?", arrayOf(id))
    }

    fun pruneOldSynced(keepLast: Int = 200) {
        writableDatabase.execSQL(
            "DELETE FROM payments WHERE synced = 1 AND id NOT IN (SELECT id FROM payments ORDER BY id DESC LIMIT ?)",
            arrayOf(keepLast)
        )
    }
}
