export interface ExtractedVoucher {
  is_voucher: boolean;
  origin_wallet: 'YAPE' | 'PLIN' | 'BCP' | 'BBVA' | 'INTERBANK' | 'SCOTIABANK' | 'OTRO' | null;
  amount: number | null;
  sender_name: string | null;
  destination_name: string | null;
  destination_phone_last4: string | null;
  operation_number: string | null;
  security_code: string | null;
  voucher_datetime: string | null;
  confidence: number;
}

const VOUCHER_PROMPT = `Eres un extractor experto de comprobantes de pago bancarios y billeteras digitales de Perú (Yape, Plin, BCP, BBVA, Interbank, Scotiabank).
Analiza la imagen y devuelve ÚNICAMENTE un JSON válido con esta estructura exacta:
{
  "is_voucher": boolean,
  "origin_wallet": "YAPE" | "PLIN" | "BCP" | "BBVA" | "INTERBANK" | "SCOTIABANK" | "OTRO" | null,
  "amount": number | null,
  "sender_name": string | null,
  "destination_name": string | null,
  "destination_phone_last4": string | null,
  "operation_number": string | null,
  "security_code": string | null,
  "voucher_datetime": string | null,
  "confidence": number
}

Reglas estrictas:
1. Si la imagen NO es una captura o foto de comprobante de pago/transferencia, responde is_voucher: false y los demás campos en null.
2. "amount" debe ser número decimal sin símbolo de moneda (ej: 45.50).
3. "destination_name": en comprobantes de envío ("¡Yapeaste!", "Operación exitosa", "Envío a contactos", "Plin enviado"), el nombre principal que aparece debajo del monto o junto a "Contacto" / "Para" es el DESTINATARIO (quien recibe el dinero). Ponlo en "destination_name" y NO en "sender_name" (deja "sender_name" en null si el comprobante no muestra quién envió).
4. "destination_phone_last4": los últimos 3 o 4 dígitos visibles del celular destino si aparecen (ej: de "*** *** 856" extrae "856", de "•3856" extrae "3856"). Solo dígitos, o null si no aparece.
5. "security_code": solo los 3 dígitos del "Código de seguridad" si aparece en capturas de Yape (ej: "482"), sino null.
6. "operation_number": número de operación o transacción sin espacios, si aparece.
7. "voucher_datetime": fecha y hora en formato ISO-8601 con zona horaria de Perú (-05:00), ej: "2026-12-10T14:35:00-05:00". Si no se ve clara la fecha/hora, usa null.
8. "confidence": número entre 0.00 y 1.00 indicando tu confianza en la nitidez y lectura.`;

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000];

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function analyzeVoucherImage(
  imageBuffer: Buffer,
  mimeType: string
): Promise<{ parsed: ExtractedVoucher; raw: unknown }> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no está configurada');
  }

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = JSON.stringify({
    contents: [
      {
        parts: [
          { text: VOUCHER_PROMPT },
          {
            inline_data: {
              mime_type: mimeType || 'image/jpeg',
              data: imageBuffer.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  });

  let response: Response | null = null;
  let lastErrorText = '';

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(25_000),
      });

      if (response.ok) break;

      lastErrorText = await response.text();
      if (!RETRYABLE_STATUSES.has(response.status) || attempt === RETRY_DELAYS_MS.length) {
        throw new Error(`Error Gemini Vision (${response.status}): ${lastErrorText}`);
      }
    } catch (err) {
      if (attempt === RETRY_DELAYS_MS.length) {
        throw err instanceof Error ? err : new Error(String(err));
      }
    }
    await sleep(RETRY_DELAYS_MS[attempt]);
  }

  if (!response || !response.ok) {
    throw new Error(`Error Gemini Vision: ${lastErrorText || 'Sin respuesta tras reintentos'}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Respuesta vacía de Gemini Vision');
  }

  const rawParsed = JSON.parse(text) as Record<string, unknown>;
  const allowedWallets = new Set(['YAPE', 'PLIN', 'BCP', 'BBVA', 'INTERBANK', 'SCOTIABANK', 'OTRO']);
  const walletRaw = typeof rawParsed.origin_wallet === 'string' ? rawParsed.origin_wallet.toUpperCase() : null;

  const parsed: ExtractedVoucher = {
    is_voucher: Boolean(rawParsed.is_voucher),
    origin_wallet: walletRaw && allowedWallets.has(walletRaw)
      ? (walletRaw as ExtractedVoucher['origin_wallet'])
      : (rawParsed.is_voucher ? 'OTRO' : null),
    amount: typeof rawParsed.amount === 'number' && Number.isFinite(rawParsed.amount)
      ? Number(rawParsed.amount.toFixed(2))
      : null,
    sender_name: typeof rawParsed.sender_name === 'string' && rawParsed.sender_name.trim()
      ? rawParsed.sender_name.trim()
      : null,
    destination_name: typeof rawParsed.destination_name === 'string' && rawParsed.destination_name.trim()
      ? rawParsed.destination_name.trim()
      : null,
    destination_phone_last4: typeof rawParsed.destination_phone_last4 === 'string'
      ? rawParsed.destination_phone_last4.replace(/\D/g, '').slice(-4) || null
      : null,
    operation_number: typeof rawParsed.operation_number === 'string' && rawParsed.operation_number.trim()
      ? rawParsed.operation_number.replace(/\s+/g, '')
      : null,
    security_code: typeof rawParsed.security_code === 'string' && /^\d{3}$/.test(rawParsed.security_code.trim())
      ? rawParsed.security_code.trim()
      : null,
    voucher_datetime: typeof rawParsed.voucher_datetime === 'string' && !Number.isNaN(Date.parse(rawParsed.voucher_datetime))
      ? rawParsed.voucher_datetime
      : null,
    confidence: typeof rawParsed.confidence === 'number'
      ? Math.max(0, Math.min(1, Number(rawParsed.confidence.toFixed(2))))
      : 0.5,
  };

  return { parsed, raw: rawParsed };
}
