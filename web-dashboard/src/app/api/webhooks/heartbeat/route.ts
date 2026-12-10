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
      return NextResponse.json({ error: 'Token requerido' }, { status: 401 });
    }

    const admin = createAdminSupabase();
    const { data: device, error } = await admin
      .from('devices')
      .select('id, status')
      .eq('device_token_hash', sha256(token))
      .single();

    if (error || !device || device.status === 'disabled') {
      return NextResponse.json({ error: 'Dispositivo no autorizado' }, { status: 403 });
    }

    const body = (await req.json()) as {
      battery_level?: number;
      is_charging?: boolean;
      listener_active?: boolean;
      app_version?: string;
    };

    const battery = typeof body.battery_level === 'number'
      ? Math.max(0, Math.min(100, Math.round(body.battery_level)))
      : null;

    await admin
      .from('devices')
      .update({
        battery_level: battery,
        is_charging: Boolean(body.is_charging),
        listener_active: Boolean(body.listener_active),
        app_version: body.app_version || null,
        last_heartbeat_at: new Date().toISOString(),
        status: 'online',
      })
      .eq('id', device.id);

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error interno' },
      { status: 500 }
    );
  }
}
