import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { createServerSupabase } from '@/lib/supabase/server';
import { createAdminSupabase } from '@/lib/supabase/admin';

export async function POST(req: NextRequest) {
  try {
    const supabase = await createServerSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role, is_active')
      .eq('id', user.id)
      .single();

    if (!profile?.is_active || !['admin', 'cajero'].includes(profile.role)) {
      return NextResponse.json({ error: 'Sin permisos para importar Excel' }, { status: 403 });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    if (!file) {
      return NextResponse.json({ error: 'Archivo Excel/CSV requerido' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const workbook = XLSX.read(Buffer.from(arrayBuffer), { type: 'buffer' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { defval: '' });

    const toInsert: Array<{
      amount: number;
      sender_name: string;
      security_code: string | null;
      received_at: string;
      source: 'excel_import';
      idempotency_key: string;
      raw_text: string;
    }> = [];

    for (const row of rows) {
      const normalizedEntries = Object.entries(row).map(([k, v]) => [k.toLowerCase().trim(), String(v ?? '').trim()]);
      const map = Object.fromEntries(normalizedEntries);

      // Filtrar solo ingresos (ignorar yapeos salientes / "TE PAGÓ" vs "PAGASTE")
      const tipo = (map['tipo de transacción'] || map['tipo'] || '').toLowerCase();
      if (tipo && (tipo.includes('pagaste') || tipo.includes('enviaste') || tipo.includes('salida'))) {
        continue;
      }

      const rawAmount = (map['monto'] || map['importe'] || map['amount'] || '').replace(/[^\d.,-]/g, '').replace(',', '.');
      const amount = Number.parseFloat(rawAmount);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      const sender = map['origen'] || map['remitente'] || map['de'] || map['nombre'] || 'Importado Excel Yape';
      const rawDate = map['fecha de operación'] || map['fecha'] || map['fecha y hora'] || '';
      const parsedDate = rawDate && !Number.isNaN(Date.parse(rawDate))
        ? new Date(rawDate).toISOString()
        : new Date().toISOString();

      const keySeed = `excel|${parsedDate.slice(0, 16)}|${amount.toFixed(2)}|${sender.toLowerCase()}`;
      const idempotencyKey = crypto.createHash('sha256').update(keySeed).digest('hex');

      toInsert.push({
        amount: Number(amount.toFixed(2)),
        sender_name: sender,
        security_code: null,
        received_at: parsedDate,
        source: 'excel_import',
        idempotency_key: idempotencyKey,
        raw_text: JSON.stringify(row),
      });
    }

    if (toInsert.length === 0) {
      return NextResponse.json({ imported: 0, message: 'No se encontraron ingresos válidos en el archivo' });
    }

    const admin = createAdminSupabase();
    const { data, error } = await admin
      .from('yape_payments')
      .upsert(toInsert, { onConflict: 'idempotency_key', ignoreDuplicates: true })
      .select('id');

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      imported: data?.length ?? 0,
      scanned: toInsert.length,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error procesando archivo' },
      { status: 500 }
    );
  }
}
