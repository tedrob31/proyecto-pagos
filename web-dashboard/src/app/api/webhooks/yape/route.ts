import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminSupabase } from '@/lib/supabase/admin';

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export async function POST(req: NextRequest) {
  try {
    const token = req.headers.get('x-device-token')?.trim();
    if (!token) {
      return NextResponse.json({ error: 'Token de dispositivo requerido' }, { status: 401 });
    }

    const admin = createAdminSupabase();
    const tokenHash = sha256(token);

    const { data: device, error: deviceErr } = await admin
      .from('devices')
      .select('id, status')
      .eq('device_token_hash', tokenHash)
      .single();

    if (deviceErr || !device || device.status === 'disabled') {
      return NextResponse.json({ error: 'Dispositivo no autorizado' }, { status: 403 });
    }

    const body = (await req.json()) as {
      amount?: number;
      sender_name?: string;
      security_code?: string | null;
      received_at?: string;
      idempotency_key?: string;
      raw_title?: string;
      raw_text?: string;
    };

    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !body.sender_name || !body.idempotency_key) {
      return NextResponse.json({ error: 'Payload inválido' }, { status: 400 });
    }

    const receivedAt = body.received_at && !Number.isNaN(Date.parse(body.received_at))
      ? body.received_at
      : new Date().toISOString();

    const { data: inserted, error: insertErr } = await admin
      .from('yape_payments')
      .upsert(
        {
          device_id: device.id,
          amount: Number(amount.toFixed(2)),
          sender_name: body.sender_name.trim(),
          security_code: body.security_code?.trim() || null,
          received_at: receivedAt,
          source: 'apk_notification',
          idempotency_key: body.idempotency_key.trim(),
          raw_title: body.raw_title || null,
          raw_text: body.raw_text || null,
        },
        { onConflict: 'idempotency_key', ignoreDuplicates: true }
      )
      .select('id')
      .maybeSingle();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    // Actualizar ultimo contacto del dispositivo
    await admin
      .from('devices')
      .update({ status: 'online', last_heartbeat_at: new Date().toISOString() })
      .eq('id', device.id);

    // Re-conciliar vouchers pendientes que hayan llegado antes que la notificacion de Yape
    if (inserted?.id) {
      const since = new Date(Date.now() - 45 * 60 * 1000).toISOString();
      const { data: pendingVouchers } = await admin
        .from('vouchers')
        .select('id')
        .in('status', ['not_found', 'needs_review'])
        .eq('amount', Number(amount.toFixed(2)))
        .gte('created_at', since)
        .limit(5);

      if (pendingVouchers && pendingVouchers.length > 0) {
        for (const v of pendingVouchers) {
          await admin.rpc('reconcile_voucher', { p_voucher_id: v.id });
        }
      }
    }

    return NextResponse.json({ ok: true, id: inserted?.id ?? null });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error interno' },
      { status: 500 }
    );
  }
}
