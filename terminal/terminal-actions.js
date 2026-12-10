function _escActionHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function _escapeActionIlike(val) {
    return String(val || '').trim().replace(/[\\%_]/g, '\\$&');
}

function resolveSavedChildTarget(cName, child) {
    let cNorm = _norm(cName);
    let cRoutes = [];
    if (child && Array.isArray(child._probaCustomRoutes) && child._probaCustomRoutes.length > 0) {
        cRoutes = child._probaCustomRoutes.slice().sort((a, b) => (parseInt(a.op_num || a['№ Операция']) || 0) - (parseInt(b.op_num || b['№ Операция']) || 0));
    } else if (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail) {
        cRoutes = globalRoutesByDetail[normalizeStr(cName)]
            || globalRoutesByDetail[cName]
            || globalRoutesByDetail[Object.keys(globalRoutesByDetail).find(k => _norm(k) === cNorm)]
            || [];
    }
    let isMat = false;
    if (typeof globalNomData !== 'undefined' && Array.isArray(globalNomData)) {
        let nomItem = globalNomData.find(n => _norm(n['ID Детайл']) === cNorm);
        if (nomItem && nomItem['Тип'] && String(nomItem['Тип']).toLowerCase().includes('материал')) {
            isMat = true;
        }
    }
    if (!isMat && Array.isArray(window.globalSkladData)) {
        if (window.globalSkladData.some(s => _norm(s['ID Детайл']) === cNorm)) {
            isMat = true;
        }
    }
    let opToLog = isMat
        ? "Склад Материали"
        : (cRoutes.length > 0
            ? String(cRoutes[cRoutes.length - 1]['Име на операция'] || cRoutes[cRoutes.length - 1].op_name).trim()
            : "готов продукт");
    return { isMat, opToLog };
}

function updateHistoryUI() {
    var list = document.getElementById('historyList');
    if (!list) return;
    if (localHistoryData.length === 0) {
        list.innerHTML = '<li class="history-item" style="color:#94a3b8; text-align:center;">Няма скорошни действия</li>';
        return;
    }
    var html = '';
    localHistoryData.forEach(item => {
        var isScrap = item.type === 'БРАК';
        var color = isScrap ? '#dc2626' : '#16a34a';
        var typeBadge = isScrap
            ? `<span style="background:#fee2e2; color:#b91c1c; font-size:0.75em; font-weight:800; padding:2px 6px; border-radius:4px; margin-right:4px;">БРАК</span>`
            : `<span style="background:#dcfce7; color:#15803d; font-size:0.75em; font-weight:800; padding:2px 6px; border-radius:4px; margin-right:4px;">ГОТОВО</span>`;
        var opBadge = item.op
            ? `<span style="display:inline-block; background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; font-size:0.8em; font-weight:700; padding:2px 7px; border-radius:6px; margin-left:6px;">⚙️ ${_escActionHtml(item.op)}</span>`
            : '';
        html += `
        <li class="history-item" style="padding: 10px 0; border-bottom: 1px dashed var(--border-subtle, #e2e8f0); display: flex; flex-direction: column; gap: 4px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="history-time" style="color:var(--text-muted, #64748b); font-weight:bold; font-size:11px;">${_escActionHtml(item.time)}</span>
            <span>${typeBadge}<span style="color:${color}; font-weight:900;">${_escActionHtml(item.qty)} бр.</span></span>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px;">
            <b style="color:#1e293b; font-size:0.95em;">${_escActionHtml(item.name)}</b>
            ${opBadge}
          </div>
        </li>`;
    });
    list.innerHTML = html;
}

async function loadHistoryFromDB() {
    if (!currentOperator || currentOperator === "undefined" || !navigator.onLine) return;
    try {
        const { data, error } = await client.from('otcheti')
            .select('"ID Детайл", "Операция", Количество, Дата, Статус')
            .eq('Оператор', currentOperator)
            .in('Статус', ['Отчетено', 'Брак'])
            .order('Дата', { ascending: false })
            .limit(10);

        if (error) throw error;
        if (data && data.length > 0) {
            localHistoryData = data.map(r => {
                let d = (typeof window.parseSafeUtcDate === 'function') ? window.parseSafeUtcDate(r['Дата']) : new Date(r['Дата']);
                let timeStr = d.getDate().toString().padStart(2, '0') + '.' + (d.getMonth() + 1).toString().padStart(2, '0') + ' ' + d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
                let isScrap = r['Статус'] === 'Брак';
                return {
                    time: timeStr,
                    type: isScrap ? 'БРАК' : 'ГОТОВО',
                    qty: r['Количество'],
                    name: String(r['ID Детайл']).trim(),
                    op: r['Операция'] ? String(r['Операция']).trim() : ''
                };
            });
            updateHistoryUI();
        } else if (data && data.length === 0) {
            localHistoryData = [];
            updateHistoryUI();
        }
    } catch (e) {
        console.error("Грешка при зареждане на история от базата:", e);
    }
}


function toggleHistory() {
    var panel = document.getElementById('historyPanel');
    panel.style.display = (panel.style.display === 'none' || panel.style.display === '') ? 'block' : 'none';
    if (panel.style.display === 'block') {
        document.getElementById('messagesPanel').style.display = 'none';
        if (typeof loadHistoryFromDB === 'function') loadHistoryFromDB();
    }
}

async function toggleMessages() {
    var panel = document.getElementById('messagesPanel');
    if (panel.style.display === 'none' || panel.style.display === '') {
        panel.style.display = 'block';
        document.getElementById('historyPanel').style.display = 'none';
        await fetchMessages();
    } else {
        panel.style.display = 'none';
    }
}

function addLogToHistory(type, qty, taskId) {
    var now = new Date();
    var timeStr = now.getDate().toString().padStart(2, '0') + '.' + (now.getMonth() + 1).toString().padStart(2, '0') + ' ' + now.getHours().toString().padStart(2, '0') + ':' + now.getMinutes().toString().padStart(2, '0');
    let taskData = globalTasks.find(t => t.id === taskId);
    var name = taskData ? (taskData.name) : 'Детайл';
    var op = taskData ? (taskData.op || '') : '';
    localHistoryData.unshift({ time: timeStr, type: type, qty: qty, name: name, op: op });
    if (localHistoryData.length > 10) localHistoryData.pop();
    updateHistoryUI();
}

async function fetchLiveProbaTaskStockLimits(taskData) {
    if (!taskData || !taskData.isProba || !taskData.plan_id || !taskData.probaId) return null;

    const pKey = String(taskData.plan_id).trim();
    const partCode = String(taskData.name || '').trim();
    const partNorm = normalizeStr(partCode);

    const [repRes, probiInvRes, compsRes, skladRes] = await Promise.all([
        client.from('otcheti').select('"ID Детайл", "Операция", "Количество", "Статус", "Оператор"').eq('ID План', pKey),
        client.from('probi_inventory').select('part_code, operation, quantity').eq('proba_id', taskData.probaId),
        client.from('probi_components').select('part_code, parent_part_code, qty_per_unit, is_new, material_code, material_norm, custom_routes').eq('proba_id', taskData.probaId),
        fetchAllRows('sklad', '"ID Детайл", Остатък').catch(err => ({ error: err, data: [] }))
    ]);

    if (repRes.error || skladRes.error) return null;

    const myComps = (compsRes && !compsRes.error && Array.isArray(compsRes.data)) ? compsRes.data : [];
    const compRecord = myComps.find(c => normalizeStr(c.part_code) === partNorm);

    let compRoutes = [];
    if (compRecord && compRecord.is_new && Array.isArray(compRecord.custom_routes) && compRecord.custom_routes.length > 0) {
        compRoutes = compRecord.custom_routes.slice().sort((a, b) => (parseInt(a.op_num || a['№ Операция']) || 0) - (parseInt(b.op_num || b['№ Операция']) || 0));
    } else {
        compRoutes = ((typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[partNorm]) ? globalRoutesByDetail[partNorm] : [])
            .slice()
            .sort((a, b) => (parseInt(a['№ Операция'] || a.op_num) || 0) - (parseInt(b['№ Операция'] || b.op_num) || 0));
    }

    if (compRoutes.length === 0) return null;

    const curOpNum = parseInt(taskData.opNum, 10) || 0;
    const curOpNorm = normalizeStr(taskData.op);
    let rIdx = compRoutes.findIndex(r => (parseInt(r['№ Операция'] || r.op_num) || 0) === curOpNum);
    if (rIdx === -1 && curOpNorm) {
        rIdx = compRoutes.findIndex(r => normalizeStr(r['Име на операция'] || r.op_name) === curOpNorm);
    }
    if (rIdx === -1) return null;

    const reports = repRes.data || [];
    const opDoneMap = {};
    const opScrapMap = {};
    const opInProgressAny = {};
    reports.forEach(rep => {
        if (normalizeStr(rep['ID Детайл']) !== partNorm) return;
        const opN = normalizeStr(rep['Операция']);
        const st = String(rep['Статус'] || '').trim();
        const q = parseFloat(rep['Количество']) || 0;
        if (st === 'Отчетено' || st === 'Изпратено') {
            const isSavedSys = String(rep['Оператор'] || '').trim().toLowerCase().includes('система (спасен)');
            if (!isSavedSys) {
                opDoneMap[opN] = (opDoneMap[opN] || 0) + q;
            }
        } else if (st === 'Брак') {
            opScrapMap[opN] = (opScrapMap[opN] || 0) + q;
        } else if (st === 'Започната') {
            opInProgressAny[opN] = (opInProgressAny[opN] || 0) + q;
        }
    });

    const doneQty = opDoneMap[curOpNorm] || 0;
    const scrapQty = opScrapMap[curOpNorm] || 0;
    const inProgQty = opInProgressAny[curOpNorm] || 0;
    const totalTarget = Number(taskData.totalNeed || 0);
    const shortage = Math.max(0, totalTarget - doneQty);
    let limit = shortage;
    let hasPrev = false;
    let livePrevOpStock = taskData.prevOpStock || 0;

    if (rIdx > 0) {
        hasPrev = true;
        const prevRoute = compRoutes[rIdx - 1];
        const prevOpNorm = normalizeStr(prevRoute['Име на операция'] || prevRoute.op_name);
        const donePrev = opDoneMap[prevOpNorm] || 0;
        livePrevOpStock = Math.max(0, donePrev - (doneQty + scrapQty + inProgQty));
        if (livePrevOpStock < limit) limit = livePrevOpStock;
    }

    const myProbaInv = {};
    ((probiInvRes && !probiInvRes.error && Array.isArray(probiInvRes.data)) ? probiInvRes.data : []).forEach(pi => {
        const piKey = normalizeStr(pi.part_code) + '_' + normalizeStr(pi.operation);
        myProbaInv[piKey] = (myProbaInv[piKey] || 0) + (parseFloat(pi.quantity) || 0);
    });

    const freshSkladMap = {};
    (skladRes.data || []).forEach(s => {
        const sc = normalizeStr(s['ID Детайл']);
        if (sc) freshSkladMap[sc] = (parseFloat(s['Остатък']) || 0);
    });

    const bomData = (typeof globalBomData !== 'undefined' && globalBomData) ? globalBomData : [];
    const myChildren = [];
    bomData.filter(b => normalizeStr(b['ID Родител']) === partNorm).forEach(b => {
        myChildren.push({
            code: String(b['ID Компонент']).trim(),
            qty: parseFloat(b['Количество']) || 1,
            opNum: b['Влага се на Оп. №'] ? parseFloat(b['Влага се на Оп. №']) : 0
        });
    });
    myComps.filter(c => c.parent_part_code && normalizeStr(c.parent_part_code) === partNorm).forEach(c => {
        const cNorm = normalizeStr(c.part_code);
        if (!myChildren.some(ex => normalizeStr(ex.code) === cNorm)) {
            myChildren.push({ code: String(c.part_code).trim(), qty: parseFloat(c.qty_per_unit) || 1, opNum: 0 });
        }
    });

    const relevantChildren = myChildren.filter(c => c.opNum > 0 ? c.opNum === curOpNum : rIdx === 0);
    if (relevantChildren.length > 0) {
        let minSets = Infinity;
        relevantChildren.forEach(child => {
            const cNorm = normalizeStr(child.code);
            const childObj = myComps.find(c => normalizeStr(c.part_code) === cNorm);
            let cRoutes = [];
            if (childObj && childObj.is_new && Array.isArray(childObj.custom_routes) && childObj.custom_routes.length > 0) {
                cRoutes = childObj.custom_routes.slice().sort((a, b) => (parseInt(a.op_num || a['№ Операция']) || 0) - (parseInt(b.op_num || b['№ Операция']) || 0));
            } else {
                cRoutes = ((typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[cNorm]) ? globalRoutesByDetail[cNorm] : [])
                    .slice()
                    .sort((a, b) => (parseInt(a['№ Операция'] || a.op_num) || 0) - (parseInt(b['№ Операция'] || b.op_num) || 0));
            }
            let probaChildDone = 0;
            if (cRoutes.length > 0) {
                const lastCOp = normalizeStr(cRoutes[cRoutes.length - 1]['Име на операция'] || cRoutes[cRoutes.length - 1].op_name);
                reports.forEach(rep => {
                    if (normalizeStr(rep['ID Детайл']) === cNorm && normalizeStr(rep['Операция']) === lastCOp && (rep['Статус'] === 'Отчетено' || rep['Статус'] === 'Изпратено')) {
                        probaChildDone += (parseFloat(rep['Количество']) || 0);
                    }
                });
            }
            const probiReadyKey = cNorm + '_готов продукт';
            const otchetiRemaining = Math.max(0, probaChildDone - ((doneQty + scrapQty) * child.qty));
            let probaChildAvail = 0;
            if (cRoutes.length > 0) {
                probaChildAvail = Object.prototype.hasOwnProperty.call(myProbaInv, probiReadyKey)
                    ? Math.min(otchetiRemaining, Math.max(0, myProbaInv[probiReadyKey]))
                    : otchetiRemaining;
            } else if (Object.prototype.hasOwnProperty.call(myProbaInv, probiReadyKey)) {
                probaChildAvail = Math.max(0, myProbaInv[probiReadyKey]);
            }
            const skladAvail = freshSkladMap[cNorm] || 0;
            const sets = Math.floor(((probaChildAvail + skladAvail) / child.qty) + 1e-9);
            if (sets < minSets) minSets = sets;
        });
        if (minSets < limit) limit = minSets;
    }

    if (rIdx === 0) {
        const excludedSet = new Set(myChildren.map(mc => normalizeStr(mc.code)));
        const rootNom = (typeof globalNomData !== 'undefined' && globalNomData)
            ? globalNomData.find(n => normalizeStr(n['ID Детайл']) === partNorm)
            : null;
        const rawMat = (rootNom && rootNom['ID Родител'] && normalizeStr(rootNom['ID Родител']) !== '')
            ? String(rootNom['ID Родител']).trim()
            : (compRecord && compRecord.material_code ? String(compRecord.material_code).trim() : '');
        const matNormCode = normalizeStr(rawMat);
        if (matNormCode && !excludedSet.has(matNormCode)) {
            const matNorm = (rootNom && rootNom['Разходна норма'])
                ? (parseFloat(rootNom['Разходна норма']) || 1)
                : (compRecord ? (parseFloat(compRecord.material_norm) || 1) : 1);
            const skladAvail = freshSkladMap[matNormCode] || 0;
            const sets = Math.floor((skladAvail / matNorm) + 1e-9);
            if (sets < limit) limit = sets;
        }
    }

    if (limit < 0) limit = 0;
    return { maxAllowed: limit, prevOpStock: livePrevOpStock, hasPrevOp: hasPrev };
}

// Бързо извличане на живите наличности от inventory + sklad
async function fetchFreshStockAndSklad() {
    const [invRes, skladRes] = await Promise.all([
        fetchAllRows('inventory', '"ID Детайл", "Операция", Количество').catch(err => ({ error: err, data: [] })),
        fetchAllRows('sklad', '"ID Детайл", Остатък').catch(err => ({ error: err, data: [] }))
    ]);
    if (invRes.error || skladRes.error) return null;

    const freshStock = {};
    (invRes.data || []).forEach(r => {
        const code = normalizeStr(r['ID Детайл']);
        let op = normalizeStr(r['Операция']);
        if (op === 'готов продукт') {
            const routes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[code]) ? globalRoutesByDetail[code] : [];
            if (routes && routes.length > 0) {
                op = normalizeStr(routes[routes.length - 1]['Име на операция']);
            }
        }
        const key = code + '_' + op;
        freshStock[key] = (freshStock[key] || 0) + (parseFloat(r['Количество']) || 0);
    });
    if (window.globalPackedDeductions) {
        Object.keys(window.globalPackedDeductions).forEach(k => {
            if (freshStock[k] !== undefined) {
                freshStock[k] = Math.max(0, freshStock[k] - window.globalPackedDeductions[k]);
            }
        });
    }

    const freshSkladMap = {};
    (skladRes.data || []).forEach(s => {
        const sc = normalizeStr(s['ID Детайл']);
        if (sc) freshSkladMap[sc] = (parseFloat(s['Остатък']) || 0);
    });

    return { stockMap: freshStock, skladMap: freshSkladMap };
}

// Бърза и жива проверка директно в inventory + sklad за конкретната задача (~80ms, без теглене на всички таблици и без прерисуване на DOM)
async function fetchLiveTaskStockLimits(taskData) {
    if (!taskData || !taskData.hasLimit) return null;
    if (taskData.isProba) return await fetchLiveProbaTaskStockLimits(taskData);

    const liveSnap = await fetchFreshStockAndSklad();
    if (!liveSnap) return null;
    const freshStock = liveSnap.stockMap;
    const freshSkladMap = liveSnap.skladMap;

    const code = normalizeStr(taskData.name);
    const routes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[code]) ? globalRoutesByDetail[code] : [];
    const currentOpNum = parseInt(taskData.opNum) || 0;
    let curOpIdx = routes.findIndex(r => parseInt(r['№ Операция']) === currentOpNum);
    if (curOpIdx === -1 && taskData.op) {
        curOpIdx = routes.findIndex(r => normalizeStr(r['Име на операция']) === normalizeStr(taskData.op));
    }

    let limit = Infinity;
    let livePrevOpStock = taskData.prevOpStock || 0;

    if (taskData.hasPrevOp && taskData.prevOpName) {
        livePrevOpStock = freshStock[code + '_' + normalizeStr(taskData.prevOpName)] || 0;
        limit = livePrevOpStock;
    }

    const bomData = (typeof globalBomData !== 'undefined' && globalBomData) ? globalBomData : [];
    const children = bomData.filter(b => normalizeStr(b['ID Родител']) === code);
    const relevantChildren = children.filter(c => {
        const opNum = c['Влага се на Оп. №'] ? parseFloat(c['Влага се на Оп. №']) : 0;
        if (opNum > 0) return opNum === currentOpNum;
        return (curOpIdx === 0);
    });

    if (relevantChildren.length > 0) {
        let minSets = Infinity;
        relevantChildren.forEach(child => {
            const cCode = normalizeStr(child['ID Компонент']);
            const mult = parseFloat(child['Количество']) || 1;
            const childRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[cCode]) ? globalRoutesByDetail[cCode] : [];
            let wipAvail = 0;
            if (childRoutes.length > 0) {
                const lastChildOp = normalizeStr(childRoutes[childRoutes.length - 1]['Име на операция']);
                wipAvail = freshStock[cCode + '_' + lastChildOp] || 0;
            }
            const skladAvail = freshSkladMap[cCode] || 0;
            const sets = Math.floor(((wipAvail + skladAvail) / mult) + 1e-9);
            if (sets < minSets) minSets = sets;
        });
        if (minSets < limit) limit = minSets;
    }

    if (curOpIdx === 0 && typeof globalNomData !== 'undefined' && globalNomData) {
        const rootNom = globalNomData.find(n => normalizeStr(n['ID Детайл']) === code);
        if (rootNom && rootNom['ID Родител'] && normalizeStr(rootNom['ID Родител']) !== '') {
            const parentCode = normalizeStr(rootNom['ID Родител']);
            const alreadyInBom = relevantChildren.some(c => normalizeStr(c['ID Компонент']) === parentCode);
            if (parentCode && !alreadyInBom) {
                const matNorm = parseFloat(rootNom['Разходна норма']) || 1;
                const pRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[parentCode]) ? globalRoutesByDetail[parentCode] : [];
                let wipAvail = 0;
                if (pRoutes.length > 0) {
                    const lastChildOp = normalizeStr(pRoutes[pRoutes.length - 1]['Име на операция']);
                    wipAvail = freshStock[parentCode + '_' + lastChildOp] || 0;
                }
                const skladAvail = freshSkladMap[parentCode] || 0;
                const sets = Math.floor(((wipAvail + skladAvail) / matNorm) + 1e-9);
                if (sets < limit) limit = sets;
            }
        }
    }

    if (limit === Infinity) return null;
    if (limit < 0) limit = 0;

    if (taskData.siblingReservedQty > 0 && taskData.tasksLoadedAtIso) {
        let remainingReserve = taskData.siblingReservedQty;
        try {
            const { data: recentReps } = await client
                .from('otcheti')
                .select('"ID План", Количество, Статус')
                .ilike('ID Детайл', _escapeActionIlike(taskData.name))
                .ilike('Операция', _escapeActionIlike(taskData.op))
                .gte('Дата', taskData.tasksLoadedAtIso)
                .in('Статус', ['Отчетено', 'Изпратено', 'Брак'])
                .limit(50);
            let doneOnPlanSinceLoad = 0;
            (recentReps || []).forEach(r => {
                const pid = String(r['ID План'] || '').trim();
                if (pid && pid !== 'БУФЕРИ' && !pid.startsWith('PROBA_')) {
                    doneOnPlanSinceLoad += (parseFloat(r['Количество']) || 0);
                }
            });
            remainingReserve = Math.max(0, remainingReserve - doneOnPlanSinceLoad);
        } catch (e) {}
        limit = Math.max(0, limit - remainingReserve);
    }

    if (String(taskData.id || '').endsWith('_scrap') && taskData.scrapAllowance > 0) {
        limit = Math.min(limit, taskData.scrapAllowance);
    }

    return {
        maxAllowed: limit,
        prevOpStock: livePrevOpStock,
        _liveFreshStock: freshStock,
        _liveFreshSklad: freshSkladMap
    };
}

async function validateRealTimeStock(taskData, val, alreadyCheckedAtMs = 0, forceLive = false) {
    if (!taskData.hasLimit) return { ok: true };

    if (!forceLive && alreadyCheckedAtMs && (Date.now() - alreadyCheckedAtMs) < 8000) {
        const cachedAllowed = (taskData.realMaxAllowed !== undefined) ? taskData.realMaxAllowed : (taskData.maxAllowed || 0);
        if (val > cachedAllowed) return { ok: false, maxAllowed: cachedAllowed };
        return { ok: true, maxAllowed: cachedAllowed };
    }

    try {
        const live = await fetchLiveTaskStockLimits(taskData);
        if (live) {
            if (val > live.maxAllowed) return { ok: false, maxAllowed: live.maxAllowed };
            return { ok: true, maxAllowed: live.maxAllowed };
        }
    } catch (err) {
        console.warn("Грешка при бърза проверка на наличност:", err);
    }

    try {
        await loadTasks(true, true);
    } catch (err) {
        console.error("Грешка при фонова валидация:", err);
    }

    let updatedTask = globalTasks.find(x => x.id === taskData.id);
    let allowedNow = updatedTask ? updatedTask.realMaxAllowed : 0;

    if (val > allowedNow) {
        return { ok: false, maxAllowed: allowedNow };
    }
    return { ok: true, maxAllowed: allowedNow };
}

async function refreshTaskStockBeforeSubmit(taskId, taskData, inputElem) {
    if (!taskData || !taskData.hasLimit) return taskData;
    try {
        const live = await fetchLiveTaskStockLimits(taskData);
        if (live) {
            return Object.assign({}, taskData, {
                maxAllowed: live.maxAllowed,
                realMaxAllowed: live.maxAllowed,
                hasPrevOp: Boolean(live.hasPrevOp || taskData.hasPrevOp),
                prevOpStock: (live.hasPrevOp || taskData.hasPrevOp) ? live.prevOpStock : taskData.prevOpStock,
                _liveFreshStock: live._liveFreshStock || taskData._liveFreshStock || null,
                _liveFreshSklad: live._liveFreshSklad || taskData._liveFreshSklad || null,
                __liveCheckedAt: Date.now()
            });
        }
    } catch (err) {
        console.warn("Грешка при бързо опресняване на наличност:", err);
    }

    const savedVal = inputElem ? inputElem.value : '';
    try {
        await loadTasks(true, true);
        const restoredInput = document.getElementById('qty_' + taskId);
        if (restoredInput && savedVal !== '') restoredInput.value = savedVal;
        const freshTask = globalTasks.find(t => t.id === taskId);
        if (freshTask) return Object.assign({}, freshTask, { __liveCheckedAt: Date.now() });
        return Object.assign({}, taskData, { maxAllowed: 0, realMaxAllowed: 0, prevOpStock: 0, __liveCheckedAt: Date.now() });
    } catch (err) {
        console.warn("Грешка при опресняване на наличност преди отчет:", err);
        return taskData;
    }
}

async function claimCurrentTaskDOM(taskId) {

    if (window.pendingIdleTaskReminder && !window.pendingIdleTaskReminder.read_at) {
        Swal.fire({
            title: 'Внимание!',
            text: 'Първо трябва да потвърдите полученото напомняне!',
            icon: 'warning',
            confirmButtonText: 'ОК',
            confirmButtonColor: '#2563eb',
            allowOutsideClick: false
        });
        return;
    }
    if (window._isClaimingTask) return;

    let taskData = globalTasks.find(t => t.id === taskId);
    if (!taskData || taskData.isBlocked) {
        if (taskData && taskData.isBlocked) {
            Swal.fire('Блокирана задача', 'Липсва наличен материал/заготовка в склада за стартиране на задачата.', 'warning');
        }
        return;
    }

    if (taskData.isTaken || activeTaskId === taskId) {
        activeTaskId = taskId;
        taskData.isTaken = true;
        setTaskFilter('taken');
        requestAnimationFrame(() => {
            let cardEl = document.getElementById('card_' + taskId);
            if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            let qtyInput = document.getElementById('qty_' + taskId);
            if (qtyInput) qtyInput.focus();
        });
        return;
    }

    window._isClaimingTask = true;
    window._lastTaskClaimAt = Date.now();
    window._loadTasksSeq = (window._loadTasksSeq || 0) + 1;

    const claimBtn = document.querySelector('#free_state_' + taskId + ' button');
    const origClaimHtml = claimBtn ? claimBtn.innerHTML : '';
    if (claimBtn) {
        claimBtn.disabled = true;
        claimBtn.innerHTML = '⏳ ПОЕМАНЕ...';
    }

    try {
        if (taskData.hasLimit && navigator.onLine) {
            try {
                const live = await fetchLiveTaskStockLimits(taskData);
                if (live && live.maxAllowed <= 0) {
                    taskData.maxAllowed = 0;
                    taskData.realMaxAllowed = 0;
                    taskData.isBlocked = true;
                    window._isClaimingTask = false;
                    if (typeof renderTasks === 'function') renderTasks(globalTasks);
                    Swal.fire(
                        '🛑 Блокирана задача',
                        `В базата в момента липсва наличен материал/заготовка за „${taskData.name}“ (${taskData.op}). Картата беше обновена.`,
                        'warning'
                    );
                    if (typeof loadTasks === 'function') loadTasks(true, true);
                    return;
                }
                if (live && live.maxAllowed > 0) {
                    taskData.maxAllowed = live.maxAllowed;
                    taskData.realMaxAllowed = live.maxAllowed;
                    if (live.hasPrevOp || taskData.hasPrevOp) {
                        taskData.prevOpStock = live.prevOpStock;
                    }
                }
            } catch (liveErr) {
                console.warn('Live stock check on claim warning:', liveErr);
            }
        }

        if (navigator.vibrate) navigator.vibrate(50);
        const nowIso = new Date().toISOString();
        let existingStartTime = null;
        let alreadyStartedInDb = false;

        if (navigator.onLine) {
            try {
                const { data: recentRows, error: checkErr } = await client
                    .from('otcheti')
                    .select('"Статус", "Време Старт", "Дата", "ID План"')
                    .eq('Оператор', currentOperator)
                    .eq('ID Детайл', taskData.name)
                    .eq('Операция', taskData.op)
                    .order('Дата', { ascending: false })
                    .limit(1);
                if (!checkErr && recentRows && recentRows.length > 0 && recentRows[0]['Статус'] === 'Започната') {
                    const rowPlanStr = (recentRows[0]['ID План'] !== null && recentRows[0]['ID План'] !== undefined)
                        ? String(recentRows[0]['ID План']).trim()
                        : '';
                    const taskPlanStr = (taskData.plan_id !== null && taskData.plan_id !== undefined)
                        ? String(taskData.plan_id).trim()
                        : '';
                    const isSamePlan = (taskPlanStr === '')
                        ? (rowPlanStr === '' || rowPlanStr.toLowerCase() === 'null')
                        : (rowPlanStr === taskPlanStr);
                    if (isSamePlan) {
                        alreadyStartedInDb = true;
                        existingStartTime = recentRows[0]['Време Старт'] || recentRows[0]['Дата'];
                    }
                }
            } catch (checkEx) {
                console.warn('Грешка при проверка на вече започната задача:', checkEx);
            }
        }

        activeTaskId = taskId;
        try {
            const opKey = `${String(taskData.plan_id || '').trim()}|${_norm(taskData.name)}|${_norm(taskData.op)}`;
            window._claimedCardIdByOp = window._claimedCardIdByOp || {};
            window._claimedCardIdByOp[opKey] = taskId;
            const storedMap = JSON.parse(sessionStorage.getItem('mes_claimed_card_by_op') || '{}');
            storedMap[opKey] = taskId;
            sessionStorage.setItem('mes_claimed_card_by_op', JSON.stringify(storedMap));
        } catch (e) {}
        try { localStorage.removeItem('mes_last_task_idle_start'); } catch (e) { }
        window['startTime_' + taskId] = existingStartTime || nowIso;

        if (typeof markTaskClaimedInReminders === 'function') {
            markTaskClaimedInReminders();
        }

        taskData.isTaken = true;
        if (!alreadyStartedInDb) {
            try {
                const res = await client.from('otcheti').insert([{
                    "ID План": taskData.plan_id,
                    "ID Детайл": taskData.name,
                    "Оператор": currentOperator,
                    "Количество": 0,
                    "Операция": taskData.op,
                    "Статус": "Започната",
                    "Дата": nowIso,
                    "Време Старт": window['startTime_' + taskId]
                }]);
                if (res && res.error) console.error("Грешка при сигнал Започната", res.error);
            } catch (insEx) {
                console.error("Грешка при сигнал Започната", insEx);
            }
        }

        window._lastTaskClaimAt = Date.now();

        // Преминаваме директно в таб "Поети задачи", за да виждаме веднага поетата задача в работен режим
        setTaskFilter('taken');

        // Плавно скролваме до поетата задача и фокусираме полето за бройка
        requestAnimationFrame(() => {
            let cardEl = document.getElementById('card_' + taskId);
            if (cardEl) {
                cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            let qtyInput = document.getElementById('qty_' + taskId);
            if (qtyInput) {
                qtyInput.focus();
            }
        });
    } finally {
        window._isClaimingTask = false;
        if (claimBtn) {
            claimBtn.disabled = false;
            claimBtn.innerHTML = origClaimHtml;
        }
    }
}

function keepTaskActiveAfterScrap(taskData, val, startedAt) {
    if (!taskData) return;
    const taskId = taskData.id;
    if (window._submittingTaskIds) window._submittingTaskIds.delete(taskId);
    if (window._draftQtyValues) delete window._draftQtyValues[taskId];
    const qtyEl = document.getElementById('qty_' + taskId);
    if (qtyEl) qtyEl.value = '';
    taskData.isTaken = true;
    taskData.startedAt = startedAt;
    if (taskData.hasLimit) {
        taskData.maxAllowed = Math.max(0, (parseFloat(taskData.maxAllowed) || 0) - (parseFloat(val) || 0));
        if (taskData.realMaxAllowed !== undefined) {
            taskData.realMaxAllowed = Math.max(0, (parseFloat(taskData.realMaxAllowed) || 0) - (parseFloat(val) || 0));
        }
    }
    window['startTime_' + taskId] = startedAt;
    activeTaskId = taskId;
    window._lastTaskClaimAt = Date.now();
    try {
        const opKey = `${String(taskData.plan_id || '').trim()}|${_norm(taskData.name)}|${_norm(taskData.op)}`;
        window._claimedCardIdByOp = window._claimedCardIdByOp || {};
        window._claimedCardIdByOp[opKey] = taskId;
        const storedMap = JSON.parse(sessionStorage.getItem('mes_claimed_card_by_op') || '{}');
        storedMap[opKey] = taskId;
        sessionStorage.setItem('mes_claimed_card_by_op', JSON.stringify(storedMap));
    } catch (e) {}
}

function clearTaskActiveState(taskId) {
    if (window._submittingTaskIds) window._submittingTaskIds.delete(taskId);
    if (window._draftQtyValues) delete window._draftQtyValues[taskId];
    const qtyEl = document.getElementById('qty_' + taskId);
    if (qtyEl) qtyEl.value = '';
    if (Array.isArray(globalTasks)) {
        globalTasks.forEach(t => {
            if (t.id === taskId) {
                t.isTaken = false;
                try {
                    const opKey = `${String(t.plan_id || '').trim()}|${_norm(t.name)}|${_norm(t.op)}`;
                    if (window._claimedCardIdByOp) delete window._claimedCardIdByOp[opKey];
                    const storedMap = JSON.parse(sessionStorage.getItem('mes_claimed_card_by_op') || '{}');
                    if (storedMap[opKey]) {
                        delete storedMap[opKey];
                        sessionStorage.setItem('mes_claimed_card_by_op', JSON.stringify(storedMap));
                    }
                } catch (e) {}
            }
        });
    }
    const remainingTaken = Array.isArray(globalTasks) ? globalTasks.filter(t => t.isTaken && t.id !== taskId) : [];
    activeTaskId = remainingTaken.length > 0 ? remainingTaken[0].id : null;
    return remainingTaken;
}

async function pauseTaskDOM(taskId) {
    if (window._isPausingTask) return;
    if (navigator.vibrate) navigator.vibrate(50);
    window._isPausingTask = true;
    window._loadTasksSeq = (window._loadTasksSeq || 0) + 1;
    try { localStorage.setItem('mes_last_task_idle_start', String(Date.now())); } catch (e) { }

    let taskData = globalTasks.find(t => t.id === taskId);
    const remainingTaken = clearTaskActiveState(taskId);
    if (currentTaskFilter === 'taken' && remainingTaken.length === 0) {
        setTaskFilter('ready');
    } else {
        renderTasks(globalTasks);
    }

    try {
        if (taskData) {
            const res = await client.from('otcheti').insert([{
                "ID План": taskData.plan_id,
                "ID Детайл": taskData.name,
                "Оператор": currentOperator,
                "Количество": 0,
                "Операция": taskData.op,
                "Статус": "Прекъсната",
                "Дата": new Date().toISOString(),
                "Време Старт": window['startTime_' + taskId] || new Date().toISOString()
            }]);
            if (res && res.error) console.error("Грешка при сигнал Прекъсната", res.error);
        }
    } catch (err) {
        console.error("Грешка при сигнал Прекъсната", err);
    } finally {
        window._isPausingTask = false;
    }
}


async function finishTask(taskId, btn) {
    window._submittingTaskIds = window._submittingTaskIds || new Set();
    if (window._submittingTaskIds.has(taskId)) return;
    let taskData = globalTasks.find(t => t.id === taskId);
    let startTime = window['startTime_' + taskId] || (taskData && taskData.startedAt);
    if (startTime) {
        let parsedStart = (typeof window.parseSafeUtcDate === 'function') ? window.parseSafeUtcDate(startTime) : new Date(startTime);
        let diffSeconds = (new Date() - parsedStart) / 1000;
        if (diffSeconds < 5) {
            Swal.fire('⚡ Светкавица!', 'Но все пак нека наистина направим детайлите първо 😊', 'warning');
            return;
        }
    }

    var inputElem = document.getElementById('qty_' + taskId); if (!inputElem) return; var val = parseFloat(inputElem.value);
    if (isNaN(val) || val <= 0) { Swal.fire('Грешка', 'Въведи валидна бройка!', 'error'); return; }
    taskData = globalTasks.find(t => t.id === taskId);
    if (!taskData) return;

    window._submittingTaskIds.add(taskId);
    const submitBtn = btn || document.getElementById('btn_' + taskId);
    const scrapBtn = document.getElementById('btn_scrap_' + taskId);
    const origBtnHtml = submitBtn ? submitBtn.innerHTML : '✅ ОТЧЕТИ';
    const origScrapDisabled = scrapBtn ? scrapBtn.disabled : false;
    const restoreSubmitBtn = () => {
        window._submittingTaskIds.delete(taskId);
        const targets = [btn, document.getElementById('btn_' + taskId)].filter(Boolean);
        targets.forEach(b => {
            b.disabled = false;
            b.innerHTML = origBtnHtml;
        });
        const sb = document.getElementById('btn_scrap_' + taskId);
        if (sb) sb.disabled = origScrapDisabled;
    };
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '⏳ ПРОВЕРКА...';
    }
    if (scrapBtn) scrapBtn.disabled = true;

    try {
        taskData = await refreshTaskStockBeforeSubmit(taskId, taskData, inputElem);
    } catch (e) {
        console.warn('refreshTaskStockBeforeSubmit warning:', e);
    }

    let isDiscrepancyAccepted = false;
    let prevStock = (taskData.hasPrevOp && taskData.prevOpStock !== undefined) ? taskData.prevOpStock : (taskData.maxAllowed || 0);
    let missingQty = Math.max(0, val - (taskData.maxAllowed || 0));

    if (taskData.hasLimit && val > taskData.maxAllowed) {
        const isPrevOpDiscrepancy = Boolean(taskData.hasPrevOp || taskData.prevOpName);
        const prevOpNumStr = taskData.prevOpNum ? `Оп. ${taskData.prevOpNum}` : 'предходната операция';
        const prevOpNameStr = taskData.prevOpName ? ` (${taskData.prevOpName})` : '';

        let descHtml = '';
        if (isPrevOpDiscrepancy) {
            descHtml = `
              На предходната операция <b>(${_escActionHtml(prevOpNumStr)}${_escActionHtml(prevOpNameStr)})</b> са отчетени само <b>${_escActionHtml(prevStock)} бр.</b>
              <br><br>
              Вие отчитате <b style="color:#16a34a; font-size:1.15em;">${_escActionHtml(val)} бр.</b> (липсват <b>${_escActionHtml(missingQty)} бр.</b> от предходната операция).
          `;
        } else {
            descHtml = `
              В системата / склада има налични материали само за <b>${_escActionHtml(taskData.maxAllowed)} бр.</b>
              <br><br>
              Вие отчитате <b style="color:#16a34a; font-size:1.15em;">${_escActionHtml(val)} бр.</b> (надвишаване с <b>${_escActionHtml(missingQty)} бр.</b>).
          `;
        }

        const notifyTargetStr = isPrevOpDiscrepancy
            ? `до колегата на ${prevOpNumStr} и до администратора да си доотчете бройките`
            : `до склада и администратора за незаприходени материали`;

        const warnResult = await Swal.fire({
            title: '⚠️ Внимание',
            html: `
              <div style="font-size:1.02em; line-height:1.5; color:#1e293b; text-align:left; background:#fff7ed; border:1.5px solid #fed7aa; border-radius:10px; padding:14px; margin-bottom:12px;">
                  ${descHtml}
              </div>
              <div style="font-size:1.05em; font-weight:700; color:#0f172a; margin-top:8px;">
                  Имате ли физически всички ${_escActionHtml(val)} бр. пред машината?
              </div>
              <div style="font-size:0.85em; color:#64748b; margin-top:6px;">
                  При потвърждение отчетът се приема веднага, а системата ще изпрати известие ${_escActionHtml(notifyTargetStr)}.
              </div>
          `,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: '👍 Да, детайлите са при мен',
            cancelButtonText: 'Отказ',
            confirmButtonColor: '#ea580c',
            cancelButtonColor: '#94a3b8',
            focusConfirm: true
        });

        if (!warnResult.isConfirmed) { restoreSubmitBtn(); return; }
        isDiscrepancyAccepted = true;
    }

    let shouldProceed = isDiscrepancyAccepted;
    if (!shouldProceed) {
        const confirmResult = await Swal.fire({
            title: 'Сигурен ли си?',
            html: `Ще отчетеш <b style="color:#16a34a; font-size:1.2em;">${val} здрави бройки</b>.`,
            icon: 'question',
            showCancelButton: true,
            confirmButtonColor: '#16a34a',
            confirmButtonText: '🟢 ДА, ПРЕДАЙ',
            cancelButtonText: 'Отказ'
        });
        shouldProceed = confirmResult.isConfirmed;
    }

    if (!shouldProceed) { restoreSubmitBtn(); return; }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = "ЗАПИС...";
    }
    Swal.fire({ title: 'Проверка и Отчитане...', allowOutsideClick: false, didOpen: () => { Swal.showLoading(); } });
    try {
        if (taskData.hasLimit && !isDiscrepancyAccepted) {
            let validation = await validateRealTimeStock(taskData, val, 0, true);
            if (!validation.ok) {
                if (validation.maxAllowed <= 0) {
                    window._submittingTaskIds.delete(taskId);
                    await forceCancelTask(taskId, taskData, "Някой друг вече е отчел всички бройки. Задачата се приключва автоматично.");
                    return;
                } else {
                    throw new Error(`Невъзможно! Докато вие работехте, друг е отчел бройки. Оставащ наличен материал за тази операция: ${validation.maxAllowed} бр.`);
                }
            }
        }

        let startedAt = window['startTime_' + taskId] || (taskData && taskData.startedAt) || new Date().toISOString();
        let inserts = [];
        if (taskData.scrapAllowance && taskData.scrapAllowance > 0 && val > taskData.pureQty) {
            let excess = val - taskData.pureQty;
            let normalQty = taskData.pureQty;
            if (normalQty > 0) {
                inserts.push({ "ID План": taskData.plan_id, "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": normalQty, "Операция": taskData.op, "Статус": "Отчетено", "Дата": new Date().toISOString(), "Време Старт": startedAt });
            }
            inserts.push({ "ID План": "СВРЪХПРОИЗВОДСТВО", "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": excess, "Операция": taskData.op, "Статус": "Отчетено", "Дата": new Date().toISOString(), "Време Старт": startedAt });
        } else {
            inserts.push({ "ID План": taskData.plan_id, "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": val, "Операция": taskData.op, "Статус": "Отчетено", "Дата": new Date().toISOString(), "Време Старт": startedAt });
        }
        let preDiscrepancySnapshot = null;
        if (isDiscrepancyAccepted) {
            try {
                preDiscrepancySnapshot = await fetchFreshStockAndSklad();
            } catch (snapErr) {
                console.warn('Pre-insert stock snapshot error:', snapErr);
            }
            if (!preDiscrepancySnapshot && taskData && taskData._liveFreshStock) {
                preDiscrepancySnapshot = {
                    stockMap: taskData._liveFreshStock,
                    skladMap: taskData._liveFreshSklad || {}
                };
            }
        }
        const { error } = await client.from('otcheti').insert(inserts);
        if (error) throw error;

        if (isDiscrepancyAccepted) {
            await sendDiscrepancyAlerts(taskData, val, prevStock, missingQty, preDiscrepancySnapshot);
        }

        if (typeof autoResolveAndonForTask === 'function') {
            try {
                await autoResolveAndonForTask(taskData, val);
            } catch (andonErr) {
                console.warn('autoResolveAndonForTask warning:', andonErr);
            }
        }
        addLogToHistory('ГОТОВО', val, taskId);
        window._submittingTaskIds.delete(taskId);
        const remainingTaken = clearTaskActiveState(taskId);
        if (remainingTaken.length === 0) {
            setTaskFilter('ready');
        } else if (typeof renderTasks === 'function') {
            renderTasks(globalTasks);
        }
        try { localStorage.setItem('mes_last_task_idle_start', String(Date.now())); } catch (e) { }
        const bgRefreshPromise = loadTasks(true, true);
        Swal.fire({ icon: 'success', title: 'Браво!', text: 'Отчетени: ' + val + ' бр.', timer: 1200, showConfirmButton: false }).then(() => {
            if (currentTaskFilter === 'taken' && (!Array.isArray(globalTasks) || !globalTasks.some(t => t.isTaken))) {
                setTaskFilter('ready');
            }
            return bgRefreshPromise;
        });
    } catch (err) {
        const errMsg = (err && err.message) ? String(err.message) : String(err || '');
        if (!navigator.onLine || errMsg.includes('Failed to fetch') || errMsg.includes('NetworkError') || errMsg.includes('fetch')) {
            let startedAt = window['startTime_' + taskId] || (taskData && taskData.startedAt) || new Date().toISOString();
            let inserts = [];
            if (taskData.scrapAllowance && taskData.scrapAllowance > 0 && val > taskData.pureQty) {
                let excess = val - taskData.pureQty;
                let normalQty = taskData.pureQty;
                if (normalQty > 0) {
                    inserts.push({ "ID План": taskData.plan_id, "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": normalQty, "Операция": taskData.op, "Статус": "Отчетено", "Дата": new Date().toISOString(), "Време Старт": startedAt });
                }
                inserts.push({ "ID План": "СВРЪХПРОИЗВОДСТВО", "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": excess, "Операция": taskData.op, "Статус": "Отчетено", "Дата": new Date().toISOString(), "Време Старт": startedAt });
            } else {
                inserts.push({ "ID План": taskData.plan_id, "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": val, "Операция": taskData.op, "Статус": "Отчетено", "Дата": new Date().toISOString(), "Време Старт": startedAt });
            }
            if (taskData.hasLimit) { taskData.maxAllowed -= val; if (taskData.maxAllowed < 0) taskData.maxAllowed = 0; }
            restoreSubmitBtn();
            saveToOfflineQueue(inserts, taskId, 'Отчетени: ' + val + ' бр.');
        } else {
            Swal.fire('❌ Грешка при запис', err.message, 'error');
            restoreSubmitBtn();
        }
    }
}

async function sendDiscrepancyAlerts(taskData, val, prevStock, missingQty, preSnapshot = null) {
    try {
        const isPrevOp = Boolean(taskData.hasPrevOp || taskData.prevOpName);
        const curOpNum = taskData.opNum ? `Оп. ${taskData.opNum}` : taskData.op;

        let targetOpNum = '';
        let targetOpName = '';
        let targetMachine = 'Обща';
        let targetOperator = '';
        let targetPart = taskData.name;
        let reasonsText = '';

        let intermediateOp = null;
        let rootOrigin = null;

        // Презареждаме актуалния инвентар след записа за общия кеш, но анализираме дефицита спрямо снимката ПРЕДИ записа (за да не губим разликата при изравняване на 0 или GREATEST(0, ...) в sklad)
        let evalCtx = null;
        try {
            const postSnap = await fetchFreshStockAndSklad();
            if (postSnap && postSnap.stockMap) {
                window.globalPhysicalStock = postSnap.stockMap;
            }
            if (preSnapshot && preSnapshot.stockMap) {
                evalCtx = {
                    stockMap: preSnapshot.stockMap,
                    skladMap: preSnapshot.skladMap || {},
                    reportedQty: val,
                    afterDeduction: false
                };
            } else if (postSnap && postSnap.stockMap) {
                evalCtx = {
                    stockMap: postSnap.stockMap,
                    skladMap: postSnap.skladMap || {},
                    reportedQty: 0,
                    afterDeduction: true
                };
            }
        } catch (invRefreshErr) {
            console.warn('Could not refresh inventory in sendDiscrepancyAlerts:', invRefreshErr);
            if (preSnapshot && preSnapshot.stockMap) {
                evalCtx = {
                    stockMap: preSnapshot.stockMap,
                    skladMap: preSnapshot.skladMap || {},
                    reportedQty: val,
                    afterDeduction: false
                };
            }
        }

        const myMachine = (currentMachine && currentMachine !== 'ВСИЧКИ') ? currentMachine : (taskData.machine || 'Обща');
        const createdAtIso = new Date().toISOString();
        const opEmail = (typeof currentEmail !== 'undefined' && currentEmail) ? currentEmail : ((typeof currentOperator !== 'undefined' && currentOperator) ? currentOperator : '');

        const traceRes = (typeof window.traceAllDeficitOrigins === 'function')
            ? window.traceAllDeficitOrigins(taskData.name, taskData.opNum, taskData.op, missingQty, evalCtx)
            : { branches: [], parentTailOps: [] };
        const branches = Array.isArray(traceRes.branches) ? traceRes.branches : [];
        const parentTailOps = Array.isArray(traceRes.parentTailOps) ? traceRes.parentTailOps : [];

        if (branches.length > 0) {
            let existingPending = [];
            try {
                const { data: exData } = await client
                    .from('material_requests')
                    .select('id, target_part, target_op_num, target_machine, notes')
                    .eq('status', 'Чакаща')
                    .order('created_at', { ascending: false })
                    .limit(200);
                existingPending = exData || [];
            } catch (e) {}

            const findExistingPending = (tPartStr, tOpNumStr) => {
                const pN = normalizeStr(tPartStr || '');
                const oS = String(tOpNumStr || '').trim();
                return existingPending.find(ep => {
                    let en = {};
                    try { en = JSON.parse(ep.notes || '{}'); } catch (e) {}
                    if (!en || en.type !== 'discrepancy' || en.phase === 'waiting_sibling_branches') return false;
                    const epPart = normalizeStr(en.target_part || ep.target_part || '');
                    const epOp = String(en.target_op_num || ep.target_op_num || '').trim();
                    return epPart === pN && (!oS || !epOp || epOp === oS);
                });
            };

            const hasParentBarrier = (branches.length > 1) && parentTailOps.length > 0;
            const cascadeGroupId = hasParentBarrier ? ('grp_' + Date.now() + '_' + Math.floor(Math.random() * 1000)) : null;
            const waitForExistingKeys = [];
            const missingChildLabels = [];

            for (let bIdx = 0; bIdx < branches.length; bIdx++) {
                const br = branches[bIdx];
                const bMissingQty = br.deficitQty > 0 ? br.deficitQty : missingQty;
                const bRole = hasParentBarrier ? 'child_branch' : null;
                const bChain = Array.isArray(br.chain) ? br.chain : [];
                const chainInfo = bChain.length > 0 ? ` [Верига: ${bChain.join(' ⬅️ ')}]` : '';

                let bTargetPart = br.rootPart || taskData.name;
                let bTargetOpNum = br.rootOpNum ? String(br.rootOpNum) : '';
                let bTargetOpName = br.rootOpName || '';
                let bTargetMachine = br.rootMachine || 'Обща';
                let bPhase = 'standard';
                let bRemainingOps = [];
                let bReasons = '';
                let bUpstreamOp = null;

                if (br.isAnomaly && br.anomaly && br.anomaly.upstreamOp) {
                    bPhase = 'spot_audit_pending';
                    bUpstreamOp = br.anomaly.upstreamOp;
                    bRemainingOps = Array.isArray(br.cascadeOps) && br.cascadeOps.length > 0
                        ? br.cascadeOps
                        : (br.anomaly.intermediateOps || []);
                    bReasons = `Разминаване: отчетени ${val} бр. за ${taskData.name} на ${curOpNum} (${taskData.op}). Стартирана автоматична ревизия на ${bTargetPart} Оп. ${bTargetOpNum} (${bTargetOpName}) на ${bTargetMachine}.${chainInfo}`;
                } else if (!br.isRaw && Array.isArray(br.cascadeOps) && br.cascadeOps.length > 0) {
                    const firstStep = br.cascadeOps[0];
                    bPhase = 'reconciliation_cascade';
                    bRemainingOps = br.cascadeOps.slice(1);
                    bTargetPart = firstStep.part || bTargetPart;
                    bTargetOpNum = firstStep.opNum ? String(firstStep.opNum) : bTargetOpNum;
                    bTargetOpName = firstStep.opName || bTargetOpName;
                    bTargetMachine = firstStep.machine || bTargetMachine;
                    bReasons = `Разминаване в отчетите: ${currentOperator} отчете ${val} бр. за ${taskData.name} на ${curOpNum} (${taskData.op}). Липсва отчет за ${bTargetPart} Оп. ${bTargetOpNum} (${bTargetOpName}) на ${bTargetMachine} (${firstStep.missingQty || bMissingQty} бр.).${chainInfo}`;
                } else {
                    bPhase = 'standard';
                    bReasons = `Разминаване в материали/компоненти: отчетени ${val} бр. за ${taskData.name} на ${curOpNum} (${taskData.op}). Липсва ${bTargetPart} (${bTargetOpName || 'Склад'}) — ${bMissingQty} бр.${chainInfo}`;
                }

                missingChildLabels.push(`${bTargetPart}${bTargetOpNum ? ' (Оп. ' + bTargetOpNum + ')' : ''}`);

                const duplicateReq = findExistingPending(bTargetPart, bTargetOpNum);
                if (duplicateReq) {
                    if (hasParentBarrier) {
                        waitForExistingKeys.push({ part: bTargetPart, opNum: bTargetOpNum });
                    }
                    continue;
                }

                if (br.isAnomaly && bUpstreamOp) {
                    try {
                        const spotData = {
                            target_machine: bTargetMachine,
                            target_worker: null,
                            part_code: bTargetPart,
                            operation: bTargetOpName,
                            expected_qty: bUpstreamOp.availStock || 0,
                            status: 'PENDING',
                            created_at: createdAtIso,
                            notes: JSON.stringify({
                                type: 'auto_deficit_check',
                                reported_part: taskData.name,
                                audit_target_part: bTargetPart,
                                reported_op_num: taskData.opNum,
                                reported_op_name: taskData.op,
                                reported_qty: val,
                                reported_machine: myMachine,
                                prev_op_stock: prevStock,
                                missing_qty: bMissingQty,
                                parent_missing_qty: missingQty,
                                upstream_op_num: bUpstreamOp.opNum,
                                upstream_op_name: bUpstreamOp.opName,
                                upstream_machine: bUpstreamOp.machine,
                                upstream_expected_qty: bUpstreamOp.availStock || 0,
                                intermediate_ops: bRemainingOps
                            })
                        };
                        await client.from('spot_audits').insert([spotData]);
                    } catch (sErr) {
                        console.warn('spot_audits insert error:', sErr);
                    }
                }

                const stepMissingQty = (bPhase === 'reconciliation_cascade' && br.cascadeOps && br.cascadeOps[0] && br.cascadeOps[0].missingQty)
                    ? br.cascadeOps[0].missingQty
                    : bMissingQty;

                const branchReqData = {
                    task_id: taskData.id + (branches.length > 1 ? `_b${bIdx}` : ''),
                    part_name: taskData.name,
                    op_name: taskData.op,
                    machine: myMachine,
                    operator: currentOperator,
                    operator_email: opEmail,
                    reasons: bReasons,
                    target_part: bTargetPart,
                    target_op_num: bTargetOpNum || null,
                    target_op_name: bTargetOpName,
                    target_machine: bTargetMachine,
                    status: 'Чакаща',
                    created_at: createdAtIso,
                    notes: JSON.stringify({
                        type: 'discrepancy',
                        phase: bPhase,
                        cascade_group_id: cascadeGroupId,
                        branch_role: bRole,
                        is_prev_op: isPrevOp,
                        reported_by_part: taskData.name,
                        reported_qty: val,
                        prev_qty: prevStock,
                        upstream_expected_qty: bUpstreamOp ? (bUpstreamOp.availStock || 0) : null,
                        missing_qty: stepMissingQty,
                        reported_by_operator: currentOperator,
                        reported_by_op_num: taskData.opNum,
                        reported_by_op_name: taskData.op,
                        reported_machine: myMachine,
                        target_part: bTargetPart,
                        target_machine: bTargetMachine,
                        target_op_num: bTargetOpNum || null,
                        target_op_name: bTargetOpName,
                        target_operator: `Колега на ${bTargetMachine}`,
                        upstream_op_num: bUpstreamOp ? bUpstreamOp.opNum : null,
                        upstream_op_name: bUpstreamOp ? bUpstreamOp.opName : null,
                        upstream_machine: bUpstreamOp ? bUpstreamOp.machine : null,
                        intermediate_ops: br.isAnomaly ? bRemainingOps : [],
                        remaining_cascade_ops: br.isAnomaly ? [] : bRemainingOps,
                        chain: bChain
                    })
                };

                const resBr = await client.from('material_requests').insert([branchReqData]);
                if (resBr.error) {
                    console.warn('material_requests discrepancy branch insert error:', resBr.error);
                }

                const msgTitle = `🔔 Липсващи отчетени заготовки (${bTargetPart})`;
                const msgBody = `Операторът ${currentOperator} на ${curOpNum} (${taskData.op}) отчете ${val} бр. за ${taskData.name}, но в системата липсват ${stepMissingQty} бр. за ${bTargetPart} от вашето работно място (${bTargetMachine}${bTargetOpNum ? ' / Оп. ' + bTargetOpNum : ''}). Моля, доотчетете си изработените детайли!`;
                await client.from('chekiraniya').insert([{
                    "Име": "СИСТЕМА",
                    "Имейл": "СИСТЕМА",
                    "Действие": "Съобщение",
                    "Време": createdAtIso,
                    "Локация": "ALL",
                    "Бележка": msgTitle + "|||" + msgBody
                }]);
            }

            if (hasParentBarrier) {
                const firstParentOp = parentTailOps[0];
                const barrierReasons = `⏳ Изчаква доотчитане на вложените компоненти (${missingChildLabels.join(', ')}), след което ще се отвори доотчитане за ${firstParentOp.part} Оп. ${firstParentOp.opNum} (${firstParentOp.opName}).`;
                const barrierData = {
                    task_id: taskData.id + '_barrier',
                    part_name: taskData.name,
                    op_name: taskData.op,
                    machine: myMachine,
                    operator: currentOperator,
                    operator_email: opEmail,
                    reasons: barrierReasons,
                    target_part: firstParentOp.part || taskData.name,
                    target_op_num: String(firstParentOp.opNum || ''),
                    target_op_name: firstParentOp.opName || '',
                    target_machine: firstParentOp.machine || 'Обща',
                    status: 'Чакаща',
                    created_at: createdAtIso,
                    notes: JSON.stringify({
                        type: 'discrepancy',
                        phase: 'waiting_sibling_branches',
                        cascade_group_id: cascadeGroupId,
                        branch_role: 'parent_barrier',
                        wait_for_existing_keys: waitForExistingKeys,
                        parent_tail_ops: parentTailOps,
                        reported_by_part: taskData.name,
                        reported_qty: val,
                        missing_qty: firstParentOp.missingQty || missingQty,
                        reported_by_operator: currentOperator,
                        reported_by_op_num: taskData.opNum,
                        reported_by_op_name: taskData.op,
                        reported_machine: myMachine,
                        target_part: firstParentOp.part || taskData.name,
                        target_op_num: firstParentOp.opNum,
                        target_op_name: firstParentOp.opName,
                        target_machine: firstParentOp.machine || 'Обща'
                    })
                };
                const resBar = await client.from('material_requests').insert([barrierData]);
                if (resBar.error) {
                    console.warn('material_requests barrier insert error:', resBar.error);
                }
            }

            return;
        }

        if (typeof window.traceRootDeficitOrigin === 'function') {
            rootOrigin = window.traceRootDeficitOrigin(taskData.name, taskData.opNum, taskData.op, missingQty, new Set(), false, evalCtx);
        }

        if (rootOrigin && rootOrigin.isAnomaly) {
            // СКАЧЕНИ СЪДОВЕ: Установен останал буфер нагоре по маршрута на същия детайл
            targetPart = rootOrigin.rootPart;
            targetOpNum = rootOrigin.rootOpNum ? String(rootOrigin.rootOpNum) : '';
            targetOpName = rootOrigin.rootOpName || '';
            targetMachine = rootOrigin.rootMachine || 'Обща';
            targetOperator = `Колега на ${targetMachine}`;
            intermediateOp = rootOrigin.intermediate;

            let chainInfo = (rootOrigin.chain && rootOrigin.chain.length > 0) ? ` [Верига: ${rootOrigin.chain.join(' ⬅️ ')}]` : '';
            reasonsText = `Разминаване: отчетени ${val} бр. за ${taskData.name} на ${curOpNum} (${taskData.op}). В склада стои дефицит от -${missingQty} бр. Стартирана автоматична ревизия на Оп. ${targetOpNum} (${targetOpName}) на ${targetMachine}.${chainInfo}`;

            // Създаваме автоматична ревизия (Spot Audit) към машината на Оп. 10 / буферната операция
            try {
                const auditTargetPart = (rootOrigin.isChild && rootOrigin.rootPart) ? rootOrigin.rootPart : taskData.name;
                const spotData = {
                    target_machine: targetMachine,
                    target_worker: null,
                    part_code: auditTargetPart,
                    operation: targetOpName,
                    expected_qty: rootOrigin.anomaly.upstreamOp.availStock,
                    status: 'PENDING',
                    created_at: new Date().toISOString(),
                    notes: JSON.stringify({
                        type: 'auto_deficit_check',
                        reported_part: taskData.name,
                        audit_target_part: auditTargetPart,
                        reported_op_num: taskData.opNum,
                        reported_op_name: taskData.op,
                        reported_qty: val,
                        reported_machine: (currentMachine && currentMachine !== 'ВСИЧКИ') ? currentMachine : (taskData.machine || 'Обща'),
                        prev_op_stock: prevStock,
                        missing_qty: (rootOrigin.isChild && rootOrigin.anomaly && rootOrigin.anomaly.missingQty) ? rootOrigin.anomaly.missingQty : missingQty,
                        parent_missing_qty: missingQty,
                        child_multiplier: rootOrigin.multiplier || 1,
                        upstream_op_num: rootOrigin.anomaly.upstreamOp.opNum,
                        upstream_op_name: rootOrigin.anomaly.upstreamOp.opName,
                        upstream_machine: rootOrigin.anomaly.upstreamOp.machine,
                        upstream_expected_qty: rootOrigin.anomaly.upstreamOp.availStock,
                        intermediate_ops: rootOrigin.intermediateOps
                    })
                };
                await client.from('spot_audits').insert([spotData]);
            } catch (sErr) {
                console.warn('spot_audits insert error:', sErr);
            }

        } else if (rootOrigin) {
            targetPart = rootOrigin.rootPart;
            targetOpNum = rootOrigin.rootOpNum ? String(rootOrigin.rootOpNum) : '';
            targetOpName = rootOrigin.rootOpName || '';
            targetMachine = rootOrigin.rootMachine || 'Обща';
            targetOperator = `Колега на ${targetMachine}`;
            intermediateOp = rootOrigin.intermediate || (isPrevOp ? {
                part: taskData.name,
                opNum: taskData.prevOpNum,
                opName: taskData.prevOpName,
                machine: taskData.prevMachine
            } : null);

            let chainInfo = (rootOrigin.chain && rootOrigin.chain.length > 0) ? ` [Верига: ${rootOrigin.chain.join(' ⬅️ ')}]` : '';
            let intermTxt = (intermediateOp && intermediateOp.part !== targetPart)
                ? ` (преминало през Оп. ${intermediateOp.opNum} ${intermediateOp.opName} без заприходени ${targetPart})`
                : '';

            const reportedMissingQty = (rootOrigin.isChild && rootOrigin.deficitQty > 0) ? rootOrigin.deficitQty : missingQty;
            reasonsText = `Разминаване: отчетени ${val} бр. за ${taskData.name} на ${curOpNum} (${taskData.op}). Липсват ${reportedMissingQty} бр. от източник ${targetPart} на ${targetMachine}${targetOpNum ? ' (Оп. ' + targetOpNum + ')' : ''}${intermTxt}.${chainInfo}`;
        } else if (isPrevOp) {
            targetPart = taskData.name;
            targetOpNum = taskData.prevOpNum ? String(taskData.prevOpNum) : '';
            targetOpName = taskData.prevOpName || '';
            targetMachine = taskData.prevMachine || 'Обща';
            targetOperator = taskData.prevOperator || ('Колега от ' + (targetOpNum ? 'Оп. ' + targetOpNum : 'предходна операция'));
            reasonsText = `Разминаване: отчетени ${val} бр., липсват ${missingQty} бр. от предходна операция (${targetOpNum ? 'Оп. ' + targetOpNum + ' ' : ''}${targetOpName})`;
        } else if (taskData.itemsToFetch && taskData.itemsToFetch.length > 0) {
            // Търсим кой точно компонент от BOM не достига (с най-голям дефицит)
            const defList = taskData.itemsToFetch
                .filter(it => it.avail !== undefined && it.avail < (val * (it.qty || 1)))
                .sort((a, b) => ((a.avail || 0) / (a.qty || 1)) - ((b.avail || 0) / (b.qty || 1)));
            let deficientItem = defList[0] || taskData.itemsToFetch[0];
            targetPart = deficientItem.code;

            let cNorm = normalizeStr(deficientItem.code);
            let childRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[cNorm]) ? globalRoutesByDetail[cNorm] : [];
            if (childRoutes.length > 0) {
                let lastChildOp = childRoutes[childRoutes.length - 1];
                targetOpNum = String(lastChildOp['№ Операция'] || '10');
                targetOpName = lastChildOp['Име на операция'] || 'Склад Готови Детайли';
                targetMachine = lastChildOp['Машина'] || (deficientItem.loc || 'Обща');
                targetOperator = `Колега на ${targetMachine}`;
            } else {
                targetOpNum = (deficientItem.type === 'материал') ? 'Склад' : 'Готов продукт';
                targetOpName = (deficientItem.type === 'материал') ? 'Склад Материали' : (deficientItem.loc || 'Склад Готови Детайли');
                targetMachine = (deficientItem.type === 'материал') ? 'Склад' : (deficientItem.loc || 'Склад');
                targetOperator = 'Склад / Администратор';
            }
            reasonsText = `Разминаване в компоненти: отчетени ${val} бр. за ${taskData.name}, но заготовка/компонент ${targetPart} има само ${deficientItem.avail || 0} бр. (липсват ${missingQty} бр.)`;
        } else {
            targetPart = taskData.name;
            targetOpNum = 'Склад';
            targetOpName = 'Склад Материали';
            targetMachine = 'Склад';
            targetOperator = 'Склад / Администратор';
            reasonsText = `Разминаване в материали: отчетени ${val} бр., в склада са заприходени само ${taskData.maxAllowed || 0} бр. (липсват ${missingQty} бр.)`;
        }

        // 1. Запис в material_requests за цеховия Andon банер и известие в Админ панела
        const reqData = {
            task_id: taskData.id,
            part_name: taskData.name,
            op_name: taskData.op,
            machine: myMachine,
            operator: currentOperator,
            operator_email: (typeof currentEmail !== 'undefined' && currentEmail) ? currentEmail : ((typeof currentOperator !== 'undefined' && currentOperator) ? currentOperator : ''),
            reasons: reasonsText,
            target_part: targetPart,
            target_op_num: targetOpNum,
            target_op_name: targetOpName,
            target_machine: targetMachine,
            status: 'Чакаща',
            created_at: new Date().toISOString(),
            notes: JSON.stringify({
                type: 'discrepancy',
                phase: (rootOrigin && rootOrigin.isAnomaly) ? 'spot_audit_pending' : 'standard',
                is_prev_op: isPrevOp,
                reported_by_part: taskData.name,
                reported_qty: val,
                prev_qty: prevStock,
                upstream_expected_qty: (rootOrigin && rootOrigin.isAnomaly) ? (rootOrigin.anomaly.upstreamOp.availStock || 0) : null,
                missing_qty: (rootOrigin && rootOrigin.isChild && rootOrigin.deficitQty > 0) ? rootOrigin.deficitQty : missingQty,
                reported_by_operator: currentOperator,
                reported_by_op_num: taskData.opNum,
                reported_by_op_name: taskData.op,
                reported_machine: myMachine,
                target_part: targetPart,
                target_machine: targetMachine,
                target_op_num: targetOpNum,
                target_op_name: targetOpName,
                target_operator: targetOperator,
                upstream_op_num: (rootOrigin && rootOrigin.isAnomaly) ? rootOrigin.anomaly.upstreamOp.opNum : null,
                upstream_op_name: (rootOrigin && rootOrigin.isAnomaly) ? rootOrigin.anomaly.upstreamOp.opName : null,
                upstream_machine: (rootOrigin && rootOrigin.isAnomaly) ? rootOrigin.anomaly.upstreamOp.machine : null,
                intermediate_ops: (rootOrigin && rootOrigin.isAnomaly) ? rootOrigin.intermediateOps : [],
                intermediate_part: intermediateOp ? intermediateOp.part : null,
                intermediate_op_num: intermediateOp ? intermediateOp.opNum : null,
                intermediate_op_name: intermediateOp ? intermediateOp.opName : null,
                intermediate_machine: intermediateOp ? intermediateOp.machine : null,
                chain: rootOrigin ? rootOrigin.chain : []
            })
        };

        const res1 = await client.from('material_requests').insert([reqData]);
        if (res1.error) {
            console.warn('material_requests discrepancy insert error:', res1.error);
        }

        // 2. Лично известие в chekiraniya
        let targetEmail = 'ALL';
        try {
            const escapedPrevOp = taskData.prevOperator ? _escapeActionIlike(taskData.prevOperator) : '';
            if (isPrevOp && escapedPrevOp) {
                const { data: pData } = await client.from('personal').select('Имейл').ilike('Име', `%${escapedPrevOp}%`).limit(1);
                if (pData && pData.length > 0 && pData[0]['Имейл']) {
                    targetEmail = pData[0]['Имейл'].trim().toLowerCase();
                }
            }
        } catch (e) { }

        const msgTitle = rootOrigin
            ? `🔔 Липсващи отчетени заготовки (${targetPart})`
            : (isPrevOp ? `🔔 Липсващи отчетени бройки (${taskData.name})` : `🔔 Липсващи заприходени компоненти (${targetPart})`);




        const msgBody = rootOrigin
            ? `Операторът ${currentOperator} на ${curOpNum} (${taskData.op}) отчете ${val} бр. за ${taskData.name}, но в системата липсват ${missingQty} бр. заготовки ${targetPart} от вашето работно място (${targetMachine}${targetOpNum ? ' / Оп. ' + targetOpNum : ''}). Моля, доотчетете си изработените заготовки!`
            : (isPrevOp
                ? `Колегата ${currentOperator} на ${curOpNum} (${taskData.op}) отчете ${val} бр., но от вас на ${targetOpNum ? 'Оп. ' + targetOpNum : 'предходна оп.'} са записани само ${prevStock} бр. (липсват ${missingQty} бр.). Моля, доотчетете си бройките!`
                : `Операторът ${currentOperator} на ${curOpNum} (${taskData.op}) за ${taskData.name} отчете ${val} бр., но от детайл/компонент ${targetPart} има само ${prevStock} бр. (липсват ${missingQty} бр.). Моля, проверете и доотчетете/заприходете!`);








        await client.from('chekiraniya').insert([{
            "Име": "СИСТЕМА",
            "Имейл": "СИСТЕМА",
            "Действие": "Съобщение",
            "Време": new Date().toISOString(),
            "Локация": targetEmail,
            "Бележка": msgTitle + "|||" + msgBody
        }]);


        if (intermediateOp && intermediateOp.part !== targetPart) {
            try {
                let intermEmail = 'ALL';
                const escapedPrevOp = taskData.prevOperator ? _escapeActionIlike(taskData.prevOperator) : '';
                if (escapedPrevOp) {
                    const { data: pData } = await client.from('personal').select('Имейл').ilike('Име', `%${escapedPrevOp}%`).limit(1);
                    if (pData && pData.length > 0 && pData[0]['Имейл']) intermEmail = pData[0]['Имейл'].trim().toLowerCase();
                }
                const intermTitle = `ℹ️ Инфо: Транзитни бройки за ${taskData.name}`;
                const intermBody = `През вашето работно място (${intermediateOp.machine || ''} / Оп. ${intermediateOp.opNum || ''} ${intermediateOp.opName || ''}) са преминали ${missingQty} бр. към ${taskData.op}. Тъй като заготовката ${targetPart} липсваше на склад, сигналът за доотчитане е насочен към първоизточника: ${targetMachine}.`;
                await client.from('chekiraniya').insert([{
                    "Име": "СИСТЕМА",
                    "Имейл": "СИСТЕМА",
                    "Действие": "Съобщение",
                    "Време": new Date().toISOString(),
                    "Локация": intermEmail,
                    "Бележка": intermTitle + "|||" + intermBody
                }]);

            } catch (e) { }
        }




    } catch (err) {
        console.error('Грешка при изпращане на сигнали за разминаване:', err);
    }
}

async function reportScrap(taskId, btn) {
    window._submittingTaskIds = window._submittingTaskIds || new Set();
    if (window._submittingTaskIds.has(taskId)) return;
    var inputElem = document.getElementById('qty_' + taskId); if (!inputElem) return; var val = parseFloat(inputElem.value);
    if (isNaN(val) || val <= 0) { Swal.fire('Грешка', 'Въведи валидна бройка!', 'error'); return; }
    let taskData = globalTasks.find(t => t.id === taskId);
    if (!taskData) return;

    window._submittingTaskIds.add(taskId);
    const scrapBtn = btn || document.getElementById('btn_scrap_' + taskId);
    const finishBtn = document.getElementById('btn_' + taskId);
    const origScrapHtml = scrapBtn ? scrapBtn.innerHTML : 'БРАК';
    const origFinishDisabled = finishBtn ? finishBtn.disabled : false;
    const restoreScrapBtn = () => {
        window._submittingTaskIds.delete(taskId);
        const targets = [btn, document.getElementById('btn_scrap_' + taskId)].filter(Boolean);
        targets.forEach(b => {
            b.disabled = false;
            b.innerHTML = origScrapHtml;
        });
        const fb = document.getElementById('btn_' + taskId);
        if (fb) fb.disabled = origFinishDisabled;
    };
    if (scrapBtn) {
        scrapBtn.disabled = true;
        scrapBtn.innerHTML = '⏳...';
    }
    if (finishBtn) finishBtn.disabled = true;

    try {
        taskData = await refreshTaskStockBeforeSubmit(taskId, taskData, inputElem);
    } catch (e) {
        console.warn('refreshTaskStockBeforeSubmit scrap warning:', e);
    }

    let isDiscrepancyAccepted = false;
    let prevStock = (taskData.hasPrevOp && taskData.prevOpStock !== undefined) ? taskData.prevOpStock : (taskData.maxAllowed || 0);
    let missingQty = Math.max(0, val - (taskData.maxAllowed || 0));

    if (taskData.hasLimit && val > taskData.maxAllowed) {
        const isPrevOpDiscrepancy = Boolean(taskData.hasPrevOp || taskData.prevOpName);
        const prevOpNumStr = taskData.prevOpNum ? ('Оп. ' + taskData.prevOpNum) : 'предходната операция';
        const prevOpNameStr = taskData.prevOpName ? (' (' + taskData.prevOpName + ')') : '';

        let descHtml = '';
        if (isPrevOpDiscrepancy) {
            descHtml = `
              На предходната операция <b>(${_escActionHtml(prevOpNumStr)}${_escActionHtml(prevOpNameStr)})</b> са отчетени само <b>${_escActionHtml(prevStock)} бр.</b>
              <br><br>
              Вие бракувате <b style="color:#ef4444; font-size:1.15em;">${_escActionHtml(val)} бр.</b> (липсват <b>${_escActionHtml(missingQty)} бр.</b> от предходната операция).
          `;
        } else {
            descHtml = `
              В системата / склада има налични материали само за <b>${_escActionHtml(taskData.maxAllowed)} бр.</b>
              <br><br>
              Вие бракувате <b style="color:#ef4444; font-size:1.15em;">${_escActionHtml(val)} бр.</b> (надвишаване с <b>${_escActionHtml(missingQty)} бр.</b>).
          `;
        }

        const notifyTargetStr = isPrevOpDiscrepancy
            ? ('до колегата на ' + prevOpNumStr + ' и до администратора да си доотчете бройките')
            : 'до склада и администратора за незаприходени материали';

        const warnResult = await Swal.fire({
            title: '⚠️ Разминаване в наличността при Брак',
            html: `
              <div style="font-size:1.02em; line-height:1.5; color:#1e293b; text-align:left; background:#fff7ed; border:1.5px solid #fed7aa; border-radius:10px; padding:14px; margin-bottom:12px;">
                  ${descHtml}
              </div>
              <div style="font-size:1.05em; font-weight:700; color:#0f172a; margin-top:8px;">
                  Имате ли физически пред машината тези бракувани ${_escActionHtml(val)} бр.?
              </div>
              <div style="font-size:0.85em; color:#64748b; margin-top:6px;">
                  При потвърждение бракът се отразява веднага, а системата ще изпрати известие ${_escActionHtml(notifyTargetStr)}.
              </div>
          `,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: '🗑️ Да, бракувай детайлите',
            cancelButtonText: 'Отказ',
            confirmButtonColor: '#ea580c',
            cancelButtonColor: '#94a3b8',
            focusConfirm: true
        });

        if (!warnResult.isConfirmed) { restoreScrapBtn(); return; }
        isDiscrepancyAccepted = true;
    }

    const taskNameRaw = String(taskData.name || '').trim();
    const taskNameNorm = _norm(taskNameRaw);
    const taskOpLower = String(taskData.op || '').trim().toLowerCase();
    const nomMatch = (typeof globalNomData !== 'undefined' && Array.isArray(globalNomData))
        ? globalNomData.find(n => _norm(n['ID Детайл']) === taskNameNorm || _norm(n['Вътрешно име']) === taskNameNorm)
        : null;
    const isResolverItem = taskNameRaw.includes('#')
        || Boolean(nomMatch && String(nomMatch['Тип'] || '').toLowerCase().includes('резолвер'));
    const isAssemblyOp = /зарежд|хонинг|сглоб|измерв|залеп|залив|печен|баланс|тест|окачеств|маркир/.test(taskOpLower);

    if (isResolverItem || isAssemblyOp) {
        const candidateParentNorms = new Set([taskNameNorm]);
        if (nomMatch && nomMatch['ID Детайл']) candidateParentNorms.add(_norm(nomMatch['ID Детайл']));
        const bomList = (typeof globalBomData !== 'undefined' && Array.isArray(globalBomData)) ? globalBomData : [];
        const curOpNum = parseFloat(taskData.opNum) || 0;
        let children = bomList.filter(b => {
            if (!candidateParentNorms.has(_norm(b['ID Родител']))) return false;
            const bomOp = b['Влага се на Оп. №'] ? (parseFloat(b['Влага се на Оп. №']) || 0) : 0;
            return !(curOpNum > 0 && bomOp > 0 && bomOp > curOpNum);
        });
        if (taskData.isProba && taskData.probaId) {
            try {
                const { data: probaComps } = await client
                    .from('probi_components')
                    .select('part_code, parent_part_code, qty_per_unit, is_new, custom_routes')
                    .eq('proba_id', taskData.probaId);
                if (Array.isArray(probaComps) && probaComps.length > 0) {
                    const probaMap = {};
                    probaComps.forEach(pc => { probaMap[_norm(pc.part_code)] = pc; });
                    children = children.map(c => {
                        const matched = probaMap[_norm(c['ID Компонент'])];
                        return matched ? { ...c, _probaCustomRoutes: matched.is_new ? matched.custom_routes : null } : c;
                    });
                    probaComps
                        .filter(pc => pc.parent_part_code && candidateParentNorms.has(_norm(pc.parent_part_code)))
                        .forEach(pc => {
                            const pcNorm = _norm(pc.part_code);
                            if (!children.some(ex => _norm(ex['ID Компонент']) === pcNorm)) {
                                children.push({
                                    'ID Родител': taskNameRaw,
                                    'ID Компонент': pc.part_code,
                                    'Количество': pc.qty_per_unit || 1,
                                    'Влага се на Оп. №': 0,
                                    _probaCustomRoutes: pc.is_new ? pc.custom_routes : null
                                });
                            }
                        });
                }
            } catch (pcErr) {
                console.warn('probi_components scrap lookup notice:', pcErr);
            }
        }
        if (children.length > 0) {
            let checkboxHtml = '<div style="text-align:left; margin-top:15px; font-size:14px; max-height: 250px; overflow-y: auto;"><p style="color:#e74c3c; font-weight:bold; margin-bottom:12px;">Кои компоненти вътре бяха счупени?<br><span style="font-size: 0.8em; color: #64748b;">(Отмаркирайте спасените детайли)</span></p>';
            children.forEach(c => {
                let cName = String(c['ID Компонент']).trim();
                let safeName = _escActionHtml(cName);
                let mult = parseFloat(c['Количество']) || 1;
                let multBadge = mult !== 1 ? ` <span style="font-size:0.85em; color:#64748b; font-weight:600;">(× ${mult} бр.)</span>` : '';
                checkboxHtml += `<label style="display:flex; align-items:center; margin-bottom:8px; padding:12px; background:#f8fafc; border-radius:6px; border:1px solid #cbd5e1;"><input type="checkbox" class="scrap-child-cb" value="${safeName}" checked style="transform: scale(1.5); margin-right:15px;"><span style="font-weight:700; font-size: 1.1em; color: #1e293b;">${safeName}${multBadge}</span></label>`;
            });
            checkboxHtml += '</div>';
            const { value: formValues, isConfirmed } = await Swal.fire({ title: 'Бракуване', html: `Ще бракувате <b>${val} бр.</b><br>` + checkboxHtml, icon: 'warning', showCancelButton: true, confirmButtonColor: '#e74c3c', confirmButtonText: 'Да, бракувай!', cancelButtonText: 'Отказ', preConfirm: () => { let scrapped = []; document.querySelectorAll('.scrap-child-cb:checked').forEach(cb => scrapped.push(cb.value)); return scrapped; } });
            if (isConfirmed) {
                await executeScrapLogic(taskData, val, children, formValues, isDiscrepancyAccepted, prevStock, missingQty, restoreScrapBtn);
            } else {
                restoreScrapBtn();
            }
            return;
        }
    }

    if (isDiscrepancyAccepted) {
        await executeScrapLogic(taskData, val, [], [], true, prevStock, missingQty, restoreScrapBtn);
    } else {
        const result = await Swal.fire({ title: 'Сигурен ли си?', text: "⚠️ БРАКУВАШ " + val + " бр.", icon: 'warning', showCancelButton: true, confirmButtonColor: '#e74c3c', confirmButtonText: 'Да, бракувай!', cancelButtonText: 'Отказ' });
        if (result.isConfirmed) {
            await executeScrapLogic(taskData, val, [], [], false, prevStock, 0, restoreScrapBtn);
        } else {
            restoreScrapBtn();
        }
    }
}

async function executeScrapLogic(taskData, val, allChildren, scrappedChildrenNames, isDiscrepancyAccepted = false, prevStock = 0, missingQty = 0, restoreScrapBtn = null) {
    Swal.fire({ title: 'Проверка и Отразяване на брака...', allowOutsideClick: false, didOpen: () => { Swal.showLoading(); } });
    try {
        if (taskData.hasLimit && !isDiscrepancyAccepted) {
            let validation = await validateRealTimeStock(taskData, val, 0, true);
            if (!validation.ok) {
                if (validation.maxAllowed <= 0) {
                    await forceCancelTask(taskData.id, taskData, "Някой друг вече е отчел всички бройки. Задачата се приключва автоматично.");
                    return;
                } else {
                    throw new Error(`Невъзможно! Докато вие работехте, друг е отчел бройки. Оставащ наличен материал за тази операция: ${validation.maxAllowed} бр.`);
                }
            }
        }

        let startedAt = window['startTime_' + taskData.id] || (taskData && taskData.startedAt) || new Date().toISOString();
        const scrapAtMs = Date.now();
        const scrapAtIso = new Date(scrapAtMs).toISOString();
        const resumeAtIso = new Date(scrapAtMs + 25).toISOString();
        let inserts = [{ "ID План": taskData.plan_id, "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": val, "Операция": taskData.op, "Статус": "Брак", "Дата": scrapAtIso, "Време Старт": startedAt }];

        let savedMaterials = [];
        allChildren.forEach(child => {
            let cName = String(child['ID Компонент']).trim();
            let multiplier = parseFloat(child['Количество']) || 1;
            let qty = val * multiplier;
            if (!scrappedChildrenNames.includes(cName)) {
                const { isMat, opToLog } = resolveSavedChildTarget(cName, child);
                if (isMat) {
                    savedMaterials.push({ name: cName, qty: qty });
                }
                inserts.push({ "ID План": taskData.plan_id, "ID Детайл": cName, "Оператор": "СИСТЕМА (Спасен)", "Количество": qty, "Операция": opToLog, "Статус": "Отчетено", "Дата": scrapAtIso, "Време Старт": startedAt });
            } else {
                inserts.push({ "ID План": taskData.plan_id, "ID Детайл": cName, "Оператор": "СИСТЕМА (Бракуван Компонент)", "Количество": qty, "Операция": "Бракуван в " + taskData.name, "Статус": "Брак", "Дата": scrapAtIso, "Време Старт": startedAt });
            }
        });

        // Запазваме задачата поета със същото Време Старт, за да продължи броенето на времето до отчитане на читавите бройки
        inserts.push({
            "ID План": taskData.plan_id,
            "ID Детайл": taskData.name,
            "Оператор": currentOperator,
            "Количество": 0,
            "Операция": taskData.op,
            "Статус": "Започната",
            "Дата": resumeAtIso,
            "Време Старт": startedAt
        });

        let preScrapSnapshot = null;
        if (isDiscrepancyAccepted) {
            try {
                preScrapSnapshot = await fetchFreshStockAndSklad();
            } catch (snapErr) {
                console.warn('Pre-scrap stock snapshot error:', snapErr);
            }
            if (!preScrapSnapshot && taskData && taskData._liveFreshStock) {
                preScrapSnapshot = {
                    stockMap: taskData._liveFreshStock,
                    skladMap: taskData._liveFreshSklad || {}
                };
            }
        }
        const { error } = await client.from('otcheti').insert(inserts);
        if (error) throw error;

        // Забележка: За спасените суровини SQL тригерът process_inventory_on_otchet() сам възстановява
        // наличността в sklad (чрез записа "СИСТЕМА (Спасен)"), затова НЕ правим втори ръчен update на sklad.
        if (savedMaterials.length > 0) {
            for (let mat of savedMaterials) {
                try {
                    await client.from('inventory')
                        .delete()
                        .ilike('ID Детайл', _escapeActionIlike(mat.name))
                        .in('Операция', ['готов продукт', 'готово', 'склад материали']);
                } catch (invErr) {
                    console.warn('Грешка при изтриване на спасен материал от inventory:', invErr);
                }
            }
        }

        if (isDiscrepancyAccepted) {
            await sendDiscrepancyAlerts(taskData, val, prevStock, missingQty, preScrapSnapshot);
        }

        addLogToHistory('БРАК', val, taskData.id);
        try { localStorage.setItem('mes_last_task_idle_start', String(Date.now())); } catch (e) { }
        keepTaskActiveAfterScrap(taskData, val, startedAt);
        if (typeof restoreScrapBtn === 'function') restoreScrapBtn();
        if (currentTaskFilter !== 'taken') {
            setTaskFilter('taken');
        } else if (typeof renderTasks === 'function') {
            renderTasks(globalTasks);
        }
        const bgRefreshPromise = loadTasks(true, true);
        Swal.fire({
            icon: 'success',
            title: '🗑️ Бракът е отчетен!',
            text: `Отчетени ${val} бр. брак. Картата остава поета — отчетете здравите бройки или натиснете Връщане назад.`,
            timer: 1800,
            showConfirmButton: false
        }).then(() => bgRefreshPromise);
    } catch (err) {
        const errMsg = (err && err.message) ? String(err.message) : String(err || '');
        if (!navigator.onLine || errMsg.includes('Failed to fetch') || errMsg.includes('NetworkError') || errMsg.includes('fetch')) {
            let startedAt = window['startTime_' + taskData.id] || (taskData && taskData.startedAt) || new Date().toISOString();
            const scrapAtMs = Date.now();
            const scrapAtIso = new Date(scrapAtMs).toISOString();
            const resumeAtIso = new Date(scrapAtMs + 25).toISOString();
            let inserts = [{ "ID План": taskData.plan_id, "ID Детайл": taskData.name, "Оператор": currentOperator, "Количество": val, "Операция": taskData.op, "Статус": "Брак", "Дата": scrapAtIso, "Време Старт": startedAt }];
            allChildren.forEach(child => {
                let cName = String(child['ID Компонент']).trim();
                let multiplier = parseFloat(child['Количество']) || 1;
                let qty = val * multiplier;
                if (!scrappedChildrenNames.includes(cName)) {
                    const { opToLog } = resolveSavedChildTarget(cName, child);
                    inserts.push({ "ID План": taskData.plan_id, "ID Детайл": cName, "Оператор": "СИСТЕМА (Спасен)", "Количество": qty, "Операция": opToLog, "Статус": "Отчетено", "Дата": scrapAtIso, "Време Старт": startedAt });
                } else {
                    inserts.push({ "ID План": taskData.plan_id, "ID Детайл": cName, "Оператор": "СИСТЕМА (Бракуван Компонент)", "Количество": qty, "Операция": "Бракуван в " + taskData.name, "Статус": "Брак", "Дата": scrapAtIso, "Време Старт": startedAt });
                }
            });
            inserts.push({
                "ID План": taskData.plan_id,
                "ID Детайл": taskData.name,
                "Оператор": currentOperator,
                "Количество": 0,
                "Операция": taskData.op,
                "Статус": "Започната",
                "Дата": resumeAtIso,
                "Време Старт": startedAt
            });

            keepTaskActiveAfterScrap(taskData, val, startedAt);
            if (typeof restoreScrapBtn === 'function') restoreScrapBtn();
            saveToOfflineQueue(inserts, taskData.id, 'БРАК: ' + val + ' бр.', true);
        } else {
            Swal.fire('❌ Грешка при запис', err.message, 'error');
            if (typeof restoreScrapBtn === 'function') restoreScrapBtn();
        }
    }
}

async function forceCancelTask(taskId, taskData, msg) {
    let startedAt = window['startTime_' + taskId] || new Date().toISOString();
    try {
        await client.from('otcheti').insert([{
            "ID План": taskData ? taskData.plan_id : null,
            "ID Детайл": taskData.name,
            "Оператор": currentOperator,
            "Количество": 0,
            "Операция": taskData.op,
            "Статус": "Авто-приключена",
            "Дата": new Date().toISOString(),
            "Време Старт": startedAt
        }]);

    } catch (e) { console.error(e); }
    try { localStorage.setItem('mes_last_task_idle_start', String(Date.now())); } catch (e) { }
    const remainingAfterCancel = clearTaskActiveState(taskId);
    if (remainingAfterCancel.length === 0 && currentTaskFilter === 'taken') {
        setTaskFilter('ready');
    } else if (typeof renderTasks === 'function') {
        renderTasks(globalTasks);
    }
    Swal.fire({ title: 'Автоматично приключена', text: msg, icon: 'info', confirmButtonText: 'Разбрах' }).then(() => { loadTasks(true, true); });
}

// --- OFFLINE SUPPORT ---
function getOfflineQueue() {
    try {
        const raw = localStorage.getItem('offlineReportsQueue');
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        console.warn('Corrupted offlineReportsQueue reset:', e);
        return [];
    }
}

function saveToOfflineQueue(insertsArray, taskId, successMsg, keepTaken = false) {
    let queue = getOfflineQueue();
    queue.push({
        _queueId: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        timestamp: Date.now(),
        inserts: insertsArray,
        taskId: taskId,
        successMsg: successMsg
    });
    try {
        localStorage.setItem('offlineReportsQueue', JSON.stringify(queue));
    } catch (e) {
        console.error('Failed saving offlineReportsQueue:', e);
    }
    if (taskId) {
        let val = parseFloat(insertsArray[0]['Количество']) || 0;
        let isScrap = insertsArray[0]['Статус'] === 'Брак';
        addLogToHistory(isScrap ? 'БРАК(Офлайн)' : 'ОФЛАЙН', val, taskId);
        if (keepTaken) {
            if (currentTaskFilter !== 'taken') {
                setTaskFilter('taken');
            } else if (typeof renderTasks === 'function') {
                renderTasks(globalTasks);
            }
        } else {
            const remainingOffline = clearTaskActiveState(taskId);
            if (remainingOffline.length === 0 && currentTaskFilter === 'taken') {
                setTaskFilter('ready');
            } else if (typeof renderTasks === 'function') {
                renderTasks(globalTasks);
            }
        }
    } else {
        activeTaskId = null;
    }
    Swal.fire({
        icon: 'warning',
        title: 'Няма връзка с интернет',
        text: 'Отчетът е запазен локално! Ще се изпрати автоматично при възстановяване на връзката.',
        timer: 3500,
        showConfirmButton: false
    }).then(() => {
        if (navigator.onLine) {
            loadTasks(true, true);
        } else if (typeof renderTasks === 'function') {
            renderTasks(globalTasks);
        }
    });
}

let isSyncingOfflineReports = false;

async function syncOfflineReports() {
    if (isSyncingOfflineReports || !navigator.onLine) return;
    let queueSnapshot = getOfflineQueue();
    if (queueSnapshot.length === 0) return;

    const getQueueKey = (it) => it && it._queueId ? String(it._queueId) : `${it?.timestamp || ''}_${JSON.stringify(it?.inserts?.[0]?.['Дата'] || '')}`;

    isSyncingOfflineReports = true;
    try {
        const syncedKeys = new Set();
        let hasSynced = false;

        for (let i = 0; i < queueSnapshot.length; i++) {
            let item = queueSnapshot[i];
            let success = true;

            if (item.inserts && item.inserts.length > 0) {
                let firstInsert = item.inserts[0];
                try {
                    const { data, error } = await client.from('otcheti').select('id').eq('Дата', firstInsert['Дата']).eq('Оператор', firstInsert['Оператор']).limit(1);
                    if (error) throw error;
                    if (data && data.length > 0) {
                        hasSynced = true;
                        syncedKeys.add(getQueueKey(item));
                        continue;
                    }
                    const { error: insErr } = await client.from('otcheti').insert(item.inserts);
                    if (insErr) throw insErr;
                    hasSynced = true;
                    syncedKeys.add(getQueueKey(item));
                    // if (typeof executeSkladUpdates === 'function') await executeSkladUpdates(item.inserts);
                } catch (err) {
                    console.error("Грешка при офлайн синхронизация", err);
                    success = false;
                }
            } else {
                syncedKeys.add(getQueueKey(item));
            }
        }

        const latestQueue = getOfflineQueue();
        const remainingQueue = latestQueue.filter(it => !syncedKeys.has(getQueueKey(it)));
        localStorage.setItem('offlineReportsQueue', JSON.stringify(remainingQueue));
        if (hasSynced && remainingQueue.length === 0) {
            Swal.fire({ toast: true, position: 'bottom-end', icon: 'success', title: 'Офлайн отчетите бяха изпратени!', showConfirmButton: false, timer: 3000 });
            loadTasks(true);
        }
    } finally {
        isSyncingOfflineReports = false;
    }
}

window.addEventListener('online', syncOfflineReports);
setTimeout(syncOfflineReports, 2000);
setInterval(() => { if (navigator.onLine) syncOfflineReports(); }, 30000);

// --- MATERIAL DEDUCTION LOGIC ---
function _norm(name) {
    let n = String(name || '').trim().toLowerCase();
    n = n.replace(/пакет/g, 'пак');
    n = n.replace(/\./g, '');
    n = n.replace(/\s+/g, '');
    const map = { 'a': 'а', 'e': 'е', 'o': 'о', 'p': 'р', 'c': 'с', 'x': 'х', 'y': 'у' };
    for (let k in map) {
        n = n.split(k).join(map[k]);
    }
    return n;
}

function appendMaterialConsumptionInserts(taskData, val, startedAt, insertsArray) {
    let normName = _norm(taskData.name);
    let lcName = String(taskData.name).trim().toLowerCase();
    let cRoutes = globalRoutesByDetail[lcName] || globalRoutesByDetail[Object.keys(globalRoutesByDetail).find(k => _norm(k) === normName)] || [];
    let isLastOp = false;
    let isFirstOp = false;

    if (cRoutes.length > 0) {
        let lastOp = cRoutes[cRoutes.length - 1];
        if (_norm(lastOp['Име на операция']) === _norm(taskData.op)) {
            isLastOp = true;
        }
        let firstOp = cRoutes[0];
        if (_norm(firstOp['Име на операция']) === _norm(taskData.op)) {
            isFirstOp = true;
        }
    } else {
        isLastOp = true;
        isFirstOp = true;
    }

    let children = globalBomData.filter(b => _norm(b['ID Родител']) === normName);
    for (let child of children) {
        let consumeNow = false;
        let opNum = child['Влага се на Оп. №'] ? parseFloat(child['Влага се на Оп. №']) : 0;

        if (opNum > 0) {
            // Consume at specific operation
            if (opNum === taskData.opNum) {
                consumeNow = true;
            }
        } else {
            // Default behavior: consume at the first operation
            if (isFirstOp) {
                consumeNow = true;
            }
        }

        if (consumeNow) {
            let childName = String(child['ID Компонент']).trim();
            let multiplier = parseFloat(child['Количество']) || 1;
            let consumedQty = val * multiplier;

            if (!insertsArray.find(i => i['ID Детайл'] === childName && i['Оператор'] === "СИСТЕМА (Изписан материал)")) {
                insertsArray.push({
                    "ID План": taskData.plan_id,
                    "ID Детайл": childName,
                    "Оператор": "СИСТЕМА (Изписан материал)",
                    "Количество": consumedQty,
                    "Операция": "Вложен в " + taskData.name,
                    "Статус": "Отчетено",
                    "Дата": new Date().toISOString(),
                    "Време Старт": startedAt
                });
            }
        }
    }

    // Debug info removed as issue is resolved
}

async function executeSkladUpdates(insertsArray) {
    if (!navigator.onLine) return;
    let relevantMaterials = insertsArray.filter(ins => ins['Оператор'] === 'СИСТЕМА (Изписан материал)' || ins['Оператор'] === 'СИСТЕМА (Спасен)');
    if (relevantMaterials.length === 0) return;
    try {
        const { data: allSklad } = await client.from('sklad').select('Изразходено, Остатък, "ID Детайл"');
        if (!allSklad) return;

        let updates = {};
        for (let ins of relevantMaterials) {
            let normChild = _norm(ins['ID Детайл']);
            if (!updates[normChild]) {
                let resData = allSklad.find(s => _norm(s['ID Детайл']) === normChild);
                if (resData) {
                    updates[normChild] = {
                        'ID Детайл': resData['ID Детайл'],
                        'Изразходено': parseFloat(resData['Изразходено']) || 0,
                        'Остатък': parseFloat(resData['Остатък']) || 0
                    };
                }
            }
            if (updates[normChild]) {
                if (ins['Оператор'] === 'СИСТЕМА (Изписан материал)') {
                    updates[normChild]['Изразходено'] += parseFloat(ins['Количество']);
                    updates[normChild]['Остатък'] -= parseFloat(ins['Количество']);
                } else if (ins['Оператор'] === 'СИСТЕМА (Спасен)') {
                    updates[normChild]['Изразходено'] -= parseFloat(ins['Количество']);
                    updates[normChild]['Остатък'] += parseFloat(ins['Количество']);
                }
            }
        }

        for (let key in updates) {
            await client.from('sklad').update({
                'Изразходено': updates[key]['Изразходено'],
                'Остатък': updates[key]['Остатък']
            }).eq('ID Детайл', updates[key]['ID Детайл']);
        }
    } catch (e) {
        console.error("Грешка при изписване от склад:", e);
    }
}
