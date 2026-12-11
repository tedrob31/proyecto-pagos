import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminSupabase } from '@/lib/supabase/admin';

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export async function GET(req: NextRequest) {
  try {
    const token = req.headers.get('x-device-token')?.trim();
    if (!token) {
      return NextResponse.json({ error: 'Token requerido' }, { status: 401 });
    }

    const admin = createAdminSupabase();
    const { data: device, error: devErr } = await admin
      .from('devices')
      .select('id, status')
      .eq('device_token_hash', sha256(token))
      .single();

    if (devErr || !device || device.status === 'disabled') {
      return NextResponse.json({ error: 'Dispositivo no autorizado' }, { status: 403 });
    }

    const { data: payments, error } = await admin
      .from('yape_payments')
      .select('id, amount, sender_name, security_code, received_at, match_status, source')
      .order('received_at', { ascending: false })
      .limit(25);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ payments: payments ?? [] });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error interno' },
      { status: 500 }
    );
  }
}
