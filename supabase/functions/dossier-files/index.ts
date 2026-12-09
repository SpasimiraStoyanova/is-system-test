import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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

function normalizeEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

function isSafeFileName(fileName: string): boolean {
  if (!fileName || fileName === '.emptyFolderPlaceholder') return false;
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return false;
  return true;
}

function extractCleanDownloadName(rawName: string): string {
  let clean = rawName;
  if (rawName.includes('__')) {
    const parts = rawName.split('__');
    if (parts.length >= 3) clean = parts.slice(2).join('__');
    else if (parts.length >= 2) clean = parts.slice(1).join('__');
  }
  return clean.replace(/^\d{10,13}[_-]/, '') || rawName;
}

async function makeDocNotifKey(email: string, fileName: string): Promise<string> {
  const data = new TextEncoder().encode(`${email}::${fileName}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return 'doc:' + hex;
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
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ ok: false, error: 'Missing Supabase server configuration' }, 500);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? '').trim();
    const email = normalizeEmail(body?.email);
    const pin = String(body?.pin ?? '').trim();

    if (!email || !email.includes('@') || email.includes('/') || email.includes('\\') || email.includes('..')) {
      return jsonResponse({ ok: false, code: 'INVALID_EMAIL', error: 'Невалиден имейл адрес.' }, 400);
    }

    const listFolderFiles = async (folder: string) => {
      const allFiles: Array<{ name: string; created_at?: string; updated_at?: string; metadata?: Record<string, unknown> }> = [];
      const pageSize = 100;
      let offset = 0;
      while (offset < 50000) {
        const { data, error } = await supabaseAdmin.storage
          .from('dosieta')
          .list(folder, { limit: pageSize, offset });
        if (error) throw error;
        if (!Array.isArray(data) || data.length === 0) break;
        for (const item of data) {
          if (item && item.name && isSafeFileName(item.name)) {
            allFiles.push(item);
          }
        }
        if (data.length < pageSize) break;
        offset += data.length;
      }
      allFiles.sort((a, b) => {
        const tB = new Date(b.created_at || b.updated_at || 0).getTime();
        const tA = new Date(a.created_at || a.updated_at || 0).getTime();
        return tB - tA;
      });
      return allFiles;
    };

    // 1. Само анонимни хеш ключове за червеното баджче в терминала (без имена на файлове, URL-и и съдържание)
    if (action === 'notif_keys') {
      const files = await listFolderFiles(email);
      const keys = await Promise.all(files.map((f) => makeDocNotifKey(email, f.name)));
      return jsonResponse({ ok: true, keys });
    }

    // Всички останали действия изискват валиден ПИН на служителя
    if (!pin) {
      return jsonResponse({ ok: false, code: 'NO_PIN_PROVIDED', error: 'Необходим е личен ПИН / парола.' }, 401);
    }

    const { data: authRes, error: authErr } = await supabaseAdmin.rpc('verify_worker_pin', {
      p_email: email,
      p_pin: pin,
    });

    if (authErr) {
      return jsonResponse({ ok: false, error: authErr.message }, 500);
    }
    if (!authRes || authRes.ok !== true) {
      return jsonResponse(
        {
          ok: false,
          code: authRes?.code ?? 'UNAUTHORIZED',
          error: authRes?.error ?? 'Неуспешна проверка на ПИН кода.',
        },
        401,
      );
    }

    const verifiedEmail = normalizeEmail(authRes.email || email);

    // 2. Списък с документи + временни подписани линкове (валидни 30 мин.)
    if (action === 'worker_list') {
      const files = await listFolderFiles(verifiedEmail);
      if (files.length === 0) {
        return jsonResponse({ ok: true, files: [] });
      }

      const paths = files.map((f) => `${verifiedEmail}/${f.name}`);
      const { data: signedBatch, error: signErr } = await supabaseAdmin.storage
        .from('dosieta')
        .createSignedUrls(paths, 1800);

      if (signErr) {
        return jsonResponse({ ok: false, error: signErr.message }, 500);
      }

      const urlMap = new Map<string, string>();
      (signedBatch || []).forEach((entry) => {
        if (entry && entry.path && entry.signedUrl) {
          urlMap.set(entry.path, entry.signedUrl);
        }
      });

      const enriched = await Promise.all(files.map(async (f) => {
        const path = `${verifiedEmail}/${f.name}`;
        const signedUrl = urlMap.get(path) || '';
        const cleanName = extractCleanDownloadName(f.name);
        const downloadUrl = signedUrl
          ? `${signedUrl}${signedUrl.includes('?') ? '&' : '?'}download=${encodeURIComponent(cleanName)}`
          : '';
        const notifKey = await makeDocNotifKey(verifiedEmail, f.name);
        return {
          name: f.name,
          notifKey,
          created_at: f.created_at || null,
          updated_at: f.updated_at || null,
          metadata: f.metadata || null,
          signedUrl,
          downloadUrl,
        };
      }));

      return jsonResponse({ ok: true, files: enriched });
    }

    // 3. Генериране на нов временен подписан линк за конкретен файл
    if (action === 'worker_sign') {
      const fileName = String(body?.fileName ?? '').trim();
      const isDownload = Boolean(body?.download);
      if (!isSafeFileName(fileName)) {
        return jsonResponse({ ok: false, error: 'Невалидно име на файл.' }, 400);
      }

      const path = `${verifiedEmail}/${fileName}`;
      const cleanName = extractCleanDownloadName(fileName);
      const { data, error } = await supabaseAdmin.storage
        .from('dosieta')
        .createSignedUrl(path, 600, isDownload ? { download: cleanName } : undefined);

      if (error || !data?.signedUrl) {
        return jsonResponse({ ok: false, error: error?.message || 'Грешка при генериране на линк.' }, 500);
      }

      return jsonResponse({ ok: true, signedUrl: data.signedUrl });
    }

    return jsonResponse({ ok: false, error: 'Unknown action' }, 400);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ ok: false, error: message }, 500);
  }
});

