let globalNomData = [];

function setTaskFilter(filterType) { currentTaskFilter = filterType; document.querySelectorAll('.t-filter-btn').forEach(btn => btn.classList.remove('active')); document.getElementById('filter_' + filterType).classList.add('active'); renderTasks(globalTasks); }

function normalizeStr(str) {
    if (!str) return '';
    return String(str).replace(/[\u00A0\s]+/g, ' ').trim().toLowerCase();
}

function isBufferOpMatch(targetOpStr, route) {
    if (!targetOpStr || !route) return false;
    let t = normalizeStr(targetOpStr);
    let rName = normalizeStr(route['Име на операция']);
    if (t === rName) return true;
    
    // Finished goods buffer indicators apply to the whole route, not a single operation
    if (['готов продукт', 'склад готови детайли', 'готов детайл', 'склад'].includes(t)) {
        return false;
    }
    
    // Clean "оп. 20 - ", "оп. 20 ", "оп 20 ", "20 - ", "20. ", etc.
    let cleanT = t.replace(/^(?:оп\.?\s*)?\d+[\s\.\-_:]*/i, '').trim();
    let cleanR = rName.replace(/^(?:оп\.?\s*)?\d+[\s\.\-_:]*/i, '').trim();
    if (cleanT && cleanR && (cleanT === cleanR || cleanT.includes(cleanR) || cleanR.includes(cleanT))) {
        return true;
    }
    
    // Match by operation number if present in targetOpStr (e.g. "Оп. 20" or "20" vs route['№ Операция'])
    let tNumMatch = targetOpStr.match(/(?:оп\.?\s*|^)(\d+)\b/i);
    let rNum = String(route['№ Операция'] || '').trim();
    if (tNumMatch && rNum && tNumMatch[1] === rNum) {
        return true;
    }
    return false;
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

async function fetchAllRows(table, select = '*', extraFilter = null, orderBy = null, maxRows = Infinity) {
    let result = [];
    let start = 0;
    while (true) {
        let query = client.from(table).select(select).range(start, start + 999);
        if (extraFilter) {
            query = extraFilter(query);
        }
        if (orderBy) {
            query = query.order(orderBy.col, { ascending: orderBy.asc });
        }
        const { data, error } = await query;
        if (error) throw error;
        if (data) result.push(...data);
        if (!data || data.length < 1000 || result.length >= maxRows) break;
        start += 1000;
    }
    if (result.length > maxRows) result = result.slice(0, maxRows);
    return { data: result };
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
        let p = String(b['ID Родител']).trim().toLowerCase();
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

    // Изваждаме опакованите (неизпратени) бройки на изключените планове (напр. '📦 Опакован'),
    // за да останат само свободните бройки в invGpMap
    let activePlanIdSet = new Set(activePlans.map(p => String(p.id).trim()));
    const monMonthYearToPlanIds = {};
    (plansData || []).forEach(p => {
        if (p['Месец'] && p['Година']) {
            const key = `${p['Месец']} ${p['Година']}`.trim().toLowerCase();
            if (!monMonthYearToPlanIds[key]) monMonthYearToPlanIds[key] = [];
            monMonthYearToPlanIds[key].push(String(p.id).trim());
        }
    });
    (reportsData || []).forEach(r => {
        if (String(r['Статус'] || '').trim() !== 'Отчетено') return;
        let op = String(r['Операция'] || '').trim().toLowerCase();
        if (!op.startsWith('опаковане')) return;
        let rawPId = String(r['ID План'] || '').trim();
        let pParts = rawPId ? rawPId.split(',').map(s => s.trim()).filter(Boolean) : [];
        if (rawPId && monMonthYearToPlanIds[rawPId.toLowerCase()]) {
            pParts = monMonthYearToPlanIds[rawPId.toLowerCase()];
        }
        let belongsToActive = pParts.some(pid => activePlanIdSet.has(pid));
        if (!rawPId || !belongsToActive) {
            let code = String(r['ID Детайл'] || '').trim().toLowerCase();
            let qty = parseFloat(r['Количество']) || 0;
            if (code && qty > 0 && invGpMap[code] !== undefined) {
                invGpMap[code] = Math.max(0, invGpMap[code] - qty);
            }
        }
    });

    let activeNodes = [];
    activePlans.forEach(p => {
        let originalPlanCode = String(p['Вътрешно име']).trim();
        let actualBomName = originalPlanCode;
        let displayName = originalPlanCode;
        let targetQty = parseFloat(p['Целево количество']) || 0;

        const origPlanLower = originalPlanCode.toLowerCase();
        let translated = (nomData || []).find(n => String(n['Вътрешно име'] || '').trim().toLowerCase() === origPlanLower);
        if (translated && translated['ID Детайл']) {
            actualBomName = String(translated['ID Детайл']).trim();
            if (originalPlanCode.toUpperCase() === actualBomName.toUpperCase()) {
                displayName = actualBomName;
            } else {
                displayName = `${originalPlanCode} - ${actualBomName}`;
            }
        }

        function traverseAndAdd(parentName, currentCode, requiredQty, isRootLevel, visited = new Set()) {
            let currentCodeLower = currentCode.toLowerCase();
            if (visited.has(currentCodeLower)) return;
            const nextVisited = new Set(visited);
            nextVisited.add(currentCodeLower);
            let nomEntry = nomMap[currentCodeLower] || {};
            let children = bomChildrenMap[currentCodeLower] || [];

            let isRawMaterial = (children.length === 0) && (!routesByDetail[currentCodeLower]);
            if (isRawMaterial && !isRootLevel) return;

            activeNodes.push({
                plan_id: p.id,
                plan_month: (p['Месец'] && p['Година']) ? `${p['Месец']} ${p['Година']}`.trim() : (p['Вътрешно име'] ? String(p['Вътрешно име']).trim() : `ПЛАН ${p.id}`),
                code: currentCode,
                display_name: isRootLevel ? displayName : currentCode,
                plan_qty: requiredQty,
                parent_code: parentName,
                ready_qty: skladMap[currentCodeLower] || 0
            });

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
        let pMonthStr = row.plan_month;
        let codeStr = row.code ? String(row.code).trim().toLowerCase() : '';
        let mergedId = pMonthStr + '___' + codeStr;

        if (!mergedNodes[mergedId]) {
            mergedNodes[mergedId] = {
                id: mergedId,
                planId: row.plan_id,
                planMonth: pMonthStr,
                code: codeStr,
                planQty: 0,
                warehouseQty: row.ready_qty || 0,
                operations: []
            };
        }
        mergedNodes[mergedId].planQty += (parseFloat(row.plan_qty) || 0);

        if (row.parent_code) {
            let parentCodeStr = String(row.parent_code).trim().toLowerCase();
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
        let doneQtyByOpNum = {};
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

                let rOpNum = parseInt(route['№ Операция']) || 0;
                if (rOpNum > 0) doneQtyByOpNum[rOpNum] = doneQty;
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

        const getChildConsumedQty = (childCode, parentCode) => {
            let pNameLower = parentCode.toLowerCase();
            let cNameLower = childCode.toLowerCase();
            let bomLines = (bomData || []).filter(b => {
                let pKey = b['ID Родител'] || b['ID Детайл'];
                return String(b['ID Компонент']).trim().toLowerCase() === cNameLower && String(pKey || '').trim().toLowerCase() === pNameLower;
            });
            if (bomLines.length === 0) {
                return Math.min(n.planQty || 0, finalDoneQtyForChildren);
            }
            let totalConsumed = 0;
            bomLines.forEach(bl => {
                let mult = parseFloat(bl['Количество']) || 1;
                let opNum = bl['Влага се на Оп. №'] ? (parseFloat(bl['Влага се на Оп. №']) || 0) : 0;
                let parentDoneForThisLine = (opNum > 0 && doneQtyByOpNum[opNum] !== undefined)
                    ? doneQtyByOpNum[opNum]
                    : finalDoneQtyForChildren;
                totalConsumed += Math.min(n.planQty || 0, parentDoneForThisLine) * mult;
            });
            return totalConsumed;
        };

        (childrenMap[n.id] || []).forEach(childId => {
            let childNode = mergedNodes[childId];
            if (childNode) {
                childNode.consumedByParents += getChildConsumedQty(childNode.code, n.code);
            }
        });
    });

    let progressMap = {};
    Object.values(mergedNodes).forEach(n => {
        let pMonthNorm = normalizeStr(n.planMonth);
        let cNorm = normalizeStr(n.code);
        n.operations.forEach(op => {
            let opNorm = normalizeStr(op.name);
            let fullKey = pMonthNorm + '___' + cNorm + '___' + opNorm;
            let shortKey = cNorm + '___' + opNorm;
            let info = {
                target: n.planQty,
                completed: op.completed,
                deficit: op.deficit
            };
            progressMap[fullKey] = info;
            if (!progressMap[shortKey] || info.target > progressMap[shortKey].target) {
                progressMap[shortKey] = info;
            }
        });
    });

    return progressMap;
}

async function changeMachine(isInitial = false) {
    Swal.fire({ title: 'Зареждане...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const { data, error } = await fetchAllRows('marshruti', 'Машина'); if (error) throw error;
        let uniqueMachines = []; if (data) data.forEach(r => { let m = r['Машина']; if (m && m.trim() !== "" && !uniqueMachines.includes(m.trim())) uniqueMachines.push(m.trim()); });
        uniqueMachines.sort(); 
        let checkboxHtml = '<div style="text-align:left; margin-top:15px; max-height: 300px; overflow-y: auto;"><div style="display: flex; gap: 10px; margin-bottom: 15px;"><button type="button" onclick="document.querySelectorAll(\'.machine-cb\').forEach(cb => cb.checked = true)" style="flex:1; padding:10px; background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; border-radius:6px; font-weight:bold;">☑️ Всички</button><button type="button" onclick="document.querySelectorAll(\'.machine-cb\').forEach(cb => cb.checked = false)" style="flex:1; padding:10px; background:#fee2e2; color:#b91c1c; border:1px solid #fecaca; border-radius:6px; font-weight:bold;">☐ Изчисти</button></div>';
        let currentSelections = currentMachine ? currentMachine.split(',') : [];
        uniqueMachines.forEach(m => { let isChecked = currentSelections.includes(m) ? 'checked' : ''; let safeM = escapeHtml(m); checkboxHtml += `<label style="display:flex; align-items:center; margin-bottom:10px; padding:12px; background:#f8fafc; border-radius:6px; border:1px solid #cbd5e1;"><input type="checkbox" class="machine-cb" value="${safeM}" ${isChecked} style="transform: scale(1.5); margin-right:15px;"><span style="font-weight:700;">${safeM}</span></label>`; });
        checkboxHtml += '</div>';
        Swal.close();
        const { isConfirmed, value } = await Swal.fire({ title: 'Работно място', html: checkboxHtml, showCancelButton: !isInitial, allowOutsideClick: !isInitial, confirmButtonText: 'Потвърди', confirmButtonColor: '#2563eb', preConfirm: () => { let selected = []; document.querySelectorAll('.machine-cb:checked').forEach(cb => selected.push(cb.value)); return selected; } });
        if (isConfirmed) {
            let finalSelection = Array.isArray(value) ? value : [];
            if (finalSelection.length === 0) {
                document.querySelectorAll('.machine-cb:checked').forEach(cb => finalSelection.push(cb.value));
            }
            const nextMachine = finalSelection.join(',');
            if (nextMachine !== currentMachine && typeof resetUnblockTrackerForScope === 'function') {
                resetUnblockTrackerForScope(nextMachine);
            }
            currentMachine = nextMachine; localStorage.setItem('mes_machine', currentMachine);
            document.getElementById('uiMachineName').innerText = (finalSelection.length > 0) ? finalSelection.join(', ') : "ВСИЧКИ";
            if (typeof syncWorkerMachineToDb === 'function') syncWorkerMachineToDb();
            loadTasks();
            return true;
        }
        return false;
    } catch (err) { Swal.fire('Грешка', err.message, 'error'); return false; }
}

async function loadTasks(isSilent = false, forceRefresh = false) {
  if (isSilent && !forceRefresh && window._isTerminalTasksLoading) return;
  if (isSilent && !forceRefresh && typeof hasActiveTerminalWork === 'function' && hasActiveTerminalWork()) return;
  window._loadTasksSeq = (window._loadTasksSeq || 0) + 1;
  const myLoadSeq = window._loadTasksSeq;
  const loadStartedAt = Date.now();
  window._lastTasksLoadIso = new Date(loadStartedAt).toISOString();
  window._activeLoadTasksToken = myLoadSeq;
  window._isTerminalTasksLoading = true;
  try {
  let checkInPromise = null;
  if (isSilent && isUserCheckedIn) {
      checkInPromise = fetchUserCheckInStatus();
  } else {
      const checkRes = await fetchUserCheckInStatus();
      if (checkRes === null) {
          window._needsCheckInSync = true;
          if (!isUserCheckedIn) {
              document.getElementById('mainAppContent').style.display = 'none';
              document.getElementById('bigLoginScreen').style.display = 'flex';
              return;
          }
          // Запазваме текущия статус при временна мрежова грешка
      } else {
          window._needsCheckInSync = false;
          isUserCheckedIn = Boolean(checkRes);
      }
      if (!isUserCheckedIn) {
          document.getElementById('mainAppContent').style.display = 'none';
          document.getElementById('bigLoginScreen').style.display = 'flex';
          return;
      }
  }

  document.getElementById('bigLoginScreen').style.display = 'none';
  document.getElementById('mainAppContent').style.display = 'block';

  var container = document.getElementById('tasksContainer');
  if (!isSilent) container.innerHTML = '<div id="loadingMsg" style="text-align:center; padding: 40px; font-weight:bold; color:#64748b; font-size: 1.2em;">Търсене на задачи... 🔄</div>';
  
  try {
      const [plansRes, bomRes, routesRes, reportsRes, skladRes, nomRes, bufferRes, invRes, prioRes, activeProbiRes, pendingMatReqRes, silentCheckIn] = await Promise.all([
          fetchAllRows('plan', '*', q => q.in('Статус', ['Активен', 'Завършен', '📦 Опакован'])), fetchAllRows('bom'),
          fetchAllRows('marshruti'), fetchAllRows('otcheti', '*', null, { col: 'Дата', asc: false }), 
          fetchAllRows('sklad'), fetchAllRows('Номенклатура'),
          fetchAllRows('sklad_bufferi'),
          fetchAllRows('inventory'),
          fetchAllRows('task_priorities', '*').catch(() => ({ data: [] })),
          client.from('probi').select('*').eq('status', 'В производство').then(r => r).catch(err => ({ data: [], error: err })),
          client.from('material_requests').select('*').eq('status', 'Чакаща').order('created_at', { ascending: false }).then(r => r).catch(() => ({ data: [] })),
          checkInPromise || Promise.resolve(true)
      ]);

      if (myLoadSeq !== (window._loadTasksSeq || 0)) {
          return;
      }
      if (isSilent && !forceRefresh && ((window._lastTaskClaimAt && window._lastTaskClaimAt >= loadStartedAt) || (typeof hasActiveTerminalWork === 'function' && hasActiveTerminalWork()))) {
          return;
      }

      if (silentCheckIn === false) {
          isUserCheckedIn = false;
          document.getElementById('mainAppContent').style.display = 'none';
          document.getElementById('bigLoginScreen').style.display = 'flex';
          return;
      }

      if (plansRes.error) throw plansRes.error; if (bomRes.error) throw bomRes.error;
      if (routesRes.error) throw routesRes.error; if (reportsRes.error) throw reportsRes.error;
      if (invRes.error) throw invRes.error;
      if (skladRes.error) throw skladRes.error; if (nomRes.error) throw nomRes.error; if (bufferRes.error) throw bufferRes.error;

      globalNomData = nomRes.data || [];
      let namesMap = {}; if (nomRes.data) nomRes.data.forEach(n => { let code = normalizeStr(n['ID Детайл']); namesMap[code] = n['Вътрешно име'] || ''; });
      
      let bufferMap = {};
      let bufferScrapMap = {};
      let bufferOpMap = {};
      
      if (nomRes.data) {
          // The old hardcoded 20% logic is removed
      }

      if (bufferRes && bufferRes.data) {
          bufferRes.data.forEach(b => {
              let bKey = normalizeStr(b['ID Детайл']);
              let bufVal = parseFloat(b['Буфер']) || 0;
              let scrapVal = parseFloat(b['% Брак']) || 0;
              let opVal = String(b['Операция'] || '').trim();
              
              if (bufVal > 0) bufferMap[bKey] = bufVal;
              if (scrapVal > 0) bufferScrapMap[bKey] = scrapVal;
              if (opVal) bufferOpMap[bKey] = opVal;
          });
      }

      const activePlanPeriodKeys = new Set();
      (plansRes.data || []).forEach(p => {
          const pSt = String(p['Статус'] || '').trim();
          if (pSt.includes('Изпратен') || pSt.includes('Опакован')) return;
          if (p['Година'] && p['Месец']) {
              activePlanPeriodKeys.add(`${parseInt(p['Година'], 10)}___${normalizeStr(p['Месец'])}`);
          }
      });
      const activePriorities = (prioRes && prioRes.data ? prioRes.data : [])
          .filter(p => {
              const pm = normalizeStr(p.plan_month || '');
              if (!pm || pm === 'all') return true;
              const py = parseInt(p.plan_year, 10) || 0;
              return activePlanPeriodKeys.size === 0 || activePlanPeriodKeys.has(`${py}___${pm}`);
          })
          .sort((a, b) => {
              const aExact = normalizeStr(a.plan_month || '') !== 'all' ? 1 : 0;
              const bExact = normalizeStr(b.plan_month || '') !== 'all' ? 1 : 0;
              if (bExact !== aExact) return bExact - aExact;
              const da = new Date(a.updated_at || a.created_at || 0).getTime();
              const db = new Date(b.updated_at || b.created_at || 0).getTime();
              return db - da || ((b.id || 0) - (a.id || 0));
          });

      let taskPrioritiesMap = {};
      activePriorities.forEach(p => {
          let m = normalizeStr(p.machine);
          let d = normalizeStr(p.detail_id);
          let op = parseInt(p.op_num);
          let key = m + '_' + d + '_' + op;
          if (taskPrioritiesMap[key] === undefined) {
              taskPrioritiesMap[key] = parseInt(p.priority_order) || 100;
          }
      });

      globalBomData = bomRes.data || []; 
      
      globalRoutesByDetail = {};
      routesRes.data.forEach(r => { let code = normalizeStr(r['Код на детайла']); if(!globalRoutesByDetail[code]) globalRoutesByDetail[code] = []; globalRoutesByDetail[code].push(r); });
      Object.keys(globalRoutesByDetail).forEach(code => globalRoutesByDetail[code].sort((a, b) => parseInt(a['№ Операция']) - parseInt(b['№ Операция'])));

      let takenPlanOps = {};
      let takenBufferOps = {};
      let takenProbaOps = {};
      let activeDangling = [];
      const curOpTrimmed = String(currentOperator || '').trim();
      reportsRes.data.forEach(r => {
          let code = normalizeStr(r['ID Детайл']);
          let op = normalizeStr(r['Операция']);
          let rowPlanId = (r['ID План'] !== null && r['ID План'] !== undefined) ? String(r['ID План']).trim() : '';
          let isProbaRow = rowPlanId.startsWith('PROBA_');
          let isBufferRow = !isProbaRow && (!rowPlanId || rowPlanId.toLowerCase() === 'null' || rowPlanId === 'БУФЕРИ');
          let key = code + '_' + op;
          let mapRef = isProbaRow ? takenProbaOps : (isBufferRow ? takenBufferOps : takenPlanOps);
          let mapKey = isProbaRow ? (rowPlanId + '___' + key) : key;
          
          if (r['Статус'] === 'Брак' || r['Статус'] === 'Отчетено' || r['Статус'] === 'Прекъсната' || r['Статус'] === 'Авто-приключена' || r['Статус'] === 'Авто приключена') {
              if (String(r['Оператор'] || '').trim() === curOpTrimmed && mapRef[mapKey] === undefined) mapRef[mapKey] = { isTaken: false };
          }
          else if (r['Статус'] === 'Започната') {
              if (String(r['Оператор'] || '').trim() === curOpTrimmed && mapRef[mapKey] === undefined) {
                  mapRef[mapKey] = { isTaken: true, planId: rowPlanId, isBuffer: isBufferRow, isProba: isProbaRow, startTime: (r['Време Старт'] || r['Дата'] || new Date().toISOString()) };
                  activeDangling.push(r);
              }
          }
      });

      let skladData = skladRes.data || [];
      window.globalSkladData = skladData;
      let getSkladQty = window.getSkladQty;
      let monitorProgressMap = {};
      try {
          monitorProgressMap = computeMonitorMetrics(plansRes.data, reportsRes.data, skladRes.data, invRes.data, nomRes.data, bomRes.data, routesRes.data) || {};
      } catch (err) {
          console.error("Error computing monitor metrics:", err);
      }

      let planRoots = {}; 
      let planNames = {};
      let groupEarliestId = {};
      let planNameToId = {};
      let groupTotalTargets = {};
      let groupScrapDetails = {};
      
      let activeNonPackedPlanIds = new Set();
      plansRes.data.forEach(plan => {
          let pSt = String(plan['Статус'] || '').trim();
          if (pSt.includes('Изпратен') || pSt.includes('Опакован')) return;
          let planId = String(plan.id).trim();
          activeNonPackedPlanIds.add(planId); 
          let rootItem = String(plan['Вътрешно име']).trim(); 
          let targetQty = parseFloat(plan['Целево количество']) || 0;
          let monthYear = (plan['Месец'] && plan['Година']) ? (plan['Месец'] + ' ' + plan['Година']) : '';
          
          let defaultPlanName = plan['Вътрешно име'] ? String(plan['Вътрешно име']).trim() : ('ПЛАН ' + planId);
          let groupKey = monthYear || defaultPlanName; 
          
          if (!groupEarliestId[groupKey] || parseInt(planId) < groupEarliestId[groupKey]) {
              groupEarliestId[groupKey] = parseInt(planId);
              groupScrapDetails[groupKey] = plan['scrap_details']; // jsonb column
          }
          if (!groupEarliestId[planId]) groupEarliestId[planId] = parseInt(planId);
          groupTotalTargets[groupKey] = (groupTotalTargets[groupKey] || 0) + targetQty;
          
          if (plan['Вътрешно име']) planNameToId[String(plan['Вътрешно име']).trim()] = planId;
          planNameToId[planId] = planId;
          
          planNames[groupKey] = monthYear ? monthYear : defaultPlanName;
          
          if (nomRes.data) {
              const rootLower = rootItem.toLowerCase();
              let translated = nomRes.data.find(n => String(n['Вътрешно име'] || '').trim().toLowerCase() === rootLower);
              if (translated && translated['ID Детайл']) rootItem = String(translated['ID Детайл']).trim();
          }
          rootItem = rootItem.toLowerCase();

          if(!planRoots[groupKey]) planRoots[groupKey] = {};
          planRoots[groupKey][rootItem] = (planRoots[groupKey][rootItem] || 0) + targetQty;
      });

      let rawPhysicalStock = {};
      if (invRes.data) {
          invRes.data.forEach(r => {
              let code = normalizeStr(r['ID Детайл']);
              let op = normalizeStr(r['Операция']);
              if (op === 'готов продукт') {
                  let routes = (globalRoutesByDetail && globalRoutesByDetail[code]) ? globalRoutesByDetail[code] : [];
                  if (routes && routes.length > 0) {
                      op = normalizeStr(routes[routes.length - 1]['Име на операция']);
                  }
              }
              let key = code + '_' + op;
              rawPhysicalStock[key] = (rawPhysicalStock[key] || 0) + (parseFloat(r['Количество']) || 0);
          });
      }
      window.globalPhysicalStock = { ...rawPhysicalStock };
      let physicalStock = { ...rawPhysicalStock };

      // Приспадаме опакованите (запазени в кашони) бройки на опакованите планове от наличността на последната операция,
      // за да не се броят като свободни за новите активни планове
      window.globalPackedDeductions = {};
      if (reportsRes && reportsRes.data) {
          const allMonthYearToPlanIds = {};
          (plansRes.data || []).forEach(p => {
              if (p['Месец'] && p['Година']) {
                  const myKey = `${p['Месец']} ${p['Година']}`.trim().toLowerCase();
                  if (!allMonthYearToPlanIds[myKey]) allMonthYearToPlanIds[myKey] = [];
                  allMonthYearToPlanIds[myKey].push(String(p.id).trim());
              }
          });
          reportsRes.data.forEach(r => {
              if (String(r['Статус'] || '').trim() !== 'Отчетено') return;
              let op = normalizeStr(r['Операция']);
              if (!op.startsWith('опаковане')) return;
              let rawPId = String(r['ID План'] || '').trim();
              let pParts = rawPId ? rawPId.split(',').map(s => s.trim()).filter(Boolean) : [];
              if (rawPId && allMonthYearToPlanIds[rawPId.toLowerCase()]) {
                  pParts = allMonthYearToPlanIds[rawPId.toLowerCase()];
              }
              let belongsToActiveNonPacked = pParts.some(pid => activeNonPackedPlanIds.has(pid));
              if (!rawPId || !belongsToActiveNonPacked) {
                  let code = normalizeStr(r['ID Детайл']);
                  let qty = parseFloat(r['Количество']) || 0;
                  if (code && qty > 0) {
                      let routes = (globalRoutesByDetail && globalRoutesByDetail[code]) ? globalRoutesByDetail[code] : [];
                      let lastOpName = (routes && routes.length > 0) ? normalizeStr(routes[routes.length - 1]['Име на операция']) : 'готов продукт';
                      let stockKey = code + '_' + lastOpName;
                      window.globalPackedDeductions[stockKey] = (window.globalPackedDeductions[stockKey] || 0) + qty;
                      if (physicalStock[stockKey] !== undefined) {
                          physicalStock[stockKey] = Math.max(0, physicalStock[stockKey] - qty);
                      }
                  }
              }
          });
      }

      let getDepth = (item, visited = new Set()) => {
          if (depths[item] !== undefined) return depths[item];
          if (visited.has(item)) return 0; 
          visited.add(item);
          let parents = globalBomData.filter(b => normalizeStr(b['ID Компонент']) === item);
          if (parents.length === 0) { depths[item] = 0; return 0; }
          let maxP = -1;
          parents.forEach(p => {
              let pCode = normalizeStr(p['ID Родител']);
              if (pCode !== item) { let d = getDepth(pCode, new Set(visited)); if (d > maxP) maxP = d; }
          });
          depths[item] = maxP + 1; return depths[item];
      };
      let depths = {};

      let globalPlanItems = new Set();
      Object.keys(planRoots).forEach(pId => {
          Object.keys(planRoots[pId]).forEach(root => globalPlanItems.add(root));
      });
      Object.keys(bufferMap).forEach(root => globalPlanItems.add(root));
      let planItemsAdded = true;
      while(planItemsAdded) {
          planItemsAdded = false;
          globalBomData.forEach(b => {
              let parent = normalizeStr(b['ID Родител']);
              let child = normalizeStr(b['ID Компонент']);
              if (globalPlanItems.has(parent) && !globalPlanItems.has(child)) {
                  globalPlanItems.add(child);
                  planItemsAdded = true;
              }
          });
      }

      const prevActiveTask = (activeTaskId !== null && activeTaskId !== undefined && Array.isArray(globalTasks))
          ? globalTasks.find(t => t.id === activeTaskId)
          : null;
      globalTasks = [];

      let planIdsToProcess = Object.keys(planRoots).sort((a,b) => (groupEarliestId[a] || 0) - (groupEarliestId[b] || 0));
      planIdsToProcess.push('NONE'); // For Buffer plans
      
      let scrapUpdatesToSave = {};
      
      let virtualSklad = {};
      let getVirtualSklad = (code) => {
          let c = code.toLowerCase();
          if (virtualSklad[c] !== undefined) return virtualSklad[c];
          let qty = getSkladQty(c);
          virtualSklad[c] = qty;
          return qty;
      };
      let consumeSklad = (code, qty) => {
          let c = code.toLowerCase();
          virtualSklad[c] = getVirtualSklad(c) - qty;
      };
      let planPureBom = {};
      let planScrapBom = {};
      let planOriginalBom = {};
      let bufferPureBom = {};
      let bufferOriginalBom = {};
      let scrapActivated = {};
      let componentPlanSources = {};
      let componentPlanIds = {};
      // Map to normalize any plan ID or month to the canonical plan group name
      let planIdToGroupKey = {};
      plansRes.data.forEach(p => {
          let pId = String(p.id).trim();
          let monthYear = (p['\u041c\u0435\u0441\u0435\u0446'] && p['\u0413\u043e\u0434\u0438\u043d\u0430']) ? (p['\u041c\u0435\u0441\u0435\u0446'] + ' ' + p['\u0413\u043e\u0434\u0438\u043d\u0430']).trim() : '';
          let grpKey = monthYear || pId;
          planIdToGroupKey[pId] = grpKey;
          if (monthYear) planIdToGroupKey[monthYear] = grpKey;
          if (p['\u0412\u044a\u0442\u0440\u0435\u0448\u043d\u043e \u0438\u043c\u0435']) planIdToGroupKey[String(p['\u0412\u044a\u0442\u0440\u0435\u0448\u043d\u043e \u0438\u043c\u0435']).trim()] = grpKey;
      });

      // Pre-aggregate all reported quantities for each plan group, part, and operation
      let monthlyReportedByOp = {};
      if (reportsRes && reportsRes.data) {
          reportsRes.data.forEach(r => {
              let st = String(r['\u0421\u0442\u0430\u0442\u0443\u0441'] || '').trim();
              if (st !== '\u041e\u0442\u0447\u0435\u0442\u0435\u043d\u043e' && st !== '\u0418\u0437\u043f\u0440\u0430\u0442\u0435\u043d\u043e') return;

              let rawPlan = String(r['ID \u041f\u043b\u0430\u043d'] || '').trim();
              let code = normalizeStr(r['ID \u0414\u0435\u0442\u0430\u0439\u043b']);
              let op = normalizeStr(r['\u041e\u043f\u0435\u0440\u0430\u0446\u0438\u044f']);
              let qty = parseFloat(r['\u041a\u043e\u043b\u0438\u0447\u0435\u0441\u0442\u0432\u043e']) || 0;

              let rawPlanTokens = rawPlan.split(',').map(s => s.trim()).filter(Boolean);
              let mappedGrps = [];
              rawPlanTokens.forEach(tok => {
                  let g = normalizeStr(planIdToGroupKey[tok] || tok);
                  if (g && !mappedGrps.includes(g)) mappedGrps.push(g);
              });
              let grpNorm = mappedGrps[0] || normalizeStr(rawPlan);

              let key = grpNorm + '___' + code + '___' + op;
              monthlyReportedByOp[key] = (monthlyReportedByOp[key] || 0) + qty;
          });
      }

      // Pre-calculate the total monthly plan requirements for every part in every plan group
      let monthlyPlanTargets = {};
      let addBomTargetReq = (grpKey, partCode, qty, visited = new Set()) => {
          let norm = normalizeStr(partCode);
          if (!norm || qty <= 0 || visited.has(norm)) return;
          visited.add(norm);

          let grpNorm = normalizeStr(grpKey);
          if (!monthlyPlanTargets[grpNorm]) monthlyPlanTargets[grpNorm] = {};
          monthlyPlanTargets[grpNorm][norm] = (monthlyPlanTargets[grpNorm][norm] || 0) + qty;

          let children = globalBomData.filter(b => normalizeStr(b['ID \u0420\u043e\u0434\u0438\u0442\u0435\u043b']) === norm);
          children.forEach(c => {
              let cCode = normalizeStr(c['ID \u041a\u043e\u043c\u043f\u043e\u043d\u0435\u043d\u0442']);
              let mult = parseFloat(c['\u041a\u043e\u043b\u0438\u0447\u0435\u0441\u0442\u0432\u043e']) || 1;
              addBomTargetReq(grpKey, cCode, qty * mult, new Set(visited));
          });
      };

      plansRes.data.forEach(plan => {
          let pSt = String(plan['\u0421\u0442\u0430\u0442\u0443\u0441'] || '').trim();
          if (pSt.includes('\u0418\u0437\u043f\u0440\u0430\u0442\u0435\u043d') || pSt.includes('\u041e\u043f\u0430\u043a\u043e\u0432\u0430\u043d')) return;
          let planId = String(plan.id).trim(); 
          let rootItem = String(plan['\u0412\u044a\u0442\u0440\u0435\u0448\u043d\u043e \u0438\u043c\u0435'] || '').trim(); 
          let targetQty = parseFloat(plan['\u0426\u0435\u043b\u0435\u0432\u043e \u043a\u043e\u043b\u0438\u0447\u0435\u0441\u0442\u0432\u043e']) || 0;
          let monthYear = (plan['\u041c\u0435\u0441\u0435\u0446'] && plan['\u0413\u043e\u0434\u0438\u043d\u0430']) ? (plan['\u041c\u0435\u0441\u0435\u0446'] + ' ' + plan['\u0413\u043e\u0434\u0438\u043d\u0430']).trim() : '';
          let grpKey = monthYear || planId;

          if (nomRes.data && rootItem) {
              const rootLower = rootItem.toLowerCase();
              let translated = nomRes.data.find(n => String(n['\u0412\u044a\u0442\u0440\u0435\u0448\u043d\u043e \u0438\u043c\u0435'] || '').trim().toLowerCase() === rootLower);
              if (translated && translated['ID \u0414\u0435\u0442\u0430\u0439\u043b']) rootItem = String(translated['ID \u0414\u0435\u0442\u0430\u0439\u043b']).trim();
          }
          addBomTargetReq(grpKey, rootItem, targetQty);
      });

      planIdsToProcess.forEach(pId => {
          let isBuffer = pId === 'NONE';
          
          let savedMap = null;
          let currentTargetTotal = groupTotalTargets[pId] || 0;
          
          if (!isBuffer) {
              if (groupScrapDetails[pId] && groupScrapDetails[pId].target === currentTargetTotal && groupScrapDetails[pId].map) {
                  savedMap = groupScrapDetails[pId].map;
              } else {
                  savedMap = {};
                  let earliestId = groupEarliestId[pId];
                  if (earliestId) {
                      scrapUpdatesToSave[earliestId] = { target: currentTargetTotal, map: savedMap };
                  }
              }
          }
          
          if (isBuffer) {
              Object.keys(bufferMap).forEach(root => {
                  let qty = bufferMap[root];
                  bufferPureBom[root] = (bufferPureBom[root] || 0) + qty;
                  bufferOriginalBom[root] = (bufferOriginalBom[root] || 0) + qty;
              });
          } else if (planRoots[pId]) {
              Object.keys(planRoots[pId]).forEach(root => {
                  let targetQty = planRoots[pId][root];
                  let available = getVirtualSklad(root);
                  let pureDeficit = Math.max(0, targetQty - available);
                  consumeSklad(root, targetQty); // The plan claims its targetQty from warehouse
                  
                  planPureBom[root] = (planPureBom[root] || 0) + pureDeficit;
                  planOriginalBom[root] = (planOriginalBom[root] || 0) + targetQty;
                  
                  if (!componentPlanSources[root]) componentPlanSources[root] = new Set();
                  componentPlanSources[root].add(planNames[pId] || pId);
                  if (!componentPlanIds[root]) componentPlanIds[root] = new Set();
                  componentPlanIds[root].add(pId);
                  
                  let scrapAllowance = 0;
                  if (bufferScrapMap[root] > 0) {
                      if (savedMap && savedMap[root] !== undefined) {
                          scrapAllowance = savedMap[root];
                      } else {
                          scrapAllowance = Math.ceil(pureDeficit * (bufferScrapMap[root] / 100));
                          if (savedMap) savedMap[root] = scrapAllowance;
                      }
                      scrapActivated[root] = true;
                  }
                  planScrapBom[root] = (planScrapBom[root] || 0) + scrapAllowance;
              });
          }
      });
      
      let allItemsSet = new Set([...Object.keys(planPureBom), ...Object.keys(bufferPureBom)]);
      globalBomData.forEach(b => { allItemsSet.add(normalizeStr(b['ID Родител'])); allItemsSet.add(normalizeStr(b['ID Компонент'])); });
      Object.keys(bufferMap).forEach(code => allItemsSet.add(code));
      
      let allItemsArray = Array.from(allItemsSet);
      allItemsArray.forEach(item => getDepth(item));
      allItemsArray.sort((a, b) => (depths[a] || 0) - (depths[b] || 0));

      const getNomParentBlankInfo = (partCode, excludedSet, overrideMat, overrideNorm, options = {}) => {
          const excludeGeneralInventory = Boolean(options && options.excludeGeneralInventory);
          const cNorm = normalizeStr(partCode);
          const rootNom = (cNorm && nomRes.data) ? nomRes.data.find(n => normalizeStr(n['ID Детайл']) === cNorm) : null;
          const rawParentCode = (rootNom && rootNom['ID Родител'] && normalizeStr(rootNom['ID Родител']) !== '')
              ? String(rootNom['ID Родител']).trim()
              : (overrideMat ? String(overrideMat).trim() : '');
          const parentCode = normalizeStr(rawParentCode);
          if (!parentCode || (excludedSet && excludedSet.has(parentCode))) return null;

          const matNorm = (rootNom && rootNom['Разходна норма'])
              ? (parseFloat(rootNom['Разходна норма']) || 1)
              : (parseFloat(overrideNorm) || 1);
          const pNom = nomRes.data ? nomRes.data.find(n => normalizeStr(n['ID Детайл']) === parentCode) : null;
          const pRoutes = globalRoutesByDetail[parentCode] || [];
          let wipAvail = 0;
          if (!excludeGeneralInventory && pRoutes.length > 0) {
              const lastChildOp = normalizeStr(pRoutes[pRoutes.length - 1]['Име на операция']);
              wipAvail = physicalStock[parentCode + '_' + lastChildOp] || 0;
          }
          const skladAvail = getSkladQty(parentCode);
          const matAvail = wipAvail + skladAvail;
          const sets = Math.floor((matAvail / matNorm) + 1e-9);

          const locTexts = [];
          if (wipAvail > 0) {
              const lastDrop = pRoutes.length > 0 ? String(pRoutes[pRoutes.length - 1]['Инструкция за оставяне'] || '').trim() : '';
              locTexts.push(`${wipAvail}бр. ${lastDrop ? 'в ' + lastDrop : 'в Буфер'}`);
          }
          if (skladAvail > 0) {
              locTexts.push(`${skladAvail}бр. в ${excludeGeneralInventory ? 'Склад Материали' : 'Склад'}`);
          }
          if (locTexts.length === 0) {
              const pLoc = pNom ? String(pNom['Местоположение'] || '').trim() : '';
              locTexts.push(pLoc ? `0бр. (${pLoc})` : (excludeGeneralInventory ? '0бр. в Склад Материали' : '0бр. налични'));
          }

          return {
              rawCode: rawParentCode,
              normCode: parentCode,
              qty: matNorm,
              avail: matAvail,
              sets: sets,
              loc: locTexts.join(' / ')
          };
      };

      allItemsArray.forEach((code, nodeIndex) => {
          let currentPlanPureTarget = planPureBom[code] || 0;
          let currentPlanScrapTarget = planScrapBom[code] || 0;
          let currentBufferTarget = bufferPureBom[code] || 0;
          
          if (currentPlanPureTarget <= 0 && currentPlanScrapTarget <= 0 && currentBufferTarget <= 0) return;
          
          let routes = globalRoutesByDetail[code] || [];
          
          let bufferOpTarget = bufferOpMap[code];
          let isFinishedGoodsBuffer = !bufferOpTarget || 
              ['готов продукт', 'склад готови детайли', 'готов детайл', 'склад', ''].includes(normalizeStr(bufferOpTarget));
          let reachedBufferOp = isFinishedGoodsBuffer;
          
          const propagateChildrenBom = (getShortageFn) => {
              let children = globalBomData.filter(b => normalizeStr(b['ID Родител']) === code);
              children.forEach(c => {
                  let cCode = normalizeStr(c['ID Компонент']);
                  let multiplier = parseFloat(c['Количество']) || 1;
                  let effShortage = getShortageFn(c);
                  if (effShortage.pure <= 0 && effShortage.scrap <= 0 && effShortage.buffer <= 0) return;

                  let childPureTarget = effShortage.pure * multiplier;
                  let childScrapTarget = effShortage.scrap * multiplier;
                  
                  let isActivated = scrapActivated[code] === true;
                  
                  if (!isActivated && bufferScrapMap[cCode] > 0) {
                      let newScrap = Math.ceil(childPureTarget * (bufferScrapMap[cCode] / 100));
                      childScrapTarget += newScrap;
                      isActivated = true;
                  }
                  
                  if (isActivated) {
                      scrapActivated[cCode] = true;
                  }
                  
                  planPureBom[cCode] = (planPureBom[cCode] || 0) + childPureTarget;
                  planScrapBom[cCode] = (planScrapBom[cCode] || 0) + childScrapTarget;
                  planOriginalBom[cCode] = (planOriginalBom[cCode] || 0) + ((planOriginalBom[code] || 0) * multiplier);
                  
                  if (!componentPlanSources[cCode]) componentPlanSources[cCode] = new Set();
                  if (componentPlanSources[code]) {
                      componentPlanSources[code].forEach(pn => componentPlanSources[cCode].add(pn));
                  }
                  if (!componentPlanIds[cCode]) componentPlanIds[cCode] = new Set();
                  if (componentPlanIds[code]) {
                      componentPlanIds[code].forEach(id => componentPlanIds[cCode].add(id));
                  }
                  
                  bufferPureBom[cCode] = (bufferPureBom[cCode] || 0) + (effShortage.buffer * multiplier);
                  bufferOriginalBom[cCode] = (bufferOriginalBom[cCode] || 0) + ((bufferOriginalBom[code] || 0) * multiplier);
              });
          };

          if (routes.length > 0) {
              let shortageByOpNum = {};
              for (let i = routes.length - 1; i >= 0; i--) {
                  let route = routes[i];
                  let opNameRaw = String(route['Име на операция']).trim();
                  let opName = normalizeStr(opNameRaw);
                  let opKey = code + '_' + opName;
                  let routeOpNum = parseInt(route['№ Операция']) || 0;
                  
                  if (!reachedBufferOp && bufferOpTarget) {
                      if (isBufferOpMatch(bufferOpTarget, route)) {
                          reachedBufferOp = true;
                      }
                  }
                  
                  let availableHere = physicalStock[opKey] || 0; 
                  
                  let takenPure = Math.min(currentPlanPureTarget, availableHere);
                  availableHere -= takenPure;
                  let pureShortage = currentPlanPureTarget - takenPure;
                  
                  let takenScrap = Math.min(currentPlanScrapTarget, availableHere);
                  availableHere -= takenScrap;
                  let scrapShortage = currentPlanScrapTarget - takenScrap;
                  
                  let freeForBuffer = availableHere;
                  let takenBuffer = Math.min(currentBufferTarget, availableHere);
                  availableHere -= takenBuffer;
                  let bufferShortage = currentBufferTarget - takenBuffer;
                  
                  let cardBufferShortage = reachedBufferOp ? bufferShortage : 0;
                  let totalShortage = pureShortage + scrapShortage + cardBufferShortage;
                  
                  let cardIsTakenForBuffer = Boolean(takenBufferOps[opKey] && takenBufferOps[opKey].isTaken === true);
                  let cardIsTakenForPlan = Boolean(takenPlanOps[opKey] && takenPlanOps[opKey].isTaken === true);
                  let isOpTaken = cardIsTakenForPlan || cardIsTakenForBuffer;
                  let takenInfo = cardIsTakenForPlan ? takenPlanOps[opKey] : (cardIsTakenForBuffer ? takenBufferOps[opKey] : null);

                  if (totalShortage > 0 || isOpTaken) {
                      let maxAllowed = Infinity;
                      let displayMaxAllowed = Infinity;
                      let hasLimit = false;
                      let blockingReasons = [];
                      let hasPrevOp = false;
                      let prevOpNum = null;
                      let prevOpName = null;
                      let prevOpStock = 0;
                      let prevMachine = '';
                      let prevOperator = null;
                      
                      // 1. Check previous operation availability
                      if (i > 0) {
                          hasLimit = true;
                          hasPrevOp = true;
                          let prevRoute = routes[i - 1]; 
                          prevOpNum = parseInt(prevRoute['№ Операция']) || i;
                          prevOpName = String(prevRoute['Име на операция']).trim();
                          prevMachine = prevRoute['Машина'] || '';
                          let prevOpNorm = normalizeStr(prevOpName);
                          prevOpStock = physicalStock[code + '_' + prevOpNorm] || 0;
                          maxAllowed = prevOpStock;
                          displayMaxAllowed = maxAllowed;
                          if (maxAllowed < totalShortage) blockingReasons.push(`Липсва наличност на предходна операция (${prevOpName})`);

                          if (reportsRes && reportsRes.data) {
                              let lastPrevRep = reportsRes.data.find(r => 
                                  normalizeStr(r['ID Детайл']) === code && 
                                  normalizeStr(r['Операция']) === prevOpNorm &&
                                  (r['Статус'] === 'Отчетено' || r['Статус'] === 'Изпратено')
                              );
                              if (lastPrevRep) prevOperator = String(lastPrevRep['Оператор'] || '').trim();
                          }
                      }

                      // 2. Check BOM availability for THIS specific operation
                      let isLastOp = (i === routes.length - 1);
                      let currentOpNum = parseInt(route['№ Операция']) || 0;
                      let children = globalBomData.filter(b => normalizeStr(b['ID Родител']) === code);
                      
                      let relevantChildren = children.filter(c => {
                          let opNum = c['Влага се на Оп. №'] ? parseFloat(c['Влага се на Оп. №']) : 0;
                          if (opNum > 0) return opNum === currentOpNum;
                          return (i === 0);
                      });

                      let itemsToFetch = [];
                      if (relevantChildren.length > 0) {
                          hasLimit = true;
                          let minSets = Infinity;
                          let rawMinSets = Infinity;
                          relevantChildren.forEach(child => {
                              let cCode = normalizeStr(child['ID Компонент']); 
                              let multiplier = parseFloat(child['Количество']) || 1;
                              let childRoutes = globalRoutesByDetail[cCode] || [];
                              let wipAvail = 0;
                              let skladAvail = getSkladQty(cCode);
                              if (childRoutes.length > 0) {
                                  let lastChildOp = normalizeStr(childRoutes[childRoutes.length - 1]['Име на операция']);
                                  wipAvail = physicalStock[cCode + '_' + lastChildOp] || 0;
                              }
                              let childAvail = wipAvail + skladAvail;
                              let sets = Math.floor((childAvail / multiplier) + 1e-9);
                              if (sets < minSets) minSets = sets;
                              if (sets < rawMinSets) rawMinSets = sets;
                              if (sets < totalShortage) { blockingReasons.push(`${cCode} (${childAvail} налични)`); }
                              
                              // Build itemsToFetch for all components assigned to this operation (including materials on Op. 20+)
                              let nomItem = globalNomData.find(n => normalizeStr(n['ID Детайл']) === cCode);
                              let type = nomItem ? normalizeStr(nomItem['Тип']) : '';
                              let lastChildDropoff = '';
                              if (childRoutes.length > 0) {
                                  let lastOpObj = childRoutes[childRoutes.length - 1];
                                  lastChildDropoff = String(lastOpObj['Инструкция за оставяне'] || '').trim();
                              }
                              let locTexts = [];
                              if (wipAvail > 0) {
                                  locTexts.push(`${wipAvail}бр. ${lastChildDropoff ? 'в ' + lastChildDropoff : 'в Буфер'}`);
                              }
                              if (skladAvail > 0) {
                                  locTexts.push(`${skladAvail}бр. в Склад`);
                              }
                              if (locTexts.length === 0) locTexts.push(`0бр. налични`);
                              let loc = locTexts.join(' / ');
                              
                              itemsToFetch.push({ code: String(child['ID Компонент']).trim(), qty: multiplier, loc: loc, type: type, avail: childAvail, sets: sets });
                          });
                          
                          if (minSets < maxAllowed) maxAllowed = minSets;
                          if (rawMinSets < displayMaxAllowed) displayMaxAllowed = rawMinSets;
                          if (maxAllowed < totalShortage) {
                              if (!blockingReasons.includes(`Липсващи компоненти`)) blockingReasons.push(`Липсващи компоненти`);
                          }
                      }
                      
                      if (i === 0) {
                          let bomChildSet = new Set(relevantChildren.map(c => normalizeStr(c['ID Компонент'])));
                          let blankInfo = getNomParentBlankInfo(code, bomChildSet);
                          if (blankInfo) {
                              hasLimit = true;
                              if (blankInfo.sets < maxAllowed) maxAllowed = blankInfo.sets;
                              if (blankInfo.sets < displayMaxAllowed) displayMaxAllowed = blankInfo.sets;
                              if (blankInfo.sets < totalShortage) {
                                  blockingReasons.push(`${blankInfo.rawCode} (${blankInfo.avail} налични)`);
                              }
                              if (maxAllowed < totalShortage && !blockingReasons.includes('Липсващи компоненти')) {
                                  blockingReasons.push('Липсващи компоненти');
                              }
                              itemsToFetch.push({ code: blankInfo.rawCode, qty: blankInfo.qty, loc: blankInfo.loc, type: 'материал', avail: blankInfo.avail, sets: blankInfo.sets });
                          }
                      }
                      
                      let isTaken = isOpTaken;
                      if (maxAllowed < 0) maxAllowed = 0; 
                      let isBlocked = hasLimit && maxAllowed <= 0; 
                      let origMachine = route['Машина'] || '';
                      let taskDetailCode = normalizeStr(route['Код на детайла']);
                      let taskOpNumber = parseInt(route['№ Операция']) || 0;

                      let effectiveMachine = origMachine;
                      let isTransferred = false;
                      let origMachineDisplay = origMachine;

                      let taskCustomNote = '';
                      if (activePriorities.length > 0) {
                          let matchingPrios = activePriorities
                              .filter(p => normalizeStr(p.detail_id) === taskDetailCode && parseInt(p.op_num) === taskOpNumber);

                          let overrideRec = matchingPrios[0];

                          if (overrideRec) {
                              let assignedM = String(overrideRec.machine || '').trim();
                              let origM = overrideRec.original_machine || null;
                              if (!origM && overrideRec.notes && overrideRec.notes.includes('[ORIG:')) {
                                  let match = overrideRec.notes.match(/\[ORIG:(.*?)\]/);
                                  if (match) origM = match[1].trim();
                              }
                              if (!origM) origM = origMachine;

                              if (assignedM && normalizeStr(assignedM) !== normalizeStr(origMachine)) {
                                  effectiveMachine = assignedM;
                                  isTransferred = true;
                                  origMachineDisplay = origM;
                              }

                              if (overrideRec.notes) {
                                  taskCustomNote = overrideRec.notes.replace(/\[ORIG:.*?\]\s*/g, '').trim();
                              }
                          }
                      }

                      let machineName = effectiveMachine;
                      let matchMachine = false;
                      if (!currentMachine || currentMachine.trim() === "" || isTaken) {
                          matchMachine = true;
                      } else {
                          let selectedMachines = currentMachine.split(',').map(m => normalizeStr(m)).filter(Boolean); 
                          let currentTaskMachines = machineName.split(',').map(m => normalizeStr(m)).filter(Boolean);
                          matchMachine = selectedMachines.some(sm => currentTaskMachines.includes(sm));
                      }

                      if (matchMachine) {
                          blockingReasons = [...new Set(blockingReasons)];
                          let pIdForCard = null;
                          let pNameForCardBase = "КОМПОНЕНТ";
                          
                          if (componentPlanSources[code] && componentPlanSources[code].size > 0) {
                              pNameForCardBase = Array.from(componentPlanSources[code]).join(', ');
                              pIdForCard = Array.from(componentPlanIds[code] || []).join(',');
                          } else {
                              Object.keys(planRoots).forEach(pid => {
                                  if (planRoots[pid] && planRoots[pid][code]) {
                                      pIdForCard = pid;
                                      pNameForCardBase = planNames[pid] || pid;
                                  }
                              });
                          }

                          let safeCodePart = String(code).replace(/[^a-zA-Z0-9а-яА-Я_]/g, ch => '_' + ch.charCodeAt(0).toString(36));
                          let safeIdBase = safeCodePart + '_op' + i;
                          let displayName = String(route['Код на детайла']).trim();
                          let displayOpName = String(route['Име на операция']).trim();
                          let nextOpStr = i < routes.length - 1 ? String(routes[i+1]['Име на операция']).trim() : "Готово";
                          let typeStr = i === routes.length - 1 ? "ЗЕЛЕНА" : "СИНЯ";
                          
                          const normClaimPart = (typeof _norm === 'function') ? _norm : normalizeStr;
                          let claimedKeyForOp = `${String(pIdForCard || '').trim()}|${normClaimPart(displayName)}|${normClaimPart(displayOpName)}`;
                          let fallbackClaimedKeyForOp = `${String(pIdForCard || '').trim()}|${normalizeStr(displayName)}|${normalizeStr(displayOpName)}`;
                          let rememberedClaimedId = (window._claimedCardIdByOp && (window._claimedCardIdByOp[claimedKeyForOp] || window._claimedCardIdByOp[fallbackClaimedKeyForOp])) || '';
                          if (!rememberedClaimedId) {
                              try {
                                  const storedMap = JSON.parse(sessionStorage.getItem('mes_claimed_card_by_op') || '{}');
                                  rememberedClaimedId = storedMap[claimedKeyForOp] || storedMap[fallbackClaimedKeyForOp] || '';
                              } catch (e) {}
                          }
                          const preferScrapTaken = rememberedClaimedId.endsWith('_scrap') && scrapShortage > 0;

                          let pushTask = (shortage, typeSuffix, pNameOverride, isScrapOnlyCard, originalTarget) => {
                              let thisCardIsTaken = false;
                              if (typeSuffix === '_green') {
                                  thisCardIsTaken = cardIsTakenForBuffer;
                              } else if (typeSuffix === '_blue') {
                                  thisCardIsTaken = cardIsTakenForPlan && !preferScrapTaken;
                              } else if (typeSuffix === '_scrap' && (pureShortage <= 0 || preferScrapTaken)) {
                                  thisCardIsTaken = cardIsTakenForPlan;
                              }
                              let currentStartTime = null;
                              if (thisCardIsTaken) {
                                  const specificTakenInfo = (typeSuffix === '_green') ? takenBufferOps[opKey] : takenPlanOps[opKey];
                                  currentStartTime = window['startTime_' + safeIdBase + typeSuffix] || (specificTakenInfo && specificTakenInfo.startTime) || (takenInfo && takenInfo.startTime) || new Date().toISOString();
                                  window['startTime_' + safeIdBase + typeSuffix] = currentStartTime;
                              }

                              // 1. Scrap cards: NEVER create if shortage <= 0
                              if (isScrapOnlyCard && shortage <= 0) return;

                              // 2. Buffer cards: NEVER create if buffer was not configured, or if shortage <= 0 (unless specifically taken)
                              if (typeSuffix === '_green') {
                                  if ((originalTarget || 0) <= 0) return;
                                  if (shortage <= 0 && !thisCardIsTaken) return;
                              }

                              // 3. Regular plan cards: only retain if shortage > 0 OR if this specific card was taken
                              if (shortage <= 0 && !thisCardIsTaken) return;
                              let isBlocked = hasLimit && maxAllowed <= 0;
                              let targetInput = shortage;
                              let displayMaxAllowedForThis = displayMaxAllowed;
                              let realMaxAllowedForThis = maxAllowed;
                              
                              if (hasLimit && targetInput > realMaxAllowedForThis) targetInput = realMaxAllowedForThis;
                              if (targetInput <= 0 && !hasLimit) targetInput = 1;
                              if (targetInput <= 0 && isBlocked) targetInput = 0;
                              
                              if (!isBlocked && isScrapOnlyCard) {
                                  if (hasLimit) {
                                      displayMaxAllowedForThis = Math.min(displayMaxAllowedForThis, shortage);
                                      realMaxAllowedForThis = displayMaxAllowedForThis;
                                  } else {
                                      displayMaxAllowedForThis = shortage;
                                      realMaxAllowedForThis = shortage;
                                  }
                                  targetInput = displayMaxAllowedForThis;
                              }
                              
                              let totalDone = (originalTarget > 0 ? originalTarget : shortage) - shortage;
                              if (totalDone < 0) totalDone = 0;
                              let taskKey = normalizeStr(machineName) + '_' + normalizeStr(displayName) + '_' + (parseInt(route['№ Операция']) || 0);
                              let manualPriority = taskPrioritiesMap[taskKey] !== undefined ? taskPrioritiesMap[taskKey] : null;
                              let planSources = (componentPlanSources[code] && componentPlanSources[code].size > 0)
                                  ? Array.from(componentPlanSources[code])
                                  : [pNameOverride || pNameForCardBase];

                              let partNorm = normalizeStr(code);
                              let opNorm = normalizeStr(route['\u0418\u043c\u0435 \u043d\u0430 \u043e\u043f\u0435\u0440\u0430\u0446\u0438\u044f']);
                              let globalMonthlyTarget = 0;
                              let globalMonthlyDone = 0;

                              if (typeSuffix === '_green') {
                                  totalDone = Math.max(0, freeForBuffer);
                                  globalMonthlyTarget = totalDone + shortage;
                                  globalMonthlyDone = totalDone;
                              } else {
                                  planSources.forEach(ps => {
                                      let gNorm = normalizeStr(ps);
                                      if (monthlyPlanTargets[gNorm] && monthlyPlanTargets[gNorm][partNorm]) {
                                          globalMonthlyTarget += monthlyPlanTargets[gNorm][partNorm];
                                      }
                                      let dKey = gNorm + '___' + partNorm + '___' + opNorm;
                                      if (monthlyReportedByOp[dKey]) {
                                          globalMonthlyDone += monthlyReportedByOp[dKey];
                                      }
                                  });

                                  if (globalMonthlyTarget <= 0) {
                                      globalMonthlyTarget = originalTarget;
                                      globalMonthlyDone = totalDone;
                                  }
                              }
                              
                              let monitorInfo = null;
                              if (monitorProgressMap && pNameOverride !== 'БУФЕРИ' && pNameOverride !== 'СВРЪХПРОИЗВОДСТВО' && !isScrapOnlyCard) {
                                  if (planSources.length > 1) {
                                      let combinedTarget = 0, combinedCompleted = 0, combinedDeficit = 0, foundAny = false;
                                      planSources.forEach(ps => {
                                          let m = monitorProgressMap[normalizeStr(ps) + '___' + partNorm + '___' + opNorm];
                                          if (m) {
                                              foundAny = true;
                                              combinedTarget += (m.target || 0);
                                              combinedCompleted += (m.completed || 0);
                                              combinedDeficit += (m.deficit || 0);
                                          }
                                      });
                                      if (foundAny) {
                                          monitorInfo = { target: combinedTarget, completed: combinedCompleted, deficit: combinedDeficit };
                                      }
                                  }
                                  if (!monitorInfo) {
                                      let monitorKey = normalizeStr(pNameOverride) + '___' + partNorm + '___' + opNorm;
                                      let monitorFallbackKey = partNorm + '___' + opNorm;
                                      monitorInfo = monitorProgressMap[monitorKey] || (planSources.length <= 1 ? monitorProgressMap[monitorFallbackKey] : null);
                                  }
                              }

                              if (monitorInfo && pNameOverride !== 'БУФЕРИ' && pNameOverride !== 'СВРЪХПРОИЗВОДСТВО' && !isScrapOnlyCard) {
                                  globalMonthlyTarget = monitorInfo.target;
                                  globalMonthlyDone = monitorInfo.completed;
                                  shortage = monitorInfo.deficit;
                                  totalDone = monitorInfo.completed;
                                  if (shortage <= 0 && !thisCardIsTaken) return;
                                  if (hasLimit && realMaxAllowedForThis > 0) {
                                      targetInput = Math.min(Math.max(1, shortage), realMaxAllowedForThis);
                                  } else if (isBlocked) {
                                      targetInput = 0;
                                  } else {
                                      targetInput = Math.max(1, shortage);
                                  }
                              }

                              globalTasks.push({
                                  notes: taskCustomNote || '',
                                  globalMonthlyTarget: globalMonthlyTarget,
                                  globalMonthlyDone: globalMonthlyDone,
                                  isTransferred: isTransferred,
                                  origMachineDisplay: origMachineDisplay,
                                  manualPriority: manualPriority, 
                                  id: safeIdBase + typeSuffix, 
                                  plan_id: pNameOverride === 'БУФЕРИ' ? null : pIdForCard, 
                                  plan_name: pNameOverride,
                                  name: displayName, internalName: namesMap[code] || '', op: displayOpName, opNum: parseInt(route['№ Операция']) || 0, next_op: nextOpStr, 
                                  machine: machineName, drawing_link: route['Линк към чертеж'], sop_link: route['Линк към СОП'], desc: route['Описание'], 
                                  type: typeStr, 
                                  dropoff: route['Инструкция за оставяне'],
                                  defaultQty: targetInput, maxAllowed: displayMaxAllowedForThis, realMaxAllowed: realMaxAllowedForThis, hasLimit: hasLimit, isBlocked: isBlocked, blockingReasons: blockingReasons, 
                                  totalNeed: shortage, pureQty: isScrapOnlyCard ? 0 : shortage, scrapAllowance: isScrapOnlyCard ? shortage : 0,
                                  totalDone: totalDone, totalScrapped: 0, isTaken: thisCardIsTaken, isGreenCard: (pNameOverride === 'БУФЕРИ'), startedAt: currentStartTime,
                                  globalGrossAtLoad: 0, globalScrapAtLoad: 0,
                                  itemsToFetch: itemsToFetch,
                                  hasPrevOp: hasPrevOp,
                                  prevOpNum: prevOpNum,
                                  prevOpName: prevOpName,
                                  prevOpStock: prevOpStock,
                                  prevMachine: prevMachine,
                                  prevOperator: prevOperator,
                                  siblingReservedQty: reservedByEarlierCards,
                                  tasksLoadedAtIso: window._lastTasksLoadIso || new Date().toISOString()
                              });
                              
                              if (hasLimit) {
                                  maxAllowed -= shortage;
                                  displayMaxAllowed -= shortage;
                                  reservedByEarlierCards += shortage;
                                  if (maxAllowed < 0) maxAllowed = 0;
                                  if (displayMaxAllowed < 0) displayMaxAllowed = 0;
                              }
                          };

                          let reservedByEarlierCards = 0;
                          pushTask(pureShortage, '_blue', pNameForCardBase, false, planOriginalBom[code] || 0);
                          if (scrapShortage > 0) {
                              pushTask(scrapShortage, '_scrap', pNameForCardBase, true, 0);
                          }
                          let bufTarget = bufferOriginalBom[code] || 0;
                          if (reachedBufferOp && bufTarget > 0 && (bufferShortage > 0 || cardIsTakenForBuffer)) {
                              pushTask(bufferShortage, '_green', "БУФЕРИ", false, bufTarget);
                          }
                      }
                  }

                  
                  if ((takenPure + takenScrap + takenBuffer) > 0) {
                      physicalStock[opKey] -= (takenPure + takenScrap + takenBuffer);
                  }

                  if (routeOpNum > 0) {
                      shortageByOpNum[routeOpNum] = { pure: pureShortage, scrap: scrapShortage, buffer: bufferShortage };
                  }
                  currentPlanPureTarget = pureShortage;
                  currentPlanScrapTarget = scrapShortage;
                  currentBufferTarget = bufferShortage;
              }
              propagateChildrenBom(c => {
                  let bomOpNum = c['Влага се на Оп. №'] ? (parseFloat(c['Влага се на Оп. №']) || 0) : 0;
                  return (bomOpNum > 0 && shortageByOpNum[bomOpNum])
                      ? shortageByOpNum[bomOpNum]
                      : { pure: currentPlanPureTarget, scrap: currentPlanScrapTarget, buffer: currentBufferTarget };
              });
          } else if (currentPlanPureTarget > 0 || currentPlanScrapTarget > 0 || currentBufferTarget > 0) {
              propagateChildrenBom(() => ({ pure: currentPlanPureTarget, scrap: currentPlanScrapTarget, buffer: currentBufferTarget }));
          }
      });
      // WIP SWEEP Removed as per user request

      // Save any new scrap configurations asynchronously (disabled for test env to avoid 400 Bad Request)
      /*
      if (Object.keys(scrapUpdatesToSave).length > 0) {
          Promise.all(Object.keys(scrapUpdatesToSave).map(pId => {
              return client.from('plan').update({ scrap_details: scrapUpdatesToSave[pId] }).eq('id', pId);
          })).catch(e => console.error('Failed to save scrap details:', e));
      }
      */

      // ==========================================
      // 🧪 ЗАРЕЖДАНЕ НА АКТИВНИ ПРОБИ (R&D СЕРИИ)
      // ==========================================
      try {
          const activeProbi = activeProbiRes ? activeProbiRes.data : null;
          if (activeProbi && activeProbi.length > 0) {
              const probaIds = activeProbi.map(p => p.id);
              const [probaCompsRes, probaInvRes] = await Promise.all([
                  client.from('probi_components').select('*').in('proba_id', probaIds),
                  client.from('probi_inventory').select('*').in('proba_id', probaIds).then(r => r).catch(() => ({ data: [] }))
              ]);
              const probaComps = probaCompsRes ? probaCompsRes.data : null;
              const probaInvRows = (probaInvRes && !probaInvRes.error && Array.isArray(probaInvRes.data)) ? probaInvRes.data : [];

              if (probaComps && probaComps.length > 0) {
                  activeProbi.forEach(proba => {
                      const myComps = probaComps.filter(c => c.proba_id === proba.id);
                      const myProbaInv = {};
                      probaInvRows.forEach(pi => {
                          if (pi.proba_id === proba.id) {
                              const piKey = normalizeStr(pi.part_code) + '_' + normalizeStr(pi.operation);
                              myProbaInv[piKey] = (myProbaInv[piKey] || 0) + (parseFloat(pi.quantity) || 0);
                          }
                      });
                      let isUrgentProba = (proba.is_urgent === true || (proba.notes && proba.notes.includes('[СПЕШНА]')) || (proba.notes && proba.notes.toLowerCase().includes('спешн')));
                      let pKey = 'PROBA_' + proba.id;
                      let probaTarget = parseFloat(proba.target_qty) || 1;

                      // 1. Дървовидна разбивка (BOM Explosion) на детайлите за тази проба
                      let probaPartsMap = {};

                      function addOrUpdateProbaPart(code, name, isNew, customRoutes, target, depth, matCode, matNorm) {
                          let norm = normalizeStr(code);
                          if (!probaPartsMap[norm]) {
                              probaPartsMap[norm] = {
                                  code: code,
                                  name: name || namesMap[norm] || code,
                                  is_new: isNew,
                                  custom_routes: customRoutes || [],
                                  targetQty: 0,
                                  depth: depth,
                                  material_code: matCode,
                                  material_norm: matNorm
                              };
                          } else {
                              if (depth > probaPartsMap[norm].depth) probaPartsMap[norm].depth = depth;
                          }
                          probaPartsMap[norm].targetQty += target;
                      }

                      // Рекурсивно разгъване на цялото дърво на пробата
                      function expandProbaNode(parentCode, parentTarget, curDepth, visited = new Set()) {
                          let normP = normalizeStr(parentCode);
                          if (visited.has(normP)) return;
                          visited.add(normP);

                          // А) Потребителски под-детайли от конструктора (probi_components) за този родител
                          let customChildren = myComps.filter(c => c.parent_part_code && normalizeStr(c.parent_part_code) === normP);
                          customChildren.forEach(c => {
                              let mult = parseFloat(c.qty_per_unit) || 1;
                              let cTarget = parentTarget * mult;
                              let cCode = String(c.part_code).trim();
                              let isNew = c.is_new === true;
                              let customRoutes = (isNew && Array.isArray(c.custom_routes)) ? c.custom_routes : [];
                              addOrUpdateProbaPart(cCode, c.part_name, isNew, customRoutes, cTarget, curDepth + 1, c.material_code, c.material_norm);
                              expandProbaNode(cCode, cTarget, curDepth + 1, new Set(visited));
                          });

                          // Б) Стандартни BOM деца от базата за този родител
                          let bomChildren = globalBomData.filter(b => normalizeStr(b['ID Родител']) === normP);
                          bomChildren.forEach(ch => {
                              let childCode = String(ch['ID Компонент']).trim();
                              let childNorm = normalizeStr(childCode);
                              if (customChildren.some(c => normalizeStr(c.part_code) === childNorm)) return;

                              let childMult = parseFloat(ch['Количество']) || 1;
                              let childTarget = parentTarget * childMult;
                              let nomItem = globalNomData.find(n => normalizeStr(n['ID Детайл']) === childNorm);
                              let childRoutes = globalRoutesByDetail[childNorm] || [];

                              if (childRoutes.length > 0) {
                                  let childName = (nomItem && nomItem['Вътрешно име']) ? nomItem['Вътрешно име'] : (namesMap[childNorm] || childCode);
                                  addOrUpdateProbaPart(childCode, childName, false, [], childTarget, curDepth + 1, null, null);
                              }
                              expandProbaNode(childCode, childTarget, curDepth + 1, new Set(visited));
                          });
                      }

                      // Главни детайли на пробата (ако има дефиниран самят краен продукт с custom_routes, само без-родителните записи са корен, за да не се удвояват децата)
                      const hasSelfRootComp = myComps.some(c => normalizeStr(c.part_code) === normalizeStr(proba.name));
                      let rootComps = myComps.filter(c => {
                          if (!c.parent_part_code || c.parent_part_code.trim() === '') return true;
                          if (!hasSelfRootComp && normalizeStr(c.parent_part_code) === normalizeStr(proba.name)) return true;
                          return false;
                      });
                      rootComps.forEach(comp => {
                          let mult = parseFloat(comp.qty_per_unit) || 1;
                          let target = probaTarget * mult;
                          let pCode = String(comp.part_code).trim();
                          let isNew = comp.is_new === true;
                          let customRoutes = (isNew && Array.isArray(comp.custom_routes)) ? comp.custom_routes : [];
                          addOrUpdateProbaPart(pCode, comp.part_name, isNew, customRoutes, target, 0, comp.material_code, comp.material_norm);
                          expandProbaNode(pCode, target, 0);
                      });

                      // Помощна функция за маршрута на пробен детайл
                      function getProbaPartRoutes(partObj) {
                          if (!partObj) return [];
                          if (partObj.is_new && Array.isArray(partObj.custom_routes) && partObj.custom_routes.length > 0) {
                              return partObj.custom_routes.slice().sort((a, b) => (parseInt(a.op_num || a['№ Операция']) || 0) - (parseInt(b.op_num || b['№ Операция']) || 0));
                          }
                          return (globalRoutesByDetail[normalizeStr(partObj.code)] || []).slice().sort((a, b) => (parseInt(a['№ Операция'] || a.op_num) || 0) - (parseInt(b['№ Операция'] || b.op_num) || 0));
                      }

                      // 1.5. Събираме отчетите и брака за всички детайли в тази проба и компенсираме брака надолу по дървото
                      let opReportsByPart = {};
                      Object.keys(probaPartsMap).forEach(partNormKey => {
                          let partCode = probaPartsMap[partNormKey].code;
                          let partNorm = normalizeStr(partCode);
                          let opDoneMap = {};
                          let opAllDoneMap = {};
                          let opScrapMap = {};
                          let opTakenByMe = {};
                          let opTakenStartByMe = {};
                          let opInProgressAny = {};
                          let savedTotal = 0;

                          reportsRes.data.forEach(rep => {
                              if (String(rep['ID План'] || '').trim() === pKey &&
                                  normalizeStr(rep['ID Детайл']) === partNorm) {
                                  let opNorm = normalizeStr(rep['Операция']);
                                  let st = String(rep['Статус'] || '').trim();
                                  let qty = parseFloat(rep['Количество']) || 0;
                                  let opWorkerRaw = String(rep['Оператор'] || '').trim();
                                  let opWorkerLower = opWorkerRaw.toLowerCase();
                                  let isSavedSys = opWorkerLower.includes('система (спасен)');
                                  let isMyRow = (opWorkerRaw === String(currentOperator || '').trim());
                                  if (st === 'Отчетено' || st === 'Изпратено') {
                                      opAllDoneMap[opNorm] = (opAllDoneMap[opNorm] || 0) + qty;
                                      if (isSavedSys) {
                                          savedTotal += qty;
                                      } else {
                                          opDoneMap[opNorm] = (opDoneMap[opNorm] || 0) + qty;
                                          if (isMyRow && opTakenByMe[opNorm] === undefined) opTakenByMe[opNorm] = false;
                                      }
                                  } else if (st === 'Брак') {
                                      opScrapMap[opNorm] = (opScrapMap[opNorm] || 0) + qty;
                                      if (isMyRow && opTakenByMe[opNorm] === undefined) opTakenByMe[opNorm] = false;
                                  } else if (st === 'Прекъсната' || st === 'Авто-приключена' || st === 'Авто приключена') {
                                      if (isMyRow && opTakenByMe[opNorm] === undefined) opTakenByMe[opNorm] = false;
                                  } else if (st === 'Започната') {
                                      opInProgressAny[opNorm] = (opInProgressAny[opNorm] || 0) + qty;
                                      if (isMyRow && opTakenByMe[opNorm] === undefined) {
                                          opTakenByMe[opNorm] = true;
                                          opTakenStartByMe[opNorm] = rep['Време Старт'] || rep['Дата'] || new Date().toISOString();
                                      }
                                  }
                              }
                          });

                          opReportsByPart[partNormKey] = {
                              opDoneMap,
                              opAllDoneMap,
                              opScrapMap,
                              opTakenByMe,
                              opTakenStartByMe,
                              opInProgressAny,
                              savedTotal
                          };
                      });

                      // Разпространяваме брака отгоре-надолу (родител -> дете -> внук), освен за изрично спасените бройки (СИСТЕМА (Спасен))
                      let partCodesTopDown = Object.keys(probaPartsMap).sort((a, b) => (probaPartsMap[a].depth || 0) - (probaPartsMap[b].depth || 0));
                      let remainingSavedCredit = {};
                      Object.keys(opReportsByPart).forEach(k => {
                          remainingSavedCredit[k] = opReportsByPart[k].savedTotal || 0;
                      });
                      let extraDemandForPart = {};

                      partCodesTopDown.forEach(pNorm => {
                          let pObj = probaPartsMap[pNorm];
                          let pRoutes = getProbaPartRoutes(pObj);
                          let pRep = opReportsByPart[pNorm] || { opScrapMap: {} };
                          let pExtraAbove = extraDemandForPart[pNorm] || 0;

                          let directKids = [];
                          myComps.filter(c => c.parent_part_code && normalizeStr(c.parent_part_code) === pNorm).forEach(c => {
                              directKids.push({
                                  cNorm: normalizeStr(c.part_code),
                                  mult: parseFloat(c.qty_per_unit) || 1,
                                  opNum: 0
                              });
                          });
                          globalBomData.filter(b => normalizeStr(b['ID Родител']) === pNorm).forEach(b => {
                              let cNorm = normalizeStr(b['ID Компонент']);
                              if (!directKids.some(dk => dk.cNorm === cNorm)) {
                                  directKids.push({
                                      cNorm: cNorm,
                                      mult: parseFloat(b['Количество']) || 1,
                                      opNum: b['Влага се на Оп. №'] ? (parseFloat(b['Влага се на Оп. №']) || 0) : 0
                                  });
                              }
                          });

                          directKids.forEach(kid => {
                              if (!probaPartsMap[kid.cNorm]) return;
                              let cOpIdx = 0;
                              if (kid.opNum > 0 && pRoutes.length > 0) {
                                  let foundIdx = pRoutes.findIndex(r => (parseInt(r['№ Операция'] || r.op_num) || 0) === kid.opNum);
                                  if (foundIdx >= 0) cOpIdx = foundIdx;
                              }
                              let scrapConsumingChild = 0;
                              if (pRoutes.length > 0) {
                                  for (let k = cOpIdx; k < pRoutes.length; k++) {
                                      let rOpNorm = normalizeStr(pRoutes[k]['Име на операция'] || pRoutes[k].op_name);
                                      scrapConsumingChild += (pRep.opScrapMap[rOpNorm] || 0);
                                  }
                              }
                              let grossExtra = (pExtraAbove + scrapConsumingChild) * kid.mult;
                              if (grossExtra <= 0) return;
                              let savedCred = Math.min(grossExtra, remainingSavedCredit[kid.cNorm] || 0);
                              if (savedCred > 0) remainingSavedCredit[kid.cNorm] -= savedCred;
                              let netExtra = grossExtra - savedCred;
                              if (netExtra > 0) {
                                  extraDemandForPart[kid.cNorm] = (extraDemandForPart[kid.cNorm] || 0) + netExtra;
                              }
                          });
                      });

                      Object.keys(extraDemandForPart).forEach(pNorm => {
                          if (probaPartsMap[pNorm]) {
                              probaPartsMap[pNorm].targetQty += extraDemandForPart[pNorm];
                          }
                      });

                      // Подреждаме детайлите по дълбочина: най-дълбоките първични заготовки първо
                      let partCodesSorted = Object.keys(probaPartsMap).sort((a, b) => (probaPartsMap[b].depth || 0) - (probaPartsMap[a].depth || 0));

                      // 2. Генериране на задачите за всяка операция с прецизна проверка на предходна операция и BOM
                      partCodesSorted.forEach(partNormKey => {
                          let partObj = probaPartsMap[partNormKey];
                          let partCode = partObj.code;
                          let partName = partObj.name;
                          let totalTarget = partObj.targetQty;

                          let compRoutes = getProbaPartRoutes(partObj);

                          if (compRoutes.length === 0) return;

                          let partRepInfo = opReportsByPart[partNormKey] || {
                              opDoneMap: {},
                              opAllDoneMap: {},
                              opScrapMap: {},
                              opTakenByMe: {},
                              opInProgressAny: {}
                          };
                          let opDoneMap = partRepInfo.opDoneMap;
                          let opScrapMap = partRepInfo.opScrapMap;
                          let opTakenByMe = partRepInfo.opTakenByMe;
                          let opTakenStartByMe = partRepInfo.opTakenStartByMe || {};
                          let opInProgressAny = partRepInfo.opInProgressAny;

                          compRoutes.forEach((route, rIdx) => {
                              let opNum = parseInt(route['№ Операция'] || route.op_num) || ((rIdx + 1) * 10);
                              let opName = String(route['Име на операция'] || route.op_name).trim();
                              let opNameNorm = normalizeStr(opName);
                              let machName = String(route['Машина'] || route.machine || '').trim();

                              // Бракът на следващи операции (k > rIdx) изисква предходните операции да изработят нови бройки
                              let downstreamScrapAfterThisOp = 0;
                              for (let k = rIdx + 1; k < compRoutes.length; k++) {
                                  let nextROpNorm = normalizeStr(compRoutes[k]['Име на операция'] || compRoutes[k].op_name);
                                  downstreamScrapAfterThisOp += (opScrapMap[nextROpNorm] || 0);
                              }
                              let effectiveOpTarget = totalTarget + downstreamScrapAfterThisOp;

                              let doneQty = opDoneMap[opNameNorm] || 0;
                              let isTaken = opTakenByMe[opNameNorm] === true;
                              let shortage = Math.max(0, effectiveOpTarget - doneQty);

                              if (shortage > 0 || isTaken) {
                                  let matchMachine = false;
                                  if (!currentMachine || currentMachine.trim() === "" || isTaken) {
                                      matchMachine = true;
                                  } else {
                                      let selectedMachines = currentMachine.split(',').map(m => normalizeStr(m)).filter(Boolean);
                                      let currentTaskMachines = machName.split(',').map(m => normalizeStr(m)).filter(Boolean);
                                      matchMachine = selectedMachines.some(sm => currentTaskMachines.includes(sm));
                                  }

                                  if (matchMachine) {
                                      let nextOpStr = (rIdx < compRoutes.length - 1) ? String(compRoutes[rIdx + 1]['Име на операция'] || compRoutes[rIdx + 1].op_name).trim() : 'Готово';
                                      let taskKey = normalizeStr(machName) + '_' + normalizeStr(partCode) + '_' + opNum;
                                      let manualPriority = taskPrioritiesMap[taskKey] !== undefined ? taskPrioritiesMap[taskKey] : null;

                                      let hasLimit = false;
                                      let maxAllowed = shortage;
                                      let blockingReasons = [];
                                      let itemsToFetch = [];

                                      // 1. Проверка на ПРЕДХОДНА ОПЕРАЦИЯ в рамките на същия детайл
                                      if (rIdx > 0) {
                                          hasLimit = true;
                                          let prevRoute = compRoutes[rIdx - 1];
                                          let prevOpName = String(prevRoute['Име на операция'] || prevRoute.op_name).trim();
                                          let prevOpNorm = normalizeStr(prevOpName);
                                          let donePrev = opDoneMap[prevOpNorm] || 0;
                                          let alreadyClaimedOrDoneThis = doneQty + (opScrapMap[opNameNorm] || 0) + (opInProgressAny[opNameNorm] || 0);
                                          let availFromPrev = Math.max(0, donePrev - alreadyClaimedOrDoneThis);

                                          if (availFromPrev < maxAllowed) maxAllowed = availFromPrev;
                                          if (availFromPrev <= 0) {
                                              blockingReasons.push(`Липсва наличност на предходна операция (${prevOpName})`);
                                          }
                                      }

                                      // 2. Проверка за ВЛАГАНИ КОМПОНЕНТИ (BOM) на тази операция
                                      let myChildren = [];
                                      // А) Стандартни деца от BOM таблицата
                                      globalBomData.filter(b => normalizeStr(b['ID Родител']) === normalizeStr(partCode)).forEach(b => {
                                          myChildren.push({
                                              code: String(b['ID Компонент']).trim(),
                                              qty: parseFloat(b['Количество']) || 1,
                                              opNum: b['Влага се на Оп. №'] ? parseFloat(b['Влага се на Оп. №']) : 0,
                                              isCustom: false
                                          });
                                      });
                                      // Б) Деца от конструктора на пробата (probi_components)
                                      myComps.filter(c => c.parent_part_code && normalizeStr(c.parent_part_code) === normalizeStr(partCode)).forEach(c => {
                                          let cNorm = normalizeStr(c.part_code);
                                          if (!myChildren.some(existing => normalizeStr(existing.code) === cNorm)) {
                                              myChildren.push({
                                                  code: String(c.part_code).trim(),
                                                  qty: parseFloat(c.qty_per_unit) || 1,
                                                  opNum: 0,
                                                  isCustom: true
                                              });
                                          }
                                      });

                                      let relevantChildren = myChildren.filter(c => {
                                          if (c.opNum > 0) return c.opNum === opNum;
                                          return (rIdx === 0);
                                      });

                                      if (relevantChildren.length > 0) {
                                          hasLimit = true;
                                          let minSets = Infinity;
                                          relevantChildren.forEach(child => {
                                              let cCode = child.code;
                                              let cNorm = normalizeStr(cCode);
                                              let cMult = child.qty;

                                              // Търсим дали този компонент се произвежда за тази проба
                                              let probaChildDone = 0;
                                              let childPartObj = probaPartsMap[cNorm];
                                              let cRoutes = [];
                                              if (childPartObj && childPartObj.is_new && Array.isArray(childPartObj.custom_routes) && childPartObj.custom_routes.length > 0) {
                                                  cRoutes = childPartObj.custom_routes.slice().sort((a, b) => (parseInt(a.op_num || a['№ Операция']) || 0) - (parseInt(b.op_num || b['№ Операция']) || 0));
                                              } else {
                                                  cRoutes = (globalRoutesByDetail[cNorm] || []).slice().sort((a, b) => (parseInt(a['№ Операция'] || a.op_num) || 0) - (parseInt(b['№ Операция'] || b.op_num) || 0));
                                              }

                                              if (cRoutes.length > 0) {
                                                  let lastCOp = normalizeStr(cRoutes[cRoutes.length - 1]['Име на операция'] || cRoutes[cRoutes.length - 1].op_name);
                                                  reportsRes.data.forEach(rep => {
                                                      if (String(rep['ID План'] || '').trim() === pKey &&
                                                          normalizeStr(rep['ID Детайл']) === cNorm &&
                                                          normalizeStr(rep['Операция']) === lastCOp &&
                                                          (rep['Статус'] === 'Отчетено' || rep['Статус'] === 'Изпратено') &&
                                                          String(rep['Оператор'] || '').trim().toLowerCase() !== 'система (спасен)') {
                                                          probaChildDone += (parseFloat(rep['Количество']) || 0);
                                                      }
                                                  });
                                              }

                                              let skladAvail = getSkladQty(cCode);
                                              // Пробите са напълно изолирани от общия сериен склад (inventory) — четат само от Склад Проби (probi_inventory / отчети по пробата) + Склад Материали (sklad)
                                              const probiReadyKey = cNorm + '_готов продукт';
                                              const otchetiRemaining = Math.max(0, probaChildDone - ((doneQty + (opScrapMap[opNameNorm] || 0)) * cMult));
                                              let probaChildAvail = 0;
                                              if (cRoutes.length > 0) {
                                                  // Детайл с маршрут е готов за родителя САМО до нивото на отчетената му последна операция (предпазва от преждевременно отключване след междинна операция)
                                                  probaChildAvail = Object.prototype.hasOwnProperty.call(myProbaInv, probiReadyKey)
                                                      ? Math.min(otchetiRemaining, Math.max(0, myProbaInv[probiReadyKey]))
                                                      : otchetiRemaining;
                                              } else if (Object.prototype.hasOwnProperty.call(myProbaInv, probiReadyKey)) {
                                                  probaChildAvail = Math.max(0, myProbaInv[probiReadyKey]);
                                              }

                                              let totalChildAvail = probaChildAvail + skladAvail;
                                              let sets = Math.floor((totalChildAvail / cMult) + 1e-9);
                                              if (sets < minSets) minSets = sets;
                                              if (sets < shortage) {
                                                  blockingReasons.push(`${cCode} (${totalChildAvail} налични)`);
                                              }

                                              let nomItem = globalNomData.find(n => normalizeStr(n['ID Детайл']) === cNorm);
                                              let type = nomItem ? normalizeStr(nomItem['Тип']) : '';
                                              let locParts = [];
                                              if (probaChildAvail > 0) locParts.push(`${probaChildAvail}бр. в Склад Проби`);
                                              if (skladAvail > 0) locParts.push(`${skladAvail}бр. в Склад Материали`);
                                              if (locParts.length === 0) locParts.push(`0бр. налични`);

                                              itemsToFetch.push({
                                                  code: cCode,
                                                  qty: cMult,
                                                  loc: locParts.join(' / '),
                                                  type: type,
                                                  avail: totalChildAvail,
                                                  sets: sets
                                              });
                                          });

                                          if (minSets < maxAllowed) maxAllowed = minSets;
                                      }

                                      // 3. Ако е първа операция, проверяваме и описваме заготовката/суровината за взимане (само от Склад Материали, без общия inventory)
                                      if (rIdx === 0) {
                                          let probaChildSet = new Set(myChildren.map(mc => normalizeStr(mc.code)));
                                          let blankInfo = getNomParentBlankInfo(partCode, probaChildSet, partObj.material_code, partObj.material_norm, { excludeGeneralInventory: true });
                                          if (blankInfo) {
                                              hasLimit = true;
                                              if (blankInfo.sets < maxAllowed) maxAllowed = blankInfo.sets;
                                              if (blankInfo.sets < shortage) {
                                                  blockingReasons.push(`${blankInfo.rawCode} (${blankInfo.avail} налични)`);
                                              }
                                              itemsToFetch.push({
                                                  code: blankInfo.rawCode,
                                                  qty: blankInfo.qty,
                                                  loc: blankInfo.loc,
                                                  type: 'материал',
                                                  avail: blankInfo.avail,
                                                  sets: blankInfo.sets
                                              });
                                          }
                                      }

                                      if (maxAllowed < 0) maxAllowed = 0;
                                      let isBlocked = hasLimit && maxAllowed <= 0;
                                      let safeCode = normalizeStr(partCode).replace(/[^a-zA-Z0-9а-яА-Я_]/g, ch => '_' + ch.charCodeAt(0).toString(36));
                                      let probaTaskId = `proba_${proba.id}_${safeCode}_${opNum}`;
                                      let probaStartedAt = null;
                                      if (isTaken) {
                                          probaStartedAt = window['startTime_' + probaTaskId] || opTakenStartByMe[opNameNorm] || new Date().toISOString();
                                          window['startTime_' + probaTaskId] = probaStartedAt;
                                      }

                                      let probaTaskNotes = (proba.notes ? proba.notes.replace(/\[СПЕШНА\]/gi, '').trim() : '');
                                      globalTasks.push({
                                          isProba: true,
                                          notes: probaTaskNotes,
                                          isUrgent: isUrgentProba,
                                          probaId: proba.id,
                                          probaName: proba.name,
                                          partDepth: partObj.depth || 0,
                                          manualPriority: manualPriority,
                                          id: probaTaskId,
                                          startedAt: probaStartedAt,
                                          plan_id: pKey,
                                          plan_name: `🧪 ПРОБА: ${proba.name}`,
                                          name: partCode,
                                          internalName: partName,
                                          op: opName,
                                          opNum: opNum,
                                          next_op: nextOpStr,
                                          machine: machName,
                                          drawing_link: route['Линк към чертеж'] || route.drawing_link || '',
                                          sop_link: route['Линк към СОП'] || route.sop_link || '',
                                          desc: route['Описание'] || route.desc || `Пробен детайл за: ${proba.name}`,
                                          type: "ПРОБА",
                                          dropoff: route['Инструкция за оставяне'] || route.dropoff || 'Зона Проби',
                                          defaultQty: (hasLimit && maxAllowed > 0) ? Math.min(shortage, maxAllowed) : shortage,
                                          maxAllowed: maxAllowed,
                                          realMaxAllowed: maxAllowed,
                                          hasLimit: hasLimit,
                                          isBlocked: isBlocked,
                                          blockingReasons: blockingReasons,
                                          totalNeed: effectiveOpTarget,
                                          pureQty: shortage,
                                          scrapAllowance: 0,
                                          totalDone: doneQty,
                                          totalScrapped: opScrapMap[opNameNorm] || 0,
                                          isTaken: isTaken,
                                          isGreenCard: false,
                                          globalGrossAtLoad: 0,
                                          globalScrapAtLoad: 0,
                                          itemsToFetch: itemsToFetch
                                      });
                                  }
                              }
                          });
                      });
                  });
              }
          }
      } catch (errProbaLoad) {
          console.warn("Грешка при зареждане на проби:", errProbaLoad);
      }
      function getCardTier(t) {
          let hasManualPrio = (t.manualPriority !== null && t.manualPriority !== undefined && t.manualPriority <= 10);
          let isUrgentProba = (t.isProba && (t.isUrgent === true || hasManualPrio));
          if (hasManualPrio || isUrgentProba) return 1;
          if (!t.isProba && !t.isGreenCard && t.plan_name !== "БУФЕРИ" && t.plan_name !== "СВРЪХПРОИЗВОДСТВО" && t.plan_id !== "СВРЪХПРОИЗВОДСТВО") return 2;
          if (t.isProba) return 3;
          if (t.isGreenCard || t.plan_name === "БУФЕРИ") return 4;
          return 5;
      }
      globalTasks.sort((a, b) => {
          // 1. РџРѕРµС‚РёС‚Рµ РѕС‚ РѕРїРµСЂР°С‚РѕСЂР° Р·Р°РґР°С‡Рё (РІ РїСЂРѕС†РµСЃ РЅР° СЂР°Р±РѕС‚Р°) РІРёРЅР°РіРё РѕСЃС‚Р°РІР°С‚ РЅР°Р№-РѕС‚РіРѕСЂРµ
          if (a.isTaken !== b.isTaken) return a.isTaken ? -1 : 1;

          // 2. РЎРўР РћР“Рђ Р™Р•Р РђР РҐРРЇ РџРћ РљРђРўР•Р“РћР РР:
          //    Tier 1: РЎРРќР РљРђР РўР (РњРµСЃРµС‡РµРЅ РїР»Р°РЅ / Р РµРґРѕРІРЅРѕ РїСЂРѕРёР·РІРѕРґСЃС‚РІРѕ)
          //    Tier 2: Р›РР›РђР’Р РљРђР РўР (РџСЂРѕР±Рё)
          //    Tier 3: Р—Р•Р›Р•РќР РљРђР РўР (Р‘СѓС„РµСЂРё)
          //    Tier 4: РЎРІСЂСЉС…РїСЂРѕРёР·РІРѕРґСЃС‚РІРѕ
          let tierA = getCardTier(a);
          let tierB = getCardTier(b);
          if (tierA !== tierB) return tierA - tierB;

          // 3. Р СЉС‡РµРЅ РїСЂРёРѕСЂРёС‚РµС‚ РѕС‚ РўР°Р±Р»РѕС‚Рѕ РїРѕ РјР°С€РёРЅРё (РІ СЂР°РјРєРёС‚Рµ РЅР° СЃСЉС‰Р°С‚Р° РєР°С‚РµРіРѕСЂРёСЏ)
          let aPrio = (a.manualPriority !== null && a.manualPriority !== undefined && a.manualPriority <= 10) ? a.manualPriority : 9999;
          let bPrio = (b.manualPriority !== null && b.manualPriority !== undefined && b.manualPriority <= 10) ? b.manualPriority : 9999;
          if (aPrio !== bPrio) return aPrio - bPrio;

          // 4. РЎРІРѕР±РѕРґРЅРёС‚Рµ Р·Р°РґР°С‡Рё РїСЂРµРґРё Р±Р»РѕРєРёСЂР°РЅРёС‚Рµ (РІ СЂР°РјРєРёС‚Рµ РЅР° СЃСЉС‰Р°С‚Р° РєР°С‚РµРіРѕСЂРёСЏ)
          let aBlocked = (a.hasLimit && Number(a.maxAllowed) <= 0);
          let bBlocked = (b.hasLimit && Number(b.maxAllowed) <= 0);
          if (aBlocked !== bBlocked) return aBlocked ? 1 : -1;

          // 5. Р—Р° Р»РёР»Р°РІРёС‚Рµ РєР°СЂС‚Рё (РџСЂРѕР±Рё): РїРѕРґСЂРµР¶РґР°РЅРµ РїРѕ РџСЂРѕР±Р° ID, РґСЉР»Р±РѕС‡РёРЅР° РЅР° РґРµС‚Р°Р№Р»Р° (РЅР°Р№-РґСЉР»Р±РѕРєРёС‚Рµ РїСЉСЂРІРѕ) Рё РѕРїРµСЂР°С†РёСЏ
          if (a.isProba && b.isProba) {
              if (a.probaId !== b.probaId) return a.probaId - b.probaId;
              let depthA = a.partDepth || 0;
              let depthB = b.partDepth || 0;
              if (depthA !== depthB) return depthB - depthA;
              if (a.name !== b.name) return a.name.localeCompare(b.name);
              return (a.opNum || 0) - (b.opNum || 0);
          }

          // 6. Р—Р° СЃРёРЅРёС‚Рµ РєР°СЂС‚Рё: РїРѕРґСЂРµР¶РґР°РЅРµ РїРѕ РЅР°Р№-СЂР°РЅРµРЅ РјРµСЃРµС‡РµРЅ РїР»Р°РЅ Рё РЅР°РІР°РєСЃРІР°РЅРµ РЅР° Р±СЂР°Рє
          let getWeight = (t) => {
              let baseWeight = 0;
              if (t.plan_name && groupEarliestId[t.plan_name]) {
                  baseWeight = groupEarliestId[t.plan_name];
              } else if (t.plan_id) {
                  let ids = String(t.plan_id).split(',');
                  for (let id of ids) {
                      let trimmed = id.trim();
                      if (groupEarliestId[trimmed]) {
                          baseWeight = groupEarliestId[trimmed];
                          break;
                      } else if (!isNaN(parseInt(trimmed))) {
                          baseWeight = parseInt(trimmed);
                          break;
                      }
                  }
              }
              if (t.pureQty <= 0 && t.scrapAllowance > 0) {
                  baseWeight += 5000000;
              }
              return baseWeight;
          };
          let aPlanWeight = getWeight(a);
          let bPlanWeight = getWeight(b);
          if (aPlanWeight !== bPlanWeight) return aPlanWeight - bPlanWeight;

          return (a.opNum || 0) - (b.opNum || 0);
      });

      // AUTO-CLOSE DANGLING TASKS
      let shouldAlert = false;
      
      if (activeTaskId !== null && activeTaskId !== undefined && !window._isClaimingTask) {
          let currentlyActive = globalTasks.find(t => t.id === activeTaskId);
          if (!currentlyActive && prevActiveTask) {
              currentlyActive = globalTasks.find(t =>
                  t.isTaken &&
                  normalizeStr(t.name) === normalizeStr(prevActiveTask.name) &&
                  normalizeStr(t.op) === normalizeStr(prevActiveTask.op)
              );
              if (currentlyActive) {
                  activeTaskId = currentlyActive.id;
              }
          }
          if (!currentlyActive && !(prevActiveTask && prevActiveTask.isEmergencyReconcile)) {
              if (prevActiveTask && reportsRes && Array.isArray(reportsRes.data)) {
                  const prevNameNorm = normalizeStr(prevActiveTask.name);
                  const prevOpNorm = normalizeStr(prevActiveTask.op);
                  const curOpNorm = normalizeStr(currentOperator);
                  const startedMs = prevActiveTask.startedAt ? window.parseSafeUtcDate(prevActiveTask.startedAt).getTime() : 0;
                  const finishedByOther = reportsRes.data.some(r => {
                      const st = String(r['Статус'] || '').trim();
                      if (st !== 'Отчетено' && st !== 'Брак') return false;
                      const repOperatorNorm = normalizeStr(r['Оператор']);
                      if (!repOperatorNorm || repOperatorNorm === curOpNorm || repOperatorNorm.startsWith('система')) return false;
                      if (normalizeStr(r['ID Детайл']) !== prevNameNorm || normalizeStr(r['Операция']) !== prevOpNorm) return false;
                      const repMs = r['Дата'] ? window.parseSafeUtcDate(r['Дата']).getTime() : 0;
                      return !startedMs || !repMs || repMs >= (startedMs - 5000);
                  });
                  if (finishedByOther) {
                      shouldAlert = true;
                  }
              }
              activeTaskId = null;
          }
      }

      // Ако поета задача ('Започната') вече няма оставаща нужда (напр. родителят е заприходен в склада или друг я е приключил),
      // я затваряме чисто в otcheti като 'Авто-приключена', за да не остава висяща в Монитора и Напомнянията.
      const insertsAutoClose = [];
      window._autoClosedDanglingSet = window._autoClosedDanglingSet || new Set();
      let offlinePendingList = [];
      try { offlinePendingList = JSON.parse(localStorage.getItem('offlineReportsQueue') || '[]'); } catch (e) {}

      if (navigator.onLine && !window._isClaimingTask && Array.isArray(plansRes && plansRes.data) && plansRes.data.length > 0) {
          activeDangling.forEach(r => {
              const code = normalizeStr(r['ID Детайл']);
              const op = normalizeStr(r['Операция']);
              const rawPlanStr = String(r['ID План'] || '').trim();
              const isProbaRow = rawPlanStr.startsWith('PROBA_');
              const isBufferRow = !isProbaRow && (!rawPlanStr || rawPlanStr.toLowerCase() === 'null' || rawPlanStr === 'БУФЕРИ');
              const foundInGlobal = globalTasks.some(t => {
                  if (!t.isTaken || normalizeStr(t.name) !== code || normalizeStr(t.op) !== op) return false;
                  if (isProbaRow) return t.isProba && String(t.plan_id || '').trim() === rawPlanStr;
                  if (isBufferRow) return t.isGreenCard;
                  return !t.isProba && !t.isGreenCard;
              });
              if (foundInGlobal) return;

              const hasOfflinePending = offlinePendingList.some(q =>
                  Array.isArray(q.inserts) && q.inserts[0] &&
                  normalizeStr(q.inserts[0]['ID Детайл']) === code &&
                  normalizeStr(q.inserts[0]['Операция']) === op
              );
              if (hasOfflinePending) return;

              if (isProbaRow && activeProbiRes && activeProbiRes.error) return;

              const startRef = String(r['Време Старт'] || r['Дата'] || '');
              const dKey = `${rawPlanStr}___${code}___${op}___${startRef}`;
              if (window._autoClosedDanglingSet.has(dKey)) return;

              const startMs = startRef ? window.parseSafeUtcDate(startRef).getTime() : 0;
              if (startMs && (Date.now() - startMs) < 3000) return;

              window._autoClosedDanglingSet.add(dKey);
              insertsAutoClose.push({
                  "ID План": r['ID План'] || null,
                  "ID Детайл": r['ID Детайл'],
                  "Оператор": String(currentOperator || '').trim(),
                  "Количество": 0,
                  "Операция": r['Операция'],
                  "Статус": "Авто-приключена",
                  "Дата": new Date().toISOString(),
                  "Време Старт": r['Време Старт'] || r['Дата'] || new Date().toISOString()
              });
          });
      }

      if (insertsAutoClose.length > 0) {
          client.from('otcheti').insert(insertsAutoClose).then(res => {
              if (res && res.error) console.warn('Auto-close dangling Започната error:', res.error);
          });
      }
      
      if (shouldAlert) {
          Swal.fire('Задачата е изпълнена', 'Някой друг току-що завърши тази задача!', 'info');
      }

      // Зареждане на извънредни задачи за доотчитане на дефицит (независими от месечния план)
      let emergencyReconcileTasks = [];
      try {
          const mReqs = pendingMatReqRes ? pendingMatReqRes.data : null;

          if (mReqs && mReqs.length > 0) {
              if (typeof window.promoteReadyParentBarriersFromPending === 'function') {
                  await window.promoteReadyParentBarriersFromPending(mReqs);
              }
              mReqs.forEach(req => {
                  let tObj = {};
                  try { tObj = JSON.parse(req.notes || '{}'); } catch(e) {}
                  if (!tObj || tObj.type !== 'discrepancy') return;

                  const tPhase = tObj.phase || 'standard';
                  if (tPhase === 'spot_audit_pending' || tPhase === 'over_reporting_detected' || tPhase === 'waiting_sibling_branches') return;

                  let tMachine = tObj.target_machine || req.target_machine || '';
                  if (!machineMatchesTarget(currentMachine, tMachine)) return;

                  const isMachineTarget = Boolean(tMachine && tMachine !== 'Склад' && tMachine !== 'Склад Материали');
                  const tPart = tObj.target_part || req.target_part || req.part_name;
                  const tOpName = tObj.target_op_name || req.target_op_name || req.op_name;
                  const tOpNum = tObj.target_op_num || req.target_op_num || '';

                  // При стандартно разминаване показваме оранжевата карта, ако нормалната синя/зелена задача вече я няма (напр. планът 10/10 е изпълнен)
                  const hasActiveNormalTask = globalTasks.some(gt => {
                      if (!gt || gt.isBlocked) return false;
                      const pNorm = normalizeStr(tPart);
                      const partMatch = normalizeStr(gt.name) === pNorm || (gt.internalName && normalizeStr(gt.internalName) === pNorm);
                      if (!partMatch) return false;
                      const gtOpNum = String(gt.opNum || '').trim();
                      const reqOpNumStr = String(tOpNum || '').trim();
                      const opMatch = (reqOpNumStr && gtOpNum === reqOpNumStr) || (tOpName && normalizeStr(gt.op) === normalizeStr(tOpName));
                      return opMatch && (!gt.machine || machineMatchesTarget(tMachine, gt.machine));
                  });

                  if (tPhase === 'reconciliation_cascade' || (isMachineTarget && !hasActiveNormalTask)) {
                      const missQty = parseFloat(tObj.missing_qty) || 1;
                      emergencyReconcileTasks.push({
                          id: 'reconcile_task_' + req.id,
                          realReqId: req.id,
                          isEmergencyReconcile: true,
                          name: tPart,
                          op: tOpName,
                          opNum: tOpNum,
                          machine: tMachine,
                          targetQty: missQty,
                          missingQty: missQty,
                          reportedBy: req.operator || 'Колега',
                          plan_name: 'ДООТЧИТАНЕ НА ДЕФИЦИТ',
                          isBlocked: false,
                          hasLimit: false
                      });
                  }
              });
          }
      } catch(e) {
          console.warn('Error loading emergency reconcile requests:', e);
      }

      window.globalEmergencyReconcileTasks = emergencyReconcileTasks;

      // Възстановяваме активната поета задача (напр. след презареждане) и предпазваме от случайно изхвърляне от таб "Поети задачи"
      let takenTasksList = globalTasks.filter(t => t.isTaken);
      let takenCount = takenTasksList.length;
      if (takenCount > 0 && (!activeTaskId || !takenTasksList.some(t => t.id === activeTaskId))) {
          activeTaskId = takenTasksList[0].id;
      } else if (takenCount === 0 && !window._isClaimingTask) {
          activeTaskId = null;
      }
      let didSwitchFilter = false;
      if (currentTaskFilter === 'taken' && takenCount === 0 && !activeTaskId && !window._isClaimingTask) {
          setTaskFilter('ready');
          didSwitchFilter = true;
      } else if (!window._hasCompletedInitialTerminalLoad && !isSilent && !forceRefresh && takenCount > 0 && currentTaskFilter === 'ready') {
          setTaskFilter('taken');
          didSwitchFilter = true;
      }
      window._hasCompletedInitialTerminalLoad = true;

      if (!didSwitchFilter) {
          renderTasks(globalTasks);
      }
      if (typeof trackBlockedToReadyTransitions === 'function') {
          trackBlockedToReadyTransitions(globalTasks);
      }
      if (typeof initUnblockedRealtimeWatcher === 'function') {
          initUnblockedRealtimeWatcher();
      }
      if (typeof checkPendingSpotAudits === 'function') {
          checkPendingSpotAudits();
      }
      if (typeof checkIdleWorkerReminder === 'function') {
          checkIdleWorkerReminder();
      }
  } catch (err) {
      console.error(err);
      const hasRenderedTasks = Boolean(window._hasCompletedInitialTerminalLoad);
      if (!isSilent && !hasRenderedTasks) {
          const cont = document.getElementById('tasksContainer');
          if (cont) cont.innerHTML = '<div style="text-align:center; padding: 40px; color:#ef4444; font-weight:bold;">❌ Грешка:<br>' + escapeHtml(err && err.message ? err.message : String(err)) + '</div>';
      } else if (!isSilent && typeof Swal !== 'undefined' && !Swal.isVisible()) {
          Swal.fire({ toast: true, position: 'top', icon: 'warning', title: 'Временна грешка при връзката. Текущият екран е запазен.', timer: 2500, showConfirmButton: false });
      }
  }
  } finally {
      if (window._activeLoadTasksToken === myLoadSeq) {
          window._isTerminalTasksLoading = false;
      }
  }
}

let currentRenderedTasksMap = {};

function renderTasks(tasks) {
  var container = document.getElementById('tasksContainer');
  if (!container) return;

  currentRenderedTasksMap = {};

  window._draftQtyValues = window._draftQtyValues || {};
  window._draftReconcileValues = window._draftReconcileValues || {};
  let focusedQtyId = null;
  let focusedSelStart = null;
  let focusedSelEnd = null;
  const curActiveEl = document.activeElement;
  if (curActiveEl && curActiveEl.id && (curActiveEl.id.startsWith('qty_') || curActiveEl.id.startsWith('reconcile_qty_'))) {
      focusedQtyId = curActiveEl.id;
      try {
          focusedSelStart = curActiveEl.selectionStart;
          focusedSelEnd = curActiveEl.selectionEnd;
      } catch (e) {}
  }
  const liveReconcileList = Array.isArray(window.globalEmergencyReconcileTasks) ? window.globalEmergencyReconcileTasks : [];
  container.querySelectorAll('input[id^="reconcile_qty_"]').forEach(inp => {
      const rId = inp.id.slice(14);
      const stillPending = liveReconcileList.some(rt => String(rt.realReqId) === rId);
      if (stillPending && inp.value !== '') {
          window._draftReconcileValues[rId] = inp.value;
      } else {
          delete window._draftReconcileValues[rId];
      }
  });
  const liveTasksList = Array.isArray(tasks) ? tasks : [];
  liveTasksList.forEach(t => {
      if (t && t.id !== undefined && t.id !== null) {
          currentRenderedTasksMap[String(t.id)] = t;
      }
  });
  container.querySelectorAll('input[id^="qty_"]').forEach(inp => {
      const tId = inp.id.slice(4);
      const taskObj = liveTasksList.find(t => String(t.id) === tId);
      const isStillTaken = Boolean(taskObj && (taskObj.isTaken || (typeof activeTaskId !== 'undefined' && taskObj.id === activeTaskId)));
      if (isStillTaken && inp.value !== '') {
          window._draftQtyValues[tId] = inp.value;
      } else {
          delete window._draftQtyValues[tId];
      }
  });
  
  let visibleTasks = tasks;

  // Bulletproof safeguard for edge cases
  visibleTasks.forEach(t => {
      if (t.hasLimit && Number(t.maxAllowed) <= 0) {
          t.isBlocked = true;
          if (!t.blockingReasons) t.blockingReasons = [];
          if (t.blockingReasons.length === 0) t.blockingReasons.push('Наличност: 0');
      }
  });

  let filteredTasks = visibleTasks;
  if (currentTaskFilter === 'ready') filteredTasks = visibleTasks.filter(t => !t.isBlocked);
  else if (currentTaskFilter === 'taken') filteredTasks = visibleTasks.filter(t => t.isTaken);

  // Извънредни карти за доотчитане: показват се най-отгоре на свободните/всички задачи
  if (currentTaskFilter !== 'taken' && window.globalEmergencyReconcileTasks && window.globalEmergencyReconcileTasks.length > 0) {
      filteredTasks = [...window.globalEmergencyReconcileTasks, ...filteredTasks];
  }

  if(filteredTasks.length === 0) { 
      if (currentTaskFilter === 'taken') {
          container.innerHTML = `
            <div style="text-align:center; padding: 40px 20px; background: white; border-radius: 16px; border: 2px dashed #cbd5e1; margin-top: 15px;">
              <div style="font-size: 2.5em; margin-bottom: 10px;">⏳</div>
              <div style="font-size: 1.15em; color: #475569; font-weight: 800; margin-bottom: 15px;">Нямате текущо поети задачи</div>
              <button onclick="setTaskFilter('ready')" style="background: #16a34a; color: white; border: none; padding: 12px 24px; border-radius: 10px; font-weight: 800; font-size: 1em; cursor: pointer; box-shadow: 0 4px 6px -1px rgba(22, 163, 74, 0.3);">
                🟢 Към свободните задачи
              </button>
            </div>
          `;
      } else {
          let msg = currentTaskFilter === 'all' ? '🎉 Всички задачи са изпълнени!' : 'Няма задачи в тази категория.';
          container.innerHTML = `<div style="text-align:center; padding: 40px; font-size:1.3em; color: #16a34a; font-weight: 900;">${msg}</div>`; 
      }
      return; 
  }

  var html = '';
  filteredTasks.forEach(function(t) {
    if (t && t.id !== undefined && t.id !== null) {
        currentRenderedTasksMap[String(t.id)] = t;
    }
    if (t.isEmergencyReconcile) {
        const savedRecDraft = (window._draftReconcileValues && window._draftReconcileValues[t.realReqId])
            ? window._draftReconcileValues[t.realReqId]
            : '';
        const reconcileInputVal = savedRecDraft !== '' ? savedRecDraft : t.missingQty;
        const safeBtnQty = (parseFloat(reconcileInputVal) > 0) ? reconcileInputVal : t.missingQty;
        html += `
            <div class="task-card" id="card_${t.id}" style="border-left: 8px solid #ea580c; background: linear-gradient(135deg, #fff7ed 0%, #ffedd5 100%); border-radius: 14px; padding: 18px; margin-bottom: 16px; box-shadow: 0 4px 15px rgba(234, 88, 12, 0.15); animation: pulseBorder 2.5s infinite;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; flex-wrap:wrap; gap:6px;">
                    <span style="background:#ea580c; color:white; font-weight:900; font-size:0.85em; padding:3px 12px; border-radius:12px; text-transform:uppercase; letter-spacing:0.5px;">
                        ⚠️ ИЗВЪНРЕДНО ДООТЧИТАНЕ
                    </span>
                    <span style="font-size:0.88em; color:#9a3412; font-weight:800;">
                        Липсващи бройки: <b style="font-size:1.2em; color:#c2410c;">${t.missingQty} бр.</b>
                    </span>
                </div>
                <div style="background:white; border-radius:10px; padding:12px 14px; border:1px solid #fed7aa; margin-bottom:12px;">
                    <div style="font-size:1.25em; font-weight:900; color:#1e293b; margin-bottom:4px;">
                        📦 Детайл: <span style="color:#0369a1;">${escapeHtml(t.name)}</span>
                    </div>
                    <div style="font-size:1.05em; font-weight:800; color:#475569;">
                        ⚙️ Операция: <span style="color:#16a34a;">${t.opNum ? 'Оп. ' + escapeHtml(t.opNum) + ' - ' : ''}${escapeHtml(t.op)}</span>
                    </div>
                    <div style="font-size:0.85em; color:#64748b; margin-top:4px;">
                        Работно място: <b>${escapeHtml(t.machine)}</b>
                    </div>
                </div>
                <div style="margin-bottom:10px;">
                    <label for="reconcile_qty_${t.realReqId}" style="display:block; font-size:0.9em; font-weight:800; color:#9a3412; margin-bottom:4px;">
                        🔢 Изработено количество за доотчитане (бр.):
                    </label>
                    <input type="number" id="reconcile_qty_${t.realReqId}" value="${escapeHtml(reconcileInputVal)}" min="1" step="1" inputmode="numeric"
                        oninput="window._draftReconcileValues = window._draftReconcileValues || {}; if (this.value !== '') { window._draftReconcileValues['${t.realReqId}'] = this.value; } else { delete window._draftReconcileValues['${t.realReqId}']; } var sp = document.getElementById('reconcile_btn_qty_${t.realReqId}'); if (sp) sp.innerText = (parseFloat(this.value) > 0 ? this.value : '${t.missingQty}');"
                        style="width:100%; padding:12px; font-size:1.3em; font-weight:900; border:2px solid #ea580c; border-radius:10px; text-align:center; box-sizing:border-box; color:#ea580c; background:white;">
                </div>
                <button type="button" onclick="openDirectReconcileModal(${t.realReqId}, document.getElementById('reconcile_qty_${t.realReqId}')?.value)" style="
                    width:100%; background:#16a34a; color:white; border:none; padding:14px; border-radius:10px; font-weight:900; font-size:1.15em; cursor:pointer; box-shadow:0 4px 12px rgba(22, 163, 74, 0.35); display:flex; align-items:center; justify-content:center; gap:8px;
                ">
                    <span>📝 ДООТЧЕТИ <span id="reconcile_btn_qty_${t.realReqId}">${escapeHtml(safeBtnQty)}</span> бр. СЕГА</span>
                </button>
            </div>
        `;
        return;
    }
    let borderStyle = t.isGreenCard ? 'border-left: 6px solid #16a34a;' : 'border-left: 6px solid #3b82f6;';
    let badgeStyle = t.isGreenCard ? 'background-color:#16a34a;' : '';
    let actionButtonBg = '#2563eb';
    let actionButtonShadow = 'rgba(37, 99, 235, 0.2)';
    let transferBadgeHtml = (t.isTransferred && t.origMachineDisplay) ? `<span class="plan-label" style="background:#f3e8ff; color:#7e22ce; border:1px solid #d8b4fe; font-weight:900; margin-right:6px;">🔄 ПРЕХВЪРЛЕНА ОТ ${escapeHtml(t.origMachineDisplay)}</span>` : '';
    let hasManualPrio = (t.manualPriority !== null && t.manualPriority !== undefined && t.manualPriority <= 10);
    let priorityBadgeHtml = hasManualPrio ? `<span class="plan-label" style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; font-weight:900; margin-right:6px;">⭐ ПРИОРИТЕТ #${escapeHtml(t.manualPriority)}</span>` : '';
    let urgentProbaBadgeHtml = (t.isProba && t.isUrgent) ? `<span class="plan-label" style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; font-weight:900; margin-right:6px; box-shadow:0 2px 4px rgba(185,28,28,0.25);">⚡ СПЕШНА ПРОБА</span>` : '';
    let labelHtml = '';
    if (t.isGreenCard) {
        labelHtml = priorityBadgeHtml + transferBadgeHtml + `<span class="plan-label" style="color: #16a34a;">ЗЕЛЕНА КАРТА: ${escapeHtml(t.plan_name)}</span>`;
    } else if (t.isProba) {
        if (t.isUrgent) {
            borderStyle = 'border-left: 6px solid #ef4444; background: linear-gradient(180deg, #fff5f5 0%, #fef2f2 100%);';
            badgeStyle = 'background-color:#ef4444; color:white;';
            actionButtonBg = '#ef4444';
            actionButtonShadow = 'rgba(239, 68, 68, 0.3)';
        } else {
            borderStyle = 'border-left: 6px solid #8b5cf6; background: linear-gradient(180deg, #fcfaff 0%, #f5f3ff 100%);';
            badgeStyle = 'background-color:#8b5cf6; color:white;';
            actionButtonBg = '#8b5cf6';
            actionButtonShadow = 'rgba(139, 92, 246, 0.3)';
        }
        labelHtml = priorityBadgeHtml + urgentProbaBadgeHtml + transferBadgeHtml + `<span class="plan-label" style="background:#8b5cf6; color:white; font-weight:900; box-shadow:0 2px 4px rgba(139,92,246,0.3);">🧪 ПРОБА: ${escapeHtml(t.probaName || t.plan_name)}</span>`;
    } else if (t.plan_name === 'КОМПОНЕНТ') {
        labelHtml = priorityBadgeHtml + transferBadgeHtml + `<span class="plan-label">КОМПОНЕНТ</span>`;
    } else {
        labelHtml = priorityBadgeHtml + transferBadgeHtml + `<span class="plan-label">ПЛАН: ${escapeHtml(t.plan_name)}</span>`;
    }

    let isScrapOnly = (t.pureQty <= 0 && t.scrapAllowance > 0);
    

    if (isScrapOnly && !t.isGreenCard) {
        borderStyle = 'border-left: 6px solid #38bdf8;'; // Sky 400 (lighter)
        actionButtonBg = '#38bdf8';
        actionButtonShadow = 'rgba(56, 189, 248, 0.2)';
    }

    if (t.plan_name === "СВРЪХПРОИЗВОДСТВО") {
        borderStyle = 'border-left: 6px solid #7dd3fc;';
        labelHtml = `<span class="plan-label" style="color: #0284c7; font-weight: 900;">⚠️ ${escapeHtml(t.plan_name)}</span>`;
        badgeStyle = 'background-color:#bae6fd; color: #0c4a6e;';
        actionButtonBg = '#0ea5e9';
        actionButtonShadow = 'rgba(14, 165, 233, 0.2)';
    }

    let partCode = t.name; let internalNameHtml = t.internalName ? `<div class="detail-code">${escapeHtml(t.internalName)}</div>` : '';
    let safePartCode = escapeHtml(partCode);
    let hasSafeDrawing = t.drawing_link && /^https?:\/\//i.test(t.drawing_link);
    let hasSafeSop = t.sop_link && /^https?:\/\//i.test(t.sop_link);
    let linkHtml = hasSafeDrawing ? `<a href="${escapeHtml(t.drawing_link)}" target="_blank">${safePartCode} 🔗</a>` : safePartCode;
    var drawingBtnHtml = hasSafeDrawing ? `<a href="${escapeHtml(t.drawing_link)}" target="_blank" style="display:inline-block; margin-bottom:12px; margin-right:6px; background:#0284c7; color:white; padding:6px 12px; border-radius:6px; text-decoration:none; font-weight:bold; font-size:12px; box-shadow:0 1px 2px rgba(0,0,0,0.1);">📐 Отвори Чертеж</a>` : '';
    var sopHtml = hasSafeSop ? `<a href="${escapeHtml(t.sop_link)}" target="_blank" style="display:inline-block; margin-bottom:12px; background:#f59e0b; color:white; padding:6px 12px; border-radius:6px; text-decoration:none; font-weight:bold; font-size:12px;">📑 Отвори СОП</a>` : '';
    var descHtml = t.desc ? `<div style="background-color: #fef9c3; border-left: 4px solid #eab308; padding: 10px; margin-bottom: 12px; font-size: 13px; color: #854d0e; font-weight: 700; border-radius: 4px;">💡 ${escapeHtml(t.desc)}</div>` : '';
    var dropoffHtml = t.dropoff ? `<div style="background-color: #f0fdf4; border-left: 4px solid #22c55e; padding: 10px; margin-bottom: 12px; font-size: 13px; color: #166534; font-weight: 700; border-radius: 4px;">📍 Остави на: ${escapeHtml(t.dropoff)}</div>` : '';
    
    var fetchHtml = '';
    if (t.itemsToFetch && t.itemsToFetch.length > 0) {
        let actualDefaultQty = t.defaultQty > 0 ? t.defaultQty : 1;
        fetchHtml += `<div style="background-color: #fffbeb; border-left: 4px solid #f59e0b; padding: 10px; margin-bottom: 12px; font-size: 13px; color: #92400e; font-weight: 700; border-radius: 4px;">`;
        fetchHtml += `<div style="margin-bottom:5px;">🛒 <b>Вземи компоненти (за ${actualDefaultQty} бр.):</b></div>`;
        fetchHtml += `<ul style="margin: 0; padding-left: 20px;">`;
        t.itemsToFetch.forEach(item => {
            let locStr = item.loc ? ` (📍 ${escapeHtml(item.loc)})` : '';
            let totalNeeded = item.qty * actualDefaultQty;
            fetchHtml += `<li>${escapeHtml(item.code)} - ${totalNeeded} бр.${locStr}</li>`;
        });
        fetchHtml += `</ul></div>`;
    }
    
    var bomBadgeHtml = ''; var actionButtonHtml = ''; var inputMaxHtml = '';
    
    let remainingQty = Math.max(0, t.pureQty);
    let displayNeedHtml = `<span class="qty-badge" style="${badgeStyle}">${remainingQty} бр.</span>`;
    if (t.scrapAllowance > 0) displayNeedHtml += `<span class="qty-badge" style="background-color: #bae6fd; color: #0369a1; border: 2px solid #7dd3fc; margin-left: 5px;">+${t.scrapAllowance} бр.</span>`;

    if (t.isBlocked) {
        let reasonsText = t.blockingReasons.length > 0 ? t.blockingReasons.join(', ') : "Предходни детайли";
        bomBadgeHtml = `<div style="background-color: #fef2f2; border: 1px solid #fecaca; padding: 10px; border-radius: 8px; margin-bottom: 15px; font-size: 13px; color: #991b1b; font-weight: 700; text-align: center;">🚫 Липсва: ${escapeHtml(reasonsText)}</div>`;
        actionButtonHtml = `
            <div style="display:flex; flex-direction:column; gap:8px;">
                <button disabled style="background-color: #94a3b8; color: white; width: 100%; padding: 14px; font-size: 1.1em; font-weight: 800; border: none; border-radius: 10px;">🛑 БЛОКИРАНА ЗАДАЧА</button>
                <button type="button" id="btnReq_${escapeHtml(t.id)}" data-task-id="${escapeHtml(t.id)}" data-part-name="${escapeHtml(t.name)}" data-op-name="${escapeHtml(t.op)}" data-reasons="${escapeHtml(reasonsText)}" onclick="requestStockMaterialPromptFromBtn(this)" style="background-color: #ea580c; color: white; width: 100%; padding: 12px; font-size: 0.95em; font-weight: 800; border: none; border-radius: 10px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; box-shadow: 0 2px 4px rgba(234, 88, 12, 0.3);">
                    <span>🔔 Заяви заготовка от склад</span>
                </button>
            </div>
        `;
    } else if (t.hasLimit) {
        bomBadgeHtml = `<div style="background-color: #dcfce7; border: 1px solid #bbf7d0; padding: 10px; border-radius: 8px; margin-bottom: 15px; font-size: 13px; color: #166534; font-weight: 800; text-align: center;">📦 Възможни: ${t.maxAllowed} бр.</div>`;
        actionButtonHtml = `<button onclick="claimCurrentTaskDOM('${escapeHtml(t.id)}')" style="background-color: ${actionButtonBg}; color: white; width: 100%; padding: 16px; font-size: 1.15em; font-weight: 800; border: none; border-radius: 10px; cursor:pointer; box-shadow: 0 4px 6px -1px ${actionButtonShadow};">🚀 ПОЕМИ ЗАДАЧА</button>`;
    } else {
        bomBadgeHtml = `<div style="background-color: #e0e7ff; border: 1px solid #c7d2fe; padding: 10px; border-radius: 8px; margin-bottom: 15px; font-size: 13px; color: #3730a3; font-weight: 800; text-align: center;">⚡ Първа стъпка (свободно производство)</div>`;
        actionButtonHtml = `<button onclick="claimCurrentTaskDOM('${escapeHtml(t.id)}')" style="background-color: ${actionButtonBg}; color: white; width: 100%; padding: 16px; font-size: 1.15em; font-weight: 800; border: none; border-radius: 10px; cursor:pointer; box-shadow: 0 4px 6px -1px ${actionButtonShadow};">🚀 ПОЕМИ ЗАДАЧА</button>`;
    }

    let hasGlobal = (parseFloat(t.globalMonthlyTarget) > 0);
    let targetTotal = hasGlobal 
        ? parseFloat(t.globalMonthlyTarget) 
        : ((parseFloat(t.totalDone) || 0) + (parseFloat(t.pureQty) || 0));

    let remainingToMake = (t.pureQty !== undefined && t.pureQty !== null) ? parseFloat(t.pureQty) : (parseFloat(t.totalNeed) || 0);
    if (t.isGreenCard && t.totalNeed !== undefined) remainingToMake = parseFloat(t.totalNeed) || 0;
    let doneTotal = (t.globalMonthlyDone !== undefined && t.globalMonthlyDone !== null)
        ? parseFloat(t.globalMonthlyDone)
        : Math.max(0, targetTotal - remainingToMake);
    let labelDone = t.isGreenCard ? 'На склад:' : 'Покрити по план:';
    let progressQtyText = t.isGreenCard
        ? `${labelDone} <b>${doneTotal}</b> бр.`
        : `${labelDone} <b>${doneTotal}</b> от ${targetTotal} бр.`;
 


    let pct = targetTotal > 0 ? Math.min(100, Math.round((doneTotal / targetTotal) * 100)) : 0;
    let progressFillClass = pct >= 100 ? 'task-progress-fill completed' : 'task-progress-fill';
    
    let progressBarHtml = `
      <div class="task-progress-box">
        <div class="task-progress-header">
          <span>Напредък: <b>${pct}%</b></span>
          <span>${progressQtyText}</span>
        </div>
        <div class="task-progress-track">
          <div class="${progressFillClass}" style="width: ${pct}%;"></div>
        </div>
      </div>
    `;

    let isFocused = t.isTaken || (typeof activeTaskId !== 'undefined' && t.id === activeTaskId);
    let freeStateStyle = isFocused ? 'display: none;' : 'display: block;';
    let focusStateStyle = isFocused ? 'display: block;' : 'display: none;';

    let noteHtml = '';
    if (t.notes && t.notes.trim()) {
      noteHtml = `
        <div style="background: #eff6ff; border: 1.5px solid #60a5fa; border-radius: 8px; padding: 7px 11px; margin: 8px 0; color: #1e40af; font-size: 0.95em; font-weight: 700; display: flex; align-items: center; gap: 8px; box-shadow: 0 1px 3px rgba(37,99,235,0.12);">
          <span style="font-size: 1.15em;">💬</span>
          <span>Бележка: <b style="color: #1d4ed8;">${escapeHtml(t.notes)}</b></span>
        </div>
      `;
    }

    html += `
      <div class="card" id="card_${escapeHtml(t.id)}" style="${borderStyle}">
        <div class="task-header">${labelHtml}<div style="display:flex; gap: 6px;">${displayNeedHtml}</div></div>
        <div class="detail-info"><div class="internal-name">${linkHtml}</div>${internalNameHtml}</div>
        <div class="route-flow"><span class="op-active">▶ ${escapeHtml(t.op)}</span><span class="route-arrow">➔</span><span class="op-pending">${escapeHtml(t.next_op)}</span></div>
        ${noteHtml}
        ${progressBarHtml}
        ${t.isBlocked ? bomBadgeHtml : ''}
        <div id="free_state_${escapeHtml(t.id)}" style="${freeStateStyle}">${actionButtonHtml}</div>
        <div id="focus_state_${escapeHtml(t.id)}" style="${focusStateStyle}">
          ${!t.isBlocked ? bomBadgeHtml : ''}
          ${drawingBtnHtml}
          ${sopHtml}
          ${fetchHtml}
          ${descHtml}
          ${dropoffHtml}
          <div style="background-color: #f8fafc; padding: 15px; border-radius: 12px; margin-top: 5px; border: 2px solid #bae6fd;">
            <p style="color: #0369a1; font-weight: 900; text-align:center; margin-top:0; font-size: 1.1em;">🟢 В ПРОЦЕС НА РАБОТА</p>
            <input type="number" id="qty_${escapeHtml(t.id)}" min="1" value="${escapeHtml((window._draftQtyValues && window._draftQtyValues[t.id]) ? window._draftQtyValues[t.id] : '')}" placeholder="${escapeHtml(t.defaultQty)}" ${inputMaxHtml} inputmode="numeric" data-task-id="${escapeHtml(t.id)}" oninput="window._draftQtyValues = window._draftQtyValues || {}; var tid = this.dataset.taskId; if (this.value !== '') { window._draftQtyValues[tid] = this.value; } else { delete window._draftQtyValues[tid]; }" style="margin-bottom:15px;">
            <div style="display: flex; gap: 10px;">
              <button class="btn" id="btn_${escapeHtml(t.id)}" onclick="finishTask('${escapeHtml(t.id)}', this)">✅ ОТЧЕТИ</button>
              <button class="btn-danger" id="btn_scrap_${escapeHtml(t.id)}" onclick="reportScrap('${escapeHtml(t.id)}', this)">БРАК</button>
            </div>
            <button onclick="pauseTaskDOM('${escapeHtml(t.id)}')" style="background: white; color: #475569; border: 2px solid #cbd5e1; padding: 14px; border-radius: 8px; font-weight: 800; width: 100%; margin-top: 15px; cursor: pointer;">📋 ВРЪЩАНЕ НАЗАД</button>
          </div>
        </div>
      </div>`;
  });
  container.innerHTML = html;
  if (focusedQtyId) {
      const restoredEl = document.getElementById(focusedQtyId);
      if (restoredEl) {
          restoredEl.focus({ preventScroll: true });
          try {
              if (focusedSelStart !== null && restoredEl.setSelectionRange) {
                  restoredEl.setSelectionRange(focusedSelStart, focusedSelEnd);
              }
          } catch (e) {}
      }
  }
}

window.getSkladQty = function(code) {
    const skladList = Array.isArray(window.globalSkladData) ? window.globalSkladData : [];
    const c = normalizeStr(code);
    if (!c) return 0;
    const item = skladList.find(s => normalizeStr(s['ID Детайл']) === c);
    return item ? (parseFloat(item['Остатък']) || 0) : 0;
};

window.findRouteBufferAnomaly = function(partName, curOpNum, curOpName, missingQty = 1, customStockMap = null) {
    if (!partName) return null;
    const norm = normalizeStr(partName);
    const routes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[norm]) 
        ? globalRoutesByDetail[norm] 
        : [];
    if (!routes || routes.length <= 1) return null;

    let curIndex = -1;
    if (curOpNum) curIndex = routes.findIndex(r => parseInt(r['№ Операция']) === parseInt(curOpNum));
    if (curIndex === -1 && curOpName) curIndex = routes.findIndex(r => normalizeStr(r['Име на операция']) === normalizeStr(curOpName));
    if (curIndex <= 0) return null;

    const stockMap = customStockMap || window.globalPhysicalStock || {};

    let intermediateOps = [];
    const prevOp = routes[curIndex - 1];
    const prevOpNum = parseInt(prevOp['№ Операция']) || curIndex * 10;
    const prevOpName = String(prevOp['Име на операция']).trim();
    const prevMachine = prevOp['Машина'] || 'Обща';
    const prevStockKey = norm + '_' + normalizeStr(prevOpName);
    const prevAvail = (stockMap[prevStockKey] !== undefined) ? stockMap[prevStockKey] : 0;

    // Непосредствено предходната операция е първата междинна операция в дефицит!
    intermediateOps.unshift({
        index: curIndex - 1,
        opNum: prevOpNum,
        opName: prevOpName,
        machine: prevMachine,
        availStock: prevAvail
    });

    let upstreamWithBuffer = null;

    // Търсим СТРОГО нагоре от непосредствено предходната операция (curIndex - 2 надолу до 0)
    for (let i = curIndex - 2; i >= 0; i--) {
        const op = routes[i];
        const opName = String(op['Име на операция']).trim();
        const opNum = parseInt(op['№ Операция']) || (i + 1) * 10;
        const machine = op['Машина'] || 'Обща';
        const stockKey = norm + '_' + normalizeStr(opName);
        const avail = (stockMap[stockKey] !== undefined) ? stockMap[stockKey] : 0;

        if (avail >= missingQty || avail > 0) {
            upstreamWithBuffer = {
                index: i,
                opNum: opNum,
                opName: opName,
                machine: machine,
                availStock: avail
            };
            break;
        } else {
            intermediateOps.unshift({
                index: i,
                opNum: opNum,
                opName: opName,
                machine: machine,
                availStock: avail
            });
        }
    }

    if (upstreamWithBuffer) {
        return {
            partName: partName,
            reportedOpNum: curOpNum,
            reportedOpName: curOpName,
            missingQty: missingQty,
            upstreamOp: upstreamWithBuffer,
            intermediateOps: intermediateOps
        };
    }
    return null;
};

window.traceRootDeficitOrigin = function(partName, opNum, opName, missingQty = 1, visited = new Set(), traceBomDeep = false, evalCtx = null) {
    if (!partName) return null;
    const norm = normalizeStr(partName);
    const opNorm = normalizeStr(opName || '');
    const visitKey = norm + '_' + (opNum || opNorm);
    if (visited.has(visitKey)) return null;
    visited.add(visitKey);

    const stockMap = (evalCtx && evalCtx.stockMap) ? evalCtx.stockMap : (window.globalPhysicalStock || {});
    const getSkladVal = (cNorm) => (evalCtx && evalCtx.skladMap)
        ? (evalCtx.skladMap[cNorm] || 0)
        : ((typeof window.getSkladQty === 'function') ? window.getSkladQty(cNorm) : 0);
    const isTopReportedLevel = (visited.size === 1);
    const reportedQtyAtTop = (isTopReportedLevel && evalCtx && evalCtx.reportedQty > 0) ? Number(evalCtx.reportedQty) : 0;
    const isPostDeductionTop = (isTopReportedLevel && evalCtx && Boolean(evalCtx.afterDeduction));
    const deeperCtx = evalCtx
        ? { stockMap: evalCtx.stockMap, skladMap: evalCtx.skladMap, reportedQty: 0, afterDeduction: false }
        : null;

    // 0. ПРОВЕРКА ЗА СКАЧЕНИ СЪДОВЕ (ОСТАНАЛ БУФЕР НАГОРЕ ПО МАРШРУТА НА ТОЗИ ДЕТАЙЛ)
    if (visited.size <= 1) {
        const anomaly = window.findRouteBufferAnomaly(partName, opNum, opName, missingQty, stockMap);
        if (anomaly) {
            const chain = [
                `${partName} (Оп. ${anomaly.upstreamOp.opNum} ${anomaly.upstreamOp.opName} / ${anomaly.upstreamOp.machine})`,
                ...anomaly.intermediateOps.map(o => `${partName} (Оп. ${o.opNum} ${o.opName} / ${o.machine})`),
                `${partName} (Оп. ${opNum} ${opName || ''})`
            ];
            return {
                rootPart: partName,
                rootOpNum: anomaly.upstreamOp.opNum,
                rootOpName: anomaly.upstreamOp.opName,
                rootMachine: anomaly.upstreamOp.machine,
                isChild: false,
                isRaw: false,
                isAnomaly: true,
                anomaly: anomaly,
                chain: chain,
                intermediate: anomaly.intermediateOps[0] || null,
                intermediateOps: anomaly.intermediateOps,
                reason: `Намерен остатък от ${anomaly.upstreamOp.availStock} бр. на Оп. ${anomaly.upstreamOp.opNum} (${anomaly.upstreamOp.opName}), пропуснато отчитане на междинните операции`
            };
        }
    }

    const routes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[norm]) 
        ? globalRoutesByDetail[norm] 
        : [];
    
    let curIndex = -1;
    if (routes.length > 0) {
        if (opNum) curIndex = routes.findIndex(r => parseInt(r['№ Операция']) === parseInt(opNum));
        if (curIndex === -1 && opNorm) curIndex = routes.findIndex(r => normalizeStr(r['Име на операция']) === opNorm);
    }

    // 1. ПРОВЕРКА НА ПРЕДХОДНА ОПЕРАЦИЯ НА СЪЩИЯ ДЕТАЙЛ
    if (curIndex > 0) {
        const prevOp = routes[curIndex - 1];
        const prevOpNum = prevOp['№ Операция'];
        const prevOpName = String(prevOp['Име на операция']).trim();
        const prevMachine = prevOp['Машина'] || 'Обща';
        const prevStockKey = norm + '_' + normalizeStr(prevOpName);
        const rawAvailAtPrev = (stockMap[prevStockKey] !== undefined) ? stockMap[prevStockKey] : 0;
        const availAtPrev = (isTopReportedLevel && reportedQtyAtTop > 0)
            ? (rawAvailAtPrev - reportedQtyAtTop)
            : rawAvailAtPrev;

        if (availAtPrev >= missingQty && availAtPrev > 0) {
            return {
                rootPart: partName,
                rootOpNum: prevOpNum,
                rootOpName: prevOpName,
                rootMachine: prevMachine,
                isChild: false,
                isRaw: false,
                chain: [`${partName} (Оп. ${prevOpNum} ${prevOpName} / ${prevMachine})`],
                intermediate: null,
                reason: `Липсва отчет от Оп. ${prevOpNum} (${prevOpName}) на ${prevMachine}`
            };
        }

        const nextCtx = evalCtx ? {
            stockMap: (isTopReportedLevel && reportedQtyAtTop > 0)
                ? { ...stockMap, [prevStockKey]: Math.max(0, rawAvailAtPrev - reportedQtyAtTop) }
                : evalCtx.stockMap,
            skladMap: evalCtx.skladMap,
            reportedQty: 0,
            afterDeduction: false
        } : null;

        const deeper = window.traceRootDeficitOrigin(partName, prevOpNum, prevOpName, missingQty, visited, false, nextCtx);
        if (deeper && !deeper.isFallback) {
            if (!deeper.intermediate) {
                deeper.intermediate = {
                    part: partName,
                    opNum: prevOpNum,
                    opName: prevOpName,
                    machine: prevMachine
                };
            }
            deeper.chain.unshift(`${partName} (Оп. ${prevOpNum} ${prevOpName} / ${prevMachine})`);
            return deeper;
        }

        return {
            rootPart: partName,
            rootOpNum: prevOpNum,
            rootOpName: prevOpName,
            rootMachine: prevMachine,
            isChild: false,
            isRaw: false,
            chain: [`${partName} (Оп. ${prevOpNum} ${prevOpName} / ${prevMachine})`],
            intermediate: null,
            reason: `Липсват бройки от ${prevMachine} (Оп. ${prevOpNum} ${prevOpName})`
        };
    }

    // 2. СТИГНАЛИ СМЕ ДО ПЪРВАТА ОПЕРАЦИЯ НА ТОЗИ ДЕТАЙЛ (само при връщане нагоре от по-горна операция, не и за самата Оп. 10)
    if (visited.size > 1 && curIndex === 0 && routes.length > 0) {
        const firstOp = routes[0];
        const firstOpNum = firstOp['№ Операция'];
        const firstOpName = String(firstOp['Име на операция']).trim();
        const firstMachine = firstOp['Машина'] || 'Обща';
        const firstStockKey = norm + '_' + normalizeStr(firstOpName);
        const firstAvail = (stockMap[firstStockKey] !== undefined) ? stockMap[firstStockKey] : 0;

        // Ако на Оп. 10 все още има наличен буфер >= липсващите бройки, дефицитът НЕ идва от BOM децата!
        if (firstAvail >= missingQty) {
            return {
                rootPart: partName,
                rootOpNum: firstOpNum,
                rootOpName: firstOpName,
                rootMachine: firstMachine,
                isChild: false,
                isRaw: false,
                chain: [`${partName} (Оп. ${firstOpNum} ${firstOpName} / ${firstMachine})`],
                intermediate: null,
                reason: `Наличен буфер от ${firstAvail} бр. на Оп. ${firstOpNum} (${firstOpName}) на ${firstMachine}`
            };
        }
    }

    const bomData = (typeof globalBomData !== 'undefined' && globalBomData) ? globalBomData : [];
    const curOpNumParsed = (parseFloat(opNum) || 0) || ((curIndex >= 0 && routes[curIndex]) ? (parseFloat(routes[curIndex]['№ Операция']) || 0) : 0);
    const children = bomData.filter(b => {
        if (normalizeStr(b['ID Родител']) !== norm) return false;
        const bomOpNum = b['Влага се на Оп. №'] ? (parseFloat(b['Влага се на Оп. №']) || 0) : 0;
        if (bomOpNum > 0 && curOpNumParsed > 0) return bomOpNum === curOpNumParsed;
        return curIndex <= 0;
    });

    if (children.length > 0) {
        let missingChildren = [];

        for (const child of children) {
            const childCode = String(child['ID Компонент']).trim();
            const cNorm = normalizeStr(childCode);
            const cRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[cNorm]) 
                ? globalRoutesByDetail[cNorm] 
                : [];
            
            let childStock = 0;
            if (cRoutes.length > 0) {
                let lastOpName = normalizeStr(cRoutes[cRoutes.length - 1]['Име на операция']);
                childStock = stockMap[cNorm + '_' + lastOpName] || 0;
            } else {
                const skladAvail = getSkladVal(cNorm);
                childStock = (stockMap[cNorm + '_готов продукт'] || 0) + skladAvail;
            }

            const multiplier = parseFloat(child['Количество']) || 1;
            let reqQty = missingQty * multiplier;
            let deficit = 0;
            if (isTopReportedLevel && reportedQtyAtTop > 0) {
                reqQty = reportedQtyAtTop * multiplier;
                deficit = Math.max(0, reqQty - childStock);
            } else if (isPostDeductionTop) {
                deficit = (cRoutes.length > 0)
                    ? (childStock < 0 ? Math.abs(childStock) : 0)
                    : Math.max(0, (missingQty * multiplier) - childStock);
            } else {
                deficit = Math.max(0, reqQty - childStock);
            }

            missingChildren.push({
                code: childCode,
                norm: cNorm,
                routes: cRoutes,
                stock: childStock,
                multiplier: multiplier,
                requiredQty: reqQty,
                deficit: deficit
            });
        }

        // КРИТИЧНО: Избираме BOM дете с РЕАЛЕН дефицит (подредени по най-големия недостиг, без да се бърка 0 остатък след отчет с дефицит)
        const deficientChildren = missingChildren
            .filter(c => c.deficit > 0)
            .sort((a, b) => (b.deficit / b.multiplier) - (a.deficit / a.multiplier));
        const pickedChild = deficientChildren[0] || null;
        const defChildWithRoute = (pickedChild && pickedChild.routes.length > 0) ? pickedChild : null;

        if (defChildWithRoute) {
            const cRoutes = defChildWithRoute.routes;
            const childReqQty = defChildWithRoute.deficit;
            if (!traceBomDeep && cRoutes.length > 1 && typeof window.findRouteBufferAnomaly === 'function') {
                const lastCRoute = cRoutes[cRoutes.length - 1];
                const childAnomaly = window.findRouteBufferAnomaly(
                    defChildWithRoute.code,
                    lastCRoute['№ Операция'],
                    lastCRoute['Име на операция'],
                    childReqQty,
                    stockMap
                );
                if (childAnomaly) {
                    const lastCNum = parseInt(lastCRoute['№ Операция']) || cRoutes.length * 10;
                    const lastCName = String(lastCRoute['Име на операция']).trim();
                    const lastCMach = lastCRoute['Машина'] || 'Обща';
                    const lastCStock = stockMap[defChildWithRoute.norm + '_' + normalizeStr(lastCName)] || 0;
                    const hasLastInInterm = childAnomaly.intermediateOps.some(o =>
                        parseInt(o.opNum) === lastCNum && normalizeStr(o.opName) === normalizeStr(lastCName)
                    );
                    if (!hasLastInInterm && parseInt(childAnomaly.upstreamOp.opNum) !== lastCNum) {
                        childAnomaly.intermediateOps.push({
                            index: cRoutes.length - 1,
                            opNum: lastCNum,
                            opName: lastCName,
                            machine: lastCMach,
                            availStock: lastCStock
                        });
                    }
                    const cChain = [
                        `${defChildWithRoute.code} (Оп. ${childAnomaly.upstreamOp.opNum} ${childAnomaly.upstreamOp.opName} / ${childAnomaly.upstreamOp.machine})`,
                        ...childAnomaly.intermediateOps.map(o => `${defChildWithRoute.code} (Оп. ${o.opNum} ${o.opName} / ${o.machine})`)
                    ];
                    return {
                        rootPart: defChildWithRoute.code,
                        rootOpNum: childAnomaly.upstreamOp.opNum,
                        rootOpName: childAnomaly.upstreamOp.opName,
                        rootMachine: childAnomaly.upstreamOp.machine,
                        multiplier: defChildWithRoute.multiplier,
                        deficitQty: childReqQty,
                        isChild: true,
                        isRaw: false,
                        isAnomaly: true,
                        anomaly: childAnomaly,
                        chain: cChain,
                        intermediate: childAnomaly.intermediateOps[0] || null,
                        intermediateOps: childAnomaly.intermediateOps,
                        reason: `Намерен остатък от ${childAnomaly.upstreamOp.availStock} бр. на ${defChildWithRoute.code} — Оп. ${childAnomaly.upstreamOp.opNum} (${childAnomaly.upstreamOp.opName})`
                    };
                }
            }
            let targetChildOp = cRoutes[0];
            let targetIdx = 0;
            for (let i = cRoutes.length - 1; i >= 0; i--) {
                const op = cRoutes[i];
                const opNameNorm = normalizeStr(op['Име на операция']);
                const availAtOp = stockMap[defChildWithRoute.norm + '_' + opNameNorm] || 0;
                if (availAtOp >= childReqQty && availAtOp > 0) {
                    if (i < cRoutes.length - 1) { targetChildOp = cRoutes[i + 1]; targetIdx = i + 1; }
                    else { targetChildOp = cRoutes[i]; targetIdx = i; }
                    break;
                }
                if (i === 0) { targetChildOp = cRoutes[0]; targetIdx = 0; }
            }
            const firstOp = targetChildOp;

            // За блокирани задачи ("или ако то липсва - неговия внук"):
            // ако първата операция на детето също няма наличност от собствените си BOM компоненти, слизаме надолу към внука
            if (traceBomDeep && targetIdx === 0) {
                const deeperChild = window.traceRootDeficitOrigin(
                    defChildWithRoute.code,
                    firstOp['№ Операция'],
                    firstOp['Име на операция'],
                    childReqQty,
                    visited,
                    true,
                    deeperCtx
                );
                if (deeperChild && deeperChild.isChild) {
                    deeperChild.chain = [
                        ...(deeperChild.chain || []),
                        `${defChildWithRoute.code} (Оп. ${firstOp['№ Операция']} ${firstOp['Име на операция']} / ${firstOp['Машина'] || 'Обща'})`
                    ];
                    return deeperChild;
                }
            }

            return {
                rootPart: defChildWithRoute.code,
                rootOpNum: firstOp['№ Операция'],
                rootOpName: firstOp['Име на операция'],
                rootMachine: firstOp['Машина'] || 'Обща',
                deficitQty: childReqQty,
                isChild: true,
                isRaw: false,
                chain: [`${defChildWithRoute.code} (Оп. ${firstOp['№ Операция']} ${firstOp['Име на операция']} / ${firstOp['Машина'] || 'Обща'})`],
                intermediate: null,
                reason: `Липсва заготовка ${defChildWithRoute.code} от ${firstOp['Машина'] || 'Обща'} (Оп. ${firstOp['№ Операция']} ${firstOp['Име на операция']})`
            };
        }

        const rawChild = (pickedChild && pickedChild.routes.length === 0) ? pickedChild : null;
        if (rawChild) {
            return {
                rootPart: rawChild.code,
                rootOpNum: null,
                rootOpName: 'Склад Материали',
                rootMachine: 'Склад Материали',
                deficitQty: rawChild.deficit,
                isChild: true,
                isRaw: true,
                chain: [`${rawChild.code} (Склад Материали)`],
                intermediate: null,
                reason: `Липсва суровина/материал ${rawChild.code} от Склад Материали`
            };
        }
        if (traceBomDeep) return null;
    }

    // 2.5. Проверка за изходна заготовка/материал от Номенклатура (ID Родител)
    const curNomItem = (typeof globalNomData !== 'undefined' && globalNomData)
        ? globalNomData.find(n => normalizeStr(n['ID Детайл']) === norm)
        : null;
    if (curNomItem && curNomItem['ID Родител'] && normalizeStr(curNomItem['ID Родител']) !== '') {
        const rawMatCode = String(curNomItem['ID Родител']).trim();
        const matNormCode = normalizeStr(rawMatCode);
        const matReqMult = parseFloat(curNomItem['Разходна норма']) || 1;
        const matRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[matNormCode])
            ? globalRoutesByDetail[matNormCode]
            : [];
        let matStock = 0;
        if (matRoutes.length > 0) {
            const lastMatOp = normalizeStr(matRoutes[matRoutes.length - 1]['Име на операция']);
            matStock = stockMap[matNormCode + '_' + lastMatOp] || 0;
        } else {
            const skladMatAvail = getSkladVal(matNormCode);
            matStock = (stockMap[matNormCode + '_готов продукт'] || 0) + skladMatAvail;
        }
        let matDeficit = 0;
        if (isTopReportedLevel && reportedQtyAtTop > 0) {
            matDeficit = Math.max(0, (reportedQtyAtTop * matReqMult) - matStock);
        } else if (isPostDeductionTop) {
            matDeficit = (matRoutes.length > 0)
                ? (matStock < 0 ? Math.abs(matStock) : 0)
                : Math.max(0, (missingQty * matReqMult) - matStock);
        } else {
            matDeficit = Math.max(0, (missingQty * matReqMult) - matStock);
        }
        if (matDeficit > 0) {
            if (matRoutes.length > 0) {
                const firstMatOp = matRoutes[0];
                return {
                    rootPart: rawMatCode,
                    rootOpNum: firstMatOp['№ Операция'],
                    rootOpName: firstMatOp['Име на операция'],
                    rootMachine: firstMatOp['Машина'] || 'Обща',
                    deficitQty: matDeficit,
                    isChild: true,
                    isRaw: false,
                    chain: [`${rawMatCode} (Оп. ${firstMatOp['№ Операция']} ${firstMatOp['Име на операция']} / ${firstMatOp['Машина'] || 'Обща'})`],
                    intermediate: null,
                    reason: `Липсва заготовка ${rawMatCode} от ${firstMatOp['Машина'] || 'Обща'}`
                };
            }
            return {
                rootPart: rawMatCode,
                rootOpNum: null,
                rootOpName: 'Склад Материали',
                rootMachine: 'Склад Материали',
                deficitQty: matDeficit,
                isChild: true,
                isRaw: true,
                chain: [`${rawMatCode} (Склад Материали)`],
                intermediate: null,
                reason: `Липсва суровина/материал ${rawMatCode} от Склад Материали`
            };
        }
    }

    // 3. Fallback към Склад
    return {
        rootPart: partName,
        rootOpNum: null,
        rootOpName: 'Склад',
        rootMachine: 'Склад',
        isChild: false,
        isRaw: true,
        isFallback: true,
        chain: [`${partName} (Склад)`],
        intermediate: null,
        reason: `Липсват заготовки/материали за ${partName} в Склад`
    };
};

// Проследяване на ВСИЧКИ липсващи клонове и пълната каскадна верига (вкл. през дете -> родител и без буфер)
window.traceAllDeficitOrigins = function(partName, opNum, opName, missingQty = 1, evalCtx = null) {
    if (!partName) return { branches: [], parentTailOps: [] };

    const stockMap = (evalCtx && evalCtx.stockMap) ? evalCtx.stockMap : (window.globalPhysicalStock || {});
    const getSkladVal = (cNorm) => (evalCtx && evalCtx.skladMap)
        ? (evalCtx.skladMap[cNorm] || 0)
        : ((typeof window.getSkladQty === 'function') ? window.getSkladQty(cNorm) : 0);
    const bomData = (typeof globalBomData !== 'undefined' && globalBomData) ? globalBomData : [];

    function collectFromNode(curPart, curOpNum, curOpName, neededQty, visitedParts, isTopReported) {
        const norm = normalizeStr(curPart);
        const opNorm = normalizeStr(curOpName || '');
        const visitKey = norm + '_' + (curOpNum || opNorm || 'last');
        if (!norm || neededQty <= 0 || visitedParts.has(visitKey)) {
            return { branches: [], tailOps: [] };
        }
        const nextVisited = new Set(visitedParts);
        nextVisited.add(visitKey);

        const routes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[norm])
            ? globalRoutesByDetail[norm]
            : [];

        let curIndex = -1;
        if (routes.length > 0) {
            if (curOpNum) curIndex = routes.findIndex(r => parseInt(r['№ Операция'], 10) === parseInt(curOpNum, 10));
            if (curIndex === -1 && opNorm) curIndex = routes.findIndex(r => normalizeStr(r['Име на операция']) === opNorm);
            if (curIndex === -1 && !isTopReported) curIndex = routes.length - 1;
        }

        const stepToObj = (idx) => {
            const rt = routes[idx];
            const rOpName = String(rt['Име на операция']).trim();
            const rOpNum = parseInt(rt['№ Операция'], 10) || (idx + 1) * 10;
            const rMach = rt['Машина'] || 'Обща';
            const rStock = stockMap[norm + '_' + normalizeStr(rOpName)] || 0;
            return {
                part: curPart,
                opNum: rOpNum,
                opName: rOpName,
                machine: rMach,
                availStock: rStock,
                missingQty: neededQty
            };
        };

        // Събираме всички липсващи операции по маршрута на този детайл.
        // При горното отчетено ниво гледаме строго от (curIndex - 1) надолу до 0.
        // При вложен детайл (дете) гледаме от curIndex (последната му оп.) надолу до 0.
        const startCheckIdx = isTopReported ? (curIndex - 1) : curIndex;
        let routeTailOps = [];
        let foundUpstreamBuffer = null;

        if (routes.length > 0 && startCheckIdx >= 0) {
            for (let i = startCheckIdx; i >= 0; i--) {
                const rt = routes[i];
                const rOpName = String(rt['Име на операция']).trim();
                const rStockKey = norm + '_' + normalizeStr(rOpName);
                const rawAvail = stockMap[rStockKey] !== undefined ? stockMap[rStockKey] : 0;

                // Ако това е непосредствено предходната операция при току-що направен отчет, наличността е била погълната.
                // Ако слизаме в BOM дете (!isTopReported), наличността на последната му операция вече е приспадната при mc.deficit.
                let effectiveAvail = rawAvail;
                if (isTopReported && i === curIndex - 1 && evalCtx && evalCtx.reportedQty > 0) {
                    effectiveAvail = rawAvail - Number(evalCtx.reportedQty);
                } else if (!isTopReported && i === startCheckIdx) {
                    effectiveAvail = 0;
                }

                if (i < startCheckIdx && (rawAvail >= neededQty || rawAvail > 0)) {
                    // Намерен буфер по-нагоре ("Скачени съдове"): спираме веригата тук с ревизия
                    foundUpstreamBuffer = stepToObj(i);
                    break;
                } else if (i === startCheckIdx && effectiveAvail >= neededQty && effectiveAvail > 0) {
                    // Предходната операция реално има достатъчно бройки -> няма липса нагоре по маршрута
                    break;
                } else {
                    routeTailOps.unshift(stepToObj(i));
                }
            }
        }

        if (foundUpstreamBuffer && routeTailOps.length > 0) {
            const anomalyChain = [
                `${curPart} (Оп. ${foundUpstreamBuffer.opNum} ${foundUpstreamBuffer.opName} / ${foundUpstreamBuffer.machine})`,
                ...routeTailOps.map(o => `${o.part} (Оп. ${o.opNum} ${o.opName} / ${o.machine})`)
            ];
            return {
                branches: [{
                    rootPart: curPart,
                    rootOpNum: foundUpstreamBuffer.opNum,
                    rootOpName: foundUpstreamBuffer.opName,
                    rootMachine: foundUpstreamBuffer.machine,
                    deficitQty: neededQty,
                    isChild: !isTopReported,
                    isRaw: false,
                    isAnomaly: true,
                    anomaly: {
                        partName: curPart,
                        missingQty: neededQty,
                        upstreamOp: foundUpstreamBuffer,
                        intermediateOps: routeTailOps
                    },
                    cascadeOps: routeTailOps,
                    chain: anomalyChain,
                    intermediate: routeTailOps[0] || null,
                    reason: `Намерен остатък от ${foundUpstreamBuffer.availStock} бр. на ${curPart} Оп. ${foundUpstreamBuffer.opNum} (${foundUpstreamBuffer.opName})`
                }],
                tailOps: []
            };
        }

        // Определяме на коя операция се влагат BOM компоненти (ако сме стигнали до Op 10 / idx 0, или текущо отчетена операция без маршрут нагоре)
        const reachedFirstOp = (routes.length === 0) || (routeTailOps.length > 0 && parseInt(routeTailOps[0].opNum, 10) === parseInt(routes[0]['№ Операция'] || 10, 10)) || (curIndex === 0);
        const opNumsToCheckBom = new Set();
        if (isTopReported && curIndex >= 0 && routes[curIndex]) {
            const topOpNum = parseInt(routes[curIndex]['№ Операция'], 10) || 0;
            if (topOpNum > 0) opNumsToCheckBom.add(topOpNum);
        }
        routeTailOps.forEach(st => {
            if (st.opNum > 0) opNumsToCheckBom.add(parseInt(st.opNum, 10));
        });

        let bomChildren = [];
        if (reachedFirstOp || opNumsToCheckBom.size > 0) {
            bomChildren = bomData.filter(b => {
                if (normalizeStr(b['ID Родител']) !== norm) return false;
                const bomOp = b['Влага се на Оп. №'] ? (parseFloat(b['Влага се на Оп. №']) || 0) : 0;
                if (bomOp > 0) return opNumsToCheckBom.has(bomOp);
                return reachedFirstOp;
            });
        }

        const topOpNumVal = (isTopReported && curIndex >= 0 && routes[curIndex])
            ? (parseInt(routes[curIndex]['№ Операция'], 10) || 0)
            : 0;

        const missingChildren = [];
        bomChildren.forEach(child => {
            const childCode = String(child['ID Компонент']).trim();
            const cNorm = normalizeStr(childCode);
            const cRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[cNorm]) ? globalRoutesByDetail[cNorm] : [];
            let childStock = 0;
            if (cRoutes.length > 0) {
                const lastCOp = normalizeStr(cRoutes[cRoutes.length - 1]['Име на операция']);
                childStock = stockMap[cNorm + '_' + lastCOp] || 0;
            } else {
                const skladAvail = getSkladVal(cNorm);
                childStock = (stockMap[cNorm + '_готов продукт'] || 0) + skladAvail;
            }
            const mult = parseFloat(child['Количество']) || 1;
            const bomOp = child['Влага се на Оп. №'] ? (parseFloat(child['Влага се на Оп. №']) || 0) : 0;
            const consumedDirectlyAtTop = isTopReported && evalCtx && evalCtx.reportedQty > 0 && (
                (bomOp > 0 && topOpNumVal > 0 && bomOp === topOpNumVal) || (bomOp === 0 && curIndex <= 0)
            );
            const deficit = consumedDirectlyAtTop
                ? Math.max(0, (Number(evalCtx.reportedQty) * mult) - childStock)
                : Math.max(0, (neededQty * mult) - childStock);
            if (deficit > 0) {
                missingChildren.push({
                    code: childCode,
                    norm: cNorm,
                    routes: cRoutes,
                    stock: childStock,
                    multiplier: mult,
                    deficit: deficit
                });
            }
        });

        // Проверка и за ID Родител от Номенклатура (суровина/заготовка), ако стигаме до Оп. 10
        if (reachedFirstOp && missingChildren.length === 0) {
            const curNom = (typeof globalNomData !== 'undefined' && globalNomData)
                ? globalNomData.find(n => normalizeStr(n['ID Детайл']) === norm)
                : null;
            if (curNom && curNom['ID Родител'] && normalizeStr(curNom['ID Родител']) !== '') {
                const rawMatCode = String(curNom['ID Родител']).trim();
                const matNorm = normalizeStr(rawMatCode);
                if (!bomData.some(b => normalizeStr(b['ID Родител']) === norm && normalizeStr(b['ID Компонент']) === matNorm)) {
                    const matMult = parseFloat(curNom['Разходна норма']) || 1;
                    const matRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[matNorm]) ? globalRoutesByDetail[matNorm] : [];
                    let matStock = 0;
                    if (matRoutes.length > 0) {
                        const lastMatOp = normalizeStr(matRoutes[matRoutes.length - 1]['Име на операция']);
                        matStock = stockMap[matNorm + '_' + lastMatOp] || 0;
                    } else {
                        matStock = (stockMap[matNorm + '_готов продукт'] || 0) + getSkladVal(matNorm);
                    }
                    const matDeficit = (isTopReported && evalCtx && evalCtx.reportedQty > 0 && curIndex <= 0)
                        ? Math.max(0, (Number(evalCtx.reportedQty) * matMult) - matStock)
                        : Math.max(0, (neededQty * matMult) - matStock);
                    if (matDeficit > 0) {
                        missingChildren.push({
                            code: rawMatCode,
                            norm: matNorm,
                            routes: matRoutes,
                            stock: matStock,
                            multiplier: matMult,
                            deficit: matDeficit
                        });
                    }
                }
            }
        }

        if (missingChildren.length > 0) {
            const childResults = missingChildren.map(mc => {
                if (mc.routes.length > 0) {
                    const lastR = mc.routes[mc.routes.length - 1];
                    return collectFromNode(mc.code, lastR['№ Операция'], lastR['Име на операция'], mc.deficit, nextVisited, false);
                }
                return {
                    branches: [{
                        rootPart: mc.code,
                        rootOpNum: null,
                        rootOpName: 'Склад Материали',
                        rootMachine: 'Склад Материали',
                        deficitQty: mc.deficit,
                        isChild: true,
                        isRaw: true,
                        isAnomaly: false,
                        cascadeOps: [],
                        chain: [`${mc.code} (Склад Материали)`],
                        intermediate: null,
                        reason: `Липсва суровина/материал ${mc.code} от Склад Материали`
                    }],
                    tailOps: []
                };
            });

            const allBranches = [];
            const inheritedTailOps = [];
            childResults.forEach(cr => {
                const crBranches = Array.isArray(cr.branches) ? cr.branches : [];
                const crTail = Array.isArray(cr.tailOps) ? cr.tailOps : [];
                if (crBranches.length === 1) {
                    const singleBr = { ...crBranches[0] };
                    if (crTail.length > 0) {
                        singleBr.cascadeOps = [...(singleBr.cascadeOps || []), ...crTail];
                        singleBr.chain = [...(singleBr.chain || []), ...crTail.map(o => `${o.part} (Оп. ${o.opNum} ${o.opName} / ${o.machine})`)];
                    }
                    allBranches.push(singleBr);
                } else if (crBranches.length > 1) {
                    crBranches.forEach(b => allBranches.push(b));
                    if (crTail.length > 0) {
                        inheritedTailOps.push(...crTail);
                    }
                }
            });

            const fullTailOps = [...inheritedTailOps, ...routeTailOps];
            if (allBranches.length === 1) {
                const onlyBranch = { ...allBranches[0] };
                if (fullTailOps.length > 0) {
                    onlyBranch.cascadeOps = [...(onlyBranch.cascadeOps || []), ...fullTailOps];
                    onlyBranch.chain = [...(onlyBranch.chain || []), ...fullTailOps.map(o => `${o.part} (Оп. ${o.opNum} ${o.opName} / ${o.machine})`)];
                }
                return { branches: [onlyBranch], tailOps: [] };
            }
            if (allBranches.length > 1) {
                return {
                    branches: allBranches,
                    tailOps: fullTailOps
                };
            }
        }

        // Няма липсващи деца: първата стъпка в routeTailOps е коренът за този клон
        if (routeTailOps.length > 0) {
            const firstStep = routeTailOps[0];
            return {
                branches: [{
                    rootPart: firstStep.part,
                    rootOpNum: firstStep.opNum,
                    rootOpName: firstStep.opName,
                    rootMachine: firstStep.machine,
                    deficitQty: firstStep.missingQty || neededQty,
                    isChild: !isTopReported,
                    isRaw: false,
                    isAnomaly: false,
                    cascadeOps: routeTailOps,
                    chain: routeTailOps.map(o => `${o.part} (Оп. ${o.opNum} ${o.opName} / ${o.machine})`),
                    intermediate: routeTailOps[1] || null,
                    reason: `Липсва отчет от ${firstStep.part} Оп. ${firstStep.opNum} (${firstStep.opName}) на ${firstStep.machine}`
                }],
                tailOps: []
            };
        }

        return { branches: [], tailOps: [] };
    }

    const res = collectFromNode(partName, opNum, opName, missingQty, new Set(), true);
    return {
        branches: res.branches || [],
        parentTailOps: res.tailOps || []
    };
};

function findUpstreamTargetForBlockedTask(taskObj, fallbackPartName, fallbackOpName, reasonsStr) {
    if (!taskObj) {
        return {
            target_part: fallbackPartName,
            target_op_num: null,
            target_op_name: 'Склад',
            target_machine: 'Склад',
            is_child: false
        };
    }

    if (typeof window.traceRootDeficitOrigin === 'function') {
        const root = window.traceRootDeficitOrigin(taskObj.name, taskObj.opNum, taskObj.op, 1, new Set(), true);
        if (root && root.rootMachine) {
            return {
                target_part: root.rootPart,
                target_op_num: root.rootOpNum,
                target_op_name: root.rootOpName,
                target_machine: root.rootMachine,
                is_child: root.isChild
            };
        }
    }

    const reasonsLower = (reasonsStr || '').toLowerCase();
    const blockingReasonsArr = (taskObj.blockingReasons || []).map(r => String(r).toLowerCase());
    const isPrevOpMissing = reasonsLower.includes('предходна') || 
                            blockingReasonsArr.some(r => r.includes('предходна'));

    const myCodeNorm = normalizeStr(taskObj.name);
    const myRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[myCodeNorm]) ? globalRoutesByDetail[myCodeNorm] : [];
    const curOpNum = parseInt(taskObj.opNum || taskObj.opNumber || 0);
    let curIndex = -1;
    if (myRoutes.length > 0) {
        if (curOpNum > 0) {
            curIndex = myRoutes.findIndex(r => parseInt(r['№ Операция']) === curOpNum);
        }
        if (curIndex === -1 && taskObj.op) {
            curIndex = myRoutes.findIndex(r => normalizeStr(r['Име на операция']) === normalizeStr(taskObj.op));
        }
    }

    // 1. Ако блокирането е заради ПРЕДХОДНА ОПЕРАЦИЯ на същия детайл:
    if (isPrevOpMissing && curIndex > 0) {
        const prevOp = myRoutes[curIndex - 1];
        return {
            target_part: taskObj.name,
            target_op_num: prevOp['№ Операция'],
            target_op_name: prevOp['Име на операция'],
            target_machine: prevOp['Машина'] || 'Обща',
            is_child: false
        };
    }

    // 2. Проверка за липсващ детайл / компонент от BOM:
    if (taskObj.itemsToFetch && taskObj.itemsToFetch.length > 0) {
        let missingItems = [];
        for (const item of taskObj.itemsToFetch) {
            const childCode = String(item.code || '').trim();
            const childCodeNorm = normalizeStr(childCode);
            const childRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[childCodeNorm]) ? globalRoutesByDetail[childCodeNorm] : [];
            
            // Проверка дали НАИСТИНА липсва (наличност 0 или loc съдържа 0бр.):
            const locHasZero = item.loc && (item.loc.includes('0бр.') || item.loc.includes('(0 налични)'));
            const availIsZero = (typeof item.avail !== 'undefined' && item.avail < (item.qty || 1));
            const textMentionsZero = reasonsLower.includes(childCodeNorm) && (
                reasonsLower.includes('0 налични') || 
                reasonsLower.includes('0бр') || 
                reasonsLower.includes(childCodeNorm + ' (0') ||
                locHasZero
            );

            // Ако имаме изрично налични бройки (напр. 99401), НЕ го считаме за липсващ!
            const hasPlentyStock = (typeof item.avail !== 'undefined' && item.avail >= (item.qty || 1)) ||
                                   (item.loc && !item.loc.includes('0бр.') && item.loc.includes('бр.'));
            
            if ((locHasZero || availIsZero || textMentionsZero) && !hasPlentyStock) {
                missingItems.push({
                    code: childCode,
                    norm: childCodeNorm,
                    routes: childRoutes
                });
            }
        }

        // Ако горната проверка не е хванала детайл, но има детайли в itemsToFetch:
        if (missingItems.length === 0 && !isPrevOpMissing) {
            for (const item of taskObj.itemsToFetch) {
                const childCode = String(item.code || '').trim();
                const childCodeNorm = normalizeStr(childCode);
                const childRoutes = (typeof globalRoutesByDetail !== 'undefined' && globalRoutesByDetail[childCodeNorm]) ? globalRoutesByDetail[childCodeNorm] : [];
                missingItems.push({
                    code: childCode,
                    norm: childCodeNorm,
                    routes: childRoutes
                });
            }
        }

        if (missingItems.length > 0) {
            // КРИТИЧНО ВАЖНО: ПРИОРИТЕТ за известие към машина има детайл, който има технологичен маршрут в цеха (routes.length > 0)!
            // Например: ако липсват проводник (склад) и тефлонова макара (машина EMCOTURN E25),
            // сигналът към терминала ЗАДЪЛЖИТЕЛНО отива към EMCOTURN E25!
            const prodItem = missingItems.find(m => m.routes && m.routes.length > 0) || missingItems[0];
            if (prodItem.routes && prodItem.routes.length > 0) {
                const firstOp = prodItem.routes[0];
                return {
                    target_part: prodItem.code,
                    target_op_num: firstOp['№ Операция'],
                    target_op_name: firstOp['Име на операция'],
                    target_machine: firstOp['Машина'] || 'Обща',
                    is_child: true
                };
            } else {
                return {
                    target_part: prodItem.code,
                    target_op_num: null,
                    target_op_name: 'Склад Материали',
                    target_machine: 'Склад',
                    is_child: true
                };
            }
        }
    }

    // 3. Предходна операция на същия детайл:
    if (curIndex > 0) {
        const prevOp = myRoutes[curIndex - 1];
        return {
            target_part: taskObj.name,
            target_op_num: prevOp['№ Операция'],
            target_op_name: prevOp['Име на операция'],
            target_machine: prevOp['Машина'] || 'Обща',
            is_child: false
        };
    }

    // 4. Fallback към Склад
    return {
        target_part: fallbackPartName,
        target_op_num: null,
        target_op_name: 'Склад',
        target_machine: 'Склад',
        is_child: false
    };
}

window.requestStockMaterialPromptFromBtn = function(btn) {
    if (!btn) return;
    return window.requestStockMaterialPrompt(
        btn.dataset.taskId || '',
        encodeURIComponent(btn.dataset.partName || ''),
        encodeURIComponent(btn.dataset.opName || ''),
        encodeURIComponent(btn.dataset.reasons || '')
    );
};

window.requestStockMaterialPrompt = async function(taskId, encName, encOp, encReasons) {
    const partName = decodeURIComponent(encName || '');
    const opName = decodeURIComponent(encOp || '');
    const reasons = decodeURIComponent(encReasons || '');
    const taskObj = (typeof currentRenderedTasksMap !== 'undefined' && currentRenderedTasksMap[taskId]) 
        || (typeof globalTasks !== 'undefined' ? globalTasks.find(t => String(t.id) === String(taskId)) : null);

    let machine = (typeof currentMachine !== 'undefined' && currentMachine) ? currentMachine : 'Обща';
    if (taskObj && taskObj.machine && (machine === 'Обща' || machine.includes(','))) {
        machine = taskObj.machine;
    }
    const operator = (typeof currentOperator !== 'undefined' && currentOperator) ? currentOperator : 'Оператор';
    const email = (typeof currentEmail !== 'undefined' && currentEmail) ? currentEmail : (localStorage.getItem('mes_email') || operator);

    const upstream = findUpstreamTargetForBlockedTask(taskObj, partName, opName, reasons);

    const targetPart = upstream ? upstream.target_part : partName;
    const targetOpNum = upstream ? upstream.target_op_num : null;
    const targetOpName = upstream ? upstream.target_op_name : '';
    const targetMachine = upstream ? upstream.target_machine : 'Склад';

    let routeInfoHtml = '';
    if (targetMachine && targetMachine !== 'Склад' && targetMachine !== 'Склад Материали') {
        routeInfoHtml = `
            <div style="background:#eff6ff; border:1.5px solid #bfdbfe; border-radius:8px; padding:10px; margin-top:12px; font-size:0.92em; color:#1e40af; text-align:left;">
                👉 <b>Сигналът ще бъде насочен към:</b><br>
                Работно място: <b style="color:#1e3a8a; font-size:1.05em;">${escapeHtml(targetMachine)}</b>
                ${targetOpNum ? `<br>Операция: <b>Оп. ${escapeHtml(targetOpNum)} (${escapeHtml(targetOpName)})</b>` : ''}
                <br>Липсващ детайл: <b>${escapeHtml(targetPart)}</b>
                <div style="font-size:0.82em; color:#64748b; margin-top:4px;">(И ще се отрази веднага в Админ панела на Планиране)</div>
            </div>
        `;
    } else {
        routeInfoHtml = `
            <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:8px; margin-top:10px; font-size:0.88em; color:#1e40af; text-align:left;">
                📦 <b>Насочено към:</b> Склад Материали и Планиране
                ${targetPart ? `<br>Липсващ материал / заготовка: <b>${escapeHtml(targetPart)}</b>` : ''}
            </div>
        `;
    }

    const res = await Swal.fire({
        title: '🔔 Заявка за бройки / заготовка',
        html: `Желаете ли да изпратите сигнал за липсващ детайл/заготовка за:<br><br><b style="color:#0369a1; font-size:1.15em;">${escapeHtml(partName)}</b><br><span>Текуща операция: <b>${escapeHtml(opName)}</b></span><br><div style="background:#fef2f2; border:1px solid #fecaca; border-radius:6px; padding:8px; color:#991b1b; font-size:0.9em; margin-top:8px;">Липсва: ${escapeHtml(reasons)}</div>${routeInfoHtml}`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: '🚀 Да, изпрати сигнала',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#ea580c'
    });

    if (res.isConfirmed) {
        try {
            const timestamp = new Date().toISOString();
            
            const reqData = {
                task_id: taskId,
                part_name: partName,
                op_name: opName,
                machine: machine,
                operator: operator,
                operator_email: email,
                reasons: reasons,
                status: 'Чакаща',
                created_at: timestamp,
                target_part: targetPart,
                target_op_num: targetOpNum ? String(targetOpNum) : null,
                target_op_name: targetOpName,
                target_machine: targetMachine,
                notes: JSON.stringify({
                    target_part: targetPart,
                    target_op_num: targetOpNum,
                    target_op_name: targetOpName,
                    target_machine: targetMachine,
                    requested_by_machine: machine,
                    requested_by_operator: operator
                })
            };
            
            let insErr = null;
            const res1 = await client.from('material_requests').insert([reqData]);
            if (res1.error) {
                const fallbackData = {
                    task_id: taskId,
                    part_name: partName,
                    op_name: opName,
                    machine: machine,
                    operator: operator,
                    operator_email: email,
                    reasons: reasons,
                    status: 'Чакаща',
                    created_at: timestamp,
                    notes: reqData.notes
                };
                const res2 = await client.from('material_requests').insert([fallbackData]);
                if (res2.error) insErr = res2.error;
            }
            
            if (insErr) {
                console.error('material_requests insert error:', insErr);
                if (insErr.code === '42P01' || (insErr.message && insErr.message.includes('relation'))) {
                    Swal.fire({
                        icon: 'warning',
                        title: 'Таблицата още не е създадена в базата',
                        html: 'За да се записват заявките в таб Планиране, моля изпълнете скрипта <code>setup_material_requests.sql</code> в Supabase SQL Editor на тестовата база.'
                    });
                    return;
                }
                throw insErr;
            }

            const btn = document.getElementById('btnReq_' + taskId);
            if (btn) {
                const nowTime = new Date().toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' });
                btn.style.backgroundColor = '#16a34a';
                btn.innerHTML = `<span>⏳ Изпратен сигнал (${nowTime} ч.)</span>`;
                btn.disabled = true;
            }

            const alertTargetText = (targetMachine && targetMachine !== 'Склад' && targetMachine !== 'Склад Материали')
                ? `Сигналът е изпратен към колегата на работно място "${targetMachine}" и към Планиране!`
                : `Сигналът е изпратен към Склад и Планиране!`;

            Swal.fire({
                icon: 'success',
                title: 'Сигналът е изпратен успешно!',
                text: alertTargetText,
                timer: 3000,
                showConfirmButton: false
            });
        } catch(err) {
            Swal.fire('Грешка при изпращане', err.message, 'error');
        }
    }
};

// ========================================================
// Terminal Andon / Incoming Signal Poller
// ========================================================
let lastAndonCount = 0;

function playAndonChime() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') ctx.resume();
        const now = ctx.currentTime;
        
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(659.25, now); // E5
        osc1.frequency.setValueAtTime(880.00, now + 0.14); // A5
        gain1.gain.setValueAtTime(0.25, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
        osc1.connect(gain1);
        gain1.connect(ctx.destination);
        osc1.start(now);
        osc1.stop(now + 0.55);
    } catch(e) {
        console.warn('Andon audio skipped:', e);
    }
}

function machineMatchesTarget(currentM, targetM) {
    if (!targetM) return false;
    if (!currentM || currentM.trim() === '') return true; // "" означава "ВСИЧКИ"
    const curList = currentM.split(',').map(m => normalizeStr(m)).filter(Boolean);
    const targetList = targetM.split(',').map(m => normalizeStr(m)).filter(Boolean);
    if (curList.includes('всички')) return true;
    if (targetList.includes('обща') || targetList.includes('всички')) return true;
    if (targetList.includes('склад')) return (curList.includes('склад') || curList.includes('всички'));
    return curList.some(m => targetList.includes(m));
}

window.acknowledgeTerminalAndon = function(reqId) {
    let ackList = [];
    try {
        ackList = JSON.parse(sessionStorage.getItem('mes_ack_reqs') || '[]');
    } catch(e) {}
    ackList.push(Number(reqId));
    sessionStorage.setItem('mes_ack_reqs', JSON.stringify(ackList));
    const banner = document.getElementById('terminalAndonAlertArea');
    if (banner) banner.style.display = 'none';

    if (typeof client !== 'undefined' && client && reqId) {
        const ackOperator = (typeof currentOperator !== 'undefined' && currentOperator) ? currentOperator : 'Оператор';
        const ackMachine = (typeof currentMachine !== 'undefined' && currentMachine) ? currentMachine : '';
        const ackTime = new Date().toISOString();

        client.from('material_requests')
            .select('notes')
            .eq('id', reqId)
            .single()
            .then(({ data }) => {
                let notesObj = {};
                if (data && data.notes) {
                    try {
                        notesObj = data.notes.startsWith('{') ? JSON.parse(data.notes) : { raw_notes: data.notes };
                    } catch(e) {
                        notesObj = { raw_notes: data.notes };
                    }
                }
                notesObj.ack_by = ackOperator;
                notesObj.ack_at = ackTime;
                if (ackMachine) notesObj.ack_machine = ackMachine;
                return client.from('material_requests')
                    .update({ notes: JSON.stringify(notesObj) })
                    .eq('id', reqId);
            })
            .then(res => {
                if (res && res.error) console.warn('acknowledgeTerminalAndon update error:', res.error);
            })
            .catch(err => console.warn('acknowledgeTerminalAndon error:', err));
    }
};

window.tryPromoteWaitingParentBarriers = async function(cascadeGroupId, pendingSnapshot = null) {
    if (!cascadeGroupId) return;
    try {
        let rows = pendingSnapshot;
        if (!Array.isArray(rows)) {
            const { data } = await client
                .from('material_requests')
                .select('*')
                .eq('status', 'Чакаща')
                .limit(200);
            rows = data || [];
        }

        let hasOpenChildBranch = false;
        const waitingBarriers = [];
        const openTargetKeys = new Set();

        rows.forEach(r => {
            if (String(r.status || '').trim() !== 'Чакаща') return;
            let notes = {};
            try { notes = JSON.parse(r.notes || '{}'); } catch (e) {}
            if (!notes || notes.type !== 'discrepancy') return;
            const rPartNorm = normalizeStr(notes.target_part || r.target_part || '');
            const rOpNum = String(notes.target_op_num || r.target_op_num || '').trim();
            if (notes.phase !== 'waiting_sibling_branches' && rPartNorm) {
                openTargetKeys.add(`${rPartNorm}__${rOpNum}`);
                openTargetKeys.add(`${rPartNorm}__`);
            }
            if (notes.cascade_group_id !== cascadeGroupId) return;
            if (notes.branch_role === 'child_branch' && notes.phase !== 'waiting_sibling_branches') {
                hasOpenChildBranch = true;
            } else if (notes.phase === 'waiting_sibling_branches') {
                waitingBarriers.push({ row: r, notes });
            }
        });

        if (hasOpenChildBranch || waitingBarriers.length === 0) return;

        for (const item of waitingBarriers) {
            const waitKeys = Array.isArray(item.notes.wait_for_existing_keys) ? item.notes.wait_for_existing_keys : [];
            const stillWaitingExisting = waitKeys.some(wk => {
                const pN = normalizeStr(wk.part || '');
                const oN = String(wk.opNum || '').trim();
                return pN && (openTargetKeys.has(`${pN}__${oN}`) || (!oN && openTargetKeys.has(`${pN}__`)));
            });
            if (stillWaitingExisting) continue;

            const tailOps = Array.isArray(item.notes.parent_tail_ops) ? item.notes.parent_tail_ops : [];
            if (tailOps.length === 0) {
                item.row.status = 'Осигурена';
                await client
                    .from('material_requests')
                    .update({
                        status: 'Осигурена',
                        resolved_at: new Date().toISOString(),
                        resolved_by: 'Всички вложени компоненти са доотчетени'
                    })
                    .eq('id', item.row.id);
                continue;
            }
            const firstOp = tailOps[0];
            const restOps = tailOps.slice(1);
            const nextPart = firstOp.part || item.row.target_part || item.row.part_name;
            const promotedNotes = {
                ...item.notes,
                phase: 'reconciliation_cascade',
                branch_role: 'parent_active',
                target_part: nextPart,
                target_op_num: firstOp.opNum,
                target_op_name: firstOp.opName,
                target_machine: firstOp.machine,
                missing_qty: firstOp.missingQty || item.notes.missing_qty || 1,
                current_reconcile_op: firstOp,
                remaining_cascade_ops: restOps
            };
            const promotedReason = `Всички липсващи компоненти са доотчетени! Остава доотчитане на ${nextPart} — Оп. ${firstOp.opNum} (${firstOp.opName}) на ${firstOp.machine}.`;
            item.row.target_part = nextPart;
            item.row.target_op_num = String(firstOp.opNum || '');
            item.row.target_op_name = firstOp.opName || '';
            item.row.target_machine = firstOp.machine || 'Обща';
            item.row.reasons = promotedReason;
            item.row.notes = JSON.stringify(promotedNotes);
            await client
                .from('material_requests')
                .update({
                    target_part: nextPart,
                    target_op_num: String(firstOp.opNum || ''),
                    target_op_name: firstOp.opName || '',
                    target_machine: firstOp.machine || 'Обща',
                    reasons: promotedReason,
                    notes: item.row.notes
                })
                .eq('id', item.row.id);
        }
    } catch (err) {
        console.warn('tryPromoteWaitingParentBarriers error:', err);
    }
};

window.promoteReadyParentBarriersFromPending = async function(pendingRows) {
    if (!Array.isArray(pendingRows) || pendingRows.length === 0) return;
    const barrierGroupIds = new Set();
    pendingRows.forEach(r => {
        try {
            const n = JSON.parse(r.notes || '{}');
            if (n && n.type === 'discrepancy' && n.phase === 'waiting_sibling_branches' && n.cascade_group_id) {
                barrierGroupIds.add(n.cascade_group_id);
            }
        } catch (e) {}
    });
    for (const grpId of barrierGroupIds) {
        await window.tryPromoteWaitingParentBarriers(grpId, pendingRows);
    }
};

window.autoResolveAndonForTask = async function(taskData, val, claimedReqId = null) {
    if (!taskData || !taskData.name) return;
    try {
        const taskPartNorm = normalizeStr(taskData.name);
        const taskOpNum = parseInt(taskData.opNum) || 0;
        let pendingQuery = client
            .from('material_requests')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(200);
        if (claimedReqId) {
            pendingQuery = pendingQuery.or(`status.eq.Чакаща,id.eq.${Number(claimedReqId) || 0}`);
        } else {
            pendingQuery = pendingQuery.eq('status', 'Чакаща');
        }
        const { data: pending } = await pendingQuery;

        if (pending && pending.length > 0) {
            let anyResolved = false;
            for (const req of pending) {
                // Safeguard 1: Никога не затваряме заявка, създадена от същата тази задача
                if (req.task_id === taskData.id) continue;

                let tPart = req.target_part;
                let tObj = {};
                try {
                    tObj = JSON.parse(req.notes || '{}');
                    if (tObj.target_part) tPart = tObj.target_part;
                } catch(e) {}

                if (tObj && tObj.type === 'discrepancy') {
                    if (tObj.phase === 'waiting_sibling_branches' || tObj.phase === 'spot_audit_pending' || tObj.phase === 'over_reporting_detected') {
                        continue;
                    }
                    // Safeguard 2: Никога не затваряме заявка за разминаване от детайла, който я е генерирал (само от входящия/предходния детайл!)
                    if (normalizeStr(req.part_name) === taskPartNorm && normalizeStr(tPart) !== taskPartNorm) continue;

                    const reqTargetOpNum = parseInt(tObj.target_op_num || req.target_op_num) || 0;
                    if (tPart && normalizeStr(tPart) === taskPartNorm && (reqTargetOpNum === 0 || reqTargetOpNum === taskOpNum)) {
                        const origMissingQty = parseFloat(tObj.missing_qty) || 0;
                        const resolvedQtyNum = Math.max(0, parseFloat(val) || 0);
                        const remainingAfterThis = Math.max(0, origMissingQty - resolvedQtyNum);

                        // КАСКАДНО ДООТЧИТАНЕ: Ако има следващи операции по веригата (вкл. преход дете -> родител), прехвърляме щафетата напред!
                        if (tObj.phase === 'reconciliation_cascade' && tObj.remaining_cascade_ops && tObj.remaining_cascade_ops.length > 0) {
                            const nextCascadeOp = tObj.remaining_cascade_ops[0];
                            const remaining = tObj.remaining_cascade_ops.slice(1);
                            const nextPart = nextCascadeOp.part || tPart;
                            const nextStepQty = nextCascadeOp.missingQty || (origMissingQty > 0 ? Math.min(origMissingQty, resolvedQtyNum) : resolvedQtyNum) || origMissingQty;
                            const partialWarn = (origMissingQty > 0 && remainingAfterThis > 0)
                                ? ` (Внимание: отчетени ${resolvedQtyNum} от ${origMissingQty} бр., остават ${remainingAfterThis} бр. на ${tPart} Оп. ${taskOpNum})`
                                : '';
                            const updatedNotes = {
                                ...tObj,
                                target_part: nextPart,
                                missing_qty: nextStepQty,
                                current_reconcile_op: nextCascadeOp,
                                remaining_cascade_ops: remaining,
                                target_op_num: nextCascadeOp.opNum,
                                target_op_name: nextCascadeOp.opName,
                                target_machine: nextCascadeOp.machine,
                                last_resolved_part: tPart,
                                last_resolved_op: taskOpNum,
                                last_resolved_by: currentOperator || 'Оператор',
                                last_resolved_qty: resolvedQtyNum,
                                partial_unreconciled_qty: remainingAfterThis > 0 ? remainingAfterThis : 0
                            };
                            const updatedReasons = `Разминаване в отчетите: ${tPart} Оп. ${taskOpNum} (${taskData.op}) беше доотчетена (${resolvedQtyNum} бр.) от ${currentOperator || 'Оператор'}. Остава доотчитане на ${nextPart} Оп. ${nextCascadeOp.opNum} (${nextCascadeOp.opName}) на ${nextCascadeOp.machine}!${partialWarn}`;

                            await client
                                .from('material_requests')
                                .update({
                                    status: 'Чакаща',
                                    target_part: nextPart,
                                    target_machine: nextCascadeOp.machine,
                                    target_op_num: String(nextCascadeOp.opNum),
                                    target_op_name: nextCascadeOp.opName,
                                    reasons: updatedReasons,
                                    notes: JSON.stringify(updatedNotes)
                                })
                                .eq('id', req.id);
                            continue;
                        }

                        if (origMissingQty > 0 && remainingAfterThis > 0) {
                            const partialNotes = {
                                ...tObj,
                                missing_qty: remainingAfterThis,
                                last_resolved_op: taskOpNum,
                                last_resolved_by: currentOperator || 'Оператор',
                                last_resolved_qty: resolvedQtyNum
                            };
                            await client
                                .from('material_requests')
                                .update({
                                    status: 'Чакаща',
                                    reasons: `Частично доотчитане: отчетени ${resolvedQtyNum} от ${origMissingQty} бр. от ${currentOperator || 'Оператор'}. Остават още ${remainingAfterThis} бр. за доотчитане на ${tPart} (Оп. ${taskOpNum} ${taskData.op})!`,
                                    notes: JSON.stringify(partialNotes)
                                })
                                .eq('id', req.id);
                            continue;
                        }

                        // Ако няма повече междинни операции и бройките са изравнени, дефицитът за този клон е напълно занулен!
                        await client
                            .from('material_requests')
                            .update({
                                status: 'Осигурена',
                                reasons: `Разминаването е напълно разрешено: липсващите ${val} бр. са доотчетени успешно по веригата. Дефицитът е изравнен и занулен в склада!`,
                                resolved_at: new Date().toISOString(),
                                resolved_by: `${currentOperator || 'Оператор'} (доотчетени ${val} бр., дефицитът е изравнен)`
                            })
                            .eq('id', req.id);

                        req.status = 'Осигурена';
                        anyResolved = true;
                    }
                } else if (tPart && normalizeStr(tPart) === taskPartNorm) {
                    await client
                        .from('material_requests')
                        .update({
                            status: 'Осигурена',
                            resolved_at: new Date().toISOString(),
                            resolved_by: `${currentOperator || 'Оператор'} (отчетени ${val} бр.)`
                        })
                        .eq('id', req.id);
                    req.status = 'Осигурена';
                    anyResolved = true;
                }
            }

            if (anyResolved && typeof window.promoteReadyParentBarriersFromPending === 'function') {
                await window.promoteReadyParentBarriersFromPending(pending);
            }
        }
    } catch(err) {
        console.warn('autoResolveAndonForTask error:', err);
    }
};

window.openDirectReconcileModal = async function(reqId, prefillQty = null) {
    window._submittingReconcileIds = window._submittingReconcileIds || new Set();
    if (window._submittingReconcileIds.has(reqId)) return;
    try {
        const { data, error } = await client
            .from('material_requests')
            .select('*')
            .eq('id', reqId)
            .single();

        if (error || !data) {
            Swal.fire('Грешка', 'Сигналът вече е обработен или не е намерен.', 'info');
            return;
        }
        if (String(data.status || '').trim() !== 'Чакаща') {
            Swal.fire('Вече обработено', 'Този сигнал за доотчитане вече е обработен от колега.', 'info');
            if (typeof checkTerminalAndonAlerts === 'function') checkTerminalAndonAlerts();
            return;
        }

        let tObj = {};
        try { tObj = JSON.parse(data.notes || '{}'); } catch(e) {}

        const partName = tObj.target_part || data.target_part || data.part_name;
        const opNum = tObj.target_op_num || data.target_op_num || '';
        const opName = tObj.target_op_name || data.target_op_name || data.op_name;
        const machine = tObj.target_machine || data.target_machine || (currentMachine && currentMachine !== 'ВСИЧКИ' ? currentMachine : 'Обща');
        const missingQty = parseFloat(tObj.missing_qty) || 1;
        const parsedPrefill = parseFloat(prefillQty);
        const initialQty = (!isNaN(parsedPrefill) && parsedPrefill > 0) ? parsedPrefill : missingQty;
        const operatorName = currentOperator || 'ОПЕРАТОР';

        const { value: formValues } = await Swal.fire({
            title: '📝 ДООТЧИТАНЕ НА БРОЙКИ',
            html: `
                <div style="background:#fff7ed; border:1.5px solid #fed7aa; border-radius:12px; padding:14px; text-align:left; margin-bottom:14px;">
                    <div style="font-size:0.88em; color:#9a3412; font-weight:700; text-transform:uppercase; margin-bottom:4px;">
                        ⚠️ Доотчитане на дефицит (търсени: ${escapeHtml(missingQty)} бр.)
                    </div>
                    <div style="font-size:1.15em; font-weight:900; color:#1e293b; margin-bottom:4px;">
                        Детайл: <span style="color:#0369a1;">${escapeHtml(partName)}</span>
                    </div>
                    <div style="font-size:1em; font-weight:700; color:#475569;">
                        Операция: <span style="color:#16a34a;">${opNum ? 'Оп. ' + escapeHtml(opNum) + ' - ' : ''}${escapeHtml(opName)}</span>
                    </div>
                    <div style="font-size:0.9em; color:#64748b; margin-top:4px;">
                        Работно място: <b>${escapeHtml(machine)}</b>
                    </div>
                </div>
                <div style="text-align:left; margin-bottom:12px;">
                    <label style="display:block; font-size:0.92em; font-weight:800; color:#1e293b; margin-bottom:6px;">
                        🔢 Въведете реално изработеното количество (бр.):
                    </label>
                    <input type="number" id="swal_reconcile_qty" value="${escapeHtml(initialQty)}" min="1" step="1" style="
                        width:100%; padding:12px; font-size:1.3em; font-weight:900; border:2px solid #ea580c; border-radius:8px; text-align:center; box-sizing:border-box; color:#ea580c;
                    ">
                    <div style="font-size:0.8em; color:#64748b; margin-top:5px;">
                        Можете да въведете точния брой, който сте изработили (напр. повече или по-малко от ${escapeHtml(missingQty)} бр.).
                    </div>
                </div>
                <div style="font-size:0.85em; color:#64748b; text-align:left;">
                    Отчетът ще се запише на оператор: <b style="color:#1e293b;">${escapeHtml(operatorName)}</b>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '✅ ПОТВЪРДИ ДООТЧИТАНЕТО',
            cancelButtonText: 'Отказ',
            confirmButtonColor: '#16a34a',
            cancelButtonColor: '#94a3b8',
            preConfirm: () => {
                const qtyInput = document.getElementById('swal_reconcile_qty');
                const qty = parseFloat(qtyInput ? qtyInput.value : 0);
                if (isNaN(qty) || qty <= 0) {
                    Swal.showValidationMessage('Моля, въведете валидно количество (повече от 0)!');
                    return false;
                }
                return { qty: qty };
            }
        });

        if (!formValues) return;
        if (window._submittingReconcileIds.has(reqId)) return;
        window._submittingReconcileIds.add(reqId);

        Swal.fire({ title: 'Запис на доотчитането...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        try {
            // Атомарно заключване на заявката в PostgreSQL преди запис в otcheti (предотвратява дублирани отчети при едновременно натискане)
            const { data: claimed, error: claimErr } = await client
                .from('material_requests')
                .update({ status: 'Обработва се' })
                .eq('id', reqId)
                .eq('status', 'Чакаща')
                .select('id')
                .maybeSingle();
            if (claimErr) throw claimErr;
            if (!claimed) {
                Swal.fire('Вече обработено', 'Докато въвеждахте, друг колега вече е приключил или обработва този сигнал.', 'info');
                if (typeof checkTerminalAndonAlerts === 'function') checkTerminalAndonAlerts();
                return;
            }

            const nowIso = new Date().toISOString();
            const otchetInsert = {
                "ID План": "ДООТЧИТАНЕ_ДЕФИЦИТ",
                "ID Детайл": partName,
                "Оператор": operatorName,
                "Количество": formValues.qty,
                "Операция": opName,
                "Статус": "Отчетено",
                "Дата": nowIso,
                "Време Старт": nowIso
            };

            const { error: insErr } = await client.from('otcheti').insert([otchetInsert]);
            if (insErr) {
                // Връщаме статуса обратно на 'Чакаща', ако записът в otcheti не е успял
                await client.from('material_requests').update({ status: 'Чакаща' }).eq('id', reqId).eq('status', 'Обработва се');
                throw insErr;
            }

            if (window._draftReconcileValues) {
                delete window._draftReconcileValues[reqId];
            }

            // Изпълняваме автоматичното прехвърляне или затваряне на заявката (вкл. заключения reqId)
            const fakeTaskData = {
                id: 'reconcile_' + reqId,
                name: partName,
                op: opName,
                opNum: opNum,
                machine: machine
            };

            if (typeof window.autoResolveAndonForTask === 'function') {
                await window.autoResolveAndonForTask(fakeTaskData, formValues.qty, reqId);
            }
            // Защита: ако по някаква причина редът е останал 'Обработва се', връщаме го на 'Чакаща'
            await client.from('material_requests').update({ status: 'Чакаща' }).eq('id', reqId).eq('status', 'Обработва се');

            await Swal.fire({
                icon: 'success',
                title: 'Успешно доотчитане!',
                html: `Доотчетохте <b style="color:#16a34a; font-size:1.2em;">${escapeHtml(formValues.qty)} бр.</b> за ${escapeHtml(partName)} на ${opNum ? 'Оп. ' + escapeHtml(opNum) + ' ' : ''}(${escapeHtml(opName)}).`,
                timer: 2000,
                showConfirmButton: false
            });

            if (typeof checkTerminalAndonAlerts === 'function') checkTerminalAndonAlerts();
            if (typeof loadTasks === 'function') loadTasks();
        } finally {
            window._submittingReconcileIds.delete(reqId);
        }

    } catch(err) {
        console.error('openDirectReconcileModal error:', err);
        Swal.fire('Грешка при запис', err.message, 'error');
    }
};

async function checkTerminalAndonAlerts() {
    try {
        if (typeof client === 'undefined' || !client) return;
        const banner = document.getElementById('terminalAndonAlertArea');
        if (!banner) return;

        const { data, error } = await client
            .from('material_requests')
            .select('*')
            .eq('status', 'Чакаща')
            .order('created_at', { ascending: false })
            .limit(200);

        if (error || !data) return;

        if (typeof window.promoteReadyParentBarriersFromPending === 'function') {
            await window.promoteReadyParentBarriersFromPending(data);
        }

        let ackList = [];
        try {
            ackList = JSON.parse(sessionStorage.getItem('mes_ack_reqs') || '[]');
        } catch(e) {}

        const myAlerts = data.filter(req => {
            if (ackList.includes(Number(req.id))) return false;
            
            let tMachine = req.target_machine || '';
            let tPhase = '';
            let tIntermMachine = '';
            try {
                const tObj = JSON.parse(req.notes || '{}');
                if (tObj.target_machine) tMachine = tObj.target_machine;
                if (tObj.phase) tPhase = tObj.phase;
                if (tObj.intermediate_machine) tIntermMachine = tObj.intermediate_machine;
            } catch(e) {}

            // ВАЖНО: Докато тече експресна ревизия (spot_audit_pending), чака братски клонове или има установен надпис,
            // на терминала НЕ се показва банер за доотчитане!
            if (tPhase === 'spot_audit_pending' || tPhase === 'over_reporting_detected' || tPhase === 'waiting_sibling_branches') {
                return false;
            }

            if (machineMatchesTarget(currentMachine, tMachine)) return true;
            if ((tMachine === 'Склад' || tMachine === 'Склад Материали') && tIntermMachine) {
                return machineMatchesTarget(currentMachine, tIntermMachine);
            }
            return false;
        });

        if (myAlerts.length === 0) {
            banner.innerHTML = '';
            banner.style.display = 'none';
            lastAndonCount = 0;
            return;
        }

        if (myAlerts.length > lastAndonCount) {
            playAndonChime();
        }
        lastAndonCount = myAlerts.length;

        const alertItem = myAlerts[0];
        let tObj = {};
        try { tObj = JSON.parse(alertItem.notes || '{}'); } catch(e) {}

        const rawTargetMachine = tObj.target_machine || alertItem.target_machine || '';
        const matchedViaInterm = !machineMatchesTarget(currentMachine, rawTargetMachine)
            && (rawTargetMachine === 'Склад' || rawTargetMachine === 'Склад Материали')
            && Boolean(tObj.intermediate_machine);

        const targetPart = (matchedViaInterm && tObj.intermediate_part) ? tObj.intermediate_part : (tObj.target_part || alertItem.target_part || alertItem.part_name);
        const targetOpNum = matchedViaInterm ? (tObj.intermediate_op_num || '') : (tObj.target_op_num || alertItem.target_op_num || '');
        const targetOpName = matchedViaInterm ? (tObj.intermediate_op_name || '') : (tObj.target_op_name || alertItem.target_op_name || '');
        const reqOperator = alertItem.operator || 'Колега от цеха';
        const reqMachine = alertItem.machine || 'работно място';
        const reqOp = alertItem.op_name || '';

        const partAttr = escapeUnblockHtml(targetPart || '');
        const opNumAttr = escapeUnblockHtml(targetOpNum || '');
        const opNameAttr = escapeUnblockHtml(targetOpName || '');
        const jumpToTaskBtnHtml = targetPart ? `
                        <button type="button" class="andon-ack-btn" data-part="${partAttr}" data-op-num="${opNumAttr}" data-op-name="${opNameAttr}" onclick="openAndonTaskInTerminal(this.dataset.part, this.dataset.opNum, this.dataset.opName)" style="background: #2563eb; color: #ffffff; font-weight: 900; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.3);">
                            📌 Покажи в задачи
                        </button>` : '';

        if (tObj && tObj.type === 'discrepancy') {
            const isMachineDiscrepancy = Boolean(rawTargetMachine && rawTargetMachine !== 'Склад' && rawTargetMachine !== 'Склад Материали');
            const canDirectReconcile = (tObj.phase === 'reconciliation_cascade') || isMachineDiscrepancy;
            let bodyText = '';
            const safeTargetPart = escapeHtml(targetPart);
            const safeTargetOpNum = escapeHtml(targetOpNum);
            const safeTargetOpName = escapeHtml(targetOpName);
            const safeReqOperator = escapeHtml(reqOperator);
            const safeReqMachine = escapeHtml(reqMachine);
            const safeReqOp = escapeHtml(reqOp);
            const safeMissingQty = escapeHtml(tObj.missing_qty || 1);
            if (tObj.phase === 'reconciliation_cascade') {
                const hasUpstreamAudit = tObj.upstream_op_num !== null && tObj.upstream_op_num !== undefined && tObj.upstream_op_num !== '';
                const countDetail = (tObj.upstream_confirmed_qty !== undefined && tObj.upstream_confirmed_qty !== null && tObj.upstream_expected_qty !== undefined && tObj.upstream_expected_qty !== null)
                    ? ` (преброени ${escapeHtml(tObj.upstream_confirmed_qty)} от ${escapeHtml(tObj.upstream_expected_qty)} бр.)`
                    : '';
                const headerLine = hasUpstreamAudit
                    ? `🔍 <b>Ревизията на предходна операция (Оп. ${escapeHtml(tObj.upstream_op_num)}) потвърди транзит на детайлите${countDetail}!</b><br>`
                    : '';
                bodyText = `
                    ${headerLine}
                    По веригата за детайл <b style="color:#0369a1;">${safeTargetPart}</b> липсва отчет от вашата операция (<b>${targetOpNum ? 'Оп. ' + safeTargetOpNum + ' - ' : ''}${safeTargetOpName}</b>) за <b style="color:#c2410c;">${safeMissingQty} бр.</b>
                    <br><br>
                    👉 <b>Към вас:</b> Моля, ако сте изработили бройките, въведете точния брой в оранжевата карта или натиснете зеления бутон долу!
                `;
            } else {
                const reportedPart = tObj.reported_by_part || alertItem.part_name || targetPart;
                const safeReportedPart = escapeHtml(reportedPart);
                const isChildDiff = normalizeStr(reportedPart) !== normalizeStr(targetPart);
                const missingTargetInfo = isChildDiff
                    ? `за влагания детайл <b style="color:#0369a1;">${safeTargetPart}</b> (<b>${targetOpNum ? 'Оп. ' + safeTargetOpNum + ' - ' : ''}${safeTargetOpName}</b>) имаше налични само`
                    : `от вашата операция (<b>${targetOpNum ? 'Оп. ' + safeTargetOpNum + ' - ' : ''}${safeTargetOpName}</b>) са отчетени само`;
                const targetOpActionLabel = isChildDiff
                    ? `<b style="color:#0369a1;">${safeTargetPart}</b> — <b>${targetOpNum ? 'Оп. ' + safeTargetOpNum : ''} (${safeTargetOpName})</b>`
                    : `<b>${targetOpNum ? 'Оп. ' + safeTargetOpNum : ''} (${safeTargetOpName})</b>`;
                const actionHint = isMachineDiscrepancy
                    ? `👉 <b>Към вас:</b> Моля, ако сте изработили допълнителни бройки на ${targetOpActionLabel}, въведете точния брой в оранжевата карта или използвайте зеления бутон долу.`
                    : `👉 <b>Към вас:</b> Моля, проверете физическата наличност на ${targetOpActionLabel}.<br><span style="font-size:0.86em; color:#9a3412;">⚠️ За липсващи суровини от склада проверете или направете корекция в Админ панела.</span>`;
                bodyText = `
                    Колегата <b>${safeReqOperator}</b> (машина <b>${safeReqMachine}</b>${safeReqOp ? ', оп. ' + safeReqOp : ''}) 
                    отчете <b style="color: #16a34a; font-size: 1.1em;">${escapeHtml(tObj.reported_qty || '')} бр.</b> от детайл <b style="color:#0369a1;">${safeReportedPart}</b>,  
                    но в системата ${missingTargetInfo} <b>${escapeHtml(tObj.prev_qty || 0)} бр.</b> (недостиг: <b>${escapeHtml(tObj.missing_qty || '')} бр.</b>)!
                    <br><br>
                    ${actionHint}
                `;
            }

            const directReconcileBtnHtml = canDirectReconcile
                ? `<button type="button" class="andon-ack-btn" onclick="openDirectReconcileModal(${Number(alertItem.id)})" style="background: #16a34a; font-weight: 900; font-size: 0.95em; box-shadow: 0 4px 12px rgba(22, 163, 74, 0.35);">
                            📝 ДООТЧЕТИ ${safeMissingQty} бр. ТУК
                        </button>`
                : '';

            banner.innerHTML = `
                <div class="terminal-andon-alert" style="border-left: 6px solid #ea580c; background: #fff7ed;">
                    <div class="andon-header">
                        <div class="andon-title" style="color: #c2410c;">
                            <span>🔔</span>
                            <span>РАЗМИНАВАНЕ В ОТЧЕТИТЕ: ${canDirectReconcile ? 'НУЖНО ДООТЧИТАНЕ!' : 'ПРОВЕРКА НА НАЛИЧНОСТ'}</span>
                        </div>
                        <span class="andon-badge" style="background: #ea580c; color: white;">${canDirectReconcile ? 'Доотчитане' : 'Разминаване'}</span>
                    </div>
                    <div class="andon-body" style="color: #1e293b;">
                        ${bodyText}
                    </div>
                    <div class="andon-actions" style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                        ${directReconcileBtnHtml}${jumpToTaskBtnHtml}
                        <button type="button" class="andon-ack-btn" onclick="acknowledgeTerminalAndon(${Number(alertItem.id)})" style="background: #64748b; font-size: 0.85em;">
                            👌 Скрий сигнала
                        </button>
                        ${myAlerts.length > 1 ? `<span style="font-size:0.82em; color:#9a3412; font-weight:700;">+ още ${myAlerts.length - 1} сигнала</span>` : ''}
                    </div>
                </div>
            `;
        } else {
            banner.innerHTML = `
                <div class="terminal-andon-alert">
                    <div class="andon-header">
                        <div class="andon-title">
                            <span>🔔</span>
                            <span>СПЕШЕН СИГНАЛ ЗА БРОЙКИ ОТ ЦЕХА!</span>
                        </div>
                        <span class="andon-badge">Чакаща операция</span>
                    </div>
                    <div class="andon-body">
                        Колегата <b>${escapeHtml(reqOperator)}</b> (машина <b>${escapeHtml(reqMachine)}</b>${reqOp ? ', оп. ' + escapeHtml(reqOp) : ''}) 
                        е блокиран и спешно чака за детайл <b style="color:#0369a1; font-size:1.08em;">${escapeHtml(targetPart)}</b>!
                        <br><br>
                        👉 <b>Към вас:</b> Моля, ако имате изработени бройки на <b>Оп. ${escapeHtml(targetOpNum)} (${escapeHtml(targetOpName)})</b>, отчетете ги на терминала, за да отпушите веригата!
                    </div>
                    <div class="andon-actions" style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">${jumpToTaskBtnHtml}
                        <button type="button" class="andon-ack-btn" onclick="acknowledgeTerminalAndon(${Number(alertItem.id)})">
                            👌 Разбрах / Работя по него
                        </button>
                        ${myAlerts.length > 1 ? `<span style="font-size:0.82em; color:#9a3412; font-weight:700;">+ още ${myAlerts.length - 1} сигнала</span>` : ''}
                    </div>
                </div>
            `;
        }
        banner.style.display = 'block';
    } catch(err) {
        console.error('checkTerminalAndonAlerts error:', err);
    }
}

if (!window.andonPollInterval) {
    window.andonPollInterval = setInterval(checkTerminalAndonAlerts, 15000);
}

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
