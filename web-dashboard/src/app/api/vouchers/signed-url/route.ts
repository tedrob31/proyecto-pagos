import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { buildR2PublicUrl } from '@/lib/r2';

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

  const body = (await req.json()) as { path?: string };
  const path = body.path?.trim();

  if (!path) {
    return NextResponse.json({ error: 'Ruta de imagen requerida' }, { status: 400 });
  }

  return NextResponse.json({ url: buildR2PublicUrl(path) });
}
