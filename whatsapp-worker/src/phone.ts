function cleanWhatsAppText(text: string): string {
  return text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
}

/**
 * Extrae y normaliza un numero de celular peruano a 9 digitos limpios (ej: "954670291").
 * Soporta formatos: "954670291", "+51954670291", "+51 954 670 291", "51 954-670-291",
 * incluso con caracteres invisibles de copiado de WhatsApp.
 */
export function extractPeruPhone(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = cleanWhatsAppText(text);
  const match = cleaned.match(/(?<!\d)(?:\+?51[\s.\-()]*)?(9(?:[\s.\-]*\d){8})(?!\d)/);
  if (!match) return null;
  const digits = match[1].replace(/\D/g, '');
  return /^9\d{8}$/.test(digits) ? digits : null;
}

/**
 * Extrae una referencia de cliente desde texto de WhatsApp:
 * 1) Primero intenta celular peruano de 9 digitos ("954670291")
 * 2) Si no hay celular, intenta usuario tipo "@maria" / "@gonzalesempera"
 * Textos normales como "Ya esta la cancelacion" retornan null para esperar el mensaje siguiente.
 */
export function extractCustomerRef(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = cleanWhatsAppText(text);
  const phone = extractPeruPhone(cleaned);
  if (phone) return phone;

  const handleMatch = cleaned.match(/(?:^|[\s(])(@[a-zA-Z0-9._-]{2,32})(?=$|[\s),.;:!?])/);
  return handleMatch ? handleMatch[1] : null;
}
