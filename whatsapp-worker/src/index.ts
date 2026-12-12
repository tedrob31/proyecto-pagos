import 'dotenv/config';
import crypto from 'node:crypto';
import pino from 'pino';
import { Boom } from '@hapi/boom';
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
} from '@whiskeysockets/baileys';
import { createClient } from '@supabase/supabase-js';
import { analyzeVoucherImage } from './vision.js';
import { extractPeruPhone } from './phone.js';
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

function unwrapImageMessage(msg: WAMessage) {
  const m = msg.message;
  if (!m) return null;
  if (m.imageMessage) return m.imageMessage;
  if (m.ephemeralMessage?.message?.imageMessage) return m.ephemeralMessage.message.imageMessage;
  if (m.viewOnceMessage?.message?.imageMessage) return m.viewOnceMessage.message.imageMessage;
  if (m.viewOnceMessageV2?.message?.imageMessage) return m.viewOnceMessageV2.message.imageMessage;
  return null;
}

function unwrapTextMessage(msg: WAMessage): { text: string; quotedStanzaId: string | null } | null {
  const raw = msg.message?.ephemeralMessage?.message || msg.message;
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

async function startWhatsAppWorker() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['YapeControl', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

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

      // Descubrir grupos actuales y registrarlos como inactivos (silent) para habilitarlos desde el panel web
      try {
        const groups = await sock.groupFetchAllParticipating();
        const rows = Object.values(groups).map((g) => ({
          group_jid: g.id,
          name: g.subject || g.id,
          is_active: false,
          bot_mode: 'silent' as const,
        }));
        if (rows.length > 0) {
          await supabase
            .from('whatsapp_groups')
            .upsert(rows, { onConflict: 'group_jid', ignoreDuplicates: true });
          lastGroupsFetch = 0;
        }
      } catch (err) {
        logger.warn({ err }, 'No se pudieron sincronizar los grupos al conectar');
      }
    }

    if (connection === 'close') {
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

        const groupCfg = await getGroupConfig(remoteJid);
        if (!groupCfg || !groupCfg.is_active) continue;

        const senderPhone = (msg.key.participant || '').split('@')[0] || null;
        const imageMsg = unwrapImageMessage(msg);

        // Si es mensaje de texto separado (despues de la foto o respondiendo a la foto) con celular de 9 digitos
        if (!imageMsg) {
          const textInfo = unwrapTextMessage(msg);
          if (!textInfo) continue;

          const detectedPhone = extractPeruPhone(textInfo.text);
          if (!detectedPhone) continue;

          let updatedVoucherId: string | null = null;

          // 1. Si respondio citando un voucher especifico
          if (textInfo.quotedStanzaId) {
            const { data: updated } = await supabase
              .from('vouchers')
              .update({ customer_phone: detectedPhone })
              .eq('wa_message_id', textInfo.quotedStanzaId)
              .select('id')
              .maybeSingle();
            updatedVoucherId = updated?.id || null;
          }

          // 2. Si lo envio justo despues (ultimos 5 minutos) sin citar en el mismo grupo
          if (!updatedVoucherId) {
            const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
            let query = supabase
              .from('vouchers')
              .select('id')
              .eq('group_id', groupCfg.id)
              .is('customer_phone', null)
              .neq('status', 'discarded')
              .gte('created_at', fiveMinAgo)
              .order('created_at', { ascending: false })
              .limit(1);

            if (senderPhone) {
              query = query.eq('wa_sender_phone', senderPhone);
            }

            const { data: recentVoucher } = await query.maybeSingle();
            if (recentVoucher?.id) {
              await supabase
                .from('vouchers')
                .update({ customer_phone: detectedPhone })
                .eq('id', recentVoucher.id);
              updatedVoucherId = recentVoucher.id;
            }
          }

          if (updatedVoucherId) {
            logger.info(
              { group: groupCfg.name, voucherId: updatedVoucherId, customerPhone: detectedPhone },
              'Celular de cliente vinculado al voucher reciente'
            );
          }
          continue;
        }

        const rawCaption = imageMsg.caption?.trim() || null;
        const customerPhone = extractPeruPhone(rawCaption);

        logger.info({ group: groupCfg.name, waMessageId, customerPhone }, 'Imagen detectada en grupo autorizado');

        const buffer = (await downloadMediaMessage(
          msg,
          'buffer',
          {},
          { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
        )) as Buffer;

        const mimeType = imageMsg.mimetype || 'image/jpeg';
        const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg';
        const dateFolder = new Date().toISOString().slice(0, 10);
        const r2Prefix = (process.env.R2_PREFIX || 'yape-pago').trim().replace(/^\/+|\/+$/g, '');
        const imagePath = `${r2Prefix}/vouchers/${dateFolder}/${waMessageId}.${ext}`;
        const imageSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

        try {
          await uploadToR2(imagePath, buffer, mimeType);
        } catch (uploadErr) {
          logger.error({ uploadErr }, 'Error subiendo voucher a Cloudflare R2');
          continue;
        }

        const { parsed, raw } = await analyzeVoucherImage(buffer, mimeType);

        const { data: inserted, error: insertErr } = await supabase
          .from('vouchers')
          .insert({
            group_id: groupCfg.id,
            wa_message_id: waMessageId,
            wa_sender_phone: senderPhone,
            wa_sender_name: msg.pushName || null,
            customer_phone: customerPhone,
            raw_caption: rawCaption,
            image_path: imagePath,
            image_sha256: imageSha256,
            is_voucher: parsed.is_voucher,
            origin_wallet: parsed.origin_wallet,
            amount: parsed.amount,
            sender_name: parsed.sender_name,
            destination_name: parsed.destination_name,
            operation_number: parsed.operation_number,
            security_code: parsed.security_code,
            voucher_datetime: parsed.voucher_datetime,
            ai_confidence: parsed.confidence,
            raw_ai_json: raw,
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
          { voucherId: inserted.id, amount: parsed.amount, status: finalStatus },
          'Voucher procesado y conciliado'
        );

        // Respuesta opcional controlada por configuracion (silent por defecto para evitar bloqueos de Meta)
        if (groupCfg.bot_mode === 'react_only' && finalStatus !== 'discarded') {
          const emojiMap: Record<string, string> = {
            matched: '✅',
            duplicate: '⚠️',
            needs_review: '🔎',
            not_found: '❌',
          };
          const emoji = emojiMap[finalStatus];
          if (emoji) {
            await sock.sendMessage(remoteJid, { react: { text: emoji, key: msg.key } });
          }
        } else if (groupCfg.bot_mode === 'reply' && finalStatus !== 'discarded') {
          const replyMap: Record<string, string> = {
            matched: `✅ Pago validado: S/ ${parsed.amount?.toFixed(2) ?? '0.00'}${parsed.sender_name ? ` (${parsed.sender_name})` : ''}`,
            duplicate: `⚠️ Atención: este comprobante ya fue registrado anteriormente.`,
            needs_review: `🔎 Pago en revisión manual: S/ ${parsed.amount?.toFixed(2) ?? '0.00'}`,
            not_found: `❌ No se encontró aún un Yape recibido por S/ ${parsed.amount?.toFixed(2) ?? '0.00'}.`,
          };
          const replyText = replyMap[finalStatus];
          if (replyText) {
            await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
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
