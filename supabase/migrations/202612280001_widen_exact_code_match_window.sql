-- Migration: 202612280001_widen_exact_code_match_window
-- Amplia Nivel 1 (monto + codigo de seguridad de 3 digitos):
-- Primero busca en +-60 min; si no encuentra (ej. voucher del dia anterior o fecha ilegible),
-- busca un pago unmatched exacto por monto + codigo de seguridad en los ultimos 15 dias.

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
  v_has_accounts boolean;
  v_matched_account public.destination_accounts%rowtype;
  v_norm_dest text;
  v_clean_phone text;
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

  -- 1. Si claramente NO es un voucher (alta confianza >= 0.70) -> descartar
  if not v_voucher.is_voucher and coalesce(v_voucher.ai_confidence, 0) >= 0.70 then
    update public.vouchers
    set status = 'discarded'
    where id = p_voucher_id;
    return jsonb_build_object('status', 'discarded');
  end if;

  -- 1b. Foto borrosa / baja nitidez (< 0.70) o sin monto legible -> revision manual
  if coalesce(v_voucher.ai_confidence, 0) < 0.70 or v_voucher.amount is null or v_voucher.amount <= 0 then
    update public.vouchers
    set status = 'needs_review',
        notes = coalesce(notes, 'Baja nitidez o lectura incompleta — verificar foto manualmente')
    where id = p_voucher_id;
    return jsonb_build_object('status', 'needs_review', 'reason', 'low_confidence');
  end if;

  -- 2. Control Anti-Fraude: imagen identica (SHA-256)
  select id into v_dup_id
  from public.vouchers
  where id <> p_voucher_id
    and image_sha256 = v_voucher.image_sha256
    and status in ('matched', 'needs_review', 'not_found', 'external_account')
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
      and status in ('matched', 'needs_review', 'external_account')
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

  -- 2c. Identificar cuenta destino configurada (principal vs secundaria/Plin)
  select exists (
    select 1 from public.destination_accounts where is_active = true
  ) into v_has_accounts;

  if v_has_accounts then
    v_norm_dest := private.normalize_name(v_voucher.destination_name);
    v_clean_phone := regexp_replace(coalesce(v_voucher.destination_phone_last4, ''), '[^0-9]', '', 'g');

    select da.* into v_matched_account
    from public.destination_accounts da
    where da.is_active = true
      and (
        (
          v_clean_phone <> ''
          and da.phone_last_digits is not null
          and length(regexp_replace(da.phone_last_digits, '[^0-9]', '', 'g')) >= 3
          and right(v_clean_phone, length(regexp_replace(da.phone_last_digits, '[^0-9]', '', 'g')))
              = regexp_replace(da.phone_last_digits, '[^0-9]', '', 'g')
        )
        or (
          v_norm_dest <> ''
          and exists (
            select 1
            from unnest(da.name_aliases) as alias
            where length(private.normalize_name(alias)) >= 3
              and v_norm_dest like '%' || private.normalize_name(alias) || '%'
          )
        )
      )
    order by da.auto_reconcile desc, da.created_at asc
    limit 1;

    if found then
      update public.vouchers
      set destination_account_id = v_matched_account.id
      where id = p_voucher_id;

      if not v_matched_account.auto_reconcile then
        update public.vouchers
        set status = 'external_account',
            notes = coalesce(notes, 'Registrado en cuenta secundaria: ' || v_matched_account.label)
        where id = p_voucher_id;
        return jsonb_build_object(
          'status', 'external_account',
          'account_id', v_matched_account.id,
          'account_label', v_matched_account.label
        );
      end if;
    elsif v_norm_dest <> '' and coalesce(v_voucher.ai_confidence, 0) >= 0.80 then
      update public.vouchers
      set status = 'needs_review',
          notes = coalesce(notes, 'Destinatario "' || v_voucher.destination_name || '" no coincide con tus cuentas configuradas')
      where id = p_voucher_id;
      return jsonb_build_object('status', 'needs_review', 'reason', 'unknown_destination');
    end if;
  end if;

  v_ref_time := coalesce(v_voucher.voucher_datetime, v_voucher.created_at);

  -- 3. Nivel 1A: Match Exacto cercano (Yape -> Yape con codigo de seguridad de 3 digitos, +-60 min)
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

    -- 3b. Nivel 1B: Fallback exacto (monto + codigo 3 digitos) hasta 15 dias atras
    -- Cubre vouchers enviados al dia siguiente o cuando Gemini no lee bien la fecha/año del voucher
    if v_payment_id is null then
      select id into v_payment_id
      from public.yape_payments
      where match_status = 'unmatched'
        and amount = v_voucher.amount
        and security_code = trim(v_voucher.security_code)
        and received_at >= (now() - interval '15 days')
      order by received_at desc
      limit 1
      for update skip locked;
    end if;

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

  -- 4. Nivel 2: Match Interoperable (Plin/BCP/BBVA/etc -> nuestro Yape)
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

  -- 5. Nivel 3: Candidatos ambiguos -> revision manual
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
