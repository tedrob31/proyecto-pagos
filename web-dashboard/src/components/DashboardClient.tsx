'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  Ban,
  BarChart3,
  Battery,
  CheckCircle2,
  Eye,
  LogOut,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Smartphone,
  Trash2,
  Upload,
  Users,
  Wallet,
  MessageSquare,
  X,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

interface Profile {
  id: string;
  email: string | null;
  full_name: string | null;
  role: 'admin' | 'cajero' | 'auditor' | 'asesora';
  is_active: boolean;
  assigned_group_ids?: string[];
}

interface Device {
  id: string;
  name: string;
  battery_level: number | null;
  is_charging: boolean;
  listener_active: boolean;
  last_heartbeat_at: string | null;
  status: string;
}

interface YapePayment {
  id: string;
  amount: number;
  sender_name: string;
  security_code: string | null;
  received_at: string;
  source: string;
  match_status: 'unmatched' | 'matched' | 'ignored';
}

interface Voucher {
  id: string;
  group_id: string | null;
  destination_account_id: string | null;
  wa_sender_name: string | null;
  wa_sender_phone: string | null;
  customer_phone: string | null;
  raw_caption: string | null;
  image_path: string;
  origin_wallet: string | null;
  amount: number | null;
  sender_name: string | null;
  destination_name: string | null;
  destination_phone_last4: string | null;
  operation_number: string | null;
  security_code: string | null;
  voucher_datetime: string | null;
  ai_confidence: number | null;
  notes: string | null;
  status: 'matched' | 'duplicate' | 'needs_review' | 'not_found' | 'discarded' | 'external_account';
  match_method: string | null;
  matched_payment_id: string | null;
  duplicate_of_voucher_id: string | null;
  created_at: string;
}

interface DestinationAccount {
  id: string;
  label: string;
  wallet_type: 'YAPE' | 'PLIN' | 'BCP' | 'BBVA' | 'INTERBANK' | 'SCOTIABANK' | 'OTRO';
  name_aliases: string[];
  phone_last_digits: string | null;
  auto_reconcile: boolean;
  is_active: boolean;
}

function toPeruDateStr(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatPeruDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('es-PE', {
      timeZone: 'America/Lima',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return iso;
  }
}

function normalizePeruPhone(input: string): string | null {
  const match = input.match(/(?<!\d)(?:\+?51[\s.\-()]*)?(9(?:[\s.\-]*\d){8})(?!\d)/);
  if (!match) return null;
  const digits = match[1].replace(/\D/g, '');
  return /^9\d{8}$/.test(digits) ? digits : null;
}

function normalizeCustomerRef(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const phone = normalizePeruPhone(trimmed);
  if (phone) return phone;
  const handle = trimmed.match(/^@[a-zA-Z0-9._-]{2,32}$/);
  return handle ? handle[0] : null;
}

interface Expense {
  id: string;
  cash_session_id: string | null;
  amount: number;
  payment_method: 'cash' | 'yape' | 'transfer';
  category: string;
  description: string;
  has_receipt: boolean;
  receipt_image_path: string | null;
  expense_at: string;
}

interface CashSession {
  id: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  cash_inflows: number;
  yape_total_snapshot: number | null;
  expenses_total_snapshot: number | null;
  counted_cash: number | null;
  status: 'open' | 'closed';
  notes: string | null;
}

interface WhatsAppGroup {
  id: string;
  group_jid: string;
  name: string;
  is_active: boolean;
  bot_mode: 'silent' | 'react_only' | 'reply';
}

interface WhatsAppSession {
  status: 'disconnected' | 'qr_ready' | 'connected';
  qr_data: string | null;
  connected_phone: string | null;
  sync_groups_requested_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  updated_at: string;
}

type TabKey = 'yape' | 'vouchers' | 'caja' | 'metricas' | 'config';

function isCountableVoucher(v: Voucher): boolean {
  return v.status !== 'duplicate' && v.status !== 'discarded' && v.amount !== null && Number(v.amount) > 0;
}

function addDaysPeru(daysOffset: number): string {
  const d = new Date(Date.now() + daysOffset * 24 * 60 * 60 * 1000);
  return toPeruDateStr(d);
}

const MATCH_METHOD_SUBLABEL: Record<string, { label: string; cls: string }> = {
  auto_exact: { label: 'Automático APK', cls: 'text-emerald-700' },
  auto_interop: { label: 'Interoperable APK', cls: 'text-emerald-700' },
  manual: { label: 'Conciliado APK', cls: 'text-emerald-700' },
  manual_external: { label: 'Otra cuenta (validado)', cls: 'text-indigo-700' },
  manual_review: { label: 'Revisado (validado)', cls: 'text-amber-700' },
  manual_direct: { label: 'Validado manual', cls: 'text-purple-700' },
};

const VOUCHER_BADGE: Record<Voucher['status'], { label: string; cls: string }> = {
  matched: { label: 'VALIDADO', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  external_account: { label: 'OTRA CUENTA', cls: 'bg-indigo-100 text-indigo-800 border-indigo-200' },
  duplicate: { label: 'DUPLICADO', cls: 'bg-red-100 text-red-800 border-red-200' },
  needs_review: { label: 'REVISAR', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  not_found: { label: 'NO ENCONTRADO', cls: 'bg-orange-100 text-orange-800 border-orange-200' },
  discarded: { label: 'DESCARTADO', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
};

export default function DashboardClient({ profile }: { profile: Profile }) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const isAsesora = profile.role === 'asesora';
  const [tab, setTab] = useState<TabKey>(isAsesora ? 'vouchers' : 'yape');
  const [loading, setLoading] = useState(true);

  const [devices, setDevices] = useState<Device[]>([]);
  const [payments, setPayments] = useState<YapePayment[]>([]);
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [sessions, setSessions] = useState<CashSession[]>([]);
  const [groups, setGroups] = useState<WhatsAppGroup[]>([]);
  const [waSession, setWaSession] = useState<WhatsAppSession | null>(null);
  const [destAccounts, setDestAccounts] = useState<DestinationAccount[]>([]);
  const [allProfiles, setAllProfiles] = useState<Profile[]>([]);

  // Fechas para Asesora y Metricas Admin
  const initialToday = toPeruDateStr(new Date());
  const [advisorDate, setAdvisorDate] = useState<string>(initialToday);
  const [metricsFrom, setMetricsFrom] = useState<string>(initialToday);
  const [metricsTo, setMetricsTo] = useState<string>(initialToday);

  // Filtros y modales
  const [yapeSearch, setYapeSearch] = useState('');
  const [yapePage, setYapePage] = useState(1);
  const [voucherFilter, setVoucherFilter] = useState<string>('all');
  const [voucherGroupFilter, setVoucherGroupFilter] = useState<string>('all');
  const [voucherSearch, setVoucherSearch] = useState('');
  const [voucherPage, setVoucherPage] = useState(1);
  const [syncingGroups, setSyncingGroups] = useState(false);
  const PAGE_SIZE = 20;
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [matchingVoucher, setMatchingVoucher] = useState<Voucher | null>(null);
  const [selectedPaymentId, setSelectedPaymentId] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Modal Voucher Manual
  const [showManualVoucherModal, setShowManualVoucherModal] = useState(false);
  const [mvPhone, setMvPhone] = useState('');
  const [mvWallet, setMvWallet] = useState<'YAPE' | 'PLIN' | 'BCP' | 'BBVA' | 'INTERBANK' | 'SCOTIABANK' | 'OTRO'>('YAPE');
  const [mvAmount, setMvAmount] = useState('');
  const [mvSender, setMvSender] = useState('');
  const [mvSecCode, setMvSecCode] = useState('');
  const [mvOpNum, setMvOpNum] = useState('');
  const [mvFile, setMvFile] = useState<File | null>(null);
  const [mvSaving, setMvSaving] = useState(false);

  // Form egresos
  const [expAmount, setExpAmount] = useState('');
  const [expMethod, setExpMethod] = useState<'cash' | 'yape' | 'transfer'>('cash');
  const [expCategory, setExpCategory] = useState('Proveedor');
  const [expDesc, setExpDesc] = useState('');
  const [expHasReceipt, setExpHasReceipt] = useState(false);
  const [expFile, setExpFile] = useState<File | null>(null);

  // Form caja
  const [openingCash, setOpeningCash] = useState('0');
  const [cashInflows, setCashInflows] = useState('0');
  const [countedCash, setCountedCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');

  // Form nuevo dispositivo
  const [newDeviceName, setNewDeviceName] = useState('');
  const [createdDeviceToken, setCreatedDeviceToken] = useState<string | null>(null);

  // Form cuenta destino (crear o editar)
  const [editingAccId, setEditingAccId] = useState<string | null>(null);
  const [accLabel, setAccLabel] = useState('');
  const [accWallet, setAccWallet] = useState<DestinationAccount['wallet_type']>('YAPE');
  const [accAliases, setAccAliases] = useState('');
  const [accLastDigits, setAccLastDigits] = useState('');
  const [accAutoReconcile, setAccAutoReconcile] = useState(true);

  const fetchAll = useCallback(async () => {
    const [dRes, pRes, vRes, eRes, sRes, gRes, waRes, daRes, profRes] = await Promise.all([
      isAsesora
        ? Promise.resolve({ data: null })
        : supabase.from('devices').select('*').order('created_at', { ascending: false }),
      isAsesora
        ? Promise.resolve({ data: null })
        : supabase.from('yape_payments').select('*').order('received_at', { ascending: false }).limit(1000),
      supabase.from('vouchers').select('*').order('created_at', { ascending: false }).limit(1000),
      isAsesora
        ? Promise.resolve({ data: null })
        : supabase.from('expenses').select('*').order('expense_at', { ascending: false }).limit(200),
      isAsesora
        ? Promise.resolve({ data: null })
        : supabase.from('cash_sessions').select('*').order('opened_at', { ascending: false }).limit(20),
      supabase.from('whatsapp_groups').select('*').order('name', { ascending: true }),
      supabase.from('whatsapp_session_state').select('*').eq('id', 'default').maybeSingle(),
      supabase.from('destination_accounts').select('*').order('auto_reconcile', { ascending: false }).order('created_at', { ascending: true }),
      profile.role === 'admin'
        ? supabase.from('profiles').select('id, email, full_name, role, is_active, assigned_group_ids').order('created_at', { ascending: true })
        : Promise.resolve({ data: null }),
    ]);

    if (dRes.data) setDevices(dRes.data as Device[]);
    if (pRes.data) setPayments(pRes.data as YapePayment[]);
    if (vRes.data) setVouchers(vRes.data as Voucher[]);
    if (eRes.data) setExpenses(eRes.data as Expense[]);
    if (sRes.data) setSessions(sRes.data as CashSession[]);
    if (gRes.data) setGroups(gRes.data as WhatsAppGroup[]);
    if (waRes.data) setWaSession(waRes.data as WhatsAppSession);
    if (daRes.data) setDestAccounts(daRes.data as DestinationAccount[]);
    if (profRes.data) setAllProfiles(profRes.data as Profile[]);
    setLoading(false);
  }, [supabase, isAsesora, profile.role]);

  useEffect(() => {
    fetchAll();

    const channel = supabase
      .channel('pagos-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'yape_payments' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vouchers' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'devices' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_sessions' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_session_state' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_groups' }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'destination_accounts' }, () => fetchAll())
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchAll, supabase]);

  const openSession = sessions.find((s) => s.status === 'open') || null;
  const todayStr = toPeruDateStr(new Date());

  const todayPayments = payments.filter((p) => toPeruDateStr(p.received_at) === todayStr);
  const totalYapeToday = todayPayments.reduce((acc, p) => acc + Number(p.amount), 0);
  const matchedYapeToday = todayPayments
    .filter((p) => p.match_status === 'matched')
    .reduce((acc, p) => acc + Number(p.amount), 0);
  const pendingVouchersCount = vouchers.filter((v) => ['needs_review', 'not_found'].includes(v.status)).length;
  const duplicateVouchersCount = vouchers.filter((v) => v.status === 'duplicate').length;
  const todayExpensesTotal = expenses
    .filter((e) => toPeruDateStr(e.expense_at) === todayStr)
    .reduce((acc, e) => acc + Number(e.amount), 0);

  const primaryDevice = devices[0] || null;
  const isDeviceOnline = primaryDevice?.last_heartbeat_at
    ? Date.now() - Date.parse(primaryDevice.last_heartbeat_at) < 6 * 60 * 1000
    : false;

  const isWaHealthy =
    waSession?.status === 'connected' &&
    Boolean(waSession.updated_at) &&
    Date.now() - Date.parse(waSession.updated_at) < 5 * 60 * 1000;

  const hasRecentWaError =
    Boolean(waSession?.last_error && waSession?.last_error_at) &&
    Date.now() - Date.parse(waSession!.last_error_at!) < 2 * 60 * 60 * 1000;

  async function handleLogout() {
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  }

  async function openImagePreview(bucket: 'vouchers' | 'receipts', path: string) {
    const res = await fetch('/api/vouchers/signed-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bucket, path }),
    });
    const data = await res.json();
    if (data.url) setPreviewUrl(data.url);
    else setStatusMsg(data.error || 'No se pudo cargar la imagen');
  }

  async function handleManualMatch() {
    if (!matchingVoucher || !selectedPaymentId) return;
    const { error } = await supabase.rpc('manual_match_voucher', {
      p_voucher_id: matchingVoucher.id,
      p_payment_id: selectedPaymentId,
    });
    if (error) {
      setStatusMsg(`Error: ${error.message}`);
    } else {
      setStatusMsg('Voucher conciliado manualmente con éxito.');
      setMatchingVoucher(null);
      setSelectedPaymentId('');
      fetchAll();
    }
  }

  async function handleExcelUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    setStatusMsg('Importando archivo Excel de Yape...');
    const res = await fetch('/api/yape/import-excel', { method: 'POST', body: form });
    const data = await res.json();
    if (res.ok) {
      setStatusMsg(`Excel procesado: ${data.imported} pagos nuevos agregados (de ${data.scanned ?? 0} filas).`);
      fetchAll();
    } else {
      setStatusMsg(`Error importando Excel: ${data.error}`);
    }
    e.target.value = '';
  }

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number.parseFloat(expAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !expDesc.trim()) return;

    let receiptPath: string | null = null;
    if (expFile) {
      const form = new FormData();
      form.append('file', expFile);
      form.append('folder', 'receipts');
      const upRes = await fetch('/api/uploads', { method: 'POST', body: form });
      const upData = await upRes.json();
      if (!upRes.ok || !upData.path) {
        setStatusMsg(`Error subiendo comprobante a R2: ${upData.error || 'Error desconocido'}`);
        return;
      }
      receiptPath = upData.path;
    }

    const { error } = await supabase.from('expenses').insert({
      cash_session_id: openSession?.id || null,
      amount: Number(amount.toFixed(2)),
      payment_method: expMethod,
      category: expCategory,
      description: expDesc.trim(),
      has_receipt: expHasReceipt || Boolean(receiptPath),
      receipt_image_path: receiptPath,
      created_by: profile.id,
    });

    if (error) {
      setStatusMsg(`Error registrando salida: ${error.message}`);
    } else {
      setExpAmount('');
      setExpDesc('');
      setExpHasReceipt(false);
      setExpFile(null);
      setStatusMsg('Salida de dinero registrada.');
      fetchAll();
    }
  }

  async function handleOpenCashSession() {
    const { error } = await supabase.from('cash_sessions').insert({
      opened_by: profile.id,
      opening_cash: Number(openingCash) || 0,
      status: 'open',
    });
    if (error) setStatusMsg(error.message);
    else {
      setStatusMsg('Turno de caja abierto.');
      fetchAll();
    }
  }

  async function handleCloseCashSession() {
    if (!openSession) return;
    const sessionYape = payments
      .filter((p) => p.received_at >= openSession.opened_at)
      .reduce((a, b) => a + Number(b.amount), 0);
    const sessionExpenses = expenses
      .filter((e) => e.cash_session_id === openSession.id || e.expense_at >= openSession.opened_at)
      .reduce((a, b) => a + Number(b.amount), 0);

    const { error } = await supabase
      .from('cash_sessions')
      .update({
        closed_by: profile.id,
        closed_at: new Date().toISOString(),
        cash_inflows: Number(cashInflows) || 0,
        yape_total_snapshot: Number(sessionYape.toFixed(2)),
        expenses_total_snapshot: Number(sessionExpenses.toFixed(2)),
        counted_cash: Number(countedCash) || 0,
        status: 'closed',
        notes: closeNotes || null,
      })
      .eq('id', openSession.id);

    if (error) setStatusMsg(error.message);
    else {
      setCountedCash('');
      setCloseNotes('');
      setStatusMsg('Cierre de caja guardado correctamente.');
      fetchAll();
    }
  }

  async function handleCreateDevice(e: React.FormEvent) {
    e.preventDefault();
    if (!newDeviceName.trim()) return;
    const res = await fetch('/api/devices/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newDeviceName.trim() }),
    });
    const data = await res.json();
    if (res.ok) {
      setCreatedDeviceToken(data.token);
      setNewDeviceName('');
      fetchAll();
    } else {
      setStatusMsg(data.error || 'Error creando dispositivo');
    }
  }

  async function updateGroup(id: string, patch: Partial<WhatsAppGroup>) {
    await supabase.from('whatsapp_groups').update(patch).eq('id', id);
    fetchAll();
  }

  async function handleRequestSyncGroups() {
    setSyncingGroups(true);
    const { error } = await supabase
      .from('whatsapp_session_state')
      .update({ sync_groups_requested_at: new Date().toISOString() })
      .eq('id', 'default');

    if (error) {
      setStatusMsg(`Error solicitando actualización de grupos: ${error.message}`);
      setSyncingGroups(false);
      return;
    }

    setStatusMsg('Sincronizando grupos desde WhatsApp... espera unos segundos.');
    setTimeout(() => {
      fetchAll();
      setSyncingGroups(false);
    }, 7000);
  }

  async function handleEditVoucherPhone(v: Voucher) {
    const raw = window.prompt(
      'Ingresa el celular (9 dígitos, ej: 954670291) o usuario (@maria):',
      v.customer_phone || ''
    );
    if (raw === null) return;
    const trimmed = raw.trim();
    const cleaned = trimmed ? normalizeCustomerRef(trimmed) : null;
    if (trimmed && !cleaned) {
      setStatusMsg('Formato inválido. Ingresa un celular peruano de 9 dígitos o un usuario tipo @maria.');
      return;
    }
    const { error } = await supabase
      .from('vouchers')
      .update({ customer_phone: cleaned })
      .eq('id', v.id);
    if (error) setStatusMsg(`Error actualizando referencia: ${error.message}`);
    else {
      setStatusMsg(cleaned ? `Cliente ${cleaned} vinculado al voucher.` : 'Referencia removida del voucher.');
      fetchAll();
    }
  }

  async function handleCreateManualVoucher(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number.parseFloat(mvAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;

    const cleanedPhone = mvPhone.trim() ? normalizeCustomerRef(mvPhone.trim()) : null;
    if (mvPhone.trim() && !cleanedPhone) {
      setStatusMsg('Ingresa un celular peruano válido de 9 dígitos o un usuario tipo @maria.');
      return;
    }

    setMvSaving(true);
    try {
      let imagePath = '';
      let imageSha256 = `manual_${crypto.randomUUID()}`;

      if (mvFile) {
        const form = new FormData();
        form.append('file', mvFile);
        form.append('folder', 'vouchers');
        const upRes = await fetch('/api/uploads', { method: 'POST', body: form });
        const upData = await upRes.json();
        if (!upRes.ok || !upData.path) {
          setStatusMsg(`Error subiendo imagen a R2: ${upData.error || 'Error desconocido'}`);
          setMvSaving(false);
          return;
        }
        imagePath = upData.path;
        imageSha256 = upData.sha256;
      }

      const { data: inserted, error: insErr } = await supabase
        .from('vouchers')
        .insert({
          wa_message_id: `manual_${crypto.randomUUID()}`,
          wa_sender_name: profile.full_name || profile.email || 'Ingreso Manual',
          customer_phone: cleanedPhone,
          image_path: imagePath,
          image_sha256: imageSha256,
          is_voucher: true,
          origin_wallet: mvWallet,
          amount: Number(amount.toFixed(2)),
          sender_name: mvSender.trim() || null,
          security_code: mvSecCode.trim() || null,
          operation_number: mvOpNum.trim() || null,
          voucher_datetime: new Date().toISOString(),
          ai_confidence: 1.0,
        })
        .select('id')
        .single();

      if (insErr || !inserted) {
        setStatusMsg(`Error registrando voucher manual: ${insErr?.message}`);
        setMvSaving(false);
        return;
      }

      const { data: rec } = await supabase.rpc('reconcile_voucher', { p_voucher_id: inserted.id });
      const recStatus = (rec as { status?: string } | null)?.status || 'not_found';

      setShowManualVoucherModal(false);
      setMvPhone('');
      setMvAmount('');
      setMvSender('');
      setMvSecCode('');
      setMvOpNum('');
      setMvFile(null);
      setStatusMsg(
        recStatus === 'matched'
          ? 'Voucher manual registrado y VALIDADO automáticamente contra un pago Yape.'
          : recStatus === 'duplicate'
          ? 'Atención: el voucher manual fue marcado como DUPLICADO.'
          : 'Voucher manual registrado (pendiente de pago Yape o revisión).'
      );
      fetchAll();
    } finally {
      setMvSaving(false);
    }
  }

  function handleStartEditDestAccount(acc: DestinationAccount) {
    setEditingAccId(acc.id);
    setAccLabel(acc.label);
    setAccWallet(acc.wallet_type);
    setAccAliases(acc.name_aliases.join(', '));
    setAccLastDigits(acc.phone_last_digits || '');
    setAccAutoReconcile(acc.auto_reconcile);
  }

  function handleCancelEditDestAccount() {
    setEditingAccId(null);
    setAccLabel('');
    setAccWallet('YAPE');
    setAccAliases('');
    setAccLastDigits('');
    setAccAutoReconcile(true);
  }

  async function handleAddDestinationAccount(e: React.FormEvent) {
    e.preventDefault();
    const aliases = accAliases
      .split(',')
      .map((a) => a.trim())
      .filter((a) => a.length >= 2);
    if (!accLabel.trim() || aliases.length === 0) {
      setStatusMsg('Ingresa un nombre de cuenta y al menos un alias separado por comas.');
      return;
    }

    const cleanDigits = accLastDigits.replace(/\D/g, '').slice(-4) || null;
    const payload = {
      label: accLabel.trim(),
      wallet_type: accWallet,
      name_aliases: aliases,
      phone_last_digits: cleanDigits,
      auto_reconcile: accAutoReconcile,
      is_active: true,
    };

    const { error } = editingAccId
      ? await supabase.from('destination_accounts').update(payload).eq('id', editingAccId)
      : await supabase.from('destination_accounts').insert(payload);

    if (error) {
      setStatusMsg(`Error guardando cuenta destino: ${error.message}`);
    } else {
      setStatusMsg(editingAccId ? 'Cuenta destino actualizada correctamente.' : 'Cuenta destino agregada correctamente.');
      handleCancelEditDestAccount();
      fetchAll();
    }
  }

  async function handleToggleDestAccount(acc: DestinationAccount) {
    await supabase
      .from('destination_accounts')
      .update({ auto_reconcile: !acc.auto_reconcile })
      .eq('id', acc.id);
    fetchAll();
  }

  async function handleDeleteDestAccount(id: string) {
    await supabase.from('destination_accounts').delete().eq('id', id);
    fetchAll();
  }

  async function handleDiscardVoucher(v: Voucher) {
    const reason = window.prompt(
      `¿Descartar este voucher de S/ ${Number(v.amount ?? 0).toFixed(2)}? Ya no sumará en las métricas.\nMotivo (opcional):`,
      'Descartado por administrador'
    );
    if (reason === null) return;
    const { error } = await supabase.rpc('discard_voucher', {
      p_voucher_id: v.id,
      p_reason: reason.trim() || null,
    });
    if (error) {
      setStatusMsg(`Error descartando voucher: ${error.message}`);
    } else {
      setStatusMsg('Voucher marcado como DESCARTADO (excluido de las sumas).');
      fetchAll();
    }
  }

  async function handleDirectValidate(v: Voucher) {
    const { error } = await supabase.rpc('validate_voucher_manual', {
      p_voucher_id: v.id,
    });
    if (error) {
      setStatusMsg(`Error validando voucher: ${error.message}`);
    } else {
      setStatusMsg(`Voucher de S/ ${Number(v.amount ?? 0).toFixed(2)} validado correctamente.`);
      fetchAll();
    }
  }

  async function handleUpdateUserProfile(userId: string, patch: Partial<Profile>) {
    const { error } = await supabase.from('profiles').update(patch).eq('id', userId);
    if (error) setStatusMsg(`Error actualizando usuario: ${error.message}`);
    else fetchAll();
  }

  async function handleToggleUserGroup(user: Profile, groupId: string) {
    const current = user.assigned_group_ids || [];
    const next = current.includes(groupId)
      ? current.filter((id) => id !== groupId)
      : [...current, groupId];
    await handleUpdateUserProfile(user.id, { assigned_group_ids: next });
  }

  const groupNameMap = useMemo(() => {
    const map = new Map<string, string>();
    groups.forEach((g) => map.set(g.id, g.name));
    return map;
  }, [groups]);

  const accountMap = useMemo(() => {
    const map = new Map<string, DestinationAccount>();
    destAccounts.forEach((a) => map.set(a.id, a));
    return map;
  }, [destAccounts]);

  const matchedVoucherByPaymentId = useMemo(() => {
    const map = new Map<string, Voucher>();
    vouchers.forEach((v) => {
      if (v.matched_payment_id) map.set(v.matched_payment_id, v);
    });
    return map;
  }, [vouchers]);

  const voucherById = useMemo(() => {
    const map = new Map<string, Voucher>();
    vouchers.forEach((v) => map.set(v.id, v));
    return map;
  }, [vouchers]);

  const filteredPayments = payments.filter((p) => {
    if (!yapeSearch.trim()) return true;
    const q = yapeSearch.toLowerCase();
    return (
      p.sender_name.toLowerCase().includes(q) ||
      (p.security_code || '').includes(q) ||
      String(p.amount).includes(q)
    );
  });

  const filteredVouchers = vouchers.filter((v) => {
    if (isAsesora && advisorDate && toPeruDateStr(v.created_at) !== advisorDate) return false;
    if (voucherFilter !== 'all' && v.status !== voucherFilter) return false;
    if (voucherGroupFilter === 'manual' && v.group_id !== null) return false;
    if (voucherGroupFilter !== 'all' && voucherGroupFilter !== 'manual' && v.group_id !== voucherGroupFilter) {
      return false;
    }
    if (!voucherSearch.trim()) return true;
    const rawQ = voucherSearch.trim().toLowerCase();
    const cleanPhoneQ = normalizePeruPhone(rawQ) || rawQ.replace(/\D/g, '');
    return (
      (cleanPhoneQ.length >= 4 && (v.customer_phone || '').includes(cleanPhoneQ)) ||
      (v.customer_phone || '').toLowerCase().includes(rawQ) ||
      (v.sender_name || '').toLowerCase().includes(rawQ) ||
      (v.destination_name || '').toLowerCase().includes(rawQ) ||
      (v.operation_number || '').toLowerCase().includes(rawQ) ||
      (v.security_code || '').includes(rawQ) ||
      (v.amount !== null && String(v.amount).includes(rawQ))
    );
  });

  const yapeTotalPages = Math.max(1, Math.ceil(filteredPayments.length / PAGE_SIZE));
  const safeYapePage = Math.min(yapePage, yapeTotalPages);
  const paginatedPayments = filteredPayments.slice(
    (safeYapePage - 1) * PAGE_SIZE,
    safeYapePage * PAGE_SIZE
  );

  const voucherTotalPages = Math.max(1, Math.ceil(filteredVouchers.length / PAGE_SIZE));
  const safeVoucherPage = Math.min(voucherPage, voucherTotalPages);
  const paginatedVouchers = filteredVouchers.slice(
    (safeVoucherPage - 1) * PAGE_SIZE,
    safeVoucherPage * PAGE_SIZE
  );

  const unmatchedPayments = payments.filter((p) => p.match_status === 'unmatched');

  // Resumen del dia/fecha para Asesora (excluye duplicados y descartados)
  const advisorDateVouchers = useMemo(() => {
    return vouchers.filter((v) => !advisorDate || toPeruDateStr(v.created_at) === advisorDate);
  }, [vouchers, advisorDate]);

  const advisorStats = useMemo(() => {
    let totalCountable = 0;
    let validados = 0;
    let otrasCuentas = 0;
    let pendientes = 0;
    let opsCountable = 0;
    let excludedCount = 0;

    for (const v of advisorDateVouchers) {
      const amt = Number(v.amount ?? 0);
      if (!isCountableVoucher(v)) {
        excludedCount += 1;
        continue;
      }
      totalCountable += amt;
      opsCountable += 1;
      if (v.status === 'matched') validados += amt;
      else if (v.status === 'external_account') otrasCuentas += amt;
      else pendientes += amt;
    }
    return { totalCountable, validados, otrasCuentas, pendientes, opsCountable, excludedCount };
  }, [advisorDateVouchers]);

  // Metricas Admin por rango de fechas (hora Peru)
  const metricsData = useMemo(() => {
    const inRangeVouchers = vouchers.filter((v) => {
      const d = toPeruDateStr(v.created_at);
      return (!metricsFrom || d >= metricsFrom) && (!metricsTo || d <= metricsTo);
    });
    const inRangePayments = payments.filter((p) => {
      const d = toPeruDateStr(p.received_at);
      return (!metricsFrom || d >= metricsFrom) && (!metricsTo || d <= metricsTo);
    });

    let totalVouchersAmt = 0;
    let totalVouchersOps = 0;
    let matchedAmt = 0;
    let externalAmt = 0;
    let pendingAmt = 0;
    let excludedCount = 0;
    let excludedAmt = 0;

    const byGroup = new Map<
      string,
      { name: string; ops: number; matched: number; external: number; pending: number; excluded: number; total: number }
    >();
    const byAccount = new Map<string, { label: string; wallet: string; ops: number; total: number }>();

    for (const v of inRangeVouchers) {
      const amt = Number(v.amount ?? 0);
      const gKey = v.group_id || 'manual';
      const gName = v.group_id ? groupNameMap.get(v.group_id) || 'Grupo WA' : 'Ingreso Manual';
      if (!byGroup.has(gKey)) {
        byGroup.set(gKey, { name: gName, ops: 0, matched: 0, external: 0, pending: 0, excluded: 0, total: 0 });
      }
      const gRow = byGroup.get(gKey)!;

      if (!isCountableVoucher(v)) {
        excludedCount += 1;
        excludedAmt += amt;
        gRow.excluded += 1;
        continue;
      }

      totalVouchersAmt += amt;
      totalVouchersOps += 1;
      gRow.ops += 1;
      gRow.total += amt;

      if (v.status === 'matched') {
        matchedAmt += amt;
        gRow.matched += amt;
      } else if (v.status === 'external_account') {
        externalAmt += amt;
        gRow.external += amt;
      } else {
        pendingAmt += amt;
        gRow.pending += amt;
      }

      const acc = v.destination_account_id ? accountMap.get(v.destination_account_id) : null;
      const accKey = acc ? acc.id : 'unassigned';
      if (!byAccount.has(accKey)) {
        byAccount.set(accKey, {
          label: acc ? acc.label : 'Sin cuenta asignada',
          wallet: acc ? acc.wallet_type : v.origin_wallet || 'OTRO',
          ops: 0,
          total: 0,
        });
      }
      const aRow = byAccount.get(accKey)!;
      aRow.ops += 1;
      aRow.total += amt;
    }

    const totalYapeReal = inRangePayments.reduce((acc, p) => acc + Number(p.amount), 0);

    return {
      totalVouchersAmt,
      totalVouchersOps,
      matchedAmt,
      externalAmt,
      pendingAmt,
      excludedCount,
      excludedAmt,
      totalYapeReal,
      totalYapeOps: inRangePayments.length,
      byGroup: Array.from(byGroup.values()).sort((a, b) => b.total - a.total),
      byAccount: Array.from(byAccount.values()).sort((a, b) => b.total - a.total),
    };
  }, [vouchers, payments, metricsFrom, metricsTo, groupNameMap, accountMap]);

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-purple-600 font-bold text-white">
              Y
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900">YapeControl</h1>
              <p className="text-xs text-slate-500">
                {profile.full_name || profile.email} · <span className="uppercase">{profile.role}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {!isAsesora && primaryDevice && (
              <div
                className={`hidden items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium sm:flex ${
                  isDeviceOnline
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-red-200 bg-red-50 text-red-700'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>{primaryDevice.name}</span>
                {primaryDevice.battery_level !== null && (
                  <span className="flex items-center gap-0.5">
                    <Battery className="h-3.5 w-3.5" />
                    {primaryDevice.battery_level}%
                  </span>
                )}
              </div>
            )}

            <button
              onClick={fetchAll}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100"
              title="Actualizar"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              onClick={handleLogout}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" /> Salir
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        {statusMsg && (
          <div className="flex items-center justify-between rounded-xl border border-purple-200 bg-purple-50 px-4 py-3 text-sm text-purple-900">
            <span>{statusMsg}</span>
            <button onClick={() => setStatusMsg(null)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* KPIs */}
        {isAsesora ? (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-800">Resumen de mis grupos asignados</h2>
                <p className="text-xs text-slate-500">
                  Duplicados y descartados no suman en el total.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={advisorDate}
                  onChange={(e) => {
                    setAdvisorDate(e.target.value);
                    setVoucherPage(1);
                  }}
                  className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                />
                {advisorDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setAdvisorDate('');
                      setVoucherPage(1);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Ver todas
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <div className="rounded-2xl border border-purple-200 bg-purple-50/50 p-4 shadow-sm">
                <p className="text-xs font-medium text-purple-700">Total Contabilizado</p>
                <p className="mt-1 text-2xl font-bold text-purple-950">S/ {advisorStats.totalCountable.toFixed(2)}</p>
                <p className="mt-1 text-xs text-purple-700">{advisorStats.opsCountable} pagos válidos</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-medium text-slate-500">Validados (Yape Principal)</p>
                <p className="mt-1 text-2xl font-bold text-emerald-700">S/ {advisorStats.validados.toFixed(2)}</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-medium text-slate-500">Otras Cuentas (Plin/Banco)</p>
                <p className="mt-1 text-2xl font-bold text-indigo-700">S/ {advisorStats.otrasCuentas.toFixed(2)}</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-medium text-slate-500">Por Revisar / No Encontrados</p>
                <p className="mt-1 text-2xl font-bold text-amber-600">S/ {advisorStats.pendientes.toFixed(2)}</p>
                <p className="mt-1 text-xs text-slate-500">Excluidos (dup/desc): {advisorStats.excludedCount}</p>
              </div>
            </div>
          </section>
        ) : (
          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Yape Recibido Hoy</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">S/ {totalYapeToday.toFixed(2)}</p>
              <p className="mt-1 text-xs text-emerald-600">
                Conciliado: S/ {matchedYapeToday.toFixed(2)} ({todayPayments.length} ops)
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Vouchers por Revisar</p>
              <p className="mt-1 text-2xl font-bold text-amber-600">{pendingVouchersCount}</p>
              <p className="mt-1 text-xs text-red-600">Duplicados bloqueados: {duplicateVouchersCount}</p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Salidas / Egresos Hoy</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">S/ {todayExpensesTotal.toFixed(2)}</p>
              <p className="mt-1 text-xs text-slate-500">
                Caja: {openSession ? 'Abierta' : 'Cerrada'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">WhatsApp Worker</p>
              <p
                className={`mt-1 text-lg font-bold ${
                  isWaHealthy
                    ? 'text-emerald-700'
                    : waSession?.status === 'qr_ready'
                    ? 'text-amber-600'
                    : 'text-red-600'
                }`}
              >
                {isWaHealthy
                  ? 'Conectado'
                  : waSession?.status === 'connected'
                  ? 'Sin ping (>5m)'
                  : waSession?.status === 'qr_ready'
                  ? 'QR Listo'
                  : 'Desconectado'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {waSession?.connected_phone || 'Configura en pestaña Config'}
                {waSession?.updated_at ? ` · Ping ${new Date(waSession.updated_at).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}` : ''}
              </p>
              {hasRecentWaError && (
                <p className="mt-1 truncate text-[11px] font-medium text-amber-700" title={waSession?.last_error || ''}>
                  ⚠ {waSession?.last_error}
                </p>
              )}
            </div>
          </section>
        )}

        {/* Tabs */}
        {!isAsesora && (
          <nav className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
            {[
              { key: 'yape', label: 'Monitor Yape', icon: Smartphone },
              { key: 'vouchers', label: 'Vouchers WhatsApp', icon: MessageSquare },
              { key: 'caja', label: 'Salidas y Cuadre', icon: Wallet },
              ...(['admin', 'auditor'].includes(profile.role)
                ? [{ key: 'metricas', label: 'Métricas', icon: BarChart3 }]
                : []),
              ...(profile.role === 'admin' ? [{ key: 'config', label: 'Configuración', icon: Settings }] : []),
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  onClick={() => setTab(item.key as TabKey)}
                  className={`flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
                    active
                      ? 'bg-purple-600 text-white shadow-sm'
                      : 'bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        )}

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
            Cargando datos en tiempo real...
          </div>
        ) : (
          <>
            {/* TAB 1: MONITOR YAPE */}
            {tab === 'yape' && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <input
                    type="text"
                    value={yapeSearch}
                    onChange={(e) => {
                      setYapeSearch(e.target.value);
                      setYapePage(1);
                    }}
                    placeholder="Buscar por nombre, monto o código de seguridad..."
                    className="w-full max-w-md rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus:border-purple-500 focus:outline-none"
                  />

                  <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    <Upload className="h-4 w-4 text-purple-600" />
                    Importar Excel Yape (Respaldo)
                    <input type="file" accept=".xlsx,.xls,.csv" onChange={handleExcelUpload} className="hidden" />
                  </label>
                </div>

                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Fecha / Hora</th>
                        <th className="px-4 py-3">Remitente</th>
                        <th className="px-4 py-3">Monto</th>
                        <th className="px-4 py-3">Cód. Seg.</th>
                        <th className="px-4 py-3">Origen</th>
                        <th className="px-4 py-3">Estado</th>
                        <th className="px-4 py-3 text-right">Voucher</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedPayments.map((p) => {
                        const matchedVoucher = matchedVoucherByPaymentId.get(p.id) || null;
                        const matchedGroup = matchedVoucher?.group_id
                          ? groupNameMap.get(matchedVoucher.group_id) || 'Grupo WA'
                          : matchedVoucher
                          ? 'Manual'
                          : null;
                        return (
                          <tr key={p.id} className="hover:bg-slate-50">
                            <td className="px-4 py-3 text-xs text-slate-500">
                              {new Date(p.received_at).toLocaleString('es-PE')}
                            </td>
                            <td className="px-4 py-3 font-medium text-slate-900">{p.sender_name}</td>
                            <td className="px-4 py-3 font-bold text-emerald-700">
                              S/ {Number(p.amount).toFixed(2)}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-700">
                              {p.security_code || '—'}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-500">
                              {p.source === 'apk_notification' ? 'APK Vivo' : 'Excel'}
                            </td>
                            <td className="px-4 py-3">
                              {p.match_status === 'matched' ? (
                                <div className="flex flex-col items-start gap-0.5">
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                                    <CheckCircle2 className="h-3 w-3" /> Conciliado
                                  </span>
                                  {matchedVoucher?.customer_phone && (
                                    <span className="font-mono text-[11px] text-blue-700">
                                      Cel: {matchedVoucher.customer_phone}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                                  Sin voucher
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right">
                              {p.match_status === 'matched' && matchedVoucher ? (
                                <div className="flex items-center justify-end gap-2">
                                  {matchedGroup && (
                                    <span className="rounded bg-purple-50 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700">
                                      {matchedGroup}
                                    </span>
                                  )}
                                  {matchedVoucher.image_path && (
                                    <button
                                      onClick={() => openImagePreview('vouchers', matchedVoucher.image_path)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                    >
                                      <Eye className="h-3.5 w-3.5" /> Foto
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <span className="text-xs text-slate-300">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {filteredPayments.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-400">
                            Aún no hay pagos Yape registrados.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {filteredPayments.length > PAGE_SIZE && (
                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
                    <span>
                      Mostrando {(safeYapePage - 1) * PAGE_SIZE + 1}–
                      {Math.min(safeYapePage * PAGE_SIZE, filteredPayments.length)} de {filteredPayments.length} pagos
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safeYapePage <= 1}
                        onClick={() => setYapePage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
                      >
                        Anterior
                      </button>
                      <span className="font-semibold text-slate-800">
                        {safeYapePage} / {yapeTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeYapePage >= yapeTotalPages}
                        onClick={() => setYapePage((p) => Math.min(yapeTotalPages, p + 1))}
                        className="rounded-lg border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
                      >
                        Siguiente
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* TAB 2: VOUCHERS WHATSAPP */}
            {tab === 'vouchers' && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                    <div className="relative flex-1 min-w-[220px] max-w-md">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                      <input
                        type="text"
                        value={voucherSearch}
                        onChange={(e) => {
                          setVoucherSearch(e.target.value);
                          setVoucherPage(1);
                        }}
                        placeholder="Buscar por celular, @usuario, nombre o monto..."
                        className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3.5 text-sm focus:border-purple-500 focus:outline-none"
                      />
                    </div>

                    <select
                      value={voucherGroupFilter}
                      onChange={(e) => {
                        setVoucherGroupFilter(e.target.value);
                        setVoucherPage(1);
                      }}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 focus:border-purple-500 focus:outline-none"
                    >
                      <option value="all">Todos los grupos</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          Grupo: {g.name}
                        </option>
                      ))}
                      <option value="manual">Ingreso Manual</option>
                    </select>
                  </div>

                  {!isAsesora && (
                    <button
                      onClick={() => setShowManualVoucherModal(true)}
                      className="flex items-center gap-1.5 rounded-xl bg-purple-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-purple-500"
                    >
                      <Plus className="h-4 w-4" /> Registrar Voucher Manual
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {[
                    { k: 'all', l: 'Todos' },
                    { k: 'matched', l: 'Validados' },
                    { k: 'external_account', l: 'Otras Cuentas' },
                    { k: 'needs_review', l: 'Por Revisar' },
                    { k: 'not_found', l: 'No Encontrados' },
                    { k: 'duplicate', l: 'Duplicados' },
                    { k: 'discarded', l: 'Descartados' },
                  ].map((f) => (
                    <button
                      key={f.k}
                      onClick={() => {
                        setVoucherFilter(f.k);
                        setVoucherPage(1);
                      }}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                        voucherFilter === f.k
                          ? 'bg-slate-900 text-white'
                          : 'border border-slate-200 bg-white text-slate-600'
                      }`}
                    >
                      {f.l}
                    </button>
                  ))}
                </div>

                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Fecha / Hora</th>
                        <th className="px-4 py-3">Grupo / Fuente</th>
                        <th className="px-4 py-3">Celular Cliente</th>
                        <th className="px-4 py-3">Billetera / Remitente</th>
                        <th className="px-4 py-3">Monto</th>
                        <th className="px-4 py-3">Cód / Op. / Fecha Voucher</th>
                        <th className="px-4 py-3">Estado</th>
                        <th className="px-4 py-3 text-right">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedVouchers.map((v) => {
                        const badge = VOUCHER_BADGE[v.status];
                        const sourceLabel = v.group_id ? groupNameMap.get(v.group_id) || 'Grupo WA' : 'Manual';
                        const destAccount = v.destination_account_id ? accountMap.get(v.destination_account_id) : null;
                        const isLowConfidence = v.ai_confidence !== null && Number(v.ai_confidence) < 0.7;
                        const matchSub = v.status === 'matched' && v.match_method ? MATCH_METHOD_SUBLABEL[v.match_method] : null;
                        const dupOriginal = v.status === 'duplicate' && v.duplicate_of_voucher_id
                          ? voucherById.get(v.duplicate_of_voucher_id) || null
                          : null;
                        const dupOrigGroup = dupOriginal?.group_id
                          ? groupNameMap.get(dupOriginal.group_id) || 'Grupo WA'
                          : dupOriginal
                          ? 'Manual'
                          : null;
                        return (
                          <tr key={v.id} className="hover:bg-slate-50">
                            <td className="px-4 py-3 text-xs text-slate-500">
                              <div>{new Date(v.created_at).toLocaleString('es-PE')}</div>
                              <div className="text-[11px] text-slate-400">
                                {v.wa_sender_name || v.wa_sender_phone || ''}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-flex rounded-lg border px-2 py-0.5 text-xs font-semibold ${
                                  v.group_id
                                    ? 'border-purple-200 bg-purple-50 text-purple-800'
                                    : 'border-slate-200 bg-slate-100 text-slate-700'
                                }`}
                              >
                                {sourceLabel}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              {isAsesora ? (
                                <span
                                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-mono ${
                                    v.customer_phone
                                      ? 'border-blue-200 bg-blue-50 font-semibold text-blue-800'
                                      : 'border-slate-200 text-slate-400'
                                  }`}
                                >
                                  <Phone className="h-3 w-3" />
                                  {v.customer_phone || '—'}
                                </span>
                              ) : (
                                <button
                                  onClick={() => handleEditVoucherPhone(v)}
                                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-mono transition ${
                                    v.customer_phone
                                      ? 'border-blue-200 bg-blue-50 font-semibold text-blue-800 hover:bg-blue-100'
                                      : 'border-dashed border-slate-300 text-slate-400 hover:border-slate-400 hover:text-slate-600'
                                  }`}
                                  title="Clic para asignar o editar celular del cliente"
                                >
                                  <Phone className="h-3 w-3" />
                                  {v.customer_phone || 'Asignar cel.'}
                                </button>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div>
                                <span className="mr-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-700">
                                  {v.origin_wallet || 'N/A'}
                                </span>
                                <span className="font-medium text-slate-900">
                                  {v.destination_name || v.sender_name || '—'}
                                </span>
                              </div>
                              {destAccount && (
                                <div className="mt-0.5 text-[11px] font-medium text-indigo-700">
                                  Cuenta: {destAccount.label}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 font-bold text-slate-900">
                              {v.amount !== null ? `S/ ${Number(v.amount).toFixed(2)}` : '—'}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600">
                              <div className="font-mono">
                                {v.security_code ? `Cód: ${v.security_code}` : ''}
                                {v.security_code && v.operation_number ? ' · ' : ''}
                                {v.operation_number ? `Op: ${v.operation_number}` : !v.security_code ? '—' : ''}
                              </div>
                              {v.voucher_datetime && (
                                <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                                  Voucher: {formatPeruDateTime(v.voucher_datetime)}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-col items-start gap-1">
                                <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.cls}`}>
                                  {badge.label}
                                </span>
                                {matchSub && (
                                  <span className={`text-[11px] font-medium ${matchSub.cls}`}>
                                    {matchSub.label}
                                  </span>
                                )}
                                {dupOriginal && (
                                  <div className="max-w-[220px] rounded-lg border border-red-100 bg-red-50/70 px-2 py-1 text-[11px] text-red-800">
                                    <div>
                                      Original: <strong>{dupOrigGroup}</strong> ·{' '}
                                      {new Date(dupOriginal.created_at).toLocaleString('es-PE', {
                                        day: '2-digit',
                                        month: '2-digit',
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </div>
                                    <div className="flex items-center gap-2 mt-0.5">
                                      <span className="font-semibold">
                                        ({VOUCHER_BADGE[dupOriginal.status].label})
                                      </span>
                                      {dupOriginal.image_path && (
                                        <button
                                          type="button"
                                          onClick={() => openImagePreview('vouchers', dupOriginal.image_path)}
                                          className="underline font-semibold text-red-900 hover:text-red-700"
                                        >
                                          Ver original
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}
                                {isLowConfidence && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                                    <AlertTriangle className="h-3 w-3" /> Baja nitidez ({Math.round(Number(v.ai_confidence) * 100)}%)
                                  </span>
                                )}
                                {!isLowConfidence && v.notes && v.status === 'needs_review' && (
                                  <span className="max-w-[200px] text-[11px] text-amber-700">{v.notes}</span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {v.image_path && (
                                  <button
                                    onClick={() => openImagePreview('vouchers', v.image_path)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                  >
                                    <Eye className="h-3.5 w-3.5" /> Foto
                                  </button>
                                )}
                                {!isAsesora && ['external_account', 'needs_review', 'not_found'].includes(v.status) && (
                                  <button
                                    onClick={() => handleDirectValidate(v)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                                    title="Validar manualmente y mover a Validados"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" /> Validar
                                  </button>
                                )}
                                {!isAsesora && ['needs_review', 'not_found'].includes(v.status) && (
                                  <button
                                    onClick={() => {
                                      setMatchingVoucher(v);
                                      setSelectedPaymentId('');
                                    }}
                                    className="rounded-lg bg-purple-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-purple-500"
                                  >
                                    Conciliar
                                  </button>
                                )}
                                {profile.role === 'admin' && v.status !== 'discarded' && (
                                  <button
                                    onClick={() => handleDiscardVoucher(v)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                                    title="Descartar voucher (no suma en totales)"
                                  >
                                    <Ban className="h-3.5 w-3.5" /> Descartar
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {filteredVouchers.length === 0 && (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-400">
                            No se encontraron vouchers con ese filtro o celular.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {filteredVouchers.length > PAGE_SIZE && (
                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
                    <span>
                      Mostrando {(safeVoucherPage - 1) * PAGE_SIZE + 1}–
                      {Math.min(safeVoucherPage * PAGE_SIZE, filteredVouchers.length)} de {filteredVouchers.length} vouchers
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safeVoucherPage <= 1}
                        onClick={() => setVoucherPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
                      >
                        Anterior
                      </button>
                      <span className="font-semibold text-slate-800">
                        {safeVoucherPage} / {voucherTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeVoucherPage >= voucherTotalPages}
                        onClick={() => setVoucherPage((p) => Math.min(voucherTotalPages, p + 1))}
                        className="rounded-lg border border-slate-200 px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-40"
                      >
                        Siguiente
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* TAB 3: SALIDAS Y CUADRE DE CAJA */}
            {tab === 'caja' && (
              <section className="grid gap-6 lg:grid-cols-2">
                {/* Registrar salida */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h2 className="text-base font-bold text-slate-900">Registrar Salida / Egreso</h2>
                  <form onSubmit={handleAddExpense} className="mt-4 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-medium text-slate-600">Monto (S/)</label>
                        <input
                          type="number"
                          step="0.01"
                          required
                          value={expAmount}
                          onChange={(e) => setExpAmount(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          placeholder="0.00"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600">Método</label>
                        <select
                          value={expMethod}
                          onChange={(e) => setExpMethod(e.target.value as 'cash' | 'yape' | 'transfer')}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        >
                          <option value="cash">Efectivo</option>
                          <option value="yape">Yape Saliente</option>
                          <option value="transfer">Transferencia</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-medium text-slate-600">Categoría</label>
                        <input
                          type="text"
                          value={expCategory}
                          onChange={(e) => setExpCategory(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="flex items-end pb-2">
                        <label className="flex items-center gap-2 text-xs text-slate-700">
                          <input
                            type="checkbox"
                            checked={expHasReceipt}
                            onChange={(e) => setExpHasReceipt(e.target.checked)}
                          />
                          Tiene comprobante
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-medium text-slate-600">Descripción</label>
                      <input
                        type="text"
                        required
                        value={expDesc}
                        onChange={(e) => setExpDesc(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        placeholder="Ej: Pago proveedor gaseosas / delivery / movilidad"
                      />
                    </div>

                    <div>
                      <label className="text-xs font-medium text-slate-600">Foto comprobante (opcional)</label>
                      <input
                        type="file"
                        accept="image/*,application/pdf"
                        onChange={(e) => setExpFile(e.target.files?.[0] || null)}
                        className="mt-1 block w-full text-xs text-slate-600"
                      />
                    </div>

                    <button
                      type="submit"
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
                    >
                      <Plus className="h-4 w-4" /> Guardar Salida
                    </button>
                  </form>

                  <div className="mt-6 space-y-2 border-t border-slate-100 pt-4">
                    <h3 className="text-xs font-bold uppercase text-slate-500">Últimas salidas</h3>
                    {expenses.slice(0, 8).map((ex) => (
                      <div key={ex.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
                        <div>
                          <p className="font-semibold text-slate-800">{ex.description}</p>
                          <p className="text-slate-500">
                            {ex.category} · {ex.payment_method.toUpperCase()} ·{' '}
                            {new Date(ex.expense_at).toLocaleTimeString('es-PE')}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-red-600">- S/ {Number(ex.amount).toFixed(2)}</span>
                          {ex.receipt_image_path && (
                            <button
                              onClick={() => openImagePreview('receipts', ex.receipt_image_path!)}
                              className="text-purple-600 hover:underline"
                            >
                              Ver
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Cuadre de Caja */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h2 className="text-base font-bold text-slate-900">Turno y Cuadre de Caja</h2>

                  {!openSession ? (
                    <div className="mt-4 space-y-3">
                      <p className="text-sm text-slate-600">No hay un turno abierto actualmente.</p>
                      <div>
                        <label className="text-xs font-medium text-slate-600">Efectivo inicial en caja (S/)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={openingCash}
                          onChange={(e) => setOpeningCash(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <button
                        onClick={handleOpenCashSession}
                        className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500"
                      >
                        Abrir Turno de Caja
                      </button>
                    </div>
                  ) : (
                    <div className="mt-4 space-y-4">
                      <div className="rounded-xl bg-emerald-50 p-3 text-xs text-emerald-900">
                        Turno abierto desde: <strong>{new Date(openSession.opened_at).toLocaleString('es-PE')}</strong>
                        <div>Efectivo inicial: S/ {Number(openSession.opening_cash).toFixed(2)}</div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-xs font-medium text-slate-600">Ventas en Efectivo (S/)</label>
                          <input
                            type="number"
                            step="0.01"
                            value={cashInflows}
                            onChange={(e) => setCashInflows(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                        </div>
                        <div>
                          <label className="text-xs font-medium text-slate-600">Efectivo contado al cierre (S/)</label>
                          <input
                            type="number"
                            step="0.01"
                            value={countedCash}
                            onChange={(e) => setCountedCash(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                            placeholder="0.00"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-medium text-slate-600">Notas de cierre</label>
                        <input
                          type="text"
                          value={closeNotes}
                          onChange={(e) => setCloseNotes(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          placeholder="Observaciones del turno..."
                        />
                      </div>

                      <button
                        onClick={handleCloseCashSession}
                        className="w-full rounded-xl bg-purple-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-purple-500"
                      >
                        Cerrar Turno y Guardar Cuadre
                      </button>
                    </div>
                  )}

                  <div className="mt-6 space-y-2 border-t border-slate-100 pt-4">
                    <h3 className="text-xs font-bold uppercase text-slate-500">Últimos cierres</h3>
                    {sessions
                      .filter((s) => s.status === 'closed')
                      .slice(0, 5)
                      .map((s) => (
                        <div key={s.id} className="rounded-lg bg-slate-50 p-3 text-xs">
                          <div className="flex justify-between font-semibold text-slate-800">
                            <span>{new Date(s.opened_at).toLocaleDateString('es-PE')}</span>
                            <span>Yape: S/ {Number(s.yape_total_snapshot ?? 0).toFixed(2)}</span>
                          </div>
                          <div className="mt-1 flex justify-between text-slate-500">
                            <span>Salidas: S/ {Number(s.expenses_total_snapshot ?? 0).toFixed(2)}</span>
                            <span>Efectivo contado: S/ {Number(s.counted_cash ?? 0).toFixed(2)}</span>
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              </section>
            )}

            {/* TAB 4: METRICAS (ADMIN / AUDITOR) */}
            {tab === 'metricas' && ['admin', 'auditor'].includes(profile.role) && (
              <section className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap gap-2">
                    {[
                      { label: 'Hoy', from: toPeruDateStr(new Date()), to: toPeruDateStr(new Date()) },
                      { label: 'Ayer', from: addDaysPeru(-1), to: addDaysPeru(-1) },
                      { label: 'Últimos 7 días', from: addDaysPeru(-6), to: toPeruDateStr(new Date()) },
                      { label: 'Este mes', from: `${toPeruDateStr(new Date()).slice(0, 7)}-01`, to: toPeruDateStr(new Date()) },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setMetricsFrom(preset.from);
                          setMetricsTo(preset.to);
                        }}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-purple-50 hover:text-purple-700"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-slate-500">Desde:</span>
                    <input
                      type="date"
                      value={metricsFrom}
                      onChange={(e) => setMetricsFrom(e.target.value)}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                    <span className="text-slate-500">Hasta:</span>
                    <input
                      type="date"
                      value={metricsTo}
                      onChange={(e) => setMetricsTo(e.target.value)}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                {/* Tarjetas de Metricas */}
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <div className="rounded-2xl border border-purple-200 bg-purple-50/50 p-4 shadow-sm">
                    <p className="text-xs font-medium text-purple-700">Total Vouchers Contabilizados</p>
                    <p className="mt-1 text-2xl font-bold text-purple-950">S/ {metricsData.totalVouchersAmt.toFixed(2)}</p>
                    <p className="mt-1 text-xs text-purple-700">{metricsData.totalVouchersOps} pagos válidos</p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-xs font-medium text-slate-500">Yape Real Recibido (APK/Excel)</p>
                    <p className="mt-1 text-2xl font-bold text-emerald-700">S/ {metricsData.totalYapeReal.toFixed(2)}</p>
                    <p className="mt-1 text-xs text-slate-500">{metricsData.totalYapeOps} ingresos Yape</p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-xs font-medium text-slate-500">Validados / Otras Cuentas</p>
                    <p className="mt-1 text-lg font-bold text-slate-900">
                      S/ {metricsData.matchedAmt.toFixed(2)} <span className="text-xs font-normal text-slate-400">val.</span>
                    </p>
                    <p className="mt-0.5 text-xs font-semibold text-indigo-700">
                      Otras cuentas: S/ {metricsData.externalAmt.toFixed(2)} · Pend.: S/ {metricsData.pendingAmt.toFixed(2)}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-xs font-medium text-slate-500">Excluidos (Dup. + Descartados)</p>
                    <p className="mt-1 text-2xl font-bold text-red-600">{metricsData.excludedCount}</p>
                    <p className="mt-1 text-xs text-slate-500">No sumados: S/ {metricsData.excludedAmt.toFixed(2)}</p>
                  </div>
                </div>

                {/* Tabla por Grupo / Asesora */}
                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <div className="border-b border-slate-100 px-5 py-3">
                    <h3 className="text-sm font-bold text-slate-900">Resumen por Grupo / Asesora</h3>
                  </div>
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Grupo / Fuente</th>
                        <th className="px-4 py-3 text-right">Ops</th>
                        <th className="px-4 py-3 text-right">Validados</th>
                        <th className="px-4 py-3 text-right">Otras Cuentas</th>
                        <th className="px-4 py-3 text-right">Por Revisar / No Enc.</th>
                        <th className="px-4 py-3 text-right">Excluidos</th>
                        <th className="px-4 py-3 text-right">Total Grupo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {metricsData.byGroup.map((row) => (
                        <tr key={row.name} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-semibold text-slate-900">{row.name}</td>
                          <td className="px-4 py-3 text-right text-slate-600">{row.ops}</td>
                          <td className="px-4 py-3 text-right font-medium text-emerald-700">S/ {row.matched.toFixed(2)}</td>
                          <td className="px-4 py-3 text-right font-medium text-indigo-700">S/ {row.external.toFixed(2)}</td>
                          <td className="px-4 py-3 text-right font-medium text-amber-700">S/ {row.pending.toFixed(2)}</td>
                          <td className="px-4 py-3 text-right text-xs text-red-600">{row.excluded}</td>
                          <td className="px-4 py-3 text-right font-bold text-slate-900">S/ {row.total.toFixed(2)}</td>
                        </tr>
                      ))}
                      {metricsData.byGroup.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-6 text-center text-xs text-slate-400">
                            Sin vouchers en el rango de fechas seleccionado.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Tabla por Cuenta Destino */}
                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <div className="border-b border-slate-100 px-5 py-3">
                    <h3 className="text-sm font-bold text-slate-900">Resumen por Cuenta Destino</h3>
                  </div>
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Cuenta Destino</th>
                        <th className="px-4 py-3">Billetera</th>
                        <th className="px-4 py-3 text-right">Ops Válidas</th>
                        <th className="px-4 py-3 text-right">Total Recibido</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {metricsData.byAccount.map((acc) => (
                        <tr key={acc.label} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-semibold text-slate-900">{acc.label}</td>
                          <td className="px-4 py-3 text-xs text-slate-500">{acc.wallet}</td>
                          <td className="px-4 py-3 text-right text-slate-600">{acc.ops}</td>
                          <td className="px-4 py-3 text-right font-bold text-slate-900">S/ {acc.total.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* TAB 5: CONFIGURACION (ADMIN) */}
            {tab === 'config' && profile.role === 'admin' && (
              <section className="grid gap-6 lg:grid-cols-2">
                {/* Dispositivos Android */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h2 className="text-base font-bold text-slate-900">Celulares Receptores (APK Yape)</h2>
                  <form onSubmit={handleCreateDevice} className="mt-4 flex gap-2">
                    <input
                      type="text"
                      required
                      value={newDeviceName}
                      onChange={(e) => setNewDeviceName(e.target.value)}
                      placeholder="Ej: Celular Yape Caja 1"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-500"
                    >
                      Generar Token
                    </button>
                  </form>

                  {createdDeviceToken && (
                    <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                      <p className="font-bold flex items-center gap-1">
                        <AlertTriangle className="h-4 w-4" /> Copia este token ahora (no se volverá a mostrar):
                      </p>
                      <code className="mt-1 block break-all rounded bg-white p-2 font-mono text-[11px]">
                        {createdDeviceToken}
                      </code>
                    </div>
                  )}

                  <div className="mt-4 space-y-2">
                    {devices.map((d) => (
                      <div key={d.id} className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs">
                        <div>
                          <p className="font-bold text-slate-900">{d.name}</p>
                          <p className="text-slate-500">
                            Último ping: {d.last_heartbeat_at ? new Date(d.last_heartbeat_at).toLocaleString('es-PE') : 'Nunca'}
                          </p>
                        </div>
                        <div className="text-right">
                          <span className="font-semibold">{d.battery_level ?? '—'}%</span>
                          <p className="text-[11px] text-slate-500">
                            Listener: {d.listener_active ? 'Activo' : 'Inactivo'}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* WhatsApp QR y Grupos */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h2 className="text-base font-bold text-slate-900">WhatsApp Worker (QR y Grupos)</h2>

                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-center">
                    {waSession?.status === 'qr_ready' && waSession.qr_data ? (
                      <div className="flex flex-col items-center gap-3">
                        <p className="text-xs font-semibold text-slate-700">
                          Escanea este QR desde WhatsApp → Dispositivos vinculados
                        </p>
                        <div className="rounded-xl bg-white p-3 shadow-sm">
                          <QRCodeSVG value={waSession.qr_data} size={200} />
                        </div>
                      </div>
                    ) : waSession?.status === 'connected' ? (
                      <p className="text-sm font-semibold text-emerald-700">
                        Conectado al número: {waSession.connected_phone}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-500">
                        Inicia el contenedor <code>whatsapp-worker</code> para generar el código QR aquí.
                      </p>
                    )}
                  </div>

                  <div className="mt-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase text-slate-500">
                        Grupos detectados ({groups.length})
                      </h3>
                      <button
                        type="button"
                        onClick={handleRequestSyncGroups}
                        disabled={syncingGroups || waSession?.status !== 'connected'}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs font-semibold text-purple-700 hover:bg-purple-100 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${syncingGroups ? 'animate-spin' : ''}`} />
                        {syncingGroups ? 'Sincronizando...' : 'Actualizar grupos'}
                      </button>
                    </div>
                    {groups.map((g) => (
                      <div key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs">
                        <label className="flex items-center gap-2 font-semibold text-slate-800">
                          <input
                            type="checkbox"
                            checked={g.is_active}
                            onChange={(e) => updateGroup(g.id, { is_active: e.target.checked })}
                          />
                          {g.name}
                        </label>
                        <select
                          value={g.bot_mode}
                          onChange={(e) =>
                            updateGroup(g.id, { bot_mode: e.target.value as WhatsAppGroup['bot_mode'] })
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                        >
                          <option value="silent">Silencioso (Recomendado)</option>
                          <option value="react_only">Solo reacciones (✅/⏳/🔎/⚠️/❌)</option>
                          <option value="reply">Responder texto (Conforme / Por revisar)</option>
                        </select>
                      </div>
                    ))}
                    {groups.length === 0 && (
                      <p className="text-xs text-slate-400">
                        Cuando conectes WhatsApp por QR, tus grupos aparecerán aquí automáticamente.
                      </p>
                    )}
                  </div>
                </div>

                {/* Cuentas Destino (Yape Principal / Plin Secundario) */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
                  <h2 className="text-base font-bold text-slate-900">
                    Cuentas Destino (Yape Principal / Plin Opcional)
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Configura aquí los nombres y últimos dígitos tal como salen en los comprobantes. Las cuentas con{' '}
                    <strong>Conciliar con APK</strong> se cruzan automáticamente; las secundarias quedan registradas como{' '}
                    <strong>OTRA CUENTA</strong> sin generar falsas alertas.
                  </p>

                  <form onSubmit={handleAddDestinationAccount} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <input
                      type="text"
                      required
                      value={accLabel}
                      onChange={(e) => setAccLabel(e.target.value)}
                      placeholder="Etiqueta (ej: Yape Principal)"
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                    <select
                      value={accWallet}
                      onChange={(e) => setAccWallet(e.target.value as DestinationAccount['wallet_type'])}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    >
                      <option value="YAPE">YAPE</option>
                      <option value="PLIN">PLIN</option>
                      <option value="BCP">BCP</option>
                      <option value="BBVA">BBVA</option>
                      <option value="INTERBANK">INTERBANK</option>
                      <option value="SCOTIABANK">SCOTIABANK</option>
                      <option value="OTRO">OTRO</option>
                    </select>
                    <input
                      type="text"
                      required
                      value={accAliases}
                      onChange={(e) => setAccAliases(e.target.value)}
                      placeholder="Nombres/alias (separados por coma)"
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                    <input
                      type="text"
                      maxLength={4}
                      value={accLastDigits}
                      onChange={(e) => setAccLastDigits(e.target.value.replace(/\D/g, ''))}
                      placeholder="Últimos 3-4 dígitos (opcional)"
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={accAutoReconcile}
                          onChange={(e) => setAccAutoReconcile(e.target.checked)}
                        />
                        Conciliar APK
                      </label>
                      <div className="flex items-center gap-1.5">
                        {editingAccId && (
                          <button
                            type="button"
                            onClick={handleCancelEditDestAccount}
                            className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            Cancelar
                          </button>
                        )}
                        <button
                          type="submit"
                          className="rounded-lg bg-purple-600 px-3 py-2 text-xs font-semibold text-white hover:bg-purple-500"
                        >
                          {editingAccId ? 'Guardar' : 'Agregar'}
                        </button>
                      </div>
                    </div>
                  </form>

                  <div className="mt-4 space-y-2">
                    {destAccounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs"
                      >
                        <div>
                          <span className="mr-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {acc.wallet_type}
                          </span>
                          <span className="font-bold text-slate-900">{acc.label}</span>
                          {acc.phone_last_digits && (
                            <span className="ml-2 font-mono text-slate-500">···{acc.phone_last_digits}</span>
                          )}
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            Alias: {acc.name_aliases.join(', ')}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleToggleDestAccount(acc)}
                            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                              acc.auto_reconcile
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-indigo-100 text-indigo-800'
                            }`}
                          >
                            {acc.auto_reconcile ? 'Principal (Concilia APK)' : 'Secundaria (Solo registro)'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEditDestAccount(acc)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-purple-50 hover:text-purple-700"
                            title="Editar cuenta"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteDestAccount(acc.id)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            title="Eliminar cuenta"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {destAccounts.length === 0 && (
                      <p className="text-xs text-slate-400">
                        Sin cuentas configuradas todavía (actualmente todos los vouchers se intentan conciliar con el APK).
                      </p>
                    )}
                  </div>
                </div>

                {/* Usuarios, Roles y Grupos de Asesoras */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-purple-600" />
                    <h2 className="text-base font-bold text-slate-900">
                      Usuarios, Roles y Grupos de Asesoras
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    Crea los correos nuevos en <strong>Supabase → Authentication → Users</strong> (con Auto Confirm User).
                    Aparecerán aquí automáticamente para activarlos, asignarles el rol <strong>Asesora</strong> y marcar sus grupos de WhatsApp.
                  </p>

                  <div className="mt-4 space-y-3">
                    {allProfiles.map((u) => (
                      <div
                        key={u.id}
                        className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-bold text-slate-900">{u.full_name || u.email}</p>
                            <p className="text-[11px] text-slate-500">{u.email}</p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              value={u.role}
                              disabled={u.id === profile.id}
                              onChange={(e) =>
                                handleUpdateUserProfile(u.id, { role: e.target.value as Profile['role'] })
                              }
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium disabled:opacity-60"
                            >
                              <option value="admin">Admin</option>
                              <option value="cajero">Cajero</option>
                              <option value="auditor">Auditor</option>
                              <option value="asesora">Asesora (Solo sus grupos)</option>
                            </select>

                            <button
                              type="button"
                              disabled={u.id === profile.id}
                              onClick={() => handleUpdateUserProfile(u.id, { is_active: !u.is_active })}
                              className={`rounded-full px-3 py-1 text-[11px] font-semibold disabled:opacity-60 ${
                                u.is_active
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-slate-200 text-slate-600'
                              }`}
                            >
                              {u.is_active ? 'Activo' : 'Inactivo'}
                            </button>
                          </div>
                        </div>

                        {u.role === 'asesora' && (
                          <div className="mt-3 border-t border-slate-200 pt-2.5">
                            <p className="mb-1.5 text-[11px] font-semibold text-slate-600">
                              Grupos asignados a esta asesora:
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {groups.map((g) => {
                                const checked = (u.assigned_group_ids || []).includes(g.id);
                                return (
                                  <label
                                    key={g.id}
                                    className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                                      checked
                                        ? 'border-purple-300 bg-purple-100 font-semibold text-purple-900'
                                        : 'border-slate-200 bg-white text-slate-600'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => handleToggleUserGroup(u, g.id)}
                                    />
                                    {g.name}
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}
          </>
        )}
      </main>

      {/* Modal Foto */}
      {previewUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPreviewUrl(null)}
        >
          <div className="relative max-h-[90vh] max-w-2xl overflow-auto rounded-2xl bg-white p-3" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setPreviewUrl(null)}
              className="absolute right-3 top-3 rounded-full bg-slate-900/80 p-1.5 text-white"
            >
              <X className="h-4 w-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previewUrl} alt="Comprobante" className="max-h-[82vh] w-auto rounded-xl" />
          </div>
        </div>
      )}

      {/* Modal Voucher Manual */}
      {showManualVoucherModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Registrar Voucher Manual</h3>
              <button onClick={() => setShowManualVoucherModal(false)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Se guardará y se intentará conciliar automáticamente contra los pagos Yape recibidos.
            </p>

            <form onSubmit={handleCreateManualVoucher} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Celular o @usuario</label>
                  <input
                    type="text"
                    value={mvPhone}
                    onChange={(e) => setMvPhone(e.target.value)}
                    placeholder="954670291 o @maria"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Billetera / Banco</label>
                  <select
                    value={mvWallet}
                    onChange={(e) => setMvWallet(e.target.value as typeof mvWallet)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="YAPE">YAPE</option>
                    <option value="PLIN">PLIN</option>
                    <option value="BCP">BCP</option>
                    <option value="BBVA">BBVA</option>
                    <option value="INTERBANK">INTERBANK</option>
                    <option value="SCOTIABANK">SCOTIABANK</option>
                    <option value="OTRO">OTRO</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Monto (S/) *</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={mvAmount}
                    onChange={(e) => setMvAmount(e.target.value)}
                    placeholder="45.00"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">Remitente</label>
                  <input
                    type="text"
                    value={mvSender}
                    onChange={(e) => setMvSender(e.target.value)}
                    placeholder="Nombre quien pagó"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">Cód. Seguridad (3 dígitos)</label>
                  <input
                    type="text"
                    maxLength={3}
                    value={mvSecCode}
                    onChange={(e) => setMvSecCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="253"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">N° de Operación</label>
                  <input
                    type="text"
                    value={mvOpNum}
                    onChange={(e) => setMvOpNum(e.target.value)}
                    placeholder="Opcional"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-slate-600">Captura del voucher (opcional)</label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setMvFile(e.target.files?.[0] || null)}
                  className="mt-1 block w-full text-xs text-slate-600"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualVoucherModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={mvSaving}
                  className="rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
                >
                  {mvSaving ? 'Guardando...' : 'Guardar y Validar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Conciliación Manual */}
      {matchingVoucher && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <h3 className="text-base font-bold text-slate-900">Conciliar Voucher Manualmente</h3>
            <p className="mt-1 text-xs text-slate-500">
              Voucher: <strong>S/ {Number(matchingVoucher.amount ?? 0).toFixed(2)}</strong> ·{' '}
              {matchingVoucher.origin_wallet} · {matchingVoucher.sender_name || 'Sin nombre'}
            </p>

            <div className="mt-4">
              <label className="text-xs font-medium text-slate-600">Selecciona el pago Yape recibido:</label>
              <select
                value={selectedPaymentId}
                onChange={(e) => setSelectedPaymentId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">-- Elegir pago Yape sin conciliar --</option>
                {unmatchedPayments.map((p) => (
                  <option key={p.id} value={p.id}>
                    S/ {Number(p.amount).toFixed(2)} — {p.sender_name} {p.security_code ? `(Cód: ${p.security_code})` : ''} ·{' '}
                    {new Date(p.received_at).toLocaleTimeString('es-PE')}
                  </option>
                ))}
              </select>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setMatchingVoucher(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
              >
                Cancelar
              </button>
              <button
                onClick={handleManualMatch}
                disabled={!selectedPaymentId}
                className="rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Confirmar Conciliación
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
