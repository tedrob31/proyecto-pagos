import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { createAdminSupabase } from '@/lib/supabase/admin';

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('is_active')
    .eq('id', user.id)
    .single();

  if (!profile?.is_active) {
    return NextResponse.json({ error: 'Usuario inactivo' }, { status: 403 });
  }

  const body = (await req.json()) as { bucket?: 'vouchers' | 'receipts'; path?: string };
  const bucket = body.bucket === 'receipts' ? 'receipts' : 'vouchers';
  const path = body.path?.trim();

  if (!path) {
    return NextResponse.json({ error: 'Ruta de imagen requerida' }, { status: 400 });
  }

  const admin = createAdminSupabase();
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, 300);

  if (error || !data?.signedUrl) {
    return NextResponse.json({ error: error?.message || 'No se pudo generar URL' }, { status: 500 });
  }

  return NextResponse.json({ url: data.signedUrl });
}
