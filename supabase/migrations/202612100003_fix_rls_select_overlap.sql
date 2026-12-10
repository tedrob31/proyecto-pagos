-- Migration: 003_fix_rls_select_overlap
-- Evita multiple_permissive_policies en SELECT para devices y whatsapp_groups

drop policy if exists "devices_manage_admin" on public.devices;
create policy "devices_insert_admin"
  on public.devices for insert
  to authenticated
  with check (private.is_admin());
create policy "devices_update_admin"
  on public.devices for update
  to authenticated
  using (private.is_admin())
  with check (private.is_admin());
create policy "devices_delete_admin"
  on public.devices for delete
  to authenticated
  using (private.is_admin());

drop policy if exists "whatsapp_groups_manage_admin" on public.whatsapp_groups;
create policy "whatsapp_groups_insert_admin"
  on public.whatsapp_groups for insert
  to authenticated
  with check (private.is_admin());
create policy "whatsapp_groups_update_admin"
  on public.whatsapp_groups for update
  to authenticated
  using (private.is_admin())
  with check (private.is_admin());
create policy "whatsapp_groups_delete_admin"
  on public.whatsapp_groups for delete
  to authenticated
  using (private.is_admin());
