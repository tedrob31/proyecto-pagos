-- Migration: 202612110001_customer_phone_and_manual_voucher
-- Agrega customer_phone (9 digitos limpios) a vouchers, soporte de fuente manual y politicas RLS para registro manual

alter table public.vouchers
  add column if not exists customer_phone text,
  add column if not exists raw_caption text;

create index if not exists idx_vouchers_customer_phone
  on public.vouchers (customer_phone)
  where customer_phone is not null;

-- Permitir a operadores/admins registrar vouchers manualmente desde el panel web
create policy "vouchers_insert_operator"
  on public.vouchers for insert
  to authenticated
  with check (private.can_operate());

-- Permitir subir fotos de vouchers manuales al bucket privado 'vouchers'
create policy "vouchers_bucket_insert_operator"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'vouchers' and private.can_operate());

create policy "vouchers_bucket_update_operator"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'vouchers' and private.can_operate())
  with check (bucket_id = 'vouchers' and private.can_operate());
