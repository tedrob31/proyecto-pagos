-- Migration: 001_init_schema
-- Sistema de Control de Pagos Yape, Vouchers WhatsApp y Cuadre de Caja

-- Extensions in extensions schema
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

-- Private schema for internal security/helper functions (not exposed via PostgREST)
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ==========================================
-- 1. PROFILES
-- ==========================================
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  role text not null default 'cajero' check (role in ('admin', 'cajero', 'auditor')),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Helper functions in private schema
create or replace function private.is_active_staff()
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
  );
$$;

create or replace function private.is_admin()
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
      and role = 'admin'
  );
$$;

create or replace function private.can_operate()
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
      and role in ('admin', 'cajero')
  );
$$;

revoke all on function private.is_active_staff() from public;
revoke all on function private.is_admin() from public;
revoke all on function private.can_operate() from public;
grant execute on function private.is_active_staff() to authenticated, service_role;
grant execute on function private.is_admin() to authenticated, service_role;
grant execute on function private.can_operate() to authenticated, service_role;

-- Trigger: auto-create profile on auth.users insert
-- First registered user automatically becomes active admin; subsequent users wait for admin activation
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_first_user boolean;
begin
  select not exists (select 1 from public.profiles) into v_is_first_user;

  insert into public.profiles (id, email, full_name, role, is_active)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, ''), '@', 1)),
    case when v_is_first_user then 'admin' else 'cajero' end,
    v_is_first_user
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- Profiles RLS
create policy "profiles_select_own_or_admin"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()) or private.is_admin());

create policy "profiles_update_admin"
  on public.profiles for update
  to authenticated
  using (private.is_admin())
  with check (private.is_admin());

-- ==========================================
-- 2. DEVICES (Celulares dedicados Yape)
-- ==========================================
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  device_token_hash text not null unique,
  battery_level smallint check (battery_level between 0 and 100),
  is_charging boolean not null default false,
  listener_active boolean not null default false,
  app_version text,
  last_heartbeat_at timestamptz,
  status text not null default 'offline' check (status in ('online', 'offline', 'disabled')),
  created_at timestamptz not null default now()
);

alter table public.devices enable row level security;

create policy "devices_select_staff"
  on public.devices for select
  to authenticated
  using (private.is_active_staff());

create policy "devices_manage_admin"
  on public.devices for all
  to authenticated
  using (private.is_admin())
  with check (private.is_admin());

-- ==========================================
-- 3. YAPE_PAYMENTS (Ingresos reales recibidos)
-- ==========================================
create table public.yape_payments (
  id uuid primary key default gen_random_uuid(),
  device_id uuid references public.devices(id) on delete set null,
  amount numeric(10,2) not null check (amount > 0),
  sender_name text not null,
  security_code text,
  received_at timestamptz not null,
  source text not null default 'apk_notification' check (source in ('apk_notification', 'excel_import', 'manual')),
  match_status text not null default 'unmatched' check (match_status in ('unmatched', 'matched', 'ignored')),
  idempotency_key text not null unique,
  raw_title text,
  raw_text text,
  created_at timestamptz not null default now()
);

create index idx_yape_payments_received_at on public.yape_payments (received_at desc);
create index idx_yape_payments_device_id on public.yape_payments (device_id);
create index idx_yape_payments_unmatched_lookup
  on public.yape_payments (amount, received_at desc)
  where match_status = 'unmatched';
create index idx_yape_payments_unmatched_code
  on public.yape_payments (amount, security_code)
  where match_status = 'unmatched' and security_code is not null;

alter table public.yape_payments enable row level security;

create policy "yape_payments_select_staff"
  on public.yape_payments for select
  to authenticated
  using (private.is_active_staff());

create policy "yape_payments_insert_operator"
  on public.yape_payments for insert
  to authenticated
  with check (private.can_operate());

create policy "yape_payments_update_operator"
  on public.yape_payments for update
  to authenticated
  using (private.can_operate())
  with check (private.can_operate());

-- ==========================================
-- 4. WHATSAPP_GROUPS & SESSION_STATE
-- ==========================================
create table public.whatsapp_groups (
  id uuid primary key default gen_random_uuid(),
  group_jid text not null unique,
  name text not null,
  is_active boolean not null default true,
  bot_mode text not null default 'silent' check (bot_mode in ('silent', 'react_only', 'reply')),
  created_at timestamptz not null default now()
);

alter table public.whatsapp_groups enable row level security;

create policy "whatsapp_groups_select_staff"
  on public.whatsapp_groups for select
  to authenticated
  using (private.is_active_staff());

create policy "whatsapp_groups_manage_admin"
  on public.whatsapp_groups for all
  to authenticated
  using (private.is_admin())
  with check (private.is_admin());

create table public.whatsapp_session_state (
  id text primary key default 'default',
  status text not null default 'disconnected' check (status in ('disconnected', 'qr_ready', 'connected')),
  qr_data text,
  connected_phone text,
  updated_at timestamptz not null default now()
);

insert into public.whatsapp_session_state (id, status) values ('default', 'disconnected')
on conflict (id) do nothing;

alter table public.whatsapp_session_state enable row level security;

create policy "whatsapp_session_select_staff"
  on public.whatsapp_session_state for select
  to authenticated
  using (private.is_active_staff());

create policy "whatsapp_session_manage_admin"
  on public.whatsapp_session_state for update
  to authenticated
  using (private.is_admin())
  with check (private.is_admin());

-- ==========================================
-- 5. VOUCHERS (Capturas de WhatsApp + IA Vision)
-- ==========================================
create table public.vouchers (
  id uuid primary key default gen_random_uuid(),
  group_id uuid references public.whatsapp_groups(id) on delete set null,
  wa_message_id text not null unique,
  wa_sender_phone text,
  wa_sender_name text,
  image_path text not null,
  image_sha256 text not null,
  is_voucher boolean not null default true,
  origin_wallet text check (origin_wallet in ('YAPE', 'PLIN', 'BCP', 'BBVA', 'INTERBANK', 'SCOTIABANK', 'OTRO')),
  amount numeric(10,2),
  sender_name text,
  destination_name text,
  operation_number text,
  security_code text,
  voucher_datetime timestamptz,
  ai_confidence numeric(3,2),
  raw_ai_json jsonb,
  status text not null default 'not_found' check (status in ('matched', 'duplicate', 'needs_review', 'not_found', 'discarded')),
  matched_payment_id uuid unique references public.yape_payments(id) on delete set null,
  duplicate_of_voucher_id uuid references public.vouchers(id) on delete set null,
  match_method text check (match_method in ('auto_exact', 'auto_interop', 'manual')),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  notes text,
  created_at timestamptz not null default now()
);

create index idx_vouchers_created_at on public.vouchers (created_at desc);
create index idx_vouchers_status on public.vouchers (status);
create index idx_vouchers_group_id on public.vouchers (group_id);
create index idx_vouchers_image_sha256 on public.vouchers (image_sha256);
create index idx_vouchers_operation_lookup
  on public.vouchers (origin_wallet, operation_number, amount)
  where operation_number is not null and status <> 'discarded';
create index idx_vouchers_reviewed_by on public.vouchers (reviewed_by);
create index idx_vouchers_duplicate_of on public.vouchers (duplicate_of_voucher_id);

alter table public.vouchers enable row level security;

create policy "vouchers_select_staff"
  on public.vouchers for select
  to authenticated
  using (private.is_active_staff());

create policy "vouchers_update_operator"
  on public.vouchers for update
  to authenticated
  using (private.can_operate())
  with check (private.can_operate());

-- ==========================================
-- 6. CASH_SESSIONS (Turnos / Cierres de Caja)
-- ==========================================
create table public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  opened_by uuid not null references public.profiles(id),
  closed_by uuid references public.profiles(id),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  opening_cash numeric(10,2) not null default 0,
  cash_inflows numeric(10,2) not null default 0,
  yape_total_snapshot numeric(10,2),
  expenses_total_snapshot numeric(10,2),
  counted_cash numeric(10,2),
  status text not null default 'open' check (status in ('open', 'closed')),
  notes text
);

create index idx_cash_sessions_status on public.cash_sessions (status, opened_at desc);
create index idx_cash_sessions_opened_by on public.cash_sessions (opened_by);
create index idx_cash_sessions_closed_by on public.cash_sessions (closed_by);

alter table public.cash_sessions enable row level security;

create policy "cash_sessions_select_staff"
  on public.cash_sessions for select
  to authenticated
  using (private.is_active_staff());

create policy "cash_sessions_insert_operator"
  on public.cash_sessions for insert
  to authenticated
  with check (private.can_operate() and opened_by = (select auth.uid()));

create policy "cash_sessions_update_operator"
  on public.cash_sessions for update
  to authenticated
  using (private.can_operate())
  with check (private.can_operate());

-- ==========================================
-- 7. EXPENSES (Salidas / Egresos de dinero)
-- ==========================================
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  cash_session_id uuid references public.cash_sessions(id) on delete set null,
  amount numeric(10,2) not null check (amount > 0),
  payment_method text not null default 'cash' check (payment_method in ('cash', 'yape', 'transfer')),
  category text not null default 'general',
  description text not null,
  has_receipt boolean not null default false,
  receipt_image_path text,
  created_by uuid not null references public.profiles(id),
  expense_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index idx_expenses_cash_session on public.expenses (cash_session_id);
create index idx_expenses_expense_at on public.expenses (expense_at desc);
create index idx_expenses_created_by on public.expenses (created_by);

alter table public.expenses enable row level security;

create policy "expenses_select_staff"
  on public.expenses for select
  to authenticated
  using (private.is_active_staff());

create policy "expenses_insert_operator"
  on public.expenses for insert
  to authenticated
  with check (private.can_operate() and created_by = (select auth.uid()));

create policy "expenses_update_operator"
  on public.expenses for update
  to authenticated
  using (private.can_operate())
  with check (private.can_operate());

create policy "expenses_delete_admin"
  on public.expenses for delete
  to authenticated
  using (private.is_admin());

-- ==========================================
-- 8. REALTIME PUBLICATION
-- ==========================================
alter publication supabase_realtime add table public.yape_payments;
alter publication supabase_realtime add table public.vouchers;
alter publication supabase_realtime add table public.devices;
alter publication supabase_realtime add table public.expenses;
alter publication supabase_realtime add table public.cash_sessions;
alter publication supabase_realtime add table public.whatsapp_session_state;
