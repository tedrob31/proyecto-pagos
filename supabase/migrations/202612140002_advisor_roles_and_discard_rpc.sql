-- Migration: 202612140002_advisor_roles_and_discard_rpc
-- 1. Agrega rol 'asesora' y columna assigned_group_ids en profiles
-- 2. Restringe RLS de vouchers y whatsapp_groups para que cada asesora vea solo sus grupos
-- 3. Agrega funcion RPC discard_voucher (solo admin) que descarta un voucher y libera el pago Yape si estaba conciliado

alter table public.profiles
  drop constraint if exists profiles_role_check;

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('admin', 'cajero', 'auditor', 'asesora'));

alter table public.profiles
  add column if not exists assigned_group_ids uuid[] not null default '{}';

-- Helpers en esquema private (no expuesto a PostgREST)
create or replace function private.is_full_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and is_active = true
      and role in ('admin', 'cajero', 'auditor')
  );
$$;

create or replace function private.my_assigned_groups()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select assigned_group_ids
      from public.profiles
      where id = (select auth.uid())
        and is_active = true
    ),
    '{}'::uuid[]
  );
$$;

revoke all on function private.is_full_staff() from public;
revoke all on function private.my_assigned_groups() from public;
grant execute on function private.is_full_staff() to authenticated, service_role;
grant execute on function private.my_assigned_groups() to authenticated, service_role;

-- Actualizar RLS de vouchers: staff completo ve todo; asesora ve solo sus grupos asignados
drop policy if exists "vouchers_select_staff" on public.vouchers;
create policy "vouchers_select_staff"
  on public.vouchers for select
  to authenticated
  using (
    private.is_full_staff()
    or (
      private.is_active_staff()
      and group_id is not null
      and group_id = any(private.my_assigned_groups())
    )
  );

-- Actualizar RLS de whatsapp_groups: staff completo ve todo; asesora ve solo sus grupos asignados
drop policy if exists "whatsapp_groups_select_staff" on public.whatsapp_groups;
create policy "whatsapp_groups_select_staff"
  on public.whatsapp_groups for select
  to authenticated
  using (
    private.is_full_staff()
    or (
      private.is_active_staff()
      and id = any(private.my_assigned_groups())
    )
  );

-- Actualizar RLS de yape_payments, devices, expenses, cash_sessions: solo staff completo (no asesoras)
drop policy if exists "yape_payments_select_staff" on public.yape_payments;
create policy "yape_payments_select_staff"
  on public.yape_payments for select
  to authenticated
  using (private.is_full_staff());

drop policy if exists "devices_select_staff" on public.devices;
create policy "devices_select_staff"
  on public.devices for select
  to authenticated
  using (private.is_full_staff());

drop policy if exists "expenses_select_staff" on public.expenses;
create policy "expenses_select_staff"
  on public.expenses for select
  to authenticated
  using (private.is_full_staff());

drop policy if exists "cash_sessions_select_staff" on public.cash_sessions;
create policy "cash_sessions_select_staff"
  on public.cash_sessions for select
  to authenticated
  using (private.is_full_staff());

-- RPC atomica para descartar un voucher (solo admin)
create or replace function public.discard_voucher(p_voucher_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_matched_payment_id uuid;
begin
  if not private.is_admin() then
    raise exception 'Solo administradores pueden descartar vouchers';
  end if;

  select matched_payment_id into v_matched_payment_id
  from public.vouchers
  where id = p_voucher_id
  for update;

  if not found then
    raise exception 'Voucher no encontrado';
  end if;

  -- Si estaba conciliado con un pago Yape, liberarlo para que quede disponible
  if v_matched_payment_id is not null then
    update public.yape_payments
    set match_status = 'unmatched'
    where id = v_matched_payment_id;
  end if;

  update public.vouchers
  set status = 'discarded',
      matched_payment_id = null,
      match_method = null,
      reviewed_by = (select auth.uid()),
      reviewed_at = now(),
      notes = coalesce(nullif(trim(p_reason), ''), 'Descartado manualmente por administrador')
  where id = p_voucher_id;

  return jsonb_build_object('status', 'discarded', 'released_payment_id', v_matched_payment_id);
end;
$$;

revoke all on function public.discard_voucher(uuid, text) from public;
grant execute on function public.discard_voucher(uuid, text) to authenticated, service_role;
