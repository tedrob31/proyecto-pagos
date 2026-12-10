-- Migration: 002_storage_and_matching_rpc
-- Buckets privados de Storage + Funciones de conciliación atómica

-- ==========================================
-- 1. STORAGE BUCKETS (Privados)
-- ==========================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('vouchers', 'vouchers', false, 10485760, array['image/jpeg', 'image/png', 'image/webp']),
  ('receipts', 'receipts', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

-- Storage RLS Policies
create policy "vouchers_bucket_select_staff"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'vouchers' and private.is_active_staff());

create policy "receipts_bucket_select_staff"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'receipts' and private.is_active_staff());

create policy "receipts_bucket_insert_operator"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'receipts' and private.can_operate());

create policy "receipts_bucket_update_operator"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'receipts' and private.can_operate())
  with check (bucket_id = 'receipts' and private.can_operate());

-- ==========================================
-- 2. NORMALIZADOR DE NOMBRES
-- ==========================================
create or replace function private.normalize_name(p_input text)
returns text
language sql
immutable
set search_path = ''
as $$
  select trim(
    regexp_replace(
      lower(extensions.unaccent(coalesce(p_input, ''))),
      '[^a-z0-9 ]+',
      ' ',
      'g'
    )
  );
$$;

revoke all on function private.normalize_name(text) from public;
grant execute on function private.normalize_name(text) to authenticated, service_role;

-- ==========================================
-- 3. MOTOR DE CONCILIACION AUTOMATICA (RPC)
-- ==========================================
create or replace function public.reconcile_voucher(p_voucher_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_voucher public.vouchers%rowtype;
  v_dup_id uuid;
  v_payment_id uuid;
  v_candidate_count int;
  v_ref_time timestamptz;
begin
  select * into v_voucher
  from public.vouchers
  where id = p_voucher_id
  for update;

  if not found then
    return jsonb_build_object('status', 'error', 'message', 'Voucher no encontrado');
  end if;

  if v_voucher.status = 'matched' and v_voucher.matched_payment_id is not null then
    return jsonb_build_object('status', 'matched', 'payment_id', v_voucher.matched_payment_id);
  end if;

  -- 1. Si la IA determino que no es un voucher valido
  if not v_voucher.is_voucher or v_voucher.amount is null or v_voucher.amount <= 0 then
    update public.vouchers
    set status = 'discarded'
    where id = p_voucher_id;
    return jsonb_build_object('status', 'discarded');
  end if;

  -- 2. Control Anti-Fraude: imagen identica (SHA-256)
  select id into v_dup_id
  from public.vouchers
  where id <> p_voucher_id
    and image_sha256 = v_voucher.image_sha256
    and status in ('matched', 'needs_review', 'not_found')
  order by created_at asc
  limit 1;

  -- 2b. Control Anti-Fraude: mismo numero de operacion + billetera + monto
  if v_dup_id is null and v_voucher.operation_number is not null and length(trim(v_voucher.operation_number)) >= 4 then
    select id into v_dup_id
    from public.vouchers
    where id <> p_voucher_id
      and origin_wallet = v_voucher.origin_wallet
      and operation_number = v_voucher.operation_number
      and amount = v_voucher.amount
      and status in ('matched', 'needs_review')
    order by created_at asc
    limit 1;
  end if;

  if v_dup_id is not null then
    update public.vouchers
    set status = 'duplicate',
        duplicate_of_voucher_id = v_dup_id
    where id = p_voucher_id;
    return jsonb_build_object('status', 'duplicate', 'duplicate_of', v_dup_id);
  end if;

  v_ref_time := coalesce(v_voucher.voucher_datetime, v_voucher.created_at);

  -- 3. Nivel 1: Match Exacto (Yape -> Yape con codigo de seguridad de 3 digitos)
  if v_voucher.security_code is not null and length(trim(v_voucher.security_code)) = 3 then
    select id into v_payment_id
    from public.yape_payments
    where match_status = 'unmatched'
      and amount = v_voucher.amount
      and security_code = trim(v_voucher.security_code)
      and received_at between (v_ref_time - interval '60 minutes') and (v_ref_time + interval '60 minutes')
    order by abs(extract(epoch from (received_at - v_ref_time))) asc
    limit 1
    for update skip locked;

    if v_payment_id is not null then
      update public.yape_payments
      set match_status = 'matched'
      where id = v_payment_id;

      update public.vouchers
      set status = 'matched',
          matched_payment_id = v_payment_id,
          match_method = 'auto_exact'
      where id = p_voucher_id;

      return jsonb_build_object('status', 'matched', 'match_method', 'auto_exact', 'payment_id', v_payment_id);
    end if;
  end if;

  -- 4. Nivel 2: Match Interoperable (Plin/BCP/BBVA/etc -> nuestro Yape) por monto + nombre + ventana de tiempo
  select count(*) into v_candidate_count
  from public.yape_payments
  where match_status = 'unmatched'
    and amount = v_voucher.amount
    and received_at between (v_ref_time - interval '30 minutes') and (v_ref_time + interval '30 minutes');

  if v_candidate_count = 1 then
    select id into v_payment_id
    from public.yape_payments
    where match_status = 'unmatched'
      and amount = v_voucher.amount
      and received_at between (v_ref_time - interval '30 minutes') and (v_ref_time + interval '30 minutes')
      and (
        v_voucher.sender_name is null
        or extensions.similarity(private.normalize_name(sender_name), private.normalize_name(v_voucher.sender_name)) >= 0.35
      )
    limit 1
    for update skip locked;

    if v_payment_id is not null then
      update public.yape_payments
      set match_status = 'matched'
      where id = v_payment_id;

      update public.vouchers
      set status = 'matched',
          matched_payment_id = v_payment_id,
          match_method = 'auto_interop'
      where id = p_voucher_id;

      return jsonb_build_object('status', 'matched', 'match_method', 'auto_interop', 'payment_id', v_payment_id);
    end if;
  end if;

  -- 5. Nivel 3: Si hay candidatos del mismo monto pero ambiguos -> revision manual
  if v_candidate_count >= 1 then
    update public.vouchers
    set status = 'needs_review'
    where id = p_voucher_id;
    return jsonb_build_object('status', 'needs_review', 'candidates', v_candidate_count);
  end if;

  -- 6. Sin coincidencias aun
  update public.vouchers
  set status = 'not_found'
  where id = p_voucher_id;

  return jsonb_build_object('status', 'not_found');
end;
$$;

revoke all on function public.reconcile_voucher(uuid) from public;
grant execute on function public.reconcile_voucher(uuid) to authenticated, service_role;

-- ==========================================
-- 4. EMPAREJAMIENTO MANUAL EN 1 CLIC (RPC)
-- ==========================================
create or replace function public.manual_match_voucher(p_voucher_id uuid, p_payment_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_payment_status text;
begin
  if not private.can_operate() then
    raise exception 'No tienes permisos para conciliar pagos';
  end if;

  select match_status into v_payment_status
  from public.yape_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'Pago Yape no encontrado';
  end if;

  if v_payment_status = 'matched' then
    raise exception 'Este pago Yape ya fue conciliado con otro voucher';
  end if;

  update public.yape_payments
  set match_status = 'matched'
  where id = p_payment_id;

  update public.vouchers
  set status = 'matched',
      matched_payment_id = p_payment_id,
      match_method = 'manual',
      reviewed_by = (select auth.uid()),
      reviewed_at = now()
  where id = p_voucher_id;

  return jsonb_build_object('status', 'matched', 'match_method', 'manual', 'payment_id', p_payment_id);
end;
$$;

revoke all on function public.manual_match_voucher(uuid, uuid) from public;
grant execute on function public.manual_match_voucher(uuid, uuid) to authenticated, service_role;
