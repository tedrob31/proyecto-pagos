/**
 * Extrae y normaliza un numero de celular peruano a 9 digitos limpios (ej: "954670291").
 * Soporta formatos: "954670291", "+51954670291", "+51 954 670 291", "51 954-670-291", etc.
 */
export function extractPeruPhone(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.match(/(?<!\d)(?:\+?51[\s.\-()]*)?(9(?:[\s.\-]*\d){8})(?!\d)/);
  if (!match) return null;
  const digits = match[1].replace(/\D/g, '');
  return /^9\d{8}$/.test(digits) ? digits : null;
}
