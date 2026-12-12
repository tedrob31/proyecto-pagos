-- Migration: 202612110002_remove_supabase_storage_policies
-- Migramos almacenamiento de imagenes a Cloudflare R2 (bucket cdn / cdn.r4tlabs.com)
-- Nota: los objetos y buckets de Supabase Storage se eliminan desde Dashboard > Storage o Storage API (por trigger protect_delete).

drop policy if exists "vouchers_bucket_select_staff" on storage.objects;
drop policy if exists "vouchers_bucket_insert_operator" on storage.objects;
drop policy if exists "vouchers_bucket_update_operator" on storage.objects;
drop policy if exists "receipts_bucket_select_staff" on storage.objects;
drop policy if exists "receipts_bucket_insert_operator" on storage.objects;
drop policy if exists "receipts_bucket_update_operator" on storage.objects;
