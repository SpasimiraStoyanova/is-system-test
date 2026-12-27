// Use authenticated admin Supabase client for file storage (dosieta bucket)
const dosietaClient = client;

const DOC_CATEGORIES = {
    'salary': {
        label: 'Фиш за заплата',
        icon: '💶',
        badgeBg: '#dcfce7',
        badgeColor: '#15803d',
        badgeBorder: '#bbf7d0'
    },
    'contract': {
        label: 'Трудов договор / Анекс',
        icon: '📑',
        badgeBg: '#dbeafe',
        badgeColor: '#1d4ed8',
        badgeBorder: '#bfdbfe'
    },
    'medical': {
        label: 'Медицинско / Инструктаж',
        icon: '🩺',
        badgeBg: '#fef3c7',
        badgeColor: '#b45309',
        badgeBorder: '#fde68a'
    },
    'request': {
        label: 'Заявление / Молба',
        icon: '📝',
        badgeBg: '#f3e8ff',
        badgeColor: '#7e22ce',
        badgeBorder: '#e9d5ff'
    },
    'doc': {
        label: 'Фирмен документ',
        icon: '📄',
        badgeBg: '#f1f5f9',
        badgeColor: '#475569',
        badgeBorder: '#e2e8f0'
    }
};

let currentWorkerDocs = [];
let currentDocFilter = 'ALL';
let isDossierSalaryDocsUnlocked = false;
window._workerPinLockMap = {};

function personnelEsc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function normalizePersonnelUtcTs(val) {
    let pVal = String(val || '').trim();
    if (!pVal) return '';
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(pVal)) {
        pVal = pVal.replace(' ', 'T');
    }
    if (pVal.includes('T') && !pVal.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(pVal)) {
        return pVal + 'Z';
    }
    return pVal;
}

async function fetchAllPersonnelRows(table, selectCols = '*', extraFilter = null, orderBy = null) {
    if (typeof window.fetchAllAdminRows === 'function') {
        return await window.fetchAllAdminRows(table, selectCols, extraFilter, orderBy);
    }
    const PAGE_SIZE = 1000;
    let allRows = [];
    let start = 0;
    while (true) {
        let q = client.from(table).select(selectCols);
        if (typeof extraFilter === 'function') q = extraFilter(q) || q;
        if (orderBy && orderBy.column) q = q.order(orderBy.column, { ascending: orderBy.ascending !== false });
        const { data, error } = await q.range(start, start + PAGE_SIZE - 1);
        if (error) return { data: allRows, error };
        if (!data || data.length === 0) break;
        allRows = allRows.concat(data);
        if (data.length < PAGE_SIZE) break;
        start += PAGE_SIZE;
    }
    return { data: allRows, error: null };
}

function transliterateBg(text) {
    if (!text) return '';
    const map = {
        'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ж': 'zh', 'з': 'z',
        'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p',
        'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch',
        'ш': 'sh', 'щ': 'sht', 'ъ': 'a', 'ь': 'y', 'ю': 'yu', 'я': 'ya',
        'А': 'A', 'Б': 'B', 'В': 'V', 'Г': 'G', 'Д': 'D', 'Е': 'E', 'Ж': 'Zh', 'З': 'Z',
        'И': 'I', 'Й': 'Y', 'К': 'K', 'Л': 'L', 'М': 'M', 'Н': 'N', 'О': 'O', 'П': 'P',
        'Р': 'R', 'С': 'S', 'Т': 'T', 'У': 'U', 'Ф': 'F', 'Х': 'H', 'Ц': 'Ts', 'Ч': 'Ch',
        'Ш': 'Sh', 'Щ': 'Sht', 'Ъ': 'A', 'Ь': 'Y', 'Ю': 'Yu', 'Я': 'Ya'
    };
    return text.split('').map(char => map[char] !== undefined ? map[char] : char).join('');
}

function parseWorkerDocName(rawName) {
    let categoryKey = 'doc';
    let cleanName = rawName;

    // Check modern prefix: e.g. salary__1730030000000__Fish_Oktomvri.pdf
    if (rawName.includes('__')) {
        const parts = rawName.split('__');
        if (parts.length >= 3 && DOC_CATEGORIES[parts[0]]) {
            categoryKey = parts[0];
            cleanName = parts.slice(2).join('__');
        } else if (parts.length >= 2 && DOC_CATEGORIES[parts[0]]) {
            categoryKey = parts[0];
            cleanName = parts.slice(1).join('__');
        }
    } else {
        // Check older bracket prefix if any
        for (const [key, val] of Object.entries(DOC_CATEGORIES)) {
            if (rawName.toLowerCase().includes(key)) {
                categoryKey = key;
                break;
            }
        }
    }

    // Strip standalone leading timestamp if any (e.g. 1730000000000_)
    cleanName = cleanName.replace(/^\d{10,13}[_-]/, '');

    const catInfo = DOC_CATEGORIES[categoryKey] || DOC_CATEGORIES['doc'];
    return {
        rawName,
        categoryKey,
        catInfo,
        cleanName
    };
}

function getFileExtensionIcon(fileName) {
    const ext = (fileName || '').split('.').pop().toLowerCase();
    if (ext === 'pdf') return '📕';
    if (['doc', 'docx'].includes(ext)) return '📘';
    if (['xls', 'xlsx', 'csv'].includes(ext)) return '📗';
    if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return '🖼️';
    if (['zip', 'rar', '7z'].includes(ext)) return '🗜️';
    return '📄';
}

function formatFileSize(bytes) {
    if (!bytes || isNaN(bytes)) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

async function fetchWorkerPinLockMap() {
    try {
        const { data, error } = await client.rpc('get_worker_pin_lock_statuses');
        if (error || !Array.isArray(data)) return window._workerPinLockMap || {};
        const map = {};
        data.forEach(item => {
            const key = String(item && item.worker_key ? item.worker_key : '').trim().toLowerCase();
            if (key) map[key] = item;
        });
        window._workerPinLockMap = map;
        return map;
    } catch (e) {
        return window._workerPinLockMap || {};
    }
}

function renderWorkerPinLockBanner(email) {
    const banner = document.getElementById('workerPinLockBanner');
    if (!banner) return;
    const normEmail = String(email || '').trim().toLowerCase();
    const info = normEmail ? window._workerPinLockMap[normEmail] : null;
    const isViewer = (typeof isViewerMode === 'function' && isViewerMode());

    if (info && (info.is_locked || Number(info.failed_count || 0) >= 3)) {
        const lockedTimeStr = info.locked_at ? new Date(info.locked_at).toLocaleString('bg-BG') : '';
        banner.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin:0 20px 10px 20px; padding:10px 14px; background:#fef2f2; border:1.5px solid #fca5a5; border-radius:10px; color:#991b1b; font-size:0.86em;';
        banner.innerHTML = `
            <div>
                <b style="color:#dc2626;">🚨 ПИН достъпът е БЛОКИРАН след 3 грешни опита!</b>
                ${lockedTimeStr ? `<span style="color:#7f1d1d; font-size:0.9em; margin-left:6px;">(от ${personnelEsc(lockedTimeStr)})</span>` : ''}
                <div style="font-size:0.9em; color:#7f1d1d; margin-top:2px;">Служителят не може да опитва отново, докато администратор не го отключи.</div>
            </div>
            ${isViewer ? '' : `<button type="button" class="btn-primary" onclick="unlockWorkerPinAccess()" style="background:#16a34a; padding:7px 14px; font-size:0.9em; font-weight:800; border-radius:8px; cursor:pointer; white-space:nowrap;">🔓 Отключи достъпа</button>`}
        `;
    } else if (info && Number(info.failed_count || 0) > 0) {
        banner.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin:0 20px 10px 20px; padding:8px 14px; background:#fffbeb; border:1px solid #fde68a; border-radius:10px; color:#92400e; font-size:0.84em;';
        banner.innerHTML = `
            <div>⚠️ Регистрирани грешни ПИН опити: <b>${Number(info.failed_count)} от 3</b>.</div>
            ${isViewer ? '' : `<button type="button" class="btn-secondary" onclick="unlockWorkerPinAccess()" style="padding:4px 10px; font-size:0.9em; font-weight:700; cursor:pointer;">🔄 Нулирай опитите</button>`}
        `;
    } else {
        banner.style.display = 'none';
        banner.innerHTML = '';
    }
}

async function refreshWorkerPinLockBanner(email) {
    await fetchWorkerPinLockMap();
    if (String(currentFolderEmail || '').trim().toLowerCase() === String(email || '').trim().toLowerCase()) {
        renderWorkerPinLockBanner(email);
    }
}

async function unlockWorkerPinAccess(silent = false) {
    if (typeof isViewerMode === 'function' && isViewerMode()) {
        return typeof showViewerReadOnlyAlert === 'function' ? showViewerReadOnlyAlert() : false;
    }
    const email = String(currentFolderEmail || '').trim().toLowerCase();
    if (!email) return;

    try {
        if (!silent) {
            Swal.fire({ title: 'Отключване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        }
        const { data, error } = await client.rpc('unlock_worker_pin', { p_email: email });
        if (error) throw error;
        if (!data || data.ok !== true) {
            throw new Error((data && data.error) || 'Неуспешно отключване на ПИН достъпа.');
        }

        delete window._workerPinLockMap[email];
        renderWorkerPinLockBanner(email);
        loadPersonnelSidebar();

        if (!silent) {
            Swal.fire({
                icon: 'success',
                title: '🔓 Достъпът е отключен!',
                text: `${email} отново може да въвежда своя ПИН (3 опита).`,
                timer: 1800,
                showConfirmButton: false
            });
        }
    } catch (err) {
        console.error('unlockWorkerPinAccess error:', err);
        if (!silent) {
            Swal.fire('Грешка', err.message || 'Неуспешно отключване.', 'error');
        }
    }
}

async function loadPersonnelSidebar() {
    const list = document.getElementById('sidebarList'); const loading = document.getElementById('sidebarLoading'); list.innerHTML = ''; loading.style.display = 'block';
    try {
        const [{ data, error }, lockMap] = await Promise.all([
            fetchAllPersonnelRows('personal', 'Имейл', q => q.eq('Статус', 'Активен')),
            fetchWorkerPinLockMap()
        ]);
        if (error) throw error;
        let uniqueEmails = [...new Set((data || []).map(item => item['Имейл'] ? item['Имейл'].toLowerCase().trim() : ''))].filter(e => e !== ''); uniqueEmails.sort((a, b) => a.localeCompare(b)); loading.style.display = 'none';
        if (uniqueEmails.length === 0) { list.innerHTML = '<li style="padding:15px; color:#94a3b8; text-align:center;">Няма активни служители</li>'; return; }
        uniqueEmails.forEach(email => {
            const li = document.createElement('li');
            li.className = 'sidebar-item';
            li.style.display = 'flex';
            li.style.alignItems = 'center';
            li.style.justifyContent = 'space-between';
            li.style.gap = '6px';
            const lockInfo = lockMap && lockMap[email];
            const isLocked = lockInfo && (lockInfo.is_locked || Number(lockInfo.failed_count || 0) >= 3);
            const lockBadge = isLocked
                ? `<span style="background:#fee2e2; color:#dc2626; border:1px solid #fecaca; border-radius:999px; padding:1px 7px; font-size:0.74em; font-weight:900; flex-shrink:0;" title="Блокиран след 3 грешни ПИН опита">🔒 Блокиран</span>`
                : '';
            li.innerHTML = `<span style="display:flex; align-items:center; gap:6px; min-width:0; overflow:hidden; text-overflow:ellipsis;">📁 <span>${personnelEsc(email)}</span></span>${lockBadge}`;
            li.onclick = () => openWorkerFolder(email);
            list.appendChild(li);
        });
    } catch (err) { loading.innerText = 'Грешка: ' + err.message; }
}

async function openWorkerFolder(email) {
    currentFolderEmail = email;
    isDossierSalaryDocsUnlocked = false;
    currentDocFilter = 'ALL';
    document.querySelectorAll('#docCategoryFilters .doc-filter-btn').forEach((b, idx) => {
        b.classList.toggle('active', idx === 0);
    });
    document.getElementById('currentWorkerName').innerText = email;
    const bonusesTabBtn = document.getElementById('tabBonusesBtn');
    if (bonusesTabBtn) {
        bonusesTabBtn.style.display = (typeof window.canViewFinance === 'function' && window.canViewFinance()) ? '' : 'none';
    }
    const isViewer = (typeof isViewerMode === 'function' && isViewerMode());
    const pwInput = document.getElementById('workerPasswordInput');
    const pwStatus = document.getElementById('workerPasswordStatus');
    const savePwBtn = document.getElementById('saveWorkerPasswordBtn');
    const clearPwBtn = document.getElementById('clearWorkerPasswordBtn');
    if (pwInput) {
        if (pwInput.dataset.origPlaceholder === undefined) {
            pwInput.dataset.origPlaceholder = pwInput.placeholder || '';
        }
        pwInput.type = 'password';
        pwInput.value = '';
        pwInput.placeholder = isViewer ? '🔒 Скрито в режим преглед' : 'Проверка...';
        pwInput.readOnly = isViewer;
        pwInput.disabled = isViewer;
    }
    if (savePwBtn) savePwBtn.disabled = isViewer;
    if (clearPwBtn) {
        clearPwBtn.disabled = isViewer;
        clearPwBtn.style.display = isViewer ? 'none' : '';
    }
    if (pwStatus) {
        pwStatus.textContent = isViewer ? '🔒 Режим преглед' : '⏳ Проверка...';
        pwStatus.style.background = '#e2e8f0';
        pwStatus.style.color = '#475569';
    }
    document.getElementById('folderModalBackdrop').style.display = 'flex';
    switchFolderTab('att');
    renderWorkerPinLockBanner(email);
    refreshWorkerPinLockBanner(email);
    if (!isViewer) {
        loadWorkerPassword(email);
    }
}

async function loadWorkerPassword(email) {
    if (typeof isViewerMode === 'function' && isViewerMode()) return;
    const pwInput = document.getElementById('workerPasswordInput');
    const pwStatus = document.getElementById('workerPasswordStatus');
    if (!pwInput) return;
    const normalizedEmail = (email || '').toLowerCase().trim();
    if (!normalizedEmail) return;
    try {
        let hasPin = false;
        const { data: rpcRes, error: rpcErr } = await client.rpc('has_worker_pin', { p_email: normalizedEmail });
        if (!rpcErr && typeof rpcRes === 'boolean') {
            hasPin = rpcRes;
        } else {
            const safeEmailLike = normalizedEmail.replace(/[\\%_]/g, '\\$&');
            const { data, error } = await client
                .from('personal')
                .select('id, Имейл, password')
                .ilike('Имейл', safeEmailLike)
                .limit(1);
            if (error) throw error;
            const match = (data || [])[0];
            hasPin = Boolean(match && String(match.password || '').trim());
        }
        pwInput.value = '';
        pwInput.placeholder = hasPin ? 'Въведете нов ПИН за смяна...' : 'Въведете ПИН (напр. 1234)...';
        if (pwStatus) {
            pwStatus.textContent = hasPin ? '🔒 Зададен ПИН (криптиран)' : '⚠️ Няма зададен ПИН';
            pwStatus.style.background = hasPin ? '#dcfce7' : '#fef3c7';
            pwStatus.style.color = hasPin ? '#166534' : '#92400e';
        }
    } catch (e) {
        console.warn('Could not load worker password status:', e);
        if (pwStatus) {
            pwStatus.textContent = '⚠️ Грешка при проверка';
            pwStatus.style.background = '#fee2e2';
            pwStatus.style.color = '#b91c1c';
        }
    }
}

async function saveWorkerPassword() {
    if (typeof isViewerMode === 'function' && isViewerMode()) {
        return typeof showViewerReadOnlyAlert === 'function' ? showViewerReadOnlyAlert() : false;
    }
    const pwInput = document.getElementById('workerPasswordInput');
    const newPassword = pwInput ? pwInput.value.trim() : '';
    if (!currentFolderEmail) return;
    if (!newPassword) {
        Swal.fire('Въведете ПИН', 'Въведете нов ПИН код, за да го зададете/смените. За премахване на ПИН използвайте бутона „🗑️ Премахни“.', 'info');
        return;
    }
    const normalizedEmail = currentFolderEmail.toLowerCase().trim();

    Swal.fire({ title: 'Запазване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const safeEmailLike = normalizedEmail.replace(/[\\%_]/g, '\\$&');
        const { data: rows, error: findErr } = await client
            .from('personal')
            .select('id, Имейл')
            .ilike('Имейл', safeEmailLike);
        if (findErr) throw findErr;

        const matchedIds = (rows || [])
            .filter(r => (r['Имейл'] || '').toLowerCase().trim() === normalizedEmail)
            .map(r => r.id)
            .filter(id => id !== null && id !== undefined);

        if (matchedIds.length === 0) {
            throw new Error(`Не е намерен запис за служител ${currentFolderEmail} в таблица personal.`);
        }

        const { error } = await client
            .from('personal')
            .update({ password: newPassword })
            .in('id', matchedIds);
        if (error) throw error;
        await unlockWorkerPinAccess(true);
        if (pwInput) pwInput.value = '';
        await loadWorkerPassword(currentFolderEmail);
        Swal.fire({
            icon: 'success',
            title: 'Успешно запазено!',
            text: `Индивидуалната парола за ${currentFolderEmail} е криптирана и обновена.`,
            timer: 1700,
            showConfirmButton: false
        });
    } catch (err) {
        console.error('saveWorkerPassword error:', err);
        Swal.fire('Грешка', err.message || 'Неуспешно обновяване на паролата.', 'error');
    }
}

async function clearWorkerPassword() {
    if (typeof isViewerMode === 'function' && isViewerMode()) {
        return typeof showViewerReadOnlyAlert === 'function' ? showViewerReadOnlyAlert() : false;
    }
    if (!currentFolderEmail) return;
    const confirm = await Swal.fire({
        title: 'Премахване на ПИН кода?',
        text: `Сигурни ли сте, че искате да премахнете ПИН защитата за ${currentFolderEmail}?`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        confirmButtonText: '🗑️ Премахни',
        cancelButtonText: 'Отказ'
    });
    if (!confirm.isConfirmed) return;

    const normalizedEmail = currentFolderEmail.toLowerCase().trim();
    Swal.fire({ title: 'Премахване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const safeEmailLike = normalizedEmail.replace(/[\\%_]/g, '\\$&');
        const { data: rows, error: findErr } = await client
            .from('personal')
            .select('id, Имейл')
            .ilike('Имейл', safeEmailLike);
        if (findErr) throw findErr;

        const matchedIds = (rows || [])
            .filter(r => (r['Имейл'] || '').toLowerCase().trim() === normalizedEmail)
            .map(r => r.id)
            .filter(id => id !== null && id !== undefined);

        if (matchedIds.length === 0) {
            throw new Error(`Не е намерен запис за служител ${currentFolderEmail} в таблица personal.`);
        }

        const { error } = await client
            .from('personal')
            .update({ password: null })
            .in('id', matchedIds);
        if (error) throw error;

        const pwInput = document.getElementById('workerPasswordInput');
        if (pwInput) pwInput.value = '';
        await loadWorkerPassword(currentFolderEmail);
        Swal.fire({
            icon: 'success',
            title: 'Премахнато!',
            text: `Паролата за ${currentFolderEmail} е премахната.`,
            timer: 1600,
            showConfirmButton: false
        });
    } catch (err) {
        console.error('clearWorkerPassword error:', err);
        Swal.fire('Грешка', err.message || 'Неуспешно премахване на паролата.', 'error');
    }
}

function closeFolderModal(preserveFinanceUnlock = false) {
    document.getElementById('folderModalBackdrop').style.display = 'none';
    isDossierSalaryDocsUnlocked = false;
    if (!preserveFinanceUnlock && !window.isPersonnelFinanceVisible && (typeof currentTab === 'undefined' || currentTab !== 'salaries')) {
        window.isFinancePinUnlocked = false;
        if (typeof window.applyFinanceVisibilityGuards === 'function') {
            window.applyFinanceVisibilityGuards();
        }
    }
}

function openSalariesFromDossier() {
    const unlocked = (typeof window.isFinanceUnlocked === 'function' && window.isFinanceUnlocked());
    window._transferFinancePinFromDossier = unlocked;
    closeFolderModal(unlocked);
    if (typeof switchTab === 'function') {
        switchTab('salaries');
    }
}

async function switchFolderTab(tabId) {
    if (tabId !== 'docs') {
        isDossierSalaryDocsUnlocked = false;
        currentDocFilter = 'ALL';
        document.querySelectorAll('#docCategoryFilters .doc-filter-btn').forEach((b, idx) => {
            b.classList.toggle('active', idx === 0);
        });
    }
    if (tabId === 'bonuses') {
        if (typeof window.canViewFinance === 'function' && !window.canViewFinance()) {
            if (typeof Swal !== 'undefined') Swal.fire('🔒 Ограничен достъп', 'Вашият акаунт няма права за преглед на бонуси и заплати.', 'warning');
            return;
        }
        const ok = (typeof window.promptUnlockFinancePin === 'function')
            ? await window.promptUnlockFinancePin('Преглед на „Бонуси & Заплата“ в досието', true)
            : false;
        if (!ok) return;
    } else if (!window.isPersonnelFinanceVisible && (typeof currentTab === 'undefined' || currentTab !== 'salaries')) {
        window.isFinancePinUnlocked = false;
        if (typeof window.applyFinanceVisibilityGuards === 'function') {
            window.applyFinanceVisibilityGuards();
        }
    }
    ['att', 'work', 'docs', '3s', 'bonuses', 'equipment'].forEach(id => {
        const btn = document.getElementById('tab' + id.charAt(0).toUpperCase() + id.slice(1) + 'Btn');
        const cont = document.getElementById('f-' + id);
        if (btn) btn.classList.remove('active');
        if (cont) cont.classList.remove('active');
    });
    const activeBtn = document.getElementById('tab' + tabId.charAt(0).toUpperCase() + tabId.slice(1) + 'Btn');
    const activeCont = document.getElementById('f-' + tabId);
    if (activeBtn) activeBtn.classList.add('active');
    if (activeCont) activeCont.classList.add('active');
    if (tabId === 'att') loadWorkerAttendance();
    if (tabId === 'work') loadWorkerWork();
    if (tabId === 'docs') loadWorkerDocs();
    if (tabId === '3s') loadWorker3sAudits();
    if (tabId === 'bonuses') loadWorkerBonuses();
    if (tabId === 'equipment') loadWorkerEquipmentProtocols();
}

async function loadWorkerEquipmentProtocols() {
    const list = document.getElementById('workerEquipmentList');
    if (!list) return;
    list.innerHTML = '<div style="padding:25px; text-align:center; color:#64748b;">Зареждане на зачислена екипировка и протоколи... 🦺</div>';
    try {
        const safeEsc = (typeof escapeHtml === 'function') ? escapeHtml : (str => String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
        const safeFolderEmailLike = String(currentFolderEmail || '').trim().replace(/[\\%_]/g, '\\$&');
        const { data: protocols, error } = await client
            .from('equipment_protocols')
            .select('*')
            .ilike('worker_email', safeFolderEmailLike)
            .order('created_at', { ascending: false });

        if (error) {
            if (error.code === '42P01') {
                list.innerHTML = '<div style="padding:30px; text-align:center; color:#b45309; background:#fffbeb; border:1px solid #fde68a; border-radius:10px;">⚠️ Таблицата <code>equipment_protocols</code> все още не е създадена в базата данни (изпълнете <code>setup_workstations_tools.sql</code>).</div>';
                return;
            }
            throw error;
        }

        // Преброяване на активни зачислени вещи
        let totalActiveItemsCount = 0;
        let pendingSignCount = 0;
        (protocols || []).forEach(p => {
            if (p.status === 'Приет' && Array.isArray(p.items)) {
                p.items.forEach(it => { totalActiveItemsCount += (parseFloat(it.qty) || 1); });
            }
            if (p.status === 'Чака подпис') pendingSignCount++;
        });

        let summaryHeader = `
            <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; padding:14px 16px; margin-bottom:14px; box-shadow:0 1px 3px rgba(0,0,0,0.04); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div>
                    <div style="font-weight:900; color:#1e293b; font-size:1.05em;">🦺 Зачислено Работно Оборудване, ЛПС и Уреди</div>
                    <div style="font-size:0.84em; color:#64748b; margin-top:2px;">
                        Активно зачислени вещи: <b style="color:#0284c7;">${totalActiveItemsCount} бр.</b> | 
                        Чакащи подпис с ПИН: <b style="color:${pendingSignCount > 0 ? '#ea580c' : '#15803d'};">${pendingSignCount}</b>
                    </div>
                </div>
                <button type="button" class="btn-primary" data-email="${safeEsc(currentFolderEmail)}" onclick="if(typeof openCreateEquipmentProtocolModal==='function') openCreateEquipmentProtocolModal(this.dataset.email)" style="background:#ea580c; padding:7px 14px; font-size:0.85em; font-weight:800; border-radius:8px; display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
                    <span>➕</span> <span>Нов Протокол за този служител</span>
                </button>
            </div>
        `;

        if (!protocols || protocols.length === 0) {
            list.innerHTML = summaryHeader + `
                <div style="text-align:center; padding:35px 20px; color:#94a3b8; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px;">
                    <div style="font-size:2.5em; margin-bottom:8px;">🦺</div>
                    <div style="font-weight:800; color:#475569; font-size:1em;">Няма издадени приемо-предавателни протоколи за този служител</div>
                    <div style="font-size:0.82em; color:#94a3b8; margin-top:4px;">Натиснете бутона „Нов Протокол за този служител“ горе, за да му зачислите инструменти, работно облекло или ЛПС.</div>
                </div>
            `;
            return;
        }

        let itemsHtml = protocols.map(p => {
            let statusBadge = '<span style="background:#fff7ed; color:#c2410c; border:1px solid #fed7aa; padding:3px 9px; border-radius:6px; font-weight:800; font-size:0.82em;">⏳ Чака подпис с ПИН</span>';
            if (p.status === 'Приет') {
                statusBadge = '<span style="background:#f0fdf4; color:#15803d; border:1px solid #bbf7d0; padding:3px 9px; border-radius:6px; font-weight:800; font-size:0.82em;">🟢 Приет (Подписан с ПИН)</span>';
            } else if (p.status === 'Върнат') {
                statusBadge = '<span style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; padding:3px 9px; border-radius:6px; font-weight:800; font-size:0.82em;">🔄 Върнат</span>';
            } else if (p.status === 'Бракуван') {
                statusBadge = '<span style="background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; padding:3px 9px; border-radius:6px; font-weight:800; font-size:0.82em;">🗑️ Бракуван</span>';
            }

            let dateCreated = p.created_at ? new Date(p.created_at).toLocaleDateString('bg-BG') : '--';
            let signedInfo = p.signed_at
                ? `<div style="font-size:0.78em; color:#166534; font-weight:700; margin-top:6px;">🔒 Подписан от работника с личен ПИН на ${new Date(p.signed_at).toLocaleString('bg-BG')}</div>`
                : '';

            let itemsRows = '';
            if (Array.isArray(p.items)) {
                itemsRows = p.items.map(it => `
                    <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px dashed #e2e8f0; font-size:0.88em;">
                        <div>
                            <b style="color:#1e293b;">• ${safeEsc(it.name)}</b> 
                            <span style="background:#f1f5f9; color:#475569; padding:1px 6px; border-radius:4px; font-size:0.8em; margin-left:6px;">${safeEsc(it.category || 'ЛПС')}</span>
                            ${it.code ? `<span style="color:#64748b; font-size:0.8em; margin-left:4px;">(№ ${safeEsc(it.code)})</span>` : ''}
                        </div>
                        <span style="font-weight:900; color:#0284c7;">${it.qty || 1} бр.</span>
                    </div>
                `).join('');
            }

            return `
                <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; padding:12px 16px; margin-bottom:12px; box-shadow:0 1px 3px rgba(0,0,0,0.03);">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                        <div>
                            <span style="font-weight:900; color:#1e293b; font-size:0.98em;">Протокол № ${safeEsc(p.protocol_number)}</span>
                            <span style="color:#64748b; font-size:0.82em; margin-left:8px;">Дата: ${dateCreated} | Предал: <b>${safeEsc(p.handed_by || 'Администрация')}</b></span>
                        </div>
                        <div style="display:flex; align-items:center; gap:8px;">
                            ${statusBadge}
                            <button type="button" class="btn-secondary" onclick="if(typeof openEquipmentProtocolViewModal==='function') openEquipmentProtocolViewModal(${p.id})" style="padding:4px 10px; font-size:0.8em; cursor:pointer;">👁️ Преглед / Връщане</button>
                        </div>
                    </div>
                    <div style="background:#f8fafc; border-radius:8px; padding:8px 12px; margin-top:6px;">
                        ${itemsRows}
                    </div>
                    ${signedInfo}
                    ${p.notes ? `<div style="font-size:0.8em; color:#64748b; margin-top:6px;"><em>Забележка: ${safeEsc(p.notes)}</em></div>` : ''}
                </div>
            `;
        }).join('');

        list.innerHTML = summaryHeader + itemsHtml;

    } catch (err) {
        list.innerHTML = `<div style="color:#ef4444; padding:15px;">Грешка при зареждане на зачислените вещи: ${personnelEsc(err.message)}</div>`;
    }
}

async function loadWorker3sAudits() {
    const list = document.getElementById('worker3sList');
    if (!list) return;
    list.innerHTML = '<div style="padding:20px; text-align:center; color:#64748b;">Зареждане на 3S одити... 🧹</div>';

    try {
        let workerName = '';
        const safeEmailLike3s = String(currentFolderEmail || '').trim().replace(/[\\%_]/g, '\\$&');
        const { data: pData } = await client.from('personal').select('Име').ilike('Имейл', safeEmailLike3s).limit(1);
        if (pData && pData.length > 0 && pData[0]['Име']) {
            workerName = pData[0]['Име'];
        }

        const targets = [currentFolderEmail];
        if (workerName) targets.push(workerName);

        const { data: audits, error } = await fetchAllPersonnelRows(
            'audit_3s_logs',
            '*',
            q => q.in('target_name', targets),
            { column: 'created_at', ascending: false }
        );
        if (error) throw error;

        if (!audits || audits.length === 0) {
            list.innerHTML = '<div style="padding:30px; text-align:center; color:#94a3b8;">Няма записани 3S одити за този служител.</div>';
            return;
        }

        let html = audits.map(a => {
            let pct = a.percentage || 0;
            let badgeBg = pct >= 85 ? '#dcfce7' : (pct >= 65 ? '#fef3c7' : '#fee2e2');
            let badgeColor = pct >= 85 ? '#15803d' : (pct >= 65 ? '#b45309' : '#dc2626');
            let dateStr = a.audit_date || (a.created_at ? a.created_at.split('T')[0] : '--');

            return `
                <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; margin-bottom:10px; box-shadow:0 1px 3px rgba(0,0,0,0.03);">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                        <span style="font-weight:800; color:#1e293b; font-size:0.95em;">📅 ${personnelEsc(dateStr)} &nbsp;|&nbsp; Проверяващ: ${personnelEsc(a.auditor_name || '--')} (${personnelEsc(a.sector || '--')})</span>
                        <span style="background:${badgeBg}; color:${badgeColor}; font-weight:900; padding:2px 8px; border-radius:6px; font-size:0.9em;">
                            ${a.total_points} / ${a.max_points} т. (${pct}%)
                        </span>
                    </div>
                    ${a.notes ? `<div style="font-size:0.86em; color:#475569; margin-top:6px; background:#f8fafc; padding:6px 10px; border-radius:6px;">📝 <em>"${personnelEsc(a.notes)}"</em></div>` : ''}
                    ${a.photo_url ? `<div style="margin-top:6px;"><button type="button" class="btn-secondary" data-photo="${encodeURIComponent(String(a.photo_url))}" onclick="preview3sPhoto(decodeURIComponent(this.dataset.photo))" style="padding:3px 8px; font-size:0.8em;">📷 Виж снимката</button></div>` : ''}
                </div>
            `;
        }).join('');

        list.innerHTML = html;
    } catch (err) {
        list.innerHTML = `<div style="color:#ef4444; padding:15px;">Грешка при зареждане на одитите: ${personnelEsc(err.message)}</div>`;
    }
}

async function loadWorkerBonuses() {
    const list = document.getElementById('workerBonusesList');
    if (!list) return;
    if (typeof window.isFinanceUnlocked === 'function' && !window.isFinanceUnlocked()) {
        list.innerHTML = '<div style="padding:25px; text-align:center; color:#64748b; font-weight:700;">🔒 Информацията за бонуси и заплати е заключена с ПИН.</div>';
        return;
    }
    list.innerHTML = '<div style="padding:25px; text-align:center; color:#64748b;">Изчисляване на показатели за бонуси &amp; заплата... 💰</div>';

    try {
        if (typeof window.computeWorkerBonusSummary !== 'function') {
            throw new Error('Модулът за ведомост не е зареден.');
        }
        const summary = await window.computeWorkerBonusSummary(currentFolderEmail);
        const calc = summary ? summary.calc : null;
        const monthMeta = summary ? summary.monthMeta : null;
        const monthStatus = summary ? summary.monthStatus : 'Не е запазено';

        if (!calc) {
            list.innerHTML = '<div style="padding:25px; text-align:center; color:#64748b;">Няма активен профил за този служител във ведомостта.</div>';
            return;
        }

        const esc = (str) => String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        const no3sAudit = (calc.workerIndAudits || []).length === 0 && (calc.workerAreaAudits || []).length === 0 && calc.manual3sInd === null && calc.manual3sArea === null;
        const effectiveBaseDays = (monthMeta && monthMeta.effectiveBaseDays) ? monthMeta.effectiveBaseDays : 20;
        const unexcusedLates = (calc.lates || []).filter(l => !l.isExcused);
        const unexcusedLoc = (calc.locationViolations || []).filter(v => !v.isExcused);
        const unexcusedMissing = (calc.missingReports || []).filter(m => !m.isExcused);
        const faultScraps = (calc.otchetiScraps || []).filter(s => s.isOperatorFault);

        let html = `
            <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; padding:16px; margin-bottom:14px; box-shadow:0 1px 3px rgba(0,0,0,0.04);">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:14px; border-bottom:1px solid #f1f5f9; padding-bottom:10px;">
                    <div>
                        <div style="font-weight:900; color:#1e293b; font-size:1.1em;">💰 Месечна Прогноза за Премия (${esc(calc.month)} ${calc.year} г.)</div>
                        <div style="font-size:0.82em; color:#64748b;">
                            Служител: <b>${esc(calc.workerName)}</b> (${esc(calc.position)}${calc.workerLevel ? ` • <span style="color:#6b21a8; font-weight:800;">${esc(calc.workerLevel)}</span>` : ''}) • Статус: <b>${esc(monthStatus)}</b>
                        </div>
                    </div>
                    <button type="button" class="btn-primary" onclick="openSalariesFromDossier()" style="padding:6px 12px; font-size:0.82em; background:#4338ca;">
                        📊 Отвори цялата Ведомост ➔
                    </button>
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(125px, 1fr)); gap:10px; margin-bottom:14px;">
                    <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:10px; text-align:center;">
                        <div style="font-size:0.74em; font-weight:700; color:#64748b;">БАЗОВА ПРЕМИЯ</div>
                        <div style="font-size:1.25em; font-weight:900; color:#1e293b; margin-top:2px;">${calc.baseBonus > 0 ? calc.baseBonus.toFixed(2) + ' €' : '0.00 €'}</div>
                        <div style="font-size:0.74em; color:#475569; margin-top:2px;">Присъствие: ${calc.effectiveWorkedDays}/${effectiveBaseDays} д. (×${calc.attendanceCoeff.toFixed(2)})</div>
                    </div>
                    <div style="background:${no3sAudit ? '#f8fafc' : (calc.score3sPct >= 90 ? '#f0fdf4' : (calc.score3sPct >= 75 ? '#fffbeb' : '#fee2e2'))}; border:1px solid #cbd5e1; border-radius:8px; padding:10px; text-align:center;">
                        <div style="font-size:0.74em; font-weight:700; color:#475569;">3S ОДИТ (30%)</div>
                        <div style="font-size:1.25em; font-weight:900; color:#1e293b; margin-top:2px;">${no3sAudit ? '0/72 т.' : `${calc.score3sTotalPoints}/72 т.`}</div>
                        <div style="font-size:0.74em; color:#15803d; font-weight:800; margin-top:2px;">+${calc.eur3sTotal.toFixed(2)} € ${no3sAudit ? '(Няма одит)' : `(${calc.score3sPct.toFixed(0)}%)`}</div>
                    </div>
                    <div style="background:${calc.disciplinePoints < 100 ? '#fee2e2' : '#f0fdf4'}; border:1px solid ${calc.disciplinePoints < 100 ? '#fca5a5' : '#bbf7d0'}; border-radius:8px; padding:10px; text-align:center;">
                        <div style="font-size:0.74em; font-weight:700; color:${calc.disciplinePoints < 100 ? '#b91c1c' : '#15803d'};">ДИСЦИПЛИНА (60%)</div>
                        <div style="font-size:1.25em; font-weight:900; color:${calc.disciplinePoints < 100 ? '#dc2626' : '#166534'}; margin-top:2px;">${calc.disciplinePoints}/100 т.</div>
                        <div style="font-size:0.74em; color:#475569; font-weight:700; margin-top:2px;">+${calc.eurDiscipline.toFixed(2)} €</div>
                    </div>
                    <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:10px; text-align:center;">
                        <div style="font-size:0.74em; font-weight:700; color:#475569;">РЪКОВОДИТЕЛ (10%)</div>
                        <div style="font-size:1.25em; font-weight:900; color:#1e293b; margin-top:2px;">${calc.managerScorePct}%</div>
                        <div style="font-size:0.74em; color:#475569; font-weight:700; margin-top:2px;">+${calc.eurManager.toFixed(2)} €</div>
                    </div>
                    <div style="background:#f0fdf4; border:1.5px solid #86efac; border-radius:8px; padding:10px; text-align:center;">
                        <div style="font-size:0.74em; font-weight:800; color:#15803d;">КРАЙНА ПРЕМИЯ</div>
                        <div style="font-size:1.3em; font-weight:900; color:#166534; margin-top:2px;">${calc.finalBonusPayout.toFixed(2)} €</div>
                        <div style="font-size:0.74em; color:${calc.totalRewardsEur > 0 ? '#a16207' : '#64748b'}; font-weight:700; margin-top:2px;">Поощрения: ${calc.totalRewardsEur >= 0 ? '+' : ''}${calc.totalRewardsEur.toFixed(2)} €</div>
                    </div>
                </div>

                <!-- Детайли за Закъснения & Локация -->
                <div style="margin-bottom:12px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f8fafc; padding:8px 12px; font-weight:800; font-size:0.85em; color:#334155; display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px;">
                        <span>⏱️ Закъснения след 08:00 ч. (${unexcusedLates.length} неопр. / ${calc.lateCount} общо)</span>
                        <span style="font-size:0.85em; color:${calc.latePointsDeducted > 0 ? '#dc2626' : '#16a34a'}; font-weight:800;">-${calc.latePointsDeducted} т. Дисциплина</span>
                    </div>
                    <div style="max-height:120px; overflow-y:auto; padding:6px 12px; font-size:0.85em;">
                        ${(calc.lates || []).length > 0 ? `
                            <ul style="margin:0; padding-left:18px;">
                                ${calc.lates.map(l => `<li><b>${esc(l.dateStr)}</b> в <b>${esc(l.timeStr)} ч.</b> (+${l.minutesLate} мин.)${l.isExcused ? ` <span style="color:#16a34a; font-weight:700;">(Оправдано: ${esc(l.excuseNote)})</span>` : ''}</li>`).join('')}
                            </ul>
                        ` : '<div style="color:#16a34a; font-weight:bold;">🟢 Няма регистрирани закъснения след 08:00 ч.!</div>'}
                        ${unexcusedLoc.length > 0 ? `<div style="margin-top:6px; color:#b91c1c; font-weight:700;">📍 Чекирания извън обекта / без GPS: ${unexcusedLoc.length} сл. (-${calc.locationPointsDeducted} т.)</div>` : ''}
                        ${unexcusedMissing.length > 0 ? `<div style="margin-top:4px; color:#b45309; font-weight:700;">📝 Непопълнен дневен отчет: ${unexcusedMissing.length} проп. (-${calc.missingPointsDeducted} т.)</div>` : ''}
                        ${faultScraps.length > 0 || (calc.manualScrapEvents || []).length > 0 ? `<div style="margin-top:4px; color:#dc2626; font-weight:700;">🗑️ Брак по вина на оператора: ${calc.operatorScrapCount} сл. (-${calc.scrapPointsDeducted} т.)</div>` : ''}
                    </div>
                </div>

                <!-- Детайли за 3S одитите -->
                <div style="border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f8fafc; padding:8px 12px; font-weight:800; font-size:0.85em; color:#334155; display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px;">
                        <span>🧹 3S Оценяване (Инд. ${calc.score3sIndPoints}/60 т. + Обща зона ${calc.score3sAreaPoints}/12 т.)</span>
                        <span style="font-size:0.85em; color:#4338ca; font-weight:800;">${calc.score3sTotalPoints}/72 т. (${calc.score3sPct.toFixed(0)}%)</span>
                    </div>
                    <div style="max-height:120px; overflow-y:auto; padding:6px 12px; font-size:0.85em;">
                        ${(calc.workerIndAudits || []).length > 0 ? `
                            <ul style="margin:0; padding-left:18px;">
                                ${calc.workerIndAudits.map(a => `<li><b>${esc(a.audit_date || a.created_at?.split('T')[0])}</b>: <b>${a.percentage}%</b> (Проверяващ: ${esc(a.auditor_name || '--')})${a.isExcused ? ' <span style="color:#16a34a;">(Оправдан)</span>' : ''}${a.notes ? ` - <i>${esc(a.notes)}</i>` : ''}</li>`).join('')}
                            </ul>
                        ` : '<div style="color:#64748b; font-weight:700;">Няма проведен индивидуален 3S одит за текущия месец.</div>'}
                    </div>
                </div>
            </div>
        `;

        list.innerHTML = html;
    } catch (err) {
        console.error("loadWorkerBonuses error:", err);
        list.innerHTML = `<div style="color:#ef4444; padding:15px;">Грешка при зареждане на бонусите: ${personnelEsc(err.message)}</div>`;
    }
}

async function loadWorkerAttendance() {
    const tbody = document.getElementById('workerAttList'); tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;">Зареждане...</td></tr>';
    try {
        const safeEmailLikeAtt = String(currentFolderEmail || '').trim().replace(/[\\%_]/g, '\\$&');
        const { data, error } = await client.from('chekiraniya').select('*').ilike('Имейл', safeEmailLikeAtt).order('Време', { ascending: false }).limit(100); if (error) throw error;
        if (!data || data.length === 0) { tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#94a3b8;">Няма записи.</td></tr>'; return; }
        let html = '';
        data.forEach(item => {
            const normTs = item['Време'] ? normalizePersonnelUtcTs(item['Време']) : '';
            const parsedDate = normTs ? new Date(normTs) : null;
            let isLate = false;
            if (item['Действие'] === 'Влизане' && parsedDate && !isNaN(parsedDate.getTime())) {
                if (parsedDate.getHours() > 8 || (parsedDate.getHours() === 8 && parsedDate.getMinutes() > 0)) isLate = true;
            }
            const noteText = String(item['Бележка'] || '');
            const rawLoc = String(item['Локация'] || '');
            const locText = rawLoc.toLowerCase();
            const hasLocOrGpsIssue = noteText.includes('ИЗВЪН ОБЕКТА') || noteText.includes('ЛИПСВА') || noteText.includes('GPS') || noteText.includes('ОБХВАТ') || noteText.includes('НЕПРАВИЛНО') || locText.includes('отказан') || locText.includes('обхват') || locText.includes('таймаут');
            let rowStyle = '';
            if (isLate || hasLocOrGpsIssue) rowStyle = 'background-color: #fef2f2; border-left: 4px solid #ef4444';
            else if (item['Действие'] === 'Авто излизане') rowStyle = 'background-color: #fffbeb; border-left: 4px solid #f59e0b';
            const timeStr = (parsedDate && !isNaN(parsedDate.getTime())) ? parsedDate.toLocaleString('bg-BG') : personnelEsc(item['Време'] || '');
            let actionHtml = personnelEsc(item['Действие'] || '');
            if (item['Действие'] === 'Влизане') actionHtml = `<span style="color:#15803d; font-weight:800;">🟢 Влизане</span>`;
            else if (item['Действие'] === 'Излизане') actionHtml = `<span style="color:#b91c1c; font-weight:800;">🔴 Излизане</span>`;
            else if (item['Действие'] === 'Авто излизане') actionHtml = `<span style="color:#b45309; font-weight:800;">🕒 Авто излизане</span>`;
            const safeNote = personnelEsc(noteText);
            const noteHtml = (hasLocOrGpsIssue && safeNote) ? `<b style="color:#dc2626;">${safeNote}</b>` : safeNote;
            let locHtml = personnelEsc(rawLoc);
            if (rawLoc.includes(',')) {
                const m = rawLoc.match(/([+-]?[0-9]+\.[0-9]+)\s*,\s*([+-]?[0-9]+\.[0-9]+)/);
                if (m) {
                    const coords = encodeURIComponent(`${m[1]},${m[2]}`);
                    locHtml = `<a href="https://www.google.com/maps?q=${coords}" target="_blank" style="color:#2563eb; font-weight:bold; text-decoration:none;">📍 Карта</a>`;
                }
            }
            html += `<tr style="${rowStyle}"><td><b>${timeStr}</b></td><td>${actionHtml}</td><td>${locHtml}</td><td>${noteHtml}</td></tr>`;
        });
        tbody.innerHTML = html;
    } catch (err) { tbody.innerHTML = `<tr><td colspan="4" style="color:red;">Грешка: ${personnelEsc(err.message)}</td></tr>`; }
}

async function loadWorkerWork() {
    const tbody = document.getElementById('workerWorkList'); tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">Зареждане...</td></tr>';
    try {
        const safeEmailLikeWork = String(currentFolderEmail || '').trim().replace(/[\\%_]/g, '\\$&');
        const { data: pData } = await client.from('personal').select('Име').ilike('Имейл', safeEmailLikeWork).limit(1);
        let operatorName = (pData && pData.length > 0) ? pData[0]['Име'] : null;

        let query = client.from('otcheti').select('*')
            .in('Статус', ['Отчетено', 'Брак'])
            .neq('Количество', 0);
        const cleanOpName = operatorName ? String(operatorName).trim() : '';
        const cleanEmail = String(currentFolderEmail || '').trim();
        const escapeLike = (v) => String(v || '').replace(/[\\%_]/g, '\\$&');
        if (cleanOpName && cleanEmail) {
            const safeOp = escapeLike(cleanOpName).replace(/"/g, '\\"');
            const safeEm = escapeLike(cleanEmail).replace(/"/g, '\\"');
            query = query.or(`"Оператор".ilike."${safeOp}","Оператор".ilike."${safeEm}"`);
        } else if (cleanOpName) {
            query = query.ilike('Оператор', escapeLike(cleanOpName));
        } else {
            query = query.ilike('Оператор', escapeLike(cleanEmail));
        }

        const { data, error } = await query.order('Дата', { ascending: false }).limit(50); if (error) throw error;
        const rows = (data || []).filter(r => (parseFloat(r['Количество']) || 0) !== 0);
        if (rows.length === 0) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#94a3b8;">Няма отчетена работа.</td></tr>';
        else { let html = ''; rows.forEach(r => { let d = new Date(normalizePersonnelUtcTs(r['Дата'])).toLocaleDateString('bg-BG'); let statusColor = r['Статус'] === 'Брак' ? 'color:#dc2626; font-weight:800;' : 'color:#16a34a; font-weight:800;'; html += `<tr><td>${personnelEsc(d)}</td><td style="font-weight:800;">${personnelEsc(r['ID Детайл'])}</td><td>${personnelEsc(r['Операция'])}</td><td style="font-weight:800;">${personnelEsc(r['Количество'])}</td><td style="${statusColor}">${personnelEsc(r['Статус'])}</td></tr>`; }); tbody.innerHTML = html; }
    } catch (err) { tbody.innerHTML = `<tr><td colspan="5" style="color:red;">Грешка: ${personnelEsc(err.message)}</td></tr>`; }
}

async function filterWorkerDocs(categoryFilter, btnElement) {
    if (categoryFilter === 'salary') {
        if (typeof window.canViewFinance === 'function' && !window.canViewFinance()) {
            if (typeof Swal !== 'undefined') Swal.fire('🔒 Ограничен достъп', 'Вашият акаунт няма права за преглед на фишове за заплата.', 'warning');
            return;
        }
        const ok = (typeof window.promptUnlockFinancePin === 'function')
            ? await window.promptUnlockFinancePin('Преглед на „Фишове за заплата“ в досието', true)
            : false;
        if (!ok) return;
        isDossierSalaryDocsUnlocked = true;
        try {
            await ensureSalaryDocSignedUrls();
        } catch (err) {
            console.error('ensureSalaryDocSignedUrls error:', err);
            if (typeof Swal !== 'undefined') {
                Swal.fire('Грешка', 'Неуспешно зареждане на линковете за фишовете: ' + (err.message || err), 'error');
            }
            return;
        }
    } else {
        isDossierSalaryDocsUnlocked = false;
    }

    currentDocFilter = categoryFilter;
    if (btnElement) {
        document.querySelectorAll('#docCategoryFilters .doc-filter-btn').forEach(b => b.classList.remove('active'));
        btnElement.classList.add('active');
    }
    renderWorkerDocsList();
}

window.lockDossierSalaryDocs = function () {
    isDossierSalaryDocsUnlocked = false;
    if (Array.isArray(currentWorkerDocs)) {
        currentWorkerDocs.forEach(f => {
            f.signedUrl = '';
            f.downloadUrl = '';
        });
    }
    if (currentDocFilter === 'salary') {
        currentDocFilter = 'ALL';
    }
    renderWorkerDocsList();
};

async function signWorkerDocEntries(docs) {
    if (!currentFolderEmail || !Array.isArray(docs) || docs.length === 0) return;
    await Promise.all(docs.map(async (f) => {
        const path = `${currentFolderEmail}/${f.name}`;
        const parsed = parseWorkerDocName(f.name);
        const [viewRes, downRes] = await Promise.all([
            dosietaClient.storage.from('dosieta').createSignedUrl(path, 300),
            dosietaClient.storage.from('dosieta').createSignedUrl(path, 300, { download: parsed.cleanName })
        ]);
        if (viewRes.error) throw viewRes.error;
        f.signedUrl = viewRes.data?.signedUrl || '';
        f.downloadUrl = downRes.data?.signedUrl || f.signedUrl;
    }));
}

async function ensureSalaryDocSignedUrls() {
    if (!Array.isArray(currentWorkerDocs) || currentWorkerDocs.length === 0) return;
    const missingSalaryDocs = currentWorkerDocs.filter(f => parseWorkerDocName(f.name).categoryKey === 'salary' && !f.signedUrl);
    await signWorkerDocEntries(missingSalaryDocs);
}

async function loadWorkerDocs() {
    const listDiv = document.getElementById('workerDocsList');
    const countBadge = document.getElementById('workerDocsCount');
    if (!listDiv) return;
    listDiv.innerHTML = '<div style="text-align:center; padding:25px; color:#64748b;"><span style="font-size:1.4em;">⏳</span> Зареждане на документи от досието...</div>';

    try {
        let allFiles = [];
        let storageOffset = 0;
        const STORAGE_PAGE_SIZE = 100;
        while (true) {
            const { data, error } = await dosietaClient.storage.from('dosieta').list(currentFolderEmail, {
                limit: STORAGE_PAGE_SIZE,
                offset: storageOffset
            });
            if (error) throw error;
            if (!data || data.length === 0) break;
            allFiles = allFiles.concat(data);
            if (data.length < STORAGE_PAGE_SIZE) break;
            storageOffset += STORAGE_PAGE_SIZE;
        }

        currentWorkerDocs = allFiles.filter(f => f.name && f.name !== '.emptyFolderPlaceholder');
        // Sort newest first
        currentWorkerDocs.sort((a, b) => new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0));

        const docsToSign = isDossierSalaryDocsUnlocked
            ? currentWorkerDocs
            : currentWorkerDocs.filter(f => parseWorkerDocName(f.name).categoryKey !== 'salary');
        await signWorkerDocEntries(docsToSign);

        if (countBadge) {
            const visibleCount = isDossierSalaryDocsUnlocked
                ? currentWorkerDocs.length
                : currentWorkerDocs.filter(f => parseWorkerDocName(f.name).categoryKey !== 'salary').length;
            countBadge.innerText = visibleCount;
        }
        renderWorkerDocsList();
    } catch (err) {
        console.error('loadWorkerDocs error:', err);
        listDiv.innerHTML = `
            <div style="background:#fef2f2; border:1px solid #fecaca; color:#b91c1c; padding:15px; border-radius:8px; text-align:center;">
                ⚠️ <b>Грешка при зареждане на документи:</b> ${personnelEsc(err.message || err)}
                <div style="margin-top:8px;">
                    <button class="btn-secondary" onclick="loadWorkerDocs()" style="font-size:0.85em; padding:4px 12px; cursor:pointer;">Опитай пак</button>
                </div>
            </div>
        `;
    }
}

window.openFreshAdminDoc = async function (btnEl, isDownload) {
    const rawName = decodeURIComponent(btnEl?.dataset?.rawName || '');
    if (!rawName || !currentFolderEmail) return false;
    const parsed = parseWorkerDocName(rawName);
    if (parsed.categoryKey === 'salary' && !isDossierSalaryDocsUnlocked) {
        if (typeof Swal !== 'undefined') Swal.fire('🔒 Заключено', 'Фишовете за заплата са заключени. Въведете финансовата парола.', 'warning');
        return false;
    }
    const origHtml = btnEl.innerHTML;
    btnEl.style.pointerEvents = 'none';
    btnEl.innerHTML = '⏳...';
    try {
        const path = `${currentFolderEmail}/${rawName}`;
        const opts = isDownload ? { download: parsed.cleanName } : undefined;
        const { data, error } = await dosietaClient.storage.from('dosieta').createSignedUrl(path, 300, opts);
        if (error || !data?.signedUrl) throw (error || new Error('Неуспешно генериране на временен линк.'));
        window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
        console.error('openFreshAdminDoc error:', err);
        if (typeof Swal !== 'undefined') Swal.fire('Грешка', 'Неуспешно отваряне на файла: ' + (err.message || err), 'error');
    } finally {
        btnEl.style.pointerEvents = '';
        btnEl.innerHTML = origHtml;
    }
    return false;
};

function renderWorkerDocsList() {
    const listDiv = document.getElementById('workerDocsList');
    const countBadge = document.getElementById('workerDocsCount');
    if (!listDiv) return;

    const salaryDocsCount = currentWorkerDocs.filter(f => parseWorkerDocName(f.name).categoryKey === 'salary').length;
    if (countBadge) {
        countBadge.innerText = isDossierSalaryDocsUnlocked
            ? currentWorkerDocs.length
            : (currentWorkerDocs.length - salaryDocsCount);
    }

    if (currentDocFilter === 'salary' && !isDossierSalaryDocsUnlocked) {
        listDiv.innerHTML = `
            <div style="text-align:center; padding:28px 20px; color:#475569; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px; margin-top:5px;">
                <div style="font-size:2em; margin-bottom:6px;">🔒</div>
                <div style="font-weight:800; color:#1e293b; font-size:0.95em;">Фишовете за заплата са защитени с финансовата парола</div>
                <div style="font-size:0.82em; color:#64748b; margin-top:4px;">Натиснете бутон „💶 Фишове“ и въведете финансовата парола.</div>
            </div>
        `;
        return;
    }

    let filtered = currentWorkerDocs;
    if (currentDocFilter === 'ALL') {
        filtered = isDossierSalaryDocsUnlocked
            ? currentWorkerDocs
            : currentWorkerDocs.filter(f => parseWorkerDocName(f.name).categoryKey !== 'salary');
    } else {
        filtered = currentWorkerDocs.filter(f => {
            const parsed = parseWorkerDocName(f.name);
            return parsed.categoryKey === currentDocFilter;
        });
    }

    const lockedNoticeHtml = (!isDossierSalaryDocsUnlocked && currentDocFilter === 'ALL' && salaryDocsCount > 0)
        ? `<div style="background:#f5f3ff; border:1px solid #ddd6fe; color:#5b21b6; border-radius:8px; padding:8px 12px; font-size:0.84em; font-weight:700; margin-bottom:10px; display:flex; align-items:center; gap:6px;">🔒 Има скрити фишове за заплата (${salaryDocsCount} бр.) — отворете филтър <b>„💶 Фишове“</b> с финансовата парола.</div>`
        : '';

    if (!filtered || filtered.length === 0) {
        listDiv.innerHTML = lockedNoticeHtml + `
            <div style="text-align:center; padding:32px 20px; color:#94a3b8; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px; margin-top:5px;">
                <div style="font-size:2.2em; margin-bottom:8px;">📂</div>
                <div style="font-weight:700; color:#475569; font-size:0.95em;">Няма качени документи в тази категория</div>
                <div style="font-size:0.82em; color:#94a3b8; margin-top:4px;">Изберете категория и файл по-горе, за да добавите документ или фиш в досието на служителя.</div>
            </div>
        `;
        return;
    }

    let html = lockedNoticeHtml + '<div class="worker-docs-grid">';
    filtered.forEach(file => {
        const parsed = parseWorkerDocName(file.name);
        const fileExtIcon = getFileExtensionIcon(parsed.cleanName);
        const cat = parsed.catInfo;
        const sizeStr = file.metadata && file.metadata.size ? formatFileSize(file.metadata.size) : '';
        const dateStr = file.created_at ? new Date(file.created_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

        const viewUrl = file.signedUrl || '#';
        const downloadUrl = file.downloadUrl || viewUrl;
        const safeCleanName = personnelEsc(parsed.cleanName);

        html += `
            <div class="worker-doc-row">
                <div class="worker-doc-left">
                    <span class="file-ext-icon">${fileExtIcon}</span>
                    <div class="worker-doc-meta">
                        <div class="worker-doc-title-row">
                            <span class="worker-doc-badge" style="background:${cat.badgeBg}; color:${cat.badgeColor}; border:1px solid ${cat.badgeBorder};">
                                ${cat.icon} ${cat.label}
                            </span>
                            <a href="#" data-raw-name="${personnelEsc(encodeURIComponent(file.name))}" onclick="return openFreshAdminDoc(this, false)" class="worker-doc-name" title="Отвори ${safeCleanName}">
                                ${safeCleanName}
                            </a>
                        </div>
                        <div class="worker-doc-sub">
                            ${dateStr ? `<span>🕒 ${dateStr}</span>` : ''}
                            ${sizeStr ? `<span>💾 ${sizeStr}</span>` : ''}
                        </div>
                    </div>
                </div>
                <div class="worker-doc-actions">
                    <button type="button" data-raw-name="${personnelEsc(encodeURIComponent(file.name))}" onclick="openFreshAdminDoc(this, false)" class="doc-btn doc-btn-view" title="Преглед на документа" style="border:none; cursor:pointer;">
                        👁️ Отвори
                    </button>
                    <button type="button" data-raw-name="${personnelEsc(encodeURIComponent(file.name))}" onclick="openFreshAdminDoc(this, true)" class="doc-btn doc-btn-download" title="Свали файла" style="border:none; cursor:pointer;">
                        ⬇️ Свали
                    </button>
                    <button type="button" class="doc-btn doc-btn-del" data-raw-name="${personnelEsc(encodeURIComponent(file.name))}" data-clean-name="${personnelEsc(encodeURIComponent(parsed.cleanName))}" onclick="deleteWorkerDoc(this.dataset.rawName, this.dataset.cleanName)" title="Изтрий документа">
                        🗑️
                    </button>
                </div>
            </div>
        `;
    });
    html += '</div>';
    listDiv.innerHTML = html;
}

async function uploadWorkerDoc() {
    if (typeof isViewerMode === 'function' && isViewerMode()) {
        return typeof showViewerReadOnlyAlert === 'function' ? showViewerReadOnlyAlert() : false;
    }
    const fileInput = document.getElementById('docUploadInput');
    const catSelect = document.getElementById('docCategorySelect');
    const file = fileInput ? fileInput.files[0] : null;

    if (!file) {
        Swal.fire({
            icon: 'warning',
            title: 'Няма избран файл',
            text: 'Моля, изберете файл от компютъра за качване в досието.',
            confirmButtonColor: '#4338ca'
        });
        return;
    }

    if (!currentFolderEmail) {
        Swal.fire('Грешка', 'Няма избран служител.', 'error');
        return;
    }

    const ALLOWED_DOC_EXTENSIONS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'rtf', 'odt', 'ods']);
    const MAX_DOC_SIZE_BYTES = 15 * 1024 * 1024;
    const rawExt = String(file.name || '').split('.').pop().toLowerCase();
    if (!rawExt || !ALLOWED_DOC_EXTENSIONS.has(rawExt)) {
        Swal.fire({
            icon: 'warning',
            title: 'Непозволен формат на файл',
            text: 'Разрешени са само: PDF, изображения (PNG/JPG/WEBP), Office документи (DOC/DOCX/XLS/XLSX/CSV/ODT/ODS) и TXT/RTF.',
            confirmButtonColor: '#4338ca'
        });
        return;
    }
    if (file.size > MAX_DOC_SIZE_BYTES) {
        Swal.fire({
            icon: 'warning',
            title: 'Файлът е твърде голям',
            text: 'Максималният допустим размер е 15 MB.',
            confirmButtonColor: '#4338ca'
        });
        return;
    }

    const categoryPrefix = (catSelect && catSelect.value) ? catSelect.value : 'doc';
    // Transliterate Cyrillic and sanitize for S3 compatibility
    const safeBaseName = transliterateBg(file.name).replace(/[^a-zA-Z0-9.\-_]/g, '_');
    const timestamp = Date.now();
    const storedFileName = `${categoryPrefix}__${timestamp}__${safeBaseName}`;

    Swal.fire({
        title: 'Качване на документ...',
        html: `Качване на <b>${personnelEsc(file.name)}</b> в досието на <b>${personnelEsc(currentFolderEmail)}</b>`,
        allowOutsideClick: false,
        didOpen: () => {
            Swal.showLoading();
        }
    });

    try {
        const filePath = `${currentFolderEmail}/${storedFileName}`;
        const { error } = await dosietaClient.storage
            .from('dosieta')
            .upload(filePath, file, {
                cacheControl: '3600',
                upsert: true
            });

        if (error) throw error;

        Swal.fire({
            icon: 'success',
            title: 'Успешно качен!',
            text: 'Документът е добавен в досието на служителя.',
            timer: 1600,
            showConfirmButton: false
        });

        // Reset input
        fileInput.value = '';

        // Reload docs list
        await loadWorkerDocs();
    } catch (err) {
        console.error('uploadWorkerDoc error:', err);
        Swal.fire({
            icon: 'error',
            title: 'Грешка при качване',
            text: err.message || 'Възникна непредвидена грешка при качване на файла.',
            confirmButtonColor: '#4338ca'
        });
    }
}

async function deleteWorkerDoc(encodedName, encodedCleanName) {
    if (typeof isViewerMode === 'function' && isViewerMode()) {
        return typeof showViewerReadOnlyAlert === 'function' ? showViewerReadOnlyAlert() : false;
    }
    const rawName = decodeURIComponent(encodedName);
    const cleanName = encodedCleanName ? decodeURIComponent(encodedCleanName) : rawName;

    const result = await Swal.fire({
        title: 'Изтриване на документ?',
        html: `Сигурни ли сте, че искате да изтриете <b>${personnelEsc(cleanName)}</b> от досието?<br><span style="color:#ef4444; font-size:0.85em;">Това действие е необратимо.</span>`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Да, изтрий',
        cancelButtonText: 'Отказ'
    });

    if (!result.isConfirmed) return;

    Swal.fire({
        title: 'Изтриване...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const { error } = await dosietaClient.storage
            .from('dosieta')
            .remove([`${currentFolderEmail}/${rawName}`]);

        if (error) throw error;

        Swal.fire({
            icon: 'success',
            title: 'Изтрит!',
            timer: 1200,
            showConfirmButton: false
        });

        await loadWorkerDocs();
    } catch (err) {
        console.error('deleteWorkerDoc error:', err);
        Swal.fire('Грешка', err.message || 'Неуспешно изтриване.', 'error');
    }
}

let _isRunningAutoCheckout = false;
async function runInvisibleAutoCheckout() {
    if (_isRunningAutoCheckout) return;
    if (typeof isViewerMode === 'function' && isViewerMode()) return;
    _isRunningAutoCheckout = true;
    try {
        const { data, error } = await (typeof window.fetchAllAdminRows === 'function'
            ? window.fetchAllAdminRows('chekiraniya', '*', q => q.in('Действие', ['Влизане', 'Излизане', 'Авто излизане']), { column: 'Време', ascending: false })
            : client.from('chekiraniya').select('*').in('Действие', ['Влизане', 'Излизане', 'Авто излизане']).order('Време', { ascending: false }).limit(2000));
        if (error) return;
        let userState = {}; let userLastTime = {}; let userEmailRaw = {};
        data.forEach(r => {
            const normEmail = String(r['Имейл'] || '').trim().toLowerCase();
            if (!normEmail) return;
            if (!userState[normEmail]) {
                userState[normEmail] = r['Действие'];
                userLastTime[normEmail] = r['Време'];
                userEmailRaw[normEmail] = String(r['Имейл'] || '').trim();
            }
        });
        let toCheckout = []; let now = new Date();
        for (let normEmail in userState) {
            if (userState[normEmail] === 'Влизане') {
                let loginTime = new Date(normalizePersonnelUtcTs(userLastTime[normEmail]));
                if (loginTime.toDateString() !== now.toDateString() || (now.getHours() >= 17 && loginTime.getHours() < 17)) {
                    let checkoutTime = new Date(loginTime); checkoutTime.setHours(17, 0, 0, 0);
                    if (checkoutTime <= loginTime) {
                        checkoutTime = new Date(loginTime.getTime() + 60000);
                        const endOfLoginDay = new Date(loginTime);
                        endOfLoginDay.setHours(23, 59, 59, 0);
                        if (checkoutTime > endOfLoginDay) checkoutTime = endOfLoginDay;
                    }
                    toCheckout.push({ 'Имейл': userEmailRaw[normEmail] || normEmail, 'Действие': 'Авто излизане', 'Време': checkoutTime.toISOString(), 'Локация': 'Системно', 'Бележка': 'Авто корекция (Липсва излизане)' });
                }
            }
        }
        if (toCheckout.length > 0) {
            const { error: chkInsErr } = await client.from('chekiraniya').insert(toCheckout);
            if (chkInsErr) throw chkInsErr;

            const { data: pData } = await fetchAllPersonnelRows('personal', 'Име, Имейл');
            let emailToName = {};
            if (pData) {
                pData.forEach(p => {
                    const em = String(p['Имейл'] || '').toLowerCase().trim();
                    if (em) emailToName[em] = p['Име'];
                });
            }

            for (let item of toCheckout) {
                let email = String(item['Имейл'] || '').trim();
                let name = emailToName[email.toLowerCase()];
                const cutoffIso = item['Време'];
                const cutoffMs = new Date(cutoffIso).getTime();
                const cleanStaleStartedRows = async (operatorFilter) => {
                    const safeVal = String(operatorFilter).replace(/[\\%_]/g, '\\$&');
                    const { data: openRows } = await client
                        .from('otcheti')
                        .select('id, "Време Старт", "Дата"')
                        .ilike('Оператор', safeVal)
                        .eq('Статус', 'Започната');
                    if (!Array.isArray(openRows) || openRows.length === 0) return;
                    const staleIds = openRows
                        .filter(r => {
                            const rawTs = r['Време Старт'] || r['Дата'];
                            if (!rawTs) return false;
                            const ms = new Date(normalizePersonnelUtcTs(rawTs)).getTime();
                            return Number.isFinite(ms) && Number.isFinite(cutoffMs) && ms <= cutoffMs;
                        })
                        .map(r => r.id)
                        .filter(id => id !== undefined && id !== null);
                    if (staleIds.length > 0) {
                        const { error: delErr } = await client.from('otcheti').delete().in('id', staleIds);
                        if (!delErr && typeof insertAdminAuditLog === 'function') {
                            await insertAdminAuditLog({
                                table_name: 'otcheti',
                                action_type: 'AUTO_CHECKOUT_CLEANUP',
                                old_data: { operator: operatorFilter, deleted_ids: staleIds, cutoff: cutoffIso },
                                new_data: null
                            });
                        }
                    }
                };
                if (name) await cleanStaleStartedRows(name);
                if (email) await cleanStaleStartedRows(email);
            }

            if (window.invalidateAdminCache) window.invalidateAdminCache('chekiraniya');
            if (typeof currentTab !== 'undefined' && currentTab === 'chekiraniya') {
                loadCurrentTableData();
            }
        }
    } catch (e) { console.error("Auto checkout error", e); }
    finally { _isRunningAutoCheckout = false; }
}
