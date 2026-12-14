-- Migration: 202612140003_manual_validate_voucher
-- Permite validar manualmente vouchers de Otras Cuentas, Por Revisar y No Encontrados
-- conservando el origen en match_method (manual_external | manual_review | manual_direct)

alter table public.vouchers
  drop constraint if exists vouchers_match_method_check;

alter table public.vouchers
  add constraint vouchers_match_method_check
  check (match_method in ('auto_exact', 'auto_interop', 'manual', 'manual_external', 'manual_review', 'manual_direct'));

create or replace function public.validate_voucher_manual(p_voucher_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_voucher public.vouchers%rowtype;
  v_method text;
begin
  if not private.can_operate() then
    raise exception 'No tienes permisos para validar vouchers';
  end if;

  select * into v_voucher
  from public.vouchers
  where id = p_voucher_id
  for update;

  if not found then
    raise exception 'Voucher no encontrado';
  end if;

  if v_voucher.status = 'matched' then
    return jsonb_build_object('status', 'matched', 'match_method', v_voucher.match_method);
  end if;

  v_method := case v_voucher.status
    when 'external_account' then 'manual_external'
    when 'needs_review' then 'manual_review'
    else 'manual_direct'
  end;

  update public.vouchers
  set status = 'matched',
      match_method = v_method,
      reviewed_by = (select auth.uid()),
      reviewed_at = now()
  where id = p_voucher_id;

  return jsonb_build_object('status', 'matched', 'match_method', v_method);
end;
$$;

revoke all on function public.validate_voucher_manual(uuid) from public;
grant execute on function public.validate_voucher_manual(uuid) to authenticated, service_role;
