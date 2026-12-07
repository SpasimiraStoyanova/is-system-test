const SUPABASE_URL = 'https://zdythzcgcjxwbxufunuh.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpkeXRoemNnY2p4d2J4dWZ1bnVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA2MTcxNTMsImV4cCI6MjA5NjE5MzE1M30.XGZX5DHhJCGz9X5s__3iuSghukjanyJmGKv8MLig_jE';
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

async function loadData() {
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

        renderDashboard(chekiraniyaData, otchetiData, emailToName);

        if (firstLoad) {
            document.getElementById('loading').style.display = 'none';
            document.getElementById('main-layout').style.display = 'flex';
            firstLoad = false;
        }
    } catch (error) {
        console.error('Грешка при зареждане:', error);
        document.getElementById('loading').innerHTML = '<div style="color:#ef4444;">Грешка при зареждане на данните.</div>';
    }
}

function renderDashboard(chekiraniyaData, otchetiData, emailToName) {
    // 1. НА СМЯНА В МОМЕНТА
    let latestCheckins = {};
    chekiraniyaData.forEach(row => {
        let email = String(row['Имейл'] || '').trim().toLowerCase();
        let mappedName = (email && emailToName && emailToName[email]) ? emailToName[email] : '';
        let name = String(row['Име'] || mappedName || row['Имейл'] || '').trim();
        if (!name) return;
        if (!latestCheckins[name]) {
            latestCheckins[name] = row;
        }
    });

    let checkedInUsers = [];
    for (let name in latestCheckins) {
        let row = latestCheckins[name];
        const action = String(row['Действие'] || '').trim();
        if (action === 'Влизане') {
            checkedInUsers.push({
                name: name,
                time: new Date(normalizeIso(row['Време'])).toLocaleTimeString('bg-BG')
            });
        }
    }

    checkedInUsers.sort((a, b) => a.name.localeCompare(b.name));
    
    document.getElementById('count-checked').innerText = checkedInUsers.length;
    
    let htmlCheckedIn = '';
    
    // Compute User Shifts
    let userShifts = {};
    let userShiftsByLower = {};
    chekiraniyaData.forEach(row => {
        let email = String(row['Имейл'] || '').trim().toLowerCase();
        let mappedName = (email && emailToName && emailToName[email]) ? emailToName[email] : '';
        let name = String(row['Име'] || mappedName || row['Имейл'] || '').trim();
        if (!name) return;
        
        let t = new Date(normalizeIso(row['Време'])).getTime();
        if (isNaN(t)) return;
        if (!userShifts[name]) {
            userShifts[name] = { firstIn: Infinity, lastOut: -Infinity };
        }
        userShiftsByLower[name.toLowerCase()] = userShifts[name];
        const action = String(row['Действие'] || '').trim();
        if (action === 'Влизане') {
            if (t < userShifts[name].firstIn) userShifts[name].firstIn = t;
        } else if (action.toLowerCase().includes('излизане')) {
            if (t > userShifts[name].lastOut) userShifts[name].lastOut = t;
        }
    });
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
        let opDetailKey = `${name.toLowerCase()}___${detail.toLowerCase()}___${op.toLowerCase()}`;
        let taskKey = `${name.toLowerCase()}___${plan.toLowerCase()}___${detail.toLowerCase()}___${op.toLowerCase()}`;
        
        if (status !== 'Започната' && (rawPIds.includes('СВРЪХПРОИЗВОДСТВО') || rawPIds.includes('ДООТЧИТАНЕ_ДЕФИЦИТ'))) {
            closedExcessTasks.add(opDetailKey);
        }

        if (!latestStatusPerTask[taskKey]) {
            latestStatusPerTask[taskKey] = status;
            
            if (status === 'Започната' && !closedExcessTasks.has(opDetailKey)) {
                let startTime = new Date(normalizeIso(row['Време Старт'] || row['Дата']));
                let now = new Date();
                let diffMins = !isNaN(startTime.getTime()) ? Math.max(0, Math.floor((now - startTime) / 60000)) : 0;
                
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
    otchetiData.forEach(row => {
        const st = String(row['Статус'] || '').trim();
        if ((st === 'Отчетено' || st === 'Брак') && !isSystemReportRow(row)) {
            let name = String(row['Оператор'] || '').trim();
            let detail = row['ID Детайл'] || 'Неизвестен детайл';
            let op = row['Операция'] || 'Неизвестна операция';
            let qty = parseFloat(row['Количество']) || 0;
            
            if (name && qty > 0) {
                if (!userProduction[name]) userProduction[name] = {};
                if (!userWorkIntervals[name]) userWorkIntervals[name] = [];
                let key = `${detail} (${op})`;
                if (!userProduction[name][key]) {
                    userProduction[name][key] = { goodQty: 0, scrapQty: 0, intervals: [] };
                }
                if (st === 'Брак') userProduction[name][key].scrapQty += qty;
                else userProduction[name][key].goodQty += qty;
                
                if (row['Време Старт'] && row['Дата']) {
                    let start = new Date(normalizeIso(row['Време Старт'])).getTime();
                    let end = new Date(normalizeIso(row['Дата'])).getTime();
                    
                    if (!isNaN(start) && !isNaN(end) && end > start) {
                        userProduction[name][key].intervals.push({ start, end });
                        userWorkIntervals[name].push({ start, end });
                    }
                }
            }
        }
    });

    let htmlCompleted = '';
    // Sort operators alphabetically
    let operators = Object.keys(userProduction).sort((a,b) => a.localeCompare(b));
    
    operators.forEach(name => {
        let itemsHtml = '';
        for (let taskKey in userProduction[name]) {
            let data = userProduction[name][taskKey];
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
        let shift = userShifts[name] || userShiftsByLower[name.toLowerCase()];
        if (shift && shift.firstIn !== Infinity) {
            let endT = shift.lastOut !== -Infinity && shift.lastOut > shift.firstIn ? shift.lastOut : Date.now();
            let d = new Date(shift.firstIn);
            d.setHours(16, 30, 0, 0); // Cap shift end at 16:30
            if (endT > d.getTime()) endT = d.getTime();
            
            let shiftMs = Math.max(0, endT - shift.firstIn);
            let occupiedMs = calculateMergedDurationMs(userWorkIntervals[name] || [], shift.firstIn, endT);
            if (shiftMs > 0 && occupiedMs > 0) {
                let perc = Math.min(100, (occupiedMs / shiftMs) * 100);
                let color = perc >= 75 ? '#10b981' : perc >= 40 ? '#f59e0b' : '#ef4444';
                efficiencyHtml = `<div style="font-size: 0.85em; color: #94a3b8; margin-top: 4px;" title="Заетост на смяната (без двойно броене при паралелни задачи, макс. 100%)">Заетост: <strong style="color:${color};">${perc.toFixed(1)}%</strong></div>`;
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
