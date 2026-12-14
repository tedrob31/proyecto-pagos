-- Migration: 202612140001_wa_health_alerts
-- Agrega campos de monitoreo de errores/salud en whatsapp_session_state

alter table public.whatsapp_session_state
  add column if not exists last_error text,
  add column if not exists last_error_at timestamptz;
