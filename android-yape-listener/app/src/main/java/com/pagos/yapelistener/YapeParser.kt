package com.pagos.yapelistener

import java.security.MessageDigest
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale

data class ParsedYapePayment(
    val amount: Double,
    val senderName: String,
    val securityCode: String?,
    val receivedAtIso: String,
    val idempotencyKey: String,
    val rawTitle: String,
    val rawText: String
)

object YapeParser {
    private val AMOUNT_REGEX = Regex("""S/\.?\s*([0-9]{1,6}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)""", RegexOption.IGNORE_CASE)
    private val SECURITY_CODE_REGEX = Regex("""(?:c[oó]d(?:\.|igo)?\s*(?:de)?\s*seguridad(?:\s*es)?\s*:?\s*)(\d{3})""", RegexOption.IGNORE_CASE)

    // Formato clasico: "JUAN PEREZ te envió un pago por S/ 25.50. El cód. de seguridad es: 482"
    private val SENDER_BEFORE_REGEX = Regex("""^(.+?)\s+te\s+(?:envi[oó]|yape[oó]|transfiri[oó])""", RegexOption.IGNORE_CASE)

    // Formato alternativo interoperable: "Recibiste un pago de JUAN PEREZ por S/ 25.50"
    private val SENDER_AFTER_DE_REGEX = Regex("""(?:pago|yapeo|transferencia)\s+de\s+(.+?)\s+por\s+S/""", RegexOption.IGNORE_CASE)

    private val PAYMENT_KEYWORDS = listOf("envió", "envio", "pago", "yapeó", "yapeo", "recibiste", "recibido")

    fun parse(title: String, text: String, postTimeMillis: Long): ParsedYapePayment? {
        val cleanTitle = title.trim()
        val cleanText = text.trim()
        val combined = "$cleanTitle $cleanText".lowercase(Locale.ROOT)

        // Ignorar promociones o avisos de Yape que no sean pagos entrantes
        if (PAYMENT_KEYWORDS.none { combined.contains(it) }) {
            return null
        }

        val amountMatch = AMOUNT_REGEX.find(cleanText) ?: AMOUNT_REGEX.find(cleanTitle) ?: return null
        val amountStr = amountMatch.groupValues[1].replace(",", "")
        val amount = amountStr.toDoubleOrNull() ?: return null
        if (amount <= 0.0) return null

        val securityCode = SECURITY_CODE_REGEX.find(cleanText)?.groupValues?.getOrNull(1)
            ?: SECURITY_CODE_REGEX.find(cleanTitle)?.groupValues?.getOrNull(1)

        val senderName = extractSenderName(cleanText)
            ?: extractSenderName(cleanTitle)
            ?: "Remitente Yape"

        val receivedAtIso = DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(postTimeMillis))

        // Bucket de 10 segundos + monto + nombre + codigo para idempotencia segura
        val timeBucket = postTimeMillis / 10_000L
        val keySeed = "$timeBucket|${String.format(Locale.US, "%.2f", amount)}|${senderName.lowercase(Locale.ROOT)}|${securityCode ?: ""}"
        val idempotencyKey = sha256(keySeed)

        return ParsedYapePayment(
            amount = amount,
            senderName = senderName,
            securityCode = securityCode,
            receivedAtIso = receivedAtIso,
            idempotencyKey = idempotencyKey,
            rawTitle = cleanTitle,
            rawText = cleanText
        )
    }

    private fun extractSenderName(source: String): String? {
        val m1 = SENDER_BEFORE_REGEX.find(source)
        if (m1 != null) {
            return m1.groupValues[1]
                .replace(Regex("""^(?:Yape!?\s*[-:]?\s*)""", RegexOption.IGNORE_CASE), "")
                .trim()
                .takeIf { it.isNotBlank() }
        }
        val m2 = SENDER_AFTER_DE_REGEX.find(source)
        if (m2 != null) {
            return m2.groupValues[1].trim().takeIf { it.isNotBlank() }
        }
        return null
    }

    private fun sha256(input: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
