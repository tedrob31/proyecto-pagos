# YapeControl — Control de Pagos Yape, Vouchers WhatsApp y Cuadre de Caja

Sistema propio para capturar pagos Yape en tiempo real sin saturación de notificaciones, validar capturas de vouchers enviadas por WhatsApp (Yape, Plin, BCP, BBVA, Interbank hacia tu Yape) con IA Vision y llevar egresos + cuadre de caja.

## Estructura del Proyecto

- `supabase/migrations/` — Esquema PostgreSQL, RLS, buckets privados (`vouchers`, `receipts`) y motor RPC de conciliación (ya aplicado en tu instancia `paxvstpnbjgueqwxsmyg`).
- `android-yape-listener/` — APK nativo en Kotlin (`NotificationListenerService` + auto-limpieza inmediata `cancelNotification()` + cola offline SQLite + heartbeat).
- `whatsapp-worker/` — Servicio Node.js + Baileys + Gemini Flash Vision (modo silencioso por defecto).
- `web-dashboard/` — Panel Next.js (Monitor Yape en vivo, Vouchers WhatsApp, Importador Excel Yape, Salidas/Egresos, Cuadre de Caja y Configuración QR/Dispositivos).
- `docker-compose.yml` — Despliegue listo para Portainer + Traefik.

## Puesta en Marcha Rápida

### 1. Crear tu primer usuario administrador en Supabase
En tu dashboard de Supabase (`Authentication > Users > Add user`), crea tu usuario con correo y contraseña (**Auto Confirm User**).  
El trigger automático lo promoverá a `role = 'admin'` y `is_active = true` por ser el primer usuario.

### 2. Desplegar en Portainer + Traefik
1. Copia `.env.example` a `.env` y completa:
   - `APP_DOMAIN` y `TRAEFIK_NETWORK` (el nombre exacto de tu red Docker de Traefik).
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` (desde Supabase → Project Settings → API).
   - `GEMINI_API_KEY` (desde Google AI Studio).
2. Despliega con Portainer Stacks o `docker compose up -d --build`.

### 3. Compilar e instalar el APK en el celular dedicado
- **Opción A (Sin Android Studio — recomendado):** Sube este repositorio a GitHub y ejecuta el workflow **Actions → Build Yape Receptor APK**. Descarga el artefacto `yape-receptor-apk` e instálalo en el celular dedicado.
- **Opción B (Local):** Abre `android-yape-listener` en Android Studio o ejecuta `gradle assembleDebug`.
- En el panel web (`Configuración → Celulares Receptores`), genera un token y pégalo junto a `https://pagos.tudominio.com` en el APK. Otorga el permiso de Notificaciones, desactiva el ahorro de batería y deja activada la **Auto-limpieza de notificaciones Yape**.

### 4. Vincular WhatsApp (Modo Silencioso)
1. En el panel web (`Configuración → WhatsApp Worker`), escanea el código QR con tu número dedicado de WhatsApp.
2. Los grupos aparecerán automáticamente: marca la casilla del grupo de vouchers y déjalo en **Silencioso (Recomendado)** (puedes activar reacciones o respuestas luego cuando desees).
