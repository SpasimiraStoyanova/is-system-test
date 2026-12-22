// ==============================================================================
// terminal-unblock-alerts.js - Blocked-to-ready alerts & realtime watcher
// Extracted verbatim from terminal/terminal-tasks.js (Architecture Stage 6)
// ==============================================================================

// ============================================================================
// АВТОМАТИЧНО ИЗВЕСТИЕ ПРИ ОТПУШВАНЕ НА БЛОКИРАНА ЗАДАЧА (ДОРИ БЕЗ ЗАЯВКА)
// ============================================================================
const UNBLOCK_SEEN_STORAGE_PREFIX = 'mes_seen_blocked_v1_';
const UNBLOCK_ALERTS_STORAGE_PREFIX = 'mes_unblocked_alerts_v1_';
const UNBLOCK_SEEN_MAX_AGE_MS = 16 * 60 * 60 * 1000;

function escapeUnblockHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getUnblockScopeKey(machineOverride) {
    const emailPart = normalizeStr(typeof currentEmail !== 'undefined' && currentEmail ? currentEmail : 'anon');
    const machRaw = machineOverride !== undefined
        ? machineOverride
        : (typeof currentMachine !== 'undefined' && currentMachine ? currentMachine : 'ВСИЧКИ');
    const machPart = normalizeStr(machRaw || 'всички') || 'всички';
    return emailPart + '___' + machPart;
}

function getUnblockTrackKey(t) {
    if (!t) return '';
    if (t.isProba) {
        return 'proba___' + String(t.probaId || '') + '___' + normalizeStr(t.name) + '___' + (parseInt(t.opNum, 10) || 0) + '___' + normalizeStr(t.op);
    }
    const kind = t.isGreenCard ? 'buffer' : 'plan';
    return kind + '___' + normalizeStr(t.name) + '___' + (parseInt(t.opNum, 10) || 0) + '___' + normalizeStr(t.op) + '___' + normalizeStr(t.machine);
}

function isTaskEffectivelyBlockedForAlert(t) {
    return Boolean(t && (t.isBlocked || (t.hasLimit && Number(t.maxAllowed) <= 0)));
}

function readSessionJson(storageKey, fallbackVal) {
    try {
        const raw = sessionStorage.getItem(storageKey);
        return raw ? JSON.parse(raw) : fallbackVal;
    } catch (e) {
        return fallbackVal;
    }
}

function writeSessionJson(storageKey, val) {
    try {
        sessionStorage.setItem(storageKey, JSON.stringify(val));
    } catch (e) {}
}

function resetUnblockTrackerForScope(targetMachine) {
    const scope = getUnblockScopeKey(targetMachine);
    try {
        sessionStorage.removeItem(UNBLOCK_SEEN_STORAGE_PREFIX + scope);
        sessionStorage.removeItem(UNBLOCK_ALERTS_STORAGE_PREFIX + scope);
    } catch (e) {}
    const banner = document.getElementById('terminalUnblockedAlertArea');
    if (banner) {
        banner.style.display = 'none';
        banner.innerHTML = '';
    }
}

function playUnblockedChime() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5 (позитивен сигнал за свободна задача)
        notes.forEach((freq, idx) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, now + idx * 0.14);
            gain.gain.setValueAtTime(0.001, now + idx * 0.14);
            gain.gain.linearRampToValueAtTime(0.18, now + idx * 0.14 + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.24);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + idx * 0.14);
            osc.stop(now + idx * 0.14 + 0.26);
        });
    } catch (e) {}
}

function sendUnblockedBrowserNotification(newlyUnblocked) {
    try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([120, 70, 140]);
        }
        if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
        const first = newlyUnblocked[0];
        const count = newlyUnblocked.length;
        const title = count === 1
            ? `🔓 Свободна задача: ${first.name}`
            : `🔓 ${count} блокирани задачи вече са свободни!`;
        const availText = first.hasLimit ? `${first.availQty} бр. налични` : 'готова за поемане';
        const body = count === 1
            ? `Оп. ${first.opNum} (${first.op})${first.machine ? ' • ' + first.machine : ''} — ${availText}. Можете да поемете задачата.`
            : `${first.name} (Оп. ${first.opNum}) и още ${count - 1} задача/и са готови в таб „🟢 Мога“.`;
        new Notification(title, {
            body: body,
            tag: 'mes-task-unblocked',
            renotify: true
        });
    } catch (e) {}
}

function renderUnblockedTasksBanner(alertsList) {
    const banner = document.getElementById('terminalUnblockedAlertArea');
    if (!banner) return;
    if (!Array.isArray(alertsList) || alertsList.length === 0) {
        banner.style.display = 'none';
        banner.innerHTML = '';
        return;
    }

    const itemsHtml = alertsList.map(item => {
        const partLabel = escapeUnblockHtml(item.name || '');
        const internalLabel = item.internalName ? ` <span style="color:#475569; font-weight:600;">(${escapeUnblockHtml(item.internalName)})</span>` : '';
        const opLabel = `Оп. ${escapeUnblockHtml(item.opNum)} — ${escapeUnblockHtml(item.op)}`;
        const machLabel = item.machine ? ` • Машина: <b>${escapeUnblockHtml(item.machine)}</b>` : '';
        const availBadge = item.hasLimit
            ? `<span style="background:#16a34a; color:#ffffff; padding:2px 8px; border-radius:999px; font-size:0.82em; font-weight:800; margin-left:6px;">📦 Налични: ${escapeUnblockHtml(item.availQty)} бр.</span>`
            : `<span style="background:#059669; color:#ffffff; padding:2px 8px; border-radius:999px; font-size:0.82em; font-weight:800; margin-left:6px;">✅ Свободна</span>`;

        return `
            <div style="padding:8px 10px; background:rgba(255,255,255,0.85); border:1px solid #86efac; border-radius:10px; margin-bottom:6px;">
                <div style="font-size:0.96em; color:#064e3b;">
                    <b>${partLabel}</b>${internalLabel} ${availBadge}
                </div>
                <div style="font-size:0.84em; color:#1e293b; margin-top:2px;">
                    ${opLabel}${machLabel}
                </div>
            </div>
        `;
    }).join('');

    const firstIdAttr = escapeUnblockHtml(alertsList[0].id || '');
    const badgeText = alertsList.length === 1 ? '1 задача готова' : `${alertsList.length} задачи готови`;

    banner.innerHTML = `
        <div class="terminal-andon-alert" style="border: 2px solid #10b981; border-left: 6px solid #059669; background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); box-shadow: 0 8px 20px rgba(16, 185, 129, 0.22);">
            <div class="andon-header">
                <div class="andon-title" style="color: #065f46;">
                    <span>🔓</span>
                    <span>БЛОКИРАНА ЗАДАЧА ВЕЧЕ Е СВОБОДНА!</span>
                </div>
                <span class="andon-badge" style="background: #059669; color: #ffffff;">${badgeText}</span>
            </div>
            <div class="andon-body" style="color: #064e3b;">
                <div style="margin-bottom: 8px; font-size: 0.92em;">
                    Отчетени са бройки или има нова наличност — вече можете да поемете:
                </div>
                ${itemsHtml}
            </div>
            <div class="andon-actions" style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                <button type="button" class="andon-ack-btn" data-task-id="${firstIdAttr}" onclick="openUnblockedTaskInReady(this.dataset.taskId)" style="background: #16a34a; color: #ffffff; font-weight: 900; box-shadow: 0 4px 12px rgba(22, 163, 74, 0.3);">
                    🟢 Покажи в МОГА
                </button>
                <button type="button" class="andon-ack-btn" onclick="dismissUnblockedAlerts()" style="background: #475569; color: #ffffff; font-size: 0.88em;">
                    👌 Разбрах
                </button>
            </div>
        </div>
    `;
    banner.style.display = 'block';
}

function dismissUnblockedAlerts() {
    const scope = getUnblockScopeKey();
    try {
        sessionStorage.removeItem(UNBLOCK_ALERTS_STORAGE_PREFIX + scope);
    } catch (e) {}
    renderUnblockedTasksBanner([]);
}

function highlightAndScrollToTaskCard(cardTaskId, outlineColor = '#10b981', glowColor = 'rgba(16, 185, 129, 0.28)') {
    if (!cardTaskId) return;
    setTimeout(() => {
        const el = document.getElementById('card_' + cardTaskId);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            const prevOutline = el.style.outline;
            const prevShadow = el.style.boxShadow;
            el.style.outline = `4px solid ${outlineColor}`;
            el.style.boxShadow = `0 0 0 6px ${glowColor}`;
            setTimeout(() => {
                el.style.outline = prevOutline;
                el.style.boxShadow = prevShadow;
            }, 2600);
        }
    }, 80);
}

window.openAndonTaskInTerminal = function(targetPart, targetOpNum, targetOpName) {
    const tasks = (typeof globalTasks !== 'undefined' && Array.isArray(globalTasks)) ? globalTasks : [];
    const partNorm = normalizeStr(targetPart);
    const opNorm = normalizeStr(targetOpName);
    const opNumClean = String(targetOpNum || '').trim();

    let candidates = tasks.filter(t => {
        if (!t || !partNorm) return false;
        return normalizeStr(t.name) === partNorm || normalizeStr(t.internalName) === partNorm;
    });
    if (candidates.length === 0 && partNorm) {
        candidates = tasks.filter(t => {
            if (!t) return false;
            const tName = normalizeStr(t.name);
            const tInt = normalizeStr(t.internalName);
            return (tName && (tName.includes(partNorm) || partNorm.includes(tName))) ||
                   (tInt && (tInt.includes(partNorm) || partNorm.includes(tInt)));
        });
    }

    if (candidates.length === 0) {
        const reconcileList = (typeof window.globalEmergencyReconcileTasks !== 'undefined' && Array.isArray(window.globalEmergencyReconcileTasks))
            ? window.globalEmergencyReconcileTasks
            : [];
        const recMatches = reconcileList.filter(rt => {
            if (!rt || !partNorm) return false;
            const nMatch = normalizeStr(rt.name) === partNorm || normalizeStr(rt.name).includes(partNorm) || partNorm.includes(normalizeStr(rt.name));
            if (!nMatch) return false;
            const rtOpNum = String(rt.opNum || '').trim();
            const rtOpNorm = normalizeStr(rt.op);
            return (!opNumClean && !opNorm) || (opNumClean && rtOpNum === opNumClean) || (opNorm && rtOpNorm === opNorm);
        });
        const pickedRec = recMatches[0] || reconcileList.find(rt => rt && partNorm && (normalizeStr(rt.name) === partNorm || normalizeStr(rt.name).includes(partNorm)));
        if (pickedRec) {
            if (typeof currentTaskFilter !== 'undefined' && currentTaskFilter === 'taken' && typeof setTaskFilter === 'function') {
                setTaskFilter('ready');
            }
            highlightAndScrollToTaskCard(pickedRec.id, '#ea580c', 'rgba(234, 88, 12, 0.35)');
            return;
        }
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                icon: 'info',
                title: 'Задачата не е открита тук',
                text: `Няма активна задача за „${targetPart || ''}“ на текущото работно място (може би вече е отчетена или не е в текущия план).`,
                timer: 3200,
                showConfirmButton: false
            });
        }
        return;
    }

    function scoreCandidate(t) {
        const tOpNorm = normalizeStr(t.op);
        const tOpNum = String(t.opNum || '').trim();
        let opScore = 2;
        if ((opNumClean && tOpNum === opNumClean) || (opNorm && tOpNorm === opNorm)) opScore = 0;
        else if (opNorm && tOpNorm && (tOpNorm.includes(opNorm) || opNorm.includes(tOpNorm))) opScore = 1;
        const blockScore = t.isBlocked ? 10 : 0;
        const typeScore = t.isTaken ? 0 : (!t.isGreenCard ? 1 : 2);
        return opScore * 100 + blockScore + typeScore;
    }

    candidates.sort((a, b) => scoreCandidate(a) - scoreCandidate(b));
    const bestTask = candidates[0];
    const targetFilter = bestTask.isBlocked ? 'all' : 'ready';
    if (typeof setTaskFilter === 'function') {
        setTaskFilter(targetFilter);
    }
    highlightAndScrollToTaskCard(
        bestTask.id,
        bestTask.isBlocked ? '#ea580c' : '#2563eb',
        bestTask.isBlocked ? 'rgba(234, 88, 12, 0.30)' : 'rgba(37, 99, 235, 0.30)'
    );
};

function openUnblockedTaskInReady(cardTaskId) {
    if (typeof setTaskFilter === 'function') {
        setTaskFilter('ready');
    }
    dismissUnblockedAlerts();
    highlightAndScrollToTaskCard(cardTaskId, '#10b981', 'rgba(16, 185, 129, 0.28)');
}

function trackBlockedToReadyTransitions(tasks) {
    try {
        if (typeof isUserCheckedIn === 'undefined' || !isUserCheckedIn) return;
        if (!Array.isArray(tasks)) return;

        const now = Date.now();
        const scope = getUnblockScopeKey();
        const seenKey = UNBLOCK_SEEN_STORAGE_PREFIX + scope;
        const alertsKey = UNBLOCK_ALERTS_STORAGE_PREFIX + scope;

        const rawSeen = readSessionJson(seenKey, {});
        const seenBlocked = {};
        Object.keys(rawSeen || {}).forEach(k => {
            if (rawSeen[k] && (!rawSeen[k].ts || (now - rawSeen[k].ts) < UNBLOCK_SEEN_MAX_AGE_MS)) {
                seenBlocked[k] = rawSeen[k];
            }
        });

        let alertsList = readSessionJson(alertsKey, []);
        if (!Array.isArray(alertsList)) alertsList = [];
        const alertsMap = {};
        alertsList.forEach(a => {
            if (a && a.key) alertsMap[a.key] = a;
        });

        const currentKeys = new Set();
        const takenOrBlockedKeys = new Set();
        const newlyUnblocked = [];

        tasks.forEach(t => {
            const key = getUnblockTrackKey(t);
            if (!key) return;
            currentKeys.add(key);

            const isBlocked = isTaskEffectivelyBlockedForAlert(t);
            if (isBlocked) {
                takenOrBlockedKeys.add(key);
                seenBlocked[key] = {
                    name: t.name || '',
                    opNum: t.opNum || 0,
                    ts: now
                };
            } else {
                if (t.isTaken) {
                    takenOrBlockedKeys.add(key);
                } else if (seenBlocked[key]) {
                    const alertObj = {
                        key: key,
                        id: t.id || '',
                        name: t.name || '',
                        internalName: t.internalName || '',
                        op: t.op || '',
                        opNum: t.opNum || 0,
                        machine: t.machine || '',
                        planName: t.plan_name || '',
                        availQty: t.hasLimit ? Number(t.maxAllowed || 0) : Number(t.totalNeed || 0),
                        hasLimit: Boolean(t.hasLimit),
                        detectedAt: now
                    };
                    newlyUnblocked.push(alertObj);
                    alertsMap[key] = alertObj;
                }
                delete seenBlocked[key];
            }
        });

        // Премахваме вече изчезнали от списъка задачи, за да не остават остарели записи
        Object.keys(seenBlocked).forEach(k => {
            if (!currentKeys.has(k)) delete seenBlocked[k];
        });
        alertsList = Object.values(alertsMap).filter(a => currentKeys.has(a.key) && !takenOrBlockedKeys.has(a.key));

        writeSessionJson(seenKey, seenBlocked);
        writeSessionJson(alertsKey, alertsList);

        if (newlyUnblocked.length > 0) {
            playUnblockedChime();
            sendUnblockedBrowserNotification(newlyUnblocked);
        }
        renderUnblockedTasksBanner(alertsList);
    } catch (err) {
        console.error('trackBlockedToReadyTransitions error:', err);
    }
}

function triggerDebouncedRealtimeTaskRefresh() {
    if (typeof isUserCheckedIn === 'undefined' || !isUserCheckedIn) return;
    if (typeof hasActiveTerminalWork === 'function' ? hasActiveTerminalWork() : (typeof activeTaskId !== 'undefined' && activeTaskId)) return;
    if (window._unblockRealtimeRefreshTimer) {
        clearTimeout(window._unblockRealtimeRefreshTimer);
    }
    window._unblockRealtimeRefreshTimer = setTimeout(() => {
        const busy = typeof hasActiveTerminalWork === 'function' ? hasActiveTerminalWork() : Boolean(activeTaskId);
        if (typeof isUserCheckedIn !== 'undefined' && isUserCheckedIn && !busy && typeof loadTasks === 'function') {
            loadTasks(true);
        }
    }, 1800);
}

function initUnblockedRealtimeWatcher() {
    if (window._unblockRealtimeChannelInit) return;
    if (typeof client === 'undefined' || typeof client.channel !== 'function') return;
    window._unblockRealtimeChannelInit = true;
    try {
        window._unblockRealtimeChannel = client
            .channel('terminal-unblock-watch')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'otcheti' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'otcheti' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'inventory' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'inventory' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'sklad' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sklad' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'probi' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'probi_inventory' }, triggerDebouncedRealtimeTaskRefresh)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'probi_inventory' }, triggerDebouncedRealtimeTaskRefresh)
            .subscribe();
    } catch (err) {
        console.warn('initUnblockedRealtimeWatcher fallback to 30s polling:', err);
    }
}
