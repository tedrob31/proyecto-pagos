import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import pino from 'pino';
import { Boom } from '@hapi/boom';
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WAMessage,
} from '@whiskeysockets/baileys';
import { createClient } from '@supabase/supabase-js';
import { analyzeVoucherImage, type ExtractedVoucher } from './vision.js';
import { extractCustomerRef } from './phone.js';
import { uploadToR2 } from './r2.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const AUTH_DIR = process.env.WA_AUTH_DIR || './auth_info';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en variables de entorno');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

interface GroupConfig {
  id: string;
  group_jid: string;
  name: string;
  is_active: boolean;
  bot_mode: 'silent' | 'react_only' | 'reply';
}

let cachedGroups = new Map<string, GroupConfig>();
let lastGroupsFetch = 0;

// Deduplicacion en memoria para evitar doble disparo de Baileys en segundos
// (incluye fotos HD de WhatsApp que llegan como 2 eventos: version normal + version HD 5MB)
const seenMessageIds = new Set<string>();
const recentImageBurst = new Map<string, number>();
const recentVoucherContentBurst = new Map<string, number>();

function isContentBurstDuplicate(groupId: string, parsed: ExtractedVoucher | null): boolean {
  if (!parsed || !parsed.amount) return false;
  const fingerprint = parsed.operation_number
    ? `op:${parsed.origin_wallet || ''}:${parsed.operation_number}:${parsed.amount}`
    : parsed.security_code
    ? `code:${parsed.security_code}:${parsed.amount}`
    : null;
  if (!fingerprint) return false;

  const now = Date.now();
  for (const [k, ts] of recentVoucherContentBurst.entries()) {
    if (now - ts > 45_000) recentVoucherContentBurst.delete(k);
  }
  const key = `${groupId}:${fingerprint}`;
  const prev = recentVoucherContentBurst.get(key);
  if (prev && now - prev <= 45_000) {
    return true;
  }
  recentVoucherContentBurst.set(key, now);
  return false;
}

// Cola temporal de referencias (@usuario o celular) que llegan 1-5s despues de la foto
// mientras Gemini Vision todavia esta procesando la imagen (evita condicion de carrera)
const pendingRefsByGroupSender = new Map<string, { ref: string; ts: number }>();

// Cola temporal (5 minutos) para vouchers `not_found`:
// primero reacciona ⏳; si llega el pago Yape en <=5 min cambia a ✅, si vence el tiempo cambia a ❌
interface PendingNotFoundEntry {
  voucherId: string;
  remoteJid: string;
  msgKey: WAMessage['key'];
  botMode: GroupConfig['bot_mode'];
  amount: number | null;
  expiresAt: number;
}
const pendingNotFoundMap = new Map<string, PendingNotFoundEntry>();
const NOT_FOUND_WAIT_MS = 5 * 60 * 1000;

function storePendingRef(groupId: string, ref: string) {
  const now = Date.now();
  for (const [k, v] of pendingRefsByGroupSender.entries()) {
    if (now - v.ts > 120_000) pendingRefsByGroupSender.delete(k);
  }
  pendingRefsByGroupSender.set(groupId, { ref, ts: now });
}

function consumePendingRef(groupId: string): string | null {
  const now = Date.now();
  const entry = pendingRefsByGroupSender.get(groupId);
  if (!entry) return null;
  pendingRefsByGroupSender.delete(groupId);
  return now - entry.ts <= 120_000 ? entry.ref : null;
}

function isBurstDuplicate(groupId: string, sha256: string): boolean {
  const now = Date.now();
  for (const [k, ts] of recentImageBurst.entries()) {
    if (now - ts > 30_000) recentImageBurst.delete(k);
  }
  const key = `${groupId}:${sha256}`;
  const prev = recentImageBurst.get(key);
  if (prev && now - prev <= 30_000) {
    return true;
  }
  recentImageBurst.set(key, now);
  return false;
}

async function reportWorkerError(message: string) {
  await supabase
    .from('whatsapp_session_state')
    .update({
      last_error: message.slice(0, 300),
      last_error_at: new Date().toISOString(),
    })
    .eq('id', 'default');
}

async function getGroupConfig(groupJid: string): Promise<GroupConfig | null> {
  const now = Date.now();
  if (now - lastGroupsFetch > 20_000) {
    const { data, error } = await supabase
      .from('whatsapp_groups')
      .select('id, group_jid, name, is_active, bot_mode');
    if (!error && data) {
      cachedGroups = new Map(data.map((g) => [g.group_jid, g as GroupConfig]));
      lastGroupsFetch = now;
    }
  }
  return cachedGroups.get(groupJid) || null;
}

async function updateSessionState(
  status: 'disconnected' | 'qr_ready' | 'connected',
  qrData: string | null,
  connectedPhone: string | null
) {
  await supabase.from('whatsapp_session_state').upsert({
    id: 'default',
    status,
    qr_data: qrData,
    connected_phone: connectedPhone,
    updated_at: new Date().toISOString(),
  });
}

function unwrapInnerMessage(raw: WAMessage['message'] | null | undefined, depth = 0): WAMessage['message'] | null {
  if (!raw || depth > 5) return null;
  if (raw.ephemeralMessage?.message) return unwrapInnerMessage(raw.ephemeralMessage.message, depth + 1);
  if (raw.viewOnceMessage?.message) return unwrapInnerMessage(raw.viewOnceMessage.message, depth + 1);
  if (raw.viewOnceMessageV2?.message) return unwrapInnerMessage(raw.viewOnceMessageV2.message, depth + 1);
  if (raw.viewOnceMessageV2Extension?.message) return unwrapInnerMessage(raw.viewOnceMessageV2Extension.message, depth + 1);
  if (raw.documentWithCaptionMessage?.message) return unwrapInnerMessage(raw.documentWithCaptionMessage.message, depth + 1);
  if (raw.editedMessage?.message) return unwrapInnerMessage(raw.editedMessage.message, depth + 1);
  if (raw.deviceSentMessage?.message) return unwrapInnerMessage(raw.deviceSentMessage.message, depth + 1);
  if (raw.associatedChildMessage?.message) return unwrapInnerMessage(raw.associatedChildMessage.message, depth + 1);
  return raw;
}

function unwrapImageMessage(msg: WAMessage): { mimetype?: string | null; caption?: string | null } | null {
  const m = unwrapInnerMessage(msg.message);
  if (!m) return null;
  if (m.imageMessage) return m.imageMessage;
  if (m.documentMessage) {
    const mime = (m.documentMessage.mimetype || '').toLowerCase();
    if (mime.startsWith('image/') || mime === 'application/pdf') {
      return {
        mimetype: m.documentMessage.mimetype,
        caption: m.documentMessage.caption || m.documentMessage.title || null,
      };
    }
  }
  return null;
}

function unwrapTextMessage(msg: WAMessage): { text: string; quotedStanzaId: string | null } | null {
  const raw = unwrapInnerMessage(msg.message);
  if (!raw) return null;
  if (raw.conversation) {
    return { text: raw.conversation, quotedStanzaId: null };
  }
  if (raw.extendedTextMessage?.text) {
    return {
      text: raw.extendedTextMessage.text,
      quotedStanzaId: raw.extendedTextMessage.contextInfo?.stanzaId || null,
    };
  }
  return null;
}

async function syncGroups(sock: ReturnType<typeof makeWASocket>) {
  try {
    const groups = await sock.groupFetchAllParticipating();
    const list = Object.values(groups);

    // Insertar grupos nuevos sin sobreescribir is_active / bot_mode de los existentes
    if (list.length > 0) {
      const newRows = list.map((g) => ({
        group_jid: g.id,
        name: g.subject || g.id,
        is_active: false,
        bot_mode: 'silent' as const,
      }));
      await supabase
        .from('whatsapp_groups')
        .upsert(newRows, { onConflict: 'group_jid', ignoreDuplicates: true });

      // Actualizar nombre si algun grupo fue renombrado
      for (const g of list) {
        if (g.subject) {
          await supabase
            .from('whatsapp_groups')
            .update({ name: g.subject })
            .eq('group_jid', g.id);
        }
      }
      lastGroupsFetch = 0;
    }

    await supabase
      .from('whatsapp_session_state')
      .update({ sync_groups_requested_at: null, updated_at: new Date().toISOString() })
      .eq('id', 'default');

    logger.info({ count: list.length }, 'Grupos de WhatsApp sincronizados');
  } catch (err) {
    logger.warn({ err }, 'No se pudieron sincronizar los grupos de WhatsApp');
  }
}

// Evitar que rechazos internos de Baileys (ej. sendRetryRequest bad-request 400) tumben el contenedor
process.on('unhandledRejection', (reason) => {
  logger.warn({ err: reason }, 'UnhandledRejection capturado (Baileys interno) — el worker sigue activo');
});

process.on('uncaughtException', (err) => {
  logger.error({ err }, 'UncaughtException capturado — el worker sigue activo');
});

// Cache simple en memoria para limitar reintentos de descifrado de Baileys (evita bucles MessageCounterError)
const retryStore = new Map<string, unknown>();
const msgRetryCounterCache = {
  get: <T>(key: string): T | undefined => retryStore.get(key) as T | undefined,
  set: <T>(key: string, value: T): void => {
    retryStore.set(key, value);
    if (retryStore.size > 1000) {
      const firstKey = retryStore.keys().next().value;
      if (firstKey) retryStore.delete(firstKey);
    }
  },
  del: (key: string): void => {
    retryStore.delete(key);
  },
  flushAll: (): void => {
    retryStore.clear();
  },
};

// Auto-curacion de Bad MAC: si libsignal reporta Bad MAC repetido para un dispositivo (ej. 64979365568688.2),
// borra SOLO ese archivo session-<id>.json corrupto para que WhatsApp renegocie la llave automaticamente sin pedir QR
const badMacCooldown = new Map<string, number>();
const origConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  origConsoleError(...args);
  try {
    const joined = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' ');
    if (joined.includes('Bad MAC') || joined.includes('MessageCounterError')) {
      const m = joined.match(/\b(\d{10,20}\.\d+)\b/);
      if (m) {
        const deviceSessionId = m[1];
        const now = Date.now();
        const last = badMacCooldown.get(deviceSessionId) || 0;
        if (now - last > 60_000) {
          badMacCooldown.set(deviceSessionId, now);
          const sessionFile = path.join(AUTH_DIR, `session-${deviceSessionId}.json`);
          fs.unlink(sessionFile)
            .then(() => {
              logger.warn({ deviceSessionId }, 'Auto-curación: sesión Signal corrupta (Bad MAC) eliminada para renegociar');
            })
            .catch(() => {});
        }
      }
    }
  } catch {
    // Nunca romper console.error
  }
};

async function startWhatsAppWorker() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const silentLogger = pino({ level: 'silent' });

  const sock = makeWASocket({
    version,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, silentLogger),
    },
    logger: silentLogger,
    printQRInTerminal: false,
    browser: ['YapeControl', 'Chrome', '1.0.0'],
    syncFullHistory: false,
    markOnlineOnConnect: false,
    msgRetryCounterCache,
    shouldIgnoreJid: (jid) => jid === 'status@broadcast' || jid.endsWith('@newsletter'),
  });

  let syncPollTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let pendingCheckTimer: NodeJS.Timeout | null = null;

  sock.ev.on('creds.update', saveCreds);

  // Auto-detectar nuevos grupos apenas te agreguen
  sock.ev.on('groups.upsert', async () => {
    await syncGroups(sock);
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      logger.info('Nuevo QR generado — disponible en el panel web para escanear');
      await updateSessionState('qr_ready', qr, null);
    }

    if (connection === 'open') {
      const phone = sock.user?.id?.split(':')[0] || null;
      logger.info({ phone }, 'WhatsApp conectado exitosamente');
      await updateSessionState('connected', null, phone);
      await syncGroups(sock);

      // Escuchar solicitudes del boton "Actualizar grupos" desde el panel web
      if (syncPollTimer) clearInterval(syncPollTimer);
      syncPollTimer = setInterval(async () => {
        const { data } = await supabase
          .from('whatsapp_session_state')
          .select('sync_groups_requested_at')
          .eq('id', 'default')
          .maybeSingle();
        if (data?.sync_groups_requested_at) {
          await syncGroups(sock);
        }
      }, 6_000);
      // Heartbeat cada 2 minutos para verificar salud en el panel web
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(async () => {
        await supabase
          .from('whatsapp_session_state')
          .update({
            status: 'connected',
            connected_phone: phone,
            updated_at: new Date().toISOString(),
          })
          .eq('id', 'default');
      }, 120_000);

      // Revision cada 10s de vouchers `not_found` en ventana de espera de 5 minutos (⏳ -> ✅ o ❌)
      if (pendingCheckTimer) clearInterval(pendingCheckTimer);
      pendingCheckTimer = setInterval(async () => {
        if (pendingNotFoundMap.size === 0) return;
        const ids = Array.from(pendingNotFoundMap.keys());
        const { data: rows } = await supabase
          .from('vouchers')
          .select('id, status')
          .in('id', ids);

        const statusById = new Map<string, string>();
        (rows || []).forEach((r) => statusById.set(r.id, r.status));
        const now = Date.now();

        for (const [id, entry] of pendingNotFoundMap.entries()) {
          const currentStatus = statusById.get(id);
          if (currentStatus === 'matched') {
            pendingNotFoundMap.delete(id);
            try {
              if (entry.botMode === 'react_only') {
                await sock.sendMessage(entry.remoteJid, { react: { text: '✅', key: entry.msgKey } });
              } else if (entry.botMode === 'reply') {
                const amtText = entry.amount != null ? ` — S/ ${entry.amount.toFixed(2)}` : '';
                await sock.sendMessage(entry.remoteJid, { text: `✅ Conforme${amtText}` });
              }
              logger.info({ voucherId: id }, 'Voucher not_found conciliado dentro de los 5 min — reacción actualizada a ✅');
            } catch (err) {
              logger.warn({ err, voucherId: id }, 'No se pudo actualizar reacción a ✅');
            }
          } else if (currentStatus && currentStatus !== 'not_found') {
            pendingNotFoundMap.delete(id);
          } else if (now >= entry.expiresAt) {
            pendingNotFoundMap.delete(id);
            try {
              if (entry.botMode === 'react_only') {
                await sock.sendMessage(entry.remoteJid, { react: { text: '❌', key: entry.msgKey } });
              } else if (entry.botMode === 'reply') {
                const amtText = entry.amount != null ? ` — S/ ${entry.amount.toFixed(2)}` : '';
                await sock.sendMessage(entry.remoteJid, { text: `❌ No encontrado aún en Yape${amtText}` });
              }
              logger.info({ voucherId: id }, 'Ventana de 5 min vencida sin pago Yape — reacción cambiada a ❌');
            } catch (err) {
              logger.warn({ err, voucherId: id }, 'No se pudo actualizar reacción a ❌ tras 5 min');
            }
          }
        }
      }, 10_000);
    }

    if (connection === 'close') {
      if (syncPollTimer) {
        clearInterval(syncPollTimer);
        syncPollTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (pendingCheckTimer) {
        clearInterval(pendingCheckTimer);
        pendingCheckTimer = null;
      }
      const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      logger.warn({ statusCode, shouldReconnect }, 'Conexión de WhatsApp cerrada');
      await updateSessionState('disconnected', null, null);
      if (shouldReconnect) {
        setTimeout(() => startWhatsAppWorker(), 5_000);
      } else {
        logger.error('Sesión cerrada (loggedOut). Borra la carpeta auth_info y reinicia para volver a vincular QR.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        const remoteJid = msg.key.remoteJid;
        const waMessageId = msg.key.id;
        if (!remoteJid || !waMessageId || !remoteJid.endsWith('@g.us')) continue;

        if (seenMessageIds.has(waMessageId)) continue;
        seenMessageIds.add(waMessageId);
        if (seenMessageIds.size > 2000) {
          const first = seenMessageIds.values().next().value;
          if (first) seenMessageIds.delete(first);
        }

        const groupCfg = await getGroupConfig(remoteJid);
        if (!groupCfg || !groupCfg.is_active) continue;

        const senderPhone = (msg.key.participant || '').split('@')[0] || null;
        const imageMsg = unwrapImageMessage(msg);

        // Si es mensaje de texto separado (despues de la foto o respondiendo a la foto) con celular o @usuario
        if (!imageMsg) {
          const textInfo = unwrapTextMessage(msg);
          if (!textInfo) {
            const keys = msg.message ? Object.keys(msg.message).filter((k) => k !== 'messageContextInfo' && k !== 'senderKeyDistributionMessage') : [];
            if (keys.length > 0 && !keys.includes('reactionMessage') && !keys.includes('protocolMessage')) {
              logger.info({ group: groupCfg.name, waMessageId, keys }, 'Mensaje sin imagen/texto en grupo autorizado');
            }
            continue;
          }

          const detectedRef = extractCustomerRef(textInfo.text);
          if (!detectedRef) continue;

          let updatedVoucherId: string | null = null;

          // 1. Si respondio citando un voucher especifico
          if (textInfo.quotedStanzaId) {
            const { data: updated } = await supabase
              .from('vouchers')
              .update({ customer_phone: detectedRef })
              .eq('wa_message_id', textInfo.quotedStanzaId)
              .select('id')
              .maybeSingle();
            updatedVoucherId = updated?.id || null;
          }

          // 2. Si lo envio justo despues (ultimos 5 minutos) sin citar en el mismo grupo
          if (!updatedVoucherId) {
            const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
            const { data: recentVoucher } = await supabase
              .from('vouchers')
              .select('id')
              .eq('group_id', groupCfg.id)
              .is('customer_phone', null)
              .neq('status', 'discarded')
              .gte('created_at', fiveMinAgo)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (recentVoucher?.id) {
              await supabase
                .from('vouchers')
                .update({ customer_phone: detectedRef })
                .eq('id', recentVoucher.id);
              updatedVoucherId = recentVoucher.id;
            }
          }

          if (updatedVoucherId) {
            logger.info(
              { group: groupCfg.name, voucherId: updatedVoucherId, customerRef: detectedRef },
              'Referencia de cliente (celular/@usuario) vinculada al voucher reciente'
            );
          } else {
            // La foto anterior probablemente sigue procesandose en Gemini Vision:
            // guardamos el celular/@usuario en memoria para pegarlo apenas termine el analisis
            storePendingRef(groupCfg.id, detectedRef);
            logger.info(
              { group: groupCfg.name, customerRef: detectedRef },
              'Referencia guardada en espera del voucher en procesamiento'
            );
          }
          continue;
        }

        const rawCaption = imageMsg.caption?.trim() || null;
        let customerRef = extractCustomerRef(rawCaption);

        logger.info({ group: groupCfg.name, waMessageId, customerRef }, 'Imagen detectada en grupo autorizado');

        const buffer = (await downloadMediaMessage(
          msg,
          'buffer',
          {},
          { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
        )) as Buffer;

        const mimeType = imageMsg.mimetype || 'image/jpeg';
        const ext = mimeType.includes('pdf')
          ? 'pdf'
          : mimeType.includes('png')
          ? 'png'
          : mimeType.includes('webp')
          ? 'webp'
          : 'jpg';
        const dateFolder = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Lima',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date());
        const r2Prefix = (process.env.R2_PREFIX || 'yape-pago').trim().replace(/^\/+|\/+$/g, '');
        const imagePath = `${r2Prefix}/vouchers/${dateFolder}/${waMessageId}.${ext}`;
        const imageSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

        // Evitar duplicados en rafaga (< 30s) por re-entregas de Baileys/WhatsApp
        if (isBurstDuplicate(groupCfg.id, imageSha256)) {
          logger.info({ group: groupCfg.name, waMessageId }, 'Imagen ignorada por duplicado en ráfaga (<30s)');
          continue;
        }

        try {
          await uploadToR2(imagePath, buffer, mimeType);
        } catch (uploadErr) {
          logger.error({ uploadErr }, 'Error subiendo voucher a Cloudflare R2');
          await reportWorkerError(`Error subiendo a R2: ${uploadErr instanceof Error ? uploadErr.message : String(uploadErr)}`);
          continue;
        }

        let parsed: ExtractedVoucher | null = null;
        let raw: unknown = null;
        let aiFallbackNote: string | null = null;

        try {
          const result = await analyzeVoucherImage(buffer, mimeType);
          parsed = result.parsed;
          raw = result.raw;
        } catch (aiErr) {
          const errMsg = aiErr instanceof Error ? aiErr.message : String(aiErr);
          logger.error({ err: aiErr }, 'Gemini Vision falló tras reintentos — guardando voucher para revisión manual');
          await reportWorkerError(`Gemini Vision falló (guardado en Revisar): ${errMsg}`);
          aiFallbackNote = 'Error temporal IA (503/timeout) — revisar foto y conciliar manualmente';
        }

        // Evitar duplicado tecnico de foto HD WhatsApp (llega version normal + HD con distinto sha256 en <45s)
        if (isContentBurstDuplicate(groupCfg.id, parsed)) {
          logger.info(
            { group: groupCfg.name, waMessageId, amount: parsed?.amount, op: parsed?.operation_number },
            'Foto HD / re-entrega duplicada ignorada (<45s) — no se registra ni reacciona ⚠️'
          );
          continue;
        }

        // Si el celular/@usuario llego en un mensaje separado mientras Gemini analizaba la foto, asociarlo ahora
        if (!customerRef) {
          customerRef = consumePendingRef(groupCfg.id);
        }

        const { data: inserted, error: insertErr } = await supabase
          .from('vouchers')
          .insert({
            group_id: groupCfg.id,
            wa_message_id: waMessageId,
            wa_sender_phone: senderPhone,
            wa_sender_name: msg.pushName || null,
            customer_phone: customerRef,
            raw_caption: rawCaption,
            image_path: imagePath,
            image_sha256: imageSha256,
            is_voucher: parsed ? parsed.is_voucher : true,
            origin_wallet: parsed?.origin_wallet ?? null,
            amount: parsed?.amount ?? null,
            sender_name: parsed?.sender_name ?? null,
            destination_name: parsed?.destination_name ?? null,
            destination_phone_last4: parsed?.destination_phone_last4 ?? null,
            operation_number: parsed?.operation_number ?? null,
            security_code: parsed?.security_code ?? null,
            voucher_datetime: parsed?.voucher_datetime ?? null,
            ai_confidence: parsed ? parsed.confidence : 0,
            raw_ai_json: raw,
            notes: aiFallbackNote,
          })
          .select('id')
          .single();

        if (insertErr) {
          if (insertErr.code === '23505') continue; // Mensaje ya procesado
          logger.error({ insertErr }, 'Error guardando voucher en Supabase');
          continue;
        }

        const { data: reconcileResult, error: rpcErr } = await supabase.rpc('reconcile_voucher', {
          p_voucher_id: inserted.id,
        });

        if (rpcErr) {
          logger.error({ rpcErr }, 'Error ejecutando reconcile_voucher');
          continue;
        }

        const finalStatus = (reconcileResult as { status?: string } | null)?.status || 'not_found';
        logger.info(
          { voucherId: inserted.id, amount: parsed?.amount ?? null, status: finalStatus },
          'Voucher procesado y conciliado'
        );

        // Respuesta opcional controlada por configuracion (silent por defecto)
        if (groupCfg.bot_mode === 'react_only' && finalStatus !== 'discarded') {
          if (finalStatus === 'not_found') {
            // Reaccion inicial ⏳ durante 5 min; si llega el Yape cambia a ✅, si vence cambia a ❌
            await sock.sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } });
            pendingNotFoundMap.set(inserted.id, {
              voucherId: inserted.id,
              remoteJid,
              msgKey: msg.key,
              botMode: 'react_only',
              amount: parsed?.amount ?? null,
              expiresAt: Date.now() + NOT_FOUND_WAIT_MS,
            });
          } else {
            const emojiMap: Record<string, string> = {
              matched: '✅',
              external_account: '⏳',
              duplicate: '⚠️',
              needs_review: '🔎',
            };
            const emoji = emojiMap[finalStatus];
            if (emoji) {
              await sock.sendMessage(remoteJid, { react: { text: emoji, key: msg.key } });
            }
          }
        } else if (groupCfg.bot_mode === 'reply' && finalStatus !== 'discarded') {
          if (finalStatus === 'not_found') {
            pendingNotFoundMap.set(inserted.id, {
              voucherId: inserted.id,
              remoteJid,
              msgKey: msg.key,
              botMode: 'reply',
              amount: parsed?.amount ?? null,
              expiresAt: Date.now() + NOT_FOUND_WAIT_MS,
            });
          } else {
            const amtText = parsed?.amount != null ? `S/ ${parsed.amount.toFixed(2)}` : '';
            const replyMap: Record<string, string> = {
              matched: `✅ Conforme${amtText ? ` — ${amtText}` : ''}`,
              external_account: `⏳ Por revisar (otra cuenta)${amtText ? ` — ${amtText}` : ''}`,
              duplicate: `⚠️ Duplicado — Este comprobante ya fue registrado anteriormente.`,
              needs_review: `🔎 Por revisar${amtText ? ` — ${amtText}` : ''}`,
            };
            const replyText = replyMap[finalStatus];
            if (replyText) {
              await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
            }
          }
        }
      } catch (err) {
        logger.error({ err }, 'Error procesando mensaje de WhatsApp');
      }
    }
  });
}

startWhatsAppWorker().catch((err) => {
  logger.fatal({ err }, 'Fallo crítico al iniciar WhatsApp Worker');
  process.exit(1);
});
