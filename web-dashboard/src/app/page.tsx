import { redirect } from 'next/navigation';
import { createServerSupabase } from '@/lib/supabase/server';
import DashboardClient from '@/components/DashboardClient';

export default async function HomePage() {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, email, full_name, role, is_active, assigned_group_ids')
    .eq('id', user.id)
    .single();

  if (!profile?.is_active) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-white">
        <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center">
          <h1 className="text-xl font-bold">Cuenta pendiente de activación</h1>
          <p className="mt-2 text-sm text-slate-400">
            Tu usuario ({user.email}) está registrado, pero un administrador debe activarte en la tabla <code className="text-purple-300">profiles</code>.
          </p>
        </div>
      </main>
    );
  }

  return <DashboardClient profile={profile} />;
}
