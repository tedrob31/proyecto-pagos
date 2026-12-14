-- Migration: 202612140004_destination_wallet_types
-- Reemplaza BANCO por bancos especificos (BCP, BBVA, INTERBANK, SCOTIABANK) en destination_accounts

alter table public.destination_accounts
  drop constraint if exists destination_accounts_wallet_type_check;

update public.destination_accounts
  set wallet_type = 'BCP'
  where wallet_type = 'BANCO';

alter table public.destination_accounts
  add constraint destination_accounts_wallet_type_check
  check (wallet_type in ('YAPE', 'PLIN', 'BCP', 'BBVA', 'INTERBANK', 'SCOTIABANK', 'OTRO'));
