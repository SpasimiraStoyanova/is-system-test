// ==============================================================================
// Multi-Machine Workplace Tasks & Priority Board (Табло Машини & Задачи)
// IS-SYSTEMS MES Test Environment
// ==============================================================================

const supabaseUrl = 'https://zdythzcgcjxwbxufunuh.supabase.co';
const supabaseKey = 'sb_publishable_aC5qieViR7f1WvtFQQhoBg_Uk7BHN0I';
const client = supabase.createClient(supabaseUrl, supabaseKey);

// Allowed machines for cross-machine transfer
const TRANSFER_MACHINES = ['emco (стар)', 'emco', 'haas st 10', 'haas st10'];

// Списъкът за филтриране е премахнат — Push известия се пращат до всички служители

function isTransferAllowed(machineName) {
    if (!machineName) return false;
    let norm = normalize(machineName);
    return TRANSFER_MACHINES.some(tm => norm === tm || norm.replace(/\s+/g, '') === tm.replace(/\s+/g, ''));
}

function resolveMachineCanonicalName(machineName) {
    if (!machineName) return '';
    const targetCompact = normalize(machineName).replace(/\s+/g, '');
    const matched = allUniqueMachines.find(m => normalize(m).replace(/\s+/g, '') === targetCompact);
    return matched || String(machineName).trim();
}

// Global Data
let rawPlans = [];
let rawBom = [];
let rawRoutes = [];
let rawNom = [];
let rawInventory = [];
let rawReports = [];
let rawPriorities = [];
let rawSklad = [];
let hasOriginalMachineColumn = false;
let machineMetaMap = {};

// Calculated State: machineName -> [tasks...]
let machineTasksMap = {};
let allUniqueMachines = [];
let currentStatusFilter = 'all';
let hasUnsavedChanges = false;
let sortableInstances = [];

// Accordion Collapsible State
let machineCardState = {}; // { [machineName]: { expanded: boolean, filter: 'all' | 'ready' | 'waiting' } }
let allMachinesDefaultCollapsed = true; // По подразбиране: показват се само имената на машините

// Helpers
function normalize(str) {
    if (!str) return '';
    return String(str).replace(/[\u00A0\s]+/g, ' ').trim().toLowerCase();
}

async function fetchAllRows(table, select = '*', extraFilter = null, maxRows = 100000) {
    let result = [];
    let start = 0;
    let useIdOrder = (table !== 'sklad' && table !== 'sklad_bufferi');
    while (true) {
        let query = client.from(table).select(select);
        if (extraFilter) query = extraFilter(query);
        if (useIdOrder) query = query.order('id', { ascending: true });
        else if (table === 'sklad') query = query.order('ID Детайл', { ascending: true });
        query = query.range(start, start + 999);
        const { data, error } = await query;
        if (error) {
            if (useIdOrder && start === 0 && (error.code === '42703' || /column.*id.*does not exist/i.test(String(error.message || '')))) {
                useIdOrder = false;
                continue;
            }
            throw error;
        }
        if (data) result.push(...data);
        if (!data || data.length < 1000 || result.length >= maxRows) break;
        start += 1000;
    }
    return result;
}

// Initialization (gated behind active admin/viewer Supabase session)
document.addEventListener('DOMContentLoaded', () => {
    window.whenAdminSubpageReady(client, async () => {
        await loadAllData();
        setTimeout(() => {
            loadSpotAuditHistory();
            initSpotAuditsAdminRealtime();
            loadIdleRemindersHistory();
            initIdleRemindersAdminRealtime();
            setInterval(scanAndSendIdleRemindersCentral, 60000);

            // Автоматично отваряне на прозореца с дневника на ревизиите, ако е отворено с ?openSpotAudit=1
            try {
                const urlParams = new URLSearchParams(window.location.search);
                if (urlParams.get('openSpotAudit') || urlParams.get('audit') || urlParams.get('spotAudit')) {
                    openSpotAuditModal();
                    switchSpotAuditTab('history');
                }
            } catch (e) { }
        }, 1200);
    });
});

async function loadAllData() {
    const grid = document.getElementById('machinesGrid');
    grid.innerHTML = `
        <div class="loading-state">
            <i class="fas fa-spinner fa-spin fa-2x text-primary"></i>
            <div style="margin-top: 15px; font-weight: 700; color: #64748b;">Зареждане на данни от базата...</div>
        </div>
    `;

    try {
        const [plans, bom, routes, nom, inv, priorities, reports, sklad, facMachines, facTools, toolReqs] = await Promise.all([
            fetchAllRows('plan', '*'),
            fetchAllRows('bom', '*'),
            fetchAllRows('marshruti', '*'),
            fetchAllRows('Номенклатура', '*'),
            fetchAllRows('inventory', '*'),
            fetchAllRows('task_priorities', '*'),
            fetchAllRows('otcheti', '*', q => q.in('Статус', ['Отчетено', 'Готов продукт'])),
            fetchAllRows('sklad', '*'),
            fetchAllRows('factory_machines', '*').catch(() => []),
            fetchAllRows('factory_tools', '*').catch(() => []),
            fetchAllRows('tooling_requests', '*', q => q.eq('status', 'Чакаща')).catch(() => [])
        ]);

        rawPlans = plans || [];
        rawBom = bom || [];
        rawRoutes = routes || [];
        rawNom = nom || [];
        rawInventory = inv || [];
        rawPriorities = priorities || [];
        rawReports = reports || [];
        rawSklad = sklad || [];

        // Check if original_machine column exists (default true when table is empty)
        hasOriginalMachineColumn = rawPriorities.length === 0 || ('original_machine' in rawPriorities[0]);

        // Построяване на карта за метаданни на машините (номера, етаж, зачислени инструменти, чакащи заявки)
        machineMetaMap = {};
        (facMachines || []).forEach(fm => {
            let n = normalize(fm.name);
            machineMetaMap[n] = {
                code: fm.code ? String(fm.code).trim() : '',
                room_number: fm.room_number ? String(fm.room_number).trim() : '',
                room_name: fm.room_name || '',
                floor: fm.floor || (fm.code && String(fm.code).startsWith('1') ? 'Етаж 1' : (fm.code && String(fm.code).startsWith('2') ? 'Етаж 2' : (fm.code && String(fm.code).startsWith('3') ? 'Етаж 3' : ''))),
                tools: [],
                hasPendingToolingReq: false,
                pendingReqItems: []
            };
        });

        // 1. Общите инструменти (уредите) принадлежат на СТАИТЕ, а не на отделните машини.
        // Към машините няма зачислени общи инструменти.
        // Евентуално по-късно тук ще се показва само конкретна инструментална екипировка (пластини/цанги).

        // 2. Чакащи заявки за инструментална екипировка (пластини):
        // Свързват се САМО с конкретната машина, която реално ги използва!
        (toolReqs || []).forEach(tr => {
            let targetMachines = String(tr.workstation_name || '')
                .split(',')
                .map(s => normalize(s))
                .filter(Boolean);

            Object.keys(machineMetaMap).forEach(mKey => {
                // Точно съвпадение само с машината, за която е заявена екипировката
                if (targetMachines.includes(mKey)) {
                    machineMetaMap[mKey].hasPendingToolingReq = true;
                    machineMetaMap[mKey].pendingReqItems.push(tr);
                }
            });
        });

        // Extract all unique machine names
        let machineSet = new Set();
        rawRoutes.forEach(r => {
            let m = String(r['Машина'] || '').trim();
            if (m) machineSet.add(m);
        });

        // Сортиране на машините: Първо по Номер на стая (11, 12, 13, 15, 16, 21, 22, 23, 24, 25, 32...),
        // след това по Номер на машина (code), и накрая по азбучен ред. Машините без стая отиват накрая.
        allUniqueMachines = Array.from(machineSet).sort((a, b) => {
            let metaA = machineMetaMap[normalize(a)];
            let metaB = machineMetaMap[normalize(b)];

            let roomA = metaA && metaA.room_number ? String(metaA.room_number).trim() : null;
            let roomB = metaB && metaB.room_number ? String(metaB.room_number).trim() : null;

            // 1. Първично сортиране: По номер на стая
            if (roomA && roomB) {
                let numRoomA = parseFloat(roomA);
                let numRoomB = parseFloat(roomB);
                if (!isNaN(numRoomA) && !isNaN(numRoomB) && numRoomA !== numRoomB) {
                    return numRoomA - numRoomB;
                }
                let cmpRoom = roomA.localeCompare(roomB, undefined, { numeric: true });
                if (cmpRoom !== 0) return cmpRoom;
            } else if (roomA && !roomB) {
                return -1; // Машини със стая са преди тези без стая
            } else if (!roomA && roomB) {
                return 1;  // Машини без стая отиват накрая
            }

            // 2. Вторично сортиране (в рамките на същата стая или ако и двете нямат стая): По номер на машина (code)
            let codeA = metaA && metaA.code ? String(metaA.code).trim() : null;
            let codeB = metaB && metaB.code ? String(metaB.code).trim() : null;

            if (codeA && codeB) {
                let numA = parseFloat(codeA);
                let numB = parseFloat(codeB);
                if (!isNaN(numA) && !isNaN(numB) && numA !== numB) {
                    return numA - numB;
                }
                let cmpCode = codeA.localeCompare(codeB, undefined, { numeric: true });
                if (cmpCode !== 0) return cmpCode;
            } else if (codeA && !codeB) {
                return -1;
            } else if (!codeA && codeB) {
                return 1;
            }

            // 3. Третично сортиране: По азбучен ред на името
            return a.localeCompare(b, 'bg');
        });

        populatePeriodSelectors();
        calculateAllMachineTasks();
        renderAllMachines();
        setSaveStatus(false);
    } catch (err) {
        console.error('Грешка при зареждане:', err);
        Swal.fire('Грешка', 'Неуспешно зареждане на данните: ' + err.message, 'error');
    }
}

function populatePeriodSelectors() {
    const yearSelect = document.getElementById('selectYear');
    const monthSelect = document.getElementById('selectMonth');

    const years = [...new Set(rawPlans.map(p => parseInt(p['Година'])).filter(y => y && !isNaN(y)))].sort((a, b) => b - a);
    const months = [...new Set(rawPlans.map(p => String(p['Месец'] || '').trim()).filter(m => m !== '' && m !== '1'))];

    const monthOrder = ["Януари", "Февруари", "Март", "Април", "Май", "Юни", "Юли", "Август", "Септември", "Октомври", "Ноември", "Декември"];
    months.sort((a, b) => {
        let ia = monthOrder.indexOf(a);
        let ib = monthOrder.indexOf(b);
        if (ia !== -1 && ib !== -1) return ia - ib;
        return a.localeCompare(b);
    });

    const currentYear = new Date().getFullYear();
    const currentMonthNum = new Date().getMonth();
    const defaultMonthName = monthOrder[currentMonthNum] || 'Октомври';

    yearSelect.innerHTML = years.map(y => `<option value="${y}" ${y === currentYear ? 'selected' : ''}>${y} г.</option>`).join('');
    if (years.length === 0) yearSelect.innerHTML = `<option value="${currentYear}" selected>${currentYear} г.</option>`;

    let monthHtml = `<option value="ALL">-- Всички активни планове --</option>`;
    months.forEach(m => {
        let isSel = (m.toLowerCase() === defaultMonthName.toLowerCase()) ? 'selected' : '';
        monthHtml += `<option value="${m}" ${isSel}>${m}</option>`;
    });
    monthSelect.innerHTML = monthHtml;
}

function onPeriodChange() {
    calculateAllMachineTasks();
    renderAllMachines();
}

function computeMonitorMetrics(plansData, reportsData, skladData, invData, nomData, bomData, routesData) {
    let nomMap = {};
    (nomData || []).forEach(n => {
        if (n['ID Детайл']) nomMap[String(n['ID Детайл']).trim().toLowerCase()] = n;
    });

    let routesByDetail = {};
    (routesData || []).forEach(r => {
        let code = String(r['Код на детайла']).trim().toLowerCase();
        if (!routesByDetail[code]) routesByDetail[code] = [];
        routesByDetail[code].push(r);
    });
    Object.keys(routesByDetail).forEach(code => {
        routesByDetail[code].sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
    });

    let bomChildrenMap = {};
    (bomData || []).forEach(b => {
        let p = String(b['ID Родител'] || b['ID Детайл'] || '').trim().toLowerCase();
        if (!p) return;
        if (!bomChildrenMap[p]) bomChildrenMap[p] = [];
        bomChildrenMap[p].push(b);
    });

    let skladMap = {};
    (skladData || []).forEach(s => {
        if (s['ID Детайл']) skladMap[String(s['ID Детайл']).trim().toLowerCase()] = parseFloat(s['Остатък']) || 0;
    });

    let invGpMap = {};
    let invWipMap = {};
    (invData || []).forEach(r => {
        let code = String(r['ID Детайл']).trim().toLowerCase();
        let op = String(r['Операция']).trim().toLowerCase();
        let qty = parseFloat(r['Количество']) || 0;
        if (op === 'готов продукт') {
            invGpMap[code] = (invGpMap[code] || 0) + qty;
        } else {
            if (!invWipMap[code]) invWipMap[code] = {};
            invWipMap[code][op] = (invWipMap[code][op] || 0) + qty;
        }
    });

    let activePlans = (plansData || []).filter(p => {
        let st = String(p['Статус'] || '').trim();
        if (st.includes('Опакован') || st.includes('Изпратен')) return false;
        return st.includes('Активен') || st.includes('Завършен');
    });
    activePlans.sort((a, b) => (a.id || 0) - (b.id || 0));

    // Изваждаме опакованите (неизпратени) бройки на изключените планове (напр. '📦 Опакован') от invGpMap
    const activePlanKeySet = new Set();
    activePlans.forEach(p => {
        activePlanKeySet.add(String(p.id).trim());
        if (p['Месец'] && p['Година']) activePlanKeySet.add(`${p['Месец']} ${p['Година']}`);
        if (p['Вътрешно име']) activePlanKeySet.add(String(p['Вътрешно име']).trim().toLowerCase());
    });
    (reportsData || []).forEach(r => {
        if (String(r['Статус'] || '').trim() !== 'Отчетено') return;
        let op = String(r['Операция'] || '').trim().toLowerCase();
        if (!op.startsWith('опаковане')) return;
        let rawPIds = String(r['ID План'] || '').split(',').map(s => s.trim()).filter(Boolean);
        let isKnownActive = rawPIds.some(pid => activePlanKeySet.has(pid) || activePlanKeySet.has(pid.toLowerCase()));
        if (!isKnownActive) {
            let code = String(r['ID Детайл'] || '').trim().toLowerCase();
            let qty = parseFloat(r['Количество']) || 0;
            if (code && qty > 0 && invGpMap[code] !== undefined) {
                invGpMap[code] = Math.max(0, invGpMap[code] - qty);
            }
        }
    });

    let activeNodes = [];
    activePlans.forEach(p => {
        let isActivePlan = String(p['Статус'] || '').trim() === 'Активен';
        let originalPlanCode = String(p['Вътрешно име'] || '').trim();
        let originalPlanCodeLower = originalPlanCode.toLowerCase();
        let actualBomName = originalPlanCode;
        let displayName = originalPlanCode;
        let targetQty = parseFloat(p['Целево количество']) || 0;

        let translated = (nomData || []).find(n => String(n['Вътрешно име'] || '').trim().toLowerCase() === originalPlanCodeLower);
        if (translated && translated['ID Детайл']) {
            actualBomName = String(translated['ID Детайл']).trim();
            if (originalPlanCode.toUpperCase() === actualBomName.toUpperCase()) {
                displayName = actualBomName;
            } else {
                displayName = `${originalPlanCode} - ${actualBomName}`;
            }
        }

        let defaultPlanMonth = (p['Месец'] && p['Година'])
            ? `${p['Месец']} ${p['Година']}`.trim()
            : (p['Вътрешно име'] ? String(p['Вътрешно име']).trim() : `ПЛАН ${p.id}`);

        function traverseAndAdd(parentName, currentCode, requiredQty, isRootLevel, visited = new Set()) {
            let currentCodeLower = currentCode.toLowerCase();
            if (!currentCodeLower || visited.has(currentCodeLower)) return;
            let nomEntry = nomMap[currentCodeLower] || {};
            let children = bomChildrenMap[currentCodeLower] || [];

            let isRawMaterial = (children.length === 0) && (!routesByDetail[currentCodeLower]);
            if (isRawMaterial && !isRootLevel) return;

            activeNodes.push({
                plan_id: p.id,
                plan_month: defaultPlanMonth,
                is_active: isActivePlan,
                code: currentCode,
                display_name: isRootLevel ? displayName : currentCode,
                plan_qty: requiredQty,
                parent_code: parentName,
                ready_qty: skladMap[currentCodeLower] || 0
            });

            let nextVisited = new Set(visited);
            nextVisited.add(currentCodeLower);
            children.forEach(c => {
                let childName = String(c['ID Компонент'] || '').trim();
                let multiplier = parseFloat(c['Количество']) || 1;
                traverseAndAdd(currentCode, childName, requiredQty * multiplier, false, nextVisited);
            });
        }

        traverseAndAdd('', actualBomName, targetQty, true);
    });

    let mergedNodes = {};
    let connections = [];
    activeNodes.forEach(row => {
        let pMonthStr = row.plan_month;
        let codeStr = row.code ? String(row.code).trim() : '';
        let mergedId = pMonthStr + '___' + codeStr;

        if (!mergedNodes[mergedId]) {
            mergedNodes[mergedId] = {
                id: mergedId,
                planId: row.plan_id,
                planMonth: pMonthStr,
                hasActive: false,
                code: codeStr,
                planQty: 0,
                warehouseQty: row.ready_qty || 0,
                operations: []
            };
        }
        if (row.is_active) mergedNodes[mergedId].hasActive = true;
        mergedNodes[mergedId].planQty += (parseFloat(row.plan_qty) || 0);

        if (row.parent_code) {
            let parentCodeStr = String(row.parent_code).trim();
            let parentMergedId = pMonthStr + '___' + parentCodeStr;
            if (!connections.find(c => c.from === mergedId && c.to === parentMergedId)) {
                connections.push({ from: mergedId, to: parentMergedId });
            }
        }
    });

    let nodesByCode = {};
    Object.values(mergedNodes).forEach(n => {
        let cLower = n.code.toLowerCase();
        if (!nodesByCode[cLower]) nodesByCode[cLower] = [];
        nodesByCode[cLower].push(n);
    });

    let isLastNodeMap = {};
    Object.keys(nodesByCode).forEach(cLower => {
        let nodes = nodesByCode[cLower];
        nodes.sort((a, b) => (parseInt(a.planId) || 0) - (parseInt(b.planId) || 0));
        isLastNodeMap[nodes[nodes.length - 1].id] = true;
    });

    let childrenMap = {};
    Object.values(mergedNodes).forEach(n => childrenMap[n.id] = []);
    connections.forEach(c => {
        if (childrenMap[c.to]) childrenMap[c.to].push(c.from);
    });

    let calculatedLevels = {};
    let visitedForLevel = new Set();
    function getLevel(nodeId) {
        if (calculatedLevels[nodeId]) return calculatedLevels[nodeId];
        if (visitedForLevel.has(nodeId)) return 1;
        visitedForLevel.add(nodeId);
        let ch = childrenMap[nodeId];
        if (!ch || ch.length === 0) {
            calculatedLevels[nodeId] = 1;
            return 1;
        }
        let maxL = 0;
        ch.forEach(cId => {
            let l = getLevel(cId);
            if (l > maxL) maxL = l;
        });
        calculatedLevels[nodeId] = maxL + 1;
        return calculatedLevels[nodeId];
    }
    Object.values(mergedNodes).forEach(n => getLevel(n.id));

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
        let bomLines = (bomData || []).filter(b => {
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
        let cLower = code.toLowerCase();
        let partRoutes = routesByDetail[cLower] || [];
        let finalDoneQtyForChildren = 0;
        let deficit = Math.max(0, n.planQty - n.consumedByParents);

        if (partRoutes.length > 0) {
            partRoutes.forEach((route, idx) => {
                let opName = String(route['Име на операция']).trim();
                let opKey = cLower + '_' + opName.toLowerCase();

                let globalPhysicalPassed = (invGpMap[cLower] || 0);
                for (let j = idx; j < partRoutes.length; j++) {
                    let nextOpName = String(partRoutes[j]['Име на операция']).trim().toLowerCase();
                    globalPhysicalPassed += (invWipMap[cLower]?.[nextOpName] || 0);
                }
                let globalNet = globalPhysicalPassed;
                let usedSoFar = alreadyAllocated[opKey] || 0;
                let availableForThisNode = Math.max(0, globalNet - usedSoFar);

                let allocatedFromWh = isLastNode ? availableForThisNode : Math.min(deficit, availableForThisNode);
                let doneQty = n.consumedByParents + allocatedFromWh;
                alreadyAllocated[opKey] = usedSoFar + allocatedFromWh;

                n.operations.push({
                    name: opName,
                    completed: doneQty,
                    deficit: Math.max(0, n.planQty - doneQty)
                });

                if (idx === 0) finalDoneQtyForChildren = doneQty;
            });
        } else {
            let globalWarehouse = n.warehouseQty;
            let usedSoFar = alreadyAllocatedWarehouse[cLower] || 0;
            let availableForThisNode = Math.max(0, globalWarehouse - usedSoFar);

            let allocatedFromWh = isLastNode ? availableForThisNode : Math.min(deficit, availableForThisNode);
            let doneQty = n.consumedByParents + allocatedFromWh;
            alreadyAllocatedWarehouse[cLower] = usedSoFar + allocatedFromWh;

            n.operations.push({
                name: 'Готов (Склад)',
                completed: doneQty,
                deficit: Math.max(0, n.planQty - doneQty)
            });
            finalDoneQtyForChildren = doneQty;
        }

        const plannedQtyForChildren = Math.min(n.planQty || 0, finalDoneQtyForChildren);
        (childrenMap[n.id] || []).forEach(childId => {
            let childNode = mergedNodes[childId];
            if (childNode) {
                let mult = getMultiplier(childNode.code, n.code);
                childNode.consumedByParents += plannedQtyForChildren * mult;
            }
        });
    });

    let progressMap = {};
    Object.values(mergedNodes).forEach(n => {
        let pMonthNorm = normalize(n.planMonth);
        let cNorm = normalize(n.code);
        n.operations.forEach(op => {
            let opNorm = normalize(op.name);
            let fullKey = pMonthNorm + '___' + cNorm + '___' + opNorm;
            let shortKey = cNorm + '___' + opNorm;
            let info = {
                target: n.planQty,
                completed: op.completed,
                deficit: op.deficit
            };
            progressMap[fullKey] = info;
            if (n.hasActive) {
                if (!progressMap[shortKey]) {
                    progressMap[shortKey] = { target: 0, completed: 0, deficit: 0 };
                }
                progressMap[shortKey].target += info.target;
                progressMap[shortKey].completed += info.completed;
                progressMap[shortKey].deficit += info.deficit;
            }
        });
    });

    return progressMap;
}

// Multi-Machine Task Calculation Engine
function calculateAllMachineTasks(overrideOpts = null) {
    const srcPlans = (overrideOpts && Array.isArray(overrideOpts.plans)) ? overrideOpts.plans : rawPlans;
    const srcInv = (overrideOpts && Array.isArray(overrideOpts.inv)) ? overrideOpts.inv : rawInventory;
    const srcSklad = (overrideOpts && Array.isArray(overrideOpts.sklad)) ? overrideOpts.sklad : rawSklad;
    const srcReports = (overrideOpts && Array.isArray(overrideOpts.reports)) ? overrideOpts.reports : rawReports;
    const returnMapOnly = Boolean(overrideOpts && overrideOpts.returnMapOnly);

    const selectedYear = (overrideOpts && overrideOpts.selectedYear !== undefined)
        ? overrideOpts.selectedYear
        : (parseInt(document.getElementById('selectYear').value) || 2026);
    const selectedMonth = (overrideOpts && overrideOpts.selectedMonth !== undefined)
        ? overrideOpts.selectedMonth
        : document.getElementById('selectMonth').value;
    let monitorProgressMap = {};
    try {
        monitorProgressMap = computeMonitorMetrics(srcPlans, srcReports, srcSklad, srcInv, rawNom, rawBom, rawRoutes) || {};
    } catch (e) {
        console.error("Monitor metrics error in workplace-tasks:", e);
    }

    // 1. Filter relevant plans (only truly active plans)
    let filteredPlans = srcPlans.filter(p => {
        let pStatus = String(p['Статус'] || '').trim();
        if (pStatus !== 'Активен') return false;
        let pYear = parseInt(p['Година']);
        let pMonth = String(p['Месец'] || '').trim();

        if (selectedMonth === 'ALL') return true;
        return pYear === selectedYear && pMonth.toLowerCase() === selectedMonth.toLowerCase();
    });

    let activePlanPeriodKeys = new Set();
    let activePlanPeriodsMap = new Map();
    filteredPlans.forEach(p => {
        let pY = parseInt(p['Година'], 10);
        let pM = String(p['Месец'] || '').trim();
        if (pY && !isNaN(pY) && pM && pM.toUpperCase() !== 'ALL') {
            let pk = `${pY}___${normalize(pM)}`;
            activePlanPeriodKeys.add(pk);
            if (!activePlanPeriodsMap.has(pk)) activePlanPeriodsMap.set(pk, { year: pY, month: pM });
        }
    });

    let activePeriodNorms = [...new Set(filteredPlans.map(p => {
        let pm = (p['Месец'] && p['Година'])
            ? `${p['Месец']} ${p['Година']}`.trim()
            : (p['Вътрешно име'] ? String(p['Вътрешно име']).trim() : `ПЛАН ${p.id}`);
        return normalize(pm);
    }).filter(Boolean))];

    // 2. Expand BOM requirements for filtered plans
    let nomMap = {};
    let codeByName = {};
    rawNom.forEach(n => {
        let code = normalize(n['ID Детайл']);
        let name = String(n['Вътрешно име'] || '').trim();
        nomMap[code] = n;
        if (name) codeByName[normalize(name)] = code;
    });

    let neededDetails = {};

    filteredPlans.forEach(plan => {
        let planItemName = String(plan['Вътрешно име'] || '').trim();
        let planQty = parseFloat(plan['Целево количество']) || 0;
        let planYear = parseInt(plan['Година'], 10);
        let planMonth = String(plan['Месец'] || '').trim();
        let planPeriodKey = (planYear && !isNaN(planYear) && planMonth && planMonth.toUpperCase() !== 'ALL')
            ? `${planYear}___${normalize(planMonth)}`
            : '';
        let rootCode = codeByName[normalize(planItemName)] || normalize(planItemName);

        if (!neededDetails[rootCode]) neededDetails[rootCode] = { targetQty: 0, planSources: new Set(), planPeriods: new Map() };
        neededDetails[rootCode].targetQty += planQty;
        neededDetails[rootCode].planSources.add(planItemName);
        if (planPeriodKey && !neededDetails[rootCode].planPeriods.has(planPeriodKey)) {
            neededDetails[rootCode].planPeriods.set(planPeriodKey, { year: planYear, month: planMonth });
        }

        function expandChildren(parentCode, currentQty, visited = new Set([rootCode])) {
            let children = rawBom.filter(b => normalize(b['ID Родител'] || b['ID Детайл']) === parentCode);
            children.forEach(c => {
                let childCode = normalize(c['ID Компонент']);
                if (!childCode || visited.has(childCode)) return;
                let mult = parseFloat(c['Количество']) || 1;
                let childQty = currentQty * mult;

                if (!neededDetails[childCode]) neededDetails[childCode] = { targetQty: 0, planSources: new Set(), planPeriods: new Map() };
                neededDetails[childCode].targetQty += childQty;
                neededDetails[childCode].planSources.add(planItemName);
                if (planPeriodKey && !neededDetails[childCode].planPeriods.has(planPeriodKey)) {
                    neededDetails[childCode].planPeriods.set(planPeriodKey, { year: planYear, month: planMonth });
                }

                let nextVisited = new Set(visited);
                nextVisited.add(childCode);
                expandChildren(childCode, childQty, nextVisited);
            });
        }
        expandChildren(rootCode, planQty);
    });

    // 3. Pre-aggregate otcheti by Detail + Operation
    let otchetiMap = {};
    srcReports.forEach(r => {
        let code = normalize(r['ID Детайл']);
        let op = normalize(r['Операция']);
        let key = code + '||' + op;
        otchetiMap[key] = (otchetiMap[key] || 0) + (parseFloat(r['Количество']) || 0);
    });

    // 4. Raw material & stock map are populated after routesByDetail so 'готов продукт' resolves cleanly
    let skladMap = {};
    (srcSklad || []).forEach(s => {
        let sc = normalize(s['ID Детайл']);
        if (sc) skladMap[sc] = (skladMap[sc] || 0) + (parseFloat(s['Остатък']) || 0);
    });

    // 5. Load saved priorities and machine transfers
    let priorityMap = {};
    let transferMap = {}; // detailId||opNum -> { assignedMachine, originalMachine, order, notes }

    let sortedPriorities = [...rawPriorities].sort((a, b) => {
        let aIsAll = normalize(a.plan_month) === 'all' ? 0 : 1;
        let bIsAll = normalize(b.plan_month) === 'all' ? 0 : 1;
        if (aIsAll !== bIsAll) return aIsAll - bIsAll;
        let da = new Date(a.updated_at || a.created_at || 0).getTime();
        let db = new Date(b.updated_at || b.created_at || 0).getTime();
        return da - db || (a.id - b.id);
    });

    sortedPriorities.forEach(p => {
        let pMachine = resolveMachineCanonicalName(p.machine);
        let pMonth = String(p.plan_month || '').trim();
        let pYear = parseInt(p.plan_year);

        let matchesPeriod = (selectedMonth === 'ALL')
            ? (normalize(pMonth) === 'all' || activePlanPeriodKeys.has(`${pYear}___${normalize(pMonth)}`))
            : (pYear === selectedYear && pMonth.toLowerCase() === selectedMonth.toLowerCase());

        if (matchesPeriod) {
            let detailCode = normalize(p.detail_id);
            let opNum = parseInt(p.op_num);
            let key = normalize(pMachine) + '||' + detailCode + '||' + opNum;
            let rawNotes = p.notes || '';

            // Check original_machine from column or from [ORIG:...] in notes
            let origM = p.original_machine ? resolveMachineCanonicalName(p.original_machine) : null;
            if (!origM && rawNotes.includes('[ORIG:')) {
                let match = rawNotes.match(/\[ORIG:(.*?)\]/);
                if (match) origM = resolveMachineCanonicalName(match[1].trim());
            }

            let cleanNotes = rawNotes.replace(/\[ORIG:.*?\]\s*/g, '').trim();

            priorityMap[key] = {
                order: parseInt(p.priority_order) || 999,
                score: parseFloat(p.priority_score) || 0,
                notes: cleanNotes,
                original_machine: origM
            };

            if (origM && normalize(origM).replace(/\s+/g, '') !== normalize(pMachine).replace(/\s+/g, '')) {
                transferMap[detailCode + '||' + opNum] = {
                    assignedMachine: pMachine,
                    originalMachine: origM,
                    order: parseInt(p.priority_order) || 999,
                    notes: cleanNotes
                };
            } else if (origM && normalize(origM).replace(/\s+/g, '') === normalize(pMachine).replace(/\s+/g, '')) {
                delete transferMap[detailCode + '||' + opNum];
            }
        }
    });

    // 6. Group routes by detail
    let routesByDetail = {};
    rawRoutes.forEach(r => {
        let code = normalize(r['Код на детайла']);
        if (!routesByDetail[code]) routesByDetail[code] = [];
        routesByDetail[code].push(r);
    });
    Object.keys(routesByDetail).forEach(code => {
        routesByDetail[code].sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
    });

    // 6.5. Pre-aggregate inventory stock by Detail + Operation (normalizing 'готов продукт')
    let stockMap = {};
    srcInv.forEach(inv => {
        let code = normalize(inv['ID Детайл']);
        let op = normalize(inv['Операция']);
        if (op === 'готов продукт' && routesByDetail[code] && routesByDetail[code].length > 0) {
            op = normalize(routesByDetail[code][routesByDetail[code].length - 1]['Име на операция']);
        }
        let key = code + '||' + op;
        let qty = parseFloat(inv['Количество']) || parseFloat(inv['Общо']) || parseFloat(inv['Свободни']) || 0;
        stockMap[key] = (stockMap[key] || 0) + qty;
    });

    // 7. Calculate tasks for EACH machine
    const localMachineTasksMap = {};
    allUniqueMachines.forEach(m => {
        localMachineTasksMap[m] = [];
    });

    Object.keys(neededDetails).forEach(detailCode => {
        let needInfo = neededDetails[detailCode];
        let routes = routesByDetail[detailCode] || [];

        routes.forEach((route, idx) => {
            let origMachine = String(route['Машина'] || '').trim();
            if (!origMachine) return;

            let opNum = parseInt(route['№ Операция']) || 0;
            let opName = String(route['Име на операция'] || '').trim();
            let opKey = detailCode + '||' + normalize(opName);

            // Determine effective machine for this month (check transferMap)
            let transferInfo = transferMap[detailCode + '||' + opNum];
            let effectiveMachine = origMachine;
            let isTransferred = false;

            if (transferInfo && isTransferAllowed(origMachine) && isTransferAllowed(transferInfo.assignedMachine)) {
                effectiveMachine = resolveMachineCanonicalName(transferInfo.assignedMachine);
                isTransferred = (normalize(effectiveMachine).replace(/\s+/g, '') !== normalize(origMachine).replace(/\s+/g, ''));
            }

            if (!localMachineTasksMap[effectiveMachine]) localMachineTasksMap[effectiveMachine] = [];

            let nomItem = nomMap[detailCode] || {};
            let detailName = nomItem['Вътрешно име'] || detailCode;
            let drawingLink = route['Линк към чертеж'] || nomItem['Линк към чертеж'] || '';

            let opNorm = normalize(opName);
            let monitorInfo = null;
            if (monitorProgressMap) {
                if (selectedMonth === 'ALL') {
                    let summed = { target: 0, completed: 0, deficit: 0 };
                    let foundAny = false;
                    activePeriodNorms.forEach(pNorm => {
                        let mInfo = monitorProgressMap[pNorm + '___' + detailCode + '___' + opNorm];
                        if (mInfo) {
                            summed.target += mInfo.target;
                            summed.completed += mInfo.completed;
                            summed.deficit += mInfo.deficit;
                            foundAny = true;
                        }
                    });
                    monitorInfo = foundAny ? summed : (monitorProgressMap[detailCode + '___' + opNorm] || null);
                } else {
                    let periodNorm = selectedMonth ? normalize(selectedMonth + ' ' + selectedYear) : '';
                    let monitorKey = periodNorm ? (periodNorm + '___' + detailCode + '___' + opNorm) : '';
                    monitorInfo = monitorKey ? (monitorProgressMap[monitorKey] || null) : null;
                }
            }

            let targetQty = needInfo.targetQty;
            let doneQty = otchetiMap[opKey] || 0;
            let remainQty = Math.max(0, targetQty - doneQty);

            if (monitorInfo) {
                targetQty = monitorInfo.target;
                doneQty = monitorInfo.completed;
                remainQty = monitorInfo.deficit;
            }



            // Previous op info
            let prevOpName = '';
            let prevOpNum = 0;
            let availableFromPrev = 0;
            let isFirstOp = (idx === 0);

            if (!isFirstOp) {
                let prevRoute = routes[idx - 1];
                prevOpName = String(prevRoute['Име на операция'] || '').trim();
                prevOpNum = parseInt(prevRoute['№ Операция']) || 0;
                let prevKey = detailCode + '||' + normalize(prevOpName);
                availableFromPrev = stockMap[prevKey] || 0;
            } else {
                availableFromPrev = (skladMap && skladMap[detailCode] !== undefined) ? skladMap[detailCode] : (stockMap[detailCode + '||склад'] || 0);
            }

            // Check BOM & raw material availability for this operation
            let hasBomBlock = false;
            let detailBomChildren = (rawBom || []).filter(b => normalize(b['ID Родител'] || b['ID Детайл']) === detailCode);
            let relevantBomChildren = detailBomChildren.filter(c => {
                let bOpNum = c['Влага се на Оп. №'] ? parseFloat(c['Влага се на Оп. №']) : 0;
                if (bOpNum > 0) return bOpNum === opNum;
                return isFirstOp;
            });
            relevantBomChildren.forEach(child => {
                let cCode = normalize(child['ID Компонент']);
                let mult = parseFloat(child['Количество']) || 1;
                let cRoutes = routesByDetail[cCode] || [];
                let wipAvail = 0;
                if (cRoutes.length > 0) {
                    let lastCOp = normalize(cRoutes[cRoutes.length - 1]['Име на операция']);
                    wipAvail = stockMap[cCode + '||' + lastCOp] || 0;
                }
                let skladAvail = skladMap[cCode] || 0;
                if (Math.floor(((wipAvail + skladAvail) / mult) + 1e-9) < 1) {
                    hasBomBlock = true;
                }
            });
            if (isFirstOp && nomItem && nomItem['ID Родител'] && normalize(nomItem['ID Родител']) !== '') {
                let pCode = normalize(nomItem['ID Родител']);
                if (!relevantBomChildren.some(c => normalize(c['ID Компонент']) === pCode)) {
                    let matNorm = parseFloat(nomItem['Разходна норма']) || 1;
                    let pRoutes = routesByDetail[pCode] || [];
                    let wipAvail = 0;
                    if (pRoutes.length > 0) {
                        let lastPOp = normalize(pRoutes[pRoutes.length - 1]['Име на операция']);
                        wipAvail = stockMap[pCode + '||' + lastPOp] || 0;
                    }
                    let skladAvail = skladMap[pCode] || 0;
                    if (Math.floor(((wipAvail + skladAvail) / matNorm) + 1e-9) < 1) {
                        hasBomBlock = true;
                    }
                }
            }

            // Determine status
            let status = 'waiting';
            if (remainQty <= 0) {
                status = 'completed';
            } else if ((isFirstOp || availableFromPrev > 0) && !hasBomBlock) {
                status = 'ready';
            }

            // Check saved priority
            let prioKey = normalize(effectiveMachine) + '||' + detailCode + '||' + opNum;
            let savedPrio = priorityMap[prioKey];
            let priorityOrder = (savedPrio && savedPrio.order > 0 && savedPrio.order < 999) ? savedPrio.order : null;
            let notes = savedPrio ? savedPrio.notes : (transferInfo ? transferInfo.notes : '');

            localMachineTasksMap[effectiveMachine].push({
                machine: effectiveMachine,
                original_machine: origMachine,
                is_transferred: isTransferred,
                detail_id: String(route['Код на детайла']).trim(),
                detail_name: detailName,
                drawing_link: drawingLink,
                op_num: opNum,
                op_name: opName,
                op_desc: String(route['Описание'] || route['Инструкция за оставяне'] || '').trim(),
                plan_sources: Array.from(needInfo.planSources).join(', '),
                plan_periods: needInfo.planPeriods ? Array.from(needInfo.planPeriods.values()) : [],
                target_qty: targetQty,
                done_qty: doneQty,
                remain_qty: remainQty,
                available_prev: availableFromPrev,
                prev_op_name: prevOpName,
                prev_op_num: prevOpNum,
                is_first_op: isFirstOp,
                status: status,
                priority_order: priorityOrder,
                notes: notes,
                has_custom_priority: (priorityOrder !== null)
            });
        });
    });

    // 8. Sort each machine's tasks
    Object.keys(localMachineTasksMap).forEach(m => {
        let list = localMachineTasksMap[m];
        list.sort((a, b) => {
            let aPrio = (a.priority_order !== null && a.priority_order !== undefined) ? a.priority_order : 999;
            let bPrio = (b.priority_order !== null && b.priority_order !== undefined) ? b.priority_order : 999;
            if (aPrio !== bPrio) return aPrio - bPrio;
            if (a.status === 'ready' && b.status !== 'ready') return -1;
            if (b.status === 'ready' && a.status !== 'ready') return 1;
            if (a.remain_qty > 0 && b.remain_qty <= 0) return -1;
            if (b.remain_qty > 0 && a.remain_qty <= 0) return 1;
            return a.op_num - b.op_num;
        });
    });

    if (!returnMapOnly) {
        machineTasksMap = localMachineTasksMap;
    }
    return localMachineTasksMap;
}

// Render All Machine Windows into Multi-Column Grid
function renderAllMachines() {
    const grid = document.getElementById('machinesGrid');
    const machineFilterText = normalize(document.getElementById('searchMachineInput').value);
    const taskFilterText = normalize(document.getElementById('searchTaskInput').value);
    const onlyWithTasks = document.getElementById('chkOnlyWithTasks').checked;

    sortableInstances.forEach(s => s.destroy());
    sortableInstances = [];

    let machinesToDisplay = allUniqueMachines.filter(m => {
        let meta = machineMetaMap[normalize(m)];
        if (machineFilterText) {
            let mNorm = normalize(m);
            let codeNorm = meta && meta.code ? normalize(meta.code) : '';
            let floorNorm = meta && meta.floor ? normalize(meta.floor) : '';
            let roomNorm = meta && meta.room_number ? normalize(meta.room_number) : '';
            if (!mNorm.includes(machineFilterText) && !codeNorm.includes(machineFilterText) && !floorNorm.includes(machineFilterText) && !roomNorm.includes(machineFilterText)) {
                return false;
            }
        }
        let tasks = machineTasksMap[m] || [];
        if (onlyWithTasks && tasks.length === 0) return false;
        return true;
    });

    let totalAllTasks = 0;
    let totalReadyTasks = 0;
    let totalWaitingTasks = 0;
    let totalCompletedTasks = 0;
    let totalTargetPieces = 0;
    let totalDonePieces = 0;
    let activeMachinesCount = 0;

    allUniqueMachines.forEach(m => {
        let tList = machineTasksMap[m] || [];
        if (tList.length > 0) activeMachinesCount++;
        tList.forEach(t => {
            totalAllTasks++;
            if (t.status === 'ready') totalReadyTasks++;
            else if (t.status === 'waiting') totalWaitingTasks++;
            else if (t.status === 'completed') totalCompletedTasks++;
            totalTargetPieces += t.target_qty;
            totalDonePieces += t.done_qty;
        });
    });

    updateGlobalStats(activeMachinesCount, totalAllTasks, totalReadyTasks, totalWaitingTasks, totalCompletedTasks, totalTargetPieces, totalDonePieces);

    if (machinesToDisplay.length === 0) {
        grid.innerHTML = `
            <div class="loading-state">
                <i class="fas fa-search-minus fa-2x text-muted"></i>
                <div style="margin-top: 15px; font-weight: 700; color: #64748b;">Няма намерени машини, отговарящи на филтрите.</div>
            </div>
        `;
        return;
    }

    let gridHtml = '';

    machinesToDisplay.forEach(machineName => {
        let allTasksForMachine = machineTasksMap[machineName] || [];

        let visibleTasks = allTasksForMachine.filter(t => {
            if (currentStatusFilter !== 'all' && t.status !== currentStatusFilter) return false;
            if (taskFilterText) {
                let matchStr = (t.detail_id + ' ' + t.detail_name + ' ' + t.op_name + ' ' + t.op_num + ' ' + t.plan_sources + ' ' + t.notes).toLowerCase();
                if (!matchStr.includes(taskFilterText)) return false;
            }
            return true;
        });

        let readyCount = allTasksForMachine.filter(t => t.status === 'ready').length;
        let waitingCount = allTasksForMachine.filter(t => t.status === 'waiting').length;

        let canCrossTransfer = isTransferAllowed(machineName);

        let meta = machineMetaMap[normalize(machineName)] || { code: '', floor: '', tools: [], hasPendingToolingReq: false };
        let code = meta.code || '';
        let toolsCount = meta.tools ? meta.tools.length : 0;
        let hasPendingReq = meta.hasPendingToolingReq === true;

        // Определяне на цвят на баджа според етажа (1=син, 2=зелен/смарагд, 3=лилав)
        let floorBadgeStyle = 'background: #334155; color: #f8fafc;';
        if (code.startsWith('1') || (meta.floor && meta.floor.includes('1'))) {
            floorBadgeStyle = 'background: #1d4ed8; color: #eff6ff;'; // Етаж 1: Син
        } else if (code.startsWith('2') || (meta.floor && meta.floor.includes('2'))) {
            floorBadgeStyle = 'background: #059669; color: #ecfdf5;'; // Етаж 2: Зелен
        } else if (code.startsWith('3') || (meta.floor && meta.floor.includes('3'))) {
            floorBadgeStyle = 'background: #7c3aed; color: #faf5ff;'; // Етаж 3: Лилав
        }

        let codeBadgeHtml = code ? `<span style="${floorBadgeStyle} font-size: 0.8em; font-weight: 900; padding: 2px 7px; border-radius: 6px; box-shadow: 0 1px 3px rgba(0,0,0,0.25);" title="Номер на машина: ${escapeHtml(code)} (${escapeHtml(meta.floor || '')})">№ ${escapeHtml(code)}</span>` : '';

        let roomBadgeHtml = '';
        if (meta.room_number) {
            let rNum = meta.room_number;
            let roomColor = '#1d4ed8'; // Етаж 1
            if (rNum.startsWith('2')) roomColor = '#059669'; // Етаж 2
            else if (rNum.startsWith('3')) roomColor = '#7c3aed'; // Етаж 3
            roomBadgeHtml = `<span style="background: ${roomColor}; color: white; font-size: 0.78em; font-weight: 900; padding: 2px 7px; border-radius: 6px; box-shadow: 0 1px 3px rgba(0,0,0,0.25);" title="Разположена в Стая ${escapeHtml(rNum)} ${escapeHtml(meta.room_name || '')}">🚪 Стая ${escapeHtml(rNum)}</span>`;
        }

        // Бутон 🧰 се показва само ако конкретната машина има зачислена инструментална екипировка (напр. пластини)
        let toolsBtnHtml = toolsCount > 0 ? `<button type="button" data-machine="${escapeHtml(machineName)}" onclick="event.stopPropagation(); showMachineAssignedToolsModal(this.dataset.machine);" style="background: rgba(255,255,255,0.2); border: 1px solid rgba(255,255,255,0.35); color: white; padding: 2px 7px; border-radius: 6px; font-size: 0.72em; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;" title="Зачислена екипировка">🧰 ${toolsCount}</button>` : '';

        let toolingReqBadgeHtml = hasPendingReq ? `<span data-machine="${escapeHtml(machineName)}" style="background: #dc2626; color: white; font-size: 0.68em; font-weight: 900; padding: 2px 6px; border-radius: 6px; cursor: pointer; box-shadow: 0 0 8px rgba(220, 38, 38, 0.7);" onclick="event.stopPropagation(); showMachineToolingReqAlert(this.dataset.machine);" title="Спешен сигнал от цеха: свършват пластини / екипировка!">⚠️ Чака пластини</span>` : '';

        // Проверка за сгънато / разгънато състояние на машината
        let isExpanded = false;
        let cardFilter = 'all';

        if (taskFilterText && visibleTasks.length > 0) {
            isExpanded = true;
        } else if (machineCardState[machineName]) {
            isExpanded = machineCardState[machineName].expanded;
            cardFilter = machineCardState[machineName].filter || 'all';
        } else {
            isExpanded = !allMachinesDefaultCollapsed;
        }

        let chevronIcon = isExpanded ? 'fa-chevron-up' : 'fa-chevron-down';

        let machineHeaderHtml = `
            <div class="machine-header" onclick="toggleMachineCard(this.closest('.machine-card').dataset.machine, null, event)" style="${canCrossTransfer ? 'border-top: 4px solid #a855f7;' : ''}" title="Кликнете за сгъване / разгъване на задачите">
                <div class="machine-title" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <i class="fas fa-microchip"></i>
                    ${codeBadgeHtml}
                    ${roomBadgeHtml}
                    <span>${escapeHtml(machineName)}</span>
                    ${toolsBtnHtml}
                    ${toolingReqBadgeHtml}
                    ${canCrossTransfer ? `<span class="badge" style="background:#7e22ce; color:#f3e8ff; font-size:0.65em; padding:2px 5px; border-radius:4px;" title="Може да приема и прехвърля операции с EMCO и HAAS ST 10">🔄 CNC група</span>` : ''}
                </div>
                <div class="machine-header-badges">
                    <span class="m-badge m-badge-total m-badge-clickable" onclick="toggleMachineCard(this.closest('.machine-card').dataset.machine, 'all', event)" title="Общо задачи: ${allTasksForMachine.length} (кликнете за показване на всички)">${allTasksForMachine.length}</span>
                    ${readyCount > 0 ? `<span class="m-badge m-badge-ready m-badge-clickable" onclick="toggleMachineCard(this.closest('.machine-card').dataset.machine, 'all', event)" title="🟢 Готови за пускане: ${readyCount} бр. (кликнете за отваряне)">🟢 ${readyCount}</span>` : ''}
                    ${waitingCount > 0 ? `<span class="m-badge m-badge-waiting m-badge-clickable" onclick="toggleMachineCard(this.closest('.machine-card').dataset.machine, 'waiting', event)" title="🟡 Чакащи заготовки: ${waitingCount} бр. (кликнете да покаже САМО чакащите задачи)">🟡 ${waitingCount}</span>` : ''}
                    <span class="m-collapse-chevron"><i class="fas ${chevronIcon}"></i></span>
                </div>
            </div>
        `;

        let tasksListHtml = '';
        if (visibleTasks.length === 0) {
            tasksListHtml = `
                <div class="empty-machine-tasks">
                    ${allTasksForMachine.length === 0 ? 'Няма заложени задачи за този месец' : 'Няма задачи за избрания филтър'}
                </div>
            `;
        } else {
            visibleTasks.forEach(t => {
                let hasPrio = (t.priority_order !== null && t.priority_order !== undefined && t.priority_order > 0 && t.priority_order < 999);
                let isTop3 = hasPrio && (t.priority_order <= 3);
                let statusClass = `status-${t.status}`;
                let statusPill = '';
                if (t.status === 'ready') {
                    statusPill = `<span class="task-status-pill status-pill-ready">🟢 Готова</span>`;
                } else if (t.status === 'waiting') {
                    statusPill = `<span class="task-status-pill status-pill-waiting">🟡 Чака</span>`;
                } else {
                    statusPill = `<span class="task-status-pill status-pill-completed">✅ Готова</span>`;
                }

                let wipText = '';
                if (t.is_first_op) {
                    wipText = `1-ва оп. (${t.available_prev}бр. в Склад)`;
                } else {
                    wipText = t.available_prev > 0
                        ? `✅ ${t.available_prev}бр. готови от Оп. ${t.prev_op_num}`
                        : `⏳ 0бр. от Оп. ${t.prev_op_num} (${escapeHtml(t.prev_op_name)})`;
                }

                let safeDrawingUrl = (t.drawing_link && /^https?:\/\//i.test(String(t.drawing_link).trim())) ? String(t.drawing_link).trim() : '';
                let drawingBtn = safeDrawingUrl
                    ? `<a href="${escapeHtml(safeDrawingUrl)}" target="_blank" rel="noopener noreferrer" class="btn-drawing" style="width:22px; height:22px; font-size:0.75em;" title="Чертеж"><i class="fas fa-drafting-compass"></i></a>`
                    : '';

                let transferBannerHtml = '';
                if (t.is_transferred) {
                    transferBannerHtml = `
                        <div style="background:#f3e8ff; border:1px solid #d8b4fe; border-radius:4px; padding:3px 6px; font-size:0.75em; font-weight:800; color:#6b21a8; margin-bottom:5px; display:flex; justify-content:space-between; align-items:center;">
                            <span><i class="fas fa-exchange-alt"></i> От: ${escapeHtml(t.original_machine)}</span>
                            <button onclick="var el=this.closest('.task-item'); revertTaskTransfer(el.dataset.machine, el.dataset.detail, Number(el.dataset.op))" style="background:#7e22ce; color:white; border:none; border-radius:3px; padding:1px 5px; font-size:0.85em; cursor:pointer;" title="Върни на оригиналната машина за този месец">↩️ Върни</button>
                        </div>
                    `;
                }

                let quickTransferBtn = '';
                if (canCrossTransfer && isTransferAllowed(t.original_machine)) {
                    quickTransferBtn = `
                        <button onclick="var el=this.closest('.task-item'); openTransferDialog(el.dataset.machine, el.dataset.detail, Number(el.dataset.op))" class="btn-arrow" style="font-size:0.85em; color:#7e22ce; font-weight:bold; margin-top:4px;" title="Прехвърли на друга машина за този месец">
                            <i class="fas fa-exchange-alt"></i>
                        </button>
                    `;
                }

                tasksListHtml += `
                    <div class="task-item ${statusClass} ${t.is_transferred ? 'task-transferred' : ''}" 
                        data-machine="${escapeHtml(machineName)}" 
                        data-orig-machine="${escapeHtml(t.original_machine)}" 
                        data-detail="${escapeHtml(t.detail_id)}" 
                        data-op="${t.op_num}"
                        data-op-name="${escapeHtml(t.op_name)}">
                        
                        <div class="task-left">
                            ${hasPrio
                        ? `<span class="prio-badge top-3" onclick="var el=this.closest('.task-item'); clearTaskPriority(el.dataset.machine, el.dataset.detail, Number(el.dataset.op))" title="Приоритет #${t.priority_order} (Кликнете за премахване)" style="cursor:pointer;">⭐ ${t.priority_order}</span>`
                        : `<span class="prio-badge" onclick="var el=this.closest('.task-item'); setTaskPriorityPrompt(el.dataset.machine, el.dataset.detail, Number(el.dataset.op))" title="Задай приоритет за тази задача" style="opacity:0.4; background:#94a3b8; cursor:pointer;">☆</span>`
                    }
                            <span class="drag-handle" title="Хванете и преместете с мишката">⋮⋮</span>
                            ${quickTransferBtn}
                        </div>
                        <div class="task-content">
                            ${transferBannerHtml}
                            <div class="task-header-row">
                                <div class="task-detail-name">
                                    ${escapeHtml(t.detail_name)}
                                    <span class="task-detail-code">${escapeHtml(t.detail_id)}</span>
                                </div>
                                <div style="display:flex; align-items:center; gap:4px;">
                                    ${drawingBtn}
                                    <button type="button" class="btn-drawing" style="width:22px; height:22px; font-size:0.75em; background:#7c3aed; color:white; border:none; border-radius:4px; cursor:pointer;" 
                                        title="Пусни изненадваща ревизия за този детайл на ${escapeHtml(machineName)}" 
                                        onclick="var el=this.closest('.task-item'); quickTriggerSpotAudit(el.dataset.machine, el.dataset.detail, el.dataset.opName)">
                                        <i class="fas fa-clipboard-check"></i>
                                    </button>
                                </div>
                            </div>
                            <div class="task-op-row">
                                <span class="task-op-badge">Оп. ${t.op_num}</span>
                                <span class="task-op-name">${escapeHtml(t.op_name)}</span>
                            </div>
                            <span class="task-wip-pill">${wipText}</span>
                            <div class="task-stats-row">
                                <span class="task-qty-pill">
                                    ${t.done_qty} / ${t.target_qty} бр. ${t.remain_qty > 0 ? `<small style="color:#ea580c;">(остават ${t.remain_qty})</small>` : ''}
                                </span>
                                ${statusPill}
                            </div>
                            <div class="task-note-box">
                                <input type="text" class="task-note-input" placeholder="Бележка към оператора..." 
                                    value="${escapeHtml(t.notes || '')}" 
                                    oninput="var el=this.closest('.task-item'); updateTaskNotes(el.dataset.machine, el.dataset.detail, Number(el.dataset.op), this.value)"
                                    onchange="var el=this.closest('.task-item'); updateTaskNotes(el.dataset.machine, el.dataset.detail, Number(el.dataset.op), this.value)"
                                    onkeydown="if(event.key==='Enter'){ this.blur(); }">
                            </div>
                        </div>
                    </div>
                `;
            });
        }

        let cardClasses = ['machine-card'];
        if (!isExpanded) cardClasses.push('collapsed');
        if (cardFilter === 'waiting') cardClasses.push('filter-waiting');
        if (cardFilter === 'ready') cardClasses.push('filter-ready');

        gridHtml += `
            <div class="${cardClasses.join(' ')}" data-machine="${escapeHtml(machineName)}">
                ${machineHeaderHtml}
                <div class="machine-filter-bar" style="${cardFilter === 'waiting' ? 'display: flex;' : 'display: none;'}">
                    <span>🟡 Показват се само чакащи задачи (${waitingCount} бр.)</span>
                    <button type="button" onclick="toggleMachineCard(this.closest('.machine-card').dataset.machine, 'all', event)">Покажи всички (${allTasksForMachine.length})</button>
                </div>
                <div class="machine-tasks-list" data-machine="${escapeHtml(machineName)}">
                    ${tasksListHtml}
                </div>
            </div>
        `;
    });

    grid.innerHTML = gridHtml;
    initAllSortables();
    updateGlobalCollapseButtons();
}

// ==============================================================================
// УПРАВЛЕНИЕ НА СГЪВАНЕТО И ФИЛТРИРАНЕТО НА МАШИНИТЕ (АКОРДЕОН / ПАДАЩО МЕНЮ)
// ==============================================================================

window.toggleMachineCard = function (machineName, targetFilter = null, ev = null) {
    if (ev) ev.stopPropagation();

    let card = document.querySelector(`.machine-card[data-machine="${CSS.escape(machineName)}"]`);
    if (!card) return;

    if (!machineCardState[machineName]) {
        machineCardState[machineName] = {
            expanded: !allMachinesDefaultCollapsed,
            filter: 'all'
        };
    }
    let state = machineCardState[machineName];

    if (targetFilter === 'waiting') {
        // Потребителят иска: "Ако цъкна на жълтите, да показва само тях"
        if (state.expanded && state.filter === 'waiting') {
            state.expanded = false;
        } else {
            state.expanded = true;
            state.filter = 'waiting';
        }
    } else if (targetFilter === 'ready' || targetFilter === 'all') {
        // Потребителят иска: "Ако цъкна на зелените задачи - да отваря всички"
        if (state.expanded && state.filter === 'all') {
            state.expanded = false;
        } else {
            state.expanded = true;
            state.filter = 'all';
        }
    } else {
        // Кликнато е върху заглавието на машината или стрелката
        state.expanded = !state.expanded;
        if (state.expanded) {
            state.filter = 'all';
        }
    }

    applyMachineCardState(card, machineName);
};

function applyMachineCardState(card, machineName) {
    let state = machineCardState[machineName] || { expanded: false, filter: 'all' };
    let filterBar = card.querySelector('.machine-filter-bar');
    let chevron = card.querySelector('.m-collapse-chevron i');

    if (state.expanded) {
        card.classList.remove('collapsed');
        if (chevron) {
            chevron.className = 'fas fa-chevron-up';
        }
        if (state.filter === 'waiting') {
            card.classList.add('filter-waiting');
            card.classList.remove('filter-ready');
            if (filterBar) filterBar.style.display = 'flex';
        } else {
            card.classList.remove('filter-waiting', 'filter-ready');
            if (filterBar) filterBar.style.display = 'none';
        }
    } else {
        card.classList.add('collapsed');
        card.classList.remove('filter-waiting', 'filter-ready');
        if (chevron) {
            chevron.className = 'fas fa-chevron-down';
        }
        if (filterBar) filterBar.style.display = 'none';
    }
}

window.collapseAllMachines = function () {
    allMachinesDefaultCollapsed = true;
    Object.keys(machineTasksMap).forEach(m => {
        machineCardState[m] = { expanded: false, filter: 'all' };
    });
    document.querySelectorAll('.machine-card').forEach(card => {
        let m = card.getAttribute('data-machine');
        applyMachineCardState(card, m);
    });
    updateGlobalCollapseButtons();
};

window.expandAllMachines = function () {
    allMachinesDefaultCollapsed = false;
    Object.keys(machineTasksMap).forEach(m => {
        machineCardState[m] = { expanded: true, filter: 'all' };
    });
    document.querySelectorAll('.machine-card').forEach(card => {
        let m = card.getAttribute('data-machine');
        applyMachineCardState(card, m);
    });
    updateGlobalCollapseButtons();
};

function updateGlobalCollapseButtons() {
    let btnCol = document.getElementById('btnCollapseAll');
    let btnExp = document.getElementById('btnExpandAll');
    if (btnCol && btnExp) {
        if (allMachinesDefaultCollapsed) {
            btnCol.classList.add('active');
            btnExp.classList.remove('active');
        } else {
            btnExp.classList.add('active');
            btnCol.classList.remove('active');
        }
    }
}

function initAllSortables() {
    document.querySelectorAll('.machine-tasks-list').forEach(listEl => {
        let machineName = listEl.getAttribute('data-machine');
        let canCrossTransfer = isTransferAllowed(machineName);

        let sortable = new Sortable(listEl, {
            group: canCrossTransfer ? { name: 'cnc_transfer_group', pull: true, put: true } : 'machine_' + machineName,
            handle: '.drag-handle',
            animation: 150,
            ghostClass: 'sortable-ghost',
            chosenClass: 'sortable-chosen',
            onAdd: function (evt) {
                let toMachine = machineName;
                let fromMachine = evt.from.getAttribute('data-machine');
                let detail = evt.item.getAttribute('data-detail');
                let op = parseInt(evt.item.getAttribute('data-op'));
                handleTaskTransferred(detail, op, fromMachine, toMachine, evt.newIndex, evt.to);
            },
            onEnd: function (evt) {
                if (evt.from === evt.to && evt.oldIndex !== evt.newIndex) {
                    reindexMachineTasks(machineName, listEl);
                }
            }
        });
        sortableInstances.push(sortable);
    });
}

function handleTaskTransferred(detailId, opNum, fromMachine, toMachine, targetNewIndex = null, targetListEl = null) {
    fromMachine = resolveMachineCanonicalName(fromMachine);
    toMachine = resolveMachineCanonicalName(toMachine);

    if (!isTransferAllowed(fromMachine) || !isTransferAllowed(toMachine)) {
        Swal.fire('Непозволено прехвърляне', 'Прехвърляне на операции е разрешено единствено между: EMCO (стар), EMCO и HAAS ST 10.', 'warning');
        renderAllMachines();
        return;
    }

    let fromList = machineTasksMap[fromMachine] || [];
    if (!machineTasksMap[toMachine]) machineTasksMap[toMachine] = [];
    let toList = machineTasksMap[toMachine];

    let taskIdx = fromList.findIndex(t => t.detail_id === detailId && t.op_num === opNum);
    if (taskIdx === -1) {
        renderAllMachines();
        return;
    }

    let candidateTask = fromList[taskIdx];
    if (!isTransferAllowed(candidateTask.original_machine)) {
        Swal.fire('Непозволено прехвърляне', `Операцията принадлежи на ${candidateTask.original_machine} и не може да се мести на друга машина.`, 'warning');
        renderAllMachines();
        return;
    }

    let task = fromList.splice(taskIdx, 1)[0];
    task.machine = toMachine;
    task.is_transferred = (normalize(task.machine).replace(/\s+/g, '') !== normalize(task.original_machine).replace(/\s+/g, ''));
    if (!task.is_transferred && task.notes) {
        task.notes = task.notes.replace(/\[ORIG:.*?\]\s*/g, '').trim();
    }

    let insertAt = toList.length;
    if (targetNewIndex !== null && targetNewIndex !== undefined && targetNewIndex >= 0) {
        insertAt = Math.min(targetNewIndex, toList.length);
    }
    toList.splice(insertAt, 0, task);

    if (targetListEl && targetNewIndex !== null && targetNewIndex !== undefined) {
        reindexMachineTasks(toMachine, targetListEl);
    }

    if (!window.tasksMovedLocations) window.tasksMovedLocations = [];
    window.tasksMovedLocations.push({ fromMachine: fromMachine, detail_id: detailId, op_num: opNum });

    setSaveStatus(true);
    renderAllMachines();

    const toast = Swal.mixin({
        toast: true,
        position: 'top-end',
        showConfirmButton: false,
        timer: 3000
    });
    toast.fire({
        icon: 'info',
        title: `Оп. ${opNum} (${detailId}) преместена на ${toMachine}`
    });
}

function openTransferDialog(currentMachine, detailId, opNum) {
    const list = machineTasksMap[currentMachine] || [];
    const task = list.find(t => t.detail_id === detailId && t.op_num === opNum);
    if (!task) return;

    const currentCompact = normalize(currentMachine).replace(/\s+/g, '');
    const targets = [];
    const seenTargets = new Set();
    ['EMCO (стар)', 'EMCO', 'HAAS ST 10'].forEach(candidate => {
        const canonical = resolveMachineCanonicalName(candidate);
        const compact = normalize(canonical).replace(/\s+/g, '');
        if (compact && compact !== currentCompact && !seenTargets.has(compact)) {
            seenTargets.add(compact);
            targets.push(canonical);
        }
    });

    let optionsHtml = targets.map(m => `<button class="swal2-confirm swal2-styled" data-from="${escapeHtml(currentMachine)}" data-to="${escapeHtml(m)}" data-detail="${escapeHtml(detailId)}" data-op="${opNum}" onclick="confirmQuickTransfer(this.dataset.from, this.dataset.to, this.dataset.detail, Number(this.dataset.op))" style="background-color:#7e22ce; width:100%; margin:8px 0; font-size:1.05em;">🏭 Прехвърли на ${escapeHtml(m)}</button>`).join('');

    Swal.fire({
        title: 'Прехвърляне на операция',
        html: `
            <div style="text-align:left; font-size:0.95em; color:#334155;">
                <p>Детайл: <b>${escapeHtml(task.detail_name)}</b> (${escapeHtml(task.detail_id)})</p>
                <p>Операция: <b>Оп. ${task.op_num} - ${escapeHtml(task.op_name)}</b></p>
                <p>Текущо работно място: <b>${escapeHtml(currentMachine)}</b></p>
                <p style="color:#6b21a8; font-weight:700;">Изберете машина, на която да се изпълнява тази операция за текущия месечен план:</p>
                <div style="margin-top:15px;">${optionsHtml}</div>
            </div>
        `,
        showConfirmButton: false,
        showCancelButton: true,
        cancelButtonText: 'Отказ'
    });
}

window.confirmQuickTransfer = function (fromMachine, toMachine, detailId, opNum) {
    Swal.close();
    handleTaskTransferred(detailId, opNum, fromMachine, toMachine);
};

function revertTaskTransfer(currentMachine, detailId, opNum) {
    let list = machineTasksMap[currentMachine] || [];
    let task = list.find(t => t.detail_id === detailId && t.op_num === opNum);
    if (!task || !task.original_machine) return;

    handleTaskTransferred(detailId, opNum, currentMachine, task.original_machine);
}

function reindexMachineTasks(machineName, listEl) {
    let machineTasks = machineTasksMap[machineName];
    if (!machineTasks) return;

    const isWaitingCardFilter = listEl.classList.contains('filter-waiting');
    let visibleTasks = [];
    const visibleItemEls = [];
    const itemEls = listEl.querySelectorAll('.task-item[data-detail]');
    itemEls.forEach((el) => {
        if (isWaitingCardFilter && !el.classList.contains('status-waiting')) return;
        let detail = el.getAttribute('data-detail');
        let op = parseInt(el.getAttribute('data-op'));
        let task = machineTasks.find(t => t.detail_id === detail && t.op_num === op);
        if (task) {
            visibleTasks.push(task);
            visibleItemEls.push(el);
        }
    });

    let hiddenTasks = machineTasks.filter(t => !visibleTasks.includes(t));
    // Запазваме съществуващите приоритети на скритите от филтър/търсене задачи без да ги изместваме
    const reservedHiddenPrios = new Set();
    hiddenTasks.forEach(t => {
        if (t.has_custom_priority && t.priority_order > 0 && t.priority_order < 999) {
            reservedHiddenPrios.add(t.priority_order);
        }
    });

    let nextSlot = 1;
    visibleTasks.forEach((task) => {
        while (reservedHiddenPrios.has(nextSlot) && nextSlot < 998) {
            nextSlot++;
        }
        task.priority_order = Math.min(nextSlot, 998);
        task.has_custom_priority = true;
        if (nextSlot < 998) nextSlot++;
    });

    let newOrderList = visibleTasks.concat(hiddenTasks).sort((a, b) => {
        const ap = (a.priority_order !== null && a.priority_order !== undefined) ? a.priority_order : 999;
        const bp = (b.priority_order !== null && b.priority_order !== undefined) ? b.priority_order : 999;
        return ap - bp;
    });

    visibleItemEls.forEach((el) => {
        let detail = el.getAttribute('data-detail');
        let op = parseInt(el.getAttribute('data-op'));
        let task = newOrderList.find(t => t.detail_id === detail && t.op_num === op);
        const badge = el.querySelector('.prio-badge');
        if (task && badge) {
            badge.classList.add('top-3');
            badge.style.opacity = '';
            badge.style.background = '';
            badge.style.cursor = 'pointer';
            badge.textContent = `⭐ ${task.priority_order}`;
            badge.title = `Приоритет #${task.priority_order} (Кликнете за премахване)`;
            badge.setAttribute('onclick', "var el=this.closest('.task-item'); clearTaskPriority(el.dataset.machine, el.dataset.detail, Number(el.dataset.op))");
        }
    });

    machineTasksMap[machineName] = newOrderList;
    setSaveStatus(true);
}

window.setTaskPriorityPrompt = async function (machineName, detailId, opNum) {
    let list = machineTasksMap[machineName] || [];
    let task = list.find(t => t.detail_id === detailId && t.op_num === opNum);
    if (!task) return;

    const { value: prio } = await Swal.fire({
        title: '⭐ Задаване на Приоритет',
        html: `
            <div style="text-align:left; font-size:0.95em; color:#334155;">
                <p>Детайл: <b>${escapeHtml(task.detail_name)}</b> (${escapeHtml(task.detail_id)})</p>
                <p>Операция: <b>Оп. ${task.op_num} - ${escapeHtml(task.op_name)}</b></p>
                <p>Машина: <b>${escapeHtml(machineName)}</b></p>
                <label style="display:block; margin-top:12px; font-weight:700;">Изберете приоритет (1 - най-висок):</label>
                <div style="display:flex; gap:8px; margin-top:8px;">
                    <button type="button" class="swal2-confirm swal2-styled" onclick="document.getElementById('swalPrioVal').value=1; Swal.clickConfirm();" style="flex:1; background:#dc2626; margin:0;">⭐ #1 (Топ)</button>
                    <button type="button" class="swal2-confirm swal2-styled" onclick="document.getElementById('swalPrioVal').value=2; Swal.clickConfirm();" style="flex:1; background:#ea580c; margin:0;">⭐ #2</button>
                    <button type="button" class="swal2-confirm swal2-styled" onclick="document.getElementById('swalPrioVal').value=3; Swal.clickConfirm();" style="flex:1; background:#d97706; margin:0;">⭐ #3</button>
                </div>
                <div style="margin-top:12px;">
                    <label style="font-size:0.85em; color:#64748b;">Или въведете число (1-10):</label>
                    <input id="swalPrioVal" type="number" min="1" max="10" value="1" class="swal2-input" style="width:100%; box-sizing:border-box; margin:4px 0 0 0;">
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Задай',
        cancelButtonText: 'Отказ',
        preConfirm: () => {
            let val = parseInt(document.getElementById('swalPrioVal').value);
            if (isNaN(val) || val < 1) val = 1;
            return val;
        }
    });

    if (prio !== undefined) {
        task.priority_order = prio;
        task.has_custom_priority = true;
        setSaveStatus(true);
        list.sort((a, b) => {
            let aPrio = (a.priority_order !== null && a.priority_order !== undefined) ? a.priority_order : 999;
            let bPrio = (b.priority_order !== null && b.priority_order !== undefined) ? b.priority_order : 999;
            if (aPrio !== bPrio) return aPrio - bPrio;
            return a.op_num - b.op_num;
        });
        renderAllMachines();
    }
};

window.clearTaskPriority = async function (machineName, detailId, opNum) {
    let list = machineTasksMap[machineName] || [];
    let task = list.find(t => t.detail_id === detailId && t.op_num === opNum);
    if (!task) return;

    const { isConfirmed } = await Swal.fire({
        title: 'Премахване на приоритет',
        text: `Премахване на приоритет #${task.priority_order} за ${task.detail_name} (Оп. ${task.op_num})?`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#d33',
        confirmButtonText: 'Да, премахни',
        cancelButtonText: 'Отказ'
    });

    if (isConfirmed) {
        task.priority_order = null;
        task.has_custom_priority = false;
        setSaveStatus(true);
        list.sort((a, b) => {
            let aPrio = (a.priority_order !== null && a.priority_order !== undefined) ? a.priority_order : 999;
            let bPrio = (b.priority_order !== null && b.priority_order !== undefined) ? b.priority_order : 999;
            if (aPrio !== bPrio) return aPrio - bPrio;
            return a.op_num - b.op_num;
        });
        renderAllMachines();
    }
};

function updateTaskNotes(machineName, detailId, opNum, newNote) {
    let list = machineTasksMap[machineName];
    if (list) {
        let task = list.find(t => t.detail_id === detailId && t.op_num === opNum);
        if (task) {
            task.notes = newNote;
            setSaveStatus(true);
        }
    }
}

function filterMachinesAndTasks() {
    renderAllMachines();
}

function setStatusFilter(filterType) {
    currentStatusFilter = filterType;
    document.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
    const clicked = document.querySelector(`.chip[data-filter="${filterType}"]`);
    if (clicked) clicked.classList.add('active');
    renderAllMachines();
}

function updateGlobalStats(activeMachines, total, ready, waiting, completed, targetPcs, donePcs) {
    let pct = targetPcs > 0 ? Math.round((donePcs / targetPcs) * 100) : 0;

    document.getElementById('countAll').innerText = total;
    document.getElementById('countReady').innerText = ready;
    document.getElementById('countWaiting').innerText = waiting;
    document.getElementById('countCompleted').innerText = completed;

    document.getElementById('activeMachinesCount').innerText = activeMachines;
    document.getElementById('sumActiveMachines').innerText = activeMachines;
    document.getElementById('sumTotalTasks').innerText = total;
    document.getElementById('sumReadyTasks').innerText = ready;
    document.getElementById('sumWaitingTasks').innerText = waiting;
    document.getElementById('sumPiecesDone').innerText = donePcs;
    document.getElementById('sumPiecesTarget').innerText = targetPcs;
    document.getElementById('sumPiecesPercent').innerText = pct + '%';
}

function setSaveStatus(hasChanges) {
    hasUnsavedChanges = hasChanges;
    const btn = document.getElementById('btnSavePriorities');
    const indicator = document.getElementById('saveStatusIndicator');

    if (hasChanges) {
        btn.classList.add('has-changes');
        btn.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span>Запази Промените!</span>`;
        indicator.className = 'save-status unsaved';
        indicator.innerHTML = `<i class="fas fa-exclamation-triangle"></i> Имате незапазени промени!`;
    } else {
        btn.classList.remove('has-changes');
        btn.innerHTML = `<i class="fas fa-check"></i> <span>Запази Приоритетите</span>`;
        indicator.className = 'save-status saved';
        indicator.innerHTML = `<i class="fas fa-check-circle"></i> Всички промени са записани`;
    }
}

// Global Save: Upsert priorities & transfers to Supabase
async function saveAllPriorities() {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        if (typeof window.showViewerReadOnlyAlert === 'function') window.showViewerReadOnlyAlert();
        return;
    }
    const selectedYear = parseInt(document.getElementById('selectYear').value) || 2026;
    const selectedMonth = document.getElementById('selectMonth').value;
    const isAllMonths = (selectedMonth === 'ALL');

    const targetPeriodsMap = new Map();
    if (!isAllMonths) {
        targetPeriodsMap.set(`${selectedYear}___${normalize(selectedMonth)}`, { year: selectedYear, month: selectedMonth });
    } else {
        Object.keys(machineTasksMap).forEach(m => {
            (machineTasksMap[m] || []).forEach(t => {
                (t.plan_periods || []).forEach(pp => {
                    if (pp && pp.year && pp.month && pp.month.toUpperCase() !== 'ALL') {
                        targetPeriodsMap.set(`${pp.year}___${normalize(pp.month)}`, { year: pp.year, month: pp.month });
                    }
                });
            });
        });
        if (targetPeriodsMap.size === 0) {
            Swal.fire('Изберете месец', 'Моля, изберете конкретен месец от падащото меню, преди да запазите приоритетите.', 'warning');
            return;
        }
    }
    const targetPeriods = Array.from(targetPeriodsMap.values());

    let allTasksToSave = [];
    let machinesToCleanForTask = [];

    Object.keys(machineTasksMap).forEach(m => {
        let tasks = machineTasksMap[m] || [];
        tasks.forEach(t => {
            let noteContent = t.notes || '';
            let hasPriority = (t.priority_order !== null && t.priority_order !== undefined && t.priority_order > 0 && t.priority_order < 999);
            let isTransferred = t.is_transferred;
            let hasNote = !!noteContent.trim();

            if (!hasPriority && !isTransferred && !hasNote) {
                return; // Do NOT save default unprioritized tasks
            }

            const taskPeriods = isAllMonths
                ? (t.plan_periods || []).filter(pp => pp && pp.year && pp.month && pp.month.toUpperCase() !== 'ALL')
                : [{ year: selectedYear, month: selectedMonth }];
            if (taskPeriods.length === 0) return;

            if (t.is_transferred && t.original_machine) {
                noteContent = `[ORIG:${t.original_machine}] ` + noteContent.replace(/\[ORIG:.*?\]\s*/g, '').trim();
                machinesToCleanForTask.push({
                    machineToDelete: t.original_machine,
                    detail_id: t.detail_id,
                    op_num: t.op_num,
                    periods: taskPeriods
                });
            } else {
                noteContent = noteContent.replace(/\[ORIG:.*?\]\s*/g, '').trim();
                if (t.original_machine) {
                    machinesToCleanForTask.push({
                        machineToDelete: 'OTHER',
                        currentMachine: t.machine,
                        detail_id: t.detail_id,
                        op_num: t.op_num,
                        periods: taskPeriods
                    });
                }
            }

            taskPeriods.forEach(pp => {
                let rowObj = {
                    plan_year: pp.year,
                    plan_month: pp.month,
                    machine: t.machine,
                    detail_id: t.detail_id,
                    op_num: t.op_num,
                    op_name: t.op_name,
                    detail_name: t.detail_name,
                    priority_order: hasPriority ? t.priority_order : 999,
                    priority_score: 0,
                    notes: noteContent.trim() || null,
                    updated_at: new Date().toISOString()
                };

                if (hasOriginalMachineColumn) {
                    rowObj.original_machine = t.original_machine;
                }

                allTasksToSave.push(rowObj);
            });
        });
    });

    if (window.tasksMovedLocations && window.tasksMovedLocations.length > 0) {
        window.tasksMovedLocations.forEach(item => {
            machinesToCleanForTask.push({
                machineToDelete: item.fromMachine,
                detail_id: item.detail_id,
                op_num: item.op_num,
                periods: targetPeriods
            });
        });
    }

    Swal.fire({
        title: 'Запазване на промените...',
        html: `Записване на приоритетите и прехвърлянията...`,
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        // 1. Clean up old machine records for transferred or reverted tasks (scoped to period!)
        if (machinesToCleanForTask.length > 0) {
            for (let item of machinesToCleanForTask) {
                const periodsForClean = (item.periods && item.periods.length > 0) ? item.periods : targetPeriods;
                for (let pp of periodsForClean) {
                    if (item.machineToDelete === 'OTHER') {
                        const { error: cleanOtherErr } = await client.from('task_priorities')
                            .delete()
                            .eq('plan_year', pp.year)
                            .eq('plan_month', pp.month)
                            .eq('detail_id', item.detail_id)
                            .eq('op_num', item.op_num)
                            .neq('machine', item.currentMachine);
                        if (cleanOtherErr) throw cleanOtherErr;
                    } else if (item.machineToDelete) {
                        const { error: cleanMachErr } = await client.from('task_priorities')
                            .delete()
                            .eq('plan_year', pp.year)
                            .eq('plan_month', pp.month)
                            .eq('machine', item.machineToDelete)
                            .eq('detail_id', item.detail_id)
                            .eq('op_num', item.op_num);
                        if (cleanMachErr) throw cleanMachErr;
                    }
                }
            }
        }
        window.tasksMovedLocations = [];

        // 2. Clean up any cleared/removed priorities for this period (skip in 'ALL' mode so per-month priorities are never wiped)
        if (!isAllMonths) {
            for (let pp of targetPeriods) {
                const { data: existingRows, error: exErr } = await client
                    .from('task_priorities')
                    .select('id, machine, detail_id, op_num')
                    .eq('plan_year', pp.year)
                    .eq('plan_month', pp.month);
                if (exErr) throw exErr;

                if (existingRows && existingRows.length > 0) {
                    const periodTasksToSave = allTasksToSave.filter(ts =>
                        ts.plan_year === pp.year && normalize(ts.plan_month) === normalize(pp.month)
                    );
                    let idsToDelete = existingRows.filter(er => {
                        let stillKept = periodTasksToSave.some(ts =>
                            normalize(ts.machine) === normalize(er.machine) &&
                            normalize(ts.detail_id) === normalize(er.detail_id) &&
                            ts.op_num === er.op_num
                        );
                        return !stillKept;
                    }).map(er => er.id);

                    if (idsToDelete.length > 0) {
                        const { error: delObsErr } = await client.from('task_priorities').delete().in('id', idsToDelete);
                        if (delObsErr) throw delObsErr;
                    }
                }
            }
        }

        // 3. Upsert explicitly prioritized tasks in batches of 500
        for (let i = 0; i < allTasksToSave.length; i += 500) {
            let chunk = allTasksToSave.slice(i, i + 500);
            const { error } = await client
                .from('task_priorities')
                .upsert(chunk, {
                    onConflict: 'plan_year,plan_month,machine,detail_id,op_num'
                });
            if (error) throw error;
        }

        // Refresh local priorities cache (paginated to bypass 1000-row cap)
        try {
            const updatedPriorities = await fetchAllRows('task_priorities', '*');
            if (updatedPriorities) rawPriorities = updatedPriorities;
        } catch (eRef) {
            console.warn('Could not refresh rawPriorities:', eRef);
        }

        setSaveStatus(false);

        Swal.fire({
            icon: 'success',
            title: 'Успешно запазване!',
            html: allTasksToSave.length > 0
                ? `Приоритетите и прехвърлянията на <b>${allTasksToSave.length} задачи</b> бяха записани.<br><small class="text-muted">Терминалите в цеха веднага отразяват промените за този месец.</small>`
                : `Всички промени са записани.<br><small class="text-muted">Няма активни специфични приоритети.</small>`,
            confirmButtonColor: '#2563eb',
            timer: 2500
        });
    } catch (err) {
        console.error('Грешка при запис:', err);
        Swal.fire('Грешка', 'Неуспешен запис на приоритетите: ' + err.message, 'error');
    }
}

// Global Excel Export
function exportToExcel() {
    const selectedMonth = document.getElementById('selectMonth').value || 'Month';
    let exportData = [];

    Object.keys(machineTasksMap).forEach(m => {
        let tasks = machineTasksMap[m] || [];
        tasks.forEach(t => {
            exportData.push({
                'Машина (Текущ месец)': t.machine,
                'Оригинална Машина (Маршрутна карта)': t.original_machine,
                'Прехвърлена': t.is_transferred ? 'ДА' : 'НЕ',
                'Приоритет': t.priority_order,
                'Детайл Код': t.detail_id,
                'Детайл Име': t.detail_name,
                'Оп №': t.op_num,
                'Операция': t.op_name,
                'План Бройки': t.target_qty,
                'Отчетени Бройки': t.done_qty,
                'Оставащи Бройки': t.remain_qty,
                'Наличност': t.is_first_op ? `Склад: ${t.available_prev}` : `Оп ${t.prev_op_num}: ${t.available_prev}`,
                'Статус': t.status === 'ready' ? 'Готова за пускане' : (t.status === 'completed' ? 'Завършена' : 'Чака заготовки'),
                'Бележка': t.notes || ''
            });
        });
    });

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Всички Задачи");
    XLSX.writeFile(wb, `Zadachi_Vsichki_Mashini_${selectedMonth}.xlsx`);
}

function escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#039;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ==============================================================================
// SPOT AUDITS (ЕКСПРЕСНИ РЕВИЗИИ) - УПРАВЛЕНИЕ В ТАБЛО ЗАДАЧИ
// ==============================================================================

let rawSpotAudits = [];
let currentAuditFilter = 'all';

// Проследяване на прегледаните/прочетените ревизии
function getReadAuditInfo() {
    let lastTime = 0;
    let readIds = new Set();
    try {
        let lastStr = localStorage.getItem('last_read_spot_audit_time');
        if (lastStr) lastTime = new Date(lastStr).getTime();
        let parsedIds = JSON.parse(localStorage.getItem('read_spot_audit_ids') || '[]');
        readIds = new Set(parsedIds);
    } catch (e) { }
    return { lastTime, readIds };
}

function isAuditUnread(audit) {
    if (!audit) return false;
    if (audit.status !== 'DISCREPANCY' && audit.status !== 'MATCH' && audit.status !== 'TRANSIT_CONFIRMED') return false;
    const { lastTime, readIds } = getReadAuditInfo();
    if (readIds.has(audit.id)) return false;
    let auditTime = new Date(audit.answered_at || audit.created_at).getTime();
    return auditTime > lastTime;
}

function markAllSpotAuditsAsRead(showFeedback = false) {
    try {
        localStorage.setItem('last_read_spot_audit_time', new Date().toISOString());
        let allIds = (rawSpotAudits || []).map(a => a.id).filter(Boolean);
        let currentRead = [];
        try { currentRead = JSON.parse(localStorage.getItem('read_spot_audit_ids') || '[]'); } catch (e) { }
        let merged = Array.from(new Set([...currentRead, ...allIds]));
        localStorage.setItem('read_spot_audit_ids', JSON.stringify(merged));
    } catch (e) { }

    updateSpotAuditBadges();

    if (showFeedback && typeof Swal !== 'undefined') {
        const Toast = Swal.mixin({
            toast: true,
            position: 'top-end',
            showConfirmButton: false,
            timer: 2000,
            timerProgressBar: true
        });
        Toast.fire({
            icon: 'success',
            title: 'Известията са маркирани като прегледани'
        });
    }

    try {
        window.dispatchEvent(new Event('storage'));
    } catch (e) { }
}

function openSpotAuditModal(prefillMachine = '', prefillPart = '', prefillOp = '', prefillQty = '') {
    const backdrop = document.getElementById('spotAuditModalBackdrop');
    if (!backdrop) return;
    backdrop.style.display = 'flex';

    populateAuditMachineSelect();
    loadCheckedInWorkers();

    if (prefillMachine) {
        document.getElementById('auditMachineSelect').value = prefillMachine;
        onAuditMachineChange();
    }
    if (prefillPart) {
        const pSelectEl = document.getElementById('auditPartSelect');
        if (pSelectEl) {
            const matchedOpt = Array.from(pSelectEl.options).find(o =>
                o.value === prefillPart && (!prefillOp || o.getAttribute('data-op') === prefillOp)
            ) || Array.from(pSelectEl.options).find(o => o.value === prefillPart);
            if (matchedOpt) matchedOpt.selected = true;
            else pSelectEl.value = prefillPart;
        }
        onAuditPartChange();
    }
    if (prefillOp) {
        document.getElementById('auditOpInput').value = prefillOp;
    }
    if (prefillQty !== '' && prefillQty !== null && prefillQty !== undefined) {
        let q = parseFloat(prefillQty);
        if (q > 0) {
            document.getElementById('auditExpectedInput').value = q;
        } else {
            document.getElementById('auditExpectedInput').value = '';
            document.getElementById('auditExpectedInput').placeholder = '0 (Няма налични на склад)';
        }
    }

    if (prefillMachine) {
        switchSpotAuditTab('new');
    } else {
        // Отворено от горния бутон с известието -> отваряме направо дневника и маркираме като прочетено
        switchSpotAuditTab('history');
        markAllSpotAuditsAsRead();
    }
    loadSpotAuditHistory();
}

function closeSpotAuditModal() {
    const backdrop = document.getElementById('spotAuditModalBackdrop');
    if (backdrop) backdrop.style.display = 'none';
    markAllSpotAuditsAsRead();
}

function switchSpotAuditTab(tab) {
    const tabNew = document.getElementById('spotAuditTab_new');
    const tabHistory = document.getElementById('spotAuditTab_history');
    const btnNew = document.getElementById('tabBtn_newAudit');
    const btnHistory = document.getElementById('tabBtn_historyAudit');

    if (tab === 'new') {
        tabNew.style.display = 'block';
        tabHistory.style.display = 'none';
        btnNew.classList.add('active');
        btnHistory.classList.remove('active');
    } else {
        tabNew.style.display = 'none';
        tabHistory.style.display = 'flex';
        btnNew.classList.remove('active');
        btnHistory.classList.add('active');
        markAllSpotAuditsAsRead();
        loadSpotAuditHistory();
    }
}

function populateAuditMachineSelect() {
    const select = document.getElementById('auditMachineSelect');
    if (!select) return;

    let currentVal = select.value;
    let html = '<option value="">-- Изберете машина --</option>';
    allUniqueMachines.forEach(m => {
        html += `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`;
    });
    select.innerHTML = html;
    if (currentVal) select.value = currentVal;
}

function getRealInventoryStock(detailId, opName, machineName = '') {
    if (!rawInventory || !detailId) return 0;
    let normCode = normalize(detailId);
    let normOp = normalize(opName);
    let normMach = normalize(machineName);

    // 1. Маршрутна карта за детайла
    let detailRoutes = (rawRoutes || []).filter(r => normalize(r['Код на детайла']) === normCode);
    detailRoutes.sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));

    // Намираме индекса на операцията за тази машина
    let opIndex = -1;
    if (detailRoutes.length > 0) {
        opIndex = detailRoutes.findIndex(r => {
            let rOp = normalize(r['Име на операция']);
            let rMach = normalize(r['Машина']);
            let opMatches = (rOp === normOp || rOp.includes(normOp) || normOp.includes(rOp));
            let machMatches = (!normMach || rMach === normMach || rMach.includes(normMach) || normMach.includes(rMach));
            return opMatches && machMatches;
        });
        if (opIndex === -1) {
            opIndex = detailRoutes.findIndex(r => {
                let rOp = normalize(r['Име на операция']);
                return rOp === normOp || rOp.includes(normOp) || normOp.includes(rOp);
            });
        }
    }

    let isLastOp = (detailRoutes.length === 0) || (opIndex !== -1 && opIndex === detailRoutes.length - 1);

    // 2. Междинна наличност (WIP), минала точно през тази операция/машина и останала на склад
    let opStock = 0;
    let matches = rawInventory.filter(inv => {
        let iCode = normalize(inv['ID Детайл']);
        let iOp = normalize(inv['Операция']);
        return iCode === normCode && (iOp === normOp || iOp.includes(normOp) || normOp.includes(iOp));
    });
    matches.forEach(m => {
        let q = parseFloat(m['Общо'] !== undefined && m['Общо'] !== null ? m['Общо'] : m['Количество']);
        if (!isNaN(q) && q > 0) opStock += q;
    });

    // 3. Ако операцията е ПОСЛЕДНАТА за детайла, изработените бройки от тази последна машина са в склад като "готов продукт"
    let gpStock = 0;
    if (isLastOp) {
        let gpMatches = rawInventory.filter(inv => {
            let iCode = normalize(inv['ID Детайл']);
            let iOp = normalize(inv['Операция']);
            return iCode === normCode && (iOp === 'готов продукт' || iOp.includes('готов'));
        });
        gpMatches.forEach(m => {
            let q = parseFloat(m['Общо'] !== undefined && m['Общо'] !== null ? m['Общо'] : m['Количество']);
            if (!isNaN(q) && q > 0) gpStock += q;
        });
    }

    if (opStock > 0 && gpStock > 0) return opStock + gpStock;
    if (opStock > 0) return opStock;
    if (gpStock > 0) return gpStock;

    return 0;
}

function onAuditMachineChange() {
    const mSelect = document.getElementById('auditMachineSelect');
    const pSelect = document.getElementById('auditPartSelect');
    if (!mSelect || !pSelect) return;

    let machine = mSelect.value;
    let tasks = machineTasksMap[machine] || [];

    let uniqueParts = {};
    tasks.forEach(t => {
        let key = t.detail_id + '||' + t.op_name;
        if (!uniqueParts[key]) uniqueParts[key] = t;
    });

    let html = '<option value="">-- Изберете детайл --</option>';
    Object.values(uniqueParts).forEach(t => {
        let stock = getRealInventoryStock(t.detail_id, t.op_name, machine);
        let stockBadge = stock > 0 ? `📦 ${stock} бр. в склад` : `0 бр. в склад`;
        html += `<option value="${escapeHtml(t.detail_id)}" data-op="${escapeHtml(t.op_name)}" data-stock="${stock}" data-plan="${t.remain_qty || 0}">${escapeHtml(t.detail_id)} (${escapeHtml(t.detail_name)}) — оп. ${escapeHtml(t.op_name)} [${stockBadge}]</option>`;
    });

    pSelect.innerHTML = html;
    document.getElementById('auditOpInput').value = '';
    document.getElementById('auditExpectedInput').value = '';
    const stockNote = document.getElementById('auditStockInfoNote');
    if (stockNote) stockNote.innerHTML = '';
}

function onAuditPartChange() {
    const pSelect = document.getElementById('auditPartSelect');
    const opInput = document.getElementById('auditOpInput');
    const expInput = document.getElementById('auditExpectedInput');
    const stockNote = document.getElementById('auditStockInfoNote');
    if (!pSelect || !opInput || !expInput) return;

    const opt = pSelect.options[pSelect.selectedIndex];
    if (opt && opt.value) {
        let opName = opt.getAttribute('data-op') || '';
        opInput.value = opName;
        let stock = parseFloat(opt.getAttribute('data-stock')) || 0;
        let planQty = parseFloat(opt.getAttribute('data-plan')) || 0;

        if (stock > 0) {
            expInput.value = stock;
        } else {
            // Ако на склад е 0, полето остава празно, точно както поиска потребителят!
            expInput.value = '';
            expInput.placeholder = '0 (Няма налични на склад)';
        }

        if (stockNote) {
            stockNote.innerHTML = `
                <div style="font-size: 0.85em; background: ${stock > 0 ? '#f0fdf4' : '#fffbeb'}; border: 1px solid ${stock > 0 ? '#bbf7d0' : '#fde68a'}; border-radius: 6px; padding: 6px 10px; margin-top: 6px; color: ${stock > 0 ? '#166534' : '#b45309'}; font-weight: 700;">
                    📦 Наличност по склад: <b>${stock} бр.</b>
                    ${planQty > 0 ? `<span style="margin-left: 10px; color: #64748b; font-weight: normal;">| 🎯 Задание по план: ${planQty} бр.</span>` : ''}
                </div>
            `;
        }
    } else {
        opInput.value = '';
        expInput.value = '';
        if (stockNote) stockNote.innerHTML = '';
    }
}

function quickTriggerSpotAudit(machine, detailId, opName) {
    let stock = getRealInventoryStock(detailId, opName, machine);
    openSpotAuditModal(machine, detailId, opName, stock);
}

async function loadCheckedInWorkers() {
    const wSelect = document.getElementById('auditWorkerSelect');
    if (!wSelect) return;

    try {
        let today = new Date();
        today.setHours(0, 0, 0, 0);
        let todayIso = today.toISOString();

        const [chekiraniyaData, personalData] = await Promise.all([
            fetchAllRows('chekiraniya', '*', q => q
                .in('Действие', ['Влизане', 'Вход', 'Излизане', 'Авто излизане'])
                .gte('Време', todayIso)
                .order('Време', { ascending: false })),
            fetchAllRows('personal', 'Имейл, Име')
        ]);

        let emailToName = {};
        if (personalData) {
            personalData.forEach(p => {
                if (p['Имейл'] && p['Име']) emailToName[p['Имейл'].trim().toLowerCase()] = p['Име'].trim();
            });
        }

        let latestByWorker = {};
        (chekiraniyaData || []).forEach(row => {
            let email = String(row['Имейл'] || '').trim().toLowerCase();
            let name = String(row['Име'] || emailToName[email] || row['Имейл'] || '').trim();
            if (!name) return;
            if (!latestByWorker[name]) {
                latestByWorker[name] = row;
            }
        });

        let checkedInList = [];
        for (let name in latestByWorker) {
            let row = latestByWorker[name];
            if (row['Действие'] === 'Влизане') {
                let time = '';
                try {
                    let d = new Date(row['Време']);
                    time = d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
                } catch (e) { }
                let email = String(row['Имейл'] || '').trim().toLowerCase();
                checkedInList.push({ name, email, time });
            }
        }

        checkedInList.sort((a, b) => a.name.localeCompare(b.name, 'bg'));

        let html = '<option value="" data-email="">-- Всеки на това работно място (по подразбиране) --</option>';
        checkedInList.forEach(w => {
            html += `<option value="${escapeHtml(w.name)}" data-email="${escapeHtml(w.email)}">🟢 ${escapeHtml(w.name)} (чекиран в ${w.time} ч.)</option>`;
        });

        if (checkedInList.length === 0) {
            html += '<option value="" disabled>Няма чекирани работници за днес</option>';
        }

        wSelect.innerHTML = html;
    } catch (err) {
        console.warn('Грешка при зареждане на чекирани работници:', err);
    }
}

// ==============================================================================
// ONESIGNAL PUSH ИЗВЕСТИЯ КЪМ МОБИЛНИ ТЕЛЕФОНИ
// ==============================================================================

async function sendSpotAuditPushNotification({ machine, targetWorker, targetEmail, partCode, op, expectedQty }) {
    const cleanEmail = (targetEmail || '').toLowerCase().trim();
    const terminalUrl = window.location.origin + window.location.pathname.replace(/[^/]*$/, '') + 'terminal.html';

    try {
        const { data, error } = await client.functions.invoke('send-push', {
            body: {
                type: 'spot_audit',
                machine,
                targetWorker,
                targetEmail: cleanEmail,
                partCode,
                op,
                expectedQty,
                terminalUrl
            }
        });

        if (error || !data?.ok) {
            console.warn("OneSignal Push грешка от сървъра:", error?.message || data?.error || '');
            return false;
        }
        if (data.skipped) {
            console.log("OneSignal Push пропуснато (няма активни получатели за машината).");
            return false;
        }

        console.log("OneSignal Push изпратено успешно:", data);
        return true;
    } catch (e) {
        console.warn("OneSignal Push грешка при свързване:", e);
        return false;
    }
}

async function submitNewSpotAudit() {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        if (typeof window.showViewerReadOnlyAlert === 'function') window.showViewerReadOnlyAlert();
        return;
    }
    const machine = (document.getElementById('auditMachineSelect').value || '').trim();
    const wSelect = document.getElementById('auditWorkerSelect');
    const targetWorker = (wSelect.value || '').trim() || null;
    const selectedOpt = wSelect.options[wSelect.selectedIndex];
    const targetEmail = (selectedOpt && selectedOpt.getAttribute('data-email')) || null;

    const partCode = (document.getElementById('auditPartSelect').value || '').trim();
    const op = (document.getElementById('auditOpInput').value || '').trim();
    const expVal = (document.getElementById('auditExpectedInput').value || '').trim();
    const expQty = (expVal === '' || expVal === null) ? 0 : parseFloat(expVal);

    if (!machine) {
        Swal.fire('Липсва машина', 'Моля, изберете работно място (машина)!', 'warning');
        return;
    }
    if (!partCode) {
        Swal.fire('Липсва детайл', 'Моля, изберете детайл!', 'warning');
        return;
    }
    if (!op) {
        Swal.fire('Липсва операция', 'Моля, въведете операция!', 'warning');
        return;
    }
    if (isNaN(expQty) || expQty < 0) {
        Swal.fire('Невалидно количество', 'Моля, въведете валидно очаквано количество (0 или повече)!', 'warning');
        return;
    }

    const workerTargetDesc = targetWorker
        ? `<div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:6px; padding:6px 10px; color:#166534; font-weight:700; margin-top:8px;">🎯 Насочена персонално към: <b>${escapeHtml(targetWorker)}</b> (ще изпрати и Push съобщение към неговия телефон)</div>`
        : `<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:6px 10px; color:#64748b; font-weight:600; margin-top:8px;">👥 Насочена към: <b>Всеки на това работно място</b></div>`;

    const confirmRes = await Swal.fire({
        title: 'Изпращане на ревизия',
        html: `Ще изпратите изненадваща проверка към <b>${escapeHtml(machine)}</b>:<br><br>
               Детайл: <b>${escapeHtml(partCode)}</b><br>
               Операция: <b>${escapeHtml(op)}</b><br>
               Очаквани по склад: <b style="color:#7c3aed; font-size:1.15em;">${expQty === 0 ? '0 бр. (Няма налични в склад)' : expQty + ' бр.'}</b>
               ${workerTargetDesc}`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#7c3aed',
        cancelButtonColor: '#94a3b8',
        confirmButtonText: '🚀 ДА, ИЗПРАТИ',
        cancelButtonText: 'Отказ'
    });

    if (!confirmRes.isConfirmed) return;

    Swal.fire({ title: 'Изпращане...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    try {
        const { error } = await client.from('spot_audits').insert([{
            target_machine: machine,
            target_worker: targetWorker,
            part_code: partCode,
            operation: op,
            expected_qty: expQty,
            status: 'PENDING'
        }]);

        if (error) throw error;

        // Изпращане на Push известие към мобилния телефон на работника
        let pushSent = false;
        try {
            pushSent = await sendSpotAuditPushNotification({
                machine,
                targetWorker,
                targetEmail,
                partCode,
                op,
                expectedQty: expQty
            });
        } catch (pErr) {
            console.warn('OneSignal Push грешка:', pErr);
        }

        let pushText = pushSent
            ? `<div style="margin-top:8px; color:#16a34a; font-weight:700; font-size:0.95em;">📲 Звуково Push известие беше изпратено директно към телефона!</div>`
            : `<div style="margin-top:8px; color:#64748b; font-size:0.85em;">ℹ️ Записано в системата (терминалът ще го отрази на живо).</div>`;

        Swal.fire({
            icon: 'success',
            title: 'Проверката е изпратена!',
            html: `
                <div>${targetWorker
                    ? `Сигналът е изпратен персонално към работник: <b>${escapeHtml(targetWorker)}</b>.`
                    : `Сигналът е изпратен към терминала на работно място "<b>${escapeHtml(machine)}</b>".`}
                </div>
                ${pushText}
            `,
            timer: 3500,
            showConfirmButton: false
        });

        switchSpotAuditTab('history');
        loadSpotAuditHistory();

    } catch (err) {
        console.error('Грешка при изпращане на ревизия:', err);
        Swal.fire('Грешка', err.message, 'error');
    }
}

async function loadSpotAuditHistory() {
    const wrap = document.getElementById('spotAuditsTableWrap');
    if (!wrap) return;

    try {
        const { data, error } = await client
            .from('spot_audits')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100);

        if (error) throw error;
        rawSpotAudits = data || [];
        updateSpotAuditBadges();
        renderSpotAuditHistoryTable();

    } catch (err) {
        console.error('Грешка при зареждане на дневника за ревизии:', err);
        wrap.innerHTML = `<div style="text-align:center; color:#ef4444; padding:30px;">❌ Грешка при зареждане: ${escapeHtml(err.message)}</div>`;
    }
}

function updateSpotAuditBadges() {
    let pending = rawSpotAudits.filter(a => a.status === 'PENDING').length;
    let diff = rawSpotAudits.filter(a => a.status === 'DISCREPANCY' || (a.status === 'TRANSIT_CONFIRMED' && parseFloat(a.difference_qty) < 0)).length;
    let match = rawSpotAudits.filter(a => a.status === 'MATCH' || (a.status === 'TRANSIT_CONFIRMED' && !(parseFloat(a.difference_qty) < 0))).length;
    let total = rawSpotAudits.length;

    // Непрочетени отговори от работници
    let unreadDiff = rawSpotAudits.filter(a => (a.status === 'DISCREPANCY' || (a.status === 'TRANSIT_CONFIRMED' && parseFloat(a.difference_qty) < 0)) && isAuditUnread(a)).length;
    let unreadMatch = rawSpotAudits.filter(a => (a.status === 'MATCH' || (a.status === 'TRANSIT_CONFIRMED' && !(parseFloat(a.difference_qty) < 0))) && isAuditUnread(a)).length;
    let unreadTotal = unreadDiff + unreadMatch;

    const elTotal = document.getElementById('countAuditAll');
    const elPending = document.getElementById('countAuditPending');
    const elDiff = document.getElementById('countAuditDiff');
    const elMatch = document.getElementById('countAuditMatch');
    const badgePending = document.getElementById('auditPendingBadge');
    const navBadge = document.getElementById('navSpotAuditBadge');

    if (elTotal) elTotal.innerText = total;
    if (elPending) elPending.innerText = pending;
    if (elDiff) elDiff.innerText = diff;
    if (elMatch) elMatch.innerText = match;

    // Бадж на таб "Дневник на ревизиите" в модала
    if (badgePending) {
        if (unreadDiff > 0) {
            badgePending.style.display = 'inline-block';
            badgePending.style.background = '#ef4444';
            badgePending.innerText = unreadDiff;
            badgePending.title = `Има ${unreadDiff} непрегледани разминавания`;
        } else if (unreadMatch > 0) {
            badgePending.style.display = 'inline-block';
            badgePending.style.background = '#16a34a';
            badgePending.innerText = unreadMatch;
            badgePending.title = `Има ${unreadMatch} нови потвърдени точни ревизии`;
        } else if (pending > 0) {
            badgePending.style.display = 'inline-block';
            badgePending.style.background = '#ea580c';
            badgePending.innerText = pending;
            badgePending.title = `Има ${pending} чакащи отговор ревизии`;
        } else {
            badgePending.style.display = 'none';
        }
    }

    // Червено или зелено известие в горната лента (Бутон "🎯 Експресна Ревизия")
    // Показва се при нов получен отчет (червено при разлика, зелено при точен брой). Когато се прочете -> изчезва!
    if (navBadge) {
        if (unreadDiff > 0) {
            navBadge.style.display = 'inline-block';
            navBadge.style.background = '#ef4444';
            navBadge.innerText = unreadDiff;
            navBadge.title = `Има ${unreadDiff} ново непрегледано разминаване от ревизия!`;
            navBadge.style.animation = 'pulse 1.8s infinite';
        } else if (unreadMatch > 0) {
            navBadge.style.display = 'inline-block';
            navBadge.style.background = '#16a34a';
            navBadge.innerText = unreadMatch;
            navBadge.title = `Има ${unreadMatch} ново потвърждение за точна наличност!`;
            navBadge.style.animation = 'none';
        } else {
            navBadge.style.display = 'none';
            navBadge.style.animation = 'none';
        }
    }
}

function filterAuditHistory(filter) {
    currentAuditFilter = filter;
    ['all', 'pending', 'diff', 'match'].forEach(f => {
        const chip = document.getElementById('chip_audit_' + f);
        if (chip) {
            if (f === filter) chip.classList.add('active');
            else chip.classList.remove('active');
        }
    });
    renderSpotAuditHistoryTable();
}

function renderSpotAuditHistoryTable() {
    const wrap = document.getElementById('spotAuditsTableWrap');
    if (!wrap) return;

    let list = rawSpotAudits;
    if (currentAuditFilter === 'pending') list = list.filter(a => a.status === 'PENDING');
    else if (currentAuditFilter === 'diff') list = list.filter(a => a.status === 'DISCREPANCY' || (a.status === 'TRANSIT_CONFIRMED' && parseFloat(a.difference_qty) < 0));
    else if (currentAuditFilter === 'match') list = list.filter(a => a.status === 'MATCH' || (a.status === 'TRANSIT_CONFIRMED' && !(parseFloat(a.difference_qty) < 0)));

    if (list.length === 0) {
        wrap.innerHTML = `<div style="text-align:center; color:#94a3b8; padding:40px; font-weight:700;">Няма намерени записи в дневника.</div>`;
        return;
    }

    let rowsHtml = '';
    list.forEach(a => {
        let createdD = new Date(a.created_at);
        let timeStr = createdD.toLocaleDateString('bg-BG') + ' ' + createdD.getHours().toString().padStart(2, '0') + ':' + createdD.getMinutes().toString().padStart(2, '0');

        let statusHtml = '';
        let diffText = '-';
        let reportedText = '-';
        let workerText = a.worker_name ? `<b>${escapeHtml(a.worker_name)}</b>` : '<span style="color:#94a3b8;">Очаква отговор...</span>';

        if (a.status === 'PENDING') {
            statusHtml = `<span class="audit-status-badge audit-status-pending">⏳ Очаква отговор</span>`;
        } else if (a.status === 'MATCH') {
            statusHtml = `<span class="audit-status-badge audit-status-match">🟢 Точно съвпадение</span>`;
            reportedText = `<b>${a.reported_qty} бр.</b>`;
            diffText = `<span style="color:#16a34a; font-weight:800;">0 бр.</span>`;
        } else if (a.status === 'DISCREPANCY') {
            let diffVal = parseFloat(a.difference_qty) || 0;
            let diffSign = diffVal > 0 ? '+' : '';
            let isUnread = isAuditUnread(a);
            let unreadTag = isUnread ? `<span style="background:#fee2e2; color:#b91c1c; font-size:0.7em; font-weight:900; padding:2px 6px; border-radius:4px; margin-left:5px; border:1px solid #fecaca;">НОВО</span>` : '';
            statusHtml = `<span class="audit-status-badge audit-status-diff">🔴 Разминаване (${diffSign}${diffVal})${unreadTag}</span>`;
            reportedText = `<b style="color:#dc2626;">${a.reported_qty} бр.</b>`;
            diffText = `<b style="color:#dc2626;">${diffSign}${diffVal} бр.</b>`;
        } else if (a.status === 'TRANSIT_CONFIRMED') {
            let diffVal = parseFloat(a.difference_qty) || 0;
            let diffSign = diffVal > 0 ? '+' : '';
            let isUnread = isAuditUnread(a);
            let unreadTag = isUnread ? `<span style="background:#fef3c7; color:#b45309; font-size:0.7em; font-weight:900; padding:2px 6px; border-radius:4px; margin-left:5px; border:1px solid #fde68a;">НОВО</span>` : '';
            statusHtml = `<span class="audit-status-badge" style="background:#f0fdf4; color:#15803d; border:1px solid #86efac;">🟢 Потвърден транзит (Т)${unreadTag}</span>`;
            reportedText = `<b style="color:#15803d;">${a.reported_qty} бр.</b>`;
            diffText = `<span style="color:#b45309; font-weight:800;">${diffVal === 0 ? 'Транзит' : (diffSign + diffVal + ' бр.')}</span>`;
        } else if (a.status === 'CANCELLED') {
            statusHtml = `<span class="audit-status-badge" style="background:#f1f5f9; color:#64748b;">⚪ Анулирана</span>`;
        }

        let actionHtml = '';
        if (a.status === 'PENDING') {
            actionHtml = `<button onclick="cancelSpotAudit(${a.id})" style="background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; padding:3px 8px; font-size:0.8em; color:#dc2626; cursor:pointer; font-weight:700;" title="Анулирай проверката">❌ Отказ</button>`;
        }

        rowsHtml += `
            <tr>
                <td style="font-size:0.85em; color:#64748b; white-space:nowrap;">${timeStr}</td>
                <td>
                    <b style="color:#1e293b;">${escapeHtml(a.target_machine)}</b>
                    ${a.target_worker
                ? `<div style="font-size:0.8em; color:#6b21a8; font-weight:800; margin-top:2px;" title="Насочена лично към този работник">🎯 ${escapeHtml(a.target_worker)}</div>`
                : '<div style="font-size:0.78em; color:#94a3b8; margin-top:2px;">👥 Всеки на машината</div>'}
                </td>
                <td>
                    <div style="font-weight:800; color:#4338ca;">${escapeHtml(a.part_code)}</div>
                    <div style="font-size:0.82em; color:#64748b;">${escapeHtml(a.operation)}</div>
                </td>
                <td style="font-weight:800; color:#7e22ce;">${a.expected_qty} бр.</td>
                <td>${reportedText}</td>
                <td>${diffText}</td>
                <td>${workerText}</td>
                <td>${statusHtml}</td>
                <td style="text-align:right;">${actionHtml}</td>
            </tr>
        `;
    });

    wrap.innerHTML = `
        <table class="spot-audits-table">
            <thead>
                <tr>
                    <th>Дата / Час</th>
                    <th>Работно място</th>
                    <th>Детайл &amp; Оп.</th>
                    <th>Очаквани</th>
                    <th>Преброени</th>
                    <th>Разлика</th>
                    <th>Проверил (Работник)</th>
                    <th>Резултат</th>
                    <th></th>
                </tr>
            </thead>
            <tbody>
                ${rowsHtml}
            </tbody>
        </table>
    `;
}

async function cancelSpotAudit(id) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        if (typeof window.showViewerReadOnlyAlert === 'function') window.showViewerReadOnlyAlert();
        return;
    }
    const res = await Swal.fire({
        title: 'Анулиране на ревизия',
        text: 'Сигурни ли сте, че искате да анулирате тази изпратена проверка?',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        confirmButtonText: 'Да, анулирай',
        cancelButtonText: 'Отказ'
    });
    if (!res.isConfirmed) return;

    try {
        const { error: cancelErr } = await client.from('spot_audits').update({ status: 'CANCELLED' }).eq('id', id);
        if (cancelErr) throw cancelErr;
        loadSpotAuditHistory();
    } catch (err) {
        Swal.fire('Грешка', err.message, 'error');
    }
}

// Звуково известяване за администратора
function playAuditAlertSound(isDiscrepancy) {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') ctx.resume();
        const now = ctx.currentTime;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        if (isDiscrepancy) {
            // Двутонен предупредителен сигнал за разминаване
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(587.33, now); // D5
            osc.frequency.setValueAtTime(440.00, now + 0.18); // A4
            gain.gain.setValueAtTime(0.2, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
            osc.start(now);
            osc.stop(now + 0.5);
        } else {
            // Приятен позитивен сигнал за точна ревизия
            osc.type = 'sine';
            osc.frequency.setValueAtTime(523.25, now); // C5
            osc.frequency.setValueAtTime(659.25, now + 0.12); // E5
            gain.gain.setValueAtTime(0.15, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
            osc.start(now);
            osc.stop(now + 0.35);
        }
    } catch (e) {
        console.warn('Audio play error:', e);
    }
}

// Обработка на отговорена ревизия в реално време
function onSpotAuditAnswerReceived(audit) {
    let isDiscrepancy = (audit.status === 'DISCREPANCY');

    if (isDiscrepancy) {
        playAuditAlertSound(true);
        let diffVal = parseFloat(audit.difference_qty) || 0;
        let diffSign = diffVal > 0 ? '+' : '';

        Swal.fire({
            title: '🔴 Внимание: Получено разминаване!',
            html: `
                <div style="font-size:1.02em; line-height:1.5; color:#1e293b; text-align:left; background:#fff1f2; border:1.5px solid #fecdd3; border-radius:10px; padding:14px; margin-top:8px;">
                    <div>👷 <b>Работник:</b> <span style="color:#b91c1c; font-weight:800; font-size:1.1em;">${escapeHtml(audit.worker_name || 'ОПЕРАТОР')}</span></div>
                    <div>🏭 <b>Работно място:</b> <b>${escapeHtml(audit.target_machine)}</b></div>
                    <div>📦 <b>Детайл:</b> <b>${escapeHtml(audit.part_code)}</b> (${escapeHtml(audit.operation)})</div>
                    <hr style="border:none; border-top:1px dashed #f43f5e; margin:10px 0;">
                    <div style="display:flex; justify-content:space-between; font-size:1.05em;">
                        <span>Очаквани: <b>${audit.expected_qty} бр.</b></span>
                        <span>Преброени: <b style="color:#dc2626; font-size:1.15em;">${audit.reported_qty} бр.</b></span>
                    </div>
                    <div style="margin-top:6px; font-size:1.1em; color:#b91c1c; font-weight:900;">
                        ⚠️ Разлика: ${diffSign}${diffVal} бр.
                    </div>
                </div>
            `,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#7c3aed',
            cancelButtonColor: '#94a3b8',
            confirmButtonText: '📋 Отвори Дневника',
            cancelButtonText: 'Разбрах',
            backdrop: true
        }).then((res) => {
            // Щом админът е видял съобщението и натисне някой от бутоните, отбелязваме като прочетено
            markAllSpotAuditsAsRead();
            if (res.isConfirmed) {
                openSpotAuditModal();
                switchSpotAuditTab('history');
            }
        });
    } else if (audit.status === 'MATCH') {
        playAuditAlertSound(false);
        Swal.fire({
            title: '🟢 Точна ревизия!',
            html: `
                <div style="font-size:1.02em; line-height:1.5; color:#1e293b; text-align:left; background:#f0fdf4; border:1.5px solid #bbf7d0; border-radius:10px; padding:14px; margin-top:8px;">
                    <div>👷 <b>Работник:</b> <span style="color:#15803d; font-weight:800; font-size:1.1em;">${escapeHtml(audit.worker_name || 'ОПЕРАТОР')}</span></div>
                    <div>🏭 <b>Работно място:</b> <b>${escapeHtml(audit.target_machine)}</b></div>
                    <div>📦 <b>Детайл:</b> <b>${escapeHtml(audit.part_code)}</b> (${escapeHtml(audit.operation)})</div>
                    <hr style="border:none; border-top:1px dashed #86efac; margin:10px 0;">
                    <div style="font-size:1.1em; color:#166534; font-weight:800;">
                        ✅ Потвърдени точно: <b>${audit.reported_qty} бр.</b> (Всичко е наред)
                    </div>
                </div>
            `,
            icon: 'success',
            showCancelButton: true,
            confirmButtonColor: '#16a34a',
            cancelButtonColor: '#94a3b8',
            confirmButtonText: '📋 Отвори Дневника',
            cancelButtonText: 'Супер, разбрах',
            backdrop: true
        }).then((res) => {
            markAllSpotAuditsAsRead();
            if (res.isConfirmed) {
                openSpotAuditModal();
                switchSpotAuditTab('history');
            }
        });
    } else if (audit.status === 'TRANSIT_CONFIRMED') {
        Swal.fire({
            title: '🚚 Потвърден транзит!',
            html: `
                <div style="text-align:left; font-size:0.95em; line-height:1.5; background:#eff6ff; border:1px solid #bfdbfe; padding:14px; border-radius:10px;">
                    <div>👷 <b>Работник:</b> <b>${escapeHtml(audit.worker_name || 'Оператор')}</b></div>
                    <div>🏭 <b>Машина:</b> ${escapeHtml(audit.target_machine || audit.machine || '')}</div>
                    <div>📦 <b>Детайл:</b> <b>${escapeHtml(audit.part_code)}</b> (${escapeHtml(audit.operation)})</div>
                    <hr style="border:none; border-top:1px dashed #93c5fd; margin:10px 0;">
                    <div style="font-size:1.05em; color:#1d4ed8; font-weight:800;">
                        🚚 Предадени / транзитни: <b>${escapeHtml(audit.reported_qty)} бр.</b>
                    </div>
                </div>
            `,
            icon: 'info',
            confirmButtonColor: '#2563eb',
            confirmButtonText: 'Разбрах'
        });
    }

    loadSpotAuditHistory();
}

let spotAuditAdminChannel = null;
function initSpotAuditsAdminRealtime() {
    try {
        if (!client) return;

        // Синхронизация между различни отворени табове при прочитане
        window.addEventListener('storage', (e) => {
            if (e.key === 'last_read_spot_audit_time' || e.key === 'read_spot_audit_ids') {
                updateSpotAuditBadges();
                renderSpotAuditHistoryTable();
            }
        });

        spotAuditAdminChannel = client.channel('spot-audits-admin-realtime')
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'spot_audits' }, (payload) => {
                const newRow = payload.new || {};
                if (newRow && (newRow.status === 'MATCH' || newRow.status === 'DISCREPANCY' || newRow.status === 'TRANSIT_CONFIRMED')) {
                    onSpotAuditAnswerReceived(newRow);
                }
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'spot_audits' }, () => {
                loadSpotAuditHistory();
            })
            .subscribe();
    } catch (e) {
        console.warn('Realtime error in admin spot_audits:', e);
    }
}

// ==============================================================================
// МОДУЛ: ДНЕВНИК И КОНТРОЛ НА НАПОМНЯНИЯТА ЗА НЕПОЕТИ ЗАДАЧИ (8:35 Ч.)
// ==============================================================================

let idleRemindersCache = [];
let idleRemindersAdminChannel = null;
let isCentralScanningIdle = false;

function openIdleRemindersModal() {
    const modal = document.getElementById('idleRemindersModal');
    if (!modal) return;
    modal.style.display = 'flex';
    loadIdleRemindersHistory();
}

function closeIdleRemindersModal() {
    const modal = document.getElementById('idleRemindersModal');
    if (!modal) return;
    modal.style.display = 'none';
}

function formatReminderTime(isoStr) {
    if (!isoStr) return '';
    try {
        const d = new Date(isoStr);
        if (isNaN(d.getTime())) return '';
        const hh = d.getHours().toString().padStart(2, '0');
        const mm = d.getMinutes().toString().padStart(2, '0');
        const ss = d.getSeconds().toString().padStart(2, '0');
        return `${hh}:${mm}:${ss} ч.`;
    } catch (e) {
        return '';
    }
}

async function loadIdleRemindersHistory() {
    const wrap = document.getElementById('idleRemindersTableWrap');
    if (!client) return;

    try {
        const nowLocal = new Date();
        const pad2 = n => String(n).padStart(2, '0');
        const todayStr = `${nowLocal.getFullYear()}-${pad2(nowLocal.getMonth() + 1)}-${pad2(nowLocal.getDate())}`;
        const { data, error } = await client
            .from('task_reminders')
            .select('*')
            .eq('reminder_date', todayStr)
            .order('sent_at', { ascending: false });

        if (error) {
            console.warn('Грешка при зареждане на task_reminders:', error);
            if (wrap) wrap.innerHTML = `<div style="text-align:center; padding:30px; color:#ef4444; font-weight:700;">Грешка при зареждане: ${escapeHtml(error.message)}</div>`;
            return;
        }

        idleRemindersCache = data || [];
        updateIdleRemindersStats();
        renderIdleRemindersTable(idleRemindersCache);

    } catch (err) {
        console.error('Грешка в loadIdleRemindersHistory:', err);
    }
}

function updateIdleRemindersStats() {
    const total = idleRemindersCache.length;
    const unread = idleRemindersCache.filter(r => r.status === 'SENT' && !r.read_at).length;
    const read = idleRemindersCache.filter(r => r.read_at && r.status !== 'CLAIMED').length;
    const claimed = idleRemindersCache.filter(r => r.status === 'CLAIMED' || r.claimed_at).length;

    const elTotal = document.getElementById('countIdleTotal');
    const elUnread = document.getElementById('countIdleUnread');
    const elRead = document.getElementById('countIdleRead');
    const elClaimed = document.getElementById('countIdleClaimed');
    const badge = document.getElementById('navIdleRemindersBadge');

    if (elTotal) elTotal.innerText = total;
    if (elUnread) elUnread.innerText = unread;
    if (elRead) elRead.innerText = read;
    if (elClaimed) elClaimed.innerText = claimed;

    if (badge) {
        if (unread > 0) {
            badge.innerText = unread;
            badge.style.display = 'inline-block';
        } else {
            badge.style.display = 'none';
        }
    }
}

function renderIdleRemindersTable(reminders) {
    const wrap = document.getElementById('idleRemindersTableWrap');
    if (!wrap) return;

    if (!reminders || reminders.length === 0) {
        wrap.innerHTML = `
            <div style="text-align: center; padding: 45px 20px; color: #64748b; background: white; border-radius: 12px; border: 1.5px dashed #cbd5e1;">
                <div style="font-size: 2.8em; margin-bottom: 10px;">🎉</div>
                <div style="font-size: 1.15em; font-weight: 800; color: #1e293b;">Няма изпратени напомняния за днес!</div>
                <div style="font-size: 0.9em; margin-top: 6px; color: #64748b;">
                    Всички чекирани работници са поели навреме своите задачи или на машините им няма свободни заготовки.
                </div>
            </div>
        `;
        return;
    }

    let rowsHtml = '';
    reminders.forEach(r => {
        const sentTime = formatReminderTime(r.sent_at || r.created_at);
        const readTime = formatReminderTime(r.read_at);
        const claimedTime = formatReminderTime(r.claimed_at);

        // Статус на прочитането:
        let readCellHtml = '';
        if (r.read_at) {
            readCellHtml = `
                <div style="color: #166534; font-weight: 800; font-size: 0.95em; white-space: nowrap;">🟢 ${readTime}</div>
                <div style="font-size:0.75em; color:#15803d; font-weight:600; white-space: nowrap;">Потвърдено от работника</div>
            `;
        } else {
            readCellHtml = `
                <div style="background: #fee2e2; color: #991b1b; padding: 4px 8px; border-radius: 6px; font-weight: 900; font-size: 0.85em; display: inline-block; border: 1px solid #fca5a5; white-space: nowrap;">🔴 НЕ Е ПРОЧЕТЕНО</div>
                <div style="font-size:0.75em; color:#b91c1c; margin-top:2px; font-weight:600; white-space: nowrap;">(Терминалът е блокиран)</div>
            `;
        }

        // Статус на поемането на задача:
        let claimCellHtml = '';
        if (r.claimed_at || r.status === 'CLAIMED') {
            claimCellHtml = `
                <div style="color: #1d4ed8; font-weight: 900; font-size: 0.98em; white-space: nowrap;">🚀 ${claimedTime || 'Поета'}</div>
                <div style="font-size:0.75em; color:#2563eb; font-weight:700; white-space: nowrap;">Поета задача</div>
            `;
        } else if (r.read_at) {
            claimCellHtml = `
                <div style="color: #d97706; font-weight: 800; font-size: 0.9em; white-space: nowrap;">⏳ Чака поемане...</div>
                <div style="font-size:0.75em; color:#b45309; font-weight:600; white-space: nowrap;">Прочел е, но още не е поел</div>
            `;
        } else {
            claimCellHtml = `<div style="color: #94a3b8; font-weight: 600; font-size: 0.9em; text-align: center;">—</div>`;
        }

        // Статус бейдж:
        let statusBadge = '';
        if (r.status === 'CLAIMED' || r.claimed_at) {
            statusBadge = `<span style="background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; padding: 4px 10px; border-radius: 8px; font-weight: 800; font-size: 0.82em; white-space: nowrap;">✅ Изпълнено</span>`;
        } else if (r.status === 'READ' || r.read_at) {
            statusBadge = `<span style="background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; padding: 4px 10px; border-radius: 8px; font-weight: 800; font-size: 0.82em; white-space: nowrap;">👁️ Прочетено</span>`;
        } else {
            statusBadge = `<span style="background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; padding: 4px 10px; border-radius: 8px; font-weight: 900; font-size: 0.82em; white-space: nowrap;">🔴 Чака потвърждение</span>`;
        }

        // Компактно форматиране на работното място, за да не чупи ширината на таблицата:
        let rawMachine = r.machine || 'Обща';
        let displayMachine = rawMachine;
        if (rawMachine.includes(',') && rawMachine.length > 25) {
            const count = rawMachine.split(',').length;
            displayMachine = `Всички (${count} машини)`;
        }

        rowsHtml += `
            <tr style="border-bottom: 1px solid #f1f5f9; background: white; transition: background 0.15s;">
                <td style="padding: 12px 14px; min-width: 170px;">
                    <div style="font-weight: 800; color: #1e293b; font-size: 1.02em;">👷 ${escapeHtml(r.worker_name)}</div>
                    <div style="font-size: 0.8em; color: #64748b; margin-top: 2px;">${escapeHtml(r.worker_email)}</div>
                </td>
                <td style="padding: 12px 14px; min-width: 160px; max-width: 220px;">
                    <span style="font-weight: 700; color: #4338ca; background: #e0e7ff; padding: 4px 8px; border-radius: 6px; font-size: 0.88em; border: 1px solid #c7d2fe; display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(rawMachine)}">
                        🏭 ${escapeHtml(displayMachine)}
                    </span>
                    <div style="font-size: 0.78em; color: #64748b; margin-top: 4px;">
                        Свободни детайли: <b style="color: #1e293b;">${r.available_blue_tasks || 0} бр.</b>
                    </div>
                </td>
                <td style="padding: 12px 14px; font-weight: 700; color: #334155; font-size: 0.95em; white-space: nowrap; width: 110px;">
                    ⏰ ${sentTime}
                </td>
                <td style="padding: 12px 14px; min-width: 150px;">
                    ${readCellHtml}
                </td>
                <td style="padding: 12px 14px; min-width: 150px;">
                    ${claimCellHtml}
                </td>
                <td style="padding: 12px 14px; text-align: center; width: 120px;">
                    ${statusBadge}
                </td>
            </tr>
        `;
    });

    wrap.innerHTML = `
        <div style="background: white; border-radius: 12px; border: 1px solid #e2e8f0; overflow-x: auto; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
            <table style="width: 100%; min-width: 920px; border-collapse: collapse; text-align: left; font-size: 0.9em;">
                <thead>
                    <tr style="background: #f8fafc; border-bottom: 2px solid #e2e8f0; color: #475569; font-weight: 800; white-space: nowrap;">
                        <th style="padding: 12px 14px;">Служител</th>
                        <th style="padding: 12px 14px;">Работно място</th>
                        <th style="padding: 12px 14px;">Изпратено в</th>
                        <th style="padding: 12px 14px;">Прочетено от служителя</th>
                        <th style="padding: 12px 14px;">Поета задача</th>
                        <th style="padding: 12px 14px; text-align: center;">Статус</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml}
                </tbody>
            </table>
        </div>
    `;
}

function initIdleRemindersAdminRealtime() {
    try {
        if (!client) return;

        idleRemindersAdminChannel = client.channel('idle-reminders-admin-realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'task_reminders' }, () => {
                loadIdleRemindersHistory();
            })
            .subscribe();
    } catch (e) {
        console.warn('Realtime error in task_reminders:', e);
    }
}

/**
 * Централна проверка на всеки 60 секунди от отвореното табло със задачи.
 * Проверява чекираните работници и ако след 08:35 ч. някой няма поета задача
 * и на неговата машина има свободни (неблокирани) сини задачи -> изпраща напомняне.
 */
async function scanAndSendIdleRemindersCentral(isManualTrigger = false) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        if (isManualTrigger && typeof window.showViewerReadOnlyAlert === 'function') window.showViewerReadOnlyAlert();
        return;
    }
    if (isCentralScanningIdle) return;
    if (!client) return;

    const now = new Date();
    const isPast835 = (now.getHours() > 8) || (now.getHours() === 8 && now.getMinutes() >= 35);

    if (!isPast835 && !isManualTrigger) {
        return; // Още не е 08:35 ч.
    }

    isCentralScanningIdle = true;
    try {
        const pad2 = n => String(n).padStart(2, '0');
        const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
        const startOfDayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
        const startOfDay = startOfDayDate.toISOString();
        const startOfDayMs = startOfDayDate.getTime();
        const since36hIso = new Date(now.getTime() - 36 * 60 * 60 * 1000).toISOString();
        const parseCentralUtcMs = (dStr) => {
            if (!dStr) return NaN;
            let s = String(dStr).trim();
            if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)) s = s.replace(/\s+/, 'T');
            if (s.includes('T') && !s.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(s)) {
                s += 'Z';
            }
            return new Date(s).getTime();
        };

        // 1. Взимаме днешните чекирания + свежи наличности (винаги за ВСИЧКИ активни планове, без да презаписваме незапазени UI промени)
        const boardDirtyAtStart = hasUnsavedChanges;
        const [chekiraniyaRes, remindersRes, workerMacRes, personalRes, reportsRes, livePlans, liveInv, liveSklad, liveOtcheti] = await Promise.all([
            client.from('chekiraniya').select('Име, Имейл, Действие, Време').in('Действие', ['Влизане', 'Вход', 'Излизане', 'Авто излизане']).gte('Време', startOfDay).order('Време', { ascending: false }),
            client.from('task_reminders').select('*').eq('reminder_date', todayStr),
            client.from('worker_machines').select('*'),
            client.from('personal').select('Име, Имейл').eq('Статус', 'Активен'),
            fetchAllRows('otcheti', '"ID Детайл", "Операция", "Оператор", "Статус", "Дата", "ID План"', q => q.gte('Дата', since36hIso).order('Дата', { ascending: false })),
            fetchAllRows('plan', '*'),
            fetchAllRows('inventory', '*'),
            fetchAllRows('sklad', '*'),
            fetchAllRows('otcheti', '*', q => q.in('Статус', ['Отчетено', 'Готов продукт']))
        ]);

        if (chekiraniyaRes.error) throw chekiraniyaRes.error;
        if (remindersRes.error) throw remindersRes.error;
        if (workerMacRes.error) throw workerMacRes.error;

        const scannerTasksMap = calculateAllMachineTasks({
            plans: livePlans,
            inv: liveInv,
            sklad: liveSklad,
            reports: liveOtcheti,
            selectedMonth: 'ALL',
            returnMapOnly: true
        });

        if (!boardDirtyAtStart && !hasUnsavedChanges) {
            if (Array.isArray(livePlans) && livePlans.length > 0) rawPlans = livePlans;
            if (Array.isArray(liveInv)) rawInventory = liveInv;
            if (Array.isArray(liveSklad)) rawSklad = liveSklad;
            if (Array.isArray(liveOtcheti)) rawReports = liveOtcheti;
            calculateAllMachineTasks();
        }

        const personalNameByEmail = {};
        ((personalRes && personalRes.data) || []).forEach(p => {
            const em = String(p['Имейл'] || '').trim().toLowerCase();
            const nm = String(p['Име'] || '').trim();
            if (em && nm) personalNameByEmail[em] = nm;
        });

        const chekiraniyaData = chekiraniyaRes.data || [];
        const existingReminders = remindersRes.data || [];
        const workerMachines = workerMacRes.data || [];
        const todayReports = Array.isArray(reportsRes) ? reportsRes : [];

        // Карта на машините за всеки работник:
        const macMap = {};
        workerMachines.forEach(row => {
            if (row.worker_email) macMap[row.worker_email.trim().toLowerCase()] = row.machine;
        });

        // Намираме работниците, чието последно чекиране днес е "Влизане"
        const lastActionByWorker = {};
        chekiraniyaData.forEach(row => {
            const email = (row['Имейл'] || '').trim().toLowerCase();
            if (!email) return;
            if (!lastActionByWorker[email]) {
                lastActionByWorker[email] = row;
            }
        });

        const activeWorkers = [];
        for (let email in lastActionByWorker) {
            const row = lastActionByWorker[email];
            if (row['Действие'] === 'Влизане') {
                activeWorkers.push({
                    email: email,
                    name: (String(row['Име'] || '').trim() || personalNameByEmail[email] || email)
                });
            }
        }

        // За всеки чекиран работник:
        for (let worker of activeWorkers) {
            // Намираме напомнянията за този работник за днес (сортирани по sent_at низходящо):
            const workerReminders = existingReminders.filter(r => r.worker_email.trim().toLowerCase() === worker.email);
            workerReminders.sort((a, b) => (parseCentralUtcMs(b.sent_at) || 0) - (parseCentralUtcMs(a.sent_at) || 0));
            const lastReminder = workerReminders[0] || null;

            // Ако вече има активно непрочетено напомняне (SENT без read_at) -> не пускаме дублирано!
            if (lastReminder && lastReminder.status === 'SENT' && !lastReminder.read_at) {
                continue;
            }

            // Кулдаун: минимум 10 мин. както от sent_at, така и от read_at ("РАЗБРАХ")!
            if (lastReminder && lastReminder.sent_at) {
                const sentMs = parseCentralUtcMs(lastReminder.sent_at);
                if (!isNaN(sentMs) && (now.getTime() - sentMs) < 10 * 60 * 1000) continue;
            }
            if (lastReminder && lastReminder.read_at) {
                const readMs = parseCentralUtcMs(lastReminder.read_at);
                if (!isNaN(readMs) && (now.getTime() - readMs) < 10 * 60 * 1000) continue;
            }

            // Б. Има ли текущо активна (започната и незавършена) задача в момента (вкл. пренесена от вчера)?
            const wNameLower = worker.name.toLowerCase();
            const workerReports = todayReports
                .filter(rep => {
                    const opName = String(rep['Оператор'] || '').trim().toLowerCase();
                    return opName === wNameLower || opName === worker.email;
                })
                .sort((a, b) => (parseCentralUtcMs(b['Дата']) || 0) - (parseCentralUtcMs(a['Дата']) || 0));

            let hasActiveTaskNow = false;
            const latestPairStatus = {};
            let lastFinished = null;
            workerReports.forEach(rep => {
                const st = String(rep['Статус'] || '').trim();
                const rawPid = String(rep['ID План'] || '').trim().toUpperCase();
                const pCat = rawPid.startsWith('PROBA_') ? 'PROBA' : (rawPid === 'БУФЕРИ' ? 'BUF' : 'PLAN');
                const pairKey = `${pCat}___${String(rep['ID Детайл'] || '').trim().toLowerCase()}___${String(rep['Операция'] || '').trim().toLowerCase()}`;
                if (!(pairKey in latestPairStatus)) {
                    latestPairStatus[pairKey] = st;
                    if (st === 'Започната') hasActiveTaskNow = true;
                }
                const repMs = parseCentralUtcMs(rep['Дата']);
                if (!lastFinished && !isNaN(repMs) && repMs >= startOfDayMs && ['Отчетено', 'Брак', 'Прекъсната', 'Авто-приключена', 'Авто приключена'].includes(st)) {
                    lastFinished = rep;
                }
            });
            if (hasActiveTaskNow) continue;

            let shouldRemindCentral = false;
            let centralReason = '';
            let isMorningCentral = false;

            if (lastFinished && lastFinished['Дата']) {
                const finishedMs = parseCentralUtcMs(lastFinished['Дата']);
                const finishedDiff = !isNaN(finishedMs) ? (now.getTime() - finishedMs) : 0;
                if (finishedDiff >= 10 * 60 * 1000) {
                    shouldRemindCentral = true;
                    const mins = Math.floor(finishedDiff / 60000);
                    centralReason = `Централно: престой ${mins} мин. без задача след приключване`;
                }
            } else {
                if (isPast835 || isManualTrigger) {
                    shouldRemindCentral = true;
                    centralReason = `Централно: непоета задача сутрин след 08:35 ч.`;
                    isMorningCentral = true;
                }
            }

            if (!shouldRemindCentral) continue;

            // В. Кои машини са избрани в терминала на служителя?
            const assignedMachine = macMap[worker.email] || null;
            if (!assignedMachine || assignedMachine === 'Обща') {
                continue;
            }

            // Г. Проверка на задачите за избраните в терминала машини в scannerTasksMap (актуални за всички активни планове)
            let machineTasks = [];
            if (assignedMachine === 'ВСИЧКИ') {
                Object.keys(scannerTasksMap).forEach(mKey => {
                    machineTasks = machineTasks.concat(scannerTasksMap[mKey] || []);
                });
            } else {
                const selectedMachines = assignedMachine.split(',').map(s => s.trim()).filter(Boolean);
                selectedMachines.forEach(mName => {
                    const canonM = resolveMachineCanonicalName(mName);
                    if (scannerTasksMap[canonM]) {
                        machineTasks = machineTasks.concat(scannerTasksMap[canonM]);
                    }
                });
            }
            // Филтрираме регулярните сини задачи
            const blueTasks = machineTasks.filter(t => !t.is_green_card && !t.is_proba);
            if (blueTasks.length === 0) continue;

            // Ключово условие: има ли поне една готова (неблокирана) задача?
            const readyTasks = blueTasks.filter(t => t.status === 'ready');
            if (readyTasks.length === 0) {
                // Всички сини задачи са блокирани! Не пращаме известие.
                continue;
            }

            // Д. Свежа проверка срещу дублиране с таблета на оператора преди изпращане
            const { data: freshRecent } = await client
                .from('task_reminders')
                .select('id, sent_at, status, read_at')
                .eq('reminder_date', todayStr)
                .eq('worker_email', worker.email)
                .order('sent_at', { ascending: false })
                .limit(1);
            const freshLast = freshRecent && freshRecent[0] ? freshRecent[0] : null;
            if (freshLast && !isManualTrigger) {
                if (freshLast.status === 'SENT' && !freshLast.read_at) continue;
                const freshSentMs = freshLast.sent_at ? parseCentralUtcMs(freshLast.sent_at) : NaN;
                if (!isNaN(freshSentMs) && (now.getTime() - freshSentMs) < 10 * 60 * 1000) continue;
            }

            // Изпращаме напомняне!
            const insertPayload = {
                reminder_date: todayStr,
                worker_name: worker.name,
                worker_email: worker.email,
                machine: assignedMachine,
                status: 'SENT',
                sent_at: now.toISOString(),
                available_blue_tasks: readyTasks.length,
                notes: centralReason
            };

            let createdReminder = null;
            const { data: created, error: insErr } = await client
                .from('task_reminders')
                .insert([insertPayload])
                .select()
                .single();

            if (!insErr && created) {
                // Защита при едновременно вмъкване в същата секунда (побеждава най-малкото id)
                const recentWindowIso = new Date(now.getTime() - 60 * 1000).toISOString();
                const { data: dupRows } = await client
                    .from('task_reminders')
                    .select('id')
                    .eq('reminder_date', todayStr)
                    .eq('worker_email', worker.email)
                    .gte('sent_at', recentWindowIso)
                    .order('id', { ascending: true })
                    .limit(2);
                if (dupRows && dupRows.length > 1 && String(dupRows[0].id) !== String(created.id)) {
                    await client.from('task_reminders').delete().eq('id', created.id);
                    continue;
                }
                createdReminder = created;
            } else if (insErr) {
                console.warn('workplace-tasks insert notice:', insErr.message);
                const { data: latestExisting } = await client
                    .from('task_reminders')
                    .select('id, sent_at, status, read_at')
                    .eq('reminder_date', todayStr)
                    .eq('worker_email', worker.email)
                    .order('sent_at', { ascending: false })
                    .limit(1);
                if (latestExisting && latestExisting[0] && latestExisting[0].id) {
                    const ex = latestExisting[0];
                    const exSentMs = ex.sent_at ? parseCentralUtcMs(ex.sent_at) : NaN;
                    if (!isManualTrigger && !isNaN(exSentMs) && (now.getTime() - exSentMs) < 10 * 60 * 1000) {
                        continue;
                    }
                    const { data: updated, error: updRemErr } = await client
                        .from('task_reminders')
                        .update({
                            status: 'SENT',
                            sent_at: now.toISOString(),
                            read_at: null,
                            claimed_at: null,
                            available_blue_tasks: readyTasks.length,
                            notes: centralReason
                        })
                        .eq('id', ex.id)
                        .select()
                        .single();
                    if (updRemErr) {
                        console.warn('workplace-tasks reminder update error:', updRemErr.message);
                    } else {
                        createdReminder = updated;
                    }
                }
            }

            if (createdReminder) {
                // Изпращаме Push към телефона му
                sendIdlePushFromAdmin({
                    workerName: worker.name,
                    workerEmail: worker.email,
                    machine: assignedMachine,
                    availableCount: readyTasks.length,
                    isMorning: isMorningCentral
                });

                // Сигнал към телефона на ръководителя
                if (typeof window.sendAmciPushNotification === 'function' && isMorningCentral) {
                    window.sendAmciPushNotification(
                        `🔔 Напомняне (8:35): Непоета задача`,
                        `Работник: ${worker.name}\nМашина: ${assignedMachine}\nСвободни заготовки: ${readyTasks.length} бр.`
                    );
                }

                console.log(`[НАПОМНЯНЕ] Изпратено подсещане за непоета задача до ${worker.name} (${assignedMachine})`);
            }
        }

        loadIdleRemindersHistory();

        if (isManualTrigger) {
            Swal.fire({
                icon: 'info',
                title: 'Проверката приключи',
                text: 'Дневникът на напомнянията е актуализиран!',
                timer: 2000,
                showConfirmButton: false
            });
        }

    } catch (err) {
        console.error('Грешка в scanAndSendIdleRemindersCentral:', err);
    } finally {
        isCentralScanningIdle = false;
    }
}

/**
 * Push известие през OneSignal от таблото за непоета задача
 */
async function sendIdlePushFromAdmin({ workerName, workerEmail, machine, availableCount, isMorning = false }) {
    if (!workerEmail) return false;
    const cleanEmail = workerEmail.trim().toLowerCase();
    const terminalUrl = window.location.origin + window.location.pathname.replace(/[^/]*$/, '') + 'terminal.html';

    try {
        const { data, error } = await client.functions.invoke('send-push', {
            body: {
                type: 'idle_reminder',
                workerName,
                workerEmail: cleanEmail,
                machine,
                availableCount,
                isMorning,
                terminalUrl
            }
        });
        return Boolean(!error && data?.ok);
    } catch (e) {
        console.warn('OneSignal push error from admin:', e);
        return false;
    }
}

// Показване на зачислените уреди (шублери, винтоверти) за машина
window.showMachineAssignedToolsModal = function (machineName) {
    let meta = machineMetaMap[normalize(machineName)] || { tools: [] };
    let tools = meta.tools || [];
    let roomInfo = meta.room_number ? ` (Стая ${meta.room_number})` : '';
    if (tools.length === 0) {
        Swal.fire({
            title: `🧰 Оборудване: ${escapeHtml(machineName)}${roomInfo}`,
            html: `Към това работно място / стая все още няма зачислени уреди в регистъра.<br><small style="color:#64748b; margin-top:6px; display:block;">Могат да се зачислят от Административния панел в таб „🏢 Опис по стаи & Инвентаризация“.</small>`,
            icon: 'info',
            confirmButtonColor: '#0284c7'
        });
        return;
    }

    let rows = tools.map(t => {
        let calStatusHtml = '<span style="color:#64748b; font-size:0.85em;">Без срок</span>';
        if (t.calibration_due) {
            let today = new Date(); today.setHours(0, 0, 0, 0);
            let due = new Date(t.calibration_due); due.setHours(0, 0, 0, 0);
            let diffDays = Math.ceil((due - today) / (1000 * 60 * 60 * 24));
            if (diffDays < 0) {
                calStatusHtml = `<span style="color:#dc2626; font-weight:800; background:#fef2f2; border:1px solid #fecaca; padding:2px 6px; border-radius:4px; font-size:0.82em;">🚨 ИЗТЕКЛА (${t.calibration_due})</span>`;
            } else if (diffDays <= 30) {
                calStatusHtml = `<span style="color:#d97706; font-weight:700; background:#fffbeb; border:1px solid #fde68a; padding:2px 6px; border-radius:4px; font-size:0.82em;">⚠️ До ${t.calibration_due} (${diffDays} дни)</span>`;
            } else {
                calStatusHtml = `<span style="color:#15803d; font-weight:700; background:#f0fdf4; border:1px solid #bbf7d0; padding:2px 6px; border-radius:4px; font-size:0.82em;">🟢 До ${t.calibration_due}</span>`;
            }
        }
        if (t.calibration_date) {
            calStatusHtml += `<div style="font-size:0.75em; color:#64748b; margin-top:3px;">Последна проверка: <b>${t.calibration_date}</b></div>`;
        }

        return `
            <tr style="border-bottom: 1px solid #e2e8f0;">
                <td style="padding: 8px 10px; font-weight:800; color:#2563eb;">${escapeHtml(t.tool_code)}</td>
                <td style="padding: 8px 10px;">
                    <div style="font-weight:700; color:#1e293b;">${escapeHtml(t.tool_name)}</div>
                    <div style="font-size:0.8em; color:#64748b;">${escapeHtml(t.category)}</div>
                </td>
                <td style="padding: 8px 10px;">${calStatusHtml}</td>
            </tr>
        `;
    }).join('');

    Swal.fire({
        title: `🧰 Зачислени уреди: ${escapeHtml(machineName)}`,
        html: `
            <div style="max-height: 350px; overflow-y: auto; text-align:left;">
                <table style="width:100%; border-collapse:collapse; font-size:0.88em;">
                    <thead>
                        <tr style="background:#f1f5f9; color:#475569; border-bottom:2px solid #cbd5e1;">
                            <th style="padding:8px 10px;">Инв. №</th>
                            <th style="padding:8px 10px;">Уред / Описание</th>
                            <th style="padding:8px 10px;">Калибрация</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `,
        confirmButtonText: 'Затвори',
        confirmButtonColor: '#0284c7'
    });
};

// Изскачащо предупреждение за чакащи заявки за пластини
window.showMachineToolingReqAlert = function (machineName) {
    let meta = machineMetaMap[normalize(machineName)] || {};
    let reqs = meta.pendingReqItems || [];
    let itemsHtml = reqs.map(r => `
        <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:10px; margin-bottom:8px; text-align:left;">
            <div style="font-weight:800; color:#b45309;">👉 ${escapeHtml(r.tool_item)}</div>
            <div style="font-size:0.85em; color:#475569;">Заявил: <b>${escapeHtml(r.operator_name || 'Оператор')}</b> | Спешност: <b style="color:#dc2626;">${escapeHtml(r.urgency || 'Спешна')}</b></div>
            ${r.notes ? `<div style="font-size:0.8em; color:#64748b; margin-top:4px;">Бележка: ${escapeHtml(r.notes)}</div>` : ''}
        </div>
    `).join('');

    Swal.fire({
        title: `⚠️ Чакащи заявки за пластини: ${escapeHtml(machineName)}`,
        html: `
            <div style="font-size:0.9em; margin-bottom:12px; color:#475569; text-align:left;">
                На тази машина има активен сигнал за свършваща или повредена екипировка:
            </div>
            ${itemsHtml}
        `,
        icon: 'warning',
        confirmButtonText: 'Разбрах',
        confirmButtonColor: '#ea580c'
    });
};



