// terminal-dossier.js - Достъп до лично досие, документи, отчетена работа и чекирания през терминала
// Защитено с индивидуален ПИН/парола за всеки оператор

const termDosietaClient = (window.MesSupabase && typeof window.MesSupabase.createClient === 'function')
    ? window.MesSupabase.createClient({ auth: { persistSession: false, autoRefreshToken: false } })
    : client;

// Координати на цеха (за проверка на разстоянието при чекиране)
const DOSSIER_WORKSHOP_LAT = (window.MesDates && window.MesDates.WORKSHOP_GEO) ? window.MesDates.WORKSHOP_GEO.lat : 41.893865;
const DOSSIER_WORKSHOP_LNG = (window.MesDates && window.MesDates.WORKSHOP_GEO) ? window.MesDates.WORKSHOP_GEO.lng : 23.487354;

const TERM_DOC_CATEGORIES = {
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

let currentTermDocs = [];
let currentTermFilter = 'ALL';
let currentDossierActiveTab = 'docs';
let currentDossierEmail = '';
let currentDossierWorkerName = '';
let currentDossierPin = '';
let currentTermWork = [];
let currentTermAttendance = [];

function parseTermDocName(rawName) {
    let categoryKey = 'doc';
    let cleanName = rawName;

    if (rawName.includes('__')) {
        const parts = rawName.split('__');
        if (parts.length >= 3 && TERM_DOC_CATEGORIES[parts[0]]) {
            categoryKey = parts[0];
            cleanName = parts.slice(2).join('__');
        } else if (parts.length >= 2 && TERM_DOC_CATEGORIES[parts[0]]) {
            categoryKey = parts[0];
            cleanName = parts.slice(1).join('__');
        }
    } else {
        for (const key of Object.keys(TERM_DOC_CATEGORIES)) {
            if (rawName.toLowerCase().includes(key)) {
                categoryKey = key;
                break;
            }
        }
    }

    cleanName = cleanName.replace(/^\d{10,13}[_-]/, '');
    const catInfo = TERM_DOC_CATEGORIES[categoryKey] || TERM_DOC_CATEGORIES['doc'];
    return {
        rawName,
        categoryKey,
        catInfo,
        cleanName
    };
}

function formatTermFileSize(bytes) {
    if (!bytes || isNaN(bytes)) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function getTermFileExtIcon(fileName) {
    const ext = (fileName || '').split('.').pop().toLowerCase();
    if (ext === 'pdf') return '📕';
    if (['doc', 'docx'].includes(ext)) return '📘';
    if (['xls', 'xlsx', 'csv'].includes(ext)) return '📗';
    if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return '🖼️';
    return '📄';
}

function parseOrCalcDistance(item) {
    if (!item) return null;
    const note = String(item['Бележка'] || '');
    const loc = String(item['Локация'] || '').trim();

    // 1. Ако в бележката вече има записано разстояние (напр. 350м или 350 м)
    const match = note.match(/(\d+)\s*м/i);
    if (match) {
        return parseInt(match[1]);
    }

    // 2. Ако има координати, смятаме по Haversine формулата
    if (loc.includes(',')) {
        const parts = loc.split(',').map(s => parseFloat(s.trim()));
        if (!isNaN(parts[0]) && !isNaN(parts[1])) {
            const wLat = (typeof WORKSHOP_LAT !== 'undefined') ? WORKSHOP_LAT : DOSSIER_WORKSHOP_LAT;
            const wLng = (typeof WORKSHOP_LNG !== 'undefined') ? WORKSHOP_LNG : DOSSIER_WORKSHOP_LNG;
            const R = 6371e3;
            const p1 = parts[0] * Math.PI / 180;
            const p2 = wLat * Math.PI / 180;
            const dp = (wLat - parts[0]) * Math.PI / 180;
            const dl = (wLng - parts[1]) * Math.PI / 180;
            const a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            return Math.round(R * c);
        }
    }
    return null;
}

// ========================================================
// Управление на табовете в Досието
// ========================================================
window.switchTermDossierTab = function (tabKey) {
    currentDossierActiveTab = tabKey;

    // Бутони
    document.querySelectorAll('.term-dossier-tab-btn').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.getElementById('tabBtn_' + tabKey);
    if (activeBtn) activeBtn.classList.add('active');

    // Контейнери
    const tabDocs = document.getElementById('termDossierTab_docs');
    const tabSalary = document.getElementById('termDossierTab_salary');
    const tabWork = document.getElementById('termDossierTab_work');
    const tabAttendance = document.getElementById('termDossierTab_attendance');
    const tabProtocols = document.getElementById('termDossierTab_protocols');

    if (tabDocs) tabDocs.style.display = (tabKey === 'docs') ? 'flex' : 'none';
    if (tabSalary) tabSalary.style.display = (tabKey === 'salary') ? 'flex' : 'none';
    if (tabWork) tabWork.style.display = (tabKey === 'work') ? 'flex' : 'none';
    if (tabAttendance) tabAttendance.style.display = (tabKey === 'attendance') ? 'flex' : 'none';
    if (tabProtocols) tabProtocols.style.display = (tabKey === 'protocols') ? 'flex' : 'none';

    if (tabKey === 'docs') {
        loadTermDocs(currentDossierEmail);
    } else if (tabKey === 'salary') {
        loadTermSalary(currentDossierEmail);
    } else if (tabKey === 'work') {
        loadTermWork(currentDossierEmail, currentDossierWorkerName);
    } else if (tabKey === 'attendance') {
        loadTermAttendance(currentDossierEmail);
    } else if (tabKey === 'protocols') {
        if (typeof loadTermEquipmentProtocols === 'function') {
            loadTermEquipmentProtocols(currentDossierEmail);
        }
    }
};

// ========================================================
// Отваряне и валидация с парола
// ========================================================
async function openTerminalDossier(overrideEmail, initialTab = 'docs') {
    const emailRaw = (overrideEmail && overrideEmail.trim()) || currentEmail || localStorage.getItem('mes_email');
    const email = emailRaw ? String(emailRaw).trim().toLowerCase() : '';
    if (!email) {
        Swal.fire({
            icon: 'warning',
            title: 'Няма избран оператор',
            text: 'Моля, първо задайте вашия профил в терминала.',
            confirmButtonColor: '#4338ca'
        });
        return;
    }

    // Изискваме парола / ПИН всеки път при натискане на Досие
    const { value: enteredPassword } = await Swal.fire({
        title: '🔒 Защитен достъп до лично досие',
        html: `<div style="font-size:0.9em; color:#64748b; margin-bottom:12px;">Оператор: <b>${dossierEsc((overrideEmail && overrideEmail.trim()) ? email : (currentOperator || email))}</b></div>Въведете вашата индивидуална парола / ПИН:`,
        input: 'password',
        inputAttributes: {
            autocapitalize: 'off',
            autocorrect: 'off',
            placeholder: 'Въведете парола'
        },
        showCancelButton: true,
        confirmButtonText: 'ВХОД',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#4338ca',
        cancelButtonColor: '#64748b'
    });

    if (!enteredPassword) return;

    Swal.fire({ title: 'Проверка...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    try {
        const cleanEnteredPin = String(enteredPassword || '').trim();
        const { data: authRes, error } = await termDosietaClient.rpc('verify_worker_pin', {
            p_email: email,
            p_pin: cleanEnteredPin
        });

        if (error) {
            const msg = String(error.message || '');
            if (error.code === 'PGRST202' || error.code === '42883' || msg.includes('verify_worker_pin')) {
                throw new Error('Първо изпълнете SQL скрипта setup_worker_pin_and_salary_security.sql в Supabase.');
            }
            throw error;
        }

        if (!authRes || authRes.ok !== true) {
            const code = authRes && authRes.code;
            if (code === 'NO_PIN') {
                Swal.fire({
                    icon: 'info',
                    title: 'Няма зададена парола',
                    text: authRes.error || 'За вашия профил все още не е въведена индивидуална парола в базата. Моля, свържете се с администратор/мениджър.',
                    confirmButtonColor: '#4338ca'
                });
            } else if (code === 'PIN_LOCKED') {
                Swal.fire({
                    icon: 'warning',
                    title: '🔒 Достъпът е блокиран',
                    text: authRes.error || 'Въведени са 3 поредни грешни ПИН кода. Обърнете се към администратор за отключване.',
                    confirmButtonColor: '#d97706'
                });
            } else if (code === 'WRONG_PIN') {
                Swal.fire({
                    icon: 'error',
                    title: 'Грешна парола!',
                    text: authRes.error || 'Въведената парола не съвпада. Опитайте отново.',
                    confirmButtonColor: '#dc2626'
                });
            } else {
                Swal.fire('Грешка', (authRes && authRes.error) || 'Неуспешна проверка на достъпа.', 'error');
            }
            return;
        }

        currentDossierEmail = authRes.email || email;
        currentDossierWorkerName = authRes.name || currentOperator || email;
        currentDossierPin = cleanEnteredPin;

        Swal.close();
    } catch (err) {
        Swal.fire('Грешка при проверка', err.message || 'Опитайте отново по-късно.', 'error');
        return;
    }

    // Отваряме модала и активираме началния таб
    const modal = document.getElementById('termDossierModalBackdrop');
    if (modal) {
        modal.style.display = 'flex';
        const nameSpan = document.getElementById('termDossierWorkerName');
        if (nameSpan) nameSpan.innerText = `${currentDossierWorkerName} (${currentDossierEmail})`;
        const allowedTabs = ['docs', 'salary', 'work', 'attendance', 'protocols'];
        const tabToOpen = allowedTabs.includes(initialTab) ? initialTab : 'docs';
        switchTermDossierTab(tabToOpen);
    }
}

function closeTerminalDossier() {
    currentDossierPin = '';
    const modal = document.getElementById('termDossierModalBackdrop');
    if (modal) modal.style.display = 'none';
}

window.openFreshTermDoc = async function (btnEl, isDownload) {
    const fileName = btnEl?.dataset?.file || '';
    const email = dossierNorm(currentDossierEmail || localStorage.getItem('mes_email') || '');
    if (!fileName || !email || !currentDossierPin) {
        if (typeof Swal !== 'undefined') Swal.fire('Внимание', 'Сесията за досието е заключена. Моля, въведете ПИН отново.', 'warning');
        return false;
    }
    const origText = btnEl.innerHTML;
    btnEl.style.pointerEvents = 'none';
    btnEl.innerHTML = '⏳...';
    try {
        const { data, error } = await termDosietaClient.functions.invoke('dossier-files', {
            body: {
                action: 'worker_sign',
                email,
                pin: currentDossierPin,
                fileName,
                download: !!isDownload
            }
        });
        if (error || !data || data.ok !== true || !data.signedUrl || !/^https?:\/\//i.test(data.signedUrl)) {
            throw new Error((data && data.error) || (error && error.message) || 'Неуспешно генериране на временен линк.');
        }
        window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
        console.error('worker_sign error:', err);
        if (typeof Swal !== 'undefined') Swal.fire('Грешка', err.message || 'Неуспешно отваряне на файла.', 'error');
    } finally {
        btnEl.style.pointerEvents = '';
        btnEl.innerHTML = origText;
    }
    return false;
};

// ========================================================
// ТАБ 1: ДОКУМЕНТИ И ФИШОВЕ
// ========================================================
async function listAllTermDossierFiles(folderPath) {
    try {
        const { data, error } = await termDosietaClient.functions.invoke('dossier-files', {
            body: {
                action: 'worker_list',
                email: folderPath,
                pin: currentDossierPin
            }
        });
        if (error) return { data: [], error };
        if (!data || data.ok !== true) {
            return { data: [], error: new Error((data && data.error) || 'Грешка при зареждане на файловете от досието.') };
        }
        return { data: Array.isArray(data.files) ? data.files : [], error: null };
    } catch (err) {
        return { data: [], error: err };
    }
}

async function fetchTermDossierDocNotifKeys(folderPath) {
    try {
        const { data, error } = await termDosietaClient.functions.invoke('dossier-files', {
            body: {
                action: 'notif_keys',
                email: folderPath
            }
        });
        if (error || !data || data.ok !== true) {
            return { data: [], error: error || new Error((data && data.error) || 'Notif error') };
        }
        return { data: Array.isArray(data.keys) ? data.keys : [], error: null };
    } catch (err) {
        return { data: [], error: err };
    }
}

async function loadTermDocs(email) {
    const listDiv = document.getElementById('termDocsList');
    if (!listDiv) return;
    listDiv.innerHTML = '<div style="text-align:center; padding:30px; color:#64748b;"><span style="font-size:1.4em;">⏳</span> Зареждане на вашите фишове и документи...</div>';

    try {
        const folderEmail = dossierNorm(email);
        const { data, error } = await listAllTermDossierFiles(folderEmail);
        if (error) throw error;

        currentTermDocs = (data || []).filter(f => f.name && f.name !== '.emptyFolderPlaceholder');
        currentTermDocs.sort((a, b) => new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0));

        if (typeof markDossierTabSeen === 'function') {
            markDossierTabSeen(folderEmail, 'docs', currentTermDocs.map(f => f.notifKey || ('doc:' + f.name)));
        }

        renderTermDocsList(folderEmail);
    } catch (err) {
        console.error('loadTermDocs error:', err);
        listDiv.innerHTML = `<div style="color:#b91c1c; text-align:center; padding:20px; background:#fef2f2; border-radius:8px;">⚠️ Грешка при зареждане: ${dossierEsc(err.message || err)}</div>`;
    }
}

function filterTermDocs(filterKey, btnEl) {
    currentTermFilter = filterKey;
    if (btnEl) {
        document.querySelectorAll('#termDocFilters .doc-filter-btn').forEach(b => b.classList.remove('active'));
        btnEl.classList.add('active');
    }
    const email = currentDossierEmail || currentEmail || localStorage.getItem('mes_email');
    renderTermDocsList(email);
}

function renderTermDocsList(email) {
    const listDiv = document.getElementById('termDocsList');
    if (!listDiv) return;

    let filtered = currentTermDocs;
    if (currentTermFilter !== 'ALL') {
        filtered = currentTermDocs.filter(f => {
            const parsed = parseTermDocName(f.name);
            return parsed.categoryKey === currentTermFilter;
        });
    }

    if (!filtered || filtered.length === 0) {
        listDiv.innerHTML = `
            <div style="text-align:center; padding:35px 20px; color:#94a3b8; background:white; border:1px dashed #cbd5e1; border-radius:12px;">
                <div style="font-size:2.2em; margin-bottom:8px;">📂</div>
                <div style="font-weight:700; color:#475569; font-size:0.95em;">Няма налични документи в тази категория</div>
                <div style="font-size:0.8em; color:#94a3b8; margin-top:4px;">Когато администратор качи фиш или договор в досието ви, той ще се появи тук.</div>
            </div>
        `;
        return;
    }

    const folderEmail = dossierNorm(email);
    let html = '<div style="display:flex; flex-direction:column; gap:8px;">';
    filtered.forEach(file => {
        const parsed = parseTermDocName(file.name);
        const icon = getTermFileExtIcon(parsed.cleanName);
        const cat = parsed.catInfo;
        const sizeStr = file.metadata && file.metadata.size ? formatTermFileSize(file.metadata.size) : '';
        const dateStr = file.created_at ? new Date(file.created_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
        const viewUrl = file.signedUrl || '#';
        const downloadUrl = file.downloadUrl || viewUrl;
        const safeCleanName = dossierEsc(parsed.cleanName);

        html += `
            <div style="background:white; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; display:flex; justify-content:space-between; align-items:center; box-shadow:0 1px 3px rgba(0,0,0,0.03);">
                <div style="display:flex; align-items:center; gap:10px; min-width:0; flex:1;">
                    <span style="font-size:1.6em; line-height:1;">${icon}</span>
                    <div style="min-width:0;">
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                            <span style="font-size:0.7em; font-weight:800; padding:2px 7px; border-radius:5px; background:${cat.badgeBg}; color:${cat.badgeColor}; border:1px solid ${cat.badgeBorder}; text-transform:uppercase;">
                                ${cat.icon} ${cat.label}
                            </span>
                            <div style="font-weight:700; color:#1e293b; font-size:0.9em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:240px;" title="${safeCleanName}">
                                ${safeCleanName}
                            </div>
                        </div>
                        <div style="font-size:0.75em; color:#94a3b8; margin-top:3px; display:flex; gap:10px;">
                            ${dateStr ? `<span>🕒 ${dossierEsc(dateStr)}</span>` : ''}
                            ${sizeStr ? `<span>💾 ${dossierEsc(sizeStr)}</span>` : ''}
                        </div>
                    </div>
                </div>
                <div style="display:flex; gap:6px; flex-shrink:0; margin-left:8px;">
                    <button type="button" data-file="${dossierEsc(file.name)}" onclick="openFreshTermDoc(this, false)" style="display:inline-flex; align-items:center; gap:3px; padding:6px 10px; border-radius:6px; background:#e0e7ff; color:#4338ca; border:none; cursor:pointer; font-size:0.8em; font-weight:800;">
                        👁️ Отвори
                    </button>
                    <button type="button" data-file="${dossierEsc(file.name)}" onclick="openFreshTermDoc(this, true)" style="display:inline-flex; align-items:center; gap:3px; padding:6px 10px; border-radius:6px; background:#f1f5f9; color:#475569; border:none; cursor:pointer; font-size:0.8em; font-weight:800;">
                        ⬇️ Свали
                    </button>
                </div>
            </div>
        `;
    });
    html += '</div>';
    listDiv.innerHTML = html;
}

// ========================================================
// ТАБ 2: СВЪРШЕНА РАБОТА (ОТЧЕТИ)
// ========================================================
async function loadTermWork(email, workerName) {
    const listDiv = document.getElementById('termWorkList');
    const badge = document.getElementById('termWorkTotalBadge');
    if (!listDiv) return;

    listDiv.innerHTML = '<div style="text-align:center; padding:30px; color:#64748b;"><span style="font-size:1.4em;">⏳</span> Зареждане на отчетената продукция...</div>';

    try {
        let query = client.from('otcheti').select('*')
            .in('Статус', ['Отчетено', 'Брак'])
            .neq('Количество', 0);
        if (workerName && workerName.trim()) {
            query = query.ilike('Оператор', escapeDossierIlike(workerName.trim()));
        } else if (email && email.trim()) {
            query = query.ilike('Оператор', escapeDossierIlike(email.trim()));
        }

        const { data, error } = await query.order('Дата', { ascending: false }).limit(60);
        if (error) throw error;

        currentTermWork = (data || []).filter(r => (parseFloat(r['Количество']) || 0) !== 0);
        renderTermWorkList();
    } catch (err) {
        console.error('loadTermWork error:', err);
        listDiv.innerHTML = `<div style="color:#b91c1c; text-align:center; padding:20px; background:#fef2f2; border-radius:8px;">⚠️ Грешка при зареждане: ${dossierEsc(err.message || err)}</div>`;
    }
}

function renderTermWorkList() {
    const listDiv = document.getElementById('termWorkList');
    const badge = document.getElementById('termWorkTotalBadge');
    if (!listDiv) return;

    if (!currentTermWork || currentTermWork.length === 0) {
        if (badge) badge.innerText = '0 бр. общо';
        listDiv.innerHTML = `
            <div style="text-align:center; padding:35px 20px; color:#94a3b8; background:white; border:1px dashed #cbd5e1; border-radius:12px;">
                <div style="font-size:2.2em; margin-bottom:8px;">🛠️</div>
                <div style="font-weight:700; color:#475569; font-size:0.95em;">Няма намерени отчети за вашия профил</div>
                <div style="font-size:0.8em; color:#94a3b8; margin-top:4px;">Когато отчитате изпълнени бройки на терминала, те ще се визуализират тук.</div>
            </div>
        `;
        return;
    }

    const totalQty = currentTermWork.reduce((sum, r) => sum + (parseFloat(r['Количество']) || 0), 0);
    if (badge) badge.innerText = `${totalQty} бр. общо (${currentTermWork.length} отчета)`;

    let html = '<div style="display:flex; flex-direction:column; gap:8px;">';
    currentTermWork.forEach(r => {
        const parsedDate = r['Дата'] ? ((typeof window.parseSafeUtcDate === 'function') ? window.parseSafeUtcDate(r['Дата']) : new Date(r['Дата'])) : null;
        const dateStr = parsedDate ? parsedDate.toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
        const qty = parseFloat(r['Количество']) || 0;
        const status = String(r['Статус'] || 'Отчетено');

        let statusBadge = '';
        if (status === 'Брак') {
            statusBadge = `<span style="background:#fee2e2; color:#b91c1c; border:1px solid #fecaca; padding:2px 8px; border-radius:6px; font-size:0.75em; font-weight:800;">🔴 Брак</span>`;
        } else if (status === 'Авто-приключена' || status === 'Авто приключена') {
            statusBadge = `<span style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; padding:2px 8px; border-radius:6px; font-size:0.75em; font-weight:800;">🕒 Авто</span>`;
        } else {
            statusBadge = `<span style="background:#dcfce7; color:#15803d; border:1px solid #bbf7d0; padding:2px 8px; border-radius:6px; font-size:0.75em; font-weight:800;">🟢 Отчетено</span>`;
        }

        html += `
            <div style="background:white; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; display:flex; justify-content:space-between; align-items:center; box-shadow:0 1px 3px rgba(0,0,0,0.02);">
                <div style="min-width:0; flex:1;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-weight:900; color:#0f172a; font-size:0.95em;">${dossierEsc(r['ID Детайл'])}</span>
                        ${statusBadge}
                    </div>
                    <div style="font-size:0.82em; color:#475569; margin-top:3px;">
                        Операция: <b>${dossierEsc(r['Операция'] || '–')}</b>
                    </div>
                    <div style="font-size:0.75em; color:#94a3b8; margin-top:3px;">
                        🕒 ${dossierEsc(dateStr)}
                    </div>
                </div>
                <div style="text-align:right; flex-shrink:0; margin-left:12px;">
                    <span style="background:#f0fdf4; border:1.5px solid #86efac; color:#166534; font-weight:900; font-size:1.05em; padding:4px 10px; border-radius:8px; display:inline-block;">
                        ${qty > 0 ? '+' + qty : qty} бр.
                    </span>
                </div>
            </div>
        `;
    });
    html += '</div>';
    listDiv.innerHTML = html;
}

// ========================================================
// ТАБ 3: ЧЕКИРАНИЯ (БЕЗ КЛИКАЕМА КАРТА, САМО МЕТРИ)
// ========================================================
async function loadTermAttendance(email) {
    const listDiv = document.getElementById('termAttendanceList');
    if (!listDiv) return;

    listDiv.innerHTML = '<div style="text-align:center; padding:30px; color:#64748b;"><span style="font-size:1.4em;">⏳</span> Зареждане на вашите чекирания...</div>';

    try {
        const { data, error } = await client
            .from('chekiraniya')
            .select('*')
            .ilike('Имейл', escapeDossierIlike(String(email || '').trim()))
            .in('Действие', ['Влизане', 'Излизане', 'Авто излизане'])
            .order('Време', { ascending: false })
            .limit(50);

        if (error) throw error;

        currentTermAttendance = data || [];
        renderTermAttendanceList();
    } catch (err) {
        console.error('loadTermAttendance error:', err);
        listDiv.innerHTML = `<div style="color:#b91c1c; text-align:center; padding:20px; background:#fef2f2; border-radius:8px;">⚠️ Грешка при зареждане: ${dossierEsc(err.message || err)}</div>`;
    }
}

function classifyDossierCheckinLocationAnomaly(item) {
    if (!item) return null;
    const loc = String(item['Локация'] || '').trim();
    const note = String(item['Бележка'] || '').trim();
    const locLower = loc.toLowerCase();
    const noteUpper = note.toUpperCase();

    if (note.includes('В обекта')) return null;

    if (noteUpper.includes('ИЗВЪН ОБЕКТА')) {
        const dist = parseOrCalcDistance(item);
        return { type: 'outside', dist, label: dist ? `⚠️ Извън обекта (${dist} м)` : '⚠️ Извън обекта (над 200 м)' };
    }

    const dist = parseOrCalcDistance(item);
    if (loc.includes(',') && dist !== null) {
        if (dist > 260) {
            return { type: 'outside', dist, label: `⚠️ Извън обекта (${dist} м)` };
        }
        return null;
    }

    if (
        !loc ||
        locLower.includes('отказан') ||
        locLower.includes('обхват') ||
        locLower.includes('таймаут') ||
        locLower.includes('грешка') ||
        locLower.includes('не се поддържа') ||
        noteUpper.includes('ЛИПСВА') ||
        noteUpper.includes('GPS') ||
        noteUpper.includes('ОБХВАТ') ||
        noteUpper.includes('ГРЕШКА ЛОКАЦИЯ') ||
        noteUpper.includes('НЕПРАВИЛНО ЧЕКИРАНЕ')
    ) {
        return { type: 'no_gps', dist: null, label: '⚠️ Без GPS' };
    }

    return null;
}

function renderTermAttendanceList() {
    const listDiv = document.getElementById('termAttendanceList');
    if (!listDiv) return;

    const allowedActions = ['Влизане', 'Излизане', 'Авто излизане'];
    const attendanceItems = (currentTermAttendance || []).filter(item =>
        allowedActions.includes(String(item && item['Действие'] ? item['Действие'] : '').trim())
    );

    if (attendanceItems.length === 0) {
        listDiv.innerHTML = `
            <div style="text-align:center; padding:35px 20px; color:#94a3b8; background:white; border:1px dashed #cbd5e1; border-radius:12px;">
                <div style="font-size:2.2em; margin-bottom:8px;">🕒</div>
                <div style="font-weight:700; color:#475569; font-size:0.95em;">Няма намерени чекирания за вашия имейл</div>
                <div style="font-size:0.8em; color:#94a3b8; margin-top:4px;">Чекиранията за вход и изход от смяна ще се появят тук.</div>
            </div>
        `;
        return;
    }

    let html = '<div style="display:flex; flex-direction:column; gap:8px;">';
    attendanceItems.forEach(item => {
        const parsedTime = parseDossierUtcDate(item['Време']);
        const timeStr = parsedTime ? parsedTime.toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
        const action = String(item['Действие'] || '').trim();
        const note = String(item['Бележка'] || '');
        const loc = String(item['Локация'] || '').trim();

        let actionHtml = '';
        if (action === 'Влизане') {
            actionHtml = `<span style="background:#dcfce7; color:#15803d; border:1px solid #bbf7d0; padding:3px 10px; border-radius:14px; font-weight:800; font-size:0.82em;">🟢 Влизане</span>`;
        } else if (action === 'Излизане') {
            actionHtml = `<span style="background:#fee2e2; color:#b91c1c; border:1px solid #fecaca; padding:3px 10px; border-radius:14px; font-weight:800; font-size:0.82em;">🔴 Излизане</span>`;
        } else if (action === 'Авто излизане') {
            actionHtml = `<span style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:3px 10px; border-radius:14px; font-weight:800; font-size:0.82em;">🕒 Авто излизане</span>`;
        }

        // Изчисляване на разстояние БЕЗ КЛИКАЕМА КАРТА
        const anomaly = classifyDossierCheckinLocationAnomaly(item);
        let locBadgeHtml = '';

        if (anomaly && anomaly.type === 'no_gps') {
            locBadgeHtml = `<span style="background:#fef2f2; color:#991b1b; border:1px solid #fecaca; padding:4px 9px; border-radius:6px; font-size:0.8em; font-weight:700;">⚠️ Без GPS</span>`;
        } else if (anomaly && anomaly.type === 'outside') {
            const metersText = anomaly.dist ? `${anomaly.dist} м` : 'над 200 м';
            locBadgeHtml = `<span style="background:#fef2f2; color:#b91c1c; border:1.5px solid #fca5a5; padding:4px 10px; border-radius:6px; font-size:0.82em; font-weight:800;">⚠️ Извън обекта (${metersText})</span>`;
        } else {
            locBadgeHtml = `<span style="background:#f0fdf4; color:#15803d; border:1px solid #bbf7d0; padding:4px 10px; border-radius:6px; font-size:0.82em; font-weight:800;">✅ В обекта</span>`;
        }

        html += `
            <div style="background:white; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; display:flex; justify-content:space-between; align-items:center; box-shadow:0 1px 3px rgba(0,0,0,0.02);">
                <div>
                    <div style="display:flex; align-items:center; gap:8px;">
                        ${actionHtml}
                        <span style="font-weight:800; color:#1e293b; font-size:0.92em;">${timeStr}</span>
                    </div>
                </div>
                <div>
                    ${locBadgeHtml}
                </div>
            </div>
        `;
    });
    html += '</div>';
    listDiv.innerHTML = html;
}

// ========================================================
// 💰 Личен дигитален картон (на живо) & Електронен фиш в терминала
// ========================================================
let currentWorkerSalaryLogs = [];
const DOSSIER_MONTHS_BG = [
    'Януари', 'Февруари', 'Март', 'Април', 'Май', 'Юни',
    'Юли', 'Август', 'Септември', 'Октомври', 'Ноември', 'Декември'
];

function dossierNorm(str) {
    return String(str || '').replace(/[\u00A0\s]+/g, ' ').trim().toLowerCase();
}

function dossierEsc(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeDossierIlike(val) {
    return String(val || '').trim().replace(/[\\%_]/g, '\\$&');
}

async function fetchDossierRowsPaged(table, selectCols, buildFilter = null, orderObj = null) {
    let result = [];
    let start = 0;
    while (true) {
        let query = termDosietaClient.from(table).select(selectCols).range(start, start + 999);
        if (buildFilter) query = buildFilter(query);
        if (orderObj) query = query.order(orderObj.col, { ascending: orderObj.asc });
        const { data, error } = await query;
        if (error) throw error;
        if (data) result.push(...data);
        if (!data || data.length < 1000) break;
        start += 1000;
    }
    return { data: result };
}

function parseDossierUtcDate(raw) {
    if (!raw) return null;
    let s = String(raw).trim();
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const [y, m, d] = s.split('-').map(Number);
        return new Date(y, m - 1, d, 12, 0, 0);
    }
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)) s = s.replace(/\s+/, 'T');
    if (s.includes('T') && !s.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(s)) {
        s += 'Z';
    }
    const dt = new Date(s);
    return isNaN(dt.getTime()) ? null : dt;
}

function toDossierLocalIso(raw) {
    const dt = raw instanceof Date ? raw : parseDossierUtcDate(raw);
    if (!dt) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

async function buildLiveDigitalCardHtml(email, workerName, dossierSalaryRes = null) {
    const now = new Date();
    const year = now.getFullYear();
    const monthIdx = now.getMonth();
    const monthName = DOSSIER_MONTHS_BG[monthIdx];
    const todayIso = toDossierLocalIso(now);

    const qFrom = new Date(Date.UTC(year, monthIdx, 0, 0, 0, 0)).toISOString();
    const qTo = new Date(Date.UTC(year, monthIdx + 1, 2, 23, 59, 59, 999)).toISOString();

    const targetEmail = dossierNorm(email);
    const targetNameNorm = dossierNorm(workerName);

    const [liveCardRpcRes, salaryRpcFallback] = await Promise.all([
        termDosietaClient.rpc('get_worker_live_card', {
            p_email: targetEmail,
            p_pin: currentDossierPin,
            p_month_start: qFrom,
            p_month_end: qTo,
            p_year: year,
            p_month_num: monthIdx + 1
        }),
        dossierSalaryRes
            ? Promise.resolve({ data: dossierSalaryRes, error: null })
            : (currentDossierPin
                ? termDosietaClient.rpc('get_worker_salary_dossier', {
                    p_email: targetEmail,
                    p_pin: currentDossierPin,
                    p_cur_month: monthName,
                    p_cur_year: year
                })
                : Promise.resolve({ data: null, error: null }))
    ]);

    if (liveCardRpcRes.error) {
        const emsg = String(liveCardRpcRes.error.message || '');
        if (liveCardRpcRes.error.code === 'PGRST202' || liveCardRpcRes.error.code === '42883' || emsg.includes('get_worker_live_card')) {
            return '<div style="padding:16px; background:#fef2f2; border:1px solid #fecaca; border-radius:10px; color:#991b1b; font-size:0.9em;">⚠️ Първо изпълнете SQL скрипта <b>setup_audit_fixes_v3.sql</b> в Supabase, за да се зарежда защитената лична карта (само вашите данни).</div>';
        }
        throw liveCardRpcRes.error;
    }
    if (!liveCardRpcRes.data || liveCardRpcRes.data.ok !== true) {
        return `<div style="padding:16px; background:#fef2f2; border:1px solid #fecaca; border-radius:10px; color:#991b1b; font-size:0.9em;">🔒 ${dossierEsc((liveCardRpcRes.data && liveCardRpcRes.data.error) || 'Достъпът до дигиталната карта е отказан.')}</div>`;
    }

    const liveData = liveCardRpcRes.data;
    const workerRow = liveData.worker || {};
    const displayName = String(workerRow['Име'] || workerName || email).trim();
    const displayNameNorm = dossierNorm(displayName);

    const allChecks = (Array.isArray(liveData.my_checks) ? liveData.my_checks : []).filter(c => {
        const d = parseDossierUtcDate(c['Време']);
        return d && d.getFullYear() === year && d.getMonth() === monthIdx;
    });
    const allOtcheti = (Array.isArray(liveData.my_otcheti) ? liveData.my_otcheti : []).filter(o => {
        const d = parseDossierUtcDate(o['Дата']);
        return d && d.getFullYear() === year && d.getMonth() === monthIdx;
    });
    const allIndAudits = (Array.isArray(liveData.my_ind_audits) ? liveData.my_ind_audits : []).filter(a => {
        const d = parseDossierUtcDate(a.audit_date || a.created_at);
        return d && d.getFullYear() === year && d.getMonth() === monthIdx;
    });
    const allAreaAudits = (Array.isArray(liveData.my_area_audits) ? liveData.my_area_audits : []).filter(a => {
        const d = parseDossierUtcDate(a.audit_date || a.created_at);
        return d && d.getFullYear() === year && d.getMonth() === monthIdx;
    });
    const allAudits = [...allIndAudits, ...allAreaAudits];
    const workers3sRes = { data: Array.isArray(liveData.worker_3s_rows) ? liveData.worker_3s_rows : [] };
    const rulesRes = { data: Array.isArray(liveData.bonus_rules) ? liveData.bonus_rules : [] };

    const rpcSalaryObj = (salaryRpcFallback && salaryRpcFallback.data && salaryRpcFallback.data.ok)
        ? salaryRpcFallback.data
        : {};
    const monthConfig = rpcSalaryObj.month_config || null;
    const draftDetails = (rpcSalaryObj.draft_details && typeof rpcSalaryObj.draft_details === 'object')
        ? rpcSalaryObj.draft_details
        : {};

    // Колективни почивни дни (изчислени сървърно без чужди данни)
    const autoOffDates = Array.isArray(liveData.auto_off_dates) ? liveData.auto_off_dates : [];

    const nominalDays = (monthConfig && monthConfig.nominalDays) ? Number(monthConfig.nominalDays) : 20;
    const offDatesList = (monthConfig && Array.isArray(monthConfig.manualCollectiveOffDates))
        ? monthConfig.manualCollectiveOffDates
        : autoOffDates;
    const offSet = new Set(offDatesList);
    const effectiveBaseDays = (monthConfig && monthConfig.effectiveBaseDays)
        ? Number(monthConfig.effectiveBaseDays)
        : Math.max(1, nominalDays - offSet.size);

    // Лични чекирания, часове и закъснения (> 08:00 ч.)
    const myChecks = allChecks.filter(c => dossierNorm(c['Имейл']) === targetEmail);
    const presentDates = new Set();
    const firstInByDate = {};
    const lastOutByDate = {};
    const lates = [];
    const locationViolations = [];

    myChecks.forEach(c => {
        const d = parseDossierUtcDate(c['Време']);
        if (!d) return;
        const iso = toDossierLocalIso(d);
        const act = String(c['Действие'] || '').trim();
        if (act === 'Влизане') {
            presentDates.add(iso);
            if (!firstInByDate[iso] || d < firstInByDate[iso].dateObj) {
                firstInByDate[iso] = { dateObj: d, checkRow: c };
            }
        } else if (act === 'Излизане' || act === 'Авто излизане') {
            if (!lastOutByDate[iso] || d > lastOutByDate[iso]) lastOutByDate[iso] = d;
        }
    });

    let workedHours = 0;
    Object.keys(firstInByDate).sort().forEach(iso => {
        const inInfo = firstInByDate[iso];
        const dIn = inInfo.dateObj;
        const dOut = lastOutByDate[iso];
        workedHours += (dOut && dOut > dIn) ? Math.min(14, Math.max(0.5, (dOut - dIn) / 3600000)) : 8;
        const totalMins = dIn.getHours() * 60 + dIn.getMinutes();
        if (totalMins > 480) { // след 08:00 ч.
            lates.push({
                isoDate: iso,
                dateStr: dIn.toLocaleDateString('bg-BG'),
                timeStr: dIn.toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' }),
                minutesLate: totalMins - 480,
                isExcused: false,
                excuseNote: ''
            });
        }
        const locAnomaly = classifyDossierCheckinLocationAnomaly(inInfo.checkRow);
        if (locAnomaly) {
            locationViolations.push({
                isoDate: iso,
                dateStr: dIn.toLocaleDateString('bg-BG'),
                timeStr: dIn.toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' }),
                label: locAnomaly.label,
                isExcused: false,
                excuseNote: ''
            });
        }
    });

    const savedLates = Array.isArray(draftDetails.lates) ? draftDetails.lates : [];
    lates.forEach(l => {
        const sl = savedLates.find(s => (s.isoDate && s.isoDate === l.isoDate) || (s.dateStr === l.dateStr && s.timeStr === l.timeStr));
        if (sl && sl.isExcused) { l.isExcused = true; l.excuseNote = sl.excuseNote || 'Оправдано'; }
    });

    const savedLocViolations = Array.isArray(draftDetails.locationViolations) ? draftDetails.locationViolations : [];
    locationViolations.forEach(v => {
        const sv = savedLocViolations.find(s => (s.isoDate && s.isoDate === v.isoDate) || (s.dateStr === v.dateStr && s.timeStr === v.timeStr));
        if (sv && sv.isExcused) { v.isExcused = true; v.excuseNote = sv.excuseNote || 'Оправдано'; }
    });

    // Отчети: непопълнен дневен отчет + брак по вина на оператора
    const myOtcheti = allOtcheti.filter(o => {
        const op = dossierNorm(o['Оператор']);
        return op === targetEmail || (displayNameNorm && op === displayNameNorm) || (targetNameNorm && op === targetNameNorm);
    });
    const reportedDates = new Set();
    const myScrapFaults = [];
    const autoWrongReports = [];
    const scrapFaultMap = draftDetails.scrapFaultMap || {};
    const excusedDeficitWrongIds = new Set((Array.isArray(draftDetails.excusedDeficitWrongIds) ? draftDetails.excusedDeficitWrongIds : []).map(String));

    myOtcheti.forEach(o => {
        const iso = toDossierLocalIso(o['Дата']);
        if (iso) reportedDates.add(iso);
        if (String(o['ID План'] || '').trim().toUpperCase() === 'ДООТЧИТАНЕ_ДЕФИЦИТ') {
            autoWrongReports.push({
                id: o.id,
                dateStr: iso ? iso.split('-').reverse().join('.') : '',
                part: o['ID Детайл'] || '',
                op: o['Операция'] || '',
                qty: parseFloat(o['Количество']) || 0,
                isExcused: excusedDeficitWrongIds.has(String(o.id))
            });
        }
        if (String(o['Статус'] || '').trim() === 'Брак' && scrapFaultMap[String(o.id)] && scrapFaultMap[String(o.id)].isOperatorFault) {
            myScrapFaults.push({ dateStr: iso, part: o['ID Детайл'] || '', qty: o['Количество'] || 0 });
        }
    });

    const missingReports = [];
    Array.from(presentDates).sort().forEach(iso => {
        if (iso >= todayIso || offSet.has(iso)) return;
        if (!reportedDates.has(iso)) {
            missingReports.push({ isoDate: iso, dateStr: iso.split('-').reverse().join('.'), isExcused: false });
        }
    });
    const savedMissing = Array.isArray(draftDetails.missingReports) ? draftDetails.missingReports : [];
    missingReports.forEach(m => {
        const sm = savedMissing.find(s => s.isoDate === m.isoDate);
        if (sm && sm.isExcused) { m.isExcused = true; m.excuseNote = sm.excuseNote || 'Оправдано'; }
    });

    const wrongReports = Array.isArray(draftDetails.wrongReports) ? draftDetails.wrongReports : [];
    const unexcusedAutoWrongCount = autoWrongReports.filter(w => !w.isExcused).length;
    const totalWrongReportsCount = wrongReports.length + unexcusedAutoWrongCount;
    const manualScraps = Array.isArray(draftDetails.manualScrapEvents) ? draftDetails.manualScrapEvents : [];
    const adminViolations = Array.isArray(draftDetails.adminViolations) ? draftDetails.adminViolations : [];

    // 3S Одити + Звена (поддържа 1 или повече звена в audit_3s_workers — по име или имейл)
    const worker3sRows = (workers3sRes.data || []).filter(w => {
        const wKey = dossierNorm(w.worker_name);
        return wKey && (wKey === displayNameNorm || wKey === targetNameNorm || wKey === targetEmail);
    });
    const savedIndState = Array.isArray(draftDetails.indAuditsState) ? draftDetails.indAuditsState : [];
    const myIndAudits = allAudits
        .filter(a => a.target_type !== 'area' && (dossierNorm(a.target_name) === targetEmail || dossierNorm(a.target_name) === displayNameNorm))
        .map(a => {
            const st = savedIndState.find(s => s.id === a.id);
            return { ...a, isExcused: !!(st && st.isExcused) };
        });

    const excused3sViolationIds = new Set((Array.isArray(draftDetails.excused3sViolationIds) ? draftDetails.excused3sViolationIds : []).map(String));
    const audit3sViolations = myIndAudits.filter(a =>
        a.answers && a.answers._unfulfilled_prev_rec && a.answers._unfulfilled_prev_rec.violated && !excused3sViolationIds.has(String(a.id))
    );

    const unexcusedLatesCount = lates.filter(l => !l.isExcused).length;
    const unexcusedLocViolations = locationViolations.filter(v => !v.isExcused);
    const unexcusedMissingCount = missingReports.filter(m => !m.isExcused).length;
    const totalScrapFaultCount = myScrapFaults.length + manualScraps.length;

    const rulesList = (rulesRes && Array.isArray(rulesRes.data)) ? rulesRes.data : [];
    const getRuleCfg = (code, defThreshold, defPenalty) => {
        const row = rulesList.find(r => r.rule_code === code);
        if (!row) return { active: true, threshold: defThreshold, penalty: defPenalty };
        const thRaw = (row.threshold !== undefined && row.threshold !== null && String(row.threshold).trim() !== '') ? parseInt(row.threshold, 10) : NaN;
        const penRaw = (row.penalty_amount !== undefined && row.penalty_amount !== null && String(row.penalty_amount).trim() !== '') ? parseFloat(row.penalty_amount) : NaN;
        return {
            active: row.is_active !== false,
            threshold: isNaN(thRaw) ? defThreshold : Math.max(0, thRaw),
            penalty: isNaN(penRaw) ? defPenalty : Math.max(0, penRaw)
        };
    };

    const sf = window.MesSalaryFormula;
    const cDef = sf.BONUS_CONSTANTS;
    const lateRuleCfg = getRuleCfg('LATE_ARRIVAL', cDef.LATE_TOLERANCE, cDef.LATE_DEDUCTION);
    const locRuleCfg = getRuleCfg('LOCATION_CHECKIN', cDef.LOCATION_VIOLATION_TOLERANCE, cDef.LOCATION_VIOLATION_DEDUCTION);
    const missRuleCfg = getRuleCfg('MISSING_REPORT', cDef.MISSING_REPORT_TOLERANCE, cDef.MISSING_REPORT_DEDUCTION);
    const wrongRuleCfg = getRuleCfg('WRONG_REPORT_ERR', 0, cDef.WRONG_REPORT_DEDUCTION);
    const scrapRuleCfg = getRuleCfg('OPERATOR_SCRAP', 0, cDef.SCRAP_DEDUCTION);
    const adminRuleCfg = getRuleCfg('ADMIN_VIOLATION', 0, cDef.ADMIN_VIOLATION_DEDUCTION);

    const lateDed = lateRuleCfg.active ? Math.max(0, unexcusedLatesCount - lateRuleCfg.threshold) * lateRuleCfg.penalty : 0;
    const locDed = locRuleCfg.active ? Math.max(0, unexcusedLocViolations.length - locRuleCfg.threshold) * locRuleCfg.penalty : 0;
    const missDed = missRuleCfg.active ? Math.max(0, unexcusedMissingCount - missRuleCfg.threshold) * missRuleCfg.penalty : 0;
    const wrongDed = wrongRuleCfg.active ? totalWrongReportsCount * wrongRuleCfg.penalty : 0;
    const scrapDed = scrapRuleCfg.active ? totalScrapFaultCount * scrapRuleCfg.penalty : 0;
    const totalAdminViolationCount = adminViolations.length + audit3sViolations.length;
    const adminDed = adminRuleCfg.active ? totalAdminViolationCount * adminRuleCfg.penalty : 0;
    const disciplinePts = Math.max(0, Math.round((100 - (lateDed + locDed + missDed + wrongDed + scrapDed + adminDed)) * 100) / 100);

    const mySectors = [];
    const addSector = (s) => {
        const clean = String(s || '').trim();
        if (clean && !mySectors.some(x => dossierNorm(x) === dossierNorm(clean))) mySectors.push(clean);
    };
    worker3sRows.forEach(w => addSector(w.sector));
    myIndAudits.forEach(a => addSector(a.sector));
    const mySector = mySectors.join(', ');
    const mySectorKeys = new Set(mySectors.map(dossierNorm));
    const myAreaAudits = mySectorKeys.size > 0
        ? allAudits.filter(a => a.target_type === 'area' && mySectorKeys.has(dossierNorm(a.sector)))
        : [];

    const activeInd = myIndAudits.filter(a => !a.isExcused);
    const hasIndAuditData = myIndAudits.length > 0 || (draftDetails.manual3sInd !== undefined && draftDetails.manual3sInd !== null);
    const hasAreaAuditData = myAreaAudits.length > 0 || (draftDetails.manual3sArea !== undefined && draftDetails.manual3sArea !== null);
    const maxInd = sf.BONUS_CONSTANTS.MAX_3S_INDIVIDUAL;
    const maxArea = sf.BONUS_CONSTANTS.MAX_3S_AREA;
    const maxTotal3s = sf.BONUS_CONSTANTS.MAX_3S_TOTAL;
    const indPts = (draftDetails.manual3sInd !== undefined && draftDetails.manual3sInd !== null)
        ? Number(draftDetails.manual3sInd)
        : sf.calc3sPoints(activeInd, maxInd);
    const areaPts = (draftDetails.manual3sArea !== undefined && draftDetails.manual3sArea !== null)
        ? Number(draftDetails.manual3sArea)
        : sf.calc3sPoints(myAreaAudits, maxArea);
    const total3sPts = Math.min(maxTotal3s, Math.round((indPts + areaPts) * 100) / 100);
    const no3sAuditAtAll = !hasIndAuditData && !hasAreaAuditData;

    const workedDays = (draftDetails.manualWorkedDays !== undefined && draftDetails.manualWorkedDays !== null) ? Number(draftDetails.manualWorkedDays) : presentDates.size;
    const attCoeff = sf.calcAttendanceCoeff(workedDays, effectiveBaseDays);
    const attPct = Math.round(attCoeff * 100);
    const mgrPct = (draftDetails.managerScorePct !== undefined && draftDetails.managerScorePct !== null) ? Number(draftDetails.managerScorePct) : 100;
    const rewards = Array.isArray(draftDetails.rewards) ? draftDetails.rewards : [];

    const positionLabel = String(workerRow['Длъжност'] || draftDetails.position || '').trim();
    const s3sQualityPct = Math.round((total3sPts / maxTotal3s) * 1000) / 10;
    const qualityScorePct = sf.calcQualityScorePct(total3sPts, disciplinePts, mgrPct);

    const rewardLabels = [];
    if (draftDetails.perfectMonthActive) rewardLabels.push('⭐ Перфектен месец');
    rewards.forEach(r => {
        const lbl = String(r.type || r.title || r.label || 'Поощрение').trim();
        if (lbl) rewardLabels.push(lbl);
    });

    const renderAuditItem = (a, isArea) => {
        let answersList = [];
        if (Array.isArray(a.answers)) {
            answersList = a.answers.filter(Boolean);
        } else if (a.answers && typeof a.answers === 'object') {
            answersList = Object.entries(a.answers)
                .filter(([key, val]) => !key.startsWith('_') && val && typeof val === 'object')
                .map(([key, val]) => ({
                    question_code: val.question_code || '',
                    question_title: val.question_title || val.text || `Въпрос #${key}`,
                    points: val.points
                }));
        }
        const checklistHtml = answersList.length > 0 ? `
            <details style="margin-top:6px;">
                <summary style="cursor:pointer; font-size:0.8em; font-weight:700; color:#4338ca;">📋 Виж чек-листа (${answersList.length} въпроса)</summary>
                <div style="margin-top:4px; display:flex; flex-direction:column; gap:3px; padding-left:8px; border-left:2px solid #c7d2fe;">
                    ${answersList.map(ans => `<div style="font-size:0.78em; color:#334155;"><b>${dossierEsc(ans.question_code || '')}</b> ${dossierEsc(ans.question_title || '')}: <b>${ans.points ?? '-'} / 4 т.</b></div>`).join('')}
                </div>
            </details>` : '';
        return `
            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; margin-top:6px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                    <span style="font-weight:800; font-size:0.84em; color:#1e293b;">${isArea ? '🏭 Обща зона' : '👤 Работно място'} • ${dossierEsc(a.audit_date || (a.created_at || '').split('T')[0])}${a.isExcused ? ' (🕊️ Оправдан)' : ''}</span>
                    <span style="font-weight:900; color:${(a.percentage || 0) >= 80 ? '#15803d' : '#dc2626'}; font-size:0.86em;">${a.percentage}% (${a.total_points}/${a.max_points} т.)</span>
                </div>
                ${a.notes ? `<div style="font-size:0.8em; color:#475569; margin-top:3px;">💬 ${dossierEsc(a.notes)}</div>` : ''}
                ${(a.answers && a.answers._unfulfilled_prev_rec && a.answers._unfulfilled_prev_rec.violated) ? `<div style="font-size:0.78em; color:#b91c1c; font-weight:800; margin-top:3px;">🚫 Нарушение (-15 т. Дисциплина): неизпълнена предходна препоръка${excused3sViolationIds.has(String(a.id)) ? ' [Оправдано]' : ''}</div>` : ''}
                ${(a.photo_url && /^https?:\/\//i.test(String(a.photo_url).trim())) ? `<div style="margin-top:5px;"><a href="${dossierEsc(String(a.photo_url).trim())}" target="_blank" rel="noopener noreferrer" style="display:inline-flex; align-items:center; gap:4px; background:#eff6ff; color:#1d4ed8; padding:3px 8px; border-radius:5px; font-size:0.78em; font-weight:800; text-decoration:none; border:1px solid #bfdbfe;">🖼️ Отвори снимка от одита</a></div>` : ''}
                ${checklistHtml}
            </div>
        `;
    };

    const allAuditsMerged = [
        ...myIndAudits.map(a => renderAuditItem(a, false)),
        ...myAreaAudits.map(a => renderAuditItem(a, true))
    ].join('');

    return `
        <div style="background:white; border:1.5px solid #c7d2fe; border-radius:12px; padding:16px; margin:0 auto 14px auto; max-width:640px; box-shadow:0 3px 10px rgba(67,56,202,0.08);">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1.5px solid #eef2ff; padding-bottom:10px; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
                <div>
                    <div style="font-weight:900; color:#312e81; font-size:1.05em;">📡 Личен дигитален картон (На живо)</div>
                    <div style="font-size:0.8em; color:#64748b;">Текущ месец: <b>${monthName} ${year} г.</b>${positionLabel ? ` • Позиция: <b>${dossierEsc(positionLabel)}</b>` : ''}${mySector ? ` • Звено: <b>${dossierEsc(mySector)}</b>` : ''}</div>
                </div>
                <span style="background:#eef2ff; color:#4338ca; padding:3px 10px; border-radius:999px; font-size:0.76em; font-weight:800;">
                    📅 ${workedDays} / ${effectiveBaseDays} дни (${attPct}%) • ${Math.round(workedHours * 10) / 10} ч.
                </span>
            </div>

            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:8px; margin-bottom:12px;">
                <div style="background:${no3sAuditAtAll ? '#f8fafc' : (total3sPts >= 64 ? '#f0fdf4' : '#fffbeb')}; border:1px solid ${no3sAuditAtAll ? '#cbd5e1' : (total3sPts >= 64 ? '#bbf7d0' : '#fde68a')}; border-radius:8px; padding:9px; text-align:center;">
                    <div style="font-size:0.72em; font-weight:800; color:${no3sAuditAtAll ? '#64748b' : '#166534'};">🧹 3S ОДИТ (30%)</div>
                    <div style="font-size:1.25em; font-weight:900; color:${no3sAuditAtAll ? '#475569' : '#15803d'};">${total3sPts} / 72 т.</div>
                    <div style="font-size:0.72em; color:${no3sAuditAtAll ? '#64748b' : '#166534'};">${no3sAuditAtAll ? 'Няма одит' : `${s3sQualityPct}% • Инд. ${indPts}/60 • Зона ${areaPts}/12`}</div>
                </div>
                <div style="background:${disciplinePts < 100 ? '#fef2f2' : '#f0fdf4'}; border:1px solid ${disciplinePts < 100 ? '#fecaca' : '#bbf7d0'}; border-radius:8px; padding:9px; text-align:center;">
                    <div style="font-size:0.72em; font-weight:800; color:${disciplinePts < 100 ? '#991b1b' : '#166534'};">⚖️ ДИСЦИПЛИНА (60%)</div>
                    <div style="font-size:1.25em; font-weight:900; color:${disciplinePts < 100 ? '#dc2626' : '#15803d'};">${disciplinePts} / 100 т.</div>
                    <div style="font-size:0.72em; color:#64748b;">Закъсн.: ${unexcusedLatesCount}/3 • Отч.: ${unexcusedMissingCount}/2</div>
                </div>
                <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:9px; text-align:center;">
                    <div style="font-size:0.72em; font-weight:800; color:#475569;">👔 РЪКОВОДИТЕЛ (10%)</div>
                    <div style="font-size:1.25em; font-weight:900; color:#1e293b;">${mgrPct}%</div>
                    <div style="font-size:0.72em; color:#64748b;">Поощрения: ${rewardLabels.length > 0 ? rewardLabels.length + ' бр.' : 'няма'}</div>
                </div>
                <div style="background:#eef2ff; border:1.5px solid #a5b4fc; border-radius:8px; padding:9px; text-align:center;">
                    <div style="font-size:0.72em; font-weight:800; color:#3730a3;">🎯 ОЦЕНКА (ИЗПЪЛНЕНИЕ)</div>
                    <div style="font-size:1.25em; font-weight:900; color:#4338ca;">${qualityScorePct.toFixed(1)}%</div>
                    <div style="font-size:0.72em; color:#4338ca;">Присъствие: ${workedDays} / ${effectiveBaseDays} д. (${attPct}%)</div>
                </div>
            </div>
            ${rewardLabels.length > 0 ? `<div style="font-size:0.8em; color:#92400e; background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:6px 10px; margin-bottom:8px;">🎁 <b>Присъдени поощрения:</b> ${rewardLabels.map(dossierEsc).join(', ')}</div>` : ''}

            <div style="font-size:0.82em; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; margin-bottom:8px;">
                <b>Регистър Дисциплина:</b>
                ${(() => {
                    if (lates.length === 0) return '<div>• Закъснения: 0 (🟢 без закъснения)</div>';
                    let unexcLateIdx = 0;
                    const lateItems = lates.map(l => {
                        let tag = '';
                        if (l.isExcused) {
                            tag = ' [опр.]';
                        } else {
                            tag = unexcLateIdx < 3 ? ' [толеранс]' : ' [-10т]';
                            unexcLateIdx++;
                        }
                        return `${l.dateStr} (${l.timeStr})${tag}`;
                    });
                    return `<div>• Закъснения (&gt;08:00): ${lateItems.join(', ')}</div>`;
                })()}
                ${(() => {
                    if (locationViolations.length === 0) return '';
                    let unexcLocIdx = 0;
                    const locItems = locationViolations.map(v => {
                        let tag = '';
                        if (v.isExcused) {
                            tag = ' [опр.]';
                        } else {
                            tag = (locRuleActive && unexcLocIdx >= locRuleThreshold) ? ` [-${locRulePenalty}т]` : ' [толеранс]';
                            unexcLocIdx++;
                        }
                        return `${v.dateStr} (${v.timeStr} — ${dossierEsc(v.label)})${tag}`;
                    });
                    return `<div>• Извън обекта / Без GPS: ${locItems.join(', ')}</div>`;
                })()}
                ${missingReports.length > 0 ? `<div>• Дни без отчет: ${missingReports.map(m => `${m.dateStr}${m.isExcused ? ' [опр.]' : ''}`).join(', ')}</div>` : '<div>• Пропуснати дневни отчети: 0</div>'}
                ${(wrongReports.length > 0 || autoWrongReports.length > 0) ? `<div>• Грешни отчети / доотчитания: ${totalWrongReportsCount} бр. активни${autoWrongReports.length > 0 ? ` (${autoWrongReports.map(w => `${dossierEsc(w.dateStr)} ${dossierEsc(w.part)}${w.isExcused ? ' [опр.]' : ''}`).join(', ')})` : ''} (-${wrongDed} т.)</div>` : ''}
                ${totalScrapFaultCount > 0 ? `<div>• Брак по вина на оператора: ${totalScrapFaultCount} бр. (-${scrapDed} т.)</div>` : ''}
                ${totalAdminViolationCount > 0 ? `<div>• Адм. / 3S нарушения: ${totalAdminViolationCount} бр. (-${adminDed} т.)</div>` : ''}
            </div>

            <div>
                <div style="font-size:0.82em; font-weight:800; color:#334155;">📸 3S Одити и снимки за ${monthName}:</div>
                ${allAuditsMerged || '<div style="font-size:0.8em; color:#64748b; padding:6px 0;">Все още няма въведени 3S одити за този месец.</div>'}
            </div>
        </div>
    `;
}

window.loadTermSalary = async function (email) {
    const contentDiv = document.getElementById('termSalaryContent');
    const filterWrap = document.getElementById('termSalaryMonthFilterWrap');
    if (!contentDiv) return;

    contentDiv.innerHTML = `<div style="text-align: center; color: #64748b; padding: 30px 10px;">⏳ Зареждане на личния картон и фишове...</div>`;

    try {
        const targetEmail = (email || '').toLowerCase().trim();
        const now = new Date();
        const curYear = now.getFullYear();
        const curMonthName = DOSSIER_MONTHS_BG[now.getMonth()];

        const { data: salaryRpcRes, error: salaryRpcErr } = await termDosietaClient.rpc('get_worker_salary_dossier', {
            p_email: targetEmail,
            p_pin: currentDossierPin,
            p_cur_month: curMonthName,
            p_cur_year: curYear
        });

        if (salaryRpcErr) throw salaryRpcErr;
        if (!salaryRpcRes || salaryRpcRes.ok !== true) {
            throw new Error((salaryRpcRes && salaryRpcRes.error) || 'Необходима е повторна проверка на ПИН кода.');
        }

        const liveHtml = await buildLiveDigitalCardHtml(targetEmail, currentDossierWorkerName, salaryRpcRes).catch(e => {
            console.warn('Live digital card error:', e);
            return '';
        });

        const approvedLogs = Array.isArray(salaryRpcRes.approved_logs) ? salaryRpcRes.approved_logs : [];
        currentWorkerSalaryLogs = approvedLogs.slice().sort((a, b) => {
            const yDiff = (Number(b.year) || 0) - (Number(a.year) || 0);
            if (yDiff !== 0) return yDiff;
            const mIdxA = DOSSIER_MONTHS_BG.indexOf(String(a.month || '').trim());
            const mIdxB = DOSSIER_MONTHS_BG.indexOf(String(b.month || '').trim());
            return mIdxB - mIdxA;
        });

        if (typeof markDossierTabSeen === 'function') {
            markDossierTabSeen(targetEmail, 'salary', currentWorkerSalaryLogs.map(l => `payslip:${l.year}_${l.month}`));
        }

        if (currentWorkerSalaryLogs.length === 0) {
            if (filterWrap) filterWrap.innerHTML = '';
            contentDiv.innerHTML = `
                ${liveHtml}
                <div style="text-align: center; padding: 24px 16px; background: white; border: 1px dashed #cbd5e1; border-radius: 12px; max-width: 640px; margin: 0 auto;">
                    <div style="font-size: 2em; margin-bottom: 6px;">💶</div>
                    <div style="font-weight: 800; color: #334155; font-size: 0.98em;">Все още няма одобрен краен фиш за минали месеци</div>
                    <div style="font-size: 0.82em; color: #64748b; margin-top: 4px;">
                        Когато ръководството одобри месечната ведомост, финалният фиш ще се появи тук.
                    </div>
                </div>
            `;
            return;
        }

        if (filterWrap) {
            filterWrap.innerHTML = `
                <select id="selTermSalaryMonth" onchange="renderSelectedWorkerPayslip(this.value)" style="padding: 4px 10px; border-radius: 6px; border: 1.5px solid #86efac; font-weight: 800; background: #fff; color: #166534; font-size: 0.85em; outline: none;">
                    ${currentWorkerSalaryLogs.map((log, idx) => `
                        <option value="${idx}">📅 ${dossierEsc(log.month)} ${dossierEsc(log.year)} г.</option>
                    `).join('')}
                </select>
            `;
        }

        window._termLiveDigitalCardHtml = liveHtml;
        renderSelectedWorkerPayslip(0);
    } catch (err) {
        console.error('loadTermSalary error:', err);
        contentDiv.innerHTML = `<div style="color: #b91c1c; text-align: center; padding: 20px; background: #fef2f2; border-radius: 8px;">⚠️ Грешка при зареждане: ${dossierEsc(err.message || err)}</div>`;
    }
};

window.renderSelectedWorkerPayslip = function (index) {
    const contentDiv = document.getElementById('termSalaryContent');
    if (!contentDiv || !currentWorkerSalaryLogs[index]) return;

    const liveCardHtml = window._termLiveDigitalCardHtml || '';
    const log = currentWorkerSalaryLogs[index];
    const details = log.details_json || {};
    const baseBonus = Number(log.base_bonus || 0);
    const finalPayout = Number(log.final_payout || 0);
    const isV2 = details.formulaVersion === 2;

    if (isV2) {
        const workedDays = Number(details.workedDays ?? 0);
        const baseDays = Number(details.baseWorkingDays ?? 20);
        const attCoeff = Number(details.attendanceCoeff ?? 1);
        const attPct = Math.round(attCoeff * 100);
        const s3sInd = Number(details.score3sIndPoints ?? 0);
        const s3sArea = Number(details.score3sAreaPoints ?? 0);
        const s3sTot = Number(details.score3sTotalPoints ?? 0);
        const s3sPct = Math.round((s3sTot / 72) * 1000) / 10;
        const discPts = Number(details.disciplinePoints ?? 100);
        const mgrPct = Number(details.managerScorePct ?? 100);
        const qualityScorePct = (window.MesSalaryFormula && typeof window.MesSalaryFormula.calcQualityScorePct === 'function')
            ? window.MesSalaryFormula.calcQualityScorePct(s3sTot, discPts, mgrPct)
            : Math.round((0.30 * Math.min(1, Math.max(0, s3sTot / 72)) + 0.60 * Math.min(1, Math.max(0, discPts / 100)) + 0.10 * Math.min(1, Math.max(0, mgrPct / 100))) * 1000) / 10;
        const slipPosition = String(details.position || log.position || '').trim();
        const slipRewards = Array.isArray(details.rewards) ? details.rewards : [];
        const slipRewardNames = [];
        if (details.perfectMonthActive) slipRewardNames.push('⭐ Перфектен месец');
        slipRewards.forEach(r => {
            const lbl = String(r.type || r.title || r.label || 'Поощрение').trim();
            if (lbl) slipRewardNames.push(lbl);
        });

        contentDiv.innerHTML = `
            ${liveCardHtml}
            <div style="background: white; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; box-shadow: 0 2px 5px rgba(0,0,0,0.03); max-width: 640px; margin: 0 auto;">
                <div style="border-bottom: 2px solid #f1f5f9; padding-bottom: 10px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                    <div>
                        <div style="font-weight: 900; font-size: 1.1em; color: #1e3a8a;">📜 Одобрен Картон: ${dossierEsc(log.month)} ${log.year} г.</div>
                        <div style="font-size: 0.82em; color: #64748b;">${slipPosition ? `Позиция: <b>${dossierEsc(slipPosition)}</b> • ` : ''}Присъствие: <b>${workedDays} / ${baseDays} дни (${attPct}%)</b></div>
                    </div>
                    <span style="background: #dcfce7; color: #15803d; border: 1px solid #86efac; padding: 3px 10px; border-radius: 9999px; font-weight: 800; font-size: 0.78em;">🟢 Одобрен</span>
                </div>
                <div style="display: flex; flex-direction: column; gap: 7px; font-size: 0.88em;">
                    <div style="display:flex; justify-content:space-between; padding:7px 10px; background:#f8fafc; border-radius:6px;">
                        <span>🧹 3S Одит (30%): <b>${s3sTot} / 72 т.</b> (Инд. ${s3sInd}/60 + Зона ${s3sArea}/12)</span>
                        <b style="color:#15803d;">${s3sPct}%</b>
                    </div>
                    <div style="display:flex; justify-content:space-between; padding:7px 10px; background:#f8fafc; border-radius:6px;">
                        <span>⚖️ Дисциплина (60%): <b>${discPts} / 100 т.</b></span>
                        <b style="color:${discPts < 100 ? '#dc2626' : '#15803d'};">${discPts}%</b>
                    </div>
                    <div style="display:flex; justify-content:space-between; padding:7px 10px; background:#f8fafc; border-radius:6px;">
                        <span>👔 Оценка ръководител (10%):</span>
                        <b style="color:#15803d;">${mgrPct}%</b>
                    </div>
                    <div style="display:flex; justify-content:space-between; padding:7px 10px; background:#fefce8; border-radius:6px;">
                        <span>🎁 Поощрения</span>
                        <b style="color:#d97706;">${slipRewardNames.length > 0 ? slipRewardNames.map(dossierEsc).join(', ') : 'няма'}</b>
                    </div>
                </div>
                <div style="margin-top: 14px; padding: 12px 16px; background: #f0fdf4; border: 2px solid #86efac; border-radius: 10px; display: flex; justify-content: space-between; align-items: center;">
                    <div>
                        <div style="font-size: 0.8em; font-weight: 800; color: #166534;">ОБЩА ОЦЕНКА ИЗПЪЛНЕНИЕ:</div>
                        <div style="font-size: 0.74em; color: #15803d;">Присъствие: ${workedDays} / ${baseDays} дни (${attPct}%)</div>
                    </div>
                    <div style="font-size: 1.55em; font-weight: 900; color: #15803d;">${qualityScorePct.toFixed(1)}%</div>
                </div>
            </div>
        `;
        return;
    }

    // Обратна съвместимост за одобрени фишове преди въвеждане на новата формула (без EUR суми)
    const lateCount = Number(log.late_count || 0);
    const auditFailed = Number(log.audit_3s_failed_count || 0);

    contentDiv.innerHTML = `
        ${liveCardHtml}
        <div style="background: white; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; box-shadow: 0 2px 5px rgba(0,0,0,0.03); max-width: 640px; margin: 0 auto;">
            <div style="border-bottom: 2px solid #f1f5f9; padding-bottom: 10px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center;">
                <div style="font-weight: 900; color: #1e3a8a;">📜 Одобрен Картон: ${dossierEsc(log.month)} ${log.year} г.</div>
                <span style="background: #dcfce7; color: #15803d; border: 1px solid #86efac; padding: 3px 10px; border-radius: 9999px; font-weight: 800; font-size: 0.78em;">🟢 Одобрен</span>
            </div>
            <div style="display: flex; flex-direction: column; gap: 7px; font-size: 0.88em;">
                <div style="display:flex; justify-content:space-between; padding:6px 10px; background:#f8fafc; border-radius:6px;">
                    <span>⏱️ Закъснения:</span><b style="color:${lateCount > 0 ? '#dc2626' : '#16a34a'};">${lateCount} бр.</b>
                </div>
                <div style="display:flex; justify-content:space-between; padding:6px 10px; background:#f8fafc; border-radius:6px;">
                    <span>🧹 Забележки от 3S одити:</span><b style="color:${auditFailed > 0 ? '#dc2626' : '#16a34a'};">${auditFailed} бр.</b>
                </div>
            </div>
            <div style="margin-top: 14px; padding: 12px 16px; background: #f0fdf4; border: 2px solid #86efac; border-radius: 10px; display: flex; justify-content: space-between; align-items: center;">
                <div style="font-weight: 800; color: #166534;">СТАТУС ЗА МЕСЕЦА:</div>
                <div style="font-size: 1.2em; font-weight: 900; color: #15803d;">🟢 Одобрен</div>
            </div>
        </div>
    `;
};

// ========================================================
// 🔴 ТИХО ИЗВЕСТИЕ (ЧЕРВЕНО КРЪГЧЕ) ЗА НОВИ ДАННИ В ДОСИЕТО
// ========================================================
const DOSSIER_SEEN_STORAGE_PREFIX = 'mes_dossier_seen_v1_';
let latestDossierItemsByTab = { docs: [], salary: [], protocols: [] };
let latestDossierUnreadByTab = { docs: [], salary: [], protocols: [] };
window.latestDossierUnreadCount = 0;
let isCheckingDossierUpdates = false;
let lastDossierCheckAt = 0;
let dossierNotifRealtimeChannel = null;
let dossierNotifTimer = null;
let dossierNotifIntervalStarted = false;

function getDossierSeenStorageKey(email) {
    return DOSSIER_SEEN_STORAGE_PREFIX + dossierNorm(email);
}

function readDossierSeenSet(email) {
    try {
        const raw = localStorage.getItem(getDossierSeenStorageKey(email));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.seenKeys)) {
            return new Set(parsed.seenKeys.map(String));
        }
    } catch (e) {}
    return null;
}

function writeDossierSeenSet(email, seenSet) {
    try {
        const arr = Array.from(seenSet).slice(-600);
        localStorage.setItem(getDossierSeenStorageKey(email), JSON.stringify({
            updatedAt: new Date().toISOString(),
            seenKeys: arr
        }));
    } catch (e) {}
}

window.onDossierBadgeClick = function (e) {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (typeof openTerminalDossier === 'function') {
        openTerminalDossier();
    }
};

function renderDossierNotifBadges() {
    const cDocs = (latestDossierUnreadByTab.docs || []).length;
    const cSalary = (latestDossierUnreadByTab.salary || []).length;
    const cProto = (latestDossierUnreadByTab.protocols || []).length;
    const total = cDocs + cSalary + cProto;
    window.latestDossierUnreadCount = total;

    const headerBadge = document.getElementById('dossierNotifBadge');
    if (headerBadge) {
        if (total > 0) {
            headerBadge.innerText = String(total);
            headerBadge.style.display = 'inline-flex';
        } else {
            headerBadge.style.display = 'none';
        }
    }

    const tabCounts = { docs: cDocs, salary: cSalary, protocols: cProto };
    Object.keys(tabCounts).forEach(tabKey => {
        const el = document.getElementById('tabBadge_' + tabKey);
        if (!el) return;
        const cnt = tabCounts[tabKey];
        if (cnt > 0) {
            el.innerText = String(cnt);
            el.style.display = 'inline-flex';
        } else {
            el.style.display = 'none';
        }
    });
}

window.markDossierTabSeen = function (email, tabKey, explicitKeys) {
    const cleanEmail = dossierNorm(email);
    if (!cleanEmail || !tabKey) return;

    let seenSet = readDossierSeenSet(cleanEmail);
    if (!seenSet) seenSet = new Set();

    const knownKeys = latestDossierItemsByTab[tabKey] || [];
    knownKeys.forEach(k => seenSet.add(String(k)));
    if (Array.isArray(explicitKeys)) {
        explicitKeys.forEach(k => seenSet.add(String(k)));
    }
    writeDossierSeenSet(cleanEmail, seenSet);

    latestDossierUnreadByTab[tabKey] = [];
    renderDossierNotifBadges();
};

function extractWorkerSalaryDraftKeys(salaryLogs, curMonthName, curYear) {
    const keys = [];
    (salaryLogs || []).forEach(log => {
        if (String(log.status || '').trim() === 'Одобрено') {
            keys.push(`payslip:${log.year}_${log.month}`);
        }
        if (String(log.month || '') === curMonthName && Number(log.year) === curYear) {
            const det = log.details_json || {};
            (Array.isArray(det.rewards) ? det.rewards : []).forEach((r, idx) => {
                keys.push(`reward:${curYear}_${curMonthName}:${idx}:${r.title || r.label || r.amount || ''}`);
            });
            (Array.isArray(det.adminViolations) ? det.adminViolations : []).forEach((ev, idx) => {
                keys.push(`disc:${curYear}_${curMonthName}:admin:${idx}:${ev.isoDate || ''}:${ev.note || ''}`);
            });
            (Array.isArray(det.wrongReports) ? det.wrongReports : []).forEach((ev, idx) => {
                keys.push(`disc:${curYear}_${curMonthName}:wrong:${idx}:${ev.isoDate || ''}:${ev.note || ''}`);
            });
            (Array.isArray(det.manualScrapEvents) ? det.manualScrapEvents : []).forEach((ev, idx) => {
                keys.push(`disc:${curYear}_${curMonthName}:scrap:${idx}:${ev.isoDate || ''}:${ev.note || ''}`);
            });
            if (det.managerScorePct !== undefined && det.managerScorePct !== null && Number(det.managerScorePct) < 100) {
                keys.push(`mgr:${curYear}_${curMonthName}:${det.managerScorePct}`);
            }
            const adj = parseFloat(log.manual_adjustment) || 0;
            if (adj !== 0) {
                keys.push(`adj:${curYear}_${curMonthName}:${adj}`);
            }
        }
    });
    return keys;
}

window.checkDossierNotifications = async function (force = false) {
    const emailRaw = (typeof currentEmail !== 'undefined' && currentEmail) ? currentEmail : (localStorage.getItem('mes_email') || '');
    const emailNorm = dossierNorm(emailRaw);
    if (!emailNorm || isCheckingDossierUpdates) return;

    const nowMs = Date.now();
    if (!force && nowMs - lastDossierCheckAt < 4000) return;
    lastDossierCheckAt = nowMs;
    isCheckingDossierUpdates = true;

    try {
        const workerNameRaw = (typeof currentOperator !== 'undefined' && currentOperator) ? currentOperator : (localStorage.getItem('mes_operator') || '');
        const now = new Date();
        const curYear = now.getFullYear();
        const curMonthName = DOSSIER_MONTHS_BG[now.getMonth()];

        const [docsRes, persRes, auditsRes, workers3sRes, salaryRes, protoRes] = await Promise.all([
            fetchTermDossierDocNotifKeys(emailNorm),
            termDosietaClient.from('personal').select('Име').ilike('Имейл', escapeDossierIlike(emailNorm)).limit(1),
            fetchDossierRowsPaged('audit_3s_logs', 'id, sector, target_type, target_name', null, { col: 'created_at', asc: false }),
            termDosietaClient.from('audit_3s_workers').select('sector, worker_name').eq('is_active', true),
            termDosietaClient.rpc('get_worker_dossier_notif_keys', {
                p_email: emailNorm,
                p_cur_month: curMonthName,
                p_cur_year: curYear
            }),
            client.from('equipment_protocols').select('id').ilike('worker_email', escapeDossierIlike(emailNorm))
        ]);

        const displayName = String((persRes.data && persRes.data[0] && persRes.data[0]['Име']) || workerNameRaw || emailNorm).trim();
        const displayNameNorm = dossierNorm(displayName);
        const workerNameNorm = dossierNorm(workerNameRaw);

        const docKeys = (!docsRes.error && Array.isArray(docsRes.data))
            ? docsRes.data.map(String)
            : [];

        const allAudits = (!auditsRes.error && Array.isArray(auditsRes.data)) ? auditsRes.data : [];
        const myIndAudits = allAudits.filter(a =>
            a.target_type !== 'area' && (dossierNorm(a.target_name) === emailNorm || dossierNorm(a.target_name) === displayNameNorm)
        );
        const mySectorKeys = new Set();
        ((workers3sRes.data) || []).forEach(w => {
            const wn = dossierNorm(w.worker_name);
            if (wn === displayNameNorm || (workerNameNorm && wn === workerNameNorm)) {
                if (w.sector) mySectorKeys.add(dossierNorm(w.sector));
            }
        });
        myIndAudits.forEach(a => {
            if (a.sector) mySectorKeys.add(dossierNorm(a.sector));
        });
        const myAreaAudits = mySectorKeys.size > 0
            ? allAudits.filter(a => a.target_type === 'area' && mySectorKeys.has(dossierNorm(a.sector)))
            : [];
        const auditKeys = [...myIndAudits, ...myAreaAudits].map(a => 'audit3s:' + a.id);

        const salaryDraftAndPayslipKeys = (!salaryRes.error && Array.isArray(salaryRes.data))
            ? salaryRes.data.map(String)
            : [];

        const protoKeys = (!protoRes.error && Array.isArray(protoRes.data))
            ? protoRes.data.map(p => 'proto:' + p.id)
            : [];

        latestDossierItemsByTab = {
            docs: Array.from(new Set(docKeys)),
            salary: Array.from(new Set([...auditKeys, ...salaryDraftAndPayslipKeys])),
            protocols: Array.from(new Set(protoKeys))
        };

        let seenSet = readDossierSeenSet(emailNorm);
        if (!seenSet) {
            // Първоначална база при първо зареждане: маркираме текущата история като видяна, за да се отчита само новопостъпилата информация
            seenSet = new Set([
                ...latestDossierItemsByTab.docs,
                ...latestDossierItemsByTab.salary,
                ...latestDossierItemsByTab.protocols
            ]);
            writeDossierSeenSet(emailNorm, seenSet);
            latestDossierUnreadByTab = { docs: [], salary: [], protocols: [] };
        } else {
            latestDossierUnreadByTab = {
                docs: latestDossierItemsByTab.docs.filter(k => !seenSet.has(k)),
                salary: latestDossierItemsByTab.salary.filter(k => !seenSet.has(k)),
                protocols: latestDossierItemsByTab.protocols.filter(k => !seenSet.has(k))
            };
        }

        renderDossierNotifBadges();
    } catch (err) {
        console.warn('checkDossierNotifications error:', err);
    } finally {
        isCheckingDossierUpdates = false;
    }
};

function scheduleDossierNotifCheck() {
    if (dossierNotifTimer) clearTimeout(dossierNotifTimer);
    dossierNotifTimer = setTimeout(() => {
        checkDossierNotifications(true);
    }, 600);
}

window.initDossierNotifications = function () {
    const emailRaw = (typeof currentEmail !== 'undefined' && currentEmail) ? currentEmail : (localStorage.getItem('mes_email') || '');
    if (!emailRaw) return;

    checkDossierNotifications(true);

    if (!dossierNotifIntervalStarted) {
        dossierNotifIntervalStarted = true;
        setInterval(() => checkDossierNotifications(false), 30000);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) checkDossierNotifications(false);
        });
        window.addEventListener('focus', () => {
            checkDossierNotifications(false);
        });
    }

    try {
        if (dossierNotifRealtimeChannel) {
            termDosietaClient.removeChannel(dossierNotifRealtimeChannel);
        }
        dossierNotifRealtimeChannel = termDosietaClient.channel('dossier-notif-' + dossierNorm(emailRaw))
            .on('postgres_changes', { event: '*', schema: 'public', table: 'audit_3s_logs' }, scheduleDossierNotifCheck)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'salary_monthly_logs' }, scheduleDossierNotifCheck)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'equipment_protocols' }, scheduleDossierNotifCheck)
            .subscribe();
    } catch (e) {
        console.warn('Dossier realtime subscribe skipped:', e);
    }
};
