// ==========================================
// 🔐 АВТЕНТИКАЦИЯ СЪС SUPABASE AUTH
// ==========================================
let currentAdminUser = null;
let isAppInitialized = false;
window.isAdminViewer = false;
window.isFinancePinUnlocked = false;
window.isPersonnelFinanceVisible = false;
window.adminNamesByEmail = window.adminNamesByEmail || {};

const FINANCE_PIN_ADMINS = ['sstoyanova.amci@gmail.com', 'ivaylo.avr@gmail.com'];

window.isViewerMode = function () {
    return window.isAdminViewer === true;
};

window.canViewFinance = function () {
    return true;
};

window.canChangeFinancePin = function () {
    if (window.isViewerMode()) return false;
    const email = (typeof window.getAdminEmail === 'function' ? window.getAdminEmail() : '').toLowerCase().trim();
    return FINANCE_PIN_ADMINS.includes(email);
};

window.isFinanceUnlocked = function () {
    return window.canViewFinance() && window.isFinancePinUnlocked === true;
};

window.isPersonnelFinanceColumnsShown = function () {
    return window.isFinanceUnlocked() && window.isPersonnelFinanceVisible === true;
};

function isPersonalFinanceFieldHidden(f) {
    return currentTab === 'personal' && (f.name === 'Ниво' || f.name === 'Базов бонус') && !window.isPersonnelFinanceColumnsShown();
}

window.updatePersonnelFinanceToolbarBtn = function () {
    const btn = document.getElementById('togglePersonnelFinanceBtn');
    if (!btn) return;
    const showBtn = (currentTab === 'personal') && window.canViewFinance();
    btn.style.display = showBtn ? 'flex' : 'none';
    if (!showBtn) return;
    if (window.isPersonnelFinanceColumnsShown()) {
        btn.innerText = '🙈 Скрий Нива & Бонуси';
        btn.style.background = '#dc2626';
        btn.title = 'Скрий Ниво и Базов бонус (€) и заключи с ПИН';
    } else {
        btn.innerText = '🔒 Покажи Нива & Бонуси';
        btn.style.background = '#4338ca';
        btn.title = 'Въведи ПИН, за да видиш и редактираш Ниво и Базов бонус (€)';
    }
};

window.applyFinanceVisibilityGuards = function () {
    const allowed = window.canViewFinance();
    const unlocked = window.isFinanceUnlocked();

    ['subTabBtnSalaries'].forEach(btnId => {
        const el = document.getElementById(btnId);
        if (el) {
            el.style.display = allowed ? '' : 'none';
        }
    });

    const bonusesTabBtn = document.getElementById('tabBonusesBtn');
    if (bonusesTabBtn) {
        bonusesTabBtn.style.display = allowed ? '' : 'none';
    }

    const auditSalaryOpt = document.getElementById('auditFilterSalaryOpt');
    if (auditSalaryOpt) {
        auditSalaryOpt.style.display = unlocked ? '' : 'none';
        const auditSel = document.getElementById('auditTableFilter');
        if (!unlocked && auditSel && auditSel.value === 'salary_monthly_logs') {
            auditSel.value = 'all';
        }
    }

    window.updatePersonnelFinanceToolbarBtn();
};

window.lockFinanceAccess = function (silent = false) {
    window.isFinancePinUnlocked = false;
    window.isPersonnelFinanceVisible = false;
    window.applyFinanceVisibilityGuards();
    if (typeof window.lockDossierSalaryDocs === 'function') {
        window.lockDossierSalaryDocs();
    }
    if (typeof adminTabCache === 'object' && adminTabCache) {
        delete adminTabCache['personal'];
        delete adminCacheTimestamps['personal'];
    }
    if (Array.isArray(globalRows) && currentTab === 'personal') {
        globalRows.forEach(r => {
            if (r && typeof r === 'object') {
                delete r.password;
                delete r['Ниво'];
                delete r['Базов бонус'];
                delete r['Основна заплата'];
            }
        });
    }

    if (currentTab === 'personal') {
        globalColumnFilters = {};
        const thead = document.getElementById('tableHead');
        if (thead) thead.innerHTML = '';
        if (typeof filterTable === 'function') filterTable();
    } else if (currentTab === 'salaries') {
        if (typeof renderSalariesTab === 'function') renderSalariesTab(false);
    }

    if (!silent && typeof Swal !== 'undefined') {
        Swal.fire({
            icon: 'success',
            title: '🔒 Финансите са заключени',
            text: 'Нивата, бонусите и ведомостта отново изискват ПИН.',
            timer: 1400,
            showConfirmButton: false
        });
    }
};

window.promptUnlockFinancePin = async function (actionLabel = 'Достъп до нива, бонуси и ведомост', forcePrompt = false) {
    if (!window.canViewFinance()) {
        if (typeof Swal !== 'undefined') {
            await Swal.fire({
                icon: 'warning',
                title: '🔒 Ограничен достъп',
                text: 'Вашият акаунт няма права за нива, бонуси и заплати.',
                confirmButtonColor: '#4338ca'
            });
        }
        return false;
    }
    if (!forcePrompt && window.isFinanceUnlocked()) return true;

    const { value: verified } = await Swal.fire({
        title: '🔐 Финансов ПИН / Парола',
        html: `
            <div style="font-size:0.9em; color:#475569; margin-bottom:10px;">
                ${typeof escapeHtml === 'function' ? escapeHtml(actionLabel) : String(actionLabel || '').replace(/[&<>"']/g, '')}
            </div>
            <input id="swalFinancePinInp" type="password" name="fin_pin_unlock" autocomplete="new-password" data-lpignore="true" placeholder="Въведете парола / ПИН..." class="swal2-input" style="margin:0; width:100%; box-sizing:border-box; text-align:center; font-size:1.25em; letter-spacing:4px; font-weight:800;">
        `,
        showCancelButton: true,
        confirmButtonText: '🔓 Отключи',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#4338ca',
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        didOpen: () => {
            const inp = document.getElementById('swalFinancePinInp');
            if (inp) {
                inp.focus();
                inp.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        Swal.clickConfirm();
                    }
                });
            }
        },
        preConfirm: async () => {
            const val = String(document.getElementById('swalFinancePinInp')?.value || '').trim();
            if (!val) {
                Swal.showValidationMessage('Моля, въведете финансовия ПИН / парола.');
                return false;
            }
            try {
                const { data, error } = await client.rpc('verify_finance_pin', { p_pin: val });
                if (error) {
                    const msg = String(error.message || '');
                    if (error.code === 'PGRST202' || error.code === '42883' || msg.includes('verify_finance_pin')) {
                        Swal.showValidationMessage('⚠️ Първо изпълнете SQL скрипта setup_finance_pin.sql в Supabase.');
                    } else {
                        Swal.showValidationMessage('Грешка при проверка: ' + msg);
                    }
                    return false;
                }
                if (data !== true) {
                    Swal.showValidationMessage('❌ Грешен ПИН / парола!');
                    return false;
                }
                return true;
            } catch (err) {
                Swal.showValidationMessage('Грешка при проверка: ' + (err.message || err));
                return false;
            }
        }
    });

    if (verified === true) {
        window.isFinancePinUnlocked = true;
        window.applyFinanceVisibilityGuards();
        return true;
    }
    return false;
};

window.openChangeFinancePinModal = async function () {
    if (!window.canChangeFinancePin()) {
        if (typeof Swal !== 'undefined') {
            Swal.fire('🔒 Ограничен достъп', 'Само оторизираните администратори могат да сменят финансовата парола.', 'warning');
        }
        return;
    }

    const res = await Swal.fire({
        title: '🔑 Смени финансова парола',
        width: 440,
        html: `
            <div style="text-align:left; font-size:0.9em; display:flex; flex-direction:column; gap:10px;">
                <div style="background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; border-radius:8px; padding:8px 10px; font-size:0.84em; font-weight:700;">
                    🛡️ Паролата се пази само като криптиран хеш в Supabase (не присъства никъде в кода).
                </div>
                <div>
                    <label style="font-weight:700; color:#334155; display:block; margin-bottom:4px;">Текуща финансова парола / ПИН:</label>
                    <input id="swalFinOldPin" type="password" name="fin_old_pin" autocomplete="current-password" data-lpignore="true" placeholder="••••••" class="swal2-input" style="margin:0; width:100%; box-sizing:border-box; padding:9px 12px; height:40px; font-size:1.05em;">
                </div>
                <div>
                    <label style="font-weight:700; color:#334155; display:block; margin-bottom:4px;">Нова парола / ПИН (поне 4 символа):</label>
                    <input id="swalFinNewPin1" type="password" name="fin_new_pin_1" autocomplete="new-password" data-lpignore="true" placeholder="Минимум 4 символа" class="swal2-input" style="margin:0; width:100%; box-sizing:border-box; padding:9px 12px; height:40px; font-size:1.05em;">
                </div>
                <div>
                    <label style="font-weight:700; color:#334155; display:block; margin-bottom:4px;">Повторете новата парола / ПИН:</label>
                    <input id="swalFinNewPin2" type="password" name="fin_new_pin_2" autocomplete="new-password" data-lpignore="true" placeholder="Повторете новата парола" class="swal2-input" style="margin:0; width:100%; box-sizing:border-box; padding:9px 12px; height:40px; font-size:1.05em;">
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '💾 Запази новата парола',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#0f766e',
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        didOpen: () => {
            const oldInp = document.getElementById('swalFinOldPin');
            const new1Inp = document.getElementById('swalFinNewPin1');
            const new2Inp = document.getElementById('swalFinNewPin2');
            if (oldInp) {
                oldInp.focus();
                oldInp.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        if (new1Inp) new1Inp.focus();
                    }
                });
            }
            if (new1Inp) {
                new1Inp.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        if (new2Inp) new2Inp.focus();
                    }
                });
            }
            if (new2Inp) {
                new2Inp.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        Swal.clickConfirm();
                    }
                });
            }
        },
        preConfirm: async () => {
            const oldPin = String(document.getElementById('swalFinOldPin')?.value || '').trim();
            const new1 = String(document.getElementById('swalFinNewPin1')?.value || '').trim();
            const new2 = String(document.getElementById('swalFinNewPin2')?.value || '').trim();

            if (!oldPin) {
                Swal.showValidationMessage('Въведете текущата финансова парола.');
                return false;
            }
            if (new1.length < 4) {
                Swal.showValidationMessage('Новата парола трябва да е поне 4 символа.');
                return false;
            }
            if (new1 !== new2) {
                Swal.showValidationMessage('Двете нови пароли не съвпадат!');
                return false;
            }

            try {
                const { data, error } = await client.rpc('change_finance_pin', {
                    p_old_pin: oldPin,
                    p_new_pin: new1
                });
                if (error) {
                    Swal.showValidationMessage('Грешка: ' + error.message);
                    return false;
                }
                if (!data || data.ok !== true) {
                    Swal.showValidationMessage('❌ ' + ((data && data.error) || 'Неуспешна промяна.'));
                    return false;
                }
                return true;
            } catch (err) {
                Swal.showValidationMessage('Грешка: ' + (err.message || err));
                return false;
            }
        }
    });

    if (res.isConfirmed && res.value === true) {
        Swal.fire({
            icon: 'success',
            title: '✅ Финансовата парола е сменена!',
            text: 'Новата парола влиза в сила веднага при следващо отключване.',
            timer: 2200,
            showConfirmButton: false
        });
    }
};

window.togglePersonnelFinanceColumns = async function () {
    if (!window.canViewFinance()) {
        if (typeof Swal !== 'undefined') {
            Swal.fire('🔒 Ограничен достъп', 'Вашият акаунт няма права за нива и бонуси.', 'warning');
        }
        return;
    }
    if (window.isPersonnelFinanceColumnsShown()) {
        window.lockFinanceAccess(true);
        return;
    }
    const ok = await window.promptUnlockFinancePin('Показване на колони „Ниво“ и „Базов бонус (€)“', true);
    if (!ok) return;
    window.isPersonnelFinanceVisible = true;
    globalColumnFilters = {};
    window.applyFinanceVisibilityGuards();
    if (typeof adminTabCache === 'object' && adminTabCache) {
        delete adminTabCache['personal'];
        delete adminCacheTimestamps['personal'];
    }
    if (currentTab === 'personal' && typeof loadCurrentTableData === 'function') {
        await loadCurrentTableData(true, false);
        return;
    }
    const thead = document.getElementById('tableHead');
    if (thead) thead.innerHTML = '';
    if (typeof filterTable === 'function') filterTable();
};

window.showViewerReadOnlyAlert = function () {
    if (typeof Swal !== 'undefined') {
        Swal.fire({
            icon: 'info',
            title: '👁️ Режим „Само преглед“',
            text: 'Вашият акаунт е с права само за четене (Viewer). Нямате права да добавяте, редактирате или изтривате данни.',
            confirmButtonColor: '#4338ca'
        });
    }
    return false;
};

function installViewerSupabaseGuard() {
    if (!client || client.__viewerGuardInstalled) return;
    client.__viewerGuardInstalled = true;

    const origFrom = client.from.bind(client);
    client.from = function (tableName) {
        const builder = origFrom(tableName);
        if (!window.isViewerMode() || !builder) return builder;

        const createBlockedChain = (errMessage) => {
            window.showViewerReadOnlyAlert();
            const errObj = { message: errMessage };
            const blockedRes = Promise.resolve({ data: null, error: errObj });
            const chain = {
                eq: () => chain,
                neq: () => chain,
                in: () => chain,
                ilike: () => chain,
                like: () => chain,
                is: () => chain,
                not: () => chain,
                or: () => chain,
                contains: () => chain,
                containedBy: () => chain,
                overlaps: () => chain,
                filter: () => chain,
                gte: () => chain,
                lte: () => chain,
                gt: () => chain,
                lt: () => chain,
                match: () => chain,
                order: () => chain,
                limit: () => chain,
                range: () => chain,
                select: () => chain,
                single: () => blockedRes,
                maybeSingle: () => blockedRes,
                then: (resolve, reject) => blockedRes.then(resolve, reject),
                catch: (reject) => blockedRes.catch(reject)
            };
            return chain;
        };

        const blockWrite = () => createBlockedChain('Режим само за преглед (Viewer): нямате права за редакция.');

        builder.insert = blockWrite;
        builder.update = blockWrite;
        builder.upsert = blockWrite;
        builder.delete = blockWrite;
        return builder;
    };

    if (typeof client.rpc === 'function') {
        const origRpc = client.rpc.bind(client);
        const READ_ONLY_ADMIN_RPCS = new Set(['verify_finance_pin', 'get_worker_pin_lock_statuses']);
        client.rpc = function (fnName, params, options) {
            if (window.isViewerMode() && !READ_ONLY_ADMIN_RPCS.has(String(fnName || '').trim())) {
                window.showViewerReadOnlyAlert();
                const errObj = { message: 'Режим само за преглед (Viewer): нямате права за изпълнение на RPC операции.' };
                const blockedRes = Promise.resolve({ data: null, error: errObj });
                const chain = {
                    eq: () => chain,
                    neq: () => chain,
                    in: () => chain,
                    ilike: () => chain,
                    like: () => chain,
                    is: () => chain,
                    not: () => chain,
                    or: () => chain,
                    contains: () => chain,
                    containedBy: () => chain,
                    overlaps: () => chain,
                    filter: () => chain,
                    gte: () => chain,
                    lte: () => chain,
                    gt: () => chain,
                    lt: () => chain,
                    match: () => chain,
                    order: () => chain,
                    limit: () => chain,
                    range: () => chain,
                    select: () => chain,
                    single: () => blockedRes,
                    maybeSingle: () => blockedRes,
                    then: (resolve, reject) => blockedRes.then(resolve, reject),
                    catch: (reject) => blockedRes.catch(reject)
                };
                return chain;
            }
            return origRpc(fnName, params, options);
        };
    }

    if (client.storage && typeof client.storage.from === 'function') {
        const origStorageFrom = client.storage.from.bind(client.storage);
        client.storage.from = function (bucketName) {
            const bucket = origStorageFrom(bucketName);
            if (!window.isViewerMode() || !bucket) return bucket;

            const blockStorage = () => {
                window.showViewerReadOnlyAlert();
                return Promise.resolve({ data: null, error: { message: 'Режим само за преглед (Viewer): нямате права за промяна на файлове.' } });
            };
            bucket.upload = blockStorage;
            bucket.update = blockStorage;
            bucket.remove = blockStorage;
            bucket.move = blockStorage;
            return bucket;
        };
    }

    if (client.functions && typeof client.functions.invoke === 'function') {
        const origInvoke = client.functions.invoke.bind(client.functions);
        client.functions.invoke = function (fnName, options) {
            if (window.isViewerMode()) {
                window.showViewerReadOnlyAlert();
                return Promise.resolve({ data: null, error: { message: 'Режим само за преглед (Viewer): нямате права за изпълнение на сървърни функции.' } });
            }
            return origInvoke(fnName, options);
        };
    }
}

async function detectAdminViewerRole(user) {
    let isViewer = false;
    try {
        const appRole = String(user?.app_metadata?.role || '').trim().toLowerCase();
        if (appRole === 'viewer') {
            isViewer = true;
        } else if (user && user.email) {
            const cleanEmail = String(user.email).trim().toLowerCase();
            const safeEmailLike = cleanEmail.replace(/[\\%_]/g, '\\$&');
            const { data, error } = await client
                .from('admin_roles')
                .select('role')
                .ilike('email', safeEmailLike)
                .limit(1);
            if (error) {
                console.warn('detectAdminViewerRole failed closed due to query error:', error);
                isViewer = true;
            } else if (data && data.length > 0 && String(data[0].role || '').trim().toLowerCase() === 'viewer') {
                isViewer = true;
            }
        }
    } catch (e) {
        console.warn('detectAdminViewerRole warning (failing closed):', e);
        isViewer = true;
    }

    window.isAdminViewer = isViewer;
    window.isFinancePinUnlocked = false;
    window.isPersonnelFinanceVisible = false;
    if (document.body) {
        document.body.classList.toggle('admin-viewer-mode', isViewer);
    }
    if (isViewer) {
        installViewerSupabaseGuard();
    }
    if (typeof window.applyFinanceVisibilityGuards === 'function') {
        window.applyFinanceVisibilityGuards();
    }
    return isViewer;
}

window.getAdminEmail = function () {
    if (currentAdminUser && currentAdminUser.email) {
        return String(currentAdminUser.email).trim();
    }
    return '';
};

window.getAdminDisplayName = function () {
    const email = window.getAdminEmail();
    const normEmail = email.toLowerCase();
    if (normEmail && window.adminNamesByEmail && window.adminNamesByEmail[normEmail]) {
        return window.adminNamesByEmail[normEmail];
    }
    const metaName = currentAdminUser && currentAdminUser.user_metadata
        ? (currentAdminUser.user_metadata.full_name || currentAdminUser.user_metadata.name || '')
        : '';
    if (metaName && String(metaName).trim()) {
        return String(metaName).trim();
    }
    return email || 'Администратор';
};

window.insertAdminAuditLog = async function (entry) {
    if (!entry) return;
    const actorName = window.getAdminDisplayName();
    const actorEmail = window.getAdminEmail();
    const newData = Object.assign({}, entry.new_data || {});
    if (!newData['Извършил']) {
        newData['Извършил'] = actorName;
    }

    const fullPayload = Object.assign({}, entry, {
        new_data: newData,
        changed_by: actorName,
        changed_by_email: actorEmail || null
    });

    try {
        const { error } = await client.from('audit_logs').insert([fullPayload]);
        if (error) {
            const msg = String(error.message || '').toLowerCase();
            if (msg.includes('changed_by') || msg.includes('schema cache') || msg.includes('column')) {
                const fallbackPayload = Object.assign({}, entry, { new_data: newData });
                await client.from('audit_logs').insert([fallbackPayload]);
            }
        }
    } catch (e) {
        console.warn('insertAdminAuditLog warning:', e);
    }
};

async function loadAdminNameDirectory() {
    try {
        const { data } = await client.from('personal').select('Имейл, Име');
        if (data && Array.isArray(data)) {
            const map = {};
            data.forEach(p => {
                const em = (p['Имейл'] || '').toLowerCase().trim();
                const nm = (p['Име'] || '').trim();
                if (em && nm) map[em] = nm;
            });
            window.adminNamesByEmail = map;
            if (currentAdminUser) {
                renderNavAuthArea(currentAdminUser);
            }
        }
    } catch (e) {
        console.warn('Could not load admin name directory:', e);
    }
}

window.onload = async () => {
    await initAdminAuth();
};

let _authSuccessInFlight = null;
let _authSuccessUserKey = null;

async function initAdminAuth() {
    try {
        // Слушател за промяна в състоянието на сесията
        if (client && client.auth) {
            client.auth.onAuthStateChange(async (event, session) => {
                if (event === 'SIGNED_OUT') {
                    currentAdminUser = null;
                    _authSuccessInFlight = null;
                    _authSuccessUserKey = null;
                    const app = document.getElementById('appContent');
                    if (app) app.style.display = 'none';
                    showAdminLoginModal();
                } else if (event === 'SIGNED_IN' && session && session.user) {
                    if (!currentAdminUser && !_authSuccessInFlight) {
                        await onAdminAuthSuccess(session.user);
                    }
                }
            });
        }

        // Проверка за съществуваща активна сесия
        const { data: { session }, error } = await client.auth.getSession();
        if (error) {
            console.warn('Supabase getSession warning:', error);
        }

        if (session && session.user) {
            await onAdminAuthSuccess(session.user);
        } else {
            showAdminLoginModal();
        }
    } catch (err) {
        console.error('Критична грешка при проверка на сесия:', err);
        showAdminLoginModal();
    }
}

async function onAdminAuthSuccess(user) {
    const userKey = user ? (user.id || user.email || 'anon') : 'anon';
    if (_authSuccessInFlight && _authSuccessUserKey === userKey) {
        return _authSuccessInFlight;
    }
    if (currentAdminUser && (currentAdminUser.id || currentAdminUser.email || 'anon') === userKey && isAppInitialized) {
        return;
    }

    _authSuccessUserKey = userKey;
    _authSuccessInFlight = (async () => {
        try {
            currentAdminUser = user;
            await detectAdminViewerRole(user);
            const app = document.getElementById('appContent');
            if (app) {
                app.style.display = 'block';
            }

            renderNavAuthArea(user);

            if (!isAppInitialized) {
                isAppInitialized = true;
                initializeApp();
            }
        } finally {
            _authSuccessInFlight = null;
            _authSuccessUserKey = null;
        }
    })();

    return _authSuccessInFlight;
}

function renderNavAuthArea(user) {
    const navAuth = document.getElementById('navAuthArea');
    if (!navAuth) return;
    const userEmail = (user && user.email) ? user.email : 'Администратор';
    const displayName = (typeof window.getAdminDisplayName === 'function') ? window.getAdminDisplayName() : userEmail;
    const viewerBadgeHtml = window.isViewerMode()
        ? `<span style="background: #ede9fe; color: #5b21b6; border: 1px solid #c4b5fd; padding: 3px 10px; border-radius: 9999px; font-size: 0.78rem; font-weight: 800; display: inline-flex; align-items: center; gap: 4px;" title="Акаунтът е само за преглед (Read-only)">👁️ Само преглед</span>`
        : '';
    navAuth.innerHTML = `
        ${viewerBadgeHtml}
        <div style="display: flex; align-items: center; gap: 8px; font-size: 0.82rem; background: #ffffff; border: 1px solid #e2e8f0; padding: 4px 10px; border-radius: 9999px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);" title="Влезли сте като: ${escapeHtml(displayName)} (${escapeHtml(userEmail)})">
            <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${window.isViewerMode() ? '#8b5cf6' : '#22c55e'};" title="Активна защитена сесия"></span>
            <span style="font-weight: 700; color: #334155; max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(displayName)}</span>
        </div>
        <button type="button" onclick="promptChangeAdminPassword()" class="btn-admin-pass-change" title="Смяна на паролата за вход в системата">
            <span>🔑</span> <span>Смени парола</span>
        </button>
        <button type="button" onclick="adminLogout()" class="btn-admin-logout" title="Изход от административния панел">
            <span>🚪</span> <span>Изход</span>
        </button>
    `;
    if (typeof window.applyFinanceVisibilityGuards === 'function') {
        window.applyFinanceVisibilityGuards();
    }
}

async function promptChangeAdminPassword() {
    const { value: formValues } = await Swal.fire({
        title: '🔑 Смяна на административна парола',
        html: `
            <div style="text-align: left; padding: 6px; font-family: inherit;">
                <p style="color: #64748b; font-size: 0.88rem; margin-top: 0; margin-bottom: 14px; line-height: 1.4;">
                    Въведете новата парола за вашия Supabase акаунт:
                </p>
                <div style="margin-bottom: 12px;">
                    <label style="display: block; font-size: 0.82rem; font-weight: 700; color: #334155; margin-bottom: 4px;">Нова парола:</label>
                    <input id="swalNewPass" type="password" placeholder="Минимум 6 символа" class="swal2-input" style="width: 100%; box-sizing: border-box; margin: 0; padding: 10px 12px; height: 42px; font-size: 0.95rem; border-radius: 8px;">
                </div>
                <div style="margin-bottom: 8px;">
                    <label style="display: block; font-size: 0.82rem; font-weight: 700; color: #334155; margin-bottom: 4px;">Повторете новата парола:</label>
                    <input id="swalConfirmPass" type="password" placeholder="Повторете паролата" class="swal2-input" style="width: 100%; box-sizing: border-box; margin: 0; padding: 10px 12px; height: 42px; font-size: 0.95rem; border-radius: 8px;">
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; margin-top: 10px; font-size: 0.76rem; color: #64748b;">
                    🛡️ Новата парола се записва незабавно в криптираната база на Supabase.
                </div>
            </div>
        `,
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: '💾 Запази новата парола',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#4338ca',
        showLoaderOnConfirm: true,
        didOpen: () => {
            const p1 = document.getElementById('swalNewPass');
            if (p1) p1.focus();
        },
        preConfirm: async () => {
            const p1 = document.getElementById('swalNewPass')?.value || '';
            const p2 = document.getElementById('swalConfirmPass')?.value || '';

            if (!p1 || p1.length < 6) {
                Swal.showValidationMessage('Паролата трябва да бъде поне 6 символа.');
                return false;
            }
            if (p1 !== p2) {
                Swal.showValidationMessage('Двете пароли не съвпадат!');
                return false;
            }

            try {
                const { error } = await client.auth.updateUser({ password: p1 });
                if (error) {
                    Swal.showValidationMessage('Грешка от Supabase: ' + error.message);
                    return false;
                }
                return true;
            } catch (err) {
                Swal.showValidationMessage('Грешка: ' + (err.message || err));
                return false;
            }
        }
    });

    if (formValues) {
        Swal.fire({
            icon: 'success',
            title: 'Паролата е сменена успешно!',
            text: 'При следващ вход използвайте новата парола.',
            confirmButtonColor: '#4338ca'
        });
    }
}

async function adminLogout() {
    const res = await Swal.fire({
        title: 'Изход от системата?',
        text: 'Сигурни ли сте, че искате да излезете от административния панел?',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: '🚪 Да, излез',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#dc2626',
        cancelButtonColor: '#64748b'
    });

    if (res.isConfirmed) {
        try {
            await client.auth.signOut();
        } catch (e) {
            console.error('Грешка при signOut:', e);
        }
        sessionStorage.clear();
        location.reload();
    }
}

function showAdminLoginModal() {
    const app = document.getElementById('appContent');
    if (app) app.style.display = 'none';

    const lastEmail = localStorage.getItem('last_admin_email') || '';

    Swal.fire({
        title: '🔐 AMCI Административен Вход',
        html: `
            <div style="text-align: left; padding: 8px 4px 4px 4px; font-family: inherit;">
                <p style="color: #64748b; font-size: 0.92rem; margin-top: 0; margin-bottom: 16px; line-height: 1.45;">
                    Въведете вашия административен <strong>Supabase</strong> акаунт (имейл и парола) за достъп до системата.
                </p>
                <div style="margin-bottom: 14px;">
                    <label style="display: block; font-size: 0.82rem; font-weight: 700; color: #334155; margin-bottom: 5px;">Имейл адрес:</label>
                    <input id="swalAdminEmail" type="email" autocomplete="username" value="${lastEmail.replace(/"/g, '&quot;')}" placeholder="admin@amci.bg" class="swal2-input" style="width: 100%; box-sizing: border-box; margin: 0; padding: 10px 12px; height: 44px; font-size: 0.95rem; border-radius: 8px;">
                </div>
                <div style="margin-bottom: 14px;">
                    <label style="display: block; font-size: 0.82rem; font-weight: 700; color: #334155; margin-bottom: 5px;">Парола:</label>
                    <input id="swalAdminPassword" type="password" autocomplete="current-password" placeholder="••••••••" class="swal2-input" style="width: 100%; box-sizing: border-box; margin: 0; padding: 10px 12px; height: 44px; font-size: 0.95rem; border-radius: 8px;">
                </div>
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; margin-top: 14px; font-size: 0.78rem; color: #64748b; line-height: 1.45;">
                    🛡️ <strong>Криптирана защита:</strong> Паролата се проверява директно през Supabase Auth. В изходния код вече няма твърдо зададени PIN кодове.
                </div>
            </div>
        `,
        focusConfirm: false,
        allowOutsideClick: false,
        allowEscapeKey: false,
        confirmButtonText: '🚀 ВХОД В СИСТЕМАТА',
        confirmButtonColor: '#4338ca',
        showCancelButton: false,
        showLoaderOnConfirm: true,
        didOpen: () => {
            const emailInput = document.getElementById('swalAdminEmail');
            const passInput = document.getElementById('swalAdminPassword');
            if (emailInput && emailInput.value) {
                if (passInput) passInput.focus();
            } else if (emailInput) {
                emailInput.focus();
            }

            [emailInput, passInput].forEach(inp => {
                if (inp) {
                    inp.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            Swal.clickConfirm();
                        }
                    });
                }
            });
        },
        preConfirm: async () => {
            const email = (document.getElementById('swalAdminEmail')?.value || '').trim();
            const password = document.getElementById('swalAdminPassword')?.value || '';

            if (!email) {
                Swal.showValidationMessage('Моля, въведете имейл адрес.');
                return false;
            }
            if (!password) {
                Swal.showValidationMessage('Моля, въведете парола.');
                return false;
            }

            try {
                const { data, error } = await client.auth.signInWithPassword({
                    email: email,
                    password: password
                });

                if (error) {
                    let msg = error.message;
                    if (msg === 'Invalid login credentials') {
                        msg = '❌ Грешен имейл или парола! Уверете се, че потребителят е създаден в Supabase Dashboard > Authentication > Users.';
                    } else if (msg.includes('Email not confirmed')) {
                        msg = '⚠️ Имейлът не е потвърден в Supabase (маркирайте "Auto Confirm" в Dashboard-а).';
                    }
                    Swal.showValidationMessage(msg);
                    return false;
                }

                if (!data || !data.user) {
                    Swal.showValidationMessage('Възникна грешка при автентикация. Опитайте отново.');
                    return false;
                }

                try {
                    localStorage.setItem('last_admin_email', email);
                } catch (e) { }

                return data.user;
            } catch (err) {
                Swal.showValidationMessage('Възникна грешка при връзка със сървъра: ' + (err.message || err));
                return false;
            }
        }
    }).then(async (result) => {
        if (result.isConfirmed && result.value) {
            await onAdminAuthSuccess(result.value);
            const Toast = Swal.mixin({
                toast: true,
                position: 'top-end',
                showConfirmButton: false,
                timer: 3000,
                timerProgressBar: true
            });
            Toast.fire({
                icon: 'success',
                title: `Успешен вход! Здравейте, ${result.value.email}`
            });
        }
    });
}

let globalActivePlansForDropdown = [];
let globalColumnFilters = {};

function initializeApp() {
    loadAdminNameDirectory();
    client.from('plan').select('id, "Вътрешно име"').in('Статус', ['Активен']).then(res => {
        if (res.data) globalActivePlansForDropdown = res.data;
    });
    buildNavbar(); loadCurrentTableData(); runInvisibleAutoCheckout(); loadFormDatalists();
    if (!window._autoCheckoutIntervalId) {
        window._autoCheckoutIntervalId = setInterval(() => {
            if (typeof runInvisibleAutoCheckout === 'function') runInvisibleAutoCheckout();
        }, 5 * 60 * 1000);
    }
    if (typeof window.initAdminRealtimeWatcher === 'function') window.initAdminRealtimeWatcher();
    if (typeof window.initMaterialOrders === 'function') window.initMaterialOrders();
    if (typeof window.initToolingRequests === 'function') window.initToolingRequests();
    if (typeof checkNewTerminalMaintenanceLogs === 'function') checkNewTerminalMaintenanceLogs();
}

function toggleAdminDropdown(dropdownId) {
    const target = document.getElementById(dropdownId);
    if (!target) return;
    const isOpen = target.classList.contains('open');
    document.querySelectorAll('.admin-dropdown.open').forEach(el => el.classList.remove('open'));
    if (!isOpen) {
        target.classList.add('open');
    }
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.admin-dropdown')) {
        document.querySelectorAll('.admin-dropdown.open').forEach(el => el.classList.remove('open'));
    }
});

window.cachedFactoryMachines = [
    { name: 'HAAS ST 10', code: '101' },
    { name: 'HAAS Mini Mill', code: '102' },
    { name: 'EMCO (стар)', code: '104' },
    { name: 'EMCOTURN E25', code: '105' },
    { name: 'Фреза Deckel', code: '106' },
    { name: 'Струг (УС 11.1)', code: '107' },
    { name: 'Струг голям', code: '108' },
    { name: 'Струг пресоване', code: '109' },
    { name: 'Универсален струг', code: '110' },
    { name: 'Шлайф (голям)', code: '111' },
    { name: 'Шлайф (нов)', code: '112' },
    { name: 'Хонинг', code: '113' },
    { name: 'Заточна Машина', code: '114' },
    { name: 'Голяма ножовка', code: '115' },
    { name: 'Средна (зелена) ножовка', code: '116' },
    { name: 'Малка (синя) ножовка', code: '117' },
    { name: 'Барабан', code: '118' },
    { name: 'Бобинажна машина', code: '208' },
    { name: 'Бобинажна+редачна', code: '209' },
    { name: 'Бобинажна машина статорна', code: '201' },
    { name: 'Бобиньорки', code: '202' },
    { name: 'Машина за навиване на ротори', code: '203' },
    { name: 'Машина за прахово боядисване', code: '204' },
    { name: 'Машина за пудрене', code: '205' },
    { name: 'Машина за търкане', code: '206' },
    { name: 'Мивка', code: '207' },
    { name: 'Монтаж 1', code: '301' },
    { name: 'Монтаж 1 МПР', code: '302' },
    { name: 'Монтаж 1 макари', code: '303' },
    { name: 'Монтаж 2', code: '304' },
    { name: 'Монтаж 2 + ТермоПреса', code: '305' }
];

async function loadFactoryMachinesList() {
    try {
        const macMap = new Map();
        const namesSeen = new Set();
        const makeMacKey = (name, code, room) => `${name.toLowerCase()}|${String(code || '').trim().toLowerCase()}|${String(room || '').trim().toLowerCase()}`;

        (window.cachedFactoryMachines || []).forEach(m => {
            if (m && m.name) {
                const name = m.name.trim();
                const code = m.code ? String(m.code).trim() : '';
                const room = m.room_number ? String(m.room_number).trim() : '';
                namesSeen.add(name.toLowerCase());
                macMap.set(makeMacKey(name, code, room), { name, code, room_number: room });
            }
        });

        const [machRes, routeRes] = await Promise.allSettled([
            client.from('factory_machines').select('name, code, room_number').order('name').order('code'),
            window.fetchAllAdminRows('marshruti', 'Машина')
        ]);

        if (machRes.status === 'fulfilled' && machRes.value && machRes.value.data) {
            machRes.value.data.forEach(m => {
                const name = String(m.name || '').trim();
                if (!name) return;
                const nameLower = name.toLowerCase();
                const code = m.code ? String(m.code).trim() : '';
                const room = m.room_number ? String(m.room_number).trim() : '';
                namesSeen.add(nameLower);

                // Replace un-roomed seed entry if matching same name & code (or uncoded seed)
                const seedKey = makeMacKey(name, code, '');
                if (room && macMap.has(seedKey)) {
                    macMap.delete(seedKey);
                }
                const uncodedSeedKey = makeMacKey(name, '', '');
                if (code && macMap.has(uncodedSeedKey)) {
                    macMap.delete(uncodedSeedKey);
                }

                const key = makeMacKey(name, code, room);
                macMap.set(key, { name, code, room_number: room });
            });
        }

        if (routeRes.status === 'fulfilled' && routeRes.value && routeRes.value.data) {
            routeRes.value.data.forEach(r => {
                const name = String(r['Машина'] || '').trim();
                if (name) {
                    const nameLower = name.toLowerCase();
                    if (!namesSeen.has(nameLower)) {
                        namesSeen.add(nameLower);
                        macMap.set(makeMacKey(name, '', ''), { name, code: '', room_number: '' });
                    }
                }
            });
        }

        window.cachedFactoryMachines = Array.from(macMap.values()).sort((a, b) =>
            a.name.localeCompare(b.name, 'bg') ||
            String(a.code || '').localeCompare(String(b.code || ''), 'bg') ||
            String(a.room_number || '').localeCompare(String(b.room_number || ''), 'bg')
        );

        const dl = document.getElementById('dl_machines');
        if (dl) {
            dl.innerHTML = '';
            window.cachedFactoryMachines.forEach(m => {
                const opt = document.createElement('option');
                opt.value = m.name;
                const extraParts = [];
                if (m.code) extraParts.push(`№ ${m.code}`);
                if (m.room_number) extraParts.push(`ст. ${m.room_number}`);
                if (extraParts.length > 0) opt.label = `${m.name} (${extraParts.join(', ')})`;
                dl.appendChild(opt);
            });
        }
    } catch (e) {
        console.warn('loadFactoryMachinesList warning:', e);
    }
}

function normalizeUtcIsoString(val) {
    let pVal = String(val || '').trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(pVal)) {
        pVal = pVal.replace(' ', 'T');
    }
    if (pVal.includes('T') && !pVal.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(pVal)) {
        return pVal + 'Z';
    }
    return pVal;
}

function loadFormDatalists() {
    window.fetchAllAdminRows('Номенклатура', '"ID Детайл", "Вътрешно име"').then(res => {
        if (res.data) {
            const dl = document.getElementById('dl_nomenklatura');
            if (dl) {
                dl.innerHTML = '';
                const seen = new Set();
                res.data.forEach(item => {
                    const code = String(item['ID Детайл'] || '').trim();
                    const name = String(item['Вътрешно име'] || '').trim();
                    if (code && !seen.has(code)) {
                        seen.add(code);
                        const opt = document.createElement('option');
                        opt.value = code;
                        if (name && name !== code) opt.label = `${name} (${code})`;
                        dl.appendChild(opt);
                    }
                });
            }
        }
    });

    loadFactoryMachinesList();
}

function exportCurrentTableToExcel() {
    if (currentTab === 'salaries' && typeof window.exportSalariesToExcel === 'function') {
        window.exportSalariesToExcel();
        return;
    }
    const config = tableConfigs[currentTab];
    if (!config) return;

    const rowsToExport = (currentRenderedRows && currentRenderedRows.length > 0) ? currentRenderedRows : globalRows;
    if (!rowsToExport || rowsToExport.length === 0) {
        Swal.fire({ icon: 'info', title: 'Няма данни за експорт', text: 'Текущата таблица е празна.' });
        return;
    }

    const exportData = rowsToExport.map(row => {
        const item = {};
        config.fields.forEach(f => {
            if ((f.hideOnAdd && f.name === 'id') || f.hideInTable || isPersonalFinanceFieldHidden(f)) return;
            let header = f.label || f.name;
            let val = row[f.name];
            if ((f.name === 'Време' || f.name === 'Дата' || f.name === 'Време Старт') && val) {
                try {
                    val = new Date(normalizeUtcIsoString(val)).toLocaleString('bg-BG');
                } catch (e) { }
            }
            item[header] = (val !== undefined && val !== null) ? val : '';
        });
        return item;
    });

    if (typeof XLSX === 'undefined') {
        Swal.fire('Грешка', 'Библиотеката SheetJS (XLSX) не е заредена.', 'error');
        return;
    }

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    const sheetName = config.label.replace(/[^а-яА-Яa-zA-Z0-9 ]/g, '').trim().substring(0, 31) || 'Data';
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    const nowLocal = new Date();
    const today = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
    const fileName = `IS_SYSTEM_${currentTab}_${today}.xlsx`;
    XLSX.writeFile(wb, fileName);

    const toast = Swal.mixin({
        toast: true,
        position: 'top-end',
        showConfirmButton: false,
        timer: 2500,
        timerProgressBar: true
    });
    toast.fire({
        icon: 'success',
        title: `Изтеглени ${exportData.length} записа в Excel`
    });
}

// ==========================================
// ⚡ ЛОКАЛНО КЕШИРАНЕ НА ТАБОВЕТЕ (СВЕТКАВИЧНО ПРЕВКЛЮЧВАНЕ)
// ==========================================
const adminTabCache = {};
const adminCacheTimestamps = {};
const ADMIN_CACHE_TTL_MS = 2.5 * 60 * 1000; // 2.5 минути валидност за по-статичните табове
const ADMIN_LIVE_NO_CACHE_TABS = new Set(['sklad_inventory', 'sklad']);

function hasAnyOpenAdminModal() {
    if (typeof Swal !== 'undefined' && Swal.isVisible()) return true;
    return Array.from(document.querySelectorAll('.modal-backdrop')).some(el => {
        const st = el.style && el.style.display;
        return st && st !== 'none';
    });
}

window.initAdminRealtimeWatcher = function () {
    if (window._adminRealtimeWatcherInit || typeof client === 'undefined' || typeof client.channel !== 'function') return;
    window._adminRealtimeWatcherInit = true;
    const LIVE_REFRESH_TABS = new Set(['sklad_inventory', 'sklad', 'otcheti', 'brak']);
    let refreshTimer = null;

    const scheduleInvalidateAndRefresh = (tabsToInvalidate, shouldAutoRefreshCurrent) => {
        (tabsToInvalidate || []).forEach(t => window.invalidateAdminCache(t));
        if (!shouldAutoRefreshCurrent || !LIVE_REFRESH_TABS.has(currentTab)) return;
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
            if (!LIVE_REFRESH_TABS.has(currentTab)) return;
            if (hasAnyOpenAdminModal() || (selectedIndices && selectedIndices.size > 0)) return;
            loadCurrentTableData(true, true);
        }, 350);
    };

    try {
        window._adminRealtimeChannel = client
            .channel('admin-live-sync')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'otcheti' }, (payload) => {
                const row = (payload && (payload.new || payload.old)) || {};
                const st = String(row['Статус'] || '').trim().toLowerCase();
                if (st === 'започната' || st === 'прекъсната') {
                    scheduleInvalidateAndRefresh(['otcheti'], currentTab === 'otcheti');
                } else {
                    scheduleInvalidateAndRefresh(['sklad_inventory', 'sklad', 'otcheti', 'brak', 'plan'], true);
                }
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory' }, () => {
                scheduleInvalidateAndRefresh(['sklad_inventory', 'plan'], currentTab === 'sklad_inventory');
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'sklad' }, () => {
                scheduleInvalidateAndRefresh(['sklad'], currentTab === 'sklad');
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'sklad_bufferi' }, () => {
                scheduleInvalidateAndRefresh(['sklad_inventory'], currentTab === 'sklad_inventory');
            })
            .subscribe();
    } catch (err) {
        console.warn('Admin realtime watcher init warning:', err);
    }
};

window.invalidateAdminCache = function (tabKey = null) {
    if (tabKey) {
        delete adminTabCache[tabKey];
        delete adminCacheTimestamps[tabKey];
    } else {
        Object.keys(adminTabCache).forEach(k => delete adminTabCache[k]);
        Object.keys(adminCacheTimestamps).forEach(k => delete adminCacheTimestamps[k]);
    }
    if (!tabKey || tabKey === 'workstations' || tabKey === 'marshruti') {
        if (typeof loadFactoryMachinesList === 'function') loadFactoryMachinesList();
    }
};

function buildNavbar() {
    const container = document.getElementById('tabsContainer'); container.innerHTML = '';
    Object.keys(tableConfigs).forEach(key => {
        if (tableConfigs[key].hiddenTab) return;
        const btn = document.createElement('button'); btn.className = `tab-btn ${key === currentTab ? 'active' : ''}`;
        btn.innerText = tableConfigs[key].label;
        btn.onclick = () => switchTab(key, key === currentTab);
        container.appendChild(btn);
    });
}

window.isOtchetiBrakOnly = false;

window.updateOtchetiBrakBtn = function () {
    const btn = document.getElementById('otchetiBrakFilterBtn');
    if (!btn) return;
    const isOtcheti = (currentTab === 'otcheti');
    btn.style.display = isOtcheti ? 'flex' : 'none';
    if (!isOtcheti) return;

    const brakRows = (globalRows || []).filter(r => String(r['Статус'] || '').trim().toLowerCase() === 'брак');
    const compBrakCount = brakRows.filter(r => String(r['Оператор'] || '').trim() === 'СИСТЕМА (Бракуван Компонент)').length;
    const mainBrakCount = brakRows.length - compBrakCount;
    const compSuffix = compBrakCount > 0 ? ` | +${compBrakCount} комп.` : '';
    if (window.isOtchetiBrakOnly) {
        btn.innerText = `📊 Покажи Всички (БРАК: ${mainBrakCount}${compSuffix})`;
        btn.style.background = '#dc2626';
        btn.style.color = '#ffffff';
        btn.style.border = '1.5px solid #b91c1c';
        btn.title = 'Върни пълния списък на отчетите';
    } else {
        btn.innerText = `🗑️ Само БРАК (${mainBrakCount})`;
        btn.style.background = '#fff1f2';
        btn.style.color = '#be123c';
        btn.style.border = '1.5px solid #fda4af';
        btn.title = `Филтрирай само бракуваните позиции (${mainBrakCount} бр. отчетен брак${compBrakCount > 0 ? ` + ${compBrakCount} вложени компонента` : ''})`;
    }
};

window.updatePersonnelHubSubtabs = function () {
    const bar = document.getElementById('personnelFinanceSubtabsBar');
    if (!bar) return;
    const inHub = (currentTab === 'personal' || currentTab === 'salaries');
    bar.style.display = inHub ? 'flex' : 'none';
    if (!inHub) return;

    const btnPers = document.getElementById('subTabBtnPersonal');
    const btnSal = document.getElementById('subTabBtnSalaries');
    if (btnPers) {
        const active = (currentTab === 'personal');
        btnPers.style.background = active ? '#4338ca' : '#f8fafc';
        btnPers.style.color = active ? '#ffffff' : '#475569';
        btnPers.style.border = active ? '1px solid #4338ca' : '1px solid #cbd5e1';
    }
    if (btnSal) {
        const active = (currentTab === 'salaries');
        btnSal.style.background = active ? '#15803d' : '#f8fafc';
        btnSal.style.color = active ? '#ffffff' : '#166534';
        btnSal.style.border = active ? '1px solid #15803d' : '1px solid #bbf7d0';
    }
};

window.toggleOtchetiBrakFilter = function () {
    if (currentTab !== 'otcheti') return;
    window.isOtchetiBrakOnly = !window.isOtchetiBrakOnly;
    if (typeof filterTable === 'function') filterTable();
};

async function switchTab(tabKey, force = false) {
    document.querySelectorAll('.admin-dropdown.open').forEach(el => el.classList.remove('open'));
    const isSameTab = (currentTab === tabKey);

    if (tabKey === 'salaries') {
        if (!window.canViewFinance()) {
            if (typeof Swal !== 'undefined') {
                Swal.fire('🔒 Ограничен достъп', 'Вашият акаунт няма права за модул „Заплати & Бонуси“.', 'warning');
            }
            return;
        }
        const keepUnlockedOnRefresh = isSameTab && force && window.isFinanceUnlocked();
        const keepUnlockedFromDossier = Boolean(window._transferFinancePinFromDossier && window.isFinanceUnlocked());
        window._transferFinancePinFromDossier = false;
        if (!keepUnlockedOnRefresh && !keepUnlockedFromDossier) {
            const ok = await window.promptUnlockFinancePin('Отваряне на модул „Заплати & Бонуси“', true);
            if (!ok) return;
        }
    } else {
        window._transferFinancePinFromDossier = false;
    }

    if (!isSameTab) {
        window.isPersonnelFinanceVisible = false;
        if (tabKey !== 'salaries') {
            window.isFinancePinUnlocked = false;
            if (typeof window.applyFinanceVisibilityGuards === 'function') {
                window.applyFinanceVisibilityGuards();
            }
        }
    }

    if (!isSameTab) {
        window.isOtchetiBrakOnly = false;
        currentRenderedRows = [];
    }
    currentTab = tabKey; buildNavbar(); document.getElementById('searchInput').value = '';
    selectedIndices.clear(); updateMassActionBar();
    globalColumnFilters = {}; document.getElementById('tableHead').innerHTML = '';

    const config = tableConfigs[tabKey]; const addBtn = document.getElementById('addNewBtn');
    const pdfBtn = document.getElementById('pdfBtn'); const mrpBtn = document.getElementById('mrpBtn'); const transBtn = document.getElementById('transformResolverBtn'); const sidebar = document.getElementById('personnelSidebar');
    const syncMacBtn = document.getElementById('syncMachinesBtn');
    const toolReqBtn = document.getElementById('toolingRequestsBtn');
    const matOrdersBtn = document.getElementById('materialOrdersBtn');
    const monthlyDeficitBtn = document.getElementById('monthlyDeficitBtn');
    const locCheckBtn = document.getElementById('silentLocationCheckBtn');
    const locHistBtn = document.getElementById('locationHistoryBtn');

    addBtn.innerText = `➕ Нов запис в ${config.label.replace(/[^а-яА-Я ]/g, '').trim()}`;
    const viewerMode = window.isViewerMode();
    addBtn.style.display = (!viewerMode && (!config.readOnlyTab || tabKey === 'sklad_inventory')) ? 'flex' : 'none';
    if (pdfBtn) pdfBtn.style.display = (!viewerMode && tabKey === 'plan') ? 'flex' : 'none';
    if (mrpBtn) mrpBtn.style.display = (tabKey === 'sklad' || tabKey === 'porachki') ? 'flex' : 'none';
    if (matOrdersBtn) matOrdersBtn.style.display = (tabKey === 'sklad') ? 'flex' : 'none';
    if (monthlyDeficitBtn) monthlyDeficitBtn.style.display = (tabKey === 'sklad') ? 'flex' : 'none';
    if (transBtn) transBtn.style.display = (!viewerMode && tabKey === 'sklad_inventory') ? 'flex' : 'none';
    if (syncMacBtn) syncMacBtn.style.display = (!viewerMode && tabKey === 'workstations') ? 'flex' : 'none';
    if (toolReqBtn) toolReqBtn.style.display = (tabKey === 'tooling_sklad') ? 'flex' : 'none';
    if (locCheckBtn) locCheckBtn.style.display = (!viewerMode && tabKey === 'chekiraniya') ? 'flex' : 'none';
    if (locHistBtn) locHistBtn.style.display = (tabKey === 'chekiraniya') ? 'flex' : 'none';

    // Тук прехвърлихме показването на папките само когато сме в менюто Персонал
    if (tabKey === 'personal') { sidebar.style.display = 'block'; loadPersonnelSidebar(); } else { sidebar.style.display = 'none'; }
    const probiContainer = document.getElementById('probiContainer');
    if (probiContainer) { probiContainer.style.display = (tabKey === 'probi') ? 'block' : 'none'; }
    const audit3sContainer = document.getElementById('audit3sContainer');
    if (audit3sContainer) { audit3sContainer.style.display = (tabKey === 'audit_3s') ? 'block' : 'none'; }
    const roomsContainer = document.getElementById('roomsInventoryContainer');
    if (roomsContainer) { roomsContainer.style.display = (tabKey === 'rooms_inventory') ? 'block' : 'none'; }
    const salariesContainer = document.getElementById('salariesContainer');
    if (salariesContainer) { salariesContainer.style.display = (tabKey === 'salaries') ? 'block' : 'none'; }
    if (tabKey === 'probi') {
        addBtn.style.display = viewerMode ? 'none' : 'flex';
        addBtn.innerText = '➕ Нова Проба';
        addBtn.onclick = () => { if (typeof openCreateProbaModal === 'function') openCreateProbaModal(); };
    } else if (tabKey === 'equipment_protocols') {
        addBtn.style.display = viewerMode ? 'none' : 'flex';
        addBtn.innerText = '🦺 Нов Протокол за Зачисляване';
        addBtn.onclick = () => { if (typeof openCreateEquipmentProtocolModal === 'function') openCreateEquipmentProtocolModal(); };
    } else {
        addBtn.onclick = () => openAddModal();
    }
    const exportExcelBtn = document.getElementById('exportExcelBtn');
    if (exportExcelBtn) {
        exportExcelBtn.style.display = (tabKey === 'salaries' || tabKey === 'probi' || tabKey === 'audit_3s' || tabKey === 'rooms_inventory') ? 'none' : 'flex';
    }
    if (typeof window.updatePersonnelHubSubtabs === 'function') {
        window.updatePersonnelHubSubtabs();
    }
    if (typeof window.updatePersonnelFinanceToolbarBtn === 'function') {
        window.updatePersonnelFinanceToolbarBtn();
    }
    if (typeof window.updateOtchetiBrakBtn === 'function') {
        window.updateOtchetiBrakBtn();
    }
    loadCurrentTableData(force || isSameTab);
}

function toggleSelectAll(event) {
    const isChecked = event.target.checked; const checkboxes = document.querySelectorAll('.row-cb');
    checkboxes.forEach(cb => { cb.checked = isChecked; const idx = parseInt(cb.dataset.index); if (isChecked) selectedIndices.add(idx); else selectedIndices.delete(idx); });
    updateMassActionBar();
}

function toggleRowSelection(event, trueIndex) {
    if (event.target.checked) selectedIndices.add(trueIndex); else selectedIndices.delete(trueIndex);
    const allCheckbox = document.getElementById('selectAllCb');
    if (allCheckbox) { const visibleCheckboxes = document.querySelectorAll('.row-cb'); const allChecked = Array.from(visibleCheckboxes).every(cb => cb.checked); allCheckbox.checked = visibleCheckboxes.length > 0 && allChecked; }
    updateMassActionBar();
}

function updateMassActionBar() {
    const bar = document.getElementById('massActionBar'); const text = document.getElementById('massActionText');
    if (selectedIndices.size > 0 && !tableConfigs[currentTab].readOnlyTab) { text.innerText = `Маркирани: ${selectedIndices.size} записа`; bar.style.display = 'flex'; } else { bar.style.display = 'none'; }
}

async function deleteSelectedItems() {
    if (window.isViewerMode()) return window.showViewerReadOnlyAlert();
    const config = tableConfigs[currentTab]; const count = selectedIndices.size;
    const res = await Swal.fire({ title: `Изтриване на ${count} записа?`, text: "Това действие е безвъзвратно!", icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', confirmButtonText: 'Да, изтрий всички!', cancelButtonText: 'Отказ' });
    if (res.isConfirmed) {
        try {
            Swal.fire({ title: 'Изтриване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            if (!config || !config.key) {
                Swal.fire('Грешка', 'Липсва конфигурация за ключ на таблицата.', 'error');
                return;
            }
            const keysToDelete = Array.from(selectedIndices)
                .map(idx => (globalRows[idx] ? globalRows[idx][config.key] : undefined))
                .filter(k => k !== undefined && k !== null && k !== '');
            if (keysToDelete.length === 0) {
                Swal.fire('Внимание', 'Няма валидни записи за изтриване.', 'warning');
                return;
            }
            const { error } = await client.from(config.table).delete().in(config.key, keysToDelete);
            if (error) throw error;
            selectedIndices.clear(); updateMassActionBar();
            if (window.invalidateAdminCache) window.invalidateAdminCache();
            Swal.fire({ icon: 'success', title: 'Изтрити!', timer: 1500, showConfirmButton: false }); loadCurrentTableData(true);
        } catch (err) { Swal.fire('Грешка', err.message, 'error'); }
    }
}

async function loadCurrentTableData(forceRefresh = false, silent = false) {
    const config = tableConfigs[currentTab];
    if (!silent) {
        selectedIndices.clear(); updateMassActionBar();
    }
    const requestedTab = currentTab;
    const loadSeq = (window._adminLoadTableSeq = (window._adminLoadTableSeq || 0) + 1);
    try {
        ['probiContainer', 'audit3sContainer', 'salariesContainer', 'roomsInventoryContainer'].forEach(cid => {
            const el = document.getElementById(cid);
            if (el) el.style.display = 'none';
        });

        if (currentTab === 'probi') {
            document.getElementById('mainTable').style.display = 'none';
            document.getElementById('tableHead').innerHTML = '';
            document.getElementById('loadingLayout').style.display = 'none';
            const probiContainer = document.getElementById('probiContainer');
            if (probiContainer) probiContainer.style.display = 'block';
            if (typeof renderProbiTab === 'function') renderProbiTab(forceRefresh);
            return;
        }
        if (currentTab === 'audit_3s') {
            document.getElementById('mainTable').style.display = 'none';
            document.getElementById('tableHead').innerHTML = '';
            document.getElementById('loadingLayout').style.display = 'none';
            const audit3sContainer = document.getElementById('audit3sContainer');
            if (audit3sContainer) audit3sContainer.style.display = 'block';
            if (typeof render3sTab === 'function') render3sTab(forceRefresh);
            return;
        }
        if (currentTab === 'rooms_inventory') {
            document.getElementById('mainTable').style.display = 'none';
            document.getElementById('tableHead').innerHTML = '';
            document.getElementById('loadingLayout').style.display = 'none';
            const addNewBtn = document.getElementById('addNewBtn');
            if (addNewBtn) addNewBtn.style.display = 'none';
            const roomsContainer = document.getElementById('roomsInventoryContainer');
            if (roomsContainer) roomsContainer.style.display = 'block';
            if (typeof renderRoomsTab === 'function') renderRoomsTab(forceRefresh);
            return;
        }
        if (currentTab === 'salaries') {
            document.getElementById('mainTable').style.display = 'none';
            document.getElementById('tableHead').innerHTML = '';
            document.getElementById('loadingLayout').style.display = 'none';
            const addNewBtn = document.getElementById('addNewBtn');
            if (addNewBtn) addNewBtn.style.display = 'none';
            const salariesContainer = document.getElementById('salariesContainer');
            if (salariesContainer) salariesContainer.style.display = 'block';
            if (typeof renderSalariesTab === 'function') renderSalariesTab(forceRefresh);
            return;
        }
        const archiveToolbar = document.getElementById('archiveToolbar');
        if (archiveToolbar) archiveToolbar.style.display = (currentTab === 'archives') ? 'flex' : 'none';

        if (currentTab === 'archives') {
            document.getElementById('mainTable').style.display = 'table';
            document.getElementById('loadingLayout').style.display = 'none';
            if (typeof renderArchivesTab === 'function') renderArchivesTab();
            return;
        }

        // ⚡ Бърз път: Проверка за валиден локален кеш (без кеш за живите складови табове)
        const now = Date.now();
        const bypassCache = forceRefresh || ADMIN_LIVE_NO_CACHE_TABS.has(currentTab);
        if (!bypassCache && adminTabCache[currentTab] && (now - (adminCacheTimestamps[currentTab] || 0) < ADMIN_CACHE_TTL_MS)) {
            document.getElementById('loadingLayout').style.display = 'none';
            document.getElementById('mainTable').style.display = 'table';
            globalRows = adminTabCache[currentTab];
            filterTable();
            return;
        }

        if (!silent) {
            document.getElementById('loadingLayout').style.display = 'block';
            document.getElementById('mainTable').style.display = 'none';
        }

        let query;
        let otchetiPlanPromise = null;
        if (currentTab === 'sklad_inventory') {
            query = client.from('plan').select('id').limit(1); // dummy query
        } else {
            const selectCols = (currentTab === 'otcheti')
                ? 'id, "ID План", "ID Детайл", "Операция", "Количество", "Статус", "Оператор", "Време Старт", "Дата"'
                : (currentTab === 'personal' && !window.isFinanceUnlocked())
                    ? 'id, "Имейл", "Име", "Длъжност", "Статус"'
                    : '*';
            let extraFilter = null;
            let orderBy = null;
            if (currentTab === 'otcheti') {
                orderBy = [{ column: 'Дата', ascending: false }, { column: 'id', ascending: false }];
                otchetiPlanPromise = window.fetchAllAdminRows('plan', 'id, "Вътрешно име", "Месец", "Година"');
            } else if (currentTab === 'brak') {
                extraFilter = q => q.eq('Статус', 'Брак');
                orderBy = [{ column: 'Дата', ascending: false }, { column: 'id', ascending: false }];
            } else if (currentTab === 'chekiraniya') {
                orderBy = { column: 'Време', ascending: false };
            } else if (currentTab === 'equipment_protocols') {
                orderBy = { column: 'created_at', ascending: false };
            }
            query = window.fetchAllAdminRows(config.table, selectCols, extraFilter, orderBy);
        }
        const [{ data, error }, otchetiPlanRes] = await Promise.all([
            query,
            otchetiPlanPromise || Promise.resolve(null)
        ]);
        if (error) throw error;
        let rows = data || [];
        if (currentTab === 'plan') {
            const [nomRes, routeRes, otchetiRes, invRes] = await Promise.all([
                window.fetchAllAdminRows('Номенклатура', '*'),
                window.fetchAllAdminRows('marshruti', '*'),
                window.fetchAllAdminRows('otcheti', '"id", "ID План", "ID Детайл", "Операция", "Количество", "Статус", "Дата"', q => q.in('Статус', ['Отчетено', 'Готов продукт', 'Изпратено'])),
                window.fetchAllAdminRows('inventory', '*')
            ]);

            if (routeRes.error) throw routeRes.error;
            if (otchetiRes.error) throw otchetiRes.error;
            if (invRes.error) throw invRes.error;
            const nomMap = {};
            if (!nomRes.error && nomRes.data) {
                nomRes.data.forEach(n => {
                    if (n['Вътрешно име']) nomMap[String(n['Вътрешно име']).trim().toLowerCase()] = n['ID Детайл'];
                    if (n['ID Детайл']) nomMap[String(n['ID Детайл']).trim().toLowerCase()] = n['ID Детайл'];
                });
                rows.forEach(r => {
                    const keyLower = String(r['Вътрешно име'] || '').trim().toLowerCase();
                    r['ID Детайл'] = nomMap[keyLower] || r['Вътрешно име'];
                });
            }

            // Build route map & find last operation per detail
            const routesByCode = {};
            (routeRes?.data || []).forEach(m => {
                let c = String(m['Код на детайла'] || '').trim().toLowerCase();
                if (!routesByCode[c]) routesByCode[c] = [];
                routesByCode[c].push(m);
            });
            const lastOpByCode = {};
            Object.keys(routesByCode).forEach(c => {
                let list = routesByCode[c];
                list.sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
                lastOpByCode[c] = String(list[list.length - 1]['Име на операция'] || '').trim().toLowerCase();
            });

            // Packaging map & unshipped reserved quantities
            const packMap = {};
            const totalUnshippedPackedByCode = {};
            const packedByPlanAndCode = {};
            (otchetiRes?.data || []).forEach(p => {
                let op = String(p['Операция'] || '');
                let opLower = op.trim().toLowerCase();
                let stLower = String(p['Статус'] || '').trim().toLowerCase();
                let pId = String(p['ID План'] || '').trim();
                let codeUpper = String(p['ID Детайл'] || '').trim().toUpperCase();
                let codeLower = codeUpper.toLowerCase();
                let pQty = parseFloat(p['Количество']) || 0;

                if (stLower === 'отчетено' && opLower.startsWith('опаковане') && pQty > 0) {
                    totalUnshippedPackedByCode[codeLower] = (totalUnshippedPackedByCode[codeLower] || 0) + pQty;
                    if (pId) {
                        let pkKey = pId + '_' + codeLower;
                        packedByPlanAndCode[pkKey] = (packedByPlanAndCode[pkKey] || 0) + pQty;
                    }
                }

                if (/Опаковане - Кашон №/i.test(op)) {
                    let key = pId + '_' + codeUpper;
                    if (!packMap[key]) packMap[key] = {};
                    let boxMatch = op.match(/Опаковане - Кашон №\s*(.+)/i);
                    let boxNum = boxMatch ? boxMatch[1] : '?';
                    packMap[key][boxNum] = (packMap[key][boxNum] || 0) + pQty;
                }
            });

            // Inventory Finished Products map
            const invGpByCode = {};
            (invRes?.data || []).forEach(inv => {
                let c = String(inv['ID Детайл']).trim().toLowerCase();
                let op = String(inv['Операция']).trim().toLowerCase();
                if (op === 'готов продукт' || op === 'готов детайл') {
                    let q = parseFloat(inv['Количество']) || parseFloat(inv['Общо']) || 0;
                    invGpByCode[c] = (invGpByCode[c] || 0) + q;
                }
            });

            const bgMonthMap = {
                'януари': 0, 'февруари': 1, 'март': 2, 'април': 3, 'май': 4, 'юни': 5,
                'юли': 6, 'август': 7, 'септември': 8, 'октомври': 9, 'ноември': 10, 'декември': 11
            };

            const unpackedClaimedByCode = {};
            const rowsAsc = [...rows].sort((a, b) => parseInt(a.id || 0) - parseInt(b.id || 0));

            // Подготвяме оставащо количество за разпределяне по производствени отчети (без Опаковане!)
            const prodReports = (otchetiRes?.data || []).map(p => {
                const pOp = String(p['Операция'] || '').trim().toLowerCase();
                const pQty = parseFloat(p['Количество']) || 0;
                const pPlanRaw = String(p['ID План'] || '').trim();
                const pPlanIds = pPlanRaw ? pPlanRaw.split(',').map(s => s.trim()).filter(Boolean) : [];
                return {
                    row: p,
                    opLower: pOp,
                    isPacking: pOp.startsWith('опаковане'),
                    codeLower: String(p['ID Детайл'] || '').trim().toLowerCase(),
                    planRaw: pPlanRaw,
                    planRawLower: pPlanRaw.toLowerCase(),
                    planIds: pPlanIds,
                    remQty: pQty > 0 ? pQty : 0
                };
            }).filter(pr => pr.remQty > 0 && !pr.isPacking);

            rowsAsc.forEach(r => {
                let key = String(r.id).trim() + '_' + String(r['ID Детайл']).trim().toUpperCase();
                if (packMap[key]) {
                    let boxTexts = Object.keys(packMap[key]).map(b => `${escapeHtml(packMap[key][b])} бр в кашон № ${escapeHtml(b)}`);
                    r['__packaged_info'] = ` <span style="color:#d97706; font-size:0.85em; font-weight:bold;">(${boxTexts.join(', ')})</span>`;
                    r['__total_packed'] = Object.values(packMap[key]).reduce((a, b) => a + b, 0);
                }

                let planIdStr = String(r.id || '').trim();
                let code = String(r['ID Детайл'] || '').trim().toLowerCase();
                let name = String(r['Вътрешно име'] || '').trim().toLowerCase();
                let targetQty = parseFloat(r['Целево количество']) || 0;
                let planMonth = String(r['Месец'] || '').trim().toLowerCase();
                let planMonthIdx = bgMonthMap[planMonth];
                let planYear = parseInt(r['Година']) || 0;
                let planPeriodLower = (planMonth && planYear) ? `${planMonth} ${planYear}` : '';
                let lastOp = lastOpByCode[code] || lastOpByCode[name] || '';

                let reportedDone = 0;
                prodReports.forEach(pr => {
                    if (pr.remQty <= 0) return;
                    const p = pr.row;
                    if (pr.codeLower !== code && pr.codeLower !== name) return;

                    let isCompletionOp = false;
                    if (lastOp && pr.opLower === lastOp) {
                        isCompletionOp = true;
                    } else if (pr.opLower === 'готов продукт' || pr.opLower === 'готов детайл') {
                        isCompletionOp = true;
                    } else if (!lastOp && (pr.opLower.includes('сглобяване') || pr.opLower.includes('монтаж'))) {
                        isCompletionOp = true;
                    }
                    if (!isCompletionOp) return;

                    let matchesPlan = false;
                    if (planIdStr && pr.planIds.includes(planIdStr)) {
                        matchesPlan = true;
                    } else if (planPeriodLower && pr.planRawLower === planPeriodLower) {
                        matchesPlan = true;
                    } else if (!pr.planRaw || pr.planRawLower === 'null') {
                        if (p['Дата']) {
                            let d = new Date(normalizeUtcIsoString(p['Дата']));
                            let repYear = d.getFullYear();
                            let repMonthIdx = d.getMonth();
                            if ((planYear === 0 || repYear === planYear) && (planMonthIdx === undefined || repMonthIdx === planMonthIdx)) {
                                matchesPlan = true;
                            }
                        } else {
                            matchesPlan = true;
                        }
                    }

                    if (!matchesPlan) return;

                    const isMultiPlanReport = pr.planIds.length > 1 || (!pr.planIds.includes(planIdStr) && (planPeriodLower && pr.planRawLower === planPeriodLower || !pr.planRaw || pr.planRawLower === 'null'));
                    if (isMultiPlanReport) {
                        const need = Math.max(0, targetQty - reportedDone);
                        if (need > 0) {
                            const take = Math.min(need, pr.remQty);
                            reportedDone += take;
                            pr.remQty -= take;
                        }
                    } else {
                        reportedDone += pr.remQty;
                        pr.remQty = 0;
                    }
                });

                let planPacked = packedByPlanAndCode[planIdStr + '_' + code] || 0;

                r['__directReportedDone'] = reportedDone;
                r['__planPacked'] = planPacked;
                r['__codeLower'] = code;
                r['__targetQty'] = targetQty;
                r['__lastOp'] = lastOp;

                let st = String(r['Статус'] || '').trim().toLowerCase();
                if (!st.includes('изпратен') && reportedDone > planPacked) {
                    unpackedClaimedByCode[code] = (unpackedClaimedByCode[code] || 0) + (reportedDone - planPacked);
                }
            });

            // Изчисляваме свободните готови бройки (Общо в склад - Запазени в кашони - Неопаковани по активни/завършени планове)
            const freeInvGpByCode = {};
            Object.keys(invGpByCode).forEach(c => {
                freeInvGpByCode[c] = Math.max(0, (invGpByCode[c] || 0) - (totalUnshippedPackedByCode[c] || 0) - (unpackedClaimedByCode[c] || 0));
            });

            rowsAsc.forEach(r => {
                let code = r['__codeLower'];
                let targetQty = r['__targetQty'];
                let reportedDone = r['__directReportedDone'];
                let planPacked = r['__planPacked'] || 0;
                let st = String(r['Статус'] || '').trim().toLowerCase();

                // Опаковането НЕ променя Изработени; ако физическите бройки в склада са налични (вкл. опаковани за самия план), попълваме недостига над директните отчети
                if (reportedDone < targetQty && !st.includes('изпратен')) {
                    let need = targetQty - reportedDone;
                    const ownPackedInInv = Math.max(0, Math.min(planPacked, invGpByCode[code] || 0) - reportedDone);
                    if (ownPackedInInv > 0) {
                        const takeOwn = Math.min(need, ownPackedInInv);
                        reportedDone += takeOwn;
                        need -= takeOwn;
                    }
                    if (need > 0 && freeInvGpByCode[code] > 0) {
                        let alloc = Math.min(need, freeInvGpByCode[code]);
                        reportedDone += alloc;
                        freeInvGpByCode[code] -= alloc;
                    }
                }

                let actualDone = reportedDone;
                if ((st === 'завършен' || st.includes('изпратен')) && actualDone === 0) {
                    actualDone = targetQty;
                }

                let remain = Math.max(0, targetQty - actualDone);
                let pct = targetQty > 0 ? Math.round((actualDone / targetQty) * 100) : (actualDone > 0 ? 100 : 0);

                r['__doneQty'] = actualDone;
                r['__remainQty'] = remain;
                r['__pct'] = pct;
                r['produced_info'] = `${actualDone} / ${remain}`;
                r['progress_bar'] = `${pct}%`;
            });

            rows.sort((a, b) => {
                const statusWeight = (status) => {
                    let s = String(status || '').trim().toLowerCase();
                    if (s.includes('изпратен') || s.includes('завършен') || s.includes('опакован')) return 1;
                    return 0;
                };
                let weightA = statusWeight(a['Статус']);
                let weightB = statusWeight(b['Статус']);
                if (weightA !== weightB) return weightA - weightB;
                return parseInt(b.id || 0) - parseInt(a.id || 0);
            });

        } else if (currentTab === 'otcheti') {
            const planRes = otchetiPlanRes || await window.fetchAllAdminRows('plan', 'id, "Вътрешно име", "Месец", "Година"');
            if (planRes && !planRes.error && planRes.data) {
                const planMap = {};
                planRes.data.forEach(p => {
                    let m = (p['Месец'] && p['Година']) ? `${p['Месец']} ${p['Година']}` : '';
                    planMap[p.id] = m ? `${m} (${p['Вътрешно име']})` : p['Вътрешно име'];
                });
                rows.forEach(r => {
                    if (r._rawPlanId === undefined) r._rawPlanId = r['ID План'];
                    const rawPid = r['ID План'];
                    if (rawPid) {
                        const rawStr = String(rawPid).trim();
                        if (planMap[rawStr]) {
                            r['ID План'] = planMap[rawStr];
                        } else if (rawStr.includes(',')) {
                            const mappedParts = rawStr.split(',').map(part => {
                                const k = part.trim();
                                return planMap[k] || k;
                            });
                            r['ID План'] = mappedParts.join(', ');
                        }
                    }
                });
            }
        } else if (currentTab === 'sklad_inventory') {
            rows = await computeSkladData();
        } else if (currentTab === 'chekiraniya') {
            // 📍 Автоматична синхронизация на успешни проверки от location_ping_requests, ако липсват в chekiraniya
            if (typeof window.isViewerMode !== 'function' || !window.isViewerMode()) {
                try {
                    await runWithChekiraniyaPingSyncLock(async () => {
                        const pingRes = await window.fetchAllAdminRows(
                            'location_ping_requests',
                            '*',
                            q => q.eq('status', 'SUCCESS'),
                            { column: 'created_at', ascending: false }
                        );
                        const successfulPings = (pingRes && pingRes.data) ? pingRes.data : [];

                        if (successfulPings.length > 0) {
                            const toInsert = [];
                            successfulPings.forEach(sp => {
                                const pingTime = sp.responded_at || sp.created_at;
                                const pingEmail = (sp.worker_email || '').toLowerCase().trim();
                                const pingMs = new Date(normalizeUtcIsoString(pingTime)).getTime();
                                const exists = rows.some(r =>
                                    r['Действие'] === 'Проверка локация' &&
                                    (r['Имейл'] || '').toLowerCase().trim() === pingEmail &&
                                    Math.abs(new Date(normalizeUtcIsoString(r['Време'])).getTime() - pingMs) < 120000
                                );
                                if (!exists) {
                                    const coords = (sp.result_lat && sp.result_lng) ? `${sp.result_lat},${sp.result_lng}` : 'Няма GPS';
                                    toInsert.push({
                                        "Имейл": sp.worker_email,
                                        "Действие": "Проверка локация",
                                        "Време": pingTime,
                                        "Локация": coords,
                                        "Бележка": sp.result_note || (sp.result_distance !== null ? `В обекта (~${sp.result_distance}м)` : 'В обекта')
                                    });
                                }
                            });

                            if (toInsert.length > 0) {
                                const { data: insertedRows, error: syncChkErr } = await client.from('chekiraniya').insert(toInsert).select();
                                if (syncChkErr) {
                                    console.warn('chekiraniya auto-sync insert error:', syncChkErr);
                                } else if (insertedRows && insertedRows.length > 0) {
                                    rows = [...insertedRows, ...rows];
                                    rows.sort((a, b) => new Date(normalizeUtcIsoString(b['Време'])) - new Date(normalizeUtcIsoString(a['Време'])));
                                }
                            }
                        }
                    });
                } catch (syncErr) {
                    console.warn('Sync location pings error:', syncErr);
                }
            }

            const { data: persData } = await client.from('personal').select('Имейл, Име');
            if (persData) {
                const pMap = {};
                persData.forEach(p => { if (p['Имейл']) pMap[p['Имейл'].toLowerCase().trim()] = p['Име']; });
                rows.forEach(r => {
                    if (!r['Име'] && r['Имейл'] && pMap[r['Имейл'].toLowerCase().trim()]) {
                        r['Име'] = pMap[r['Имейл'].toLowerCase().trim()];
                    }
                });
            }
        }

        if (currentTab === 'sklad') {
            const nomRes = await window.fetchAllAdminRows('Номенклатура', '*');
            if (!nomRes.error && nomRes.data) {
                if (routeRes.error) throw routeRes.error;
            if (otchetiRes.error) throw otchetiRes.error;
            if (invRes.error) throw invRes.error;
            const nomMap = {};
                nomRes.data.forEach(n => { nomMap[String(n['ID Детайл']).trim().toLowerCase()] = n['Мерна единица'] || n['Единици']; });
                rows.forEach(r => {
                    let code = String(r['ID Детайл']).trim().toLowerCase();
                    if (nomMap[code]) r['Мерна единица'] = nomMap[code];
                });
            }
        }

        if (currentTab === 'bom') {
            rows.sort((a, b) => {
                const pA = String(a['ID Родител'] || '').trim();
                const pB = String(b['ID Родител'] || '').trim();
                const cmpParent = pA.localeCompare(pB, 'bg', { numeric: true, sensitivity: 'base' });
                if (cmpParent !== 0) return cmpParent;

                const rawOpA = a['Влага се на Оп. №'];
                const rawOpB = b['Влага се на Оп. №'];
                const opA = (rawOpA !== null && rawOpA !== undefined && String(rawOpA).trim() !== '') ? (parseFloat(rawOpA) || 0) : -1;
                const opB = (rawOpB !== null && rawOpB !== undefined && String(rawOpB).trim() !== '') ? (parseFloat(rawOpB) || 0) : -1;
                if (opA !== opB) return opA - opB;

                const cA = String(a['ID Компонент'] || '').trim();
                const cB = String(b['ID Компонент'] || '').trim();
                return cA.localeCompare(cB, 'bg', { numeric: true, sensitivity: 'base' });
            });
        }

        if (currentTab === 'marshruti') {
            rows.sort((a, b) => {
                const dA = String(a['Код на детайла'] || '').trim();
                const dB = String(b['Код на детайла'] || '').trim();
                const cmpDetail = dA.localeCompare(dB, 'bg', { numeric: true, sensitivity: 'base' });
                if (cmpDetail !== 0) return cmpDetail;

                const opA = parseFloat(a['№ Операция']);
                const opB = parseFloat(b['№ Операция']);
                const numA = isNaN(opA) ? Number.MAX_SAFE_INTEGER : opA;
                const numB = isNaN(opB) ? Number.MAX_SAFE_INTEGER : opB;
                if (numA !== numB) return numA - numB;

                return (parseInt(a.id || 0, 10) || 0) - (parseInt(b.id || 0, 10) || 0);
            });
        }

        if (currentTab !== requestedTab || loadSeq !== window._adminLoadTableSeq) return;
        // ⚡ Записваме в локалния кеш
        adminTabCache[requestedTab] = rows;
        adminCacheTimestamps[requestedTab] = Date.now();
        if (silent && (hasAnyOpenAdminModal() || (selectedIndices && selectedIndices.size > 0))) return;
        globalRows = rows; filterTable();
    } catch (err) {
        if (!silent) {
            document.getElementById('loadingLayout').innerHTML = '❌ Грешка: ' + escapeHtml(err.message);
        } else {
            console.warn('Silent table refresh error:', err);
        }
    }
}

function renderDynamicTable(itemsToRender = null) {
    currentRenderedRows = itemsToRender || globalRows; const config = tableConfigs[currentTab]; document.getElementById('loadingLayout').style.display = 'none';
    const table = document.getElementById('mainTable'); const thead = document.getElementById('tableHead'); const tbody = document.getElementById('tableBody');
    if (thead.innerHTML === '') {
        const headerRow = document.createElement('tr');
        if (!config.readOnlyTab) {
            const thCheck = document.createElement('th');
            thCheck.style.width = '40px'; thCheck.style.textAlign = 'center';
            thCheck.innerHTML = `<input type="checkbox" id="selectAllCb" class="row-checkbox" onchange="toggleSelectAll(event)">`;
            headerRow.appendChild(thCheck);
        }

        config.fields.forEach(f => {
            if (f.hideOnAdd || f.hideInTable || isPersonalFinanceFieldHidden(f)) return;
            const th = document.createElement('th');

            const labelDiv = document.createElement('div');
            labelDiv.innerText = f.label || f.name;
            th.appendChild(labelDiv);

            const filterInput = document.createElement('input');
            filterInput.type = 'search';
            filterInput.autocomplete = 'off';
            filterInput.setAttribute('data-lpignore', 'true');
            filterInput.name = 'colfilter_' + currentTab + '_' + f.name;
            filterInput.placeholder = '🔍 Филтър...';
            filterInput.style.width = '100%';
            filterInput.style.boxSizing = 'border-box';
            filterInput.style.marginTop = '6px';
            filterInput.style.padding = '4px 6px';
            filterInput.style.fontSize = '12px';
            filterInput.style.border = '1px solid #cbd5e1';
            filterInput.style.borderRadius = '4px';
            filterInput.style.fontWeight = 'normal';

            if (globalColumnFilters[f.name]) filterInput.value = globalColumnFilters[f.name];

            filterInput.oninput = (e) => {
                globalColumnFilters[f.name] = e.target.value.toLowerCase().trim();
                filterTable();
            };

            th.appendChild(filterInput);
            headerRow.appendChild(th);
        });

        if (!config.readOnlyTab || currentTab === 'sklad_inventory' || currentTab === 'equipment_protocols') {
            const thActions = document.createElement('th'); thActions.innerText = 'Действие'; thActions.style.textAlign = 'center';
            headerRow.appendChild(thActions);
        }
        thead.appendChild(headerRow);
    }

    tbody.innerHTML = '';

    if (currentRenderedRows.length === 0) { tbody.innerHTML = `<tr><td colspan="${getVisibleAdminColSpan(config)}" style="text-align:center; padding:40px;">Няма данни.</td></tr>`; table.style.display = 'table'; return; }

    adminRowIndexMap = new Map();
    globalRows.forEach((r, idx) => adminRowIndexMap.set(r, idx));
    adminTableRenderedCount = 0;
    renderMoreAdminTableRows(ADMIN_TABLE_PAGE_SIZE);
}

const ADMIN_TABLE_PAGE_SIZE = 200;
let adminTableRenderedCount = 0;
let adminRowIndexMap = new Map();

function getVisibleAdminColSpan(config) {
    const visibleFields = config.fields.filter(f => !f.hideOnAdd && !f.hideInTable && !isPersonalFinanceFieldHidden(f)).length;
    const checkCol = config.readOnlyTab ? 0 : 1;
    const actionCol = (!config.readOnlyTab || currentTab === 'sklad_inventory' || currentTab === 'equipment_protocols') ? 1 : 0;
    return visibleFields + checkCol + actionCol;
}

function renderMoreAdminTableRows(chunkSize = ADMIN_TABLE_PAGE_SIZE) {
    const table = document.getElementById('mainTable');
    const tbody = document.getElementById('tableBody');
    const config = tableConfigs[currentTab];
    if (!table || !tbody || !config) return;

    const existingPager = document.getElementById('tablePaginationRow');
    if (existingPager) existingPager.remove();

    const start = adminTableRenderedCount;
    const end = Math.min(currentRenderedRows.length, start + Math.max(1, chunkSize));
    const frag = document.createDocumentFragment();

    for (let idx = start; idx < end; idx++) {
        const item = currentRenderedRows[idx];
        const mappedIndex = adminRowIndexMap.get(item);
        const trueIndex = (mappedIndex !== undefined) ? mappedIndex : idx;
        frag.appendChild(buildDynamicTableRow(item, trueIndex, config));
    }

    adminTableRenderedCount = end;

    if (adminTableRenderedCount < currentRenderedRows.length) {
        const remaining = currentRenderedRows.length - adminTableRenderedCount;
        const nextStep = Math.min(ADMIN_TABLE_PAGE_SIZE, remaining);
        const pagerTr = document.createElement('tr');
        pagerTr.id = 'tablePaginationRow';
        pagerTr.style.background = '#f8fafc';
        pagerTr.innerHTML = `
            <td colspan="${getVisibleAdminColSpan(config)}" style="text-align:center; padding:12px; border-top:2px solid #e2e8f0;">
                <span style="color:#475569; font-weight:700; margin-right:12px;">Показани ${adminTableRenderedCount} от ${currentRenderedRows.length} записа</span>
                <button type="button" onclick="renderMoreAdminTableRows(${ADMIN_TABLE_PAGE_SIZE})" style="background:#2563eb; color:#ffffff; border:none; border-radius:6px; padding:6px 14px; font-weight:800; cursor:pointer; margin-right:6px;">⬇️ Покажи още ${nextStep}</button>
                <button type="button" onclick="renderMoreAdminTableRows(${remaining})" style="background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; border-radius:6px; padding:6px 14px; font-weight:700; cursor:pointer;">📋 Покажи всички (${remaining})</button>
            </td>
        `;
        frag.appendChild(pagerTr);
    }

    tbody.appendChild(frag);
    table.style.display = 'table';

    const allCheckbox = document.getElementById('selectAllCb');
    if (allCheckbox) {
        const visibleCheckboxes = document.querySelectorAll('.row-cb');
        const allChecked = visibleCheckboxes.length > 0 && Array.from(visibleCheckboxes).every(cb => cb.checked);
        allCheckbox.checked = allChecked;
    }
}

function buildDynamicTableRow(item, trueIndex, config) {
    const row = document.createElement('tr');
    if (currentTab === 'chekiraniya') {
        let isLate = false; if (item['Действие'] === 'Влизане' && item['Време']) { let d = new Date(normalizeUtcIsoString(item['Време'])); if (d.getHours() > 8 || (d.getHours() === 8 && d.getMinutes() > 0)) isLate = true; }
        const noteUpper = String(item['Бележка'] || '').toUpperCase();
        const locLower = String(item['Локация'] || '').toLowerCase();
        const isLocIssue = noteUpper.includes('ИЗВЪН ОБЕКТА') || noteUpper.includes('ЛИПСВА') || noteUpper.includes('GPS') || noteUpper.includes('ОБХВАТ') || noteUpper.includes('ГРЕШКА ЛОКАЦИЯ') || noteUpper.includes('НЕПРАВИЛНО ЧЕКИРАНЕ') || locLower.includes('отказан') || locLower.includes('обхват') || locLower.includes('таймаут');
        if (isLate || isLocIssue) { row.style.backgroundColor = '#fef2f2'; row.style.borderLeft = '5px solid #ef4444'; }
        else if (item['Действие'] === 'Авто излизане') { row.style.backgroundColor = '#fffbeb'; row.style.borderLeft = '5px solid #f59e0b'; }
        else if (item['Действие'] === 'Проверка локация') { row.style.backgroundColor = '#faf5ff'; row.style.borderLeft = '5px solid #a855f7'; }
    }
    if (currentTab === 'personal') {
        if (item['Статус'] === 'Блокиран') { row.style.backgroundColor = '#fef2f2'; row.style.color = '#991b1b'; }
    }
    if (currentTab === 'sklad_inventory') {
        if (typeof item['Общо'] === 'number' && item['Общо'] < 0) {
            row.style.backgroundColor = '#fff7ed';
            row.style.borderLeft = '5px solid #ea580c';
        }
    }

    if (!config.readOnlyTab) {
        const tdCheck = document.createElement('td'); tdCheck.style.textAlign = 'center';
        const isChecked = selectedIndices.has(trueIndex) ? 'checked' : '';
        tdCheck.innerHTML = `<input type="checkbox" class="row-checkbox row-cb" data-index="${trueIndex}" onchange="toggleRowSelection(event, ${trueIndex})" ${isChecked}>`;
        row.appendChild(tdCheck);
    }

    config.fields.forEach(f => {
        if (f.hideOnAdd || f.hideInTable || isPersonalFinanceFieldHidden(f)) return; const td = document.createElement('td'); let val = item[f.name] !== undefined && item[f.name] !== null ? item[f.name] : '';

        if (currentTab === 'personal' && f.name === 'Статус') {
            const safeStatusVal = escapeHtml(val);
            if (val === 'Активен') td.innerHTML = `<span style="background:#dcfce7; color:#15803d; padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.9em;">🟢 ${safeStatusVal}</span>`;
            else td.innerHTML = `<span style="background:#fee2e2; color:#b91c1c; padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.9em;">🛑 ${safeStatusVal}</span>`;
            row.appendChild(td); return;
        }

        if (currentTab === 'personal' && f.name === 'Ниво') {
            if (val) {
                const lvlBadge = document.createElement('span');
                lvlBadge.style.cssText = 'background:#f5f3ff; color:#5b21b6; border:1px solid #ddd6fe; padding:3px 9px; border-radius:10px; font-weight:700; font-size:0.86em; display:inline-block;';
                lvlBadge.textContent = val;
                td.appendChild(lvlBadge);
            } else {
                td.innerHTML = '<span style="color:#94a3b8; font-size:0.86em;">—</span>';
            }
            row.appendChild(td); return;
        }

        if (currentTab === 'plan' && f.name === 'produced_info') {
            let done = item['__doneQty'] !== undefined ? item['__doneQty'] : 0;
            let target = item['__targetQty'] !== undefined ? item['__targetQty'] : (parseFloat(item['Целево количество']) || 0);
            let remain = item['__remainQty'] !== undefined ? item['__remainQty'] : Math.max(0, target - done);

            let badge = '';
            if (done > target) {
                let surplus = done - target;
                badge = `<span style="color:#15803d; font-weight:800; background:#f0fdf4; border:1px solid #bbf7d0; padding:2px 7px; border-radius:8px; font-size:0.82em;" title="Свръхизпълнение с ${surplus} бр.">🟢 +${surplus} свръх</span>`;
            } else if (remain > 0) {
                badge = `<span style="color:#ea580c; font-weight:800; background:#fff7ed; border:1px solid #fed7aa; padding:2px 7px; border-radius:8px; font-size:0.82em;" title="Остават ${remain} бр. за изработка">⏳ -${remain} ост.</span>`;
            } else {
                badge = `<span style="color:#15803d; font-weight:800; background:#f0fdf4; border:1px solid #bbf7d0; padding:2px 7px; border-radius:8px; font-size:0.82em;" title="Планът е изпълнен на 100%">✅ Изпълнен</span>`;
            }

            td.innerHTML = `
                    <div style="display:inline-flex; align-items:center; gap:6px; white-space:nowrap;">
                        <span style="font-weight:800; color:#1e293b; font-size:1.02em;">${done}</span>
                        <span style="color:#94a3b8; font-size:0.85em;">/</span>
                        <span style="color:#64748b; font-size:0.9em; font-weight:600;">${target} бр.</span>
                        ${badge}
                    </div>
                `;
            td.style.minWidth = '170px';
            row.appendChild(td); return;
        }

        if (currentTab === 'plan' && f.name === 'progress_bar') {
            let pct = item['__pct'] !== undefined ? item['__pct'] : 0;
            let done = item['__doneQty'] !== undefined ? item['__doneQty'] : 0;
            let target = item['__targetQty'] !== undefined ? item['__targetQty'] : (parseFloat(item['Целево количество']) || 0);
            let lastOp = item['__lastOp'] ? ` | Последна оп.: ${escapeHtml(item['__lastOp'])}` : '';

            let barColor = 'linear-gradient(90deg, #10b981, #059669)';
            let badgeBg = '#dcfce7';
            let badgeColor = '#15803d';
            let badgeBorder = '#bbf7d0';

            if (pct >= 100) {
                barColor = 'linear-gradient(90deg, #10b981, #059669)';
                badgeBg = '#dcfce7';
                badgeColor = '#15803d';
                badgeBorder = '#bbf7d0';
            } else if (pct >= 70) {
                barColor = 'linear-gradient(90deg, #3b82f6, #2563eb)';
                badgeBg = '#dbeafe';
                badgeColor = '#1d4ed8';
                badgeBorder = '#bfdbfe';
            } else if (pct >= 35) {
                barColor = 'linear-gradient(90deg, #f59e0b, #d97706)';
                badgeBg = '#fef3c7';
                badgeColor = '#b45309';
                badgeBorder = '#fde68a';
            } else if (pct > 0) {
                barColor = 'linear-gradient(90deg, #f97316, #ea580c)';
                badgeBg = '#ffedd5';
                badgeColor = '#c2410c';
                badgeBorder = '#fed7aa';
            } else {
                barColor = '#e2e8f0';
                badgeBg = '#f1f5f9';
                badgeColor = '#64748b';
                badgeBorder = '#e2e8f0';
            }

            let fillWidth = Math.min(100, Math.max(0, pct));

            td.innerHTML = `
                    <div style="display:flex; align-items:center; gap:8px; min-width:130px; max-width:180px;" title="Цел: ${target} бр. | Изработени: ${done} бр. (${pct}%)${lastOp}">
                        <div style="flex:1; background:#e2e8f0; border-radius:10px; height:12px; position:relative; overflow:hidden; box-shadow:inset 0 1px 2px rgba(0,0,0,0.08);">
                            <div style="width:${fillWidth}%; height:100%; background:${barColor}; border-radius:10px; transition:width 0.3s ease;"></div>
                        </div>
                        <span style="background:${badgeBg}; color:${badgeColor}; border:1px solid ${badgeBorder}; font-weight:800; font-size:0.82em; padding:2px 7px; border-radius:12px; min-width:44px; text-align:center; display:inline-block;">
                            ${pct}%
                        </span>
                    </div>
                `;
            td.style.minWidth = '140px';
            row.appendChild(td); return;
        }

        if (currentTab === 'plan' && f.name === 'Статус') {
            let sStyle = 'background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe;';
            if (val === 'Завършен') sStyle = 'background:#dcfce7; color:#15803d; border:1px solid #bbf7d0;';
            else if (val && val.includes('Опакован')) sStyle = 'background:#fef3c7; color:#b45309; border:1px solid #fde68a;';
            else if (val && val.includes('Изпратен')) sStyle = 'background:#f1f5f9; color:#475569; border:1px solid #cbd5e1;';
            td.innerHTML = `<span style="${sStyle} padding:4px 10px; border-radius:20px; font-weight:800; font-size:0.85em; display:inline-flex; align-items:center; gap:4px;">${escapeHtml(val)}</span>`;
            row.appendChild(td); return;
        }

        if (currentTab === 'otcheti' && f.name === 'Статус') {
            const rowStLower = String(item['Статус'] || '').trim().toLowerCase();
            const rowQtyNum = Number(item['Количество']) || 0;
            const rowOpNorm = String(item['Операция'] || '').trim().toLowerCase();
            let hasPendingDisc = (rowStLower === 'отчетено' && rowQtyNum > 0) &&
                (typeof globalMaterialRequests !== 'undefined') && globalMaterialRequests.some(r => {
                    if (r.status !== 'Чакаща' || r.part_name !== item['ID Детайл']) return false;
                    if (!r.notes || !r.notes.includes('"type":"discrepancy"')) return false;
                    try {
                        const nObj = JSON.parse(r.notes);
                        if (nObj.phase === 'over_reporting_detected') return false;
                        if (nObj.reported_by_op_name && rowOpNorm) {
                            const repOpNorm = String(nObj.reported_by_op_name).trim().toLowerCase();
                            if (repOpNorm !== rowOpNorm) return false;
                        }
                        if (nObj.reported_qty !== undefined && nObj.reported_qty !== null) {
                            if (Math.abs(rowQtyNum - (Number(nObj.reported_qty) || 0)) > 0.0001) return false;
                        }
                    } catch (e) {}
                    return true;
                });
            if (hasPendingDisc) {
                td.innerHTML = `<span style="background:#fff7ed; color:#c2410c; border:1.5px solid #fed7aa; padding:3px 8px; border-radius:12px; font-weight:800; font-size:0.82em;" title="Има чакащо доотчитане от предходна операция">⚠️ Отчетено (Чака доотчитане)</span>`;
                row.style.borderLeft = '5px solid #ea580c';
                row.style.backgroundColor = '#fffbeb';
                row.appendChild(td);
                return;
            }
            if (String(val || '').trim().toLowerCase() === 'брак') {
                const isBrokenComponentRow = String(item['Оператор'] || '').trim() === 'СИСТЕМА (Бракуван Компонент)';
                if (isBrokenComponentRow) {
                    td.innerHTML = `<span style="background:#fff7ed; color:#9a3412; border:1px dashed #fdba74; padding:3px 9px; border-radius:12px; font-weight:700; font-size:0.82em;" title="Информационна разбивка за счупен вложен компонент (не се брои двойно в общия брак)">↳ Счупен компонент</span>`;
                    row.style.borderLeft = '3px solid #fdba74';
                    row.style.backgroundColor = '#fffaf5';
                } else {
                    td.innerHTML = `<span style="background:#fee2e2; color:#b91c1c; border:1px solid #fecaca; padding:3px 9px; border-radius:12px; font-weight:800; font-size:0.84em;">🗑️ Брак</span>`;
                    row.style.borderLeft = '4px solid #ef4444';
                    row.style.backgroundColor = '#fef2f2';
                }
                row.appendChild(td);
                return;
            }
        }

        if ((f.name === 'Време' || f.name === 'Дата') && val) { try { td.innerHTML = `<b>${new Date(normalizeUtcIsoString(val)).toLocaleString('bg-BG')}</b>`; } catch (e) { td.innerText = val; } row.appendChild(td); return; }
        if (currentTab === 'chekiraniya' && f.name === 'Действие') {
            if (val === 'Влизане') td.innerHTML = `<span style="background:#dcfce7; color:#15803d; padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.9em;">🟢 ${val}</span>`;
            else if (val === 'Излизане') td.innerHTML = `<span style="background:#fee2e2; color:#b91c1c; padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.9em;">🔴 ${val}</span>`;
            else if (val === 'Авто излизане') td.innerHTML = `<span style="background:#fef3c7; color:#b45309; padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.9em;">🕒 ${val}</span>`;
            else if (val === 'Проверка локация') td.innerHTML = `<span style="background:#f3e8ff; color:#7e22ce; border:1px solid #d8b4fe; padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.9em;">📍 ${val}</span>`;
            else td.innerText = val; row.appendChild(td); return;
        }
        if (currentTab === 'chekiraniya' && f.name === 'Локация' && val && val.includes(',')) { let coords = encodeURIComponent(val.replace(/\s/g, '')); td.innerHTML = `<a href="https://www.google.com/maps?q=${coords}" target="_blank" style="color:#2563eb; font-weight:bold; text-decoration:none;">📍 Карта</a>`; row.appendChild(td); return; }
        if (currentTab === 'chekiraniya' && f.name === 'Бележка' && val && (val.includes('ИЗВЪН ОБЕКТА') || val.includes('ЛИПСВА') || val.includes('GPS') || val.includes('ОБХВАТ') || val.includes('НЕПРАВИЛНО'))) { td.innerHTML = `<b style="color:#dc2626;">${escapeHtml(val)}</b>`; row.appendChild(td); return; }
        if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) { td.innerHTML = `<a href="${escapeHtml(val.trim())}" target="_blank" rel="noopener noreferrer" style="background:#e0e7ff; color:#4338ca; padding:5px 12px; border-radius:6px; font-weight:800; text-decoration:none; font-size:0.85em; display:inline-block;">🔗 Отвори</a>`; row.appendChild(td); return; }
        if ((currentTab === 'plan' || currentTab === 'nomenklatura' || currentTab === 'sklad_inventory' || currentTab === 'sklad') && f.name === 'ID Детайл' && val) {
            let encVal = escapeHtml(encodeURIComponent(String(val)));
            td.innerHTML = `<button data-part="${encVal}" onclick="if(typeof openResolverTreeFromBtn==='function'){openResolverTreeFromBtn(this)}else if(typeof openResolverTree==='function'){openResolverTree(decodeURIComponent(this.dataset.part||''))}" style="background:none; border:none; color:#2563eb; font-weight:900; text-decoration:underline; cursor:pointer; font-size:1em; padding:0; text-align:left;" title="🔍 Виж къде се влага или рецепта на материала">${escapeHtml(val)}</button>`;
            if (item['__packaged_info']) td.innerHTML += item['__packaged_info'];
            row.appendChild(td); return;
        }
        if (currentTab === 'sklad_inventory' && (f.name === 'Общо' || f.name === 'Свободни') && typeof val === 'number' && val < 0) {
            td.innerHTML = `<span style="background:#fef2f2; color:#dc2626; border:1.5px solid #fecaca; padding:2px 8px; border-radius:10px; font-weight:800; display:inline-block;" title="Дефицит: следващата операция е отчела повече бройки, чака се доотчитане тук">⚠️ ${val} бр. (Дефицит)</span>`;
            row.appendChild(td); return;
        }
        if (currentTab === 'sklad_inventory' && f.name === 'Минимално количество/Буфер' && typeof val === 'number' && val < 0) {
            td.innerHTML = `<span style="color:#dc2626; font-weight:bold;">${val}</span>`;
            row.appendChild(td); return;
        }
        if (currentTab === 'sklad' && f.name === 'Остатък') {
            let ost = parseFloat(val) || 0;
            let minStock = parseFloat(item['Минимално количество']) || 0;
            if (minStock > 0 && ost <= minStock) {
                td.innerHTML = `<span style="background:#fee2e2; color:#b91c1c; border:1.5px solid #fca5a5; padding:3px 8px; border-radius:12px; font-weight:800; font-size:0.9em;" title="⚠️ Критична наличност: остатъкът (${ost}) е под или на буфера (${minStock})">⚠️ ${ost} (Критично)</span>`;
                row.appendChild(td); return;
            }
        }
        if (currentTab === 'factory_tools' && f.name === 'calibration_due') {
            if (!val) {
                td.innerHTML = '<span style="color:#94a3b8; font-size:0.85em;">Не е въведен</span>';
            } else {
                let today = new Date(); today.setHours(0, 0, 0, 0);
                let due = new Date(val);
                if (isNaN(due.getTime())) {
                    td.innerHTML = `<span style="color:#64748b; font-size:0.85em;">${escapeHtml(val)}</span>`;
                    row.appendChild(td); return;
                }
                due.setHours(0, 0, 0, 0);
                let diffDays = Math.ceil((due - today) / (1000 * 60 * 60 * 24));
                const safeVal = escapeHtml(val);
                if (diffDays < 0) {
                    td.innerHTML = `<span style="background:#fee2e2; color:#b91c1c; border:1.5px solid #fca5a5; padding:3px 8px; border-radius:12px; font-weight:800; font-size:0.85em;" title="🚨 Просрочена проверка с ${Math.abs(diffDays)} дни!">🚨 Изтекъл (${safeVal})</span>`;
                } else if (diffDays <= 30) {
                    td.innerHTML = `<span style="background:#fef3c7; color:#b45309; border:1.5px solid #fde68a; padding:3px 8px; border-radius:12px; font-weight:800; font-size:0.85em;" title="⚠️ Наближава срокът за замерване (остават ${diffDays} дни)">⚠️ След ${diffDays} дни (${safeVal})</span>`;
                } else {
                    td.innerHTML = `<span style="background:#dcfce7; color:#15803d; border:1px solid #bbf7d0; padding:3px 8px; border-radius:12px; font-weight:700; font-size:0.85em;">🟢 До ${safeVal} (${diffDays} дни)</span>`;
                }
            }
            row.appendChild(td); return;
        }
        if (currentTab === 'equipment_protocols' && f.name === 'status') {
            let stStyle = 'background:#f1f5f9; color:#475569; border:1px solid #cbd5e1;';
            let stIcon = '📄';
            if (val === 'Чака подпис') {
                stStyle = 'background:#fff7ed; color:#c2410c; border:1.5px solid #fed7aa;';
                stIcon = '⏳';
            } else if (val === 'Приет') {
                stStyle = 'background:#f0fdf4; color:#15803d; border:1.5px solid #bbf7d0;';
                stIcon = '🟢';
            } else if (val === 'Върнат') {
                stStyle = 'background:#eff6ff; color:#1d4ed8; border:1.5px solid #bfdbfe;';
                stIcon = '🔄';
            } else if (val === 'Бракуван') {
                stStyle = 'background:#fef2f2; color:#dc2626; border:1.5px solid #fecaca;';
                stIcon = '🗑️';
            }
            td.innerHTML = `<span style="${stStyle} padding:4px 10px; border-radius:12px; font-weight:800; font-size:0.85em; display:inline-flex; align-items:center; gap:4px;">${stIcon} ${escapeHtml(val)}</span>`;
            row.appendChild(td); return;
        }
        if (currentTab === 'equipment_protocols' && f.name === 'signed_at') {
            if (!val) {
                td.innerHTML = '<span style="color:#94a3b8; font-style:italic; font-size:0.85em;">Не е подписан</span>';
            } else {
                try {
                    td.innerHTML = `<span style="color:#15803d; font-weight:700; font-size:0.88em;">🔒 ${new Date(normalizeUtcIsoString(val)).toLocaleString('bg-BG')}</span>`;
                } catch (e) {
                    td.innerText = val;
                }
            }
            row.appendChild(td); return;
        }
        if (f.name === 'pack_size') {
            if (!val || String(val).trim() === '' || String(val).trim() === 'null') {
                td.innerHTML = '<span style="color:#94a3b8; font-weight:bold;">—</span>';
                row.appendChild(td); return;
            }
            if (currentTab === 'nomenklatura') {
                const isMaterial = item && item['Тип'] && String(item['Тип']).trim().toLowerCase() === 'материал';
                if (!isMaterial) {
                    td.innerHTML = '<span style="color:#94a3b8; font-weight:bold;">—</span>';
                    row.appendChild(td); return;
                }
            }
            let cleanVal = String(val).trim();
            let displayVal = /^\d+(\.\d+)?$/.test(cleanVal) ? `${cleanVal} бр.` : cleanVal;
            td.innerHTML = `<span style="background:#f0fdf4; color:#166534; border:1px solid #bbf7d0; padding:2px 8px; border-radius:10px; font-weight:800; font-size:0.88em; display:inline-flex; align-items:center; gap:4px;" title="Опаковка / Разфасовка">📦 ${escapeHtml(displayVal)}</span>`;
            row.appendChild(td); return;
        }
        if (currentTab === 'tooling_sklad' && f.name === 'quantity') {
            let q = parseFloat(val) || 0;
            let pack = parseFloat(item['pack_size']) || 10;
            let boxesStr = '';
            if (pack > 1 && q > 0) {
                let b = (q % pack === 0) ? (q / pack) : (q / pack).toFixed(1);
                boxesStr = ` <small style="color:#64748b; font-weight:600;">(${b} ${b == 1 ? 'кут.' : 'кутии'})</small>`;
            }
            td.innerHTML = `<b>${q}</b> бр.${boxesStr}`;
            row.appendChild(td); return;
        }
        td.innerText = val;
        if (currentTab === 'plan' && f.name === 'Вътрешно име' && item['__packaged_info']) {
            td.innerHTML = escapeHtml(val) + item['__packaged_info'];
        }
        row.appendChild(td);
    });
    if (!config.readOnlyTab || currentTab === 'sklad_inventory' || currentTab === 'equipment_protocols') {
        const tdActions = document.createElement('td'); tdActions.style.textAlign = 'center';
        let extraActionBtns = '';
        if (currentTab === 'sklad_inventory') {
            let encodedCode = encodeURIComponent(String(item['ID Детайл'] || '').trim()).replace(/'/g, '%27');
            extraActionBtns = `
                    <button type="button" class="action-btn" onclick="window.open('traceability.html?search=${encodedCode}', '_blank', 'noopener,noreferrer')" title="🕵️ Детектив и пълен дневник на движенията в склада" style="background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; margin-right:4px;">🕵️</button>
                `;
        }
        if (currentTab === 'sklad') {
            let encCode = escapeHtml(encodeURIComponent(String(item['ID Детайл'] || '')));
            extraActionBtns = `
                    <button type="button" class="action-btn" data-code="${encCode}" onclick="openCreateMaterialOrderModal(decodeURIComponent(this.dataset.code || ''))" title="🛒 Поръчай материал (бърза поръчка &amp; бланка)" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; margin-right:4px; font-weight:bold;">🛒</button>
                    <button type="button" class="action-btn" data-code="${encCode}" onclick="openMaterialDossier(decodeURIComponent(this.dataset.code || ''))" title="📜 Картон на материала (История на движенията)" style="background:#e0e7ff; color:#3730a3; border:1px solid #c7d2fe; margin-right:4px;">📜</button>
                `;
        }
        if (currentTab === 'factory_tools') {
            let encCode = escapeHtml(encodeURIComponent(String(item['tool_code'] || '')));
            let encName = escapeHtml(encodeURIComponent(String(item['tool_name'] || '')));
            let toolIdNum = (item.id !== undefined && item.id !== null && !isNaN(Number(item.id))) ? Number(item.id) : 'null';
            extraActionBtns = `
                    <button type="button" class="action-btn" data-code="${encCode}" data-name="${encName}" onclick="openToolCalibrationModal(${toolIdNum}, decodeURIComponent(this.dataset.code || ''), decodeURIComponent(this.dataset.name || ''))" title="📏 Ново замерване с еталони / Проверка" style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; margin-right:4px; font-weight:bold;">📏</button>
                    <button type="button" class="action-btn" data-code="${encCode}" data-name="${encName}" onclick="openToolCalibrationHistoryModal(decodeURIComponent(this.dataset.code || ''), decodeURIComponent(this.dataset.name || ''))" title="📋 Метрологичен дневник / История на замерванията" style="background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; margin-right:4px; font-weight:bold;">📋</button>
                `;
        }
        if (currentTab === 'equipment_protocols') {
            extraActionBtns = `
                    <button type="button" class="action-btn" onclick="openEquipmentProtocolViewModal(${item.id})" title="👁️ Преглед на протокола и зачислените вещи" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; margin-right:4px; font-weight:bold;">👁️</button>
                `;
        }
        const editDeleteBtns = window.isViewerMode()
            ? ''
            : (currentTab === 'sklad_inventory'
                ? `<button class="action-btn btn-delete" onclick="deleteItem(${trueIndex})" title="Нулирай">🗑️</button>`
                : `<button class="action-btn btn-edit" onclick="openEditModal(${trueIndex})" title="Редактирай">✏️</button><button class="action-btn btn-delete" onclick="deleteItem(${trueIndex})" title="Изтрий">🗑️</button>`);
        tdActions.innerHTML = `${extraActionBtns}${editDeleteBtns}`;
        row.appendChild(tdActions);
    }
    return row;
}

function filterTable() {
    if (currentTab === 'probi') {
        const q = String(document.getElementById('searchInput')?.value || '').trim();
        if (typeof onProbiSearchFromGlobal === 'function') onProbiSearchFromGlobal(q);
        return;
    }
    if (currentTab === 'audit_3s') {
        const q = String(document.getElementById('searchInput')?.value || '').trim();
        if (typeof on3sSearchFromGlobal === 'function') on3sSearchFromGlobal(q);
        return;
    }
    if (currentTab === 'salaries' || currentTab === 'rooms_inventory' || currentTab === 'archives') {
        return;
    }
    const normalizeStr = (str) => String(str || '').replace(/[\u00A0\s]+/g, ' ').trim().toLowerCase();
    const q = normalizeStr(document.getElementById('searchInput').value);
    let f = globalRows;

    if (currentTab === 'personal' && !window.isPersonnelFinanceColumnsShown()) {
        delete globalColumnFilters['Ниво'];
        delete globalColumnFilters['Базов бонус'];
    }

    if (q) {
        if (currentTab === 'personal') {
            const searchablePersonalKeys = window.isPersonnelFinanceColumnsShown()
                ? ['Имейл', 'Име', 'Длъжност', 'Ниво', 'Базов бонус', 'Статус']
                : ['Имейл', 'Име', 'Длъжност', 'Статус'];
            f = f.filter(r => searchablePersonalKeys.some(k => normalizeStr(r[k]).includes(q)));
        } else {
            f = f.filter(r => Object.values(r).some(v => normalizeStr(v).includes(q)));
        }
    }

    Object.keys(globalColumnFilters).forEach(col => {
        const colQ = globalColumnFilters[col];
        if (colQ) {
            f = f.filter(r => {
                let val = r[col];
                if ((col === 'Време' || col === 'Дата') && val) {
                    try { val = new Date(normalizeUtcIsoString(val)).toLocaleString('bg-BG'); } catch (e) { }
                }
                return normalizeStr(val).includes(colQ);
            });
        }
    });

    if (currentTab === 'otcheti' && window.isOtchetiBrakOnly) {
        f = f.filter(r => String(r['Статус'] || '').trim().toLowerCase() === 'брак');
    }

    if (typeof window.updateOtchetiBrakBtn === 'function') {
        window.updateOtchetiBrakBtn();
    }

    renderDynamicTable(f);
}

let globalNomenclatureCodes = [];

function filterSkladDetails(val) {
    let dropdown = document.getElementById('skladDetailDropdown');
    if (!dropdown) return;
    dropdown.innerHTML = '';
    let q = val.toLowerCase().trim();
    if (!q) { dropdown.style.display = 'none'; return; }

    let matches = globalNomenclatureCodes.filter(code => code.toLowerCase().includes(q));
    if (matches.length === 0) { dropdown.style.display = 'none'; return; }

    matches.slice(0, 50).forEach(match => {
        let div = document.createElement('div');
        div.style.padding = '8px 12px';
        div.style.cursor = 'pointer';
        div.style.borderBottom = '1px solid #f1f5f9';
        div.innerText = match;
        div.onmouseover = () => div.style.backgroundColor = '#f8fafc';
        div.onmouseout = () => div.style.backgroundColor = 'transparent';
        div.onclick = () => {
            document.getElementById('inp_skladDetail').value = match;
            dropdown.style.display = 'none';
            loadSkladOperations(match);
        };
        dropdown.appendChild(div);
    });
    dropdown.style.display = 'block';
}

function buildForm(data = null) {
    const area = document.getElementById('formFieldsArea'); area.innerHTML = ''; const fields = tableConfigs[currentTab].fields;

    if (currentTab === 'sklad_inventory') {
        if (!isEditMode) {
            area.innerHTML = `
            <div class="form-group" style="position:relative;">
                <label>ID Детайл (Код):</label>
                <input type="text" id="inp_skladDetail" class="form-input" 
                    oninput="filterSkladDetails(this.value); debouncedLoadSkladOperations(this.value);" 
                    onfocus="filterSkladDetails(this.value)" 
                    onblur="setTimeout(() => { let d = document.getElementById('skladDetailDropdown'); if(d) d.style.display = 'none'; }, 200)" 
                    required autocomplete="off">
                <div id="skladDetailDropdown" style="display:none; position:absolute; top:100%; left:0; width:100%; max-height:200px; overflow-y:auto; background:white; border:1px solid #cbd5e1; border-radius:4px; z-index:1000; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);"></div>
            </div>
            <div class="form-group"><label>Операция:</label><select id="inp_skladOp" class="form-input" required><option value="">-- Въведете детайл първо --</option></select></div>
            <div class="form-group"><label>Количество (физическо):</label><input type="text" id="inp_skladQty" class="form-input" value="0" required oninput="if(this.value && this.value != '0') { document.getElementById('inp_skladDefects').disabled = true; } else { document.getElementById('inp_skladDefects').disabled = false; }"></div>
            <div class="form-group"><label>БРАК (Бройки):</label><input type="number" id="inp_skladDefects" class="form-input" step="any" min="0" placeholder="0" oninput="if(this.value && this.value != '0') { document.getElementById('inp_skladQty').disabled = true; document.getElementById('inp_skladQty').value = '0'; } else { document.getElementById('inp_skladQty').disabled = false; }"></div>
            <div class="form-group"><label>Количество (буфер):</label><input type="text" id="inp_skladQtyBuffer" class="form-input" value="0" required></div>
            <div class="form-group"><label>Процент Свръхпроизводство (%):</label><input type="number" id="inp_skladScrap" class="form-input" step="any" min="0" placeholder="Без промяна"></div>
          `;

            if (globalNomenclatureCodes.length === 0) {
                window.fetchAllAdminRows('Номенклатура', '"ID Детайл"').then(res => {
                    if (res.data) {
                        globalNomenclatureCodes = res.data.map(n => String(n['ID Детайл']).trim()).filter(Boolean);
                    }
                });
            }
        } else {
            area.innerHTML = `
            <div class="form-group"><label>ID Детайл (Код):</label><input type="text" id="inp_skladDetail" class="form-input" readonly style="background:#f1f5f9; color:#64748b;"></div>
            <div class="form-group"><label>Операция:</label><input type="text" id="inp_skladOp" class="form-input" readonly style="background:#f1f5f9; color:#64748b;"><input type="hidden" id="inp_skladRealOp"></div>
            <div class="form-group"><label>Текуща наличност:</label><input type="number" id="inp_skladOldQty" class="form-input" readonly style="background:#f1f5f9; color:#64748b;"></div>
            <div class="form-group"><label>НОВА наличност:</label><input type="number" id="inp_skladQty" class="form-input" step="any" required></div>
            <div class="form-group"><label>Буфер (Минимално количество):</label><input type="number" id="inp_skladBuffer" class="form-input" step="any" required></div>
            <div class="form-group"><label>Процент Свръхпроизводство (%):</label><input type="number" id="inp_skladScrap" class="form-input" step="any" min="0" required></div>
          `;
            document.getElementById('inp_skladDetail').value = data['ID Детайл'] || '';
            document.getElementById('inp_skladOp').value = data['Операция'] || '';
            document.getElementById('inp_skladRealOp').value = data['Операция'] || '';
            document.getElementById('inp_skladOldQty').value = data['Общо'] || 0;
            document.getElementById('inp_skladQty').value = data['Общо'] || 0;
            document.getElementById('inp_skladBuffer').value = data['Минимално количество/Буфер'] || 0;
            document.getElementById('inp_skladScrap').value = data['% Брак'] || 0;
        }
        return;
    }

    fields.forEach(f => {
        if (f.hideInForm || (f.hideOnAdd && !isEditMode)) return;
        if (currentTab === 'personal' && (f.name === 'Ниво' || f.name === 'Базов бонус' || (isEditMode && f.name === 'password')) && !window.isFinanceUnlocked()) return;
        const group = document.createElement('div');
        group.className = 'form-group';
        const label = document.createElement('label');
        label.innerText = f.label || f.name;
        group.appendChild(label);
        let input;

        if (f.name === 'machine_name' && currentTab === 'tooling_sklad') {
            input = document.createElement('div');
            input.style.cssText = 'border: 1.5px solid #cbd5e1; border-radius: 8px; padding: 10px; background: #f8fafc;';

            const hiddenInp = document.createElement('input');
            hiddenInp.type = 'hidden';
            hiddenInp.id = 'inp_' + f.name;
            input.appendChild(hiddenInp);

            const currVal = (data && data[f.name] !== undefined && data[f.name] !== null) ? String(data[f.name]).trim() : (f.def || '');
            const currTokens = currVal ? currVal.split(/[,;]+/).map(s => s.trim()).filter(Boolean) : [];
            const isInitiallyGlobal = currTokens.some(t => t.toLowerCase() === 'общо' || t.toLowerCase() === 'всички');
            const selectedLowerSet = new Set(currTokens.map(t => t.toLowerCase()));

            const summaryEl = document.createElement('div');
            summaryEl.style.cssText = 'font-size: 0.85em; font-weight: 700; color: #1e293b; margin-bottom: 8px; padding: 6px 8px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px;';
            input.appendChild(summaryEl);

            const topRow = document.createElement('div');
            topRow.style.cssText = 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px;';

            const globalLabel = document.createElement('label');
            globalLabel.style.cssText = 'display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; background: #e0f2fe; border: 1px solid #7dd3fc; border-radius: 6px; font-weight: 700; font-size: 0.85em; color: #0369a1; cursor: pointer;';
            const globalChk = document.createElement('input');
            globalChk.type = 'checkbox';
            globalChk.checked = isInitiallyGlobal;
            globalLabel.appendChild(globalChk);
            globalLabel.appendChild(document.createTextNode('🌐 Общо / Всички машини'));
            topRow.appendChild(globalLabel);

            const filterInp = document.createElement('input');
            filterInp.type = 'text';
            filterInp.placeholder = '🔍 Филтрирай машина...';
            filterInp.style.cssText = 'flex: 1; min-width: 150px; padding: 5px 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 0.85em;';
            topRow.appendChild(filterInp);
            input.appendChild(topRow);

            const grid = document.createElement('div');
            grid.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 6px; max-height: 170px; overflow-y: auto; padding: 4px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px;';
            input.appendChild(grid);

            const macList = [...(window.cachedFactoryMachines || [])];
            const knownLower = new Set(macList.map(m => String(m.name || '').trim().toLowerCase()));
            currTokens.forEach(tok => {
                const tl = tok.toLowerCase();
                if (tl !== 'общо' && tl !== 'всички' && !knownLower.has(tl)) {
                    macList.push({ name: tok, code: null });
                    knownLower.add(tl);
                }
            });

            const machineChecks = [];
            macList.forEach(m => {
                const lbl = document.createElement('label');
                lbl.style.cssText = 'display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 5px; font-size: 0.84em; color: #334155; cursor: pointer; background: #f8fafc; border: 1px solid #e2e8f0;';
                const chk = document.createElement('input');
                chk.type = 'checkbox';
                chk.value = m.name;
                chk.checked = !isInitiallyGlobal && selectedLowerSet.has(String(m.name || '').trim().toLowerCase());
                lbl.appendChild(chk);
                const txt = document.createElement('span');
                txt.innerText = m.code ? `${m.name} (№ ${m.code})` : m.name;
                lbl.appendChild(txt);
                grid.appendChild(lbl);
                machineChecks.push({ chk, lbl, name: m.name });
            });

            const syncMachineSelection = () => {
                if (globalChk.checked) {
                    hiddenInp.value = 'Общо';
                    grid.style.opacity = '0.5';
                    summaryEl.innerText = '🌐 Общо / Всички машини (ще излиза навсякъде)';
                    summaryEl.style.color = '#0369a1';
                } else {
                    grid.style.opacity = '1';
                    const chosen = Array.from(new Set(machineChecks.filter(x => x.chk.checked).map(x => x.name)));
                    hiddenInp.value = chosen.join(', ');
                    if (chosen.length > 0) {
                        summaryEl.innerText = `🏭 Избрани (${chosen.length}): ${chosen.join(', ')}`;
                        summaryEl.style.color = '#15803d';
                    } else {
                        summaryEl.innerText = '⚠️ Не е избрана машина (ще се вижда на всички машини)';
                        summaryEl.style.color = '#b45309';
                    }
                }
            };

            globalChk.addEventListener('change', () => {
                if (globalChk.checked) {
                    machineChecks.forEach(x => { x.chk.checked = false; });
                }
                syncMachineSelection();
            });

            machineChecks.forEach(x => {
                x.chk.addEventListener('change', () => {
                    if (x.chk.checked) globalChk.checked = false;
                    syncMachineSelection();
                });
            });

            filterInp.addEventListener('input', () => {
                const q = filterInp.value.trim().toLowerCase();
                machineChecks.forEach(x => {
                    const match = !q || x.lbl.innerText.toLowerCase().includes(q);
                    x.lbl.style.display = match ? 'flex' : 'none';
                });
            });

            syncMachineSelection();
        } else if (f.name === 'machine_name' || f.name === 'workstation_name') {
            input = document.createElement('select');
            input.id = 'inp_' + f.name;
            input.className = 'form-input';

            const isWorkstation = (f.name === 'workstation_name');
            const defOpt = document.createElement('option');
            defOpt.value = '';
            defOpt.innerText = isWorkstation ? '-- Изберете работно място / машина --' : '-- Изберете машина / пост --';
            input.appendChild(defOpt);

            if (!isWorkstation) {
                const allOpt = document.createElement('option');
                allOpt.value = 'Общо';
                allOpt.innerText = '🌐 Общо / Всички машини';
                input.appendChild(allOpt);
            } else {
                const skladOpt = document.createElement('option');
                skladOpt.value = 'Склад';
                skladOpt.innerText = '📦 Склад (не е зачислено)';
                input.appendChild(skladOpt);
            }

            const macList = window.cachedFactoryMachines || [];
            macList.forEach(m => {
                const opt = document.createElement('option');
                opt.value = m.name;
                opt.innerText = m.code ? `${m.name} (№ ${m.code})` : m.name;
                input.appendChild(opt);
            });

            const currVal = (data && data[f.name] !== undefined && data[f.name] !== null) ? String(data[f.name]).trim() : (f.def || '');
            if (currVal) {
                let found = false;
                for (let i = 0; i < input.options.length; i++) {
                    if (input.options[i].value.toLowerCase() === currVal.toLowerCase()) {
                        input.selectedIndex = i;
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    const customOpt = document.createElement('option');
                    customOpt.value = currVal;
                    customOpt.innerText = `${currVal} (Текущо)`;
                    input.appendChild(customOpt);
                    input.value = currVal;
                }
            } else {
                input.value = '';
            }
        } else if (currentTab === 'personal' && f.name === 'Длъжност') {
            input = document.createElement('select');
            input.id = 'inp_' + f.name;
            input.className = 'form-input';

            const defOpt = document.createElement('option');
            defOpt.value = '';
            defOpt.innerText = '-- Изберете длъжност --';
            input.appendChild(defOpt);

            const matrix = Array.isArray(window.POSITION_LEVEL_MATRIX) ? window.POSITION_LEVEL_MATRIX : [];
            matrix.forEach(m => {
                const opt = document.createElement('option');
                opt.value = m.position;
                opt.innerText = m.position;
                input.appendChild(opt);
            });

            const currPos = (data && data['Длъжност'] !== undefined && data['Длъжност'] !== null) ? String(data['Длъжност']).trim() : '';
            if (currPos && !matrix.some(m => m.position === currPos)) {
                const customOpt = document.createElement('option');
                customOpt.value = currPos;
                customOpt.innerText = `${currPos} (Текущо)`;
                input.appendChild(customOpt);
            }
            input.value = currPos;
        } else if (currentTab === 'personal' && f.name === 'Ниво') {
            input = document.createElement('select');
            input.id = 'inp_' + f.name;
            input.className = 'form-input';
        } else if (currentTab === 'personal' && f.name === 'password') {
            input = document.createElement('input');
            input.type = 'password';
            input.id = 'inp_' + f.name;
            input.autocomplete = 'new-password';
            const hasExistingPin = Boolean(isEditMode && data && String(data.password || '').trim());
            input.placeholder = isEditMode
                ? (hasExistingPin ? '🔒 Зададен ПИН — въведете нов само при смяна' : 'Въведете нов ПИН (празно = без промяна)')
                : 'напр. 1234 (празно = без ПИН защита)';
            input.value = '';
        } else if (f.type === 'select') {
            input = document.createElement('select');
            input.id = 'inp_' + f.name;
            (f.options || []).forEach(opt => {
                const option = document.createElement('option');
                option.value = opt;
                option.innerText = opt;
                input.appendChild(option);
            });
            if (data && data[f.name]) input.value = data[f.name];
            else if (f.def) input.value = f.def;
        } else {
            input = document.createElement('input');
            input.type = f.type === 'number' ? 'number' : 'text';
            input.id = 'inp_' + f.name;
            if (f.type === 'number') input.step = 'any';
            if (data && currentTab === 'otcheti' && f.name === 'ID План' && data._rawPlanId !== undefined) input.value = data._rawPlanId;
            else if (data && data[f.name] !== undefined && data[f.name] !== null) input.value = data[f.name];
            else if (f.def !== undefined) input.value = typeof f.def === 'function' ? f.def() : f.def;
        }

        if (f.required) input.required = true;
        if (f.name === 'ID Детайл' || f.name === 'ID Родител' || f.name === 'ID Компонент' || f.name === 'Код на детайла') {
            input.setAttribute('list', 'dl_nomenklatura');
            input.setAttribute('autocomplete', 'off');
            input.placeholder = '🔍 Въведете или изберете код...';
        } else if (f.name === 'Машина') {
            input.setAttribute('list', 'dl_machines');
            input.setAttribute('autocomplete', 'off');
            input.placeholder = '🏭 Въведете или изберете машина...';
        } else if (f.name === 'Норма (мин/бр)') {
            input.placeholder = 'напр. 3.5 мин/бр';
        }
        if (f.readonly || (isEditMode && f.readonlyOnEdit)) {
            input.readOnly = true;
            input.style.backgroundColor = '#f1f5f9';
            input.style.color = '#64748b';
            input.style.cursor = 'not-allowed';
            if (input.tagName.toLowerCase() === 'select') input.disabled = true;
        }
        group.appendChild(input);
        if (currentTab === 'personal' && f.name === 'Ниво') {
            const hintBox = document.createElement('div');
            hintBox.id = 'personalLevelCriteriaHint';
            hintBox.style.cssText = 'margin-top:6px; padding:7px 10px; background:#f5f3ff; border:1px solid #ddd6fe; border-radius:6px; font-size:0.8em; color:#5b21b6; line-height:1.4;';
            group.appendChild(hintBox);
        }
        area.appendChild(group);
    });

    if (currentTab === 'personal') {
        const selPos = document.getElementById('inp_Длъжност');
        const selLvl = document.getElementById('inp_Ниво');
        const bonusInp = document.getElementById('inp_Базов бонус');
        const hintEl = document.getElementById('personalLevelCriteriaHint');
        if (selLvl) {
            const matrix = Array.isArray(window.POSITION_LEVEL_MATRIX) ? window.POSITION_LEVEL_MATRIX : [];
            const savedLevel = (data && data['Ниво'] !== undefined && data['Ниво'] !== null) ? String(data['Ниво']).trim() : '';

            const syncLevelDetails = (applyCeiling) => {
                if (!selPos || !selLvl) return;
                const entry = matrix.find(m => m.position === selPos.value);
                const lvlObj = entry ? entry.levels.find(l => l.level === selLvl.value) : null;
                if (lvlObj) {
                    if (applyCeiling && bonusInp) bonusInp.value = lvlObj.ceiling;
                    if (hintEl) {
                        hintEl.innerHTML = `🔒 <b>Само за Админ:</b> Таван ${lvlObj.ceiling} € • ${lvlObj.criteria}`;
                    }
                } else if (hintEl) {
                    hintEl.textContent = '🔒 Нивото е видимо само за Админ. Изборът на ниво попълва Базов бонус (€) автоматично (може да се коригира ръчно).';
                }
            };

            const populateLevels = (keepExisting, applyCeiling) => {
                if (!selPos || !selLvl) return;
                const entry = matrix.find(m => m.position === selPos.value);
                selLvl.innerHTML = '';

                const emptyOpt = document.createElement('option');
                emptyOpt.value = '';
                emptyOpt.innerText = '-- Без избрано ниво --';
                selLvl.appendChild(emptyOpt);

                if (entry) {
                    entry.levels.forEach(l => {
                        const opt = document.createElement('option');
                        opt.value = l.level;
                        opt.innerText = `${l.level} (Таван ${l.ceiling} €)`;
                        selLvl.appendChild(opt);
                    });
                }

                if (keepExisting && savedLevel && !Array.from(selLvl.options).some(o => o.value === savedLevel)) {
                    const customOpt = document.createElement('option');
                    customOpt.value = savedLevel;
                    customOpt.innerText = savedLevel;
                    selLvl.appendChild(customOpt);
                }

                if (keepExisting && savedLevel) {
                    selLvl.value = savedLevel;
                } else if (!keepExisting && entry && entry.levels.length > 0) {
                    selLvl.value = entry.levels[0].level;
                } else {
                    selLvl.value = '';
                }
                syncLevelDetails(applyCeiling);
            };

            if (selPos) selPos.addEventListener('change', () => populateLevels(false, true));
            if (selLvl) selLvl.addEventListener('change', () => syncLevelDetails(true));
            populateLevels(true, false);
        } else if (window.canViewFinance()) {
            const lockNote = document.createElement('div');
            lockNote.style.cssText = 'margin-top:8px; padding:9px 12px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; font-size:0.82em; color:#475569; line-height:1.4;';
            lockNote.innerHTML = '🔒 Полетата <b>„Ниво (Админ)“</b> и <b>„Базов бонус (€)“</b> са скрити. Отключете ги с ПИН от бутона <b>„🔒 Покажи Нива &amp; Бонуси“</b>, за да ги видите или промените.';
            area.appendChild(lockNote);
        }
    }

    if (currentTab === 'sklad') {
        const roundQty = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
        const updateSkladOstatuk = () => {
            const start = parseFloat(document.getElementById('inp_Начална наличност')?.value) || 0;
            const deliv = parseFloat(document.getElementById('inp_Доставено')?.value) || 0;
            const used = parseFloat(document.getElementById('inp_Изразходено')?.value) || 0;
            const ostEl = document.getElementById('inp_Остатък');
            if (ostEl) ostEl.value = roundQty(start + deliv - used);
        };

        if (isEditMode && data) {
            const baseUsed = parseFloat(data['Изразходено']) || 0;
            const baseDeliv = parseFloat(data['Доставено']) || 0;
            const matCode = data['ID Детайл'] || '';

            const quickBox = document.createElement('div');
            quickBox.className = 'sklad-quick-box';
            quickBox.style.cssText = 'background:linear-gradient(135deg, #f0fdf4 0%, #eff6ff 100%); border:1.5px solid #93c5fd; border-radius:10px; padding:12px; margin-bottom:16px; box-shadow:0 2px 4px rgba(0,0,0,0.04);';
            quickBox.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                    <span style="font-weight:800; color:#1e3a8a; font-size:0.92em;">⚡ Бързи складови операции (Без смятане на ум)</span>
                    <span style="font-size:0.78em; color:#64748b;">Въведете само промяната</span>
                </div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                    <div style="background:#fff; border:1.5px solid #fed7aa; border-radius:8px; padding:8px 10px;">
                        <label style="display:block; font-size:0.82em; font-weight:800; color:#c2410c; margin-bottom:4px;">
                            🔴 Изпиши (- бр.):
                        </label>
                        <input type="number" id="inp_quick_deduct" class="form-input" placeholder="напр. 25" min="0" step="any" style="border-color:#fb923c; font-weight:800; font-size:1.1em; color:#9a3412;">
                        <div style="font-size:0.73em; color:#78716c; margin-top:3px;">Увеличава Изразходено с въведеното</div>
                    </div>
                    <div style="background:#fff; border:1.5px solid #bbf7d0; border-radius:8px; padding:8px 10px;">
                        <label style="display:block; font-size:0.82em; font-weight:800; color:#15803d; margin-bottom:4px;">
                            🟢 Заприходи (+ бр.):
                        </label>
                        <input type="number" id="inp_quick_add" class="form-input" placeholder="напр. 50" min="0" step="any" style="border-color:#4ade80; font-weight:800; font-size:1.1em; color:#166534;">
                        <div style="font-size:0.73em; color:#78716c; margin-top:3px;">Увеличава Доставено с въведеното</div>
                    </div>
                </div>
            `;
            area.insertBefore(quickBox, area.firstChild);

            setTimeout(() => {
                const qDeduct = document.getElementById('inp_quick_deduct');
                const qAdd = document.getElementById('inp_quick_add');
                if (qDeduct) {
                    qDeduct.addEventListener('input', () => {
                        const val = parseFloat(qDeduct.value) || 0;
                        const el = document.getElementById('inp_Изразходено');
                        if (el) {
                            el.value = roundQty(baseUsed + val);
                            updateSkladOstatuk();
                        }
                    });
                }
                if (qAdd) {
                    qAdd.addEventListener('input', () => {
                        const val = parseFloat(qAdd.value) || 0;
                        const el = document.getElementById('inp_Доставено');
                        if (el) {
                            el.value = roundQty(baseDeliv + val);
                            updateSkladOstatuk();
                        }
                    });
                }
            }, 50);

            // Add bottom button for Card / History (предаваме чистия matCode, без HTML екраниране в JS closure)
            const historyBtn = document.createElement('button');
            historyBtn.type = 'button';
            historyBtn.className = 'btn-primary';
            historyBtn.style.cssText = 'background:#4338ca; width:100%; margin-top:14px; padding:9px 12px; font-weight:800; border-radius:8px; font-size:0.9em;';
            historyBtn.innerHTML = '📜 Виж Картон на материала (История на движенията)';
            historyBtn.onclick = () => openMaterialDossier(matCode);
            area.appendChild(historyBtn);
        } else if (!isEditMode) {
            // In Add Mode: duplicate detection live in form
            setTimeout(() => {
                const inpCode = document.getElementById('inp_ID Детайл');
                if (inpCode) {
                    const warnDiv = document.createElement('div');
                    warnDiv.id = 'skladAddWarn';
                    warnDiv.style.cssText = 'display:none; color:#991b1b; background:#fee2e2; border:1.5px solid #fca5a5; padding:8px 12px; border-radius:6px; font-size:0.85em; font-weight:700; margin-top:6px;';
                    inpCode.parentNode.appendChild(warnDiv);

                    const checkDup = () => {
                        const val = String(inpCode.value || '').trim().toLowerCase();
                        if (!val) { warnDiv.style.display = 'none'; return; }
                        const matchIdx = globalRows.findIndex(r => String(r['ID Детайл'] || '').trim().toLowerCase() === val);
                        if (matchIdx !== -1) {
                            const match = globalRows[matchIdx];
                            const existingQty = match['Остатък'] !== undefined ? match['Остатък'] : (match['Начална наличност'] || 0);
                            warnDiv.innerHTML = `⚠️ Внимание: Този материал (${escapeHtml(match['ID Детайл'] || '')}) вече съществува в склада с наличност <b>${escapeHtml(existingQty)} ${escapeHtml(match['Мерна единица'] || 'бр.')}</b>! <br><button type="button" onclick="closeModal(); openEditModal(${matchIdx});" style="margin-top:6px; background:#dc2626; color:white; border:none; padding:4px 10px; border-radius:4px; font-weight:bold; cursor:pointer;">✏️ Отвори съществуващия запис за редакция</button>`;
                            warnDiv.style.display = 'block';
                        } else {
                            warnDiv.style.display = 'none';
                        }
                    };
                    inpCode.addEventListener('input', checkDup);
                    inpCode.addEventListener('change', checkDup);
                }
            }, 50);
        }

        setTimeout(() => {
            ['inp_Начална наличност', 'inp_Доставено', 'inp_Изразходено'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('input', updateSkladOstatuk);
            });
        }, 50);
    }
}

function openAddModal() { if (window.isViewerMode()) return window.showViewerReadOnlyAlert(); isEditMode = false; editingIndex = null; document.getElementById('modalTitle').innerHTML = '➕ Добавяне: ' + tableConfigs[currentTab].label.replace(/[^а-яА-Я ]/g, '').trim(); buildForm(); document.getElementById('modalBackdrop').style.display = 'flex'; }
function openEditModal(index) { if (window.isViewerMode()) return window.showViewerReadOnlyAlert(); isEditMode = true; editingIndex = index; document.getElementById('modalTitle').innerHTML = '✏️ Редакция: ' + tableConfigs[currentTab].label.replace(/[^а-яА-Я ]/g, '').trim(); buildForm(globalRows[index]); document.getElementById('modalBackdrop').style.display = 'flex'; }
function closeModal() { document.getElementById('modalBackdrop').style.display = 'none'; }

async function fetchAll(table, orderCol, selectCols = '*') {
    const orderBy = orderCol ? { column: orderCol, ascending: true } : null;
    return await window.fetchAllAdminRows(table, selectCols, null, orderBy);
}

async function computeSkladData() {
    const table = 'inventory';
    const [invRes, nomRes, bufferRes, routeRes, pRes] = await Promise.all([
        fetchAll(table, null, '"ID Детайл", "Операция", "Количество"'),
        fetchAll('Номенклатура', null, '"ID Детайл", "Вътрешно име"'),
        fetchAll('sklad_bufferi', null, '"ID Детайл", "Буфер", "% Брак", "Операция"'),
        fetchAll('marshruti', null, '"Код на детайла", "Име на операция", "№ Операция", "Инструкция за оставяне"'),
        window.fetchAllAdminRows('otcheti', '"ID Детайл", "Количество", "Операция"', q => q.ilike('Операция', '%Опаковане%').eq('Статус', 'Отчетено'))
    ]);
    const firstErr = invRes.error || nomRes.error || bufferRes.error || routeRes.error || pRes.error;
    if (firstErr) {
        console.error('Грешка при зареждане на Склад данни:', firstErr);
        throw firstErr;
    }

    let bufferEntriesMap = {};
    let bufferEntriesList = [];
    if (bufferRes.data) {
        bufferRes.data.forEach(b => {
            let code = String(b['ID Детайл']).trim().toLowerCase();
            let opRaw = String(b['Операция'] || '').trim();
            let opKey = opRaw ? opRaw.toLowerCase() : 'готов продукт';
            let entry = {
                code,
                buf: parseFloat(b['Буфер']) || 0,
                scrap: parseFloat(b['% Брак']) || 0,
                opRaw: opRaw || 'Готов продукт',
                opKey
            };
            bufferEntriesMap[code + '||' + opKey] = entry;
        });
        bufferEntriesList = Object.values(bufferEntriesMap);
    }

    let nomNameMap = {};
    if (nomRes.data) {
        nomRes.data.forEach(n => {
            let c = String(n['ID Детайл']).trim().toLowerCase();
            nomNameMap[c] = n['Вътрешно име'] || n['ID Детайл'];
        });
    }

    let routeMap = {};
    let lastDropoffMap = {};
    if (routeRes.data) {
        let routeGroups = {};
        routeRes.data.forEach(r => {
            let code = String(r['Код на детайла']).trim().toLowerCase();
            let op = String(r['Име на операция']).trim().toLowerCase();
            let dropoff = String(r['Инструкция за оставяне'] || '').trim();
            if (dropoff) {
                if (!routeMap[code]) routeMap[code] = {};
                routeMap[code][op] = dropoff;
            }
            if (!routeGroups[code]) routeGroups[code] = [];
            routeGroups[code].push(r);
        });
        Object.keys(routeGroups).forEach(code => {
            let ops = routeGroups[code];
            ops.sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
            let lastOpDropoff = String(ops[ops.length - 1]['Инструкция за оставяне'] || '').trim();
            if (lastOpDropoff) {
                lastDropoffMap[code] = lastOpDropoff;
            }
        });
    }

    let packingData = (pRes && pRes.data) ? pRes.data : [];

    let packedByDetail = {};
    let packedDetailsByBox = {};
    packingData.forEach(p => {
        let code = String(p['ID Детайл']).trim().toLowerCase();
        let qty = parseFloat(p['Количество']) || 0;
        let op = String(p['Операция']);
        let boxMatch = op.match(/Кашон №\s*(.+)/i);
        let box = boxMatch ? boxMatch[1].trim() : 'Неизвестен';

        if (!packedByDetail[code]) {
            packedByDetail[code] = 0;
            packedDetailsByBox[code] = {};
        }
        packedByDetail[code] += qty;
        packedDetailsByBox[code][box] = (packedDetailsByBox[code][box] || 0) + qty;
    });

    let rows = [];
    (invRes.data || []).forEach(item => {
        let code = String(item['ID Детайл']).trim().toLowerCase();
        let qty = parseFloat(item['Количество']) || 0;
        let opKey = String(item['Операция'] || '').trim().toLowerCase();
        let matchedBuf = bufferEntriesMap[code + '||' + opKey] || null;
        let buf = matchedBuf ? matchedBuf.buf : 0;
        let scrap = matchedBuf ? matchedBuf.scrap : 0;

        let isGpItem = (opKey === 'готов продукт');
        let isBufferRow = Boolean(matchedBuf);

        let opName = item['Операция'] || '';

        let reservedQty = 0;
        let reservedStr = "0";
        if (isGpItem) {
            reservedQty = packedByDetail[code] || 0;
            if (reservedQty > 0) {
                let boxTexts = [];
                Object.keys(packedDetailsByBox[code]).forEach(b => {
                    if (b !== 'Неизвестен') {
                        boxTexts.push(`${packedDetailsByBox[code][b]} бр в Кашон №${b}`);
                    } else {
                        boxTexts.push(`${packedDetailsByBox[code][b]} бр опаковани (чакащи кашон)`);
                    }
                });
                reservedStr = boxTexts.join(', ');
            }
        }

        let freeQty = isGpItem ? Math.max(0, qty - reservedQty) : qty;

        let loc = '';
        if (isGpItem) {
            loc = lastDropoffMap[code] || 'Склад Готови Детайли';
        } else {
            loc = (routeMap[code] && routeMap[code][opKey]) ? routeMap[code][opKey] : 'Буфер';
        }

        let shouldShowEmpty = (buf > 0 || (scrap > 0 && scrap !== 20)) && isBufferRow;

        if (qty !== 0 || shouldShowEmpty || reservedQty > 0) {
            rows.push({
                "RawPlanId": "",
                "ID Детайл": item['ID Детайл'],
                "Име": nomNameMap[code] || item['ID Детайл'],
                "Локация": loc,
                "Операция": opName,
                "Оригинална Операция": opName,
                "Общо": qty,
                "Запазени": reservedStr,
                "Свободни": freeQty,
                "Минимално количество/Буфер": isBufferRow ? buf : 0,
                "% Брак": isBufferRow ? scrap : 0
            });
        }
    });

    bufferEntriesList.forEach(be => {
        let code = be.code;
        let buf = be.buf;
        let scrap = be.scrap || 0;
        let targetOpKey = be.opKey;
        let targetOpDisplay = be.opRaw || 'Готов продукт';

        let shouldShowEmpty = buf > 0 || (scrap > 0 && scrap !== 20);

        if (shouldShowEmpty && !rows.some(r => String(r['ID Детайл']).trim().toLowerCase() === code && String(r['Операция']).toLowerCase() === targetOpKey)) {
            rows.push({
                "RawPlanId": "",
                "ID Детайл": code.toUpperCase(),
                "Име": nomNameMap[code] || code,
                "Локация": (targetOpKey === 'готов продукт') ? (lastDropoffMap[code] || 'Склад Готови Детайли') : ((routeMap[code] && routeMap[code][targetOpKey]) ? routeMap[code][targetOpKey] : 'Буфер'),
                "Операция": targetOpDisplay,
                "Оригинална Операция": targetOpDisplay,
                "Общо": 0,
                "Запазени": "0",
                "Свободни": 0,
                "Минимално количество/Буфер": buf,
                "% Брак": scrap
            });
        }
    });

    return rows;
}



// backflushSimulation removed as it is no longer used

async function saveForm(e) {
    e.preventDefault();
    if (window.isViewerMode()) return window.showViewerReadOnlyAlert();
    const config = tableConfigs[currentTab]; const btn = e.target.querySelector('button[type="submit"]'); btn.innerText = 'Записване...'; btn.disabled = true;

    if (currentTab === 'sklad_inventory') {
        const escBufIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
        const saveSkladBufferSafe = async (detCode, opName, resolveTargetFn) => {
            let prevQ = client.from('sklad_bufferi').select('*').ilike('ID Детайл', escBufIlike(detCode));
            if (opName) prevQ = prevQ.ilike('Операция', escBufIlike(opName));
            const { data: prevRows, error: prevErr } = await prevQ;
            if (prevErr) throw prevErr;

            const { bufferQty: targetBuf, scrapPct: targetScrap } = resolveTargetFn(prevRows || []);
            let delBuf = client.from('sklad_bufferi').delete().ilike('ID Детайл', escBufIlike(detCode));
            if (opName) delBuf = delBuf.ilike('Операция', escBufIlike(opName));
            const { error: delBufErr } = await delBuf;
            if (delBufErr) throw delBufErr;

            const { error: bufError } = await client.from('sklad_bufferi').insert([{
                "ID Детайл": detCode,
                "Операция": opName,
                "Буфер": targetBuf,
                "% Брак": targetScrap
            }]);
            if (bufError) {
                if (prevRows && prevRows.length > 0) {
                    try {
                        await client.from('sklad_bufferi').insert(prevRows);
                    } catch (restoreErr) {
                        console.warn('Грешка при възстановяване на предишен буфер:', restoreErr);
                    }
                }
                throw bufError;
            }
        };

        try {
            if (!isEditMode) {
                const det = document.getElementById('inp_skladDetail').value.trim();
                const op = document.getElementById('inp_skladOp').value.trim();
                const qty = parseFloat(document.getElementById('inp_skladQty')?.value) || 0;
                const bufferQty = parseFloat(document.getElementById('inp_skladQtyBuffer')?.value) || 0;
                const scrapInput = document.getElementById('inp_skladScrap')?.value || "";
                const scrap = parseFloat(scrapInput) || 0;
                const defectsQty = parseFloat(document.getElementById('inp_skladDefects')?.value) || 0;
                if (!det || !op || (qty === 0 && bufferQty === 0 && scrapInput === "" && defectsQty === 0)) throw new Error("Моля, въведете поне едно количество (физическо, буфер, брак бройки) или % свръхпроизводство.");

                if (qty !== 0 && defectsQty !== 0) throw new Error("Можете да въведете само едното: Количество или Брак!");

                let normalizedAddOp = op.trim();
                let opNameNormalized = normalizedAddOp.toLowerCase();
                if (qty !== 0 || defectsQty !== 0 || bufferQty !== 0 || scrapInput !== "") {
                    const escRouteIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
                    const { data: routeData } = await client.from('marshruti').select('*').ilike('Код на детайла', escRouteIlike(det.toLowerCase()));
                    if (routeData && routeData.length > 0) {
                        routeData.sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
                        let lastOp = String(routeData[routeData.length - 1]['Име на операция'] || '').trim().toLowerCase();
                        if (opNameNormalized === lastOp || opNameNormalized === 'готов детайл') {
                            opNameNormalized = 'готов продукт';
                            normalizedAddOp = 'готов продукт';
                        }
                    } else if (opNameNormalized === 'готов детайл') {
                        opNameNormalized = 'готов продукт';
                        normalizedAddOp = 'готов продукт';
                    }
                }

                if (qty !== 0 || defectsQty !== 0) {
                    Swal.fire({ title: 'Записване на наличности...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

                    let cleanDet = det.toLowerCase();
                    let opName = opNameNormalized;
                    let tName = 'inventory';

                    const escEditIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
                    let query = client.from(tName).select('*').ilike('ID Детайл', escEditIlike(cleanDet)).ilike('Операция', escEditIlike(opName));
                    let { data: currData, error: currFetchErr } = await query;
                    if (currFetchErr) {
                        Swal.close();
                        throw currFetchErr;
                    }

                    let currentStock = 0;
                    let exactDet = det;
                    let exactOp = opName;
                    if (currData && currData.length > 0) {
                        currentStock = parseFloat(currData[0]['Количество']) || 0;
                        exactDet = currData[0]['ID Детайл'];
                        exactOp = currData[0]['Операция'];
                    }

                    let newTotal = currentStock + qty - defectsQty;

                    if (newTotal < 0) {
                        Swal.close();
                        throw new Error(`Недостатъчна наличност! Опитвате се да извадите повече бройки, отколкото има в склада (Налични: ${currentStock}).`);
                    }

                    const adminActor = getAdminDisplayName();
                    let auditNewData = { "ID Детайл": cleanDet, "Разлика": (qty !== 0 ? qty : -defectsQty), "Ново Количество": newTotal, "Операция": opName };

                    let payload = { "ID Детайл": exactDet, "Операция": exactOp, "Количество": newTotal };
                    let { error: upsertErr } = await client.from(tName).upsert([payload], { onConflict: 'ID Детайл, Операция' });
                    if (upsertErr) throw upsertErr;

                    const rollbackInventory = async () => {
                        try {
                            await client.from(tName).upsert([{ "ID Детайл": exactDet, "Операция": exactOp, "Количество": currentStock }], { onConflict: 'ID Детайл, Операция' });
                        } catch (rbErr) {
                            console.error('Inventory rollback failed:', rbErr);
                        }
                    };

                    if (qty !== 0) {
                        let otchetiPayload = {
                            "ID План": null,
                            "ID Детайл": exactDet,
                            "Операция": exactOp,
                            "Количество": qty,
                            "Статус": "Отчетено",
                            "Оператор": `СИСТЕМА (Корекция наличност) — ${adminActor}`,
                            "Дата": new Date().toISOString()
                        };
                        const { error: otchErr } = await client.from('otcheti').insert([otchetiPayload]);
                        if (otchErr) {
                            await rollbackInventory();
                            throw otchErr;
                        }
                    }

                    if (defectsQty > 0) {
                        let brakPayload = {
                            "ID План": null,
                            "ID Детайл": exactDet,
                            "Операция": exactOp,
                            "Количество": defectsQty,
                            "Статус": "Брак",
                            "Оператор": `СИСТЕМА (Корекция наличност - Брак) — ${adminActor}`,
                            "Дата": new Date().toISOString()
                        };
                        const { error: brakErr } = await client.from('otcheti').insert([brakPayload]);
                        if (brakErr) {
                            await rollbackInventory();
                            throw brakErr;
                        }
                    }

                    await insertAdminAuditLog({ table_name: tName, action_type: 'MANUAL_ADJUSTMENT', old_data: { "Количество": currentStock }, new_data: auditNewData });
                }

                if (bufferQty !== 0 || scrapInput !== "") {
                    Swal.fire({ title: 'Запазване на буфер...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
                    await saveSkladBufferSafe(det, normalizedAddOp, (prevRows) => {
                        const currentBuffer = prevRows.length > 0 ? (parseFloat(prevRows[0]['Буфер']) || 0) : 0;
                        const currentScrap = prevRows.length > 0 ? (parseFloat(prevRows[0]['% Брак']) || 0) : 0;
                        return {
                            bufferQty: currentBuffer + bufferQty,
                            scrapPct: scrapInput !== "" ? parseFloat(scrapInput) : currentScrap
                        };
                    });
                }

                Swal.fire({ icon: 'success', title: 'Успешно добавено в склада!', timer: 1500, showConfirmButton: false });
            } else {
                const det = document.getElementById('inp_skladDetail').value.trim();
                const realOpEl = document.getElementById('inp_skladRealOp');
                const op = (realOpEl && realOpEl.value) ? realOpEl.value.trim() : document.getElementById('inp_skladOp').value.trim();
                const oldQty = parseFloat(document.getElementById('inp_skladOldQty').value) || 0;
                const newQty = parseFloat(document.getElementById('inp_skladQty').value) || 0;
                const newBuffer = parseFloat(document.getElementById('inp_skladBuffer').value) || 0;
                const newScrap = parseFloat(document.getElementById('inp_skladScrap').value) || 0;
                const diff = newQty - oldQty;

                if (diff !== 0) {
                    Swal.fire({ title: 'Записване на наличности...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
                    let tName = 'inventory';
                    let opName = op.trim().toLowerCase();
                    if (opName === 'готов детайл') opName = 'готов продукт';
                    let cleanDet = det.trim();

                    const escEditIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
                    let query = client.from(tName).select('*').ilike('ID Детайл', escEditIlike(cleanDet)).ilike('Операция', escEditIlike(opName));
                    let { data: currData, error: currFetchErr } = await query;
                    if (currFetchErr) {
                        Swal.close();
                        throw currFetchErr;
                    }

                    let currentStock = 0;
                    let exactDet = cleanDet;
                    let exactOp = opName;
                    if (currData && currData.length > 0) {
                        currentStock = parseFloat(currData[0]['Количество']) || 0;
                        exactDet = currData[0]['ID Детайл'];
                        exactOp = currData[0]['Операция'];
                    }
                    let newTotal = currentStock + diff;

                    if (newTotal < 0) {
                        Swal.close();
                        throw new Error(`Недостатъчна наличност! Опитвате се да извадите повече бройки, отколкото има в склада (Налични: ${currentStock}).`);
                    }

                    let didUpdateExisting = false;
                    let insertedNewInv = false;
                    if (currData && currData.length > 0) {
                        const { data: updatedInvRows, error: updInvErr } = await client
                            .from(tName)
                            .update({ "Количество": newTotal })
                            .eq('ID Детайл', exactDet)
                            .eq('Операция', exactOp)
                            .eq('Количество', currentStock)
                            .select();
                        if (updInvErr) throw updInvErr;
                        if (!updatedInvRows || updatedInvRows.length === 0) {
                            throw new Error('Наличността беше променена междувременно от друг потребител или терминал. Моля, опреснете и опитайте отново.');
                        }
                        didUpdateExisting = true;
                    } else {
                        let payload = { "ID Детайл": exactDet, "Операция": exactOp, "Количество": newTotal };
                        let { error: upsertErr } = await client.from(tName).upsert([payload], { onConflict: 'ID Детайл, Операция' });
                        if (upsertErr) throw upsertErr;
                        insertedNewInv = true;
                    }

                    let otchetiPayload = {
                        "ID План": null,
                        "ID Детайл": exactDet,
                        "Операция": exactOp,
                        "Количество": diff,
                        "Статус": "Отчетено",
                        "Оператор": `СИСТЕМА (Корекция наличност) — ${getAdminDisplayName()}`,
                        "Дата": new Date().toISOString()
                    };
                    const { error: otchEditErr } = await client.from('otcheti').insert([otchetiPayload]);
                    if (otchEditErr) {
                        if (didUpdateExisting) {
                            await client.from(tName)
                                .update({ "Количество": currentStock })
                                .eq('ID Детайл', exactDet)
                                .eq('Операция', exactOp);
                        } else if (insertedNewInv) {
                            await client.from(tName)
                                .delete()
                                .eq('ID Детайл', exactDet)
                                .eq('Операция', exactOp);
                        }
                        throw otchEditErr;
                    }

                    let auditNewData = { "ID Детайл": exactDet, "Операция": exactOp, "Разлика": diff, "Ново Количество": newTotal };
                    await insertAdminAuditLog({ table_name: tName, action_type: 'UPDATE', old_data: { "Количество": oldQty }, new_data: auditNewData });
                }


                let bufOp = op.trim();
                if (bufOp.toLowerCase() === 'готов детайл') bufOp = 'готов продукт';
                await saveSkladBufferSafe(det, bufOp, () => ({ bufferQty: newBuffer, scrapPct: newScrap }));

                Swal.fire({ icon: 'success', title: 'Успешен запис!', timer: 1500, showConfirmButton: false });
            }
            if (window.invalidateAdminCache) window.invalidateAdminCache();
            closeModal(); loadCurrentTableData(true);
        } catch (err) { Swal.fire('Грешка', err.message, 'error'); } finally { btn.innerText = 'Запази запис'; btn.disabled = false; }
        return;
    }

    let payload = {};
    config.fields.forEach(f => {
        const el = document.getElementById('inp_' + f.name);
        if (el && !f.readonly && !(isEditMode && f.readonlyOnEdit)) {
            let val = el.value;
            if (f.type === 'number') {
                val = parseFloat(val) || 0;
            } else if (f.type === 'date' && val === "") {
                val = null;
            }
            payload[f.name] = val;
        }
    });
    if (currentTab === 'nomenklatura') {
        const isMat = payload['Тип'] && String(payload['Тип']).trim().toLowerCase() === 'материал';
        const parsedPack = parseFloat(String(payload['pack_size'] ?? '').replace(',', '.'));
        payload['pack_size'] = (isMat && !isNaN(parsedPack) && parsedPack > 0) ? parsedPack : null;
    }
    if (currentTab === 'sklad') {
        let startQty = parseFloat(payload['Начална наличност']) || 0;
        let delivQty = parseFloat(payload['Доставено']) || 0;
        let usedQty = parseFloat(payload['Изразходено']) || 0;
        payload['Остатък'] = Math.round((startQty + delivQty - usedQty) * 10000) / 10000;
        const parsedPack = parseFloat(String(payload['pack_size'] ?? '').replace(',', '.'));
        payload['pack_size'] = (!isNaN(parsedPack) && parsedPack > 0) ? parsedPack : null;

        if (!isEditMode) {
            const newCode = String(payload['ID Детайл'] || '').trim().toLowerCase();
            const existingRowIndex = globalRows.findIndex(r => String(r['ID Детайл'] || '').trim().toLowerCase() === newCode);
            if (existingRowIndex !== -1) {
                const existing = globalRows[existingRowIndex];
                const existingQty = existing['Остатък'] !== undefined ? existing['Остатък'] : (existing['Начална наличност'] || 0);
                btn.innerText = 'Запази запис';
                btn.disabled = false;
                Swal.fire({
                    icon: 'warning',
                    title: 'Материалът вече съществува!',
                    html: `В склада вече има позиция <b>"${escapeHtml(existing['ID Детайл'])}"</b>!<br><br>Текущ остатък: <b>${escapeHtml(existingQty)} ${escapeHtml(existing['Мерна единица'] || 'бр.')}</b>.<br><br>Не създавайте нов ред, за да не се получават дубликати!<br>Желаете ли да отворите съществуващия запис за редакция (изписване / заприходяване)?`,
                    showCancelButton: true,
                    confirmButtonText: '✏️ Отвори за редакция',
                    cancelButtonText: 'Отказ',
                    confirmButtonColor: '#3b82f6'
                }).then((res) => {
                    if (res.isConfirmed) {
                        openEditModal(existingRowIndex);
                    }
                });
                return;
            }
        }
    }
    if (currentTab === 'personal') {
        payload['Имейл'] = String(payload['Имейл'] || '').trim().toLowerCase();
        payload['Име'] = String(payload['Име'] || '').trim();
        payload['Длъжност'] = String(payload['Длъжност'] || '').trim();
        const rawPinInput = (payload['password'] !== undefined && payload['password'] !== null)
            ? String(payload['password']).trim()
            : '';
        if (isEditMode) {
            if (window.isFinanceUnlocked() && rawPinInput !== '') {
                payload['password'] = rawPinInput;
            } else {
                delete payload['password'];
            }
        } else {
            payload['password'] = rawPinInput || null;
        }

        if (window.isFinanceUnlocked()) {
            payload['Ниво'] = String(payload['Ниво'] || '').trim() || null;
            payload['Базов бонус'] = Math.max(0, parseFloat(payload['Базов бонус']) || 0);
        } else if (isEditMode) {
            delete payload['Ниво'];
            delete payload['Базов бонус'];
        } else {
            payload['Ниво'] = null;
            payload['Базов бонус'] = 0;
        }

        if (!payload['Имейл']) {
            btn.innerText = 'Запази запис';
            btn.disabled = false;
            Swal.fire('Внимание', 'Моля, въведете имейл на служителя.', 'warning');
            return;
        }

        const currentEditId = (isEditMode && globalRows[editingIndex]) ? globalRows[editingIndex][config.key] : null;
        const dupEmailRow = (globalRows || []).find(r =>
            String(r['Имейл'] || '').trim().toLowerCase() === payload['Имейл'] &&
            (!isEditMode || r[config.key] !== currentEditId)
        );
        if (dupEmailRow) {
            btn.innerText = 'Запази запис';
            btn.disabled = false;
            Swal.fire('Дублиран имейл', `В Персонал вече има запис за ${payload['Имейл']} (${dupEmailRow['Име'] || 'без име'}).`, 'warning');
            return;
        }
    }
    let planAlreadyUpdatedOnShip = false;
    try {
        if (currentTab === 'plan' && payload['Статус'] === '🚚 Изпратен') {
            let oldStatus = isEditMode ? globalRows[editingIndex]['Статус'] : null;
            if (oldStatus !== '🚚 Изпратен') {
                let detailID = payload['ID Детайл'];
                if (!detailID && isEditMode) detailID = globalRows[editingIndex]['ID Детайл'];
                let qtyToDeduct = payload['Целево количество'] || 0;

                Swal.fire({ title: 'Проверка на маршрут и наличности...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

                const escShipIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
                const { data: routeData, error: routeErr } = await client.from('marshruti').select('*').ilike('Код на детайла', escShipIlike(detailID));
                if (routeErr) throw routeErr;

                let selectedOp = '';
                if (routeData && routeData.length > 0) {
                    routeData.sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
                    selectedOp = String(routeData[routeData.length - 1]['Име на операция']).trim();
                } else {
                    Swal.close();
                    throw new Error("Не е намерена маршрутна карта за този детайл. Не може да се определи последната операция!");
                }

                const { data: stockData, error: stockErr } = await client.from('inventory').select('*').ilike('ID Детайл', escShipIlike(detailID));
                if (stockErr) throw stockErr;

                let availableStock = 0;
                if (stockData && stockData.length > 0) {
                    stockData.forEach(row => {
                        const rowOp = String(row['Операция'] || '').trim().toLowerCase();
                        if (rowOp === 'готов продукт') {
                            availableStock += parseFloat(row['Количество'] !== undefined ? row['Количество'] : row['Наличност в цеха']) || 0;
                        }
                    });
                }

                if (availableStock < qtyToDeduct) {
                    Swal.close();
                    throw new Error(`Няма достатъчно завършени бройки в Склад Детайли (Готов продукт / след ${selectedOp})! Налични: ${availableStock} бр., Опитвате да изпратите: ${qtyToDeduct} бр.`);
                }

                Swal.fire({ title: 'Изписване от склад...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
                const shipPlanRow = (isEditMode && globalRows[editingIndex]) ? globalRows[editingIndex] : null;
                const shipPlanIdVal = (shipPlanRow && shipPlanRow.id !== undefined) ? String(shipPlanRow.id) : null;

                if (isEditMode && shipPlanRow) {
                    const { data: claimedPlan, error: claimErr } = await client
                        .from(config.table)
                        .update(payload)
                        .eq(config.key, shipPlanRow[config.key])
                        .neq('Статус', '🚚 Изпратен')
                        .select();
                    if (claimErr) throw claimErr;
                    if (!claimedPlan || claimedPlan.length === 0) {
                        throw new Error('Този план вече е бил експедиран от друг потребител.');
                    }
                    planAlreadyUpdatedOnShip = true;
                }

                let otchetiPayload = { "ID План": shipPlanIdVal, "ID Детайл": detailID, "Операция": selectedOp, "Количество": -qtyToDeduct, "Статус": "Отчетено", "Оператор": `СИСТЕМА (Експедиция) — ${getAdminDisplayName()}`, "Дата": new Date().toISOString() };
                const { error: otchetiErr } = await client.from('otcheti').insert([otchetiPayload]);
                if (otchetiErr) {
                    if (planAlreadyUpdatedOnShip && shipPlanRow) {
                        await client.from(config.table).update({ 'Статус': oldStatus || 'Завършен' }).eq(config.key, shipPlanRow[config.key]);
                    }
                    throw otchetiErr;
                }

                // Маркираме опакованите кашони за този план като 'Изпратено', за да не се приспадат двойно като 'Запазени'
                if (shipPlanIdVal) {
                    const { error: updPackErr } = await client.from('otcheti')
                        .update({ 'Статус': 'Изпратено' })
                        .eq('ID План', shipPlanIdVal)
                        .ilike('Операция', '%Опаковане%')
                        .eq('Статус', 'Отчетено');
                    if (updPackErr) {
                        console.warn('Грешка при актуализиране на Опаковане при експедиция:', updPackErr);
                        Swal.fire('⚠️ Частична грешка', 'Планът е експедиран, но кашоните от „Опаковане“ не бяха маркирани като „Изпратено“: ' + updPackErr.message, 'warning');
                    }
                }
            }
        }

        const escapeLikePattern = (str) => String(str || '').replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
        const applyPorachkaSkladIncrement = async (itemCodeRaw, qtyRaw) => {
            const itemCode = String(itemCodeRaw || '').trim();
            const qty = parseFloat(qtyRaw) || 0;
            if (!itemCode || qty <= 0) return;

            const { data: skData, error: skErr } = await client.from('sklad')
                .select('*')
                .ilike('ID Детайл', escapeLikePattern(itemCode));
            if (skErr) throw skErr;
            if (!skData || skData.length === 0) {
                throw new Error(`Материалът "${itemCode}" не е намерен в Склад Материали (sklad). Добавете го първо в склада или проверете точното име, за да не се приеме поръчката без заприходяване.`);
            }
            const matchedRow = skData.find(s => String(s['ID Детайл'] || '').trim() === itemCode) || skData[0];
            const matchedKey = matchedRow['ID Детайл'];
            const currentDostaveno = parseFloat(matchedRow['Доставено']) || 0;
            const currentOstatuk = parseFloat(matchedRow['Остатък']) || 0;
            let updSkQuery = client.from('sklad').update({
                'Доставено': currentDostaveno + qty,
                'Остатък': currentOstatuk + qty
            }).eq('ID Детайл', matchedKey);
            if (matchedRow['Доставено'] === null || matchedRow['Доставено'] === undefined) updSkQuery = updSkQuery.is('Доставено', null);
            else updSkQuery = updSkQuery.eq('Доставено', matchedRow['Доставено']);
            if (matchedRow['Остатък'] === null || matchedRow['Остатък'] === undefined) updSkQuery = updSkQuery.is('Остатък', null);
            else updSkQuery = updSkQuery.eq('Остатък', matchedRow['Остатък']);
            const { data: updSkRows, error: updSkErr } = await updSkQuery.select();
            if (updSkErr) throw updSkErr;
            if (!updSkRows || updSkRows.length === 0) {
                throw new Error(`Наличността на "${itemCode}" беше променена едновременно от друг потребител. Моля, опреснете и опитайте отново.`);
            }
        };

        if (isEditMode) {
            const row = globalRows[editingIndex];
            const keyVal = row[config.key];
            if (currentTab === 'sklad') {
                let query = client.from('sklad').update(payload).eq(config.key, keyVal);
                if (row['Изразходено'] !== undefined) {
                    query = row['Изразходено'] === null ? query.is('Изразходено', null) : query.eq('Изразходено', row['Изразходено']);
                }
                if (row['Начална наличност'] !== undefined) {
                    query = row['Начална наличност'] === null ? query.is('Начална наличност', null) : query.eq('Начална наличност', row['Начална наличност']);
                }
                const { data: updatedRows, error } = await query.select();
                if (error) throw error;
                if (!updatedRows || updatedRows.length === 0) {
                    throw new Error('Записът е бил променен междувременно от друг потребител. Моля, опреснете таблицата и опитайте отново.');
                }
                Swal.fire({ icon: 'success', title: 'Успешно запазено!', timer: 1000, showConfirmButton: false });
            } else if (currentTab === 'porachki' && payload['Статус'] === 'Прието' && row['Статус'] !== 'Прието') {
                let ordQuery = client.from(config.table).update(payload).eq(config.key, keyVal);
                if (row['Статус'] === null || row['Статус'] === undefined) {
                    ordQuery = ordQuery.is('Статус', null);
                } else {
                    ordQuery = ordQuery.neq('Статус', 'Прието');
                }
                const { data: updatedOrderRows, error: ordErr } = await ordQuery.select();
                if (ordErr) throw ordErr;
                if (!updatedOrderRows || updatedOrderRows.length === 0) {
                    throw new Error('Поръчката вече е била приета или променена от друг потребител. Моля, опреснете таблицата.');
                }
                try {
                    await applyPorachkaSkladIncrement(payload['Материал'], payload['Количество']);
                } catch (skladErr) {
                    await client.from(config.table).update({
                        'Статус': row['Статус'] ?? 'Поръчано',
                        'Дата на приемане': row['Дата на приемане'] ?? null
                    }).eq(config.key, keyVal);
                    throw skladErr;
                }
                Swal.fire({ icon: 'success', title: 'Успешно запазено!', timer: 1000, showConfirmButton: false });
            } else {
                if (!planAlreadyUpdatedOnShip) {
                    const { error } = await client.from(config.table).update(payload).eq(config.key, keyVal);
                    if (error) throw error;
                }
                Swal.fire({ icon: 'success', title: 'Успешно запазено!', timer: 1000, showConfirmButton: false });

                if (currentTab === 'plan' && payload['Статус'] === '🚚 Изпратен') {
                    if (typeof checkAndGenerateArchive === 'function') {
                        let m = payload['Месец'] || (globalRows && globalRows[editingIndex] ? globalRows[editingIndex]['Месец'] : null);
                        let y = payload['Година'] || (globalRows && globalRows[editingIndex] ? globalRows[editingIndex]['Година'] : null);
                        if (m && y) await checkAndGenerateArchive(m, parseInt(y));
                    }
                }
            }
        }
        else {
            let inserts = [payload];

            if (currentTab === 'plan') {
                const phantoms = {
                    "575-91001-9": "Ф63.4 204J",
                    "h25-f1e": "Кв. Фл. 22108201Е",
                    "575-60021": "Капак с китайски отливки"
                };
                let code = String(payload['Вътрешно име'] || '').trim().toLowerCase();
                if (phantoms[code]) {
                    let phantomPayload = { ...payload };
                    phantomPayload['Вътрешно име'] = phantoms[code];
                    inserts.push(phantomPayload);
                }
            }

            if (currentTab === 'porachki' && payload['Статус'] === 'Прието') {
                const { data: insertedOrderRows, error } = await client.from(config.table).insert(inserts).select('id');
                if (error) throw error;
                try {
                    await applyPorachkaSkladIncrement(payload['Материал'], payload['Количество']);
                } catch (skladErr) {
                    if (insertedOrderRows && insertedOrderRows[0] && insertedOrderRows[0].id !== undefined) {
                        await client.from(config.table).delete().eq('id', insertedOrderRows[0].id);
                    }
                    throw skladErr;
                }
            } else {
                const { error } = await client.from(config.table).insert(inserts);
                if (error) throw error;
            }
            Swal.fire({ icon: 'success', title: 'Успешно добавено!', timer: 1000, showConfirmButton: false });
        }

        if (currentTab === 'porachki') {
            let isNewOrder = !isEditMode;
            let isChangedToPorachano = isEditMode && payload['Статус'] === 'Поръчано' && globalRows[editingIndex]['Статус'] !== 'Поръчано';
            if (isNewOrder || isChangedToPorachano) {
                let recipient = payload['Имейл на доставчик'] || '';
                let materialName = payload['Материал'] || '';
                let orderQty = payload['Количество'] || 0;
                let subject = encodeURIComponent("Поръчка на материал: " + materialName);
                let body = encodeURIComponent(`Здравейте,\n\nБихме искали да поръчаме следната позиция:\nМатериал: ${materialName}\nКоличество: ${orderQty} бр.\n\nМоля да потвърдите получаването на поръчката и очаквано време за доставка.\n\nПоздрави,`);

                // Вместо mailto, директно отваряме Gmail (понеже видях, че ползвате Gmail)
                let gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(recipient)}&su=${subject}&body=${body}`;
                // Отваряме в нов, по-малък прозорец (popup), за да не изгубите админ панела
                window.open(gmailUrl, 'GmailPopup', 'width=800,height=600,left=200,top=100,scrollbars=yes');
            }
        }

        if (currentTab === 'tooling_sklad') {
            let isChangedToPorachano = payload['order_status'] === 'Поръчано' && (!isEditMode || (globalRows[editingIndex] && globalRows[editingIndex]['order_status'] !== 'Поръчано'));
            if (isChangedToPorachano) {
                let toolName = (payload['item_code'] || '') + (payload['name'] ? ' (' + payload['name'] + ')' : '');
                let orderQty = payload['min_quantity'] || 10;
                let machine = payload['machine_name'] || 'Цех';
                let supplier = payload['supplier'] || '';
                let packSize = parseFloat(payload['pack_size']) || 10;
                let packLine = '';
                if (packSize > 1) {
                    let boxes = (orderQty % packSize === 0) ? (orderQty / packSize) : (orderQty / packSize).toFixed(1);
                    packLine = ` (${boxes} ${boxes == 1 ? 'кутия' : 'кутии'} по ${packSize} бр.)`;
                }
                let recipient = supplier ? (localStorage.getItem('tooling_supplier_email_' + supplier.trim().toLowerCase()) || '') : '';
                let subject = encodeURIComponent("Поръчка на инструментална екипировка: " + toolName);
                let body = encodeURIComponent(`Здравейте,\n\nБихме искали да поръчаме следната позиция за нашето производство:\nАртикул / Пластина: ${toolName}\nКоличество: ${orderQty} бр.${packLine}\nПредназначение: Машина ${machine}\n\nМоля да потвърдите получаването на поръчката и очаквано време за доставка.\n\nПоздрави,`);

                let gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(recipient)}&su=${subject}&body=${body}`;
                window.open(gmailUrl, 'GmailPopup', 'width=800,height=600,left=200,top=100,scrollbars=yes');
            }
        }
        if (window.invalidateAdminCache) window.invalidateAdminCache();
        closeModal(); loadCurrentTableData(true);
        if (currentTab === 'personal' && typeof loadPersonnelSidebar === 'function') loadPersonnelSidebar();
    } catch (err) { Swal.fire('Грешка', err.message, 'error'); } finally { btn.innerText = 'Запази запис'; btn.disabled = false; }
}

async function deleteItem(index) {
    if (window.isViewerMode()) return window.showViewerReadOnlyAlert();
    const config = tableConfigs[currentTab]; const row = globalRows[index];

    if (currentTab === 'sklad_inventory') {
        const res = await Swal.fire({ title: 'Нулиране на наличността?', text: `Наличността за ${row['ID Детайл']} (${row['Операция']}) ще бъде зададена на 0.`, icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', confirmButtonText: 'Да, нулирай!', cancelButtonText: 'Отказ' });
        if (res.isConfirmed) {
            try {
                Swal.fire({ title: 'Записване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
                const tName = 'inventory';
                const rawDet = String(row['ID Детайл'] || '').trim();
                const rawOp = String(row['Оригинална Операция'] || row['Операция'] || '').trim();
                let opName = rawOp.toLowerCase();
                if (opName === 'готов детайл') opName = 'готов продукт';
                const cleanDet = rawDet.toLowerCase();
                const oldQty = parseFloat(row['Общо']) || 0;

                const escDelIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
                const { data: deletedRows, error } = await client
                    .from(tName)
                    .delete()
                    .ilike('ID Детайл', escDelIlike(cleanDet))
                    .ilike('Операция', escDelIlike(opName))
                    .eq('Количество', oldQty)
                    .select();

                if (error) throw error;
                if (!deletedRows || deletedRows.length === 0) {
                    throw new Error('Наличността беше променена или изтрита междувременно. Моля, опреснете таблицата и опитайте отново.');
                }

                if (oldQty !== 0) {
                    const { error: otchErr } = await client.from('otcheti').insert([{
                        "ID План": null,
                        "ID Детайл": rawDet,
                        "Операция": rawOp || opName,
                        "Количество": -oldQty,
                        "Статус": "Отчетено",
                        "Оператор": `СИСТЕМА (Корекция наличност - Нулиране) — ${getAdminDisplayName()}`,
                        "Дата": new Date().toISOString()
                    }]);
                    if (otchErr) {
                        await client.from(tName).insert(deletedRows.map(r => {
                            const copy = { ...r };
                            delete copy.id;
                            return copy;
                        }));
                        throw otchErr;
                    }
                }

                const auditNewData = { "ID Детайл": rawDet || cleanDet, "Операция": rawOp || opName, "Разлика": -oldQty, "Ново Количество": 0 };
                await insertAdminAuditLog({ table_name: tName, action_type: 'DELETE', old_data: { "Количество": oldQty, "Операция": rawOp || opName }, new_data: auditNewData });

                if (window.invalidateAdminCache) window.invalidateAdminCache();
                Swal.fire({ icon: 'success', title: 'Изтрито!', timer: 1000, showConfirmButton: false });
                loadCurrentTableData(true);
            } catch (err) { Swal.fire('Грешка', err.message, 'error'); }
        }
        return;
    }

    const keyVal = row[config.key];
    const res = await Swal.fire({ title: 'Сигурни ли сте?', text: "Записът ще бъде изтрит безвъзвратно!", icon: 'warning', showCancelButton: true, confirmButtonColor: '#ef4444', confirmButtonText: 'Да, изтрий!', cancelButtonText: 'Отказ' });
    if (res.isConfirmed) {
        try {
            Swal.fire({ title: 'Изтриване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            let query = client.from(config.table).delete().eq(config.key, keyVal);
            if (currentTab === 'sklad') {
                if (row['Изразходено'] !== undefined) {
                    query = row['Изразходено'] === null ? query.is('Изразходено', null) : query.eq('Изразходено', row['Изразходено']);
                }
                if (row['Начална наличност'] !== undefined) {
                    query = row['Начална наличност'] === null ? query.is('Начална наличност', null) : query.eq('Начална наличност', row['Начална наличност']);
                }
            }
            const { data: deletedRows, error } = await query.select();
            if (error) throw error;
            if (currentTab === 'sklad' && (!deletedRows || deletedRows.length === 0)) {
                throw new Error('Записът е бил променен междувременно от друг потребител. Моля, опреснете таблицата и опитайте отново.');
            }
            if (window.invalidateAdminCache) window.invalidateAdminCache();
            Swal.fire({ icon: 'success', title: 'Изтрито!', timer: 1000, showConfirmButton: false });
            loadCurrentTableData(true);
            if (currentTab === 'personal' && typeof loadPersonnelSidebar === 'function') loadPersonnelSidebar();
        } catch (err) { Swal.fire('Грешка', err.message, 'error'); }
    }
}

let _skladOpsDebounceTimer = null;
function debouncedLoadSkladOperations(detailCode) {
    if (_skladOpsDebounceTimer) clearTimeout(_skladOpsDebounceTimer);
    window._skladOpsLoadSeq = (window._skladOpsLoadSeq || 0) + 1;
    _skladOpsDebounceTimer = setTimeout(() => {
        _skladOpsDebounceTimer = null;
        loadSkladOperations(detailCode);
    }, 180);
}

async function loadSkladOperations(detailCode) {
    if (_skladOpsDebounceTimer) {
        clearTimeout(_skladOpsDebounceTimer);
        _skladOpsDebounceTimer = null;
    }
    const reqSeq = (window._skladOpsLoadSeq = (window._skladOpsLoadSeq || 0) + 1);
    const sel = document.getElementById('inp_skladOp');
    if (!sel) return;
    const cleanDetail = String(detailCode || '').trim();
    if (cleanDetail.length < 2) { sel.innerHTML = '<option value="">-- Въведете детайл първо --</option>'; return; }
    sel.innerHTML = '<option value="">Зареждане...</option>';
    try {
        const { data, error } = await client.from('marshruti').select('*').eq('Код на детайла', cleanDetail);
        if (reqSeq !== window._skladOpsLoadSeq) return;
        const currentDetailVal = String(document.getElementById('inp_skladDetail')?.value || '').trim();
        if (currentDetailVal && currentDetailVal !== cleanDetail) return;
        if (error) throw error;
        sel.innerHTML = '';
        if (!data || data.length === 0) { sel.innerHTML = '<option value="">Не са намерени операции</option>'; return; }

        data.sort((a, b) => (a['№ Операция'] || 0) - (b['№ Операция'] || 0));

        data.forEach(op => {
            const opt = document.createElement('option');
            opt.value = String(op['Име на операция']).trim();
            opt.innerText = String(op['Име на операция']).trim();
            sel.appendChild(opt);
        });
    } catch (err) {
        if (reqSeq !== window._skladOpsLoadSeq) return;
        sel.innerHTML = '<option value="">' + escapeHtml(err.message || 'Грешка') + '</option>';
        console.error(err);
    }
}
window.openLogisticsModal = async function () {
    const modalBackdrop = document.getElementById('logisticsModalBackdrop');
    const contentEl = document.getElementById('logisticsContent');
    if (modalBackdrop) modalBackdrop.style.display = 'flex';
    if (contentEl) contentEl.innerHTML = '<div style="text-align:center; padding:30px; color:#0284c7; font-weight:600;">⏳ Зареждане на данни за плановете...</div>';

    let rows = (currentTab === 'plan' && globalRows && globalRows.length > 0) ? globalRows : null;
    let needsPackFetch = !rows || rows.some(r => r['__total_packed'] === undefined);
    if (!rows) {
        try {
            const { data, error } = await window.fetchAllAdminRows('plan', '*');
            if (error) throw error;
            rows = data || [];
        } catch (err) {
            console.error('Error fetching plan for logistics:', err);
            if (contentEl) contentEl.innerHTML = '<div style="text-align:center; padding:20px; color:#ef4444;">Грешка при зареждане на плановете: ' + escapeHtml(err.message) + '</div>';
            return;
        }
    }

    if (needsPackFetch && rows && rows.length > 0) {
        try {
            const [packRes, nomRes] = await Promise.all([
                window.fetchAllAdminRows('otcheti', '*', q => q.ilike('Операция', 'Опаковане - Кашон №%').in('Статус', ['Отчетено', 'Изпратено'])),
                window.fetchAllAdminRows('Номенклатура', '"ID Детайл", "Вътрешно име"')
            ]);
            const nomByInternal = {};
            if (!nomRes.error && nomRes.data) {
                nomRes.data.forEach(n => {
                    const internal = String(n['Вътрешно име'] || '').trim().toUpperCase();
                    const detId = String(n['ID Детайл'] || '').trim().toUpperCase();
                    if (internal && detId) nomByInternal[internal] = detId;
                    if (detId) nomByInternal[detId] = detId;
                });
            }
            if (!packRes.error && packRes.data) {
                const packMap = {};
                packRes.data.forEach(p => {
                    let pId = String(p['ID План'] || '').trim();
                    let code = String(p['ID Детайл']).trim().toUpperCase();
                    let key = pId + '_' + code;
                    packMap[key] = (packMap[key] || 0) + (parseFloat(p['Количество']) || 0);
                });
                rows.forEach(r => {
                    if (r['__total_packed'] === undefined) {
                        let rawCode = String(r['ID Детайл'] || r['Вътрешно име'] || '').trim().toUpperCase();
                        let mappedCode = nomByInternal[rawCode] || rawCode;
                        let key = String(r.id).trim() + '_' + mappedCode;
                        let fallbackKey = String(r.id).trim() + '_' + rawCode;
                        r['__total_packed'] = packMap[key] || packMap[fallbackKey] || 0;
                    }
                });
            }
        } catch (packErr) {
            console.warn('Error fetching packaging for logistics:', packErr);
        }
    }

    // Group active plan rows
    let plansMap = {};
    rows.forEach(row => {
        let key = row['Месец'] + ' ' + row['Година'];
        if (!plansMap[key]) plansMap[key] = { name: key, month: row['Месец'], year: row['Година'], total: 0, done: 0, packed: 0, fullyPacked: true };

        plansMap[key].total++;
        if (row['Статус'] === 'Завършен' || row['Статус'] === '📦 Опакован') {
            plansMap[key].done++;
            let target = parseFloat(row['Целево количество']) || 0;
            let packed = parseFloat(row['__total_packed']) || 0;
            if (packed >= target || row['Статус'] === '📦 Опакован') {
                plansMap[key].packed++; // Отчитаме го като логически опакован
            } else {
                plansMap[key].fullyPacked = false;
            }
        }
    });

    const BG_MONTH_ORDER = ['януари', 'февруари', 'март', 'април', 'май', 'юни', 'юли', 'август', 'септември', 'октомври', 'ноември', 'декември'];
    const getMonthIdx = (m) => {
        const idx = BG_MONTH_ORDER.indexOf(String(m || '').trim().toLowerCase());
        if (idx !== -1) return idx;
        const num = parseInt(m, 10);
        return isNaN(num) ? -1 : num - 1;
    };

    let html = '';
    let plansList = Object.values(plansMap).sort((a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0) || getMonthIdx(b.month) - getMonthIdx(a.month));

    if (plansList.length === 0) {
        html = '<div style="text-align:center; padding:20px; color:#64748b;">Няма заредени планове.</div>';
    } else {
        plansList.forEach(p => {
            const safeMonth = escapeHtml(p.month);
            const safeYear = escapeHtml(p.year);
            const encMonth = encodeURIComponent(String(p.month ?? ''));
            const encYear = encodeURIComponent(String(p.year ?? ''));
            const shipDisabled = (p.done === 0 || !p.fullyPacked);
            html += `<div style="background:white; border:1px solid #e2e8f0; border-radius:8px; padding:15px; margin-bottom:15px; box-shadow:0 1px 3px rgba(0,0,0,0.05);">
                <div style="font-weight:bold; font-size:1.1em; margin-bottom:10px; color:#334155;">📅 План: Месец ${safeMonth} / ${safeYear} (Общо ${p.total} реда детайли)</div>
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                    <div style="font-size:0.95em;">
                        <div style="color:#059669; margin-bottom:4px;">🟢 Завършени детайли: <b>${p.done}</b> бр.</div>
                        <div style="color:#0284c7;">📦 От тях 100% опаковани: <b>${p.packed}</b> бр.</div>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:8px;">
                        <button type="button" class="btn-primary" data-month="${encMonth}" data-year="${encYear}" onclick="window.open('packing-list.html?month=' + this.dataset.month + '&year=' + this.dataset.year, '_blank', 'noopener,noreferrer')" style="background:#0ea5e9; min-width:200px;">📄 Печат Пакинг Лист</button>
                        <button type="button" class="btn-primary ${typeof window.isViewerMode === 'function' && window.isViewerMode() ? 'viewer-hide' : ''}" ${shipDisabled ? 'disabled title="Всички завършени детайли трябва да са 100% опаковани!"' : ''} data-month="${encMonth}" data-year="${encYear}" onclick="window.massLogisticsAction(decodeURIComponent(this.dataset.month), decodeURIComponent(this.dataset.year))" style="background:#f59e0b; min-width:200px;${shipDisabled ? ' opacity:0.5; cursor:not-allowed;' : ''}${typeof window.isViewerMode === 'function' && window.isViewerMode() ? ' display:none;' : ''}">🚚 Изпрати План ${safeMonth}/${safeYear}</button>
                    </div>
                </div>
            </div>`;
        });
    }

    if (contentEl) contentEl.innerHTML = html;
};

window.massLogisticsAction = async function (month, year) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return window.showViewerReadOnlyAlert();
    }
    const res = await Swal.fire({ title: 'Сигурни ли сте?', text: `Искате ли да изпратите (експедирате) всички завършени детайли за Месец ${month} / ${year}? Това ще извади наличностите им от склада!`, icon: 'warning', showCancelButton: true, confirmButtonText: 'Да, изпрати', cancelButtonText: 'Отказ' });
    if (!res.isConfirmed) return;

    try {
        Swal.fire({ title: 'Изпращане...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        // 1. Взимаме детайлите, които ще бъдат изпратени
        const { data: detailsToShip, error: fetchErr } = await client.from('plan')
            .select('id, "Вътрешно име", "Целево количество", "Статус"')
            .eq('Месец', month).eq('Година', year).in('Статус', ['Завършен', '📦 Опакован']);

        if (fetchErr) throw fetchErr;

        let shippedCount = 0;
        if (detailsToShip && detailsToShip.length > 0) {
            const origStatusById = {};
            detailsToShip.forEach(d => { origStatusById[d.id] = d['Статус']; });
            const rawPlanIds = detailsToShip.map(d => d.id);

            // Атомарно маркираме само плановете, които все още не са изпратени (защита от двойна експедиция)
            const { data: claimedPlans, error: claimErr } = await client.from('plan')
                .update({ 'Статус': '🚚 Изпратен' })
                .in('id', rawPlanIds)
                .in('Статус', ['Завършен', '📦 Опакован'])
                .select('id, "Вътрешно име", "Целево количество"');

            if (claimErr) throw claimErr;
            if (!claimedPlans || claimedPlans.length === 0) {
                Swal.fire('Информация', 'Плановете за този период вече са експедирани.', 'info');
                return;
            }

            const nomRes = await window.fetchAllAdminRows('Номенклатура', '*');
            if (routeRes.error) throw routeRes.error;
            if (otchetiRes.error) throw otchetiRes.error;
            if (invRes.error) throw invRes.error;
            const nomMap = {};
            if (!nomRes.error && nomRes.data) {
                nomRes.data.forEach(n => {
                    if (n['Вътрешно име']) nomMap[n['Вътрешно име']] = n['ID Детайл'];
                    if (n['ID Детайл']) nomMap[n['ID Детайл']] = n['ID Детайл'];
                });
            }

            // 2. Подготвяме отчетите за Експедиция само за реално заключените планове
            const adminActor = getAdminDisplayName();
            let otchetiInserts = claimedPlans.map(d => {
                let idDetail = nomMap[d["Вътрешно име"]] || d["Вътрешно име"];
                return {
                    "ID План": String(d.id),
                    "ID Детайл": String(idDetail).trim(),
                    "Операция": "Експедиция",
                    "Количество": parseFloat(d["Целево количество"]) || 0,
                    "Статус": "Изпратено",
                    "Оператор": `Система (Логистика) — ${adminActor}`,
                    "Дата": new Date().toISOString()
                };
            });

            // 3. Инсъртваме отчетите (с откат на plan при грешка)
            const { error: insErr } = await client.from('otcheti').insert(otchetiInserts);
            if (insErr) {
                for (const cp of claimedPlans) {
                    await client.from('plan').update({ 'Статус': origStatusById[cp.id] || 'Завършен' }).eq('id', cp.id);
                }
                throw insErr;
            }

            // 3.5. Обновяваме статуса на всички записи за 'Опаковане' свързани с тези планове на 'Изпратено',
            // за да изчезнат от колоната 'Запазени'
            const planIds = claimedPlans.map(d => String(d.id));
            if (planIds.length > 0) {
                const { error: updPackErr } = await client.from('otcheti')
                    .update({ 'Статус': 'Изпратено' })
                    .in('ID План', planIds)
                    .ilike('Операция', '%Опаковане%')
                    .eq('Статус', 'Отчетено');
                if (updPackErr) {
                    console.error("Грешка при изпращане на кашоните:", updPackErr);
                    Swal.fire('⚠️ Частична грешка', 'Плановете са експедирани, но кашоните от „Опаковане“ не бяха маркирани като „Изпратено“: ' + updPackErr.message, 'warning');
                }
            }
            shippedCount = claimedPlans.length;
        }

        Swal.fire({ icon: 'success', title: 'Успешно!', text: `Изпратени са ${shippedCount} записа.`, timer: 2000, showConfirmButton: false });

        document.getElementById('logisticsModalBackdrop').style.display = 'none';

        if (typeof checkAndGenerateArchive === 'function') {
            await checkAndGenerateArchive(month, parseInt(year));
        }

        if (typeof window.invalidateAdminCache === 'function') window.invalidateAdminCache();
        loadCurrentTableData(true);
    } catch (err) {
        Swal.fire('Грешка', err.message, 'error');
    }
};

function escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
window.escapeHtml = escapeHtml;

window.openMrpModal = async function () {
    try {
        Swal.fire({ title: 'Анализ на нуждите...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        const [
            { data: plans, error: planErr },
            { data: bomList, error: bomErr },
            { data: skladList, error: skladErr },
            { data: nomList, error: nomErr },
            { data: pendingOrdersList, error: pendingErr }
        ] = await Promise.all([
            window.fetchAllAdminRows('plan', '*', q => q.eq('Статус', 'Активен')),
            window.fetchAllAdminRows('bom', '*'),
            window.fetchAllAdminRows('sklad', '*'),
            window.fetchAllAdminRows('Номенклатура', '"ID Детайл", "Вътрешно име", "ID Родител", "Разходна норма"'),
            window.fetchAllAdminRows('porachki_materiali', '"Материал", "Количество", "Статус"', q => q.eq('Статус', 'Поръчано'))
        ]);
        if (planErr) throw planErr;
        if (bomErr) throw bomErr;
        if (skladErr) throw skladErr;
        if (nomErr) throw nomErr;
        if (pendingErr) throw pendingErr;

        const pendingOrdersMap = {};
        (pendingOrdersList || []).forEach(po => {
            const matKey = String(po['Материал'] || '').trim().toLowerCase();
            const q = parseFloat(po['Количество']) || 0;
            if (matKey && q > 0) {
                pendingOrdersMap[matKey] = (pendingOrdersMap[matKey] || 0) + q;
            }
        });

        const nomInternalToId = {};
        const nomParentMap = {};
        (nomList || []).forEach(n => {
            const detId = String(n['ID Детайл'] || '').trim();
            const internal = String(n['Вътрешно име'] || '').trim().toLowerCase();
            if (internal && detId) nomInternalToId[internal] = detId;
            if (detId) nomInternalToId[detId.toLowerCase()] = detId;
            if (detId && n['ID Родител']) {
                nomParentMap[detId.toLowerCase()] = {
                    child: String(n['ID Родител']).trim().toLowerCase(),
                    qty: parseFloat(n['Разходна норма']) || 1
                };
            }
        });

        const bomMap = {};
        bomList.forEach(b => {
            let parent = b['ID Родител']?.trim()?.toLowerCase();
            if (!bomMap[parent]) bomMap[parent] = [];
            bomMap[parent].push({ child: b['ID Компонент']?.trim()?.toLowerCase(), qty: parseFloat(b['Количество']) || 1 });
        });

        const skladMap = {};
        skladList.forEach(s => {
            skladMap[s['ID Детайл']?.trim()?.toLowerCase()] = {
                name: s['ID Детайл'],
                stock: parseFloat(s['Остатък']) || 0,
                min: parseFloat(s['Минимално количество']) || 0
            };
        });

        let totalDemands = {};

        function explode(itemId, qty, visited = new Set()) {
            if (!itemId) return;
            let rawKey = itemId.trim().toLowerCase();
            let key = (nomInternalToId[rawKey] || itemId).trim().toLowerCase();
            if (visited.has(key)) {
                console.warn('Cyclic BOM detected in MRP for item:', key);
                return;
            }
            if (bomMap[key] && bomMap[key].length > 0) {
                const nextVisited = new Set(visited);
                nextVisited.add(key);
                bomMap[key].forEach(childNode => {
                    explode(childNode.child, qty * childNode.qty, nextVisited);
                });
            } else if (nomParentMap[key] && !skladMap[key]) {
                const nextVisited = new Set(visited);
                nextVisited.add(key);
                explode(nomParentMap[key].child, qty * nomParentMap[key].qty, nextVisited);
            } else {
                if (!totalDemands[key]) totalDemands[key] = 0;
                totalDemands[key] += qty;
            }
        }

        plans.forEach(p => {
            let planItem = p['ID Детайл'] || p['Вътрешно име'];
            let planQty = parseFloat(p['Целево количество']) || 0;
            explode(planItem, planQty);
        });

        let deficits = [];
        for (let itemKey in totalDemands) {
            let demand = totalDemands[itemKey];
            let sk = skladMap[itemKey];

            if (sk) {
                let stock = sk.stock;
                let ordered = pendingOrdersMap[itemKey] || 0;
                let min = sk.min;
                let free = stock + ordered - demand;

                if (free < min) {
                    deficits.push({
                        item: sk.name,
                        stock: stock,
                        ordered: ordered,
                        demand: demand,
                        free: free,
                        min: min,
                        missing: min - free
                    });
                }
            }
        }

        let html = '';
        if (deficits.length === 0) {
            html = `<div style="text-align:center; padding: 40px; font-size:1.2em; color:#059669; font-weight:bold;">✅ Няма критични липси! Всички материали са над минимума (вкл. чакащите поръчки).</div>`;
        } else {
            deficits.sort((a, b) => b.missing - a.missing);
            window.__mrpDeficits = deficits;
            html = `<table class="minimal-table" style="width:100%; text-align:left; border-collapse:collapse;">
                <thead><tr style="background:#f1f5f9; border-bottom:2px solid #cbd5e1;">
                    <th style="padding:10px;">Материал</th>
                    <th style="padding:10px; text-align:center;">Наличност</th>
                    <th style="padding:10px; text-align:center;">Поръчани</th>
                    <th style="padding:10px; text-align:center;">Нужно за Планове</th>
                    <th style="padding:10px; text-align:center;" title="Наличност + Поръчани - Нужно за Планове">Свободно</th>
                    <th style="padding:10px; text-align:center;">Минимум</th>
                    <th style="padding:10px; text-align:center;">Действие</th>
                </tr></thead>
                <tbody>`;
            deficits.forEach((d, idx) => {
                html += `<tr style="border-bottom:1px solid #e2e8f0;">
                    <td style="padding:10px; font-weight:bold; color:#0f172a;">${escapeHtml(d.item)}</td>
                    <td style="padding:10px; text-align:center;">${d.stock}</td>
                    <td style="padding:10px; text-align:center; color:#0284c7; font-weight:bold;">${d.ordered > 0 ? '+' + d.ordered : '0'}</td>
                    <td style="padding:10px; text-align:center; color:#d97706;">${d.demand}</td>
                    <td style="padding:10px; text-align:center; color:#ef4444; font-weight:bold;">${d.free}</td>
                    <td style="padding:10px; text-align:center;">${d.min}</td>
                    <td style="padding:10px; text-align:center;">
                        <button type="button" class="btn-primary" onclick="window.createOrderForDeficitByIndex(${idx})" style="background:#3b82f6; padding: 4px 10px; font-size: 0.85em; cursor:pointer;">➕ Поръчай</button>
                    </td>
                </tr>`;
            });
            html += `</tbody></table>`;
        }

        Swal.close();
        document.getElementById('mrpContent').innerHTML = html;
        document.getElementById('mrpModalBackdrop').style.display = 'flex';

    } catch (err) {
        Swal.fire('Грешка при анализа', err.message, 'error');
    }
};

window.createOrderForDeficitByIndex = function (index) {
    const d = window.__mrpDeficits && window.__mrpDeficits[index];
    if (!d) return;
    window.createOrderForDeficit(d.item, d.missing);
};

window.createOrderForDeficit = function (item, recommendedQty) {
    const mrpModal = document.getElementById('mrpModalBackdrop');
    if (mrpModal) mrpModal.style.display = 'none';

    if (typeof openCreateMaterialOrderModal === 'function') {
        openCreateMaterialOrderModal(item, recommendedQty);
    } else {
        if (typeof switchTab === 'function' && currentTab !== 'porachki') {
            switchTab('porachki');
        }
        if (typeof openAddModal === 'function') {
            openAddModal();
        }

        const fillInputs = () => {
            const itemInput = document.getElementById('inp_Материал');
            const qtyInput = document.getElementById('inp_Количество');
            if (itemInput) itemInput.value = item || '';
            if (qtyInput) qtyInput.value = (recommendedQty !== undefined && recommendedQty !== null) ? recommendedQty : '';
        };

        fillInputs();
        setTimeout(fillInputs, 50);
        setTimeout(fillInputs, 200);
    }
};

function openAuditModal() {
    if (typeof window.applyFinanceVisibilityGuards === 'function') {
        window.applyFinanceVisibilityGuards();
    }
    document.getElementById('auditModalBackdrop').style.display = 'flex';
    fetchAuditLogs();
}

function resolveAuditActor(log) {
    if (!log) return 'Система';
    const newData = log.new_data || {};
    const oldData = log.old_data || {};
    const directName = (log.changed_by || '').trim();
    if (directName) {
        const lower = directName.toLowerCase();
        if (window.adminNamesByEmail && window.adminNamesByEmail[lower]) {
            return window.adminNamesByEmail[lower];
        }
        return directName;
    }
    const directEmail = (log.changed_by_email || '').toLowerCase().trim();
    if (directEmail) {
        if (window.adminNamesByEmail && window.adminNamesByEmail[directEmail]) {
            return window.adminNamesByEmail[directEmail];
        }
        return log.changed_by_email;
    }
    const embedded = newData['Извършил'] || newData['Проверил'] || newData['Приел'] || newData['user'] || newData['changed_by'] || oldData['Извършил'];
    if (embedded && String(embedded).trim()) {
        const empStr = String(embedded).trim();
        const lower = empStr.toLowerCase();
        if (window.adminNamesByEmail && window.adminNamesByEmail[lower]) {
            return window.adminNamesByEmail[lower];
        }
        return empStr;
    }
    return 'Система / Терминал';
}

function formatAuditActorBadge(actorName) {
    const safeName = String(actorName || 'Система / Терминал')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const isSystem = safeName === 'Система / Терминал' || safeName === 'Система';
    if (isSystem) {
        return `<span style="display:inline-block; background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; padding:2px 8px; border-radius:999px; font-size:0.82em; font-weight:700;">🤖 ${safeName}</span>`;
    }
    return `<span style="display:inline-block; background:#eef2ff; color:#3730a3; border:1px solid #c7d2fe; padding:2px 8px; border-radius:999px; font-size:0.82em; font-weight:800;">👤 ${safeName}</span>`;
}

function formatAuditLogDetails(log) {
    let oldData = log.old_data || {};
    let newData = log.new_data || {};
    let tName = log.table_name || '';
    let action = log.action_type || '';
    const ignoredMetaKeys = new Set(['Извършил', 'changed_by', 'changed_by_email']);

    // 1. Склад
    if (['inventory', 'inventory_gp', 'inventory_wip'].includes(tName)) {
        let det = escapeHtml(newData['ID Детайл'] || oldData['ID Детайл'] || 'Детайл');
        let op = escapeHtml(newData['Операция'] || oldData['Операция'] || '');
        let opBadge = op ? `<span style="background:#e0f2fe; color:#0369a1; padding:2px 7px; border-radius:4px; font-size:0.85em; font-weight:700; margin-left:6px;">${op}</span>` : '';
        let oldQty = parseFloat(oldData['Количество'] !== undefined && oldData['Количество'] !== null ? oldData['Количество'] : (oldData['Общо'] || 0));
        let newQty = parseFloat(newData['Количество'] !== undefined && newData['Количество'] !== null ? newData['Количество'] : (newData['Общо'] || 0));
        if (action === 'INSERT') oldQty = 0;
        let diff = newQty - oldQty;

        if (action === 'INSERT') {
            return `🏭 <b>Добавен в склад:</b> <b>${det}</b>${opBadge} ➔ Заприходени: <b style="color:#16a34a;">+${newQty} бр.</b>`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Премахнат от склад:</b> <b>${det}</b>${opBadge} (последно салдо: ${oldQty} бр.)`;
        }
        let diffColor = diff > 0 ? '#16a34a' : (diff < 0 ? '#dc2626' : '#64748b');
        let diffSign = diff > 0 ? '+' : '';
        return `🏭 <b>Корекция в склад:</b> <b>${det}</b>${opBadge} | <span style="text-decoration:line-through; color:#94a3b8;">${oldQty} бр.</span> ➔ <b style="font-size:1.05em; color:#0f172a;">${newQty} бр.</b> (<b style="color:${diffColor};">${diffSign}${diff} бр.</b>)`;
    }

    // 2. Маршрутни карти
    if (tName === 'marshruti') {
        let code = escapeHtml(newData['Код на детайла'] || oldData['Код на детайла'] || 'Детайл');
        let opNum = escapeHtml(newData['№ Операция'] || oldData['№ Операция'] || '');
        let opName = escapeHtml(newData['Име на операция'] || oldData['Име на операция'] || '');
        let header = `🔄 <b>Маршрут за:</b> <b>${code}</b> ${opNum ? `(Оп. ${opNum}: ${opName})` : ''}`;
        if (action === 'INSERT') {
            return `${header} ➔ Създадена нова операция на машина: <b>${escapeHtml(newData['Машина'] || 'Без машина')}</b>`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Изтрита операция от маршрут:</b> <b>${code}</b> (Оп. ${opNum})`;
        }
        let changes = [];
        for (let k in newData) {
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov) || 'няма'}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv) || 'няма'}</span>`);
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.length > 0 ? changes.join(' | ') : '<span style="color:#94a3b8;">Няма съществена промяна</span>'}</div>`;
    }

    // 3. План
    if (tName === 'plan') {
        let name = escapeHtml(newData['Вътрешно име'] || oldData['Вътрешно име'] || newData['ID Детайл'] || oldData['ID Детайл'] || 'Детайл');
        let month = escapeHtml(newData['Месец'] || oldData['Месец'] || '');
        let year = escapeHtml(newData['Година'] || oldData['Година'] || '');
        let header = `📅 <b>План (${month} ${year}):</b> <b>${name}</b>`;
        if (action === 'INSERT') {
            return `${header} ➔ Заложен за производство: <b style="color:#16a34a;">${escapeHtml(newData['Целево количество'] || 0)} бр.</b> (Статус: ${escapeHtml(newData['Статус'] || 'Активен')})`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Премахнат от плана:</b> <b>${name}</b> (${month} ${year})`;
        }
        let changes = [];
        for (let k in newData) {
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov)}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv)}</span>`);
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.join(' | ')}</div>`;
    }

    // 4. Склад Материали
    if (tName === 'sklad') {
        let mat = escapeHtml(newData['ID Детайл'] || oldData['ID Детайл'] || 'Материал');
        let header = `📦 <b>Материал:</b> <b>${mat}</b>`;
        if (action === 'INSERT') return `${header} ➔ Добавен нов материал с наличност: <b>${escapeHtml(newData['Начална наличност'] || 0)}</b>`;
        if (action === 'DELETE') return `🗑️ <b>Изтрит материал:</b> <b>${mat}</b>`;
        let changes = [];
        for (let k in newData) {
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov)}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv)}</span>`);
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.join(' | ')}</div>`;
    }

    // 5. Персонал (маскираме паролата и финансовите полета, ако не са отключени)
    if (tName === 'salary_monthly_logs' || tName === 'salary_bonus_rules') {
        if (!window.isFinanceUnlocked()) {
            return `<span style="color:#64748b; font-weight:700;">🔒 Финансова информация (скрита)</span>`;
        }
    }
    if (tName === 'personal') {
        let workerTitle = escapeHtml(newData['Име'] || oldData['Име'] || newData['Имейл'] || oldData['Имейл'] || 'Служител');
        let workerEmail = escapeHtml(newData['Имейл'] || oldData['Имейл'] || '');
        let header = `👤 <b>Служител:</b> <b>${workerTitle}</b>${workerEmail && workerEmail !== workerTitle ? ` <span style="color:#64748b; font-size:0.88em;">(${workerEmail})</span>` : ''}`;
        if (action === 'INSERT') {
            return `${header} ➔ Добавен в персонал (Статус: <b>${escapeHtml(newData['Статус'] || 'Активен')}</b>)`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Изтрит служител:</b> <b>${workerTitle}</b>`;
        }
        let changes = [];
        for (let k in newData) {
            if (ignoredMetaKeys.has(k)) continue;
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                if (k === 'password') {
                    changes.push(nv ? `<b>Парола / ПИН:</b> <span style="color:#4338ca; font-weight:bold;">•••• (зададена / променена)</span>` : `<b>Парола / ПИН:</b> <span style="color:#dc2626; font-weight:bold;">премахната</span>`);
                } else if ((k === 'Ниво' || k === 'Базов бонус' || k === 'Основна заплата') && !window.isFinanceUnlocked()) {
                    changes.push(`<b>${escapeHtml(k)}:</b> <span style="color:#64748b; font-weight:bold;">🔒 Скрито</span>`);
                } else {
                    changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov) || 'няма'}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv) || 'няма'}</span>`);
                }
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.length > 0 ? changes.join(' | ') : '<span style="color:#94a3b8;">Няма съществена промяна</span>'}</div>`;
    }

    // 6. Общ случай
    let idStr = escapeHtml(newData['ID Детайл'] || newData['Вътрешно име'] || newData['Име'] || newData['Материал'] || newData['item'] || newData['id'] || '');
    let header = idStr ? `<div style="font-weight:bold; color:#1e293b; margin-bottom:3px;">🔑 Запис: <b>${idStr}</b></div>` : '';
    if (action === 'INSERT' || action === 'DELIVERY_RECEIVE' || action === 'DELIVERY_RECEIPT' || action === 'MONTHLY_MATERIAL_ORDER_20TH' || action === 'MONTHLY_MATERIAL_BATCH_ORDER_20TH') {
        let fields = [];
        for (let k in newData) {
            if (k !== 'id' && k !== 'created_at' && !ignoredMetaKeys.has(k) && newData[k] !== null && String(newData[k]).trim() !== '') {
                fields.push(`<b>${escapeHtml(k)}:</b> ${escapeHtml(newData[k])}`);
            }
        }
        return `${header}<div style="color:#166534; font-size:0.9em;">${fields.join(', ')}</div>`;
    }
    if (action === 'DELETE') {
        return `${header}<div style="color:#dc2626; font-size:0.9em;">Записът е изтрит.</div>`;
    }
    let changes = [];
    for (let k in newData) {
        if (ignoredMetaKeys.has(k)) continue;
        let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
        let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
        if (ov !== nv) {
            changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov) || 'няма'}</span> ➔ <span style="color:#16a34a;">${escapeHtml(nv) || 'няма'}</span>`);
        }
    }
    return `${header}<div style="font-size:0.9em; color:#334155;">${changes.length > 0 ? changes.join(' | ') : '<span style="color:#94a3b8;">Няма съществена промяна в полетата</span>'}</div>`;
}

async function fetchAuditLogs() {
    let container = document.getElementById('auditContent');
    container.innerHTML = '<div style="text-align:center; padding:20px; color:#64748b;">Зареждане на историята... ⏳</div>';

    let tableFilter = document.getElementById('auditTableFilter').value;
    let searchInput = document.getElementById('auditSearchFilter');
    let searchTerm = searchInput ? searchInput.value.trim().toLowerCase() : '';

    try {
        if (searchTerm) {
            let isTraceabilityMode = (tableFilter === 'all' || tableFilter === 'inventory');

            let auditQ = client.from('audit_logs').select('*').order('changed_at', { ascending: false }).limit(500);
            if (tableFilter !== 'all') {
                if (tableFilter === 'inventory') {
                    auditQ = auditQ.in('table_name', ['inventory', 'inventory_gp', 'inventory_wip']);
                } else {
                    auditQ = auditQ.eq('table_name', tableFilter);
                }
            }

            let [auditRes, otchetiRes, recentOtchetiRes] = await Promise.all([
                auditQ,
                isTraceabilityMode ? client.from('otcheti').select('*').ilike('ID Детайл', `%${String(searchTerm).replace(/[\\%_]/g, '\\$&')}%`).order('Дата', { ascending: false }).limit(300) : Promise.resolve({ data: [], error: null }),
                isTraceabilityMode ? client.from('otcheti').select('"ID Детайл", Дата').order('Дата', { ascending: false }).limit(1000) : Promise.resolve({ data: [], error: null })
            ]);

            if (auditRes.error) throw auditRes.error;
            if (otchetiRes.error) throw otchetiRes.error;
            if (recentOtchetiRes.error) throw recentOtchetiRes.error;

            let filteredAudit = (auditRes.data || []).filter(log => {
                if (!window.isFinanceUnlocked() && (log.table_name === 'salary_monthly_logs' || log.table_name === 'salary_bonus_rules')) {
                    return false;
                }
                const sanitizeObj = (obj) => {
                    if (!obj || typeof obj !== 'object') return {};
                    const copy = { ...obj };
                    delete copy.password;
                    if (!window.isFinanceUnlocked() && log.table_name === 'personal') {
                        delete copy['Ниво'];
                        delete copy['Базов бонус'];
                        delete copy['Основна заплата'];
                    }
                    return copy;
                };
                let str = JSON.stringify(sanitizeObj(log.new_data)) + JSON.stringify(sanitizeObj(log.old_data));
                return str.toLowerCase().includes(searchTerm);
            });

            let combined = [];
            (otchetiRes.data || []).forEach(o => {
                combined.push({ type: 'otchet', time: new Date(normalizeUtcIsoString(o['Дата'])), data: o });
            });
            filteredAudit.forEach(a => {
                combined.push({ type: 'audit', time: new Date(normalizeUtcIsoString(a.changed_at)), data: a });
            });

            combined.sort((a, b) => b.time - a.time);

            if (combined.length === 0) {
                container.innerHTML = '<div style="text-align:center; padding:20px; color:#64748b;">Няма намерена история за "' + escapeHtml(searchTerm) + '".</div>';
                return;
            }

            let html = '<table style="width:100%; border-collapse:collapse; background:white; font-size:0.9em; box-shadow:0 1px 3px rgba(0,0,0,0.1);">';
            html += '<thead style="background:#f8fafc; color:#0f172a;"><tr><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:150px;">Време</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:165px;">Потребител</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:120px;">Събитие</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left;">Детайли (Проследимост)</th></tr></thead><tbody>';

            combined.forEach(item => {
                let dateStr = item.time.toLocaleString('bg-BG');

                if (item.type === 'otchet') {
                    let o = item.data;
                    let actorBadge = formatAuditActorBadge(o['Оператор'] || 'Оператор');
                    html += `<tr>
                        <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                        <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                        <td style="padding:10px; border:1px solid #e2e8f0;"><span style="background:#dbeafe; color:#1e40af; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ОТЧЕТЕНО</span></td>
                        <td style="padding:10px; border:1px solid #e2e8f0;">
                            Отчетен <b>${escapeHtml(o['ID Детайл'])}</b> от <b>${escapeHtml(o['Оператор'])}</b> (Оп: ${escapeHtml(o['Операция'])}) ➡️ <span style="color:#16a34a; font-weight:bold;">+${escapeHtml(o['Количество'])} бр.</span>
                        </td>
                    </tr>`;
                } else {
                    let log = item.data;
                    let oldData = log.old_data || {};
                    let newData = log.new_data || {};
                    let actorBadge = formatAuditActorBadge(resolveAuditActor(log));

                    if (['inventory', 'inventory_gp', 'inventory_wip'].includes(log.table_name)) {
                        let actionBadge = '<span style="background:#fef3c7; color:#d97706; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">СКЛАД</span>';
                        if (log.action_type === 'INSERT') actionBadge = '<span style="background:#dcfce7; color:#166534; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">НОВ В СКЛАД</span>';

                        let detailsHtml = '';
                        let oldQty = parseFloat(oldData['Количество'] || oldData['Общо']) || 0;
                        let newQty = parseFloat(newData['Количество'] || newData['Общо']) || 0;
                        let detailId = escapeHtml(newData['ID Детайл'] || oldData['ID Детайл'] || 'Неизвестен детайл');
                        let opName = escapeHtml(newData['Операция'] || oldData['Операция'] || '');
                        let opHtml = opName ? ` <span style="font-size:0.9em; color:#64748b;">(Оп: ${opName})</span>` : '';

                        if (log.action_type === 'INSERT') oldQty = 0;
                        let diff = newQty - oldQty;
                        let diffStr = diff > 0 ? `<span style="color:#16a34a; font-weight:bold;">(+${diff})</span>` : (diff < 0 ? `<span style="color:#ef4444; font-weight:bold;">(${diff})</span>` : '');

                        detailsHtml = `Склад: <b>${detailId}</b>${opHtml} | <span style="text-decoration:line-through; color:#94a3b8;">${oldQty} бр.</span> ➡️ <b>${newQty} бр.</b> ${diffStr}`;

                        if (diff < 0 && recentOtchetiRes && recentOtchetiRes.data) {
                            let parentMatch = recentOtchetiRes.data.find(ro => ro['Дата'] && Math.abs(new Date(normalizeUtcIsoString(ro['Дата'])) - item.time) < 3000);
                            if (parentMatch) {
                                detailsHtml += `<br><span style="color:#d97706; font-size:0.9em;">🔗 Вероятно вложено в отчет: <b>${escapeHtml(parentMatch['ID Детайл'])}</b></span>`;
                            }
                        }

                        html += `<tr>
                            <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${actionBadge}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${detailsHtml}</td>
                        </tr>`;
                    } else {
                        // Generic rendering for other tables in search results
                        let actionBadge = '';
                        if (log.action_type === 'DELETE') actionBadge = '<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ИЗТРИВАНЕ</span>';
                        else if (log.action_type === 'INSERT') actionBadge = '<span style="background:#dcfce7; color:#166534; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ДОБАВЯНЕ</span>';
                        else actionBadge = '<span style="background:#fef3c7; color:#d97706; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">РЕДАКЦИЯ</span>';

                        let detailsHtml = formatAuditLogDetails(log);

                        html += `<tr>
                            <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0; text-align:center;">${actionBadge}<br><span style="font-size:0.85em; color:#64748b;">${escapeHtml(log.table_name)}</span></td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${detailsHtml}</td>
                        </tr>`;
                    }
                }
            });

            html += '</tbody></table>';
            container.innerHTML = html;
            return;
        }

        // --- Стандартно поведение (без търсене) ---
        let query = client.from('audit_logs').select('*').order('changed_at', { ascending: false }).limit(200);

        if (tableFilter !== 'all') {
            if (tableFilter === 'inventory') {
                query = query.in('table_name', ['inventory', 'inventory_gp', 'inventory_wip']);
            } else {
                query = query.eq('table_name', tableFilter);
            }
        }

        const { data, error } = await query;
        if (error) throw error;

        const visibleData = (data || []).filter(log =>
            window.isFinanceUnlocked() || (log.table_name !== 'salary_monthly_logs' && log.table_name !== 'salary_bonus_rules')
        );

        if (visibleData.length === 0) {
            container.innerHTML = '<div style="text-align:center; padding:20px; color:#64748b;">Няма записани промени за тази таблица.</div>';
            return;
        }

        let html = '<table style="width:100%; border-collapse:collapse; background:white; font-size:0.9em; box-shadow:0 1px 3px rgba(0,0,0,0.1);">';
        html += '<thead style="background:#e2e8f0; color:#475569;"><tr><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:150px;">Време</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:170px;">Потребител</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:120px;">Таблица</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:center; width:90px;">Действие</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left;">Детайли</th></tr></thead><tbody>';

        visibleData.forEach(log => {
            let dateStr = new Date(normalizeUtcIsoString(log.changed_at)).toLocaleString('bg-BG');
            let actorBadge = formatAuditActorBadge(resolveAuditActor(log));
            let actionBadge = '';
            if (log.action_type === 'DELETE') actionBadge = '<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ИЗТРИВАНЕ</span>';
            else if (log.action_type === 'INSERT') actionBadge = '<span style="background:#dcfce7; color:#166534; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ДОБАВЯНЕ</span>';
            else actionBadge = '<span style="background:#fef3c7; color:#d97706; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">РЕДАКЦИЯ</span>';

            let detailsHtml = formatAuditLogDetails(log);

            html += `<tr>
                <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                <td style="padding:10px; border:1px solid #e2e8f0; font-weight:bold; color:#1e293b;">${escapeHtml(log.table_name)}</td>
                <td style="padding:10px; border:1px solid #e2e8f0; text-align:center;">${actionBadge}</td>
                <td style="padding:10px; border:1px solid #e2e8f0; font-family:monospace; word-break:break-word;">${detailsHtml}</td>
            </tr>`;
        });

        html += '</tbody></table>';
        container.innerHTML = html;

    } catch (err) {
        container.innerHTML = '<div style="text-align:center; padding:20px; color:#ef4444;">Грешка: ' + escapeHtml(err.message) + '</div>';
    }
}

window.forceReloadTerminals = async function () {
    if (window.isViewerMode()) return window.showViewerReadOnlyAlert();
    Swal.fire({
        title: 'Сигурни ли сте?',
        text: 'Това ще презареди екраните на всички терминали в цеха.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        confirmButtonText: 'Да, синхронизирай!',
        cancelButtonText: 'Отказ'
    }).then(async (result) => {
        if (result.isConfirmed) {
            Swal.fire({ title: 'Изпращане...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            try {
                const { error } = await client.from('system_commands').upsert({ id: 1, command_name: 'reload_terminals', last_triggered_at: new Date().toISOString() });
                if (error) throw error;
                Swal.fire('Готово!', 'Сигналът е изпратен. Всички терминали ще се презаредят след малко.', 'success');
            } catch (err) {
                Swal.fire('Грешка', err.message, 'error');
            }
        }
    });
};

window.buildPartBufferSectionHtml = function (bufRows, routeRows, invRows) {
    const activeBufs = (bufRows || []).filter(b => (parseFloat(b['Буфер']) || 0) > 0);
    if (activeBufs.length === 0) {
        return `<div style="font-size:0.8em; color:#64748b; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:6px; padding:6px 10px; margin-bottom:12px;">🛡️ Заложен буфер по операции: <b>няма активен буфер (0 бр.)</b></div>`;
    }
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const opOrderMap = {};
    (routeRows || []).forEach(r => {
        const opL = String(r['Име на операция'] || '').trim().toLowerCase();
        const num = parseInt(r['№ Операция'], 10);
        if (opL && !isNaN(num) && !(opL in opOrderMap)) opOrderMap[opL] = num;
    });
    const invByOp = {};
    (invRows || []).forEach(r => {
        const opL = String(r['Операция'] || 'готов продукт').trim().toLowerCase();
        invByOp[opL] = (invByOp[opL] || 0) + (parseFloat(r['Количество']) || 0);
    });
    const sorted = activeBufs.slice().sort((a, b) => {
        const aL = String(a['Операция'] || '').trim().toLowerCase();
        const bL = String(b['Операция'] || '').trim().toLowerCase();
        const oa = (aL in opOrderMap) ? opOrderMap[aL] : 99999;
        const ob = (bL in opOrderMap) ? opOrderMap[bL] : 99999;
        if (oa !== ob) return oa - ob;
        return aL.localeCompare(bL, 'bg');
    });
    return `
        <div style="margin-bottom:12px; border:1px solid #86efac; border-radius:8px; overflow:hidden; background:#f0fdf4;">
            <div style="background:#dcfce7; padding:6px 10px; font-weight:800; font-size:0.82em; color:#166534; border-bottom:1px solid #bbf7d0;">
                🛡️ Заложен буфер по операции (${sorted.length})
            </div>
            <div style="padding:6px 10px; display:flex; flex-direction:column; gap:5px;">
                ${sorted.map(b => {
                    const opRaw = String(b['Операция'] || 'готов продукт').trim();
                    const opL = opRaw.toLowerCase();
                    const opNum = opOrderMap[opL];
                    const bufQty = parseFloat(b['Буфер']) || 0;
                    const scrapPct = parseFloat(b['% Брак']) || 0;
                    const stockQty = invByOp[opL] || 0;
                    const statusHtml = stockQty >= bufQty
                        ? `<span style="color:#15803d; font-weight:700;">🟢 Налични: ${stockQty.toLocaleString('bg-BG')} бр. (покрит)</span>`
                        : `<span style="color:#c2410c; font-weight:700;">⚠️ Налични: ${stockQty.toLocaleString('bg-BG')} бр. (недостиг ${(bufQty - stockQty).toLocaleString('bg-BG')} бр.)</span>`;
                    return `
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:0.82em; background:#ffffff; border:1px solid #bbf7d0; border-radius:6px; padding:5px 8px;">
                            <div>
                                ${opNum ? `<span style="color:#4338ca; font-weight:800; margin-right:4px;">Оп. ${opNum}:</span>` : ''}
                                <span style="font-weight:800; color:#1e293b;">${esc(opRaw)}</span>
                                ${scrapPct > 0 ? `<span style="margin-left:6px; font-size:0.9em; color:#b45309; font-weight:700;">(+${scrapPct}% брак)</span>` : ''}
                            </div>
                            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                                <span style="background:#16a34a; color:#ffffff; padding:2px 8px; border-radius:999px; font-weight:800;">Буфер: ${bufQty.toLocaleString('bg-BG')} бр.</span>
                                ${statusHtml}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        </div>
    `;
};

window.openMaterialDossier = async function (materialCode) {
    if (!materialCode) return;
    const cleanCode = String(materialCode).trim();
    const encodedClean = encodeURIComponent(cleanCode).replace(/'/g, '%27');

    Swal.fire({
        title: 'Зареждане на картон...',
        html: `Справка за <b>${escapeHtml(cleanCode)}</b>`,
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const escDosIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
        const safeDosCode = escDosIlike(cleanCode);
        const [skRes, invRes, bufRes, routeRes, porRes, bomRes, nomParentRes, nomDetailRes] = await Promise.all([
            client.from('sklad').select('*').ilike('ID Детайл', safeDosCode),
            client.from('inventory').select('*').ilike('ID Детайл', safeDosCode),
            client.from('sklad_bufferi').select('*').ilike('ID Детайл', safeDosCode),
            client.from('marshruti').select('*').ilike('Код на детайла', safeDosCode),
            client.from('porachki_materiali').select('*').ilike('Материал', safeDosCode).order('Дата на поръчка', { ascending: false }),
            client.from('bom').select('*').ilike('ID Компонент', safeDosCode),
            client.from('Номенклатура').select('*').ilike('ID Родител', safeDosCode),
            client.from('Номенклатура').select('*').ilike('ID Детайл', safeDosCode)
        ]);

        const skItem = (skRes.data && skRes.data.length > 0) ? skRes.data[0] : null;
        const invRows = invRes.data || [];
        const bufRows = bufRes.data || [];
        const routeRows = (routeRes.data || []).slice().sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
        const porList = porRes.data || [];
        const bomParents = bomRes.data || [];
        const nomItems = [...(nomParentRes.data || []), ...(nomDetailRes.data || [])];

        const whereUsed = [];
        const seenWhereUsed = new Set();
        bomParents.forEach(b => {
            const p = String(b['ID Родител'] || '').trim();
            if (p && !seenWhereUsed.has(p.toUpperCase())) {
                seenWhereUsed.add(p.toUpperCase());
                whereUsed.push({
                    code: p,
                    norm: parseFloat(b['Количество']) || 1,
                    opNum: b['Влага се на Оп. №'] ? parseInt(b['Влага се на Оп. №'], 10) : null,
                    unit: 'бр.',
                    source: 'BOM'
                });
            }
        });
        nomItems.forEach(n => {
            const r = String(n['ID Родител'] || '').trim();
            if (r.toLowerCase() === cleanCode.toLowerCase()) {
                const p = String(n['ID Детайл'] || '').trim();
                if (p && !seenWhereUsed.has(p.toUpperCase())) {
                    seenWhereUsed.add(p.toUpperCase());
                    whereUsed.push({
                        code: p,
                        norm: parseFloat(n['Разходна норма']) || 1,
                        opNum: null,
                        unit: n['Единици'] || 'бр.',
                        source: 'Номенклатура'
                    });
                }
            }
        });

        const isManufacturedPart = !skItem && (invRows.length > 0 || routeRows.length > 0 || bufRows.length > 0);

        let kpiHtml = '';
        let historySectionHtml = '';
        let modalTitle = `📜 Картон на материала: ${escapeHtml(cleanCode)}`;

        if (isManufacturedPart) {
            modalTitle = `📜 Картон на детайл / полуфабрикат: ${escapeHtml(cleanCode)}`;
            const parentCodes = whereUsed.map(w => w.code);
            const fetchSafeByList = async (table, col, list, orderCol = null) => {
                if (!list || list.length === 0) return { data: [] };
                const specialRe = /["'(),#\\]/;
                const safeVals = list.filter(v => !specialRe.test(String(v)));
                const specialVals = list.filter(v => specialRe.test(String(v)));
                const orderBy = orderCol ? { column: orderCol, ascending: false } : null;
                const reqs = [];
                for (let i = 0; i < safeVals.length; i += 100) {
                    const chunk = safeVals.slice(i, i + 100);
                    reqs.push(window.fetchAllAdminRows(table, '*', q => q.in(col, chunk), orderBy));
                }
                specialVals.forEach(sv => {
                    reqs.push(window.fetchAllAdminRows(table, '*', q => q.eq(col, sv), orderBy));
                });
                const resArr = await Promise.all(reqs);
                for (const r of resArr) {
                    if (r && r.error) throw r.error;
                }
                return { data: resArr.flatMap(r => (r && r.data) ? r.data : []) };
            };
            const safeCleanCodeLike = typeof safeDosCode !== 'undefined' ? safeDosCode : String(cleanCode || '').replace(/[\\%_]/g, '\\$&');
            const [selfOtchRes, parentOtchRes, parentRoutesRes] = await Promise.all([
                window.fetchAllAdminRows('otcheti', '*', q => q.ilike('ID Детайл', safeCleanCodeLike), { column: 'Дата', ascending: false }),
                fetchSafeByList('otcheti', 'ID Детайл', parentCodes, 'Дата'),
                fetchSafeByList('marshruti', 'Код на детайла', parentCodes, null)
            ]);

            const selfOtcheti = selfOtchRes.data || [];
            const parentOtcheti = parentOtchRes.data || [];
            const parentRoutesMap = {};
            (parentRoutesRes.data || []).forEach(r => {
                const k = String(r['Код на детайла'] || '').trim().toUpperCase();
                if (!parentRoutesMap[k]) parentRoutesMap[k] = [];
                parentRoutesMap[k].push(r);
            });
            Object.keys(parentRoutesMap).forEach(k => {
                parentRoutesMap[k].sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
            });

            const isManualSys = (r) => {
                const w = String(r['Оператор'] || '').trim().toLowerCase();
                return w.includes('корекция наличност') || w.includes('система (корекция');
            };

            const prodByOp = {};
            let scrapTotal = 0;
            selfOtcheti.forEach(r => {
                const st = String(r['Статус'] || '').trim().toLowerCase();
                const q = parseFloat(r['Количество']) || 0;
                const op = String(r['Операция'] || '').trim().toUpperCase();
                if ((st === 'отчетено' || st === 'завършено') && !isManualSys(r)) {
                    prodByOp[op] = (prodByOp[op] || 0) + q;
                } else if (st === 'брак') {
                    scrapTotal += Math.abs(q);
                }
            });

            let producedTotal = 0;
            if (routeRows.length > 0) {
                const lastOpUpper = String(routeRows[routeRows.length - 1]['Име на операция'] || '').trim().toUpperCase();
                producedTotal = prodByOp[lastOpUpper] || Math.max(0, ...Object.values(prodByOp));
            } else {
                producedTotal = Math.max(0, ...Object.values(prodByOp), 0);
            }

            let consumedInParents = 0;
            let consumedGoodInParents = 0;
            let consumedScrapInParents = 0;
            const parentConsumedList = [];
            whereUsed.forEach(w => {
                const pUpper = w.code.toUpperCase();
                const pRoutes = parentRoutesMap[pUpper] || [];
                let targetOpUpper = '';
                if (pRoutes.length > 0) {
                    const matchR = w.opNum ? pRoutes.find(r => parseInt(r['№ Операция'], 10) === w.opNum) : null;
                    targetOpUpper = String((matchR || pRoutes[0])['Име на операция'] || '').trim().toUpperCase();
                }
                let pDoneGood = 0;
                let pDoneScrap = 0;
                parentOtcheti.forEach(r => {
                    if (String(r['ID Детайл'] || '').trim().toUpperCase() !== pUpper) return;
                    if (isManualSys(r)) return;
                    const st = String(r['Статус'] || '').trim().toLowerCase();
                    if (st !== 'отчетено' && st !== 'завършено' && st !== 'брак') return;
                    const opUpper = String(r['Операция'] || '').trim().toUpperCase();
                    if (!targetOpUpper || opUpper === targetOpUpper) {
                        const qtyAbs = Math.abs(parseFloat(r['Количество']) || 0);
                        if (st === 'брак') pDoneScrap += qtyAbs;
                        else pDoneGood += qtyAbs;
                    }
                });
                const usedGood = pDoneGood * w.norm;
                const usedScrap = pDoneScrap * w.norm;
                const usedForParent = usedGood + usedScrap;
                consumedGoodInParents += usedGood;
                consumedScrapInParents += usedScrap;
                consumedInParents += usedForParent;
                if (usedForParent > 0) {
                    parentConsumedList.push({ parent: w.code, qty: usedForParent, scrapQty: usedScrap });
                }
            });

            const invStockTotal = invRows.reduce((s, r) => s + (parseFloat(r['Количество']) || 0), 0);
            const invBreakdown = invRows.map(r => `${escapeHtml(r['Операция'] || 'готов продукт')}: <b>${escapeHtml(parseFloat(r['Количество']) || 0)} бр.</b>`).join(' &bull; ');
            const bufferSectionHtml = window.buildPartBufferSectionHtml(bufRows, routeRows, invRows);

            kpiHtml = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:8px; margin-bottom:10px; text-align:center;">
                    <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#15803d; font-weight:700;">ПРОИЗВЕДЕНО (+)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#166534;">+${producedTotal.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#c2410c; font-weight:700;">ВЛОЖЕНО В РОДИТЕЛ (-)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#9a3412;">-${consumedInParents.toLocaleString('bg-BG')}</div>
                        ${consumedScrapInParents > 0 ? `<div style="font-size:0.68em; color:#b91c1c; font-weight:700;">(${consumedGoodInParents} годни + ${consumedScrapInParents} брак в родител)</div>` : ''}
                    </div>
                    <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#b91c1c; font-weight:700;">БРАК (-)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#dc2626;">-${scrapTotal.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#eff6ff; border:1.5px solid #bfdbfe; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#1d4ed8; font-weight:800;">В СКЛАД ДЕТАЙЛИ</div>
                        <div style="font-size:1.3em; font-weight:900; color:#1e40af;">${invStockTotal.toLocaleString('bg-BG')} бр.</div>
                    </div>
                </div>
                ${invBreakdown ? `<div style="font-size:0.8em; color:#475569; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:5px 10px; margin-bottom:10px;">🏭 Разбивка в Склад Детайли: ${invBreakdown}</div>` : ''}
                ${bufferSectionHtml}
            `;

            const recentEvents = [];
            selfOtcheti.forEach(r => {
                const st = String(r['Статус'] || '').trim();
                if (st === 'Започната' || st === 'Прекъсната' || st === 'Авто приключена' || st === 'Авто-приключена') return;
                const q = parseFloat(r['Количество']) || 0;
                const ts = new Date(r['Дата']).getTime() || 0;
                const dStr = new Date(r['Дата']).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                if (st === 'Брак') {
                    recentEvents.push({ ts, dStr, label: '🔴 Брак', who: r['Оператор'] || '—', op: r['Операция'] || '', qtyTxt: `-${Math.abs(q)} бр.`, color: '#dc2626' });
                } else if (isManualSys(r)) {
                    recentEvents.push({ ts, dStr, label: '✏️ Корекция', who: r['Оператор'] || 'Админ', op: r['Операция'] || '', qtyTxt: `${q > 0 ? '+' : ''}${q} бр.`, color: '#d97706' });
                } else {
                    recentEvents.push({ ts, dStr, label: '🟢 Произведено', who: r['Оператор'] || '—', op: r['Операция'] || '', qtyTxt: `+${q} бр.`, color: '#16a34a' });
                }
            });
            parentOtcheti.forEach(r => {
                if (isManualSys(r)) return;
                const st = String(r['Статус'] || '').trim().toLowerCase();
                if (st !== 'отчетено' && st !== 'завършено' && st !== 'брак') return;
                const pName = String(r['ID Детайл'] || '').trim();
                const link = whereUsed.find(w => w.code.toUpperCase() === pName.toUpperCase());
                if (!link) return;
                const pRoutes = parentRoutesMap[pName.toUpperCase()] || [];
                let targetOpUpper = '';
                if (pRoutes.length > 0) {
                    const matchR = link.opNum ? pRoutes.find(pr => parseInt(pr['№ Операция'], 10) === link.opNum) : null;
                    targetOpUpper = String((matchR || pRoutes[0])['Име на операция'] || '').trim().toUpperCase();
                }
                const opUpper = String(r['Операция'] || '').trim().toUpperCase();
                if (targetOpUpper && opUpper !== targetOpUpper) return;
                const usedQ = Math.abs(parseFloat(r['Количество']) || 0) * link.norm;
                if (usedQ <= 0) return;
                const ts = new Date(r['Дата']).getTime() || 0;
                const dStr = new Date(r['Дата']).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                const isParentScrap = (st === 'брак');
                recentEvents.push({
                    ts,
                    dStr,
                    label: isParentScrap ? `🔴 Вложено при брак на ${pName}` : `🟠 Вложено в ${pName}`,
                    who: r['Оператор'] || '—',
                    op: r['Операция'] || '',
                    qtyTxt: `-${usedQ} бр.`,
                    color: isParentScrap ? '#dc2626' : '#ea580c'
                });
            });
            recentEvents.sort((a, b) => b.ts - a.ts);
            const shownEvents = recentEvents.slice(0, 15);

            historySectionHtml = `
                <div style="margin-bottom:14px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f1f5f9; padding:6px 12px; font-weight:800; font-size:0.85em; color:#334155;">
                        🕒 Последни движения по детайла (${recentEvents.length})
                    </div>
                    <div style="max-height:175px; overflow-y:auto; padding:8px;">
                        ${shownEvents.length > 0 ? `
                            <table style="width:100%; border-collapse:collapse; font-size:0.82em;">
                                <thead>
                                    <tr style="color:#64748b; border-bottom:1px solid #e2e8f0; text-align:left;">
                                        <th style="padding:4px 6px;">Дата</th>
                                        <th style="padding:4px 6px;">Движение</th>
                                        <th style="padding:4px 6px;">Оператор</th>
                                        <th style="padding:4px 6px; text-align:right;">Кол-во</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${shownEvents.map(ev => `
                                        <tr style="border-bottom:1px solid #f8fafc;">
                                            <td style="padding:4px 6px; color:#475569; white-space:nowrap;">${ev.dStr}</td>
                                            <td style="padding:4px 6px; font-weight:700; color:#1e293b;">${escapeHtml(ev.label)} <span style="font-weight:500; color:#64748b;">(${escapeHtml(ev.op)})</span></td>
                                            <td style="padding:4px 6px; color:#475569;">${escapeHtml(ev.who)}</td>
                                            <td style="padding:4px 6px; text-align:right; font-weight:800; color:${ev.color}; white-space:nowrap;">${ev.qtyTxt}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        ` : '<div style="color:#94a3b8; font-size:0.85em; text-align:center; padding:8px;">Няма отчетени движения за този детайл.</div>'}
                    </div>
                </div>
            `;
        } else {
            const startQty = skItem ? (parseFloat(skItem['Начална наличност']) || 0) : 0;
            const delivQty = skItem ? (parseFloat(skItem['Доставено']) || 0) : 0;
            const usedQty = skItem ? (parseFloat(skItem['Изразходено']) || 0) : 0;
            const stockQty = skItem ? (parseFloat(skItem['Остатък']) || 0) : 0;
            const minQty = skItem ? (parseFloat(skItem['Минимално количество']) || 0) : 0;
            const unit = skItem ? (skItem['Мерна единица'] || 'бр.') : 'бр.';
            const safeUnit = escapeHtml(unit);
            const isCritical = (minQty > 0 && stockQty <= minQty);

            kpiHtml = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:8px; margin-bottom:14px; text-align:center;">
                    <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#64748b; font-weight:700;">НАЧАЛНА</div>
                        <div style="font-size:1.2em; font-weight:900; color:#1e293b;">${startQty.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#15803d; font-weight:700;">ДОСТАВЕНО (+)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#166534;">+${delivQty.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#c2410c; font-weight:700;">ИЗРАЗХОДЕНО (-)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#9a3412;">-${usedQty.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:${isCritical ? '#fef2f2' : '#eff6ff'}; border:1.5px solid ${isCritical ? '#fca5a5' : '#bfdbfe'}; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:${isCritical ? '#b91c1c' : '#1d4ed8'}; font-weight:800;">ТЕКУЩ ОСТАТЪК</div>
                        <div style="font-size:1.3em; font-weight:900; color:${isCritical ? '#dc2626' : '#1e40af'};">${stockQty.toLocaleString('bg-BG')} ${safeUnit}</div>
                        ${minQty > 0 ? `<div style="font-size:0.7em; color:${isCritical ? '#b91c1c' : '#475569'}; font-weight:bold;">${isCritical ? '⚠️ Под минимум' : '🛡️ Мин. буфер'}: ${minQty.toLocaleString('bg-BG')} ${safeUnit}</div>` : ''}
                    </div>
                </div>
            `;

            historySectionHtml = `
                <div style="margin-bottom:14px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f1f5f9; padding:6px 12px; font-weight:800; font-size:0.85em; color:#334155;">
                        🛒 История на заявките & доставките (${porList.length})
                    </div>
                    <div style="max-height:160px; overflow-y:auto; padding:8px;">
                        ${porList.length > 0 ? `
                            <table style="width:100%; border-collapse:collapse; font-size:0.82em;">
                                <thead>
                                    <tr style="color:#64748b; border-bottom:1px solid #e2e8f0; text-align:left;">
                                        <th style="padding:4px 6px;">Дата</th>
                                        <th style="padding:4px 6px;">Доставчик</th>
                                        <th style="padding:4px 6px; text-align:center;">Кол-во</th>
                                        <th style="padding:4px 6px; text-align:center;">Статус</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${porList.map(p => {
                const isReceived = (p['Статус'] === 'Прието');
                const dateStr = p['Дата на приемане'] || p['Дата на поръчка'] || '—';
                return `
                                            <tr style="border-bottom:1px solid #f8fafc;">
                                                <td style="padding:4px 6px; color:#475569;">${escapeHtml(dateStr)}</td>
                                                <td style="padding:4px 6px; font-weight:600; color:#1e293b;">${escapeHtml(p['Доставчик'] || '—')}</td>
                                                <td style="padding:4px 6px; text-align:center; font-weight:bold; color:#15803d;">${escapeHtml(p['Количество'])} бр.</td>
                                                <td style="padding:4px 6px; text-align:center;">
                                                    <span style="background:${isReceived ? '#dcfce7' : '#fef3c7'}; color:${isReceived ? '#15803d' : '#b45309'}; padding:2px 6px; border-radius:10px; font-size:0.85em; font-weight:800;">
                                                        ${isReceived ? '🟢 Прието' : '⏳ Поръчано'}
                                                    </span>
                                                </td>
                                            </tr>
                                        `;
            }).join('')}
                                </tbody>
                            </table>
                        ` : '<div style="color:#94a3b8; font-size:0.85em; text-align:center; padding:8px;">Няма регистрирани поръчки в таб Поръчки материали.</div>'}
                    </div>
                </div>
            `;
        }

        let html = `
            <div style="text-align:left; font-size:0.95em;">
                ${kpiHtml}

                <div style="margin-bottom:14px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f1f5f9; padding:6px 12px; font-weight:800; font-size:0.85em; color:#334155; display:flex; justify-content:space-between; align-items:center;">
                        <span>🧩 Къде се влага в производството (${whereUsed.length} детайла)</span>
                        <button type="button" onclick="Swal.close(); openResolverTree(decodeURIComponent('${encodedClean}'));" style="background:none; border:none; color:#2563eb; font-weight:bold; font-size:0.8em; cursor:pointer; text-decoration:underline;">Виж в Резолвер ➔</button>
                    </div>
                    <div style="max-height:140px; overflow-y:auto; padding:8px;">
                        ${whereUsed.length > 0 ? `
                            <table style="width:100%; border-collapse:collapse; font-size:0.85em;">
                                <thead>
                                    <tr style="color:#64748b; border-bottom:1px solid #e2e8f0; text-align:left;">
                                        <th style="padding:4px 6px;">Детайл / Изделие</th>
                                        <th style="padding:4px 6px; text-align:center;">Норма</th>
                                        <th style="padding:4px 6px; text-align:right;">Източник</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${whereUsed.map(w => `
                                        <tr style="border-bottom:1px solid #f8fafc;">
                                            <td style="padding:4px 6px; font-weight:700; color:#1e293b;">${escapeHtml(w.code)}</td>
                                            <td style="padding:4px 6px; text-align:center; font-weight:bold; color:#4338ca;">${escapeHtml(w.norm)} ${escapeHtml(w.unit)}</td>
                                            <td style="padding:4px 6px; text-align:right; font-size:0.8em; color:#64748b;">${escapeHtml(w.source)}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        ` : '<div style="color:#94a3b8; font-size:0.85em; text-align:center; padding:8px;">Няма намерени рецепти къде се влага този артикул.</div>'}
                    </div>
                </div>

                ${historySectionHtml}

                <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap; margin-top:10px;">
                    <button type="button" class="btn-primary" onclick="Swal.close(); window.open('traceability.html?search=${encodedClean}', '_blank', 'noopener,noreferrer');" style="background:#0f172a; font-size:0.85em; padding:6px 12px;">
                        🕵️ Инвентарен Детектив (Timeline) ➔
                    </button>
                    <button type="button" class="btn-primary" onclick="Swal.close(); if(typeof openSpotlightPartDossier==='function'){openSpotlightPartDossier(decodeURIComponent('${encodedClean}'));}" style="background:#4338ca; font-size:0.85em; padding:6px 12px;">
                        🔍 Единно Досие (Spotlight) ➔
                    </button>
                </div>
            </div>
        `;

        Swal.fire({
            title: modalTitle,
            html: html,
            width: 680,
            showCloseButton: true,
            confirmButtonText: 'Затвори',
            confirmButtonColor: '#64748b'
        });

    } catch (err) {
        console.error('Error fetching material dossier:', err);
        Swal.fire('Грешка', 'Неуспешно зареждане на данните за картона: ' + err.message, 'error');
    }
};

// ==============================================================================
// ДИСКРЕТНА / ВНЕЗАПНА ПРОВЕРКА НА ЛОКАЦИЯ В РЕАЛНО ВРЕМЕ
// ==============================================================================

async function sendSilentPingPushNotification(targetEmail, pushText = '🔄 Синхронизиране на работния плот') {
    if (!targetEmail) return false;

    const terminalUrl = window.location.origin + window.location.pathname.replace(/[^/]*$/, '') + 'terminal.html';

    try {
        const { data, error } = await client.functions.invoke('send-push', {
            body: {
                type: 'silent_ping',
                targetEmail: targetEmail.toLowerCase().trim(),
                pushText,
                terminalUrl
            }
        });
        if (error || !data?.ok) {
            console.warn("OneSignal Push error:", error?.message || data?.error || 'unknown');
            return false;
        }
        return true;
    } catch (e) {
        console.warn("OneSignal Push connection error:", e);
        return false;
    }
}

let _chekiraniyaPingSyncLock = Promise.resolve();
function runWithChekiraniyaPingSyncLock(taskFn) {
    const next = _chekiraniyaPingSyncLock.then(() => taskFn(), () => taskFn());
    _chekiraniyaPingSyncLock = next.catch(() => {});
    return next;
}

function buildSafeGoogleMapsUrl(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return '';
    const latNum = Number(lat);
    const lngNum = Number(lng);
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return '';
    if (latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) return '';
    return `https://www.google.com/maps?q=${encodeURIComponent(`${latNum},${lngNum}`)}`;
}

window.openSilentLocationCheckModal = async function () {
    if (window.isViewerMode && window.isViewerMode()) {
        if (typeof window.showViewerReadOnlyAlert === 'function') window.showViewerReadOnlyAlert();
        return;
    }
    Swal.fire({ title: 'Зареждане на служителите...', didOpen: () => Swal.showLoading() });

    try {
        // 1. Всички активни служители от персонал
        const { data: workers, error: wErr } = await client
            .from('personal')
            .select('Име, Имейл, Длъжност')
            .eq('Статус', 'Активен')
            .order('Име');

        if (wErr) throw wErr;
        if (!workers || workers.length === 0) {
            Swal.fire('Информация', 'Няма намерени активни служители.', 'info');
            return;
        }

        // 2. Днешни чекирания за смяна (гледаме само Влизане / Излизане, игнорираме 'Проверка локация' и съобщения)
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const { data: todayLogs } = await client
            .from('chekiraniya')
            .select('Имейл, Действие, Време')
            .gte('Време', todayStart.toISOString())
            .in('Действие', ['Влизане', 'Излизане', 'Авто излизане'])
            .order('Време', { ascending: false });

        const statusMap = {};
        if (todayLogs) {
            todayLogs.forEach(log => {
                const em = (log['Имейл'] || '').toLowerCase().trim();
                if (!statusMap[em]) {
                    statusMap[em] = log['Действие'];
                }
            });
        }

        // Подреждане: първо тези с 'Влизане' днес (на смяна)
        workers.sort((a, b) => {
            const emA = (a['Имейл'] || '').toLowerCase().trim();
            const emB = (b['Имейл'] || '').toLowerCase().trim();
            let stA = statusMap[emA] === 'Влизане' ? 1 : 0;
            let stB = statusMap[emB] === 'Влизане' ? 1 : 0;
            if (stA !== stB) return stB - stA;
            return (a['Име'] || '').localeCompare(b['Име'] || '', 'bg');
        });

        const optionsHtml = workers.map(w => {
            const em = (w['Имейл'] || '').toLowerCase().trim();
            const lastSt = statusMap[em];
            let badgeText = '⚪ Не е чекиран за днес';
            if (lastSt === 'Влизане') badgeText = '🟢 На смяна (Влязъл)';
            else if (lastSt === 'Излизане' || lastSt === 'Авто излизане') badgeText = '🔴 Изписан';
            return `<option value="${escapeHtml(w['Имейл'])}" data-name="${escapeHtml(w['Име'] || w['Имейл'])}">${escapeHtml(w['Име'] || w['Имейл'])} — ${badgeText}</option>`;
        }).join('');

        const { value: selectedEmail } = await Swal.fire({
            title: '🕵️ Дискретна проверка на локация',
            width: 580,
            html: `
                <div style="text-align: left; font-size: 0.9em; display: flex; flex-direction: column; gap: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">
                        <span style="font-weight: 800; color: #7c3aed; font-size: 0.95em;">📍 Нова проверка</span>
                        <button type="button" onclick="openLocationChecksHistoryModal()" style="background: #f1f5f9; border: 1px solid #cbd5e1; color: #475569; padding: 4px 10px; border-radius: 6px; font-weight: 800; font-size: 0.82em; cursor: pointer;">
                            📜 Виж дневника на проверките ➔
                        </button>
                    </div>
                    <div style="background: #fdf4ff; border: 1.5px solid #e9d5ff; border-radius: 10px; padding: 12px 14px; font-size: 0.88em; color: #6b21a8; line-height: 1.45;">
                        🤫 <b>Напълно невидимо за служителя:</b><br>
                        Терминалът на служителя ще измери спътниковите GPS координати <b>без звук, без известие и без съобщение на екрана</b>.
                        Резултатът ще се отрази веднага като нов ред в таблица <b>„Хронология Чекирания“</b> с точен час, разстояние и линк към Google Maps.
                    </div>

                    <div>
                        <label style="font-weight: 700; color: #334155; display: block; margin-bottom: 6px;">
                            Изберете служител за измерване на координатите:
                        </label>
                        <select id="swalPingWorkerSelect" class="swal2-input" style="margin: 0; width: 100%; box-sizing: border-box; height: 42px; font-weight: 700;">
                            ${optionsHtml}
                        </select>
                    </div>

                    <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 12px 14px;">
                        <label style="display: flex; align-items: center; gap: 8px; font-weight: 700; color: #1e293b; cursor: pointer;">
                            <input type="checkbox" id="swalPingSendPush" checked style="width: 18px; height: 18px; accent-color: #7c3aed; cursor: pointer;" onchange="document.getElementById('swalPingPushWrap').style.display = this.checked ? 'block' : 'none';">
                            <span>📲 Изпрати дискретно Push известие към телефона</span>
                        </label>
                        <div id="swalPingPushWrap" style="margin-top: 10px; display: block;">
                            <label style="font-size: 0.82em; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">
                                Текст на известието (рутинно, без да подсказва за локация):
                            </label>
                            <select id="swalPingPushPreset" class="swal2-input" style="margin: 0 0 6px 0; width: 100%; box-sizing: border-box; height: 38px; font-size: 0.88em; font-weight: 700;" onchange="if(this.value!=='custom'){document.getElementById('swalPingPushText').value=this.value;}">
                                <option value="🔄 Синхронизиране на работния плот" selected>🔄 Синхронизиране на работния плот (Препоръчително)</option>
                                <option value="📋 Обновен производствен график">📋 Обновен производствен график</option>
                                <option value="⚙️ Актуализация на сесията">⚙️ Актуализация на сесията</option>
                                <option value="📶 Връзката със сървъра е възстановена">📶 Връзката със сървъра е възстановена</option>
                                <option value="custom">✏️ Друг собствен текст...</option>
                            </select>
                            <input type="text" id="swalPingPushText" class="swal2-input" value="🔄 Синхронизиране на работния плот" placeholder="Текст на известието" style="margin: 0; width: 100%; box-sizing: border-box; height: 38px; font-size: 0.9em; font-weight: 600;">
                            <div style="font-size: 0.78em; color: #94a3b8; margin-top: 5px; line-height: 1.35;">
                                💡 Известието изглежда като нормална фонова синхронизация на софтуера. Служителят просто го докосва, терминалът се отваря и веднага тихо прихваща координатите. <b>Не се изисква нищо от него и никой няма да дойде да пита!</b>
                            </div>
                        </div>
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '📍 Измери локация сега',
            cancelButtonText: 'Отказ',
            confirmButtonColor: '#7c3aed',
            preConfirm: () => {
                const sel = document.getElementById('swalPingWorkerSelect');
                if (!sel || !sel.value) {
                    Swal.showValidationMessage('Моля, изберете служител!');
                    return false;
                }
                const sendPush = document.getElementById('swalPingSendPush')?.checked || false;
                const pushText = document.getElementById('swalPingPushText')?.value.trim() || '🔄 Синхронизиране на работния плот';
                return {
                    email: sel.value,
                    name: sel.options[sel.selectedIndex]?.dataset?.name || sel.value,
                    sendPush: sendPush,
                    pushText: pushText
                };
            }
        });

        if (!selectedEmail) return;

        const { email: targetEmail, name: targetName } = selectedEmail;
        const adminActor = getAdminDisplayName();

        // Създаваме заявката в таблица location_ping_requests
        const { data: pingRow, error: pErr } = await client
            .from('location_ping_requests')
            .insert([{
                worker_email: targetEmail,
                worker_name: targetName,
                requested_by: adminActor,
                status: 'PENDING'
            }])
            .select()
            .single();

        if (pErr) throw pErr;

        // Изпращаме дискретното Push известие, ако е избрано
        if (selectedEmail.sendPush) {
            try {
                const pushSent = await sendSilentPingPushNotification(targetEmail, selectedEmail.pushText);
                if (!pushSent) {
                    console.warn('Silent ping push notification failed or was not delivered.');
                }
            } catch (pushErr) {
                console.warn('Silent ping push error:', pushErr);
            }
        }

        let timeLeft = 12;
        let pingChannel = null;
        let pollTimer = null;
        let hasResolved = false;

        Swal.fire({
            title: `📡 Извличане на GPS за ${escapeHtml(targetName)}`,
            allowOutsideClick: false,
            showConfirmButton: false,
            showCancelButton: true,
            cancelButtonText: 'Спри изчакването',
            html: `
                <div style="font-size: 0.95em; color: #475569; padding: 10px 0; line-height: 1.5;">
                    Свързване със сателитния приемник на устройството...<br>
                    <div style="font-size: 1.6em; font-weight: 900; color: #7c3aed; margin: 12px 0;">
                        ⏱️ <span id="locPingTimer">${timeLeft}</span> сек
                    </div>
                    <div style="font-size: 0.82em; color: #94a3b8; font-style: italic;">
                        (Служителят не вижда нищо на своя телефон/таблет)
                    </div>
                </div>
            `,
            didOpen: () => {
                const timerSpan = document.getElementById('locPingTimer');

                let isCheckingDone = false;
                const checkDone = async () => {
                    if (hasResolved || isCheckingDone) return;
                    isCheckingDone = true;
                    try {
                        const { data: chk } = await client
                            .from('location_ping_requests')
                            .select('*')
                            .eq('id', pingRow.id)
                            .single();

                        if (chk && chk.status === 'SUCCESS') {
                            finishPingSuccess(chk);
                        }
                    } finally {
                        isCheckingDone = false;
                    }
                };

                // Realtime абонамент
                try {
                    pingChannel = client.channel('loc-ping-' + pingRow.id)
                        .on('postgres_changes', {
                            event: 'UPDATE',
                            schema: 'public',
                            table: 'location_ping_requests',
                            filter: `id=eq.${pingRow.id}`
                        }, (payload) => {
                            if (payload.new && payload.new.status === 'SUCCESS') {
                                finishPingSuccess(payload.new);
                            }
                        })
                        .subscribe();
                } catch (e) { }

                pollTimer = setInterval(async () => {
                    if (hasResolved) return;
                    timeLeft--;
                    if (timerSpan) timerSpan.innerText = Math.max(0, timeLeft);
                    await checkDone();
                    if (timeLeft <= 0 && !hasResolved) {
                        finishPingTimeout();
                    }
                }, 1000);
            },
            willClose: () => {
                if (pollTimer) clearInterval(pollTimer);
                if (pingChannel) client.removeChannel(pingChannel);
            }
        });

        const finishPingSuccess = async (resultData) => {
            if (hasResolved) return;
            hasResolved = true;
            if (pollTimer) clearInterval(pollTimer);
            if (pingChannel) client.removeChannel(pingChannel);

            // Резервен запис в chekiraniya от страна на Администратора (сериализиран срещу конкурентни синхронизации)
            try {
                await runWithChekiraniyaPingSyncLock(async () => {
                    const pingTargetEmail = targetEmail || (resultData && resultData.worker_email);
                    if (pingTargetEmail) {
                        const pingTime = resultData.responded_at || resultData.created_at || new Date().toISOString();
                        const pingMs = new Date(normalizeUtcIsoString(pingTime)).getTime();
                        const windowStart = new Date((Number.isFinite(pingMs) ? pingMs : Date.now()) - 120000).toISOString();
                        const windowEnd = new Date((Number.isFinite(pingMs) ? pingMs : Date.now()) + 120000).toISOString();
                        const safePingEmailLike = String(pingTargetEmail).trim().replace(/[\\%_]/g, '\\$&');
                        const { data: existingRows } = await client.from('chekiraniya')
                            .select('id')
                            .ilike('Имейл', safePingEmailLike)
                            .eq('Действие', 'Проверка локация')
                            .gte('Време', windowStart)
                            .lte('Време', windowEnd);

                        if (!existingRows || existingRows.length === 0) {
                            const coords = (resultData.result_lat != null && resultData.result_lng != null) ? `${resultData.result_lat},${resultData.result_lng}` : 'Няма GPS';
                            await client.from('chekiraniya').insert([{
                                "Имейл": pingTargetEmail,
                                "Действие": "Проверка локация",
                                "Време": pingTime,
                                "Локация": coords,
                                "Бележка": resultData.result_note || (resultData.result_distance !== null ? `В обекта (~${resultData.result_distance}м)` : 'В обекта')
                            }]);
                        }
                    }
                });
            } catch (fallbackErr) {
                console.warn('Fallback insert chekiraniya error:', fallbackErr);
            }

            if (typeof playNotificationChime === 'function') playNotificationChime();
            if (window.invalidateAdminCache) window.invalidateAdminCache('chekiraniya');
            if (currentTab === 'chekiraniya') {
                loadCurrentTableData(true);
            }

            const isOutside = (resultData.result_note && resultData.result_note.includes('ИЗВЪН ОБЕКТА')) || (Number(resultData.result_distance) > 200);
            const distStr = (resultData.result_distance !== null && resultData.result_distance !== undefined) ? `${escapeHtml(resultData.result_distance)} м` : 'Неизвестно';
            const mapsUrl = buildSafeGoogleMapsUrl(resultData.result_lat, resultData.result_lng);
            const mapsBtn = mapsUrl
                ? `<div style="margin-top: 14px;"><a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="background:#2563eb; color:white; padding:8px 16px; border-radius:8px; font-weight:800; text-decoration:none; display:inline-flex; align-items:center; gap:6px;">📍 Отвори точната локация в Google Maps</a></div>`
                : '';

            Swal.fire({
                icon: isOutside ? 'warning' : 'success',
                title: isOutside ? '🚨 ИЗВЪН ОБЕКТА!' : '🟢 В ОБЕКТА',
                width: 550,
                html: `
                    <div style="text-align: left; font-size: 0.95em; line-height: 1.5;">
                        <div>Служител: <b>${escapeHtml(targetName)}</b> (${escapeHtml(targetEmail)})</div>
                        <div style="margin-top: 4px;">Разстояние от цеха: <b style="color:${isOutside ? '#dc2626' : '#15803d'}; font-size:1.1em;">${distStr}</b></div>
                        <div style="margin-top: 4px;">Час на засичане: <b>${new Date(resultData.responded_at || Date.now()).toLocaleTimeString('bg-BG')}</b></div>
                        <div style="margin-top: 4px; font-size: 0.85em; color: #64748b;">Бележка: ${escapeHtml(resultData.result_note || '')}</div>
                        ${mapsBtn}
                        <div style="margin-top: 14px; padding: 8px 12px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; font-size: 0.85em; color: #166534; font-weight: 700;">
                            ✅ Записът за проверката вече е добавен в таблица „Хронология Чекирания“!
                        </div>
                    </div>
                `,
                confirmButtonText: 'Разбрах',
                confirmButtonColor: '#2563eb'
            });
        };

        const finishPingTimeout = () => {
            if (hasResolved) return;
            hasResolved = true;
            if (pollTimer) clearInterval(pollTimer);
            if (pingChannel) client.removeChannel(pingChannel);

            Swal.fire({
                icon: 'info',
                title: selectedEmail.sendPush ? '📲 Изпратено е известие към телефона' : '⏳ Устройството в момента спи',
                width: 580,
                html: `
                    <div style="text-align: left; font-size: 0.92em; line-height: 1.5; color: #334155;">
                        <p style="margin-top: 0;">
                            Телефонът на <b>${escapeHtml(targetName)}</b> в момента спи с изгасен екран в джоба.
                            ${selectedEmail.sendPush ? `<br>Към телефона му беше изпратено дискретно известие: <b>„${escapeHtml(selectedEmail.pushText)}“</b>.` : ''}
                        </p>
                        <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 8px; padding: 10px 14px; font-size: 0.88em; color: #475569;">
                            ℹ️ <b>Какво следва:</b> В момента, в който служителят докосне известието и отвори терминала (или отключи телефона си), координатите му <b>ще се запишат автоматично в таблица „Чекирания“</b> без да се изисква абсолютно нищо от него!
                        </div>
                    </div>
                `,
                confirmButtonText: 'Разбрах',
                confirmButtonColor: '#7c3aed'
            });
        };

    } catch (err) {
        Swal.fire('Грешка', 'Неуспешна проверка: ' + err.message, 'error');
    }
};

// ==============================================================================
// ДНЕВНИК / ИСТОРИЯ НА ИЗНЕЗАДВАЩИТЕ ПРОВЕРКИ НА ЛОКАЦИЯ
// ==============================================================================
window.openLocationChecksHistoryModal = async function () {
    Swal.fire({ title: 'Зареждане на дневника...', didOpen: () => Swal.showLoading() });

    try {
        const { data: pings, error } = await client
            .from('location_ping_requests')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100);

        if (error) {
            if (error.code === '42P01') {
                Swal.fire('Информация', 'Таблицата за проверки още не е създадена в базата данни.', 'info');
                return;
            }
            throw error;
        }

        if (!pings || pings.length === 0) {
            Swal.fire({
                title: '📜 Дневник на проверките',
                html: '<div style="padding: 25px; color: #64748b; font-size: 0.95em;">Все още няма регистрирани проверки на локация.</div>',
                icon: 'info',
                confirmButtonColor: '#7c3aed'
            });
            return;
        }

        let rowsHtml = pings.map((p) => {
            const timeStr = p.responded_at
                ? new Date(p.responded_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : (p.created_at ? new Date(p.created_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-');

            let statusBadge = '<span style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; padding:2px 7px; border-radius:6px; font-weight:800; font-size:0.8em;">⏳ Чакаща (спи)</span>';
            const isOutside = (p.result_note && p.result_note.includes('ИЗВЪН ОБЕКТА')) || (p.result_distance > 200);

            if (p.status === 'SUCCESS') {
                if (isOutside) {
                    statusBadge = '<span style="background:#fef2f2; color:#dc2626; border:1.5px solid #fecaca; padding:2px 7px; border-radius:6px; font-weight:800; font-size:0.8em;">🚨 ИЗВЪН ОБЕКТА</span>';
                } else {
                    statusBadge = '<span style="background:#f0fdf4; color:#15803d; border:1px solid #bbf7d0; padding:2px 7px; border-radius:6px; font-weight:800; font-size:0.8em;">🟢 В обекта</span>';
                }
            }

            const distStr = (p.result_distance !== null && p.result_distance !== undefined) ? `<b>${escapeHtml(p.result_distance)} м</b>` : '<span style="color:#94a3b8;">-</span>';
            const mapUrl = buildSafeGoogleMapsUrl(p.result_lat, p.result_lng);
            const mapLink = mapUrl
                ? `<a href="${escapeHtml(mapUrl)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb; font-weight:bold; text-decoration:none; font-size:0.88em; background:#eff6ff; padding:2px 6px; border-radius:4px; border:1px solid #bfdbfe;">📍 Карта</a>`
                : '<span style="color:#94a3b8;">-</span>';

            return `
                <tr style="border-bottom: 1px solid #e2e8f0; font-size: 0.88em;">
                    <td style="padding: 7px 8px; color: #475569;">${escapeHtml(timeStr)}</td>
                    <td style="padding: 7px 8px;">
                        <div style="font-weight: 800; color: #1e293b;">${escapeHtml(p.worker_name || p.worker_email)}</div>
                        <div style="font-size: 0.78em; color: #64748b;">${escapeHtml(p.worker_email)}</div>
                    </td>
                    <td style="padding: 7px 8px; text-align: center;">${statusBadge}</td>
                    <td style="padding: 7px 8px; text-align: center;">${distStr}</td>
                    <td style="padding: 7px 8px; text-align: center;">${mapLink}</td>
                    <td style="padding: 7px 8px; font-size: 0.8em; color: #64748b;">${escapeHtml(p.requested_by || 'Админ')}</td>
                </tr>
            `;
        }).join('');

        const isViewer = (typeof window.isViewerMode === 'function' && window.isViewerMode());
        Swal.fire({
            title: '📜 Дневник: Изненадващи проверки на локация',
            width: 780,
            html: `
                <div style="text-align: left; max-height: 460px; overflow-y: auto;">
                    <table style="width: 100%; border-collapse: collapse;">
                        <thead>
                            <tr style="background: #f1f5f9; border-bottom: 2px solid #cbd5e1; text-align: left; font-size: 0.82em; color: #475569;">
                                <th style="padding: 8px;">Време</th>
                                <th style="padding: 8px;">Служител</th>
                                <th style="padding: 8px; text-align: center;">Резултат</th>
                                <th style="padding: 8px; text-align: center;">Разстояние</th>
                                <th style="padding: 8px; text-align: center;">Google Maps</th>
                                <th style="padding: 8px;">Заявил</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
            `,
            showCancelButton: !isViewer,
            confirmButtonText: isViewer ? 'Затвори' : '📍 Нова проверка сега',
            cancelButtonText: 'Затвори',
            confirmButtonColor: isViewer ? '#64748b' : '#7c3aed',
            cancelButtonColor: '#64748b'
        }).then((res) => {
            if (!isViewer && res.isConfirmed) {
                openSilentLocationCheckModal();
            }
        });

    } catch (err) {
        Swal.fire('Грешка', err.message, 'error');
    }
};
