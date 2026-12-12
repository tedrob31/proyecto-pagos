import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { uploadToR2 } from '@/lib/r2';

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
      return NextResponse.json({ error: 'Sin permisos para subir archivos' }, { status: 403 });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const folder = formData.get('folder') === 'receipts' ? 'receipts' : 'vouchers';

    if (!file) {
      return NextResponse.json({ error: 'Archivo requerido' }, { status: 400 });
    }

    if (file.size > 10 * 1024 * 1024) {
      return NextResponse.json({ error: 'El archivo excede el límite de 10 MB' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const dateFolder = new Date().toISOString().slice(0, 10);
    const r2Prefix = (process.env.R2_PREFIX || 'yape-pago').trim().replace(/^\/+|\/+$/g, '');
    const relativeKey = `${r2Prefix}/${folder}/${dateFolder}/${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;

    await uploadToR2(relativeKey, buffer, file.type || 'image/jpeg');

    return NextResponse.json({ path: relativeKey, sha256 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error subiendo archivo a R2' },
      { status: 500 }
    );
  }
}
