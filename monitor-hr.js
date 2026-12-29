const SUPABASE_URL = 'https://zdythzcgcjxwbxufunuh.supabase.co';
const SUPABASE_KEY = 'sb_publishable_aC5qieViR7f1WvtFQQhoBg_Uk7BHN0I';
const client = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

window.onload = async function() {
    const datePicker = document.getElementById('date-picker');
    if (datePicker) {
        datePicker.value = getTodayString();
        datePicker.addEventListener('change', loadData);
    }
    await loadData();
    setInterval(loadData, 15000); 
};

function isSystemReportRow(row) {
    if (!row) return true;
    const op = String(row['Оператор'] || '').trim().toUpperCase();
    const planId = String(row['ID План'] || '').trim().toUpperCase();
    if (planId.startsWith('PROBA_')) return true;
    return op === 'СИСТЕМА' || op.startsWith('СИСТЕМА ') || op.startsWith('СИСТЕМА(') || op.includes('💉 СИСТЕМА') || op.includes('СИСТЕМА (');
}

function getTodayString() {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function calculateMergedDurationMs(intervals, minBound, maxBound) {
    if (!Array.isArray(intervals) || intervals.length === 0 || maxBound <= minBound) return 0;
    const clamped = [];
    for (const iv of intervals) {
        const s = Math.max(iv.start, minBound);
        const e = Math.min(iv.end, maxBound);
        if (e > s) clamped.push({ start: s, end: e });
    }
    if (clamped.length === 0) return 0;
    clamped.sort((a, b) => a.start - b.start || a.end - b.end);

    let totalMs = 0;
    let curStart = clamped[0].start;
    let curEnd = clamped[0].end;
    for (let i = 1; i < clamped.length; i++) {
        if (clamped[i].start <= curEnd) {
            if (clamped[i].end > curEnd) curEnd = clamped[i].end;
        } else {
            totalMs += (curEnd - curStart);
            curStart = clamped[i].start;
            curEnd = clamped[i].end;
        }
    }
    totalMs += (curEnd - curStart);
    return totalMs;
}

function normalizePersonKey(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isShiftInAction(action) {
    const a = String(action || '').trim().toLowerCase();
    return a === 'влизане' || a === 'вход';
}

function isShiftOutAction(action) {
    const a = String(action || '').trim().toLowerCase();
    return a === 'излизане' || a === 'авто излизане' || a.endsWith('излизане');
}

function calculateOccupiedWithinShiftMs(workIntervals, shiftIntervals) {
    if (!Array.isArray(workIntervals) || workIntervals.length === 0 || !Array.isArray(shiftIntervals) || shiftIntervals.length === 0) {
        return 0;
    }
    const intersections = [];
    for (const sIv of shiftIntervals) {
        for (const wIv of workIntervals) {
            const s = Math.max(wIv.start, sIv.start);
            const e = Math.min(wIv.end, sIv.end);
            if (e > s) intersections.push({ start: s, end: e });
        }
    }
    return calculateMergedDurationMs(intersections, -Infinity, Infinity);
}

function escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeIso(val) {
    let s = String(val || '').trim();
    if (!s) return '';
    if (s.includes('T') && !s.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(s)) {
        s += 'Z';
    }
    return s;
}

function toLocalDateString(dateVal) {
    const d = new Date(normalizeIso(dateVal));
    if (isNaN(d.getTime())) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

async function fetchAllRows(buildQuery) {
    const allData = [];
    const pageSize = 1000;
    let start = 0;
    while (true) {
        const { data, error } = await buildQuery().range(start, start + pageSize - 1);
        if (error) return { data: allData, error };
        if (!data || data.length === 0) break;
        allData.push(...data);
        if (data.length < pageSize) break;
        start += pageSize;
    }
    return { data: allData, error: null };
}

let firstLoad = true;
let isMonitorHrLoading = false;
let pendingMonitorHrReload = false;

async function loadData() {
    if (isMonitorHrLoading) {
        pendingMonitorHrReload = true;
        return;
    }
    isMonitorHrLoading = true;
    pendingMonitorHrReload = false;
    if (firstLoad) {
        document.getElementById('loading').style.display = 'flex';
        document.getElementById('main-layout').style.display = 'none';
    }

    try {
        const datePicker = document.getElementById('date-picker');
        const selectedDateStr = (datePicker && datePicker.value) ? datePicker.value : getTodayString();
        const [y, m, d] = selectedDateStr.split('-').map(Number);
        const startLocal = new Date(y, m - 1, d, 0, 0, 0, 0);
        const endLocal = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
        const startUtcIso = startLocal.toISOString();
        const endUtcIso = endLocal.toISOString();

        const [chekiraniyaRes, otchetiRes, accessRes] = await Promise.all([
            fetchAllRows(() => client.from('chekiraniya').select('*').gte('Време', startUtcIso).lt('Време', endUtcIso).order('Време', { ascending: false })),
            fetchAllRows(() => client.from('otcheti').select('*').gte('Дата', startUtcIso).lt('Дата', endUtcIso).order('Дата', { ascending: false })),
            fetchAllRows(() => client.from('personal').select('Имейл, Име'))
        ]);

        if (chekiraniyaRes.error) throw chekiraniyaRes.error;
        if (otchetiRes.error) throw otchetiRes.error;
        if (accessRes.error) throw accessRes.error;

        const chekiraniyaData = (chekiraniyaRes.data || []).filter(row => toLocalDateString(row['Време']) === selectedDateStr);
        const otchetiData = (otchetiRes.data || []).filter(row => toLocalDateString(row['Дата']) === selectedDateStr);
        const accessData = accessRes.data || [];
        
        let emailToName = {};
        accessData.forEach(row => {
            if (row['Имейл'] && row['Име']) {
                emailToName[row['Имейл'].trim().toLowerCase()] = row['Име'].trim();
            }
        });

        renderDashboard(chekiraniyaData, otchetiData, emailToName, selectedDateStr, endLocal.getTime());

        if (firstLoad) {
            document.getElementById('loading').style.display = 'none';
            document.getElementById('main-layout').style.display = 'flex';
            firstLoad = false;
        }
    } catch (error) {
        console.error('Грешка при зареждане:', error);
        if (firstLoad) {
            document.getElementById('loading').innerHTML = '<div style="color:#ef4444;">Грешка при зареждане на данните.</div>';
        }
    } finally {
        isMonitorHrLoading = false;
        if (pendingMonitorHrReload) {
            pendingMonitorHrReload = false;
            setTimeout(() => loadData(), 0);
        }
    }
}

function renderDashboard(chekiraniyaData, otchetiData, emailToName, selectedDateStr, dayEndMs) {
    const todayStr = getTodayString();
    const isSelectedToday = !selectedDateStr || selectedDateStr === todayStr;
    const fallbackDayEndMs = Number.isFinite(dayEndMs) ? dayEndMs : Date.now();

    // 1. НА СМЯНА В МОМЕНТА & сменни интервали (само по реални чекирания Влизане/Излизане)
    let latestCheckins = {};
    let shiftEventsByNorm = {};
    chekiraniyaData.forEach(row => {
        let email = String(row['Имейл'] || '').trim().toLowerCase();
        let mappedName = (email && emailToName && emailToName[email]) ? emailToName[email] : '';
        let name = String(row['Име'] || mappedName || row['Имейл'] || '').trim();
        if (!name) return;

        const action = String(row['Действие'] || '').trim();
        const isIn = isShiftInAction(action);
        const isOut = isShiftOutAction(action);
        if (!isIn && !isOut) return;

        let t = new Date(normalizeIso(row['Време'])).getTime();
        if (isNaN(t)) return;

        const normKey = normalizePersonKey(name);
        if (!latestCheckins[normKey] || t > latestCheckins[normKey].t) {
            latestCheckins[normKey] = { name, t, isIn };
        }

        if (!shiftEventsByNorm[normKey]) shiftEventsByNorm[normKey] = [];
        shiftEventsByNorm[normKey].push({ t, type: isIn ? 'in' : 'out' });
    });

    let checkedInUsers = [];
    for (let normKey in latestCheckins) {
        let item = latestCheckins[normKey];
        if (item.isIn) {
            checkedInUsers.push({
                name: item.name,
                time: new Date(item.t).toLocaleTimeString('bg-BG')
            });
        }
    }

    checkedInUsers.sort((a, b) => a.name.localeCompare(b.name));
    
    document.getElementById('count-checked').innerText = checkedInUsers.length;
    
    let htmlCheckedIn = '';
    
    // Build chronological presence intervals per operator (supports multiple check-in/out pairs per day)
    let userShiftIntervals = {};
    for (let normKey in shiftEventsByNorm) {
        const events = shiftEventsByNorm[normKey];
        events.sort((a, b) => a.t - b.t || (a.type === b.type ? 0 : (a.type === 'in' ? -1 : 1)));

        const rawIntervals = [];
        let openIn = null;
        for (const ev of events) {
            if (ev.type === 'in') {
                if (openIn === null) openIn = ev.t;
            } else if (openIn !== null) {
                if (ev.t > openIn) rawIntervals.push({ start: openIn, end: ev.t });
                openIn = null;
            }
        }
        if (openIn !== null) {
            const openEnd = isSelectedToday ? Date.now() : fallbackDayEndMs;
            if (openEnd > openIn) rawIntervals.push({ start: openIn, end: openEnd });
        }

        const cappedIntervals = [];
        for (const iv of rawIntervals) {
            const d = new Date(iv.start);
            d.setHours(16, 30, 0, 0); // Cap standard day shift end at 16:30
            const cap1630 = d.getTime();
            const end = (iv.start < cap1630 && iv.end > cap1630) ? cap1630 : iv.end;
            if (end > iv.start) cappedIntervals.push({ start: iv.start, end });
        }
        userShiftIntervals[normKey] = cappedIntervals;
    }

    checkedInUsers.forEach(u => {
        htmlCheckedIn += `
            <div class="person-card active">
                <div class="person-name">${escapeHtml(u.name)}</div>
                <div class="person-time">Влязъл в: ${escapeHtml(u.time)}</div>
            </div>
        `;
    });
    document.getElementById('w-checked-in').innerHTML = htmlCheckedIn || '<div style="color:#94a3b8; padding:10px;">Няма чекирани хора</div>';

    // 2. АКТИВНИ ЗАДАЧИ
    // Find all otcheti with Status == 'Започната'
    let activeTasks = [];
    let latestStatusPerTask = {};
    let closedExcessTasks = new Set();

    otchetiData.forEach(row => {
        if (isSystemReportRow(row)) return;
        let name = String(row['Оператор'] || '').trim();
        if (!name) return;
        
        let plan = String(row['ID План'] || '').trim();
        let detail = String(row['ID Детайл'] || '').trim();
        let op = String(row['Операция'] || '').trim();
        let status = String(row['Статус'] || '').trim();
        
        let rawPIds = plan.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
        let taskKey = `${name.toLowerCase()}___${plan.toLowerCase()}___${detail.toLowerCase()}___${op.toLowerCase()}`;
        let baseOpKey = `${name.toLowerCase()}___${detail.toLowerCase()}___${op.toLowerCase()}`;
        
        if (status !== 'Започната' && (rawPIds.includes('СВРЪХПРОИЗВОДСТВО') || rawPIds.includes('ДООТЧИТАНЕ_ДЕФИЦИТ'))) {
            closedExcessTasks.add(baseOpKey);
        }

        if (!latestStatusPerTask[taskKey]) {
            latestStatusPerTask[taskKey] = status;
            
            if (status === 'Започната' && !closedExcessTasks.has(baseOpKey)) {
                let startTime = new Date(normalizeIso(row['Време Старт'] || row['Дата']));
                const normName = normalizePersonKey(name);
                const lastUserCheckin = latestCheckins[normName];
                // Ако операторът вече е приключил смяната си (Излизане / Авто излизане) след старта на задачата, не я показваме като активна
                if (lastUserCheckin && !lastUserCheckin.isIn && !isNaN(startTime.getTime()) && lastUserCheckin.t >= startTime.getTime()) {
                    return;
                }
                // За минали дни без чекиране за излизане, ограничаваме края до 17:00 ч. (или края на избрания ден)
                let endMs = Date.now();
                if (!isSelectedToday) {
                    const cap17 = new Date(startTime);
                    cap17.setHours(17, 0, 0, 0);
                    endMs = (!isNaN(cap17.getTime()) && cap17.getTime() > startTime.getTime())
                        ? Math.min(cap17.getTime(), fallbackDayEndMs)
                        : fallbackDayEndMs;
                }
                let diffMins = !isNaN(startTime.getTime()) ? Math.max(0, Math.floor((endMs - startTime.getTime()) / 60000)) : 0;
                
                let timeStr = diffMins > 60 
                    ? `${Math.floor(diffMins/60)} ч. ${diffMins%60} мин.` 
                    : `${diffMins} мин.`;

                activeTasks.push({
                    operator: name,
                    detail: detail,
                    op: op,
                    time: timeStr
                });
            }
        }
    });

    let tasksByOperator = {};
    activeTasks.forEach(t => {
        if (!tasksByOperator[t.operator]) {
            tasksByOperator[t.operator] = [];
        }
        tasksByOperator[t.operator].push(t);
    });

    let operatorsWithTasks = Object.keys(tasksByOperator).sort((a,b) => a.localeCompare(b));

    let htmlActiveTasks = '';
    operatorsWithTasks.forEach(operator => {
        let tasksHtml = '';
        tasksByOperator[operator].forEach((t, index) => {
            let borderTop = index > 0 ? 'border-top: 1px solid rgba(255,255,255,0.1); padding-top: 6px; margin-top: 6px;' : 'margin-top: 4px;';
            tasksHtml += `
                <div style="${borderTop}">
                    <div class="task-detail" style="font-size:0.95em; color:#f8fafc; font-weight:600;">${escapeHtml(t.detail || '-')}</div>
                    <div class="task-op" style="font-size:0.85em; color:#cbd5e1; margin: 2px 0;">Оп: ${escapeHtml(t.op || '-')}</div>
                    <div class="task-time" style="font-size:0.8em; color:#f59e0b; font-weight:600;">⏳ Работи от: ${escapeHtml(t.time)}</div>
                </div>
            `;
        });
        
        htmlActiveTasks += `
            <div class="task-card" style="min-width:180px; flex: 1 1 200px; padding: 10px; background:#1e293b; border:1px solid #475569; border-radius:6px;">
                <div class="task-operator" style="font-weight:900; font-size:1.05em; color:#38bdf8; margin-bottom:5px;">👤 ${escapeHtml(operator)}</div>
                ${tasksHtml}
            </div>
        `;
    });
    document.getElementById('w-active-tasks').innerHTML = htmlActiveTasks || '<div style="color:#94a3b8; padding:10px;">Няма започнати задачи в момента</div>';


    // 3. ИЗВЪРШЕНА РАБОТА (ЗА ДЕНЯ) — обединяваме сесийни интервали (без двойно броене при Брак -> Отчетено)
    let userProduction = {};
    let userWorkIntervals = {};
    let userDisplayNames = {};
    otchetiData.forEach(row => {
        const st = String(row['Статус'] || '').trim();
        if ((st === 'Отчетено' || st === 'Брак') && !isSystemReportRow(row)) {
            let name = String(row['Оператор'] || '').trim();
            let detail = row['ID Детайл'] || 'Неизвестен детайл';
            let op = row['Операция'] || 'Неизвестна операция';
            let qty = parseFloat(row['Количество']) || 0;
            
            if (name && qty > 0) {
                const normKey = normalizePersonKey(name);
                if (!userDisplayNames[normKey]) userDisplayNames[normKey] = name;
                if (!userProduction[normKey]) userProduction[normKey] = {};
                if (!userWorkIntervals[normKey]) userWorkIntervals[normKey] = [];
                let key = `${detail} (${op})`;
                if (!userProduction[normKey][key]) {
                    userProduction[normKey][key] = { goodQty: 0, scrapQty: 0, intervals: [] };
                }
                if (st === 'Брак') userProduction[normKey][key].scrapQty += qty;
                else userProduction[normKey][key].goodQty += qty;
                
                if (row['Време Старт'] && row['Дата']) {
                    let start = new Date(normalizeIso(row['Време Старт'])).getTime();
                    let end = new Date(normalizeIso(row['Дата'])).getTime();
                    
                    if (!isNaN(start) && !isNaN(end) && end > start) {
                        userProduction[normKey][key].intervals.push({ start, end });
                        userWorkIntervals[normKey].push({ start, end });
                    }
                }
            }
        }
    });

    let htmlCompleted = '';
    // Sort operators alphabetically by display name
    let operatorKeys = Object.keys(userProduction).sort((a, b) => userDisplayNames[a].localeCompare(userDisplayNames[b]));
    
    operatorKeys.forEach(normKey => {
        const name = userDisplayNames[normKey];
        let itemsHtml = '';
        for (let taskKey in userProduction[normKey]) {
            let data = userProduction[normKey][taskKey];
            const mergedDurMs = calculateMergedDurationMs(data.intervals, -Infinity, Infinity);
            const totalProcessed = data.goodQty + data.scrapQty;

            let timeStr = '';
            if (mergedDurMs > 0) {
                let totalMin = Math.floor(mergedDurMs / 60000);
                let durLabel = (totalMin < 60)
                    ? `${totalMin} мин`
                    : `${Math.floor(totalMin / 60)}ч ${totalMin % 60}м`;
                let avgStr = totalProcessed > 0 ? ` • ${((mergedDurMs / 60000) / totalProcessed).toFixed(1)} м/бр` : '';
                timeStr = ` <span style="color:#94a3b8; font-size:0.85em; margin-left:5px;">(⏱️ ${durLabel}${avgStr})</span>`;
            }

            let qtyHtml = data.scrapQty > 0
                ? (data.goodQty > 0
                    ? `<span><strong style="color: #10b981;">${data.goodQty} бр.</strong> <span style="color:#fca5a5; font-size:0.85em;">(+${data.scrapQty} брак)</span></span>`
                    : `<strong style="color: #ef4444;">${data.scrapQty} брак</strong>`)
                : `<strong style="color: #10b981;">${data.goodQty} бр.</strong>`;

            itemsHtml += `
                <div style="display: flex; justify-content: space-between; font-size: 0.95em; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05);">
                    <span style="color: #cbd5e1;">✓ ${escapeHtml(taskKey)}${timeStr}</span>
                    ${qtyHtml}
                </div>`;
        }
        
        let efficiencyHtml = '';
        const shiftIntervals = userShiftIntervals[normKey] || [];
        const shiftMs = calculateMergedDurationMs(shiftIntervals, -Infinity, Infinity);
        const workIntervals = userWorkIntervals[normKey] || [];
        if (shiftMs > 0 && workIntervals.length > 0) {
            let occupiedMs = calculateOccupiedWithinShiftMs(workIntervals, shiftIntervals);
            let denomMs = shiftMs;
            let titleText = 'Заетост на смяната (без двойно броене при паралелни задачи, макс. 100%)';

            if (occupiedMs <= 0) {
                occupiedMs = calculateMergedDurationMs(workIntervals, -Infinity, Infinity);
                denomMs = calculateMergedDurationMs(shiftIntervals.concat(workIntervals), -Infinity, Infinity);
                titleText = 'Заетост (включва задачи, отчетени извън интервала на чекиране, макс. 100%)';
            }

            if (denomMs > 0 && occupiedMs > 0) {
                let perc = Math.min(100, (occupiedMs / denomMs) * 100);
                let color = perc >= 75 ? '#10b981' : perc >= 40 ? '#f59e0b' : '#ef4444';
                efficiencyHtml = `<div style="font-size: 0.85em; color: #94a3b8; margin-top: 4px;" title="${titleText}">Заетост: <strong style="color:${color};">${perc.toFixed(1)}%</strong></div>`;
            }
        }
        
        htmlCompleted += `
            <div style="background: rgba(255,255,255,0.05); padding: 12px; border-radius: 6px; margin-bottom: 10px; border-left: 4px solid #10b981; box-shadow: 0 2px 4px rgba(0,0,0,0.2);">
                <div style="margin-bottom: 8px;">
                    <div style="font-weight: 900; font-size: 1.1em; color: #f8fafc; text-transform: uppercase;">👤 ${escapeHtml(name)}</div>
                    ${efficiencyHtml}
                </div>
                ${itemsHtml}
            </div>
        `;
    });
    
    document.getElementById('w-completed-work').innerHTML = htmlCompleted || '<div style="color:#94a3b8; padding:10px;">Няма отчетени задачи днес</div>';
}
