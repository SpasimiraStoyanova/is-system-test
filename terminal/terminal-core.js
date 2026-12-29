const client = window.MesSupabase.createClient();

let currentOperator = ""; let currentEmail = ""; let currentMachine = "";
let globalTasks = []; let localHistoryData = []; let globalBomData = []; let globalRoutesByDetail = {};
let currentTaskFilter = 'ready'; let activeTaskId = null; let isUserCheckedIn = false;
let _isCheckingIn = false;
let _terminalInitialized = false;
const WORKSHOP_LAT = window.MesDates.WORKSHOP_GEO.lat;
const WORKSHOP_LNG = window.MesDates.WORKSHOP_GEO.lng;
const WORKSHOP_RADIUS = window.MesDates.WORKSHOP_GEO.radiusMeters;

window.escapeTermHtml = window.MesHtml.escapeHtml;
function escapeTermIlike(val) { return window.MesHtml.escapeIlike(val); }

// Коректно парсване на UTC дати от Postgres без 'Z' (напр. otcheti['Дата']), за да се показват в локално време
window.parseSafeUtcDate = function (dStr) { return window.MesDates.parseUtcDate(dStr, true); };

async function verifyUserAccess(email) {
    try {
        const cleanEmail = String(email || '').trim();
        if (!cleanEmail) return { allowed: false, transientError: false, msg: "Непознат имейл адрес! Моля, свържете се с администратор." };
        const { data, error } = await client.from('personal').select('Статус, Име').ilike('Имейл', escapeTermIlike(cleanEmail)).limit(1);
        if (error) {
            return { allowed: false, transientError: true, msg: "Временна грешка при връзката с базата данни." };
        }
        if (!data || data.length === 0) return { allowed: false, transientError: false, msg: "Непознат имейл адрес! Моля, свържете се с администратор." };
        if (data[0]['Статус'] === 'Блокиран') return { allowed: false, transientError: false, msg: "Достъпът ви е временно блокиран!" };
        return { allowed: true, transientError: false, name: data[0]['Име'] };
    } catch (err) {
        return { allowed: false, transientError: true, msg: err.message || "Прекъсване на интернет връзката." };
    }
}

async function fetchUserCheckInStatus() {
    if (!currentEmail) return false;
    try {
        const { data, error } = await client.from('chekiraniya')
            .select('Действие, Време')
            .ilike('Имейл', escapeTermIlike(currentEmail))
            .in('Действие', ['Влизане', 'Излизане', 'Авто излизане'])
            .order('Време', { ascending: false }).limit(1);
        if (error) return null;
        if (data && data.length > 0) {
            const lastAction = data[0]['Действие']; const lastTime = window.parseSafeUtcDate(data[0]['Време']); const now = new Date();
            if (lastAction === 'Влизане' && lastTime.toDateString() === now.toDateString()) return true;
        }
        return false;
    } catch (err) { return null; }
}

function hasActiveTerminalWork() {
    if (activeTaskId || window._isClaimingTask || window._isPausingTask) return true;
    if (typeof currentTaskFilter !== 'undefined' && currentTaskFilter === 'taken') return true;
    if (Array.isArray(globalTasks) && globalTasks.some(t => t.isTaken)) return true;
    const activeEl = document.activeElement;
    if (activeEl && activeEl.id && activeEl.id.startsWith('qty_')) return true;
    return false;
}

async function initTerminal() {
    currentOperator = localStorage.getItem('mes_operator'); currentEmail = localStorage.getItem('mes_email'); let savedMachine = localStorage.getItem('mes_machine');
    
    let needsReverifyAccess = false;
    if (currentEmail) { 
        let access = await verifyUserAccess(currentEmail);
        if (!access.allowed) {
            if (access.transientError) {
                needsReverifyAccess = true;
                console.warn('Временна мрежова грешка при проверка на достъпа — запазваме локалния профил:', access.msg);
            } else {
                localStorage.removeItem('mes_operator'); localStorage.removeItem('mes_email');
                Swal.fire('ОТКАЗАН ДОСТЪП', access.msg, 'error').then(() => { location.reload(); });
                return; 
            }
        }
        if (access.name) {
            currentOperator = access.name;
            localStorage.setItem('mes_operator', currentOperator);
        }
        OneSignalDeferred.push(async function(OneSignal) { 
            try {
                await OneSignal.login(currentEmail);
                if (OneSignal.User && OneSignal.User.PushSubscription) await OneSignal.User.PushSubscription.optIn();
            } catch(e) {}
        }); 
    }

    if (!currentOperator || !currentEmail) { 
        await setupProfile(); 
    } else { 
        document.getElementById('uiOperatorName').innerText = currentOperator; 
        OneSignalDeferred.push(function(OneSignal) { 
            try {
                if (OneSignal.User && typeof OneSignal.User.addTag === 'function') {
                    if (currentOperator) OneSignal.User.addTag("operator_name", currentOperator);
                    if (currentMachine) OneSignal.User.addTag("machine", currentMachine);
                }
            } catch(e) {}
        });
    }
    let loadedViaMachine = false;
    if (savedMachine === null) {
        loadedViaMachine = Boolean(await changeMachine(true));
    } else {
        currentMachine = savedMachine;
        document.getElementById('uiMachineName').innerText = currentMachine || "ВСИЧКИ";
    }
    if (typeof syncWorkerMachineToDb === 'function') syncWorkerMachineToDb();
    
    checkSystemMessage();
    if (!loadedViaMachine) {
        loadTasks();
    }
    if (typeof loadHistoryFromDB === 'function') loadHistoryFromDB();
    setTimeout(checkAndPromptNotifications, 1000);
    if (typeof initSilentLocationPingListener === 'function') {
        initSilentLocationPingListener();
    }
    if (typeof initDossierNotifications === 'function') {
        initDossierNotifications();
    }
    _terminalInitialized = true;

    setInterval(async () => { 
        if (needsReverifyAccess && currentEmail) {
            const recheck = await verifyUserAccess(currentEmail);
            if (recheck.allowed) {
                needsReverifyAccess = false;
                if (recheck.name && recheck.name !== currentOperator) {
                    currentOperator = recheck.name;
                    localStorage.setItem('mes_operator', currentOperator);
                    const opEl = document.getElementById('uiOperatorName');
                    if (opEl) opEl.innerText = currentOperator;
                }
            } else if (!recheck.transientError) {
                needsReverifyAccess = false;
                localStorage.removeItem('mes_operator'); localStorage.removeItem('mes_email');
                Swal.fire('ОТКАЗАН ДОСТЪП', recheck.msg, 'error').then(() => { location.reload(); });
                return;
            }
        }
        if ((!hasActiveTerminalWork() && isUserCheckedIn) || window._needsCheckInSync) {
            loadTasks(!window._needsCheckInSync);
        } 
        checkSystemCommands();
    }, 15000); 
}

function checkAndPromptNotifications() {
    if (typeof Notification === 'undefined') return;
    const area = document.getElementById('terminalPushNoticeArea');
    if (!area) return;

    if (Notification.permission === 'granted') {
        area.style.display = 'none';
        return;
    }

    if (Notification.permission === 'denied') {
        area.innerHTML = `
            <div style="background:#fff1f2; border:1px solid #fecdd3; border-radius:10px; padding:10px 14px; margin-bottom:12px; display:flex; align-items:center; justify-content:space-between; gap:10px;">
                <div style="font-size:0.85em; color:#991b1b; font-weight:700;">
                    ⚠️ Известията са блокирани в браузъра. За да ги разрешите, натиснете иконата с настройки (плъзгачите ⚙️ или катинарчето 🔒) горе вляво до адреса и разрешете „Известия“.
                </div>
            </div>
        `;
        area.style.display = 'block';
    } else {
        area.innerHTML = `
            <div style="background:#eff6ff; border:1.5px solid #93c5fd; border-radius:12px; padding:12px 16px; margin-bottom:12px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; box-shadow:0 2px 8px rgba(37,99,235,0.12);">
                <div style="font-size:0.9em; color:#1e40af; font-weight:700; display:flex; align-items:center; gap:8px;">
                    <span style="font-size:1.4em;">🔔</span>
                    <span>Разрешете известия, за да чувате ревизиите дори при заключен екран:</span>
                </div>
                <div style="display:flex; gap:8px; align-items:center;">
                    <button type="button" onclick="requestTerminalPushPermission()" style="background:#2563eb; color:white; border:none; padding:8px 16px; border-radius:8px; font-weight:900; font-size:0.9em; cursor:pointer; box-shadow:0 2px 5px rgba(37,99,235,0.3);">
                        👉 Разреши известията
                    </button>
                </div>
            </div>
        `;
        area.style.display = 'block';
    }
}

let lastTerminalResumeRefreshAt = 0;

function refreshTerminalTasksOnResume() {
    if (document.hidden) return;
    if (typeof isUserCheckedIn === 'undefined' || !isUserCheckedIn) return;
    if (hasActiveTerminalWork()) return;
    if (typeof loadTasks !== 'function') return;

    const now = Date.now();
    if (now - lastTerminalResumeRefreshAt < 2500) return;
    lastTerminalResumeRefreshAt = now;

    loadTasks(true);
}

// При връщане към таба автоматично проверяваме правата за известия и опресняваме задачите
window.addEventListener('focus', () => {
    checkAndPromptNotifications();
    refreshTerminalTasksOnResume();
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        checkAndPromptNotifications();
        refreshTerminalTasksOnResume();
    }
});

async function requestTerminalPushPermission() {
    try {
        if (typeof Notification === 'undefined') {
            Swal.fire('Информация', 'Този браузър не поддържа Push известия.', 'info');
            return;
        }

        // 1. Ако вече са разрешени:
        if (Notification.permission === 'granted') {
            const area = document.getElementById('terminalPushNoticeArea');
            if (area) area.style.display = 'none';
            if (window.OneSignalDeferred) {
                window.OneSignalDeferred.push(async function(OneSignal) {
                    if (currentEmail) await OneSignal.login(currentEmail);
                    if (OneSignal.User && OneSignal.User.PushSubscription) await OneSignal.User.PushSubscription.optIn();
                });
            }
            Swal.fire({
                icon: 'success',
                title: 'Известията вече са разрешени!',
                timer: 1800,
                showConfirmButton: false
            });
            return;
        }

        // 2. ДИРЕКТНО извикване на браузърния диалогов прозорец (User Gesture):
        const perm = await Notification.requestPermission();

        // 3. Синхронизация с OneSignal:
        if (window.OneSignalDeferred) {
            window.OneSignalDeferred.push(async function(OneSignal) {
                try {
                    await OneSignal.Notifications.requestPermission();
                    if (currentEmail) await OneSignal.login(currentEmail);
                    if (OneSignal.User && OneSignal.User.PushSubscription) await OneSignal.User.PushSubscription.optIn();
                } catch(e) {}
            });
        }

        if (perm === 'granted') {
            const area = document.getElementById('terminalPushNoticeArea');
            if (area) area.style.display = 'none';
            Swal.fire({
                icon: 'success',
                title: 'Известията са разрешени!',
                text: 'Вече ще получавате звукови Push съобщения.',
                timer: 2000,
                showConfirmButton: false
            });
        } else if (perm === 'denied') {
            checkAndPromptNotifications();
            Swal.fire({
                icon: 'warning',
                title: 'Известията са отказани',
                html: 'Браузърът блокира известията.<br><br>Моля, натиснете иконата с настройки (плъзгачите <b>⚙️</b>) горе вляво до интернет адреса и позволете <b>„Известия“ (Notifications)</b>.',
                confirmButtonColor: '#2563eb'
            });
        }
    } catch(e) {
        console.warn('Грешка при искане на известия:', e);
    }
}

let terminalStartTime = new Date().getTime();

async function checkSystemCommands() {
    try {
        const { data, error } = await client.from('system_commands').select('*').eq('id', 1).single();
        if (data && data.last_triggered_at) {
            let triggerTime = new Date(data.last_triggered_at).getTime();
            if (triggerTime > terminalStartTime + 5000) { // Add 5s buffer to avoid immediate reload if starting up while sync was hit
                console.log("Remote reload command received!");
                window.location.reload(true);
            }
        }
    } catch (e) {
        console.error("Error checking system commands", e);
    }
}

function checkSystemMessage() {
    const urlParams = new URLSearchParams(window.location.search);
    const sysTitle = urlParams.get('sysTitle');
    const sysMsg = urlParams.get('sysMsg');

    if (sysTitle && sysMsg) {
        Swal.fire({
            title: '📢 ' + window.escapeTermHtml(sysTitle), text: sysMsg, icon: 'info', confirmButtonText: 'ОК, РАЗБРАХ', confirmButtonColor: '#2563eb', allowOutsideClick: false
        }).then(() => {
            window.history.replaceState({}, document.title, window.location.pathname);
            if (currentEmail) {
                client.from('chekiraniya').insert([{ "Имейл": currentEmail, "Действие": "📢 Прочетено", "Време": new Date().toISOString(), "Локация": "Системно", "Бележка": sysTitle }]).then(res => {
                    if(res.error) console.error("Грешка при запис на прочит", res.error);
                });
            }
        });
    }
}

function triggerPushPrompt() {
    if (typeof Notification === 'undefined') { Swal.fire({ icon: 'info', title: 'Неподдържан браузър', text: 'Този браузър не поддържа Push известия (инсталирайте приложението на началния екран на iOS).', confirmButtonColor: '#2563eb' }); return; }
    if (Notification.permission === 'granted') { Swal.fire({ icon: 'info', title: 'Вече сте абонирани!', text: 'Този телефон вече има разрешение да получава известия.', confirmButtonColor: '#2563eb' }); return; }
    if (Notification.permission === 'denied') { Swal.fire({ icon: 'warning', title: 'Известията са блокирани', text: 'Браузърът е блокирал известията. За да ги пуснете, натиснете катинарчето (🔒) или иконата за настройки горе до адреса (is-systems...) и позволете известията ръчно.', confirmButtonColor: '#e74c3c' }); return; }
    OneSignalDeferred.push(async function(OneSignal) { try { Swal.close(); await OneSignal.Notifications.requestPermission(); } catch(e) { console.error("Грешка:", e); } });
}

let _openingDossierFromProfile = false;

function openWorkerDossierFromProfile() {
    const emailInput = document.getElementById('swal-email');
    const enteredEmail = (emailInput && emailInput.value.trim()) || currentEmail || localStorage.getItem('mes_email');
    _openingDossierFromProfile = true;
    Swal.close();
    if (typeof openTerminalDossier === 'function') {
        openTerminalDossier(enteredEmail);
    } else {
        _openingDossierFromProfile = false;
        console.error("openTerminalDossier is not available");
    }
}

async function setupProfile() {
    _openingDossierFromProfile = false;
    const unreadBadgeHtml = (typeof window.latestDossierUnreadCount === 'number' && window.latestDossierUnreadCount > 0)
        ? ' <span style="background:#ef4444; color:#fff; border-radius:9999px; min-width:18px; height:18px; padding:0 5px; display:inline-flex; align-items:center; justify-content:center; font-size:11px; font-weight:900;">' + window.latestDossierUnreadCount + '</span>'
        : '';
    const dossierBtnHtml = (typeof openTerminalDossier === 'function')
        ? '<button type="button" onclick="openWorkerDossierFromProfile()" style="background: #eef2ff; border: 1px solid #c7d2fe; color: #4338ca; padding: 6px 14px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: bold; box-shadow: 0 1px 2px rgba(0,0,0,0.05); display: inline-flex; align-items: center; gap: 5px;">📁 Досие' + unreadBadgeHtml + '</button>'
        : '';
    const { value: profileResult } = await Swal.fire({
        title: 'Профил Работник',
        html:
            '<div style="background: #e0e7ff; padding: 10px; border-radius: 8px; margin-bottom: 15px;"><button type="button" onclick="triggerPushPrompt()" style="background: #4338ca; color: white; border: none; padding: 8px 12px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: bold; width:100%; box-shadow: 0 2px 4px rgba(67,56,202,0.3);">🔔 Поискай известия (Ръчно)</button><p style="font-size: 11px; color: #475569; margin: 5px 0 0 0; text-align: center;">Ако все още не сте се абонирали.</p></div>' +
            '<label style="display:block; text-align:left; font-size:14px; font-weight:bold; margin-bottom:5px; color:#475569;">Име и Фамилия</label><input id="swal-name" class="swal2-input" style="margin-top:0; background:#f1f5f9; color:#94a3b8; cursor:not-allowed;" readonly placeholder="Автоматично попълване" value="' + window.escapeTermHtml(currentOperator || '') + '">' +
            '<label style="display:block; text-align:left; font-size:14px; font-weight:bold; margin-top:15px; margin-bottom:5px; color:#475569;">Личен Имейл</label><input id="swal-email" class="swal2-input" type="email" style="margin-top:0;" value="' + window.escapeTermHtml(currentEmail || '') + '">' +
            '<label style="display:block; text-align:left; font-size:14px; font-weight:bold; margin-top:15px; margin-bottom:5px; color:#475569;">Личен ПИН / Парола</label><input id="swal-pin" class="swal2-input" type="password" autocomplete="current-password" placeholder="Въведете вашия ПИН" style="margin-top:0;">' +
            '<div style="margin-top: 25px; border-top: 1px solid #e2e8f0; padding-top: 15px; display: flex; justify-content: center; gap: 10px;">' +
            '<button type="button" onclick="window.location.href=\'admin.html\'" style="background: transparent; border: 1px solid #cbd5e1; color: #475569; padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: bold; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">🔒 Админ</button>' +
            dossierBtnHtml + '</div>',
        focusConfirm: false,
        allowOutsideClick: !!currentOperator,
        confirmButtonText: 'Запази профила',
        confirmButtonColor: '#2563eb',
        showLoaderOnConfirm: true,
        preConfirm: async () => {
            const enteredEmail = (document.getElementById('swal-email')?.value || '').trim().toLowerCase();
            const enteredPin = (document.getElementById('swal-pin')?.value || '').trim();
            if (!enteredEmail) {
                Swal.showValidationMessage('Моля, въведете вашия имейл адрес.');
                return false;
            }
            if (!enteredPin) {
                Swal.showValidationMessage('Моля, въведете вашия личен ПИН / парола.');
                return false;
            }
            try {
                const { data: authRes, error: authErr } = await client.rpc('verify_worker_pin', {
                    p_email: enteredEmail,
                    p_pin: enteredPin
                });
                if (authErr) {
                    const msg = String(authErr.message || '');
                    if (authErr.code === 'PGRST202' || authErr.code === '42883' || msg.includes('verify_worker_pin')) {
                        Swal.showValidationMessage('⚠️ Първо изпълнете SQL скрипта setup_worker_pin_and_salary_security.sql в Supabase.');
                    } else {
                        Swal.showValidationMessage('Грешка при проверка: ' + msg);
                    }
                    return false;
                }
                if (!authRes || authRes.ok !== true) {
                    Swal.showValidationMessage('❌ ' + ((authRes && authRes.error) || 'Грешен ПИН или непознат имейл.'));
                    return false;
                }
                return {
                    email: String(authRes.email || enteredEmail).trim().toLowerCase(),
                    name: authRes.name || 'Неизвестен'
                };
            } catch (err) {
                Swal.showValidationMessage('Грешка при връзката: ' + (err.message || err));
                return false;
            }
        }
    });
    
    if (profileResult && profileResult.email) {
        const enteredEmail = profileResult.email;
        const prevEmail = String(currentEmail || '').trim().toLowerCase();
        const prevOperator = String(currentOperator || '').trim();
        currentOperator = profileResult.name || "Неизвестен"; currentEmail = enteredEmail;
        localStorage.setItem('mes_operator', currentOperator); localStorage.setItem('mes_email', currentEmail);
        document.getElementById('uiOperatorName').innerText = currentOperator;
        if (typeof initDossierNotifications === 'function') initDossierNotifications();
        OneSignalDeferred.push(async function(OneSignal) { 
            try {
                await OneSignal.login(currentEmail);
                if (OneSignal.User && OneSignal.User.PushSubscription) await OneSignal.User.PushSubscription.optIn();
            } catch(e) {}
        });
        const profileChanged = (prevEmail !== currentEmail || prevOperator !== currentOperator);
        if (_terminalInitialized && profileChanged) {
            activeTaskId = null;
            if (typeof syncWorkerMachineToDb === 'function') syncWorkerMachineToDb();
            if (typeof initSilentLocationPingListener === 'function') initSilentLocationPingListener();
            if (typeof loadHistoryFromDB === 'function') loadHistoryFromDB();
            if (typeof loadTasks === 'function') loadTasks(false, true);
        }
        Swal.fire({icon: 'success', title: 'Профилът е одобрен!', timer: 1500, showConfirmButton: false});
    } else if (_openingDossierFromProfile) {
        _openingDossierFromProfile = false;
        return;
    } else if (!currentOperator) { Swal.fire('Внимание', 'Имейлът е задължителен!', 'error').then(() => location.reload()); }
}

function getDistanceInMeters(lat1, lon1, lat2, lon2) {
    const R = 6371e3; const p1 = lat1 * Math.PI/180; const p2 = lat2 * Math.PI/180;
    const dp = (lat2-lat1) * Math.PI/180; const dl = (lon2-lon1) * Math.PI/180;
    const a = Math.sin(dp/2) * Math.sin(dp/2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl/2) * Math.sin(dl/2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
}

function getUserLocation() {
    return new Promise((resolve) => {
        if (!navigator.geolocation) {
            resolve({ loc: "Не се поддържа", note: "⚠️ GPS НЕ СЕ ПОДДЪРЖА", dist: null, accuracy: null, lat: null, lng: null, hasLocation: false });
            return;
        }

        const handleSuccess = (pos) => {
            try {
                const lat = pos.coords.latitude;
                const lng = pos.coords.longitude;
                const accuracy = Math.round(pos.coords.accuracy || 0);
                const dist = getDistanceInMeters(lat, lng, WORKSHOP_LAT, WORKSHOP_LNG);

                // Толеранс от точността на сигнала: ако точността е ±25м, а отчетеното разстояние е 215м,
                // реалната позиция на устройството попада в границите на 200-метровата зона.
                const tolerance = accuracy > 0 ? Math.min(accuracy, 60) : 0;
                const effectiveDist = Math.max(0, dist - tolerance);

                let note = "";
                if (effectiveDist > WORKSHOP_RADIUS) {
                    note = `⚠️ ИЗВЪН ОБЕКТА (${dist}м)`;
                } else if (dist > WORKSHOP_RADIUS && effectiveDist <= WORKSHOP_RADIUS) {
                    note = `В обекта (~${dist}м, точност ±${accuracy}м)`;
                }

                resolve({
                    loc: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
                    note: note,
                    dist: dist,
                    accuracy: accuracy,
                    lat: lat,
                    lng: lng,
                    hasLocation: true
                });
            } catch (calcErr) {
                resolve({ loc: "Грешка GPS", note: "⚠️ ГРЕШКА ЛОКАЦИЯ", dist: null, accuracy: null, lat: null, lng: null, hasLocation: false });
            }
        };

        // 1. Опит за високоточна сателитна локация (до 10 сек, позволява кеширана позиция от последните 15 сек)
        navigator.geolocation.getCurrentPosition(
            handleSuccess,
            (errHigh) => {
                // Ако потребителят изрично е забранил достъп до GPS от браузъра (код 1 = PERMISSION_DENIED)
                if (errHigh && errHigh.code === 1) {
                    resolve({ loc: "GPS Отказан", note: "⚠️ ЛИПСВА РАЗРЕШЕНИЕ ЗА GPS", dist: null, accuracy: null, lat: null, lng: null, hasLocation: false });
                    return;
                }

                // 2. Резервен опит: Ако сателитите нямат директна видимост през покрива на халето (код 2 или 3),
                // взимаме клетъчна/Wi-Fi мрежова локация без highAccuracy, за да не се провали чекирането
                navigator.geolocation.getCurrentPosition(
                    handleSuccess,
                    (errLow) => {
                        let note = "⚠️ ЛИПСВА ЛОКАЦИЯ";
                        let locText = "GPS Отказан";
                        if (errLow && errLow.code === 1) {
                            note = "⚠️ ЛИПСВА РАЗРЕШЕНИЕ ЗА GPS";
                            locText = "GPS Отказан";
                        } else if (errLow && errLow.code === 2) {
                            note = "⚠️ СЛАБ GPS ОБХВАТ";
                            locText = "Няма обхват";
                        } else if (errLow && errLow.code === 3) {
                            note = "⚠️ ВРЕМЕТО ЗА GPS ИЗТЕЧЕ";
                            locText = "Таймаут GPS";
                        }
                        resolve({ loc: locText, note: note, dist: null, accuracy: null, lat: null, lng: null, hasLocation: false });
                    },
                    {
                        enableHighAccuracy: false,
                        timeout: 7000,
                        maximumAge: 60000
                    }
                );
            },
            {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 15000
            }
        );
    });
}

/**
 * Диалог при липсваща / изключена локация при чекиране:
 * Предлага на работника инструкции как да включи GPS-а с бутон за повторен опит,
 * или алтернативно да продължи без локация след изрично потвърждение, че чекирането ще се счита за НЕПРАВИЛНО.
 */
async function promptLocationResolution(geoInfo, getLocationFn) {
    let currentGeo = geoInfo;

    while (!currentGeo.hasLocation) {
        const result = await Swal.fire({
            icon: 'warning',
            title: '📍 Локацията ви не е включена!',
            html: `
                <div style="text-align: left; font-size: 0.9em; color: #334155; line-height: 1.5;">
                    <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 10px; margin-bottom: 12px; color: #991b1b;">
                        ⚠️ Системата <b>не успя да засече вашето местоположение</b> (${currentGeo.note || 'Изключен GPS'}). За да се отчетете валидно, трябва да сте в цеха с включен GPS.
                    </div>
                    <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; margin-bottom: 12px;">
                        <b>📱 Как да я включите:</b>
                        <ul style="margin: 6px 0 0 18px; padding: 0;">
                            <li>Издърпайте менюто на телефона отгоре надолу и включете <b>„Местоположение / GPS“</b>.</li>
                            <li>Ако браузърът ви попита, изберете <b>„Разреши / Allow“</b>.</li>
                            <li>(Натиснете катинарчето <b>🔒</b> до адреса на сайта горе, ако сте го блокирали).</li>
                        </ul>
                    </div>
                    <div style="font-size: 0.84em; color: #64748b;">
                        След като включите GPS-а, натиснете зеления бутон <b>„Опитай пак“</b>.
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '🔄 Включих я, опитай пак',
            cancelButtonText: '⚠️ Продължи без локация',
            confirmButtonColor: '#16a34a',
            cancelButtonColor: '#ea580c',
            allowOutsideClick: false,
            allowEscapeKey: false
        });

        if (result.isConfirmed) {
            Swal.fire({
                title: 'Проверка на локация...',
                html: 'Моля, изчакайте засичане на GPS сигнал...',
                allowOutsideClick: false,
                didOpen: () => Swal.showLoading()
            });
            currentGeo = await getLocationFn();
        } else if (result.dismiss === Swal.DismissReason.cancel) {
            const confirmResult = await Swal.fire({
                icon: 'question',
                title: 'Сигурни ли сте?',
                html: `
                    <div style="text-align: left; font-size: 0.92em; color: #334155; line-height: 1.5;">
                        Чекирането ще бъде записано като:<br>
                        <b style="color: #dc2626;">⚠️ НЕПРАВИЛНО ЧЕКИРАНЕ (ИЗКЛЮЧЕНА ЛОКАЦИЯ)</b>.<br><br>
                        Това ще бъде видимо за ръководството в месечния отчет и досието.<br><br>
                        Желаете ли да продължите въпреки това?
                    </div>
                `,
                showCancelButton: true,
                confirmButtonText: 'Да, продължи без локация',
                cancelButtonText: 'Отказ, ще включа GPS',
                confirmButtonColor: '#dc2626',
                cancelButtonColor: '#64748b',
                allowOutsideClick: false
            });

            if (confirmResult.isConfirmed) {
                return {
                    loc: "Без GPS",
                    note: "⚠️ НЕПРАВИЛНО ЧЕКИРАНЕ (ИЗКЛЮЧЕНА ЛОКАЦИЯ)",
                    dist: null,
                    accuracy: null,
                    lat: null,
                    lng: null,
                    hasLocation: false,
                    forcedWithoutLocation: true
                };
            }
        } else {
            return null;
        }
    }

    return currentGeo;
}

function resetTerminalStateOnClockOut() {
    try { localStorage.removeItem('mes_last_task_idle_start'); } catch(e){}
    try { sessionStorage.removeItem('mes_ack_reqs'); } catch(e){}
    try { sessionStorage.removeItem('mes_claimed_card_by_op'); } catch(e){}
    window._claimedCardIdByOp = {};
    window._draftQtyValues = {};
    window._draftReconcileValues = {};
    window.pendingIdleTaskReminder = null;
    window._hasCompletedInitialTerminalLoad = false;
    window._termLiveDigitalCardHtml = '';
    if (typeof window.resetUnblockTrackerForScope === 'function') {
        try { window.resetUnblockTrackerForScope(); } catch(e){}
    }
    activeTaskId = null;
    if (Array.isArray(globalTasks)) {
        globalTasks.forEach(t => { t.isTaken = false; });
    }
    isUserCheckedIn = false;
    currentTaskFilter = 'ready';
    const readyFilterBtn = document.getElementById('filter_ready');
    if (readyFilterBtn) {
        document.querySelectorAll('.t-filter-btn').forEach(btn => btn.classList.remove('active'));
        readyFilterBtn.classList.add('active');
    } else if (typeof switchPackingTab === 'function') {
        switchPackingTab('tasks');
    }
}

async function processCheckIn(actionType) {
    if (_isCheckingIn) return;
    if (!currentEmail) { Swal.fire('Внимание', 'Моля, въведете вашия имейл в настройките на профила (⚙️).', 'warning'); return; }
    _isCheckingIn = true;
    try {
        Swal.fire({ title: 'Обработване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        const { data: lastRecord, error: fetchErr } = await client.from('chekiraniya')
            .select('Действие, Време')
            .ilike('Имейл', escapeTermIlike(currentEmail))
            .in('Действие', ['Влизане', 'Излизане', 'Авто излизане'])
            .order('Време', { ascending: false }).limit(1);
        if (fetchErr) throw fetchErr;
        
        if (lastRecord && lastRecord.length > 0) {
            const lastAction = lastRecord[0]['Действие']; const lastTime = window.parseSafeUtcDate(lastRecord[0]['Време']); const now = new Date();
            
            if (lastAction === 'Влизане' && lastTime.toDateString() !== now.toDateString()) {
                let autoOutTime = new Date(lastTime);
                autoOutTime.setHours(17, 0, 0, 0);
                if (autoOutTime <= lastTime) {
                    autoOutTime = new Date(lastTime.getTime() + 60000);
                    if (autoOutTime.toDateString() !== lastTime.toDateString()) {
                        const endOfDay = new Date(lastTime);
                        endOfDay.setHours(23, 59, 59, 999);
                        autoOutTime = endOfDay > lastTime ? endOfDay : new Date(lastTime.getTime() + 1000);
                    }
                }
                const { error: autoOutErr } = await client.from('chekiraniya').insert([{ "Имейл": currentEmail, "Действие": 'Авто излизане', "Време": autoOutTime.toISOString(), "Локация": "Системно", "Бележка": "Авто корекция" }]);
                if (autoOutErr) throw autoOutErr;
                if (currentOperator) {
                    await client.from('otcheti').delete().eq('Оператор', currentOperator).eq('Статус', 'Започната');
                }
                if (actionType === 'Излизане') {
                    resetTerminalStateOnClockOut();
                    await Swal.fire('Информация', 'Предишната ви смяна беше приключена автоматично. Нямате регистрирано влизане за днес.', 'info');
                    if (typeof loadTasks === 'function') loadTasks(false);
                    return;
                }
            } else {
                if (actionType === 'Влизане' && lastAction === 'Влизане') { Swal.fire('Внимание!', 'Вече сте чекирани за Влизане днес.', 'info'); return; }
                if (actionType === 'Излизане' && (lastAction === 'Излизане' || lastAction === 'Авто излизане')) { Swal.fire('Внимание!', 'Вече сте се изписали.', 'info'); return; }
            }
        } else if (actionType === 'Излизане') {
            Swal.fire('Внимание!', 'Нямате регистрирано влизане.', 'info');
            return;
        }
        
        let initialGeo = await getUserLocation();
        let geoInfo = initialGeo;
        if (!geoInfo.hasLocation) {
            geoInfo = await promptLocationResolution(initialGeo, getUserLocation);
            if (!geoInfo) return; // Потребителят е отказал
        }

        Swal.fire({ title: 'Записване на часа...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        const { error: insertErr } = await client.from('chekiraniya').insert([{ 
            "Имейл": currentEmail, 
            "Действие": actionType, 
            "Време": new Date().toISOString(), 
            "Локация": geoInfo.loc, 
            "Бележка": geoInfo.note 
        }]);
        if (insertErr) throw insertErr;
        
        if (actionType === 'Излизане') {
            resetTerminalStateOnClockOut();
            if (currentOperator) {
                await client.from('otcheti').delete().eq('Оператор', currentOperator).eq('Статус', 'Започната');
            }
        }
        
        if (actionType === 'Влизане') {
            try { localStorage.removeItem('mes_last_task_idle_start'); } catch(e){}
            let now = new Date();
            if ((now.getHours() > 8 || (now.getHours() === 8 && now.getMinutes() > 0)) && 'speechSynthesis' in window) {
                window.speechSynthesis.cancel(); let msg = new SpeechSynthesisUtterance("Регистрирано е закъснение."); msg.lang = 'bg-BG'; msg.rate = 1.0; msg.pitch = 1.1; window.speechSynthesis.speak(msg);
            }
        }
        Swal.fire({ 
            icon: geoInfo.forcedWithoutLocation ? 'warning' : (actionType === 'Влизане' ? 'success' : 'info'), 
            title: geoInfo.forcedWithoutLocation ? 'Отчетено без локация!' : 'Успешно!', 
            text: `${actionType} е регистрирано.${geoInfo.forcedWithoutLocation ? ' (Записано като НЕПРАВИЛНО ЧЕКИРАНЕ)' : ''}`, 
            timer: geoInfo.forcedWithoutLocation ? 3000 : 2000, 
            showConfirmButton: false 
        }).then(() => { 
            loadTasks(false); 
        });
    } catch (err) { 
        console.error("Check-in error:", err); 
        Swal.fire('❌ Грешка при връзката', (err && err.message) ? err.message : 'Моля, проверете интернета си.', 'error'); 
    } finally {
        _isCheckingIn = false;
    }
}

async function fetchMessages() {
    if (!currentEmail) return;
    var list = document.getElementById('messagesList');
    list.innerHTML = '<li class="history-item" style="text-align:center;">Зареждане... 🔄</li>';
    try {
        const emailVariants = Array.from(new Set(['ALL', currentEmail, currentEmail.trim().toLowerCase()]));
        const { data, error } = await client.from('chekiraniya')
            .select('Време, Бележка')
            .eq('Действие', 'Съобщение')
            .in('Локация', emailVariants)
            .order('Време', { ascending: false })
            .limit(20);
        
        if (error) throw error;
        if (!data || data.length === 0) {
            list.innerHTML = '<li class="history-item" style="color:#94a3b8; text-align:center;">Няма скорошни съобщения</li>';
            return;
        }
        
        var html = '';
        data.forEach(msg => {
            let dateStr = window.parseSafeUtcDate(msg['Време']).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
            let parts = String(msg['Бележка'] || '').split('|||');
            let title = window.escapeTermHtml(parts[0] || 'Съобщение');
            let body = window.escapeTermHtml(parts[1] || '');
            html += `<li class="history-item" style="background: #f8fafc; padding: 10px; margin-bottom: 8px; border-radius: 8px; border-left: 4px solid #3b82f6;">
                <span style="font-size:10px; color:#64748b; margin-bottom:4px; display:block;">${window.escapeTermHtml(dateStr)}</span>
                <strong style="color:#1e293b; font-size:13px; margin-bottom:2px; display:block;">${title}</strong>
                <span style="color:#475569; font-size:12px; display:block;">${body}</span>
            </li>`;
        });
        list.innerHTML = html;
    } catch (e) {
        list.innerHTML = '<li class="history-item" style="color:red; text-align:center;">Грешка при зареждане</li>';
    }
}

// ==============================================================================
// ДИСКРЕТНА / ВНЕЗАПНА ПРОВЕРКА НА ЛОКАЦИЯ ОТ АДМИНИСТРАЦИЯТА (НАПЪЛНО СКРИТА)
// ==============================================================================
let silentLocationChannel = null;
let isProcessingSilentPing = false;
let silentPingInterval = null;
let silentPingListenersBound = false;

function initSilentLocationPingListener() {
    if (!currentEmail) currentEmail = localStorage.getItem('mes_email');
    if (!currentEmail) return;

    // 1. Проверка веднага при зареждане или събуждане на екрана
    checkPendingSilentPings();

    // 2. Периодична фонова проверка на всеки 30 секунди
    if (silentPingInterval) clearInterval(silentPingInterval);
    silentPingInterval = setInterval(checkPendingSilentPings, 30000);

    // 3. При отключване на телефона или връщане към таба (focus / visibilitychange)
    if (!silentPingListenersBound) {
        silentPingListenersBound = true;
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) checkPendingSilentPings();
        });
        window.addEventListener('focus', () => {
            checkPendingSilentPings();
        });
    }

    // 4. Supabase Realtime абонамент за мигновена реакция
    try {
        const normPingEmail = String(currentEmail || '').trim().toLowerCase();
        if (silentLocationChannel) client.removeChannel(silentLocationChannel);
        silentLocationChannel = client.channel('silent-loc-ping-' + normPingEmail)
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'location_ping_requests',
                filter: `worker_email=eq.${normPingEmail}`
            }, (payload) => {
                if (payload.new && payload.new.status === 'PENDING') {
                    respondToSilentPing(payload.new);
                }
            })
            .subscribe();
    } catch (e) {
        console.warn('Realtime silent ping error:', e);
    }
}

async function checkPendingSilentPings() {
    const email = currentEmail || localStorage.getItem('mes_email');
    if (!email || isProcessingSilentPing) return;
    try {
        // Проверяваме за чакащи заявки от последните 30 минути
        const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
        const { data, error } = await client
            .from('location_ping_requests')
            .select('*')
            .ilike('worker_email', escapeTermIlike(email))
            .eq('status', 'PENDING')
            .gte('created_at', thirtyMinsAgo)
            .order('created_at', { ascending: false })
            .limit(1);

        if (error) {
            if (error.code === '42P01') return; // Таблицата още не е създадена в DB
            return;
        }

        if (data && data.length > 0) {
            await respondToSilentPing(data[0]);
        }
    } catch (err) {
        // Напълно тихо без грешки на екрана
    }
}

async function respondToSilentPing(pingRequest) {
    if (!pingRequest || !pingRequest.id || isProcessingSilentPing) return;
    isProcessingSilentPing = true;
    try {
        const workerEmail = currentEmail || localStorage.getItem('mes_email') || pingRequest.worker_email;
        if (!workerEmail) return;

        // Извличаме сателитните координати напълно скрито - без звук, без модали, без съобщения
        const geoInfo = await getUserLocation();

        const noteText = geoInfo.note || (geoInfo.dist !== null 
            ? (geoInfo.dist <= WORKSHOP_RADIUS ? `В обекта (~${geoInfo.dist}м)` : `⚠️ ИЗВЪН ОБЕКТА (${geoInfo.dist}м)`) 
            : 'В обекта');

        // 1. Записваме официален ред в таблица chekiraniya
        const { error: insErr } = await client.from('chekiraniya').insert([{
            "Имейл": workerEmail,
            "Действие": "Проверка локация",
            "Време": new Date().toISOString(),
            "Локация": geoInfo.loc,
            "Бележка": noteText
        }]);
        if (insErr) console.warn("chekiraniya insert error:", insErr);

        // 2. Отбелязваме заявката като изпълнена с точните данни за админа
        await client.from('location_ping_requests').update({
            status: 'SUCCESS',
            result_lat: (geoInfo.lat !== null && geoInfo.lat !== undefined) ? geoInfo.lat : null,
            result_lng: (geoInfo.lng !== null && geoInfo.lng !== undefined) ? geoInfo.lng : null,
            result_distance: (geoInfo.dist !== null && geoInfo.dist !== undefined) ? geoInfo.dist : null,
            result_note: noteText,
            responded_at: new Date().toISOString()
        }).eq('id', pingRequest.id);

    } catch (err) {
        console.warn('Silent ping execution error:', err);
    } finally {
        isProcessingSilentPing = false;
    }
}

window.onload = initTerminal;
