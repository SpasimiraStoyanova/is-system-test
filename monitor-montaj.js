const SUPABASE_URL = 'https://zdythzcgcjxwbxufunuh.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpkeXRoemNnY2p4d2J4dWZ1bnVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA2MTcxNTMsImV4cCI6MjA5NjE5MzE1M30.XGZX5DHhJCGz9X5s__3iuSghukjanyJmGKv8MLig_jE';
const client = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// --- GLOBAL STATE & CACHE ---
let globalConnections = [];
let domIdMap = {};
let domIdCounter = 0;
let renderedHtmlCache = {};
const expandedHarmonyIds = new Set();

const MONTAJ_ROOT_PALETTE = [
    '#38bdf8', // Sky
    '#4ade80', // Green
    '#c084fc', // Purple
    '#fb923c', // Orange
    '#f472b6', // Pink
    '#facc15', // Yellow
    '#2dd4bf', // Teal
    '#a3e635', // Lime
    '#f87171', // Coral
    '#818cf8'  // Indigo
];
let montajRootColorMap = {};
let montajNodeOwnersMap = {};
let montajAdjDown = {};
let montajAdjUp = {};
let lockedMontajNodeId = null;
let hoveredMontajNodeId = null;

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
    
    await initialFetch();
    loadData();
    setInterval(loadData, 15000); 
};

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
        setTimeout(() => drawArrows(), 50);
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
    while(true) {
        let query = client.from(table).select('*').range(from, from + step - 1);
        if (orderCol) query = query.order(orderCol, {ascending: true});
        let { data, error } = await query;
        if (error) return { data: allData, error };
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

    let activePlans = (plansRes.data || []).filter(p => ['Активен', 'Завършен', 'Опакован'].includes(p['Статус']));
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
async function loadData() {
    if (!staticCache.isLoaded) return;
    
    try {
        const dynamicData = await fetchDynamicData();
        
        if (dynamicData.plansData.length === 0) {
            document.getElementById('loading').style.display = 'none';
            return;
        }

        const { mergedNodes, connections, explicitPlanItems } = buildBOMTree(dynamicData.plansData, dynamicData.skladData);
        const masterData = categorizeParts(mergedNodes, dynamicData.reportsData, explicitPlanItems, connections, dynamicData.plansData, dynamicData.invGpData, dynamicData.invWipData);

        drawDashboard(JSON.stringify({ nodes: masterData, connections: connections }));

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
            client.from('plan').update({ 'Статус': 'Завършен' }).in('id', plansToComplete).then(res => {
                if (!res.error && plansToComplete.length > 0) console.log("Auto-completed plans:", plansToComplete);
            });
        }

    } catch (err) {
        document.getElementById('error-box').innerText = "Грешка: " + err.message;
        document.getElementById('loading').style.display = 'none';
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
                warehouseQty: row.ready_qty || 0,
                globalState: 'gray',
                operations: [],
                drawingUrl: row.drawing_url,
                partType: row.part_type ? String(row.part_type) : "",
                bucket: ""
            };
        }

        mergedNodes[mergedId].planIds.add(row.plan_id);
        mergedNodes[mergedId].planQty += (parseFloat(row.plan_qty) || 0);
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
        r._ts = tsStr ? new Date(tsStr).getTime() : 0;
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
                
                let routeMachine = String(route['\u041c\u0430\u0448\u0438\u043d\u0430'] || route['РњР°С€РёРЅР°'] || '').trim();
                n.operations.push({ name: opName, completed: doneQty, state: opState, scrapped: opScrap, latestStatus: latestStatus, machine: routeMachine });
                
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
        let state = 'hidden';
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

            // --- RENDERING ---
            function drawDashboard(jsonString) {
                if (!jsonString) return;
                const data = JSON.parse(jsonString);
                if (data.error) { document.getElementById('error-box').innerText = data.error; return; }

                document.getElementById('loading').style.display = 'none';
                globalConnections = data.connections || [];
                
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
                globalConnections.forEach(c => {
                    if (!childMap[c.to]) childMap[c.to] = [];
                    childMap[c.to].push(c.from);
                    parentMap[c.from] = c.to;
                });

                const renderFamilyBOMBucket = (nodeArray, containerId) => {
                    const container = document.getElementById(containerId);
                    if (!container) return;
                    if (!nodeArray || !Array.isArray(nodeArray) || nodeArray.length === 0) {
                        container.innerHTML = '';
                        return;
                    }

                    const plans = {};
                    nodeArray.forEach(n => {
                        if (!plans[n.planMonth]) plans[n.planMonth] = [];
                        plans[n.planMonth].push(n);
                    });
                    
                    let finalHTML = '';

                    for (const [planMonth, nodes] of Object.entries(plans)) {
                        let planHTML = `<div class="plan-group" style="width: 100%;"><div class="plan-label">ПЛАН: ${escapeHtml(planMonth)}</div>`;
                        planHTML += `<div class="family-row" style="flex-wrap: wrap;">`;
                        
                        nodes.forEach(n => {
                            planHTML += `<div class="node-column">` + generateNodeHTML(n, parentMap, childMap, allNodesMap) + `</div>`;
                        });
                        
                        planHTML += `</div></div>`;
                        finalHTML += planHTML;
                    }
                    container.innerHTML = finalHTML;
                };

                let variant = new URLSearchParams(window.location.search).get('v');
                if (variant) {
                    document.getElementById('monitorTitle').innerText = 'МОНИТОР МОНТАЖ (ВАР. ' + variant + ')';
                }

                const container = document.getElementById('w-resolvers');
                if (!container) return;

                let assemblyNodes = data.nodes.assembly || [];
                // Find root items in active plan
                let rootNodes = assemblyNodes.filter(n => !parentMap[n.id]);

                // Helper functions to check machine and package types
                function isMontaj1Machine(machStr) {
                    if (!machStr) return false;
                    let m = String(machStr).trim().toLowerCase();
                    // Exclude if it mentions 'РјРїСЂ' or 'РјР°РєР°СЂ'
                    if (m.includes('\u043c\u043f\u0440') || m.includes('\u043c\u0430\u043a\u0430\u0440')) {
                        return false;
                    }
                    // Must strictly contain 'РјРѕРЅС‚Р°Р¶ 1'
                    return m.includes('\u043c\u043e\u043d\u0442\u0430\u0436 1');
                }

                function isMontaj2Machine(machStr) {
                    if (!machStr) return false;
                    let m = String(machStr).trim().toLowerCase();
                    return m.includes('\u043c\u043e\u043d\u0442\u0430\u0436 2');
                }

                function hasTargetMachineOperation(node, targetVariant) {
                    if (!node) return false;
                    const checkMach = (mach) => {
                        if (targetVariant === '11') return isMontaj1Machine(mach);
                        if (targetVariant === '25') return isMontaj2Machine(mach);
                        return false;
                    };

                    if (node.operations && node.operations.some(o => checkMach(o.machine))) {
                        return true;
                    }

                    let codesToCheck = [
                        (node.code || '').trim().toLowerCase(),
                        (node.displayName || '').trim().toLowerCase()
                    ];
                    if (node.displayName && node.displayName.includes(' - ')) {
                        codesToCheck.push(node.displayName.split(' - ')[0].trim().toLowerCase());
                        codesToCheck.push(node.displayName.split(' - ')[1].trim().toLowerCase());
                    }

                    for (let c of codesToCheck) {
                        if (!c) continue;
                        let routes = staticCache.routesByDetail[c] || [];
                        if (routes.some(r => checkMach(r['\u041c\u0430\u0448\u0438\u043d\u0430'] || r['РњР°С€РёРЅР°']))) {
                            return true;
                        }
                    }
                    return false;
                }

                function isPacketNode(n) {
                    if (!n) return false;
                    let name = (n.displayName || '').toLowerCase();
                    let type = (n.partType || '').toLowerCase();
                    let code = (n.code || '').toLowerCase();

                    // Explicitly exclude covers/caps, packaging, assembled rotors, and shafts
                    if (name.includes('\u043a\u0430\u043f\u0430\u043a') || name.includes('\u043a\u0430\u043f\u0430\u0446') || name.includes('\u043a\u0430\u043f\u0430\u0447') || name.includes('kapak') ||
                        type.includes('\u043a\u0430\u043f\u0430\u043a') || type.includes('\u043a\u0430\u043f\u0430\u0446') ||
                        code.includes('\u043a\u0430\u043f\u0430\u043a') || code.includes('\u043a\u0430\u043f\u0430\u0446') ||
                        name.includes('\u043e\u043f\u0430\u043a\u043e\u0432') || type.includes('\u043e\u043f\u0430\u043a\u043e\u0432') || code.includes('\u043e\u043f\u0430\u043a\u043e\u0432') ||
                        name.includes('(\u043f\u0430\u043a. r3)') || code.includes('(\u043f\u0430\u043a. r3)') ||
                        name.includes('(r \u043f\u0430\u043a\u0435\u0442') || code.includes('(r \u043f\u0430\u043a\u0435\u0442') ||
                        name.includes('316') || name.includes('303') ||
                        type.includes('\u0440\u043e\u0442\u043e\u0440 \u0432\u0430\u0440') ||
                        name.includes('\u0432\u0430\u043b')) {
                        return false;
                    }

                    // Pure rotor and stator packets only
                    let isRotorPacket = type.includes('\u0440\u043e\u0442\u043e\u0440\u0435\u043d \u043f\u0430\u043a') ||
                                        name.includes('\u0440\u043e\u0442\u043e\u0440\u0435\u043d \u043f\u0430\u043a') ||
                                        code.includes('\u0440\u043e\u0442\u043e\u0440\u0435\u043d \u043f\u0430\u043a') ||
                                        name.includes('\u043d\u0430\u043f\u0443\u0434\u0440') || code.includes('\u043d\u0430\u043f\u0443\u0434\u0440');

                    let isStatorPacket = type.includes('\u0441\u0442\u0430\u0442\u043e\u0440\u0435\u043d \u043f\u0430\u043a') ||
                                         name.includes('\u0441\u0442\u0430\u0442\u043e\u0440\u0435\u043d \u043f\u0430\u043a') ||
                                         code.includes('\u0441\u0442\u0430\u0442\u043e\u0440\u0435\u043d \u043f\u0430\u043a');

                    return isRotorPacket || isStatorPacket;
                }

                let standaloneNodes = [];

                if (variant === '11' || variant === '25') {
                    // Filter according to route workstation (Montaj 1 strictly or Montaj 2)
                    rootNodes = rootNodes.filter(root => {
                        return hasTargetMachineOperation(root, variant);
                    });
                    if (variant === '11') {
                        const familyRoots = [];
                        rootNodes.forEach(root => {
                            const children = childMap[root.id] || [];
                            if (children.length === 0) {
                                standaloneNodes.push(root);
                            } else {
                                familyRoots.push(root);
                            }
                        });
                        rootNodes = familyRoots;
                    }
                } else if (variant) {
                    rootNodes = rootNodes.filter(root => {
                        let hasVariant = false;
                        if (root.displayName && (root.displayName.includes('\u0412\u0430\u0440. ' + variant) || root.displayName.includes('\u0412\u0430\u0440.' + variant) || root.code.includes(variant))) return true;
                        
                        function checkDescendants(nodeId) {
                            if (hasVariant) return;
                            let children = childMap[nodeId] || [];
                            for (let cId of children) {
                                let child = allNodesMap[cId];
                                if (child && child.displayName && (child.displayName.includes('\u0412\u0430\u0440. ' + variant) || child.displayName.includes('\u0412\u0430\u0440.' + variant))) {
                                    hasVariant = true;
                                    return;
                                }
                                checkDescendants(cId);
                            }
                        }
                        checkDescendants(root.id);
                        return hasVariant;
                    });
                }

                let groups = {};
                rootNodes.forEach(root => {
                    let pid = root.planMonth || root.planId;
                    if (!groups[pid]) groups[pid] = { root: [], level1: [], level2: [] };
                    
                    // Filter operations for Level 0 (Root resolver)
                    if (root.operations) {
                        root.operations = root.operations.filter(o => {
                            let name = o.name.toLowerCase();
                            let m = String(o.machine || '').toLowerCase();
                            if (variant === '11') {
                                return isMontaj1Machine(m) || name.includes('\u0441\u0433\u043b\u043e\u0431\u044f\u0432\u0430\u043d\u0435') || name.includes('\u0438\u0437\u043c\u0435\u0440\u0432\u0430\u043d\u0435');
                            }
                            if (variant === '25') {
                                return isMontaj2Machine(m) || name.includes('\u0441\u0433\u043b\u043e\u0431\u044f\u0432\u0430\u043d\u0435') || name.includes('\u0438\u0437\u043c\u0435\u0440\u0432\u0430\u043d\u0435');
                            }
                            return name.includes('\u0441\u0433\u043b\u043e\u0431\u044f\u0432\u0430\u043d\u0435') || name.includes('\u0438\u0437\u043c\u0435\u0440\u0432\u0430\u043d\u0435');
                        });
                    }
                    groups[pid].root.push(root);

                    let children = childMap[root.id] || [];
                    
                    // Find node with # to link shaft to it
                    let hashChildId = children.find(cId => {
                        let c = allNodesMap[cId];
                        return c && c.displayName && c.displayName.endsWith('#');
                    });

                    children.forEach(cId => {
                        let child = allNodesMap[cId];
                        if (child) {
                            // Packets do NOT go into Level 1 or Level 2 in variant 25 and 11
                            if ((variant === '25' || variant === '11') && isPacketNode(child)) return;

                            // 1. Ignore Shaft Var ... #
                            if (child.displayName && child.displayName.includes('\u0412\u0430\u043b \u0412\u0430\u0440') && child.displayName.includes('#')) return;

                            // 2. If Shaft Var ... (without #), move to Level 2 and link to hash node
                            if (child.displayName && child.displayName.includes('\u0412\u0430\u043b \u0412\u0430\u0440')) {
                                if (!groups[pid].level2.find(x => x.id === child.id)) {
                                    groups[pid].level2.push(child);
                                }
                                if (hashChildId) {
                                    parentMap[child.id] = hashChildId;
                                    let conn = globalConnections.find(c => c.from === child.id && c.to === root.id);
                                    if (conn) conn.to = hashChildId;
                                }
                            } else {
                                // Normal child in Level 1
                                if (child.operations) {
                                    child.operations = child.operations.filter(o => {
                                        let name = o.name.toLowerCase();
                                        let m = String(o.machine || '').toLowerCase();
                                        let isTargetM = false;
                                        if (variant === '11') isTargetM = isMontaj1Machine(m);
                                        if (variant === '25') isTargetM = isMontaj2Machine(m);
                                        return name.includes('\u0437\u0430\u0440\u0435\u0436\u0434\u0430\u043d\u0435') || name.includes('\u0445\u043e\u043d\u0438\u043d\u0433\u043e\u0432\u0430\u043d\u0435') || isTargetM;
                                    });
                                }
                                if (!groups[pid].level1.find(x => x.id === child.id)) {
                                    groups[pid].level1.push(child);
                                }
                            }

                            let grandchildren = childMap[child.id] || [];
                            grandchildren.forEach(gcId => {
                                let gchild = allNodesMap[gcId];
                                if (gchild) {
                                    // Packets do NOT go into Level 2
                                    if ((variant === '25' || variant === '11') && isPacketNode(gchild)) return;

                                    // Ignore Shaft Var ... #
                                    if (gchild.displayName && gchild.displayName.includes('\u0412\u0430\u043b \u0412\u0430\u0440') && gchild.displayName.includes('#')) return;

                                    if (!groups[pid].level2.find(x => x.id === gchild.id)) {
                                        groups[pid].level2.push(gchild);
                                    }
                                }
                            });
                        }
                    });
                });

                let finalHTML = '';
                montajRootColorMap = {};
                montajNodeOwnersMap = {};
                montajAdjDown = {};
                montajAdjUp = {};

                // Build multi-parent adjacency maps from globalConnections (from = child, to = parent)
                const connParentsByNode = {};
                const connChildrenByNode = {};
                globalConnections.forEach(c => {
                    if (!c || !c.from || !c.to) return;
                    if (!connParentsByNode[c.from]) connParentsByNode[c.from] = new Set();
                    connParentsByNode[c.from].add(c.to);
                    if (!connChildrenByNode[c.to]) connChildrenByNode[c.to] = new Set();
                    connChildrenByNode[c.to].add(c.from);

                    const fromDom = getDomId(c.from);
                    const toDom = getDomId(c.to);
                    if (!montajAdjUp[fromDom]) montajAdjUp[fromDom] = new Set();
                    montajAdjUp[fromDom].add(toDom);
                    if (!montajAdjDown[toDom]) montajAdjDown[toDom] = new Set();
                    montajAdjDown[toDom].add(fromDom);
                });

                for (const [planId, lvlData] of Object.entries(groups)) {
                    lvlData.level2 = lvlData.level2.filter(n => !isPacketNode(n));
                    lvlData.level1 = lvlData.level1.filter(n => !isPacketNode(n));

                    // Assign distinct colors to root resolvers & track their index
                    const rootIndexMap = {};
                    lvlData.root.forEach((r, idx) => {
                        rootIndexMap[r.id] = idx;
                        montajRootColorMap[r.id] = MONTAJ_ROOT_PALETTE[idx % MONTAJ_ROOT_PALETTE.length];
                        montajNodeOwnersMap[r.id] = new Set([r.id]);
                    });

                    // Propagate root ownership down Level 1 -> Level 2
                    const getRootOwners = (nodeId, visited = new Set()) => {
                        if (montajNodeOwnersMap[nodeId]) return montajNodeOwnersMap[nodeId];
                        if (visited.has(nodeId)) return new Set();
                        visited.add(nodeId);
                        const owners = new Set();
                        const parents = connParentsByNode[nodeId] ? Array.from(connParentsByNode[nodeId]) : [];
                        parents.forEach(pid => {
                            getRootOwners(pid, visited).forEach(rid => owners.add(rid));
                        });
                        montajNodeOwnersMap[nodeId] = owners;
                        return owners;
                    };
                    lvlData.level1.forEach(n => getRootOwners(n.id));
                    lvlData.level2.forEach(n => getRootOwners(n.id));

                    // Smart Barycenter Alignment: sort Level 1 next to its connected root resolvers
                    const l1OrigIdx = {};
                    lvlData.level1.forEach((n, i) => { l1OrigIdx[n.id] = i; });
                    lvlData.level1.sort((a, b) => {
                        const score = (node) => {
                            const directParents = connParentsByNode[node.id] ? Array.from(connParentsByNode[node.id]) : [];
                            const rootIdxs = directParents.filter(pid => rootIndexMap[pid] !== undefined).map(pid => rootIndexMap[pid]);
                            if (rootIdxs.length > 0) {
                                return { avg: rootIdxs.reduce((s, v) => s + v, 0) / rootIdxs.length, deg: rootIdxs.length };
                            }
                            const owners = Array.from(getRootOwners(node.id)).filter(rid => rootIndexMap[rid] !== undefined).map(rid => rootIndexMap[rid]);
                            if (owners.length > 0) {
                                return { avg: owners.reduce((s, v) => s + v, 0) / owners.length, deg: owners.length };
                            }
                            return { avg: 999999, deg: 999 };
                        };
                        const sa = score(a);
                        const sb = score(b);
                        if (Math.abs(sa.avg - sb.avg) > 0.001) return sa.avg - sb.avg;
                        if (sa.deg !== sb.deg) return sa.deg - sb.deg;
                        return (l1OrigIdx[a.id] || 0) - (l1OrigIdx[b.id] || 0);
                    });

                    // Smart Barycenter Alignment: sort Level 2 next to its connected Level 1 (or root) parents
                    const l1SortedIdx = {};
                    lvlData.level1.forEach((n, i) => { l1SortedIdx[n.id] = i; });
                    const l2OrigIdx = {};
                    lvlData.level2.forEach((n, i) => { l2OrigIdx[n.id] = i; });
                    const l1Count = Math.max(1, lvlData.level1.length);
                    const rootCount = Math.max(1, lvlData.root.length);
                    lvlData.level2.sort((a, b) => {
                        const score = (node) => {
                            const directParents = connParentsByNode[node.id] ? Array.from(connParentsByNode[node.id]) : [];
                            const l1Idxs = directParents.filter(pid => l1SortedIdx[pid] !== undefined).map(pid => l1SortedIdx[pid]);
                            if (l1Idxs.length > 0) {
                                return { avg: l1Idxs.reduce((s, v) => s + v, 0) / l1Idxs.length, deg: l1Idxs.length };
                            }
                            const rootIdxs = directParents.filter(pid => rootIndexMap[pid] !== undefined).map(pid => (rootIndexMap[pid] / rootCount) * l1Count);
                            if (rootIdxs.length > 0) {
                                return { avg: rootIdxs.reduce((s, v) => s + v, 0) / rootIdxs.length, deg: rootIdxs.length };
                            }
                            return { avg: 999999, deg: 999 };
                        };
                        const sa = score(a);
                        const sb = score(b);
                        if (Math.abs(sa.avg - sb.avg) > 0.001) return sa.avg - sb.avg;
                        if (sa.deg !== sb.deg) return sa.deg - sb.deg;
                        return (l2OrigIdx[a.id] || 0) - (l2OrigIdx[b.id] || 0);
                    });

                    let planHTML = `<div class="plan-group" style="width: 100%;"><div class="plan-label">\u041f\u041b\u0410\u041d: ${escapeHtml(planId)}</div>`;
                    planHTML += `<div class="family-row" style="flex-wrap: wrap; display: flex; flex-direction: row; gap: 68px; margin-bottom: 20px;">`;
                    
                    // Level 2 (Grandchildren) - Left
                    planHTML += `<div class="bom-column col-level2">`;
                    lvlData.level2.forEach(n => {
                        planHTML += generateNodeHTML(n, parentMap, childMap, allNodesMap, true);
                    });
                    planHTML += `</div>`;

                    // Level 1 (Children) - Middle
                    planHTML += `<div class="bom-column col-level1">`;
                    lvlData.level1.forEach(n => {
                        planHTML += generateNodeHTML(n, parentMap, childMap, allNodesMap);
                    });
                    planHTML += `</div>`;

                    // Level 0 (Root Resolver) - Right
                    planHTML += `<div class="bom-column col-root">`;
                    lvlData.root.forEach(n => {
                        planHTML += generateNodeHTML(n, parentMap, childMap, allNodesMap);
                    });
                    planHTML += `</div>`;
                    
                    planHTML += `</div></div>`;
                    finalHTML += planHTML;
                }

                container.innerHTML = finalHTML;
                bindMontajFocusEvents(container);

                // --- PACKETS AND STANDALONE ITEMS (BOTTOM LANE) ---
                const packetsLane = document.getElementById('lane-packets');
                const packetsContainer = document.getElementById('w-packets');
                
                if (packetsLane && packetsContainer) {
                    let allPackets = [];
                    let addedIds = new Set();

                    if (variant === '25' || !variant) {
                        Object.values(allNodesMap).forEach(n => {
                            if (isPacketNode(n) && !addedIds.has(n.id)) {
                                addedIds.add(n.id);
                                let pNode = Object.assign({}, n);
                                if (pNode.operations) {
                                    pNode.operations = [...pNode.operations];
                                    let nodeName = (pNode.displayName || pNode.code || '').toLowerCase();
                                    // За детайла "Роторен пак. вар. 25 напудрен" на този монитор се показва САМО оп. 10 Пудрене 1
                                    if (nodeName.includes('напудрен')) {
                                        pNode.operations = pNode.operations.filter(o => {
                                            let opName = (o.name || '').toLowerCase();
                                            return opName.includes('пудрене');
                                        });
                                    }
                                }
                                allPackets.push(pNode);
                            }
                        });
// Standalone items stay in resolvers lane
                    } else if (variant === '11') {
                        // For Montaj 1: standalone plan items without subassemblies
                        standaloneNodes.forEach(n => {
                            if (!addedIds.has(n.id)) {
                                addedIds.add(n.id);
                                if (n.operations) {
                                    n.operations = n.operations.filter(o => {
                                        let m = String(o.machine || '').toLowerCase();
                                        return isMontaj1Machine(m);
                                    });
                                }
                                allPackets.push(n);
                            }
                        });
                    }

                    if (allPackets.length === 0) {
                        packetsLane.style.display = 'none';
                    } else {
                        packetsLane.style.display = 'flex';
                        let packetGroups = {};
                        allPackets.forEach(p => {
                            let pid = p.planMonth || p.planId;
                            if (!packetGroups[pid]) packetGroups[pid] = [];
                            packetGroups[pid].push(p);
                        });

                        let packetsHTML = '';
                        for (const [planId, nodes] of Object.entries(packetGroups)) {
                            let planHTML = `<div class="plan-group" style="width: 100%;"><div class="plan-label">\u041f\u041b\u0410\u041d: ${escapeHtml(planId)}</div>`;
                            planHTML += `<div class="family-row" style="flex-wrap: wrap; display: flex; flex-direction: row; gap: 20px;">`;
                            
                            nodes.forEach(n => {
                                planHTML += `<div class="bom-column">` + generateNodeHTML(n, parentMap, childMap, allNodesMap) + `</div>`;
                            });
                            
                            planHTML += `</div></div>`;
                            packetsHTML += planHTML;
                        }
                        packetsContainer.innerHTML = packetsHTML;
                    }
                }

                setTimeout(() => {
                    drawArrows();
                    if (lockedMontajNodeId) {
                        if (document.getElementById('card_' + lockedMontajNodeId)) {
                            applyMontajFocus(lockedMontajNodeId);
                        } else {
                            lockedMontajNodeId = null;
                            applyMontajFocus(null);
                        }
                    } else if (hoveredMontajNodeId && document.getElementById('card_' + hoveredMontajNodeId)) {
                        applyMontajFocus(hoveredMontajNodeId);
                    }
                    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
                }, 50);
            }

function getMontajFocusChain(startDomId) {
    const chain = new Set([startDomId]);
    const walkDown = (id) => {
        const kids = montajAdjDown[id];
        if (!kids) return;
        kids.forEach(k => {
            if (!chain.has(k)) {
                chain.add(k);
                walkDown(k);
            }
        });
    };
    const walkUp = (id) => {
        const pars = montajAdjUp[id];
        if (!pars) return;
        pars.forEach(p => {
            if (!chain.has(p)) {
                chain.add(p);
                walkUp(p);
            }
        });
    };
    walkDown(startDomId);
    walkUp(startDomId);
    return chain;
}

function applyMontajFocus(focusDomId) {
    const container = document.getElementById('w-resolvers');
    const svg = document.getElementById('svg-overlay');
    if (!container) return;

    container.querySelectorAll('.vsm-node.is-chain-highlighted, .vsm-node.is-chain-selected').forEach(el => {
        el.classList.remove('is-chain-highlighted', 'is-chain-selected');
    });
    if (svg) {
        svg.querySelectorAll('.montaj-arrow-item.is-chain-highlighted').forEach(el => {
            el.classList.remove('is-chain-highlighted');
        });
    }

    if (!focusDomId) {
        container.classList.remove('montaj-focus-active');
        if (svg) svg.classList.remove('montaj-focus-active');
        return;
    }

    const chain = getMontajFocusChain(focusDomId);
    container.classList.add('montaj-focus-active');
    if (svg) svg.classList.add('montaj-focus-active');

    chain.forEach(dId => {
        const card = document.getElementById('card_' + dId);
        if (card) {
            card.classList.add('is-chain-highlighted');
            if (dId === focusDomId) card.classList.add('is-chain-selected');
        }
    });

    if (svg) {
        svg.querySelectorAll('.montaj-arrow-item').forEach(el => {
            const fromId = el.getAttribute('data-arrow-from');
            const toId = el.getAttribute('data-arrow-to');
            if (fromId && toId && chain.has(fromId) && chain.has(toId)) {
                el.classList.add('is-chain-highlighted');
            }
        });
    }
}

function bindMontajFocusEvents(container) {
    if (!container || container.dataset.montajFocusBound === '1') return;
    container.dataset.montajFocusBound = '1';

    container.addEventListener('mouseover', (e) => {
        const card = e.target.closest('.vsm-node');
        if (!card) return;
        const dId = card.getAttribute('data-node-id');
        if (!dId) return;
        hoveredMontajNodeId = dId;
        if (!lockedMontajNodeId) {
            applyMontajFocus(dId);
        }
    });

    container.addEventListener('mouseleave', () => {
        hoveredMontajNodeId = null;
        if (!lockedMontajNodeId) {
            applyMontajFocus(null);
        }
    });

    container.addEventListener('click', (e) => {
        if (e.target.closest('.harmony-toggle, a, .material-warning-trigger')) return;
        const card = e.target.closest('.vsm-node');
        if (!card) {
            if (lockedMontajNodeId) {
                lockedMontajNodeId = null;
                applyMontajFocus(null);
            }
            return;
        }
        const dId = card.getAttribute('data-node-id');
        if (!dId) return;
        if (lockedMontajNodeId === dId) {
            lockedMontajNodeId = null;
            applyMontajFocus(hoveredMontajNodeId || null);
        } else {
            lockedMontajNodeId = dId;
            applyMontajFocus(dId);
        }
    });
}

function generateNodeHTML(node, parentMap, childMap, allNodesMap, isLevel2 = false) {
    let dId = getDomId(node.id);

    const isRoot = !parentMap[node.id]; 
    const rootColor = isRoot ? (montajRootColorMap[node.id] || '#fb923c') : '';
    const rootMarker = isRoot
        ? `<span class="root-color-dot" style="background:${rootColor}; box-shadow:0 0 8px ${rootColor};" title="Краен Детайл (План) — кликнете за фокус"></span>`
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
    
    if (isLevel2) { opsHTML = ''; }
        if (children.length > 0 && allChildrenDone && isRoot && titleClass !== 'title-green') {
        titleClass = 'title-yellow'; 
    }

    return `
        <div class="vsm-node" id="card_${dId}" data-node-id="${dId}" data-part-type="${escapeHtml(node.partType || '')}">
        <div class="vsm-header">
            <span class="vsm-title ${titleClass}">${rootMarker}${escapeHtml(node.displayName)}${drawingLinkHTML}${componentScrapHTML}${packageMarker}</span>
            <span class="vsm-qty">| ${formatHeaderQty(headerQty, node.planQty, headerScrap)}</span>
        </div>
        ${opsHTML !== '' ? opsHTML : ''}
        </div>
    `;
}

function drawArrows() {
    const svg = document.getElementById('svg-overlay');
    if (!svg) return;
    
    const wrapper = document.querySelector('.layout-wrapper');
    const scrollH = wrapper ? Math.max(wrapper.scrollHeight, wrapper.offsetHeight) : document.documentElement.scrollHeight;
    const scrollW = wrapper ? Math.max(wrapper.scrollWidth, wrapper.offsetWidth) : document.documentElement.scrollWidth;
    svg.style.height = scrollH + "px";
    svg.style.width = scrollW + "px";
    const svgRect = svg.getBoundingClientRect();
    
    let markerDefs = MONTAJ_ROOT_PALETTE.map((col, idx) =>
        `<marker id="arrow_p_${idx}" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 0 L 14 7 L 0 14 z" fill="${col}" /></marker>`
    ).join('');
    let html = `<defs>
        <marker id="arrow" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 0 L 14 7 L 0 14 z" fill="#64748b" /></marker>
        <marker id="arrow-spool" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 0 L 14 7 L 0 14 z" fill="#f3f3f3" /></marker>
        ${markerDefs}
    </defs>`;

    const windowBodies = document.querySelectorAll('.window-body');
    windowBodies.forEach((wb, i) => {
        const rect = wb.getBoundingClientRect();
        const clipX = rect.left - svgRect.left;
        const clipY = rect.top - svgRect.top;
        html += `<clipPath id="clip_win_${i}"><rect x="${clipX}" y="${clipY}" width="${rect.width}" height="${rect.height}" /></clipPath>`;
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
            if (!winChild || !winParent || winChild !== winParent) return;

            const sourceTitle = cardChild.querySelector('.vsm-title');
            const sourceQty = cardChild.querySelector('.vsm-qty');
            const targetEl = cardParent.querySelector('.vsm-title');

            if (sourceTitle && targetEl) {
                const rsTitle = sourceTitle.getBoundingClientRect();
                const rsQty = sourceQty ? sourceQty.getBoundingClientRect() : rsTitle;
                const rt = targetEl.getBoundingClientRect();

                const startX = (rsQty.right - svgRect.left) + 4;
                const startY = (rsTitle.top - svgRect.top) + (rsTitle.height / 2);
                const endX = (rt.left - svgRect.left) - 6;
                const endY = (rt.top - svgRect.top) + (rt.height / 2);
                
                const cpX = startX + (endX - startX) * 0.45;
                
                let fromType = cardChild.getAttribute('data-part-type') || '';
                let toType = cardParent.getAttribute('data-part-type') || '';
                let fromCode = (cardChild.querySelector('.vsm-title')?.innerText || '').toLowerCase();
                let toCode = (cardParent.querySelector('.vsm-title')?.innerText || '').toLowerCase();
                let isFromSpool = fromType.trim().toLowerCase() === "макарички" || (fromCode.includes("макара") && !fromCode.includes("без макара"));
                let isToSpool = toType.trim().toLowerCase() === "макарички" || (toCode.includes("макара") && !toCode.includes("без макара"));
                let isFromRotorPacket = fromType && fromType.trim().toLowerCase().includes("роторен пакет");
                let isToRotorPacket = toType && toType.trim().toLowerCase().includes("роторен пакет");
                let isFromPin = fromType && fromType.trim().toLowerCase().includes("щифт");
                let isToPin = toType && toType.trim().toLowerCase().includes("щифт");

                const clipAttr = winChild.dataset.clipId ? `clip-path="url(#${winChild.dataset.clipId})"` : '';

                if ((isFromSpool && !isToSpool) || (isFromRotorPacket && !isToRotorPacket) || (isFromPin && !isToPin)) {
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
                    else if (fromLower.includes("тефлон")) color = "#f8fafc"; // бяло за тефлонова макара
                    else color = "#818cf8"; // пастелно индиго
                    
                    let shape = 'circle';
                    if (isFromRotorPacket) shape = 'triangle';
                    if (isFromPin) shape = 'diamond';
                    
                    const renderShape = (cx, cy) => {
                        if (shape === 'circle') return `<circle cx="${cx}" cy="${cy}" r="5" fill="${color}" />`;
                        if (shape === 'triangle') return `<polygon points="${cx},${cy-6} ${cx-5},${cy+5} ${cx+5},${cy+5}" fill="${color}" />`;
                        if (shape === 'diamond') return `<polygon points="${cx},${cy-6} ${cx-5},${cy} ${cx},${cy+6} ${cx+5},${cy}" fill="${color}" />`;
                        return "";
                    };
                    
                    let targetOffsetY = -10;
                    if (shape === 'triangle') targetOffsetY = -22; // По-нагоре
                    if (shape === 'diamond') targetOffsetY = 2;   // По-надолу
                    
                    html += `<g class="montaj-arrow-item" data-arrow-from="${childDId}" data-arrow-to="${parentDId}" ${clipAttr}>`;
                    html += renderShape(startX + 8, startY);
                    html += renderShape(endX - 12, endY + targetOffsetY);
                    html += `</g>`;
                } else {
                    let strokeColor = "#64748b";
                    let markerId = "url(#arrow)";
                    let targetRootColor = montajRootColorMap[conn.to] || null;
                    if (!targetRootColor && montajNodeOwnersMap[conn.to] && montajNodeOwnersMap[conn.to].size === 1) {
                        const soleRootId = Array.from(montajNodeOwnersMap[conn.to])[0];
                        targetRootColor = montajRootColorMap[soleRootId] || null;
                    }
                    if (targetRootColor) {
                        strokeColor = targetRootColor;
                        const pIdx = MONTAJ_ROOT_PALETTE.indexOf(targetRootColor);
                        if (pIdx !== -1) markerId = `url(#arrow_p_${pIdx})`;
                    }
                    html += `<path class="montaj-arrow-item" data-arrow-from="${childDId}" data-arrow-to="${parentDId}" ${clipAttr} d="M ${startX} ${startY} C ${cpX} ${startY}, ${cpX} ${endY}, ${endX} ${endY}" fill="none" stroke="${strokeColor}" stroke-opacity="0.72" stroke-width="2" stroke-dasharray="4,3" marker-end="${markerId}" />`;
                }
            }
        }
    });

    svg.innerHTML = html;
    const activeFocusId = lockedMontajNodeId || hoveredMontajNodeId;
    if (activeFocusId && document.getElementById('card_' + activeFocusId)) {
        applyMontajFocus(activeFocusId);
    }
}

window.addEventListener('resize', () => requestAnimationFrame(drawArrows));
document.addEventListener('scroll', () => requestAnimationFrame(drawArrows), { capture: true, passive: true });