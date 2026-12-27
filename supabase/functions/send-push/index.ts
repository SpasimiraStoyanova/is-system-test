import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const DEFAULT_ONESIGNAL_APP_ID = '2507a9cb-0d28-4952-9b7b-42e800a61613';
const FALLBACK_TERMINAL_URL = 'https://is-systems.github.io/monitor-ceh/terminal.html';

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function normalizeStr(raw: unknown): string {
  return String(raw ?? '').replace(/[\u00A0\s]+/g, ' ').trim();
}

function normalizeEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isSafeHttpUrl(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return FALLBACK_TERMINAL_URL;
  try {
    const parsed = new URL(s);
    const allowedHosts = new Set(['is-systems.github.io', 'spasimirastoyanova.github.io', 'localhost', '127.0.0.1']);
    if ((parsed.protocol === 'https:' || (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))) && allowedHosts.has(parsed.hostname.toLowerCase())) {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return FALLBACK_TERMINAL_URL;
}

function formatDisplayMachine(rawMachine: string): string {
  const machine = normalizeStr(rawMachine) || 'работното място';
  if (!machine.includes(',')) return machine;
  const list = machine.split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length > 3) {
    return `${list.slice(0, 3).join(', ')} (+${list.length - 3})`;
  }
  return list.join(', ') || 'работното място';
}

async function resolveAdminUser(
  req: Request,
  supabaseAdmin: ReturnType<typeof createClient>,
): Promise<{ user: { id: string; email?: string; app_metadata?: Record<string, unknown> }; isViewer: boolean } | null> {
  const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) return null;

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data?.user?.email) return null;

  const user = data.user;
  // Fail-closed: изискваме изрична роля 'admin' в admin_roles
  let isViewer = true;
  const appRole = String(user.app_metadata?.role ?? '').trim().toLowerCase();
  if (appRole === 'viewer') {
    isViewer = true;
  } else {
    const cleanEmail = normalizeEmail(user.email);
    const safeEmailLike = cleanEmail.replace(/[\\%_]/g, '\\$&');
    const { data: roleRows, error: roleErr } = await supabaseAdmin
      .from('admin_roles')
      .select('role')
      .ilike('email', safeEmailLike)
      .limit(1);
    if (!roleErr && roleRows && roleRows.length > 0) {
      const dbRole = String(roleRows[0]?.role ?? '').trim().toLowerCase();
      if (dbRole === 'admin') {
        isViewer = false;
      }
    }
  }

  return { user, isViewer };
}

async function getActiveEmployeeMap(supabaseAdmin: ReturnType<typeof createClient>) {
  const { data, error } = await supabaseAdmin
    .from('personal')
    .select('Име, Имейл, Статус')
    .eq('Статус', 'Активен');

  if (error) throw error;
  const map = new Map<string, string>();
  (data || []).forEach((row: Record<string, unknown>) => {
    const email = normalizeEmail(row['Имейл']);
    if (isValidEmail(email)) {
      map.set(email, normalizeStr(row['Име']) || email);
    }
  });
  return map;
}

async function sendToOneSignal(
  apiKey: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data?: unknown; error?: string }> {
  const response = await fetch('https://onesignal.com/api/v1/notifications', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Key ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text().catch(() => '');
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      data: parsed,
      error: text || `OneSignal HTTP ${response.status}`,
    };
  }

  return { ok: true, status: response.status, data: parsed };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const oneSignalApiKey = Deno.env.get('ONESIGNAL_API_KEY') ?? '';
    const oneSignalAppId = Deno.env.get('ONESIGNAL_APP_ID') || DEFAULT_ONESIGNAL_APP_ID;

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ ok: false, error: 'Missing Supabase server configuration' }, 500);
    }
    if (!oneSignalApiKey) {
      return jsonResponse({ ok: false, error: 'Missing ONESIGNAL_API_KEY secret' }, 500);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await req.json().catch(() => ({}));
    const pushType = String(body?.type ?? '').trim();
    const terminalUrl = isSafeHttpUrl(body?.terminalUrl);

    if (pushType === 'admin_broadcast') {
      const adminAuth = await resolveAdminUser(req, supabaseAdmin);
      if (!adminAuth) {
        return jsonResponse({ ok: false, code: 'UNAUTHORIZED', error: 'Изисква се админ сесия.' }, 401);
      }
      if (adminAuth.isViewer) {
        return jsonResponse({ ok: false, code: 'FORBIDDEN_VIEWER', error: 'Режим само за преглед (Viewer): нямате права за изпращане на известия.' }, 403);
      }

      const rawTarget = String(body?.target ?? '').trim();
      const title = normalizeStr(body?.title || 'Важно съобщение').slice(0, 160);
      const msgBody = String(body?.body ?? '').trim().slice(0, 1500);
      if (!msgBody) {
        return jsonResponse({ ok: false, error: 'Липсва текст на съобщението.' }, 400);
      }

      const sep = terminalUrl.includes('?') ? '&' : '?';
      const notifUrl = `${terminalUrl}${sep}sysTitle=${encodeURIComponent(title)}&sysMsg=${encodeURIComponent(msgBody)}`;

      const payload: Record<string, unknown> = {
        app_id: oneSignalAppId,
        headings: { en: title, bg: title },
        contents: { en: msgBody, bg: msgBody },
        url: notifUrl,
        priority: 10,
      };

      if (rawTarget === 'ALL') {
        payload.included_segments = ['Total Subscriptions'];
      } else {
        const cleanEmail = normalizeEmail(rawTarget);
        if (!isValidEmail(cleanEmail)) {
          return jsonResponse({ ok: false, error: 'Невалиден получател.' }, 400);
        }
        payload.include_aliases = { external_id: [cleanEmail] };
        payload.include_external_user_ids = [cleanEmail];
        payload.target_channel = 'push';
      }

      const res = await sendToOneSignal(oneSignalApiKey, payload);
      if (!res.ok) {
        return jsonResponse({ ok: false, error: res.error, details: res.data }, 502);
      }
      return jsonResponse({ ok: true, result: res.data });
    }

    if (pushType === 'silent_ping') {
      const adminAuth = await resolveAdminUser(req, supabaseAdmin);
      if (!adminAuth) {
        return jsonResponse({ ok: false, code: 'UNAUTHORIZED', error: 'Изисква се админ сесия.' }, 401);
      }
      if (adminAuth.isViewer) {
        return jsonResponse({ ok: false, code: 'FORBIDDEN_VIEWER', error: 'Режим само за преглед (Viewer): нямате права за изпращане на команди.' }, 403);
      }

      const targetEmail = normalizeEmail(body?.targetEmail);
      if (!isValidEmail(targetEmail)) {
        return jsonResponse({ ok: false, error: 'Невалиден имейл.' }, 400);
      }
      const pushText = normalizeStr(body?.pushText || '🔄 Синхронизиране на работния плот').slice(0, 300);

      const res = await sendToOneSignal(oneSignalApiKey, {
        app_id: oneSignalAppId,
        headings: { en: 'AMCI MES', bg: 'AMCI MES' },
        contents: { en: pushText, bg: pushText },
        url: terminalUrl,
        priority: 10,
        include_aliases: { external_id: [targetEmail] },
        include_external_user_ids: [targetEmail],
        target_channel: 'push',
      });

      if (!res.ok) {
        return jsonResponse({ ok: false, error: res.error, details: res.data }, 502);
      }
      return jsonResponse({ ok: true, result: res.data });
    }

    if (pushType === 'spot_audit') {
      const machine = normalizeStr(body?.machine);
      const partCode = normalizeStr(body?.partCode);
      const op = normalizeStr(body?.op);
      const targetEmail = normalizeEmail(body?.targetEmail);
      const targetWorker = normalizeStr(body?.targetWorker);
      const expectedQtyNum = Number(body?.expectedQty);

      if (!machine || !partCode || !op || !Number.isFinite(expectedQtyNum) || expectedQtyNum < 0) {
        return jsonResponse({ ok: false, error: 'Невалидни данни за ревизия.' }, 400);
      }

      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { data: matchingAudits, error: auditErr } = await supabaseAdmin
        .from('spot_audits')
        .select('id, target_machine, target_worker, part_code, operation, expected_qty')
        .eq('status', 'PENDING')
        .eq('target_machine', machine)
        .eq('part_code', partCode)
        .eq('operation', op)
        .gte('created_at', tenMinutesAgo)
        .order('created_at', { ascending: false })
        .limit(1);

      if (auditErr) throw auditErr;
      if (!matchingAudits || matchingAudits.length === 0) {
        return jsonResponse({ ok: false, code: 'AUDIT_NOT_FOUND', error: 'Няма активна ревизия в базата.' }, 403);
      }

      const audit = matchingAudits[0];
      const activeEmployees = await getActiveEmployeeMap(supabaseAdmin);
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: wmRows, error: wmErr } = await supabaseAdmin
        .from('worker_machines')
        .select('worker_email, machine, updated_at')
        .gte('updated_at', oneDayAgo);
      if (wmErr) throw wmErr;

      const auditMachineStr = normalizeStr(audit.target_machine) || machine;
      const targetTokens = auditMachineStr.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
      const matchedSet = new Set<string>();
      (wmRows || []).forEach((row: Record<string, unknown>) => {
        const email = normalizeEmail(row['worker_email']);
        if (!activeEmployees.has(email)) return;
        const wmRaw = String(row['machine'] ?? '').trim().toLowerCase();
        if (!wmRaw || wmRaw === 'всички') {
          matchedSet.add(email);
          return;
        }
        const wmTokens = wmRaw.split(',').map((s) => s.trim()).filter(Boolean);
        if (wmTokens.some((t) => targetTokens.includes(t))) {
          matchedSet.add(email);
        }
      });

      let recipients: string[] = [];
      if (targetEmail) {
        if (!activeEmployees.has(targetEmail)) {
          return jsonResponse({ ok: false, code: 'INVALID_RECIPIENT', error: 'Неактивен или невалиден служител.' }, 400);
        }
        const workerNameNorm = normalizeStr(activeEmployees.get(targetEmail)).toLowerCase();
        const auditWorkerNorm = normalizeStr(audit.target_worker).toLowerCase();
        const isAssignedToMachine = matchedSet.has(targetEmail) || (auditWorkerNorm && workerNameNorm === auditWorkerNorm);
        if (!isAssignedToMachine) {
          return jsonResponse({ ok: false, code: 'RECIPIENT_MISMATCH', error: 'Получателят не отговаря на машината или служителя в ревизията.' }, 403);
        }
        recipients = [targetEmail];
      } else {
        recipients = Array.from(matchedSet);
      }

      if (recipients.length === 0) {
        return jsonResponse({ ok: true, skipped: true, reason: 'no_recipients' });
      }

      const verifiedWorkerName = normalizeStr(audit.target_worker) || targetWorker;
      const verifiedQty = Number(audit.expected_qty ?? expectedQtyNum);
      const title = `🎯 Експресна Ревизия (${audit.target_machine})`;
      const pushBody = verifiedWorkerName
        ? `👷 ${verifiedWorkerName}, моля проверете бройките за ${audit.part_code} (${audit.operation})! Очаквани: ${verifiedQty} бр.`
        : `⚠️ Моля, проверете бройките за ${audit.part_code} (${audit.operation}) на ${audit.target_machine}! Очаквани: ${verifiedQty} бр.`;

      const res = await sendToOneSignal(oneSignalApiKey, {
        app_id: oneSignalAppId,
        headings: { en: title, bg: title },
        contents: { en: pushBody, bg: pushBody },
        url: terminalUrl,
        priority: 10,
        include_aliases: { external_id: recipients },
        include_external_user_ids: recipients,
        target_channel: 'push',
      });

      if (!res.ok) {
        return jsonResponse({ ok: false, error: res.error, details: res.data }, 502);
      }
      return jsonResponse({ ok: true, recipientsCount: recipients.length, result: res.data });
    }

    if (pushType === 'idle_reminder') {
      const workerEmail = normalizeEmail(body?.workerEmail);
      if (!isValidEmail(workerEmail)) {
        return jsonResponse({ ok: false, error: 'Невалиден имейл.' }, 400);
      }

      const activeEmployees = await getActiveEmployeeMap(supabaseAdmin);
      if (!activeEmployees.has(workerEmail)) {
        return jsonResponse({ ok: false, code: 'INVALID_RECIPIENT', error: 'Служителят не е активен.' }, 400);
      }

      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { data: reminders, error: remErr } = await supabaseAdmin
        .from('task_reminders')
        .select('id, worker_name, machine, available_blue_tasks, notes, sent_at')
        .eq('worker_email', workerEmail)
        .eq('status', 'SENT')
        .gte('sent_at', tenMinutesAgo)
        .order('sent_at', { ascending: false })
        .limit(1);

      if (remErr) throw remErr;
      if (!reminders || reminders.length === 0) {
        return jsonResponse({ ok: false, code: 'REMINDER_NOT_FOUND', error: 'Няма скорошно активно напомняне в базата.' }, 403);
      }

      const rem = reminders[0];
      const displayMachine = formatDisplayMachine(String(rem.machine || ''));
      const workerName = normalizeStr(rem.worker_name || activeEmployees.get(workerEmail) || 'Колега');
      const availCount = Math.max(0, Number(rem.available_blue_tasks ?? 0));
      const isMorning = Boolean(body?.isMorning);

      const title = isMorning
        ? `⚠️ Напомняне: Непоета задача (${displayMachine})`
        : `⚠️ Напомняне: Престой над 10 мин. (${displayMachine})`;
      const pushBody = isMorning
        ? `👷 ${workerName}, вече е след 8:35 ч., а на ${displayMachine} има ${availCount} свободни задачи. Моля, отворете терминала и поемете задача!`
        : `👷 ${workerName}, изминаха повече от 10 мин. без поета задача, а на ${displayMachine} има ${availCount} свободни задачи. Моля, поемете задача!`;

      const res = await sendToOneSignal(oneSignalApiKey, {
        app_id: oneSignalAppId,
        headings: { en: title, bg: title },
        contents: { en: pushBody, bg: pushBody },
        url: terminalUrl,
        priority: 10,
        include_aliases: { external_id: [workerEmail] },
        include_external_user_ids: [workerEmail],
        target_channel: 'push',
      });

      if (!res.ok) {
        return jsonResponse({ ok: false, error: res.error, details: res.data }, 502);
      }
      return jsonResponse({ ok: true, result: res.data });
    }

    return jsonResponse({ ok: false, error: 'Unknown push type' }, 400);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ ok: false, error: message }, 500);
  }
});

