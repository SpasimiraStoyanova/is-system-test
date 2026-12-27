const SUPABASE_URL = 'https://zdythzcgcjxwbxufunuh.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpkeXRoemNnY2p4d2J4dWZ1bnVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA2MTcxNTMsImV4cCI6MjA5NjE5MzE1M30.XGZX5DHhJCGz9X5s__3iuSghukjanyJmGKv8MLig_jE';
const client = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// --- GLOBAL STATE & CACHE ---
let globalConnections = [];
let domIdMap = {};
let domIdCounter = 0;
let renderedHtmlCache = {};
const expandedHarmonyIds = new Set();
let liveAdjDown = {};
let liveAdjUp = {};
let hoveredLiveNodeId = null;
let lockedLiveNodeId = null;

let staticCache = {
    isLoaded: false,
    bomData: [],
    routesData: [],
    nomData: [],
    nomMap: {},
    routesByDetail: {},
    bomChildrenMap: {}
};

window.onload = async function() {
    if(new URLSearchParams(window.location.search).get('view') === 'machine') {
        document.body.classList.add('machine-view');
    }
    
    initTvControls();
    bindLiveFocusEvents();
    await initialFetch();
    loadData();
    setInterval(loadData, 15000); 
};

function initTvControls() {
    let zoomMode = localStorage.getItem('tv_monitor_zoom_mode') || 'auto';
    let currentZoom = parseFloat(localStorage.getItem('tv_monitor_zoom')) || 1.0;

    function updateZoomControlsUI(scale) {
        const valEl = document.getElementById('tv-zoom-val');
        const btnAuto = document.getElementById('btn-zoom-auto');
        if (valEl) valEl.innerText = Math.round(scale * 100) + '%';
        if (btnAuto) btnAuto.classList.toggle('active', zoomMode === 'auto');
    }

    function applyManualZoom(z) {
        zoomMode = 'manual';
        localStorage.setItem('tv_monitor_zoom_mode', 'manual');
        currentZoom = Math.min(Math.max(z, 0.45), 1.6);
        currentZoom = Math.round(currentZoom * 20) / 20;
        localStorage.setItem('tv_monitor_zoom', currentZoom.toFixed(2));
        window._currentMonitorZoom = currentZoom;

        const wrapper = document.getElementById('dashboard-wrapper');
        document.body.style.zoom = '';
        if (wrapper) {
            wrapper.style.width = '100%';
            wrapper.style.minHeight = 'calc(100vh - 16px)';
            wrapper.style.zoom = currentZoom;
        }
        balanceDashboardColumns();
        updateZoomControlsUI(currentZoom);
        requestAnimationFrame(() => {
            if (typeof drawArrows === 'function') drawArrows();
        });
    }

    function applyAutoFit() {
        zoomMode = 'auto';
        localStorage.setItem('tv_monitor_zoom_mode', 'auto');
        const wrapper = document.getElementById('dashboard-wrapper');
        if (!wrapper) return;

        document.body.style.zoom = '';
        wrapper.style.zoom = '1';
        wrapper.style.width = 'max-content';
        wrapper.style.minHeight = '0';

        balanceDashboardColumns();

        const natW = Math.max(wrapper.scrollWidth, wrapper.offsetWidth, 1);
        const natH = Math.max(wrapper.scrollHeight, wrapper.offsetHeight, 1);
        const availW = Math.max(window.innerWidth - 20, 320);
        const availH = Math.max(window.innerHeight - 20, 240);

        const rawScale = Math.min(availW / natW, availH / natH);
        const clamped = Math.min(Math.max(rawScale, 0.45), 1.35);
        const fitScale = Math.max(0.45, Math.floor(clamped * 100) / 100 - 0.01);

        currentZoom = fitScale;
        window._currentMonitorZoom = fitScale;
        wrapper.style.zoom = fitScale;
        wrapper.style.width = Math.floor(availW / fitScale) + 'px';
        wrapper.style.minHeight = Math.floor(availH / fitScale) + 'px';

        updateZoomControlsUI(fitScale);
        requestAnimationFrame(() => {
            if (typeof drawArrows === 'function') drawArrows();
        });
    }

    window.applyMonitorLayoutAndZoom = function() {
        if (zoomMode === 'auto') {
            applyAutoFit();
        } else {
            applyManualZoom(currentZoom);
        }
    };

    const btnAuto = document.getElementById('btn-zoom-auto');
    const btnIn = document.getElementById('btn-zoom-in');
    const btnOut = document.getElementById('btn-zoom-out');
    const btnVal = document.getElementById('tv-zoom-val');
    const btnFs = document.getElementById('btn-fullscreen');

    if (btnAuto) btnAuto.onclick = () => applyAutoFit();
    if (btnIn) btnIn.onclick = () => applyManualZoom((window._currentMonitorZoom || currentZoom) + 0.05);
    if (btnOut) btnOut.onclick = () => applyManualZoom((window._currentMonitorZoom || currentZoom) - 0.05);
    if (btnVal) btnVal.onclick = () => applyManualZoom(1.0);
    if (btnFs) btnFs.onclick = () => {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => {});
        } else {
            document.exitFullscreen().catch(() => {});
        }
    };

    updateZoomControlsUI(currentZoom);
}

function getDomId(realId) {
    if (!domIdMap[realId]) {
        domIdCounter++;
        domIdMap[realId] = 'node_' + domIdCounter;
    }
    return domIdMap[realId];
}

function toggleHarmony(idStr) {
    const histEl = document.getElementById('hist_' + idStr);
    const btnEl = document.getElementById('btn_' + idStr) || document.getElementById('toggle_' + idStr);
    if (histEl && btnEl) {
        const stableKey = btnEl.getAttribute('data-harmony-key') || idStr;
        if (histEl.classList.contains('hidden-history')) {
            histEl.classList.remove('hidden-history');
            expandedHarmonyIds.add(stableKey);
            btnEl.innerText = '◀';
            btnEl.title = 'Скрий предходните операции';
            btnEl.style.color = '#60a5fa'; 
            btnEl.style.background = 'rgba(59,130,246,0.15)';
        } else {
            histEl.classList.add('hidden-history');
            expandedHarmonyIds.delete(stableKey);
            btnEl.innerText = '⋯';
            btnEl.title = 'Покажи предходните операции';
            btnEl.style.color = '';
            btnEl.style.background = '';
        }
        setTimeout(() => {
            if (typeof window.applyMonitorLayoutAndZoom === 'function') {
                window.applyMonitorLayoutAndZoom();
            } else {
                drawArrows();
            }
        }, 50);
    }
}

function toggleTooltip(event, nodeId) {
    if (event) event.stopPropagation();
    const el = document.getElementById('tooltip_' + nodeId);
    if (el) {
        const isHidden = el.style.display === 'none' || el.style.display === '';
        document.querySelectorAll('.vsm-tooltip').forEach(t => t.style.display = 'none');
        el.style.display = isHidden ? 'block' : 'none';
    }
}

document.addEventListener('click', function() {
    document.querySelectorAll('.vsm-tooltip').forEach(t => t.style.display = 'none');
});

function escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function fetchAll(table, orderCol) {
    let allData = [];
    let from = 0;
    const step = 1000;
    const skipDefaultId = (table === 'sklad' || table === 'sklad_bufferi');
    const effOrder = orderCol || (table === 'sklad' ? 'ID Детайл' : (!skipDefaultId ? 'id' : null));
    let useOrder = effOrder;
    while (true) {
        let query = client.from(table).select('*');
        if (useOrder) query = query.order(useOrder, { ascending: true });
        query = query.range(from, from + step - 1);
        let { data, error } = await query;
        if (error) {
            if (useOrder && !orderCol && from === 0 && (error.code === '42703' || /column.*id.*does not exist/i.test(String(error.message || '')))) {
                useOrder = null;
                continue;
            }
            return { data: allData, error };
        }
        if (!data || data.length === 0) break;
        allData = allData.concat(data);
        if (data.length < step) break;
        from += step;
    }
    return { data: allData, error: null };
}

// --- DATA FETCHING ---
async function initialFetch() {
    const loader = document.getElementById('loading');
    if (loader) {
        loader.style.display = 'flex';
        const txt = loader.querySelector('div');
        if(txt) txt.innerText = "Зареждане на справочни данни... ⚙️";
    }
    
    try {
        staticCache.nomMap = {};
        staticCache.routesByDetail = {};
        staticCache.bomChildrenMap = {};
        const [bomRes, routesRes, nomRes] = await Promise.all([
            fetchAll('bom'),
            fetchAll('marshruti'),
            fetchAll('Номенклатура')
        ]);

        if (bomRes.error || routesRes.error || nomRes.error) {
            throw (bomRes.error || routesRes.error || nomRes.error);
        }

        staticCache.bomData = bomRes.data || [];
        

        staticCache.routesData = routesRes.data || [];
        staticCache.nomData = nomRes.data || [];

        staticCache.nomData.forEach(n => {
            if (n['ID Детайл']) staticCache.nomMap[String(n['ID Детайл']).trim().toLowerCase()] = n;
        });

        staticCache.routesData.forEach(r => {
            let code = String(r['Код на детайла']).trim().toLowerCase();
            if(!staticCache.routesByDetail[code]) staticCache.routesByDetail[code] = [];
            staticCache.routesByDetail[code].push(r);
        });

        Object.keys(staticCache.routesByDetail).forEach(code => {
            staticCache.routesByDetail[code].sort((a, b) => parseInt(a['№ Операция']) - parseInt(b['№ Операция']));
        });

        let bomDataSorted = staticCache.bomData.sort((a, b) => String(a['ID Компонент']).localeCompare(String(b['ID Компонент'])));
        bomDataSorted.forEach(b => {
            let p = String(b['ID Родител']).trim().toLowerCase();
            if(!staticCache.bomChildrenMap[p]) staticCache.bomChildrenMap[p] = [];
            staticCache.bomChildrenMap[p].push(b);
        });

        staticCache.isLoaded = true;
    } catch (err) {
        document.getElementById('error-box').innerText = "Грешка при зареждане на справочници: " + err.message;
    }
}

async function fetchDynamicData() {
    const [plansRes, reportsRes, skladRes, invRes] = await Promise.all([
        fetchAll('plan'),
        fetchAll('otcheti', 'id'),
        fetchAll('sklad'),
        fetchAll('inventory')
    ]);

    if (plansRes.error || reportsRes.error || skladRes.error || invRes.error) {
        throw (plansRes.error || reportsRes.error || skladRes.error || invRes.error);
    }

    let activePlans = (plansRes.data || []).filter(p => ['Активен', 'Завършен', 'Опакован', '📦 Опакован'].includes(p['Статус']));
    let realReports = (reportsRes.data || []).filter(r => r['Оператор'] !== '💉 СИСТЕМА (Виртуална компенсация)' && !String(r['ID План'] || '').startsWith('PROBA_'));
    
    let invData = invRes.data || [];
    let invGpData = invData.filter(r => String(r['Операция']).trim().toLowerCase() === 'готов продукт');
    let invWipData = invData.filter(r => String(r['Операция']).trim().toLowerCase() !== 'готов продукт');
    
    return {
        plansData: activePlans,
        reportsData: realReports,
        skladData: skladRes.data || [],
        invGpData: invGpData,
        invWipData: invWipData
    };
}

// (already returned)

// --- MAIN PROCESS ---
let isLiveMonitorLoading = false;
async function loadData() {
    if (isLiveMonitorLoading) return;
    isLiveMonitorLoading = true;
    try {
        if (!staticCache.isLoaded) {
            await initialFetch();
            if (!staticCache.isLoaded) return;
        }
        const dynamicData = await fetchDynamicData();

        const { mergedNodes, connections, explicitPlanItems } = buildBOMTree(dynamicData.plansData, dynamicData.skladData);
        const masterData = categorizeParts(mergedNodes, dynamicData.reportsData, explicitPlanItems, connections, dynamicData.plansData, dynamicData.invGpData, dynamicData.invWipData);

        drawDashboard(JSON.stringify({ nodes: masterData, connections: connections }));

        // Update TV status badge
        const syncEl = document.getElementById('tv-last-sync');
        if (syncEl) {
            const now = new Date();
            const timeStr = now.toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            syncEl.innerHTML = `<span style="color:#22c55e;">●</span> Обновено: ${timeStr}`;
        }

        // Auto-complete logic for fully finished root plans
        let plansToComplete = [];
        let pMap = {}; connections.forEach(c => pMap[c.from] = c.to);

        Object.values(masterData).forEach(nodeList => {
            nodeList.forEach(node => {
                if (!pMap[node.id]) { // Is root node
                    let allOpsDone = node.planQty > 0 && node.operations && node.operations.length > 0 && node.operations.every(o => o.state === 'green' || o.completed >= node.planQty);
                    if (allOpsDone && node.activePlanDbIds && node.activePlanDbIds.length > 0) {
                        plansToComplete.push(...node.activePlanDbIds);
                    }
                }
            });
        });

        if (plansToComplete.length > 0) {
            const uniquePlanIds = [...new Set(plansToComplete.map(id => parseInt(id, 10)).filter(Boolean))];
            if (uniquePlanIds.length > 0) {
                client.rpc('auto_complete_finished_plans', { p_plan_ids: uniquePlanIds }).then(res => {
                    if (!res.error) console.log("Auto-completed plans:", uniquePlanIds);
                });
            }
        }

    } catch (err) {
        document.getElementById('error-box').innerText = "Грешка: " + err.message;
        document.getElementById('loading').style.display = 'none';
    } finally {
        isLiveMonitorLoading = false;
    }
}

function buildBOMTree(plansData, skladData) {
    plansData.sort((a, b) => a.id - b.id);

    let skladMap = {};
    skladData.forEach(s => {
        if (s['ID Детайл']) skladMap[String(s['ID Детайл']).trim().toLowerCase()] = parseFloat(s['Остатък']) || 0;
    });

    let planMap = {};
    let explicitPlanItems = new Set(); 
    let activeNodes = [];

    plansData.forEach(p => { 
        planMap[p.id] = p; 
        
        let originalPlanCode = String(p['Вътрешно име'] || '').trim();
        let actualBomName = originalPlanCode;
        let displayName = originalPlanCode;
        let targetQty = parseFloat(p['Целево количество']) || 0;

        let translated = staticCache.nomData.find(n => String(n['Вътрешно име'] || '').trim().toLowerCase() === originalPlanCode.toLowerCase());
        if (translated && translated['ID Детайл']) {
            actualBomName = String(translated['ID Детайл']).trim();
            if (originalPlanCode.toUpperCase() === actualBomName.toUpperCase()) {
                displayName = actualBomName;
            } else {
                displayName = `${originalPlanCode} - ${actualBomName}`; 
            }
        }

        explicitPlanItems.add(`${p.id}___${actualBomName.toUpperCase()}`);

        function traverseAndAdd(parentName, currentCode, requiredQty, isRootLevel, visited = new Set()) {
            let currentCodeLower = currentCode.toLowerCase();
            if (visited.has(currentCodeLower)) return;
            let nomEntry = staticCache.nomMap[currentCodeLower] || {};
            let children = staticCache.bomChildrenMap[currentCodeLower] || [];
            
            let isRawMaterial = (children.length === 0) && (!staticCache.routesByDetail[currentCodeLower]);
            if (isRawMaterial && !isRootLevel) return;

            activeNodes.push({
                plan_id: p.id,
                code: currentCode,
                display_name: isRootLevel ? displayName : currentCode, 
                plan_qty: requiredQty,
                parent_code: parentName,
                ready_qty: skladMap[currentCodeLower] || 0,
                drawing_url: nomEntry['Линк към чертеж'] || '',
                part_type: nomEntry['Тип'] || ''
            });

            const nextVisited = new Set(visited);
            nextVisited.add(currentCodeLower);

            children.forEach(c => {
                let childName = String(c['ID Компонент']).trim();
                let multiplier = parseFloat(c['Количество']) || 1;
                traverseAndAdd(currentCode, childName, requiredQty * multiplier, false, nextVisited);
            });
        }

        traverseAndAdd('', actualBomName, targetQty, true);
    });
    
    let mergedNodes = {};
    let connections = [];

    activeNodes.forEach(row => {
        let pData = planMap[row.plan_id];
        let pMonthStr = pData ? `${pData['Месец']} ${pData['Година']}` : `ПЛАН ${row.plan_id}`;
        let codeStr = row.code ? String(row.code).trim() : "";
        
        let mergedId = pMonthStr + '___' + codeStr;

        if (!mergedNodes[mergedId]) {
            mergedNodes[mergedId] = {
                id: mergedId,
                planId: row.plan_id, 
                planIds: new Set(),
                planMonth: pMonthStr,
                planDbIds: [],
                activePlanDbIds: [],
                code: codeStr,
                displayName: row.display_name, 
                planQty: 0, 
                directPlanQty: 0,
                childPlanQty: 0,
                warehouseQty: row.ready_qty || 0,
                globalState: 'gray',
                operations: [],
                drawingUrl: row.drawing_url,
                partType: row.part_type ? String(row.part_type) : "",
                bucket: ""
            };
        }

        mergedNodes[mergedId].planIds.add(row.plan_id);
        const rowQty = parseFloat(row.plan_qty) || 0;
        mergedNodes[mergedId].planQty += rowQty;
        if (row.parent_code) {
            mergedNodes[mergedId].childPlanQty += rowQty;
        } else {
            mergedNodes[mergedId].directPlanQty += rowQty;
        }
        const planIdStr = String(row.plan_id);
        if (!mergedNodes[mergedId].planDbIds.includes(planIdStr)) {
            mergedNodes[mergedId].planDbIds.push(planIdStr);
        }
        if (pMonthStr && !mergedNodes[mergedId].planDbIds.includes(pMonthStr)) {
            mergedNodes[mergedId].planDbIds.push(pMonthStr);
        }
        if (pData && pData['Статус'] === 'Активен' && !mergedNodes[mergedId].activePlanDbIds.includes(row.plan_id)) {
            mergedNodes[mergedId].activePlanDbIds.push(row.plan_id);
        }

        if (row.parent_code) {
            let parentCodeStr = String(row.parent_code).trim();
            let parentMergedId = pMonthStr + '___' + parentCodeStr;
            
            if (!connections.find(c => c.from === mergedId && c.to === parentMergedId)) {
                connections.push({ from: mergedId, to: parentMergedId });
            }
        }
    });

    return { mergedNodes, connections, explicitPlanItems };
}

function categorizeParts(mergedNodes, reportsData, explicitPlanItems, connections, plansData, invGpData, invWipData) {
    let completedOps = {};
    let opStatusMap = {}; 
    let manualOps = {};
    
    let invGpMap = {};
    if (invGpData) {
        invGpData.forEach(r => {
            let code = String(r['ID Детайл']).trim().toLowerCase();
            invGpMap[code] = (invGpMap[code] || 0) + (parseFloat(r['Количество']) || 0);
        });
    }

    // Изваждаме опакованите (неизпратени) бройки на планове, които НЕ са в plansData (напр. '📦 Опакован'),
    // за да не се броят като свободна наличност за нови активни планове
    const activePlanKeySet = new Set();
    (plansData || []).forEach(p => {
        activePlanKeySet.add(String(p.id).trim());
        if (p['Месец'] && p['Година']) activePlanKeySet.add(`${p['Месец']} ${p['Година']}`);
        if (p['Вътрешно име']) activePlanKeySet.add(String(p['Вътрешно име']).trim());
    });
    (reportsData || []).forEach(r => {
        if (String(r['Статус'] || '').trim() !== 'Отчетено') return;
        let op = String(r['Операция'] || '').trim().toLowerCase();
        if (!op.startsWith('опаковане')) return;
        let rawPIds = String(r['ID План'] || '').split(',').map(s => s.trim()).filter(Boolean);
        let isKnownActive = rawPIds.some(pid => activePlanKeySet.has(pid));
        if (!isKnownActive) {
            let code = String(r['ID Детайл'] || '').trim().toLowerCase();
            let qty = parseFloat(r['Количество']) || 0;
            if (code && qty > 0 && invGpMap[code] !== undefined) {
                invGpMap[code] = Math.max(0, invGpMap[code] - qty);
            }
        }
    });

    let invWipMap = {};
    if (invWipData) {
        invWipData.forEach(r => {
            let code = String(r['ID Детайл']).trim().toLowerCase();
            let op = String(r['Операция']).trim().toLowerCase();
            if (!invWipMap[code]) invWipMap[code] = {};
            invWipMap[code][op] = (invWipMap[code][op] || 0) + (parseFloat(r['Количество']) || 0);
        });
    }
    
    // Performance optimization: compute timestamps once before sorting (O(N) instead of O(N log N))
    // Use Дата (event timestamp) with UTC normalization instead of Време Старт (which is identical on start and finish/scrap rows)
    let sortedReports = reportsData.map(r => {
        let tsStr = r['Дата'] || r['Време Старт'];
        if (tsStr && typeof tsStr === 'string') {
            tsStr = tsStr.trim();
            if (tsStr.includes('T') && !tsStr.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(tsStr)) {
                tsStr += 'Z';
            }
        }
        const parsedTs = tsStr ? new Date(tsStr).getTime() : 0;
        r._ts = Number.isFinite(parsedTs) ? parsedTs : 0;
        return r;
    }).sort((a, b) => (a._ts - b._ts) || ((a.id || 0) - (b.id || 0)));

    let componentScrapEvents = [];
    let opScrapEvents = [];
    let statusEventsByOp = {};
    let grossCompletedOps = {};

    let allCombinedReports = sortedReports;
    let packagedReportsByCode = {}; // [NEW] Track packaged items

    function pushStatusEvent(opKey, report) {
        if (!statusEventsByOp[opKey]) statusEventsByOp[opKey] = [];
        statusEventsByOp[opKey].push(report);
    }

    function resolveLatestOpStatus(eventsForOp, planDbIds) {
        let latestStatus = 'Очаква се';
        let activeOperators = new Set();
        for (let i = 0; i < eventsForOp.length; i++) {
            let e = eventsForOp[i];
            let rawPIds = String(e['ID План'] || '').split(',').map(s => s.trim()).filter(s => s);
            let oper = String(e['Оператор'] || '').trim().toLowerCase();
            let matchesPlan = (rawPIds.length === 0 || rawPIds.some(pid => planDbIds.some(id => String(id) === pid)));
            let isClosingExcess = (e['Статус'] !== 'Започната' && oper && activeOperators.has(oper) && (rawPIds.includes('СВРЪХПРОИЗВОДСТВО') || rawPIds.includes('ДООТЧИТАНЕ_ДЕФИЦИТ')));
            if (matchesPlan || isClosingExcess) {
                latestStatus = e['Статус'] === 'Отчетено' ? 'Отчетено' : e['Статус'];
                if (oper) {
                    if (e['Статус'] === 'Започната') activeOperators.add(oper);
                    else activeOperators.delete(oper);
                }
            }
        }
        if (activeOperators.size > 0) return 'Започната';
        return latestStatus;
    }

    allCombinedReports.forEach(r => {
        let code = String(r['ID Детайл']).trim().toLowerCase();
        let op = String(r['Операция']).trim().toLowerCase();
        let key = code + '_' + String(r['Операция']).trim().toLowerCase();
        let qty = parseFloat(r['Количество']) || 0;
        
        if (op.startsWith('опаковане') && r['Статус'] === 'Отчетено') {
            let rawPIds = String(r['ID План'] || '').split(',').map(s => s.trim()).filter(Boolean);
            if (!packagedReportsByCode[code]) packagedReportsByCode[code] = [];
            packagedReportsByCode[code].push({ rawPIds, qty });
        }
        
        if (r['Статус'] === 'Брак') {
            if (r['Оператор'] === 'СИСТЕМА (Бракуван Компонент)') {
                componentScrapEvents.push(r);
            } else {
                opScrapEvents.push(r);
                opStatusMap[key] = 'Брак';
                pushStatusEvent(key, r);
            }
        } 
        else if (r['Статус'] === 'Отчетено') {
            completedOps[key] = (completedOps[key] || 0) + qty;
            
            let isManual = (r['Оператор'] === 'СИСТЕМА (Ръчно добавен)' || r['Оператор'] === '💉 СИСТЕМА (Ръчно добавен)' || (r['Оператор'] === 'СИСТЕМА (Корекция наличност)' && qty > 0));
            if (isManual) {
                manualOps[key] = (manualOps[key] || 0) + qty;
            } else if (r['Оператор'] !== 'СИСТЕМА (Експедиция)' && !(r['Оператор'] === 'СИСТЕМА (Корекция наличност)' && qty < 0) && op !== 'възстановен' && !op.startsWith('вложен в ')) { 
                grossCompletedOps[key] = (grossCompletedOps[key] || 0) + qty; 
            }
            opStatusMap[key] = 'Отчетено';
            pushStatusEvent(key, r);
        } else {
            opStatusMap[key] = r['Статус']; 
            pushStatusEvent(key, r);
        }
    });

    let masterData = {
        tiela: [], predni: [], zadni: [], mpr: [], statori: [], assembly: [],
        var11: [], var25: [], bearings: [],
        small_pins: [], small_studs: [], small_rotors: [], small_spools: [], small_others: [], temp_spools: [],
        small_rotors_var11: [], small_rotors_var25: []
    };

    // 1. Group nodes by code
    let nodesByCode = {};
    Object.values(mergedNodes).forEach(n => {
        if (!nodesByCode[n.code]) nodesByCode[n.code] = [];
        nodesByCode[n.code].push(n);
    });

    let isLastNodeMap = {};
    Object.keys(nodesByCode).forEach(code => {
        let nodes = nodesByCode[code];
        nodes.sort((a, b) => (parseInt(a.planId) || 0) - (parseInt(b.planId) || 0));
        isLastNodeMap[nodes[nodes.length - 1].id] = true;
    });

    // 2. Build graph and calculate levels
    const childrenMap = {};
    Object.values(mergedNodes).forEach(n => childrenMap[n.id] = []);
    connections.forEach(c => {
        if (childrenMap[c.to]) childrenMap[c.to].push(c.from);
    });
    
    const calculatedLevels = {};
    const visitedForLevel = new Set();
    Object.values(mergedNodes).forEach(n => {
        getBottomUpLevel(n.id, childrenMap, calculatedLevels, visitedForLevel);
    });

    // 3. Sort nodes TOP-DOWN
    let allNodes = Object.values(mergedNodes);
    allNodes.sort((a, b) => {
        let lvlDiff = (calculatedLevels[b.id] || 0) - (calculatedLevels[a.id] || 0);
        if (lvlDiff !== 0) return lvlDiff;
        return (parseInt(a.planId) || 0) - (parseInt(b.planId) || 0);
    });

    allNodes.forEach(n => n.consumedByParents = 0);
    let alreadyAllocated = {};
    let alreadyAllocatedWarehouse = {};
    
    let getMultiplier = (childCode, parentCode) => {
        let pNameLower = parentCode.toLowerCase();
        let cNameLower = childCode.toLowerCase();
        let bomLines = staticCache.bomData.filter(b => {
            let pKey = b['ID Родител'] || b['ID Детайл'];
            return String(b['ID Компонент']).trim().toLowerCase() === cNameLower && String(pKey || '').trim().toLowerCase() === pNameLower;
        });
        let m = 0;
        bomLines.forEach(bl => m += (parseFloat(bl['Количество']) || 1));
        return m || 1;
    };

    allNodes.forEach(n => {
        let isLastNode = isLastNodeMap[n.id];
        let code = n.code;
        let partRoutes = staticCache.routesByDetail[code.toLowerCase()] || [];
        let finalDoneQtyForChildren = 0; 
        
        let deficit = Math.max(0, n.planQty - n.consumedByParents);

        if (partRoutes.length > 0) {
            partRoutes.forEach((route, idx) => {
                let opName = String(route['Име на операция']).trim();
                let opKey = code.toLowerCase() + '_' + opName.toLowerCase();
                
                let globalPhysicalPassed = (invGpMap[code.toLowerCase()] || 0);
                for (let j = idx; j < partRoutes.length; j++) {
                    globalPhysicalPassed += (invWipMap[code.toLowerCase()]?.[String(partRoutes[j]['Име на операция']).trim().toLowerCase()] || 0);
                }
                let globalNet = globalPhysicalPassed; 
                
                let usedSoFar = alreadyAllocated[opKey] || 0;
                let availableForThisNode = Math.max(0, globalNet - usedSoFar);
                
                let allocatedFromWh = isLastNode ? availableForThisNode : Math.min(deficit, availableForThisNode);
                let doneQty = n.consumedByParents + allocatedFromWh;
                alreadyAllocated[opKey] = usedSoFar + allocatedFromWh;
                
                let opState = 'gray';
                
                let latestStatus = resolveLatestOpStatus(statusEventsByOp[opKey] || [], n.planDbIds);
                
                if (doneQty >= n.planQty) opState = 'green';
                else if (doneQty > 0) opState = 'blue';
                else if (latestStatus === 'Започната') opState = 'blue_0';
                
                let opScrap = 0;
                opScrapEvents.forEach(e => {
                    if (String(e['ID Детайл']).trim().toLowerCase() === code.toLowerCase() && String(e['Операция'] || '').trim().toLowerCase() === opName.toLowerCase()) {
                        let rawPIds = String(e['ID План'] || '').split(',').map(s=>s.trim()).filter(s=>s);
                        if (rawPIds.length === 0 || rawPIds.some(pid => n.planDbIds.some(id => String(id) === pid))) {
                            opScrap += (parseFloat(e['Количество']) || 0);
                        }
                    }
                });
                
                n.operations.push({ name: opName, completed: doneQty, state: opState, scrapped: opScrap, latestStatus: latestStatus });
                
                if (idx === 0) finalDoneQtyForChildren = doneQty;
            });
        } else {
            let codeLower = code.toLowerCase();
            let globalWarehouse = n.warehouseQty + (completedOps[codeLower + '_възстановен'] || 0);
            let usedSoFar = alreadyAllocatedWarehouse[codeLower] || 0;
            let availableForThisNode = Math.max(0, globalWarehouse - usedSoFar);
            
            let allocatedFromWh = isLastNode ? availableForThisNode : Math.min(deficit, availableForThisNode);
            let doneQty = n.consumedByParents + allocatedFromWh;
            
            alreadyAllocatedWarehouse[codeLower] = usedSoFar + allocatedFromWh;
            
            n.operations.push({ 
                name: doneQty >= n.planQty ? 'Готов (Склад)' : 'Чакащ (Доставка)', 
                completed: doneQty,
                state: doneQty >= n.planQty ? 'green' : 'gray'
            });
            finalDoneQtyForChildren = doneQty;
        }

        childrenMap[n.id].forEach(childId => {
            let childNode = mergedNodes[childId];
            if (childNode) {
                let mult = getMultiplier(childNode.code, n.code);
                childNode.consumedByParents += finalDoneQtyForChildren * mult;
            }
        });
    });

    Object.values(mergedNodes).forEach(n => {

        let nodeScrap = 0;
        componentScrapEvents.forEach(e => {
            if (String(e['ID Детайл']).trim().toLowerCase() === n.code.toLowerCase()) {
                let rawPIds = String(e['ID План'] || '').split(',').map(s=>s.trim()).filter(s=>s);
                if (rawPIds.length > 0 && rawPIds.some(pid => n.planDbIds.some(id => String(id) === pid))) {
                    nodeScrap += (parseFloat(e['Количество']) || 0);
                }
            }
        });
        n.totalScrappedAsComponent = nodeScrap;

        let typeStr = (n.partType + " " + n.code).toLowerCase().replace(/[\s\.\-\_]+/g, '');
        
        let codeLower = n.code.toLowerCase();
        let planMatchedPack = 0;
        let fallbackPack = 0;
        (packagedReportsByCode[codeLower] || []).forEach(pr => {
            if (pr.rawPIds.length === 0) {
                fallbackPack += pr.qty;
            } else if (pr.rawPIds.some(pid => n.planDbIds.some(id => String(id) === pid))) {
                planMatchedPack += pr.qty;
            }
        });
        n.packagedQty = planMatchedPack > 0 ? planMatchedPack : fallbackPack;
        
        const upperCode = n.code.toUpperCase();
        const baseCode = upperCode.replace(/#+$/, '').trim();
        const nodePlanIds = n.planIds ? Array.from(n.planIds) : [n.planId];
        let isDirectlyInPlan = nodePlanIds.some(pid => explicitPlanItems.has(`${pid}___${upperCode}`));
        let isHashVariantOfPlan = n.code.includes('#') && nodePlanIds.some(pid => explicitPlanItems.has(`${pid}___${baseCode}`));

        let isRotorPacket = n.partType && n.partType.toLowerCase().includes("роторен пакет");
        
        let isSpecialResolverBody = n.code && (n.code.includes("Тяло Вар. 11 (X-J)") || n.code.includes("Тяло Вар. 11 (X-N)"));

        if (isSpecialResolverBody) n.bucket = 'assembly';
        else if (typeStr.includes("тяло") || typeStr.includes("тела")) n.bucket = 'tiela';
        else if (typeStr.includes("преден") || typeStr.includes("предни") || typeStr.includes("преденкапак")) n.bucket = 'predni';
        else if (typeStr.includes("заден") || typeStr.includes("задни") || typeStr.includes("заденкапак")) n.bucket = 'zadni';
        else if (typeStr.includes("мпр")) n.bucket = 'mpr';
        else if (isRotorPacket && typeStr.includes("11")) n.bucket = 'small_rotors_var11';
        else if (isRotorPacket && typeStr.includes("25")) n.bucket = 'small_rotors_var25';
        else if (typeStr.includes("пакет")) n.bucket = 'small_rotors';
        else if (typeStr.includes("статор") || typeStr.includes("трансформатор")) n.bucket = 'statori';
        else if (typeStr.includes("ротор") && typeStr.includes("11")) n.bucket = 'var11';
        else if (typeStr.includes("ротор") && typeStr.includes("25")) n.bucket = 'var25';
        else if (typeStr.includes("лагер")) n.bucket = 'bearings';
        else if (typeStr.includes("щифт")) n.bucket = 'small_pins';
        else if (typeStr.includes("шпилк")) n.bucket = 'small_studs';
        else if ((typeStr.includes("макар") && !typeStr.includes("безмакар")) || n.code.toLowerCase().includes("мак.")) n.bucket = 'temp_spools';
        else if (isDirectlyInPlan || isHashVariantOfPlan || typeStr.includes("резолвер") || n.code.startsWith("575") || n.code.toUpperCase().startsWith("H25") || n.code.toUpperCase().startsWith("DC25")) {
            n.bucket = 'assembly';
        } 
        else {
            n.bucket = 'small_others';
        }
        
        masterData[n.bucket].push(n);
    });
    
    let parentMap = {};
    if (connections) {
        connections.forEach(c => parentMap[c.from] = c.to);
    }
    
    let spools = masterData['temp_spools'] || [];
    spools.forEach(n => {
        let currId = n.id;
        let finalBucket = 'small_others';
        const visited = new Set([currId]);
        while (parentMap[currId]) {
            currId = parentMap[currId];
            if (visited.has(currId)) break;
            visited.add(currId);
            let pNode = mergedNodes[currId];
            if (pNode && pNode.bucket && pNode.bucket !== 'temp_spools') {
                finalBucket = pNode.bucket;
                break;
            }
        }
        n.bucket = finalBucket;
        masterData[finalBucket].push(n);
    });
    delete masterData['temp_spools'];
    
    // [HIDE FULLY PACKED NODES AND THEIR CHILDREN]
    let multiParentMap = {};
    Object.values(mergedNodes).forEach(n => multiParentMap[n.id] = []);
    if (connections) {
        connections.forEach(c => {
            if (multiParentMap[c.from]) multiParentMap[c.from].push(c.to);
        });
    }

    let hiddenNodes = new Set();
    
    allNodes.forEach(n => {
        let parents = multiParentMap[n.id] || [];
        let isRoot = parents.length === 0;
        
        if (isRoot) {
            if (n.packagedQty > 0 && n.packagedQty >= n.planQty) {
                hiddenNodes.add(n.id);
            }
        } else {
            if (parents.length > 0 && parents.every(pid => hiddenNodes.has(pid))) {
                hiddenNodes.add(n.id);
            }
        }
    });

    Object.keys(masterData).forEach(bucket => {
        masterData[bucket] = masterData[bucket].filter(n => !hiddenNodes.has(n.id));
    });
    
    return masterData;
}

// --- HELPER FUNCTIONS ---
function getBottomUpLevel(nodeId, childrenMap, calculatedLevels, visitedForLevel) {
    if (calculatedLevels[nodeId]) return calculatedLevels[nodeId];
    if (visitedForLevel.has(nodeId)) return 1; 
    visitedForLevel.add(nodeId);
    
    const children = childrenMap[nodeId];
    if (!children || children.length === 0) {
        calculatedLevels[nodeId] = 1;
        return 1;
    }
    
    let maxChildLevel = 0;
    children.forEach(childId => {
        const childLevel = getBottomUpLevel(childId, childrenMap, calculatedLevels, visitedForLevel);
        if (childLevel > maxChildLevel) maxChildLevel = childLevel;
    });
    calculatedLevels[nodeId] = maxChildLevel + 1; 
    return calculatedLevels[nodeId];
}

function calculateOperationStates(node, children, allNodesMap) {
    let allChildrenDone = true;
    let allChildrenHavePieces = true;
    let anyLocalChildLastOpStarted = false;

    if (children.length > 0) {
        allChildrenDone = children.every(cId => {
            let chNode = allNodesMap[cId];
            if(!chNode || !chNode.operations) return false;
            if(chNode.operations.length === 0) return true; 
            return chNode.operations.every(o => o.state === 'green');
        });

        allChildrenHavePieces = children.every(cId => {
            let chNode = allNodesMap[cId];
            if (!chNode) return false;
            if (!chNode.operations || chNode.operations.length === 0) return true; 
            let lastOp = chNode.operations[chNode.operations.length - 1]; 
            return lastOp.completed > 0 || lastOp.state === 'green';
        });

        anyLocalChildLastOpStarted = children.some(cId => {
            let chNode = allNodesMap[cId];
            if (!chNode || !chNode.operations || chNode.operations.length === 0) return false;
            if (chNode.bucket !== node.bucket) return false; 
            let lastOp = chNode.operations[chNode.operations.length - 1]; 
            return lastOp.state === 'blue' || lastOp.state === 'blue_0' || lastOp.completed > 0 || lastOp.state === 'green';
        });
    }

    let stateMachine = [];
    let hasActive = false;
    let len = (node.operations && node.operations.length > 0) ? node.operations.length : 0;
    
    for (let i = 0; i < len; i++) {
        let op = node.operations[i];
        let state = '';
        
        if (op.state === 'green' || op.completed >= node.planQty) {
            state = 'past';
        } else if (op.state === 'blue' || op.completed > 0) {
            state = 'active'; 
            hasActive = true;
        } else if (op.state === 'blue_0') {
            state = 'active_0'; 
            hasActive = true;
        } else {
            if (i === 0) {
                if (children.length === 0) {
                    state = 'waiting'; 
                } else {
                    if (allChildrenHavePieces) state = 'waiting'; 
                    else if (anyLocalChildLastOpStarted) state = 'future'; 
                    else state = 'hidden'; 
                }
            } else {
                let prev = stateMachine[i - 1];
                if (prev === 'past' || prev === 'active') {
                    state = 'waiting'; 
                } else if (prev === 'active_0') {
                    state = 'future'; 
                } else {
                    state = 'hidden'; 
                }
            }
        }
        stateMachine.push(state);
    }

    return { allChildrenDone, stateMachine, hasActive };
}

// --- AUTO-ADAPTIVE DASHBOARD ENGINE (БАЛАНСИРАНЕ НА КОЛОНИ & ТВ АВТО-ПОБИРАНЕ) ---
function autoAdjustDashboardToPlan(nodes) {
    if (!nodes) return;
    const topRowEl = document.querySelector('.top-row');
    const bottomRowEl = document.querySelector('.bottom-row');
    const winRotorsEl = document.querySelector('.window-rotors');
    const winStatoriEl = document.querySelector('.window-statori');
    const winAssemblyEl = document.querySelector('.window-assembly');
    if (topRowEl) topRowEl.style.flex = '';
    if (bottomRowEl) bottomRowEl.style.flex = '';
    if (winRotorsEl) winRotorsEl.classList.remove('dense-rotors');
    if (winStatoriEl) winStatoriEl.style.flex = '';
    if (winAssemblyEl) winAssemblyEl.style.flex = '';
}

function splitPlanGroupsToTwoCols(containerId, minRowsPerGroup) {
    const el = document.getElementById(containerId);
    if (!el) return false;
    let changed = false;
    el.querySelectorAll('.plan-group').forEach(pg => {
        const rows = pg.querySelectorAll(':scope > .family-row');
        if (rows.length >= minRowsPerGroup) {
            pg.classList.add('two-col-plan');
            changed = true;
        }
    });
    return changed;
}

function balanceDashboardColumns() {
    document.querySelectorAll('.plan-group.two-col-plan').forEach(pg => pg.classList.remove('two-col-plan'));

    const topRow = document.querySelector('.top-row');
    const bottomRow = document.querySelector('.bottom-row');
    const winTiela = document.querySelector('.window-tiela');
    const capsZone = document.querySelector('.caps-stack-zone');
    const winMpr = document.querySelector('.window-mpr');
    const winStatori = document.querySelector('.window-statori');
    const winRotors = document.querySelector('.window-rotors');
    const winAssembly = document.querySelector('.window-assembly');

    if (topRow) topRow.style.alignItems = 'flex-start';
    if (bottomRow) bottomRow.style.alignItems = 'flex-start';

    if (winTiela && capsZone && winMpr && winStatori) {
        const hTiela = winTiela.offsetHeight;
        const hCaps = capsZone.offsetHeight;
        const hMpr = winMpr.offsetHeight;
        const hStatori = winStatori.offsetHeight;

        const baseTopMax = Math.max(hMpr, hStatori, 1);
        if (hCaps > Math.max(hTiela, hMpr, hStatori) * 1.15) {
            splitPlanGroupsToTwoCols('w-zadni', 4);
            splitPlanGroupsToTwoCols('w-predni', 5);
        }
        if (hTiela > Math.max(capsZone.offsetHeight, baseTopMax) * 1.18) {
            splitPlanGroupsToTwoCols('w-tiela', 6);
        }
        if (hStatori > Math.max(winTiela.offsetHeight, capsZone.offsetHeight, hMpr) * 1.18) {
            splitPlanGroupsToTwoCols('w-statori', 5);
        }
    }

    if (winRotors && winAssembly) {
        if (winAssembly.offsetHeight > winRotors.offsetHeight * 1.12) {
            splitPlanGroupsToTwoCols('w-assembly', 6);
        }
    }

    if (topRow) topRow.style.alignItems = '';
    if (bottomRow) bottomRow.style.alignItems = '';
}

// --- RENDERING ---
function drawDashboard(jsonString) {
    if (!jsonString) return;
    const data = JSON.parse(jsonString);
    if (data.error) { document.getElementById('error-box').innerText = data.error; return; }

    document.getElementById('loading').style.display = 'none';
    globalConnections = data.connections || [];
    
    // Автоматично наместване на таблото спрямо броя детайли в заредения план
    autoAdjustDashboardToPlan(data.nodes);
    
    domIdMap = {};
    domIdCounter = 0;

    const allNodesMap = {};
    if (data.nodes) {
        Object.values(data.nodes).forEach(bucket => {
            if(Array.isArray(bucket)) bucket.forEach(n => allNodesMap[n.id] = n);
        });
    }
    
    const childMap = {}; 
    const parentMap = {};
    liveAdjDown = {};
    liveAdjUp = {};
    globalConnections.forEach(c => {
        if (!childMap[c.to]) childMap[c.to] = [];
        childMap[c.to].push(c.from);
        parentMap[c.from] = c.to;
        if (!liveAdjDown[c.to]) liveAdjDown[c.to] = new Set();
        liveAdjDown[c.to].add(c.from);
        if (!liveAdjUp[c.from]) liveAdjUp[c.from] = new Set();
        liveAdjUp[c.from].add(c.to);
    });

    const renderFamilyBOMBucket = (nodeArray, containerId) => {
        const container = document.getElementById(containerId);
        if (!container) return;
        if (!nodeArray || !Array.isArray(nodeArray) || nodeArray.length === 0) {
            if (container.innerHTML !== '') {
                container.innerHTML = '';
            }
            renderedHtmlCache[containerId] = '';
            return;
        }

        const plans = {};
        nodeArray.forEach(n => {
            if (!plans[n.planMonth]) plans[n.planMonth] = [];
            plans[n.planMonth].push(n);
        });
        
        let finalHTML = '';

        for (const [planMonth, nodes] of Object.entries(plans)) {
            const nodeIds = new Set(nodes.map(n => n.id));
            const adj = {};
            nodes.forEach(n => adj[n.id] = []);

            const localConns = globalConnections.filter(c => nodeIds.has(c.from) && nodeIds.has(c.to));
            localConns.forEach(c => {
                let fromNode = nodes.find(n => n.id === c.from);
                let toNode = nodes.find(n => n.id === c.to);
                let isFromSpool = fromNode && fromNode.partType && fromNode.partType.trim().toLowerCase() === "макарички";
                let isToSpool = toNode && toNode.partType && toNode.partType.trim().toLowerCase() === "макарички";
                
                if (isFromSpool !== isToSpool) {
                    return; // Не ги групираме заедно, ако едното е макара, а другото не
                }

                adj[c.from].push(c.to);
                adj[c.to].push(c.from); 
            });
            
            const visited = new Set();
            const families = [];

            nodes.forEach(n => {
                if (!visited.has(n.id)) {
                    const familyNodes = [];
                    const queue = [n.id];
                    visited.add(n.id);

                    while (queue.length > 0) {
                        const curr = queue.shift();
                        familyNodes.push(nodes.find(x => x.id === curr));
                        adj[curr].forEach(neighbor => {
                            if (!visited.has(neighbor)) {
                                visited.add(neighbor);
                                queue.push(neighbor);
                            }
                        });
                    }
                    families.push(familyNodes);
                }
            });
            
            families.sort((a, b) => {
                let aHasSpool = a.some(n => n.partType && n.partType.trim().toLowerCase() === "макарички");
                let bHasSpool = b.some(n => n.partType && n.partType.trim().toLowerCase() === "макарички");
                if (aHasSpool && !bHasSpool) return 1;
                if (!aHasSpool && bHasSpool) return -1;
                return b.length - a.length; // по-големите семейства първи
            });
            
            let planHTML = `<div class="plan-group"><div class="plan-label">ПЛАН: ${escapeHtml(planMonth)}</div>`;

            families.forEach(famNodes => {
                const childrenMap = {};
                famNodes.forEach(n => childrenMap[n.id] = []);
                
                globalConnections.forEach(c => {
                    if (childrenMap.hasOwnProperty(c.from) && childrenMap.hasOwnProperty(c.to)) {
                        childrenMap[c.to].push(c.from); 
                    }
                });

                const calculatedLevels = {};
                const visitedForLevel = new Set(); 
                
                const levels = {};
                famNodes.forEach(fn => {
                    const lvl = getBottomUpLevel(fn.id, childrenMap, calculatedLevels, visitedForLevel);
                    if (!levels[lvl]) levels[lvl] = [];
                    levels[lvl].push(fn);
                });
                
                let familyHTML = `<div class="family-row">`;
                const sortedLevels = Object.keys(levels).map(Number).sort((a, b) => a - b);
                
                sortedLevels.forEach(lvl => {
                    let colHTML = `<div class="bom-column">`;
                    
                    levels[lvl].sort((a, b) => {
                        let aIsSpool = a.partType && a.partType.trim().toLowerCase() === "макарички";
                        let bIsSpool = b.partType && b.partType.trim().toLowerCase() === "макарички";
                        if (aIsSpool && !bIsSpool) return 1;
                        if (!aIsSpool && bIsSpool) return -1;
                        return 0;
                    }).forEach(node => {
                        colHTML += generateNodeHTML(node, parentMap, childMap, allNodesMap);
                    });
                    colHTML += `</div>`;
                    familyHTML += colHTML;
                });
                familyHTML += `</div>`;
                planHTML += familyHTML;
            });
            planHTML += `</div>`;
            finalHTML += planHTML;
        }

        // DOM Rendering optimization: only update if changed
        if (renderedHtmlCache[containerId] !== finalHTML) {
            container.innerHTML = finalHTML;
            renderedHtmlCache[containerId] = finalHTML;
        }
    };

    renderFamilyBOMBucket(data.nodes.tiela || [], 'w-tiela');
    renderFamilyBOMBucket(data.nodes.predni || [], 'w-predni');
    renderFamilyBOMBucket(data.nodes.zadni || [], 'w-zadni');
    renderFamilyBOMBucket(data.nodes.mpr || [], 'w-mpr');
    
    renderFamilyBOMBucket(data.nodes.rotors_var11 || data.nodes.var11 || [], 'w-var11');
    renderFamilyBOMBucket(data.nodes.rotors_var25 || data.nodes.var25 || [], 'w-var25');
    renderFamilyBOMBucket(data.nodes.bearings || [], 'w-bearings');
    
    renderFamilyBOMBucket(data.nodes.small_pins || [], 'w-small-pins');
    renderFamilyBOMBucket(data.nodes.small_studs || [], 'w-small-studs');
    renderFamilyBOMBucket(data.nodes.small_rotors || [], 'w-small-rotors');
    renderFamilyBOMBucket(data.nodes.small_spools || [], 'w-small-spools'); 
    renderFamilyBOMBucket(data.nodes.small_others || [], 'w-small-others');
    
    renderFamilyBOMBucket(data.nodes.small_rotors_var11 || [], 'w-temp-rotors-11');
    renderFamilyBOMBucket(data.nodes.small_rotors_var25 || [], 'w-temp-rotors-25');
    
    renderFamilyBOMBucket(data.nodes.statori || [], 'w-statori');
    renderFamilyBOMBucket(data.nodes.assembly || [], 'w-assembly');

    function appendColumn(sourceId, targetWindowId, titleText) {
        const winContainer = document.getElementById(targetWindowId);
        const sourceContainer = document.getElementById(sourceId);
        const colClass = 'appended-' + sourceId;

        if (winContainer && (!sourceContainer || sourceContainer.innerHTML.trim() === '')) {
            winContainer.querySelectorAll('.' + colClass).forEach(staleCol => {
                const row = staleCol.parentElement;
                const prev = staleCol.previousElementSibling;
                if (prev && prev.tagName === 'DIV' && !prev.className && prev.style.width === '40px') {
                    prev.remove();
                } else {
                    const next = staleCol.nextElementSibling;
                    if (next && next.tagName === 'DIV' && !next.className && next.style.width === '40px' && !staleCol.previousElementSibling) {
                        next.remove();
                    }
                }
                staleCol.remove();
                if (row && row.classList.contains('family-row') && row.children.length === 0) {
                    const pg = row.closest('.plan-group');
                    row.remove();
                    if (pg && pg.children.length === 0) pg.remove();
                }
            });
            return;
        }

        if (winContainer && sourceContainer && sourceContainer.innerHTML.trim() !== '') {
            let lastRow = null;
            const familyRows = winContainer.querySelectorAll('.family-row');
            if (familyRows.length > 0) {
                lastRow = familyRows[familyRows.length - 1];
            } else {
                const planGroup = document.createElement('div');
                planGroup.className = 'plan-group';
                lastRow = document.createElement('div');
                lastRow.className = 'family-row';
                planGroup.appendChild(lastRow);
                winContainer.appendChild(planGroup);
            }
            
            let existingCol = lastRow.querySelector('.' + colClass);
            
            if (!existingCol) {
                if (lastRow.children.length > 0) {
                    const spacer = document.createElement('div');
                    spacer.style.width = "40px";
                    lastRow.appendChild(spacer);
                }
                    
                // Нова колона
                existingCol = document.createElement('div');
                existingCol.className = 'bom-column ' + colClass;
                if (titleText) {
                    existingCol.innerHTML = `<span class="lane-title" style="margin-bottom: 8px;">${escapeHtml(titleText)}</span>`;
                }
                lastRow.appendChild(existingCol);
            } else {
                let titleNode = existingCol.querySelector('.lane-title');
                existingCol.innerHTML = '';
                if (titleNode) existingCol.appendChild(titleNode);
            }
            
            // Взимаме всички детайли
            const nodes = sourceContainer.querySelectorAll('.vsm-node');
            
            if (sourceId === 'w-small-pins' || sourceId === 'w-small-studs') {
                const rowWrapper = document.createElement('div');
                rowWrapper.style.display = 'flex';
                rowWrapper.style.flexDirection = 'row';
                rowWrapper.style.gap = '20px';
                nodes.forEach(n => rowWrapper.appendChild(n));
                existingCol.appendChild(rowWrapper);
            } else {
                nodes.forEach(n => existingCol.appendChild(n));
            }
            
            // Скриваме оригиналния контейнер (ако е видим)
            const lane = sourceContainer.closest('.lane');
            if (lane) lane.style.display = 'none';
            
            sourceContainer.innerHTML = '';
            renderedHtmlCache[sourceId] = '';
        }
    }

    appendColumn('w-temp-rotors-11', 'w-var11', '');
    appendColumn('w-temp-rotors-25', 'w-var25', '');
    appendColumn('w-small-pins', 'w-var25', 'ЩИФТОВЕ');
    
    appendColumn('w-small-rotors', 'w-bearings', 'ПАКЕТИ');
    appendColumn('w-small-studs', 'w-bearings', 'ШПИЛКИ');
    appendColumn('w-small-others', 'w-bearings', 'ДРУГИ');

    const studsContainer = document.getElementById('w-small-studs');
    if (studsContainer) {
        const smallDetailsWindow = studsContainer.closest('.window');
        if (smallDetailsWindow) {
            smallDetailsWindow.style.display = 'none';
        }
    }

    bindLiveFocusEvents();
    if (lockedLiveNodeId && !domIdMap[lockedLiveNodeId]) {
        lockedLiveNodeId = null;
    }
    if (hoveredLiveNodeId && !domIdMap[hoveredLiveNodeId]) {
        hoveredLiveNodeId = null;
    }
    applyLiveFocus(lockedLiveNodeId || hoveredLiveNodeId);

    setTimeout(() => {
        if (typeof window.applyMonitorLayoutAndZoom === 'function') {
            window.applyMonitorLayoutAndZoom();
        } else {
            drawArrows();
        }
        applyLiveFocus(lockedLiveNodeId || hoveredLiveNodeId);
    }, 50);
}

function getLiveFocusChain(startNodeId) {
    const chain = new Set([startNodeId]);
    const walkDown = (id) => {
        const kids = liveAdjDown[id];
        if (!kids) return;
        kids.forEach(k => {
            if (!chain.has(k)) {
                chain.add(k);
                walkDown(k);
            }
        });
    };
    const walkUp = (id) => {
        const pars = liveAdjUp[id];
        if (!pars) return;
        pars.forEach(p => {
            if (!chain.has(p)) {
                chain.add(p);
                walkUp(p);
            }
        });
    };
    walkDown(startNodeId);
    walkUp(startNodeId);
    return chain;
}

function applyLiveFocus(focusNodeId) {
    const wrapper = document.getElementById('dashboard-wrapper');
    const svg = document.getElementById('svg-overlay');
    if (!wrapper) return;

    if (!focusNodeId) {
        wrapper.classList.remove('live-focus-active');
        if (svg) svg.classList.remove('live-focus-active');
        wrapper.querySelectorAll('.vsm-node.is-chain-highlighted, .vsm-node.is-chain-selected').forEach(el => {
            el.classList.remove('is-chain-highlighted', 'is-chain-selected');
        });
        if (svg) {
            svg.querySelectorAll('.live-arrow-item.is-chain-highlighted').forEach(el => {
                el.classList.remove('is-chain-highlighted');
                if (el.tagName && el.tagName.toLowerCase() === 'path' && el.hasAttribute('marker-end')) {
                    el.setAttribute('marker-end', 'url(#arrow)');
                }
            });
        }
        return;
    }

    const chain = getLiveFocusChain(focusNodeId);
    wrapper.classList.add('live-focus-active');
    if (svg) svg.classList.add('live-focus-active');

    wrapper.querySelectorAll('.vsm-node').forEach(card => {
        const nId = card.getAttribute('data-node-id');
        if (nId && chain.has(nId)) {
            card.classList.add('is-chain-highlighted');
            if (nId === focusNodeId) {
                card.classList.add('is-chain-selected');
            } else {
                card.classList.remove('is-chain-selected');
            }
        } else {
            card.classList.remove('is-chain-highlighted', 'is-chain-selected');
        }
    });

    if (svg) {
        svg.querySelectorAll('.live-arrow-item').forEach(el => {
            const fromId = el.getAttribute('data-arrow-from');
            const toId = el.getAttribute('data-arrow-to');
            if (fromId && toId && chain.has(fromId) && chain.has(toId)) {
                el.classList.add('is-chain-highlighted');
                if (el.tagName && el.tagName.toLowerCase() === 'path' && el.hasAttribute('marker-end')) {
                    el.setAttribute('marker-end', 'url(#arrow-focus)');
                }
            } else {
                el.classList.remove('is-chain-highlighted');
                if (el.tagName && el.tagName.toLowerCase() === 'path' && el.hasAttribute('marker-end')) {
                    el.setAttribute('marker-end', 'url(#arrow)');
                }
            }
        });
    }
}

function bindLiveFocusEvents() {
    const wrapper = document.getElementById('dashboard-wrapper');
    if (!wrapper || wrapper.dataset.liveFocusBound === '1') return;
    wrapper.dataset.liveFocusBound = '1';

    wrapper.addEventListener('mouseover', (e) => {
        const card = e.target.closest('.vsm-node');
        if (!card) {
            if (hoveredLiveNodeId !== null) {
                hoveredLiveNodeId = null;
                if (!lockedLiveNodeId) applyLiveFocus(null);
            }
            return;
        }
        const nId = card.getAttribute('data-node-id');
        if (!nId || hoveredLiveNodeId === nId) return;
        hoveredLiveNodeId = nId;
        if (!lockedLiveNodeId) {
            applyLiveFocus(nId);
        }
    });

    wrapper.addEventListener('mouseleave', () => {
        hoveredLiveNodeId = null;
        if (!lockedLiveNodeId) {
            applyLiveFocus(null);
        }
    });

    wrapper.addEventListener('click', (e) => {
        if (e.target.closest('.harmony-toggle, a, .material-warning-trigger, button, .tv-control-bar')) return;
        const card = e.target.closest('.vsm-node');
        if (!card) {
            if (lockedLiveNodeId) {
                lockedLiveNodeId = null;
                applyLiveFocus(null);
            }
            return;
        }
        const nId = card.getAttribute('data-node-id');
        if (!nId) return;
        if (lockedLiveNodeId === nId) {
            lockedLiveNodeId = null;
            applyLiveFocus(hoveredLiveNodeId || null);
        } else {
            lockedLiveNodeId = nId;
            applyLiveFocus(nId);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && lockedLiveNodeId) {
            lockedLiveNodeId = null;
            applyLiveFocus(hoveredLiveNodeId || null);
        }
    });
}

function generateNodeHTML(node, parentMap, childMap, allNodesMap) {
    let dId = getDomId(node.id);

    const isRoot = !parentMap[node.id]; 
    const directQty = Math.round((node.directPlanQty || 0) * 100) / 100;
    const childQty = Math.round((node.childPlanQty || 0) * 100) / 100;
    const isHybridPlan = directQty > 0 && !isRoot;
    const rootMarker = isRoot
        ? '<span style="margin-right:4px; color:#fb923c;" title="Краен Детайл (План)">🔸</span>'
        : (isHybridPlan
            ? `<span style="margin-right:4px; color:#fb923c;" title="Краен Детайл (${directQty} бр. за изпращане + ${childQty} бр. за влагане)">🔸</span>`
            : '');
    const hybridBreakdownHTML = isHybridPlan
        ? ` <span style="color:#fb923c; font-weight:800; font-size:0.88em;" title="${directQty} бр. краен продукт (отделно изпращане) + ${childQty} бр. за влагане в други детайли">(🔸${directQty} + ➔${childQty})</span>`
        : '';
    const packageMarker = (node.packagedQty && node.packagedQty > 0) ? `<span style="margin-left:8px; font-weight:800; color:#d97706; background:#fef3c7; padding:2px 6px; border-radius:6px; font-size:0.9em; box-shadow:0 1px 2px rgba(0,0,0,0.1);" title="${node.packagedQty} бр. опаковани">📦 ${node.packagedQty}</span>` : '';
    
    let headerQty = 0;
    let headerScrap = 0;

    const formatHeaderQty = (c, p, scrap) => {
        let scrapStr = (scrap && scrap > 0) ? `<span style="color:#ef4444; font-weight:bold;">(-${scrap})</span>` : '';
        return c > p ? `${p}(+${c - p})${scrapStr}/${p}` : `${c}${scrapStr}/${p}`;
    };

    if (node.operations && node.operations.length > 0) {
        let lastOp = node.operations[node.operations.length - 1];
        headerQty = lastOp.completed || 0;
        headerScrap = lastOp.scrapped || 0;
    } else {
        headerQty = node.warehouseQty || 0; 
    }
    
    const rawDrawingUrl = String(node.drawingUrl || '').trim();
    const drawingLinkHTML = /^https?:\/\//i.test(rawDrawingUrl)
        ? `<a href="${escapeHtml(rawDrawingUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none; margin-left:6px;" title="Отвори чертеж">📐</a>` : '';
        
    const componentScrapHTML = (node.totalScrappedAsComponent && node.totalScrappedAsComponent > 0) ? `<span style="margin-left:8px; color:#ef4444; font-weight:900; font-size:1em;" title="Бракувани като компонент">❌: ${node.totalScrappedAsComponent} бр.</span>` : '';
        
    let opsHTML = '';
    let titleClass = 'title-gray';

    let children = childMap[node.id] || [];
    
    const { allChildrenDone, stateMachine, hasActive } = calculateOperationStates(node, children, allNodesMap);

    if (node.operations && node.operations.length > 0) {
        let len = node.operations.length;
        let allOpsDone = node.operations.every(o => o.state === 'green' || o.completed >= node.planQty);

        const formatQty = (c, p, scrap) => {
            let scrapStr = (scrap && scrap > 0) ? `<span style="color:#ef4444; font-weight:bold;">(-${scrap})</span>` : '';
            return c > p ? `${p}(+${c - p})${scrapStr}/${p}` : `${c}${scrapStr}/${p}`;
        };

        const formatPast = (op) => `<span class="op-text op-past">${escapeHtml(op.name)} | ${formatQty(op.completed, node.planQty, op.scrapped)}</span>`;
        const formatFuture = (op) => `<span class="op-text op-future">${escapeHtml(op.name)} | ${formatQty(0, node.planQty, op.scrapped)}</span>`;
        const formatActive = (op) => {
            let colorClass = (op.latestStatus === 'Започната') ? 'active' : 'waiting';
            return `<span class="op-text op-focus ${colorClass}">${escapeHtml(op.name)} | ${formatQty(op.completed, node.planQty, op.scrapped)}</span>`;
        };
        const formatWaiting = (op) => `<span class="op-text op-focus waiting">${escapeHtml(op.name)} | ${formatQty(op.completed, node.planQty, op.scrapped)}</span>`;
        const formatFinishedAll = (op) => `<span class="op-text op-finished-all">${escapeHtml(op.name)} | ${formatQty(op.completed, node.planQty, op.scrapped)}</span>`;

        if (allOpsDone) {
            titleClass = 'title-green';
            opsHTML = ''; // Completely hide operations to save screen space when the part is fully ready
        } else {
            if (hasActive) titleClass = 'title-blue';

            let pastHiddenArr = [];
            let visibleOpsHtml = '';
            let pastCount = stateMachine.filter(s => s === 'past').length;
            let currentPastIndex = 0;

            for (let i = 0; i < len; i++) {
                let op = node.operations[i];
                let state = stateMachine[i];

                if (state === 'past') {
                    currentPastIndex++;
                    if (currentPastIndex < pastCount) {
                        pastHiddenArr.push(formatPast(op)); 
                    } else {
                        if (visibleOpsHtml !== '') visibleOpsHtml += ' <span class="arr">➔</span> ';
                        visibleOpsHtml += formatPast(op); 
                    }
                } else if (state === 'active' || state === 'active_0') {
                    if (visibleOpsHtml !== '') visibleOpsHtml += ' <span class="arr">➔</span> ';
                    visibleOpsHtml += formatActive(op);
                } else if (state === 'waiting') {
                    if (visibleOpsHtml !== '') visibleOpsHtml += ' <span class="arr">➔</span> ';
                    visibleOpsHtml += formatWaiting(op);
                } else if (state === 'future') {
                    if (visibleOpsHtml === '') {
                        visibleOpsHtml += `<span class="op-text op-future"><span class="arr">➔</span> ${escapeHtml(op.name)} | 0/${node.planQty}</span>`;
                    } else {
                        visibleOpsHtml += ' <span class="arr">➔</span> ' + formatFuture(op);
                    }
                }
            }

            let opsHTMLContent = '';
            if(pastHiddenArr.length > 0) {
                const hKey = `past_${dId}`;
                const stableHarmonyKey = `past___${node.id}`;
                const isExpanded = expandedHarmonyIds.has(stableHarmonyKey);
                const btnText = isExpanded ? '◀' : '⋯';
                const btnTitle = isExpanded ? 'Скрий предходните операции' : 'Покажи предходните операции';
                const btnStyle = isExpanded ? ' style="color:#60a5fa; background:rgba(59,130,246,0.15);"' : '';
                const histClass = isExpanded ? '' : ' class="hidden-history"';
                opsHTMLContent += `<span class="harmony-toggle" onclick="toggleHarmony('${hKey}')" id="btn_${hKey}" data-harmony-key="${escapeHtml(stableHarmonyKey)}" title="${btnTitle}"${btnStyle}>${btnText}</span> `;
                opsHTMLContent += `<span id="hist_${hKey}"${histClass}>${pastHiddenArr.join(' <span class="arr">➔</span> ')} <span class="arr">➔</span> </span>`;
            }
            
            opsHTMLContent += visibleOpsHtml;

            if (opsHTMLContent.trim() !== '') {
                opsHTML = `<div class="vsm-ops">${opsHTMLContent}</div>`;
            }
        }
    }
    
    if (children.length > 0 && allChildrenDone && isRoot && titleClass !== 'title-green') {
        titleClass = 'title-yellow'; 
    }

    return `
        <div class="vsm-node" id="card_${dId}" data-node-id="${escapeHtml(node.id)}" data-part-type="${escapeHtml(node.partType || '')}">
        <div class="vsm-header">
            <span class="vsm-title ${titleClass}">${rootMarker}${escapeHtml(node.displayName)}${drawingLinkHTML}${componentScrapHTML}${packageMarker}</span>
            <span class="vsm-qty">| ${formatHeaderQty(headerQty, node.planQty, headerScrap)}${hybridBreakdownHTML}</span>
        </div>
        ${opsHTML !== '' ? opsHTML : ''}
        </div>
    `;
}

function drawArrows() {
    const svg = document.getElementById('svg-overlay');
    const wrapper = document.getElementById('dashboard-wrapper');
    if (!svg || !wrapper) return;

    const zoom = window._currentMonitorZoom || 1.0;
    const wrapRect = wrapper.getBoundingClientRect();
    const scrollH = Math.max(wrapper.scrollHeight, wrapper.offsetHeight);
    const scrollW = Math.max(wrapper.scrollWidth, wrapper.offsetWidth);
    svg.style.height = scrollH + "px";
    svg.style.width = scrollW + "px";

    let html = `<defs>
        <marker id="arrow" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 14 7 L 0 14 z" fill="#64748b" /></marker>
        <marker id="arrow-focus" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 14 7 L 0 14 z" fill="#38bdf8" /></marker>
        <marker id="arrow-spool" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 14 7 L 0 14 z" fill="#f3f3f3" /></marker>
    </defs>`;

    // Generate strict clip paths for each window body in wrapper-local coordinates
    const windowBodies = document.querySelectorAll('.window-body');
    windowBodies.forEach((wb, i) => {
        const rect = wb.getBoundingClientRect();
        const clipX = (rect.left - wrapRect.left) / zoom;
        const clipY = (rect.top - wrapRect.top) / zoom;
        html += `<clipPath id="clip_win_${i}"><rect x="${clipX}" y="${clipY}" width="${rect.width / zoom}" height="${rect.height / zoom}" /></clipPath>`;
        wb.dataset.clipId = `clip_win_${i}`;
    });
    
    globalConnections.forEach(conn => {
        let childDId = domIdMap[conn.from];
        let parentDId = domIdMap[conn.to];
        if (!childDId || !parentDId) return;

        const cardChild = document.getElementById(`card_${childDId}`);
        const cardParent = document.getElementById(`card_${parentDId}`);
        
        if (cardChild && cardParent) {
            const winChild = cardChild.closest('.window-body');
            const winParent = cardParent.closest('.window-body');
            // Strict check: both must exist and be in the EXACT same window body
            if (!winChild || !winParent || winChild !== winParent) return;

            const sourceTitle = cardChild.querySelector('.vsm-title');
            const sourceQty = cardChild.querySelector('.vsm-qty');
            const targetEl = cardParent.querySelector('.vsm-title');

            if (sourceTitle && targetEl) {
                const rsTitle = sourceTitle.getBoundingClientRect();
                const rsQty = sourceQty ? sourceQty.getBoundingClientRect() : rsTitle;
                const rt = targetEl.getBoundingClientRect();

                const startX = (rsQty.right - wrapRect.left) / zoom + 4;
                const startY = ((rsTitle.top + rsTitle.height / 2) - wrapRect.top) / zoom;
                const endX = (rt.left - wrapRect.left) / zoom - 6;
                const endY = ((rt.top + rt.height / 2) - wrapRect.top) / zoom;
                
                const cpX = startX + (endX - startX) * 0.4;
                
                let fromType = cardChild.getAttribute('data-part-type') || '';
                let toType = cardParent.getAttribute('data-part-type') || '';
                let fromCode = (sourceTitle.innerText || '').toLowerCase();
                let toCode = (targetEl.innerText || '').toLowerCase();

                let isFromSpool = fromType.trim().toLowerCase() === "макарички" || (fromCode.includes("макара") && !fromCode.includes("без макара"));
                let isToSpool = toType.trim().toLowerCase() === "макарички" || (toCode.includes("макара") && !toCode.includes("без макара"));
                let isFromRotorPacket = fromType.toLowerCase().includes("роторен пакет") || fromCode.includes("роторен пак");
                let isToRotorPacket = toType.toLowerCase().includes("роторен пакет") || toCode.includes("роторен пак");
                let isFromPin = fromType.toLowerCase().includes("щифт") || fromCode.includes("щифт");
                let isToPin = toType.toLowerCase().includes("щифт") || toCode.includes("щифт");

                let fromLower = conn.from.toLowerCase();
                let color = "#94a3b8"; // пастелно сиво (по подразбиране)
                
                if (fromLower.includes("отстъп")) color = "#60a5fa"; 
                else if (fromLower.includes("процеп")) color = "#f87171"; 
                else if (fromLower.includes("напудрена")) color = "#fb923c"; 
                else if (fromLower.includes("едн. чел.")) color = "#4ade80"; 
                else if (fromLower.includes("двуст")) color = "#c084fc"; 
                else if (fromLower.includes("11")) color = "#facc15"; // жълто за вар 11
                else if (fromLower.includes("25")) color = "#2dd4bf"; // тюркоаз за вар 25
                else if (fromLower.includes("мулти")) color = "#f472b6"; // розово за мулти
                else if (fromLower.includes("nr")) color = "#a3e635"; // светлозелено за NR
                else if (fromLower.includes("тефлон")) color = "#f8fafc"; // чисто бяло за тефлонова макара (за разлика от синьото при отстъп)
                else color = "#818cf8"; // пастелно индиго
                
                let shape = 'circle';
                if (isFromRotorPacket) shape = 'triangle';
                if (isFromPin) shape = 'diamond';
                
                const renderShape = (cx, cy) => {
                    if (shape === 'circle') return `<circle cx="${cx}" cy="${cy}" r="6" fill="${color}" />`;
                    if (shape === 'triangle') return `<polygon points="${cx},${cy-7} ${cx-6},${cy+6} ${cx+6},${cy+6}" fill="${color}" />`;
                    if (shape === 'diamond') return `<polygon points="${cx},${cy-7} ${cx-6},${cy} ${cx},${cy+7} ${cx+6},${cy}" fill="${color}" />`;
                    return "";
                };

                const clipAttr = winChild.dataset.clipId ? `clip-path="url(#${winChild.dataset.clipId})"` : '';
                const arrowDataAttr = `class="live-arrow-item" data-arrow-from="${escapeHtml(conn.from)}" data-arrow-to="${escapeHtml(conn.to)}"`;

                if ((isFromSpool && !isToSpool) || (isFromRotorPacket && !isToRotorPacket) || (isFromPin && !isToPin)) {
                    let targetOffsetY = -10;
                    if (shape === 'triangle') targetOffsetY = -22; // По-нагоре
                    if (shape === 'diamond') targetOffsetY = 2;   // По-надолу
                    
                    html += `<g ${arrowDataAttr} ${clipAttr}>`;
                    html += renderShape(startX + 8, startY);
                    html += renderShape(endX - 12, endY + targetOffsetY);
                    html += `</g>`;
                } else if (endX < startX - 15) {
                    // Backwards connection (e.g. appended column on right consumed by part on left)
                    // Render clean matching indicator shapes instead of drawing a backwards line that cuts across other items
                    html += `<g ${arrowDataAttr} ${clipAttr}>`;
                    html += renderShape(startX + 8, startY);
                    html += renderShape(endX - 12, endY - 10);
                    html += `</g>`;
                } else {
                    let strokeColor = "#64748b";
                    let markerId = "url(#arrow)";
                    html += `<path ${arrowDataAttr} ${clipAttr} d="M ${startX} ${startY} C ${cpX} ${startY}, ${cpX} ${endY}, ${endX} ${endY}" fill="none" stroke="${strokeColor}" stroke-width="2.5" stroke-dasharray="4,4" marker-end="${markerId}" />`;
                }
            }
        }
    });

    svg.innerHTML = html;
    const activeFocusId = lockedLiveNodeId || hoveredLiveNodeId;
    if (activeFocusId) {
        applyLiveFocus(activeFocusId);
    }
}

let resizeFitTimer = null;
window.addEventListener('resize', () => {
    clearTimeout(resizeFitTimer);
    resizeFitTimer = setTimeout(() => {
        if (typeof window.applyMonitorLayoutAndZoom === 'function') {
            window.applyMonitorLayoutAndZoom();
        } else {
            requestAnimationFrame(drawArrows);
        }
    }, 80);
});

// Моментално синхронизиране на стрелки, кръгчета и триъгълничета при скрол в който и да е прозорец
document.addEventListener('scroll', () => {
    requestAnimationFrame(drawArrows);
}, { capture: true, passive: true });



