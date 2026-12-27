// traceability.js - Inventory Detective Logic with Timeline, Audit Trail, Nomenclature Resolution & Physical Spot-Check (Revision)

document.getElementById('searchInput').addEventListener('keypress', function(e) {
  if(e.key === 'Enter') startSearch();
});

// Set default dates (Last 30 days)
function formatLocalDateYMD(d) {
    const dt = (d instanceof Date) ? d : new Date(d);
    if (isNaN(dt.getTime())) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function parseLocalDayStart(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return 0;
    const [y, m, d] = parts;
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

function parseLocalDayEndExclusive(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return 0;
    const [y, m, d] = parts;
    return new Date(y, m - 1, d, 23, 59, 59, 999).getTime() + 1;
}

let today = new Date();
let thirtyDaysAgo = new Date();
thirtyDaysAgo.setDate(today.getDate() - 30);

document.getElementById('dateTo').value = formatLocalDateYMD(today);
document.getElementById('dateFrom').value = formatLocalDateYMD(thirtyDaysAgo);

window.fetchUserCheckInStatus = async function() { return true; };

function parseSafeDate(dStr) {
    if (!dStr) return new Date();
    let s = String(dStr).trim();
    if (s.includes('T') && !s.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(s)) {
        s += 'Z';
    }
    return new Date(s);
}

function parseSafeTs(dStr) {
    return parseSafeDate(dStr).getTime() || 0;
}

// Проверка за отчет от Лилава карта (Проба / Серия за проба)
function isProbaOtchet(r) {
    if (!r) return false;
    let p = String(r['ID План'] || '').trim().toUpperCase();
    let st = String(r['Статус'] || '').trim().toUpperCase();
    let note = String(r['Бележка'] || r['Забележка'] || '').trim().toUpperCase();
    let op = String(r['Операция'] || '').trim().toUpperCase();
    let w = String(r['Оператор'] || '').trim().toUpperCase();
    let pId = (r['proba_id'] !== undefined && r['proba_id'] !== null) ? String(r['proba_id']).trim() : '';

    return p.startsWith('PROBA') || p.includes('PROBA') || p.includes('ПРОБА') ||
           st.includes('ПРОБА') || note.includes('ПРОБА') || op.includes('ПРОБА') ||
           w.includes('ПРОБА') || pId !== '';
}

// Нормализация на код / име (запазва '#', '/', '?', '*', '№' като отличителни знаци, напр. "Чаша Вар. 11#" vs "Чаша Вар. 11", "Кух вал #" vs "Кух вал", "1/4\"" vs "№14")
function normalizePartCode(str) {
    return String(str || '').replace(/[^а-яА-Яa-zA-Z0-9#/?*№]/g, '').toLowerCase();
}

function escapeTraceHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeTraceJsAttr(str) {
    return escapeTraceHtml(
        String(str === null || str === undefined ? '' : str)
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/"/g, '\\"')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
    );
}

async function fetchAllRows(buildQuery, pageSize = 1000) {
    let all = [];
    let start = 0;
    let useIdOrder = true;
    while (true) {
        let q = buildQuery();
        if (useIdOrder) q = q.order('id', { ascending: true });
        const { data, error } = await q.range(start, start + pageSize - 1);
        if (error) {
            if (useIdOrder && start === 0 && (error.code === '42703' || /column.*id.*does not exist/i.test(String(error.message || '')))) {
                useIdOrder = false;
                continue;
            }
            throw error;
        }
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < pageSize) break;
        start += pageSize;
    }
    return all;
}

function isManualAdjustmentOtchet(r) {
    if (!r) return false;
    let w = String(r['Оператор'] || '').trim().toLowerCase();
    return w.includes('корекция наличност') || w.includes('система (корекция') || w.includes('ръчно добавен') || w.includes('логистика');
}

function isExpeditionOtchet(r) {
    if (!r) return false;
    let w = String(r['Оператор'] || '').trim().toLowerCase();
    return w.includes('система (експедиция');
}

function isSystemOtchet(r) {
    if (!r) return false;
    let w = String(r['Оператор'] || '').trim().toLowerCase();
    return w === 'система' || w.startsWith('система ') || w.startsWith('система(') || w.includes('система (');
}

// 0. Зареждане на Номенклатура, BOM и Склад Материали
let nomList = [];
let nomMap = {}; // normCode -> nom, normName -> nom
let bomCache = [];
let skladMap = {}; // upperCode / normCode -> { code, stock, unit }

async function loadStaticData() {
    try {
        const [nomData, bomData, skladData] = await Promise.all([
            fetchAllRows(() => client.from('Номенклатура').select('*')).catch(e => { console.warn('Номенклатура load error:', e); return null; }),
            fetchAllRows(() => client.from('bom').select('*')).catch(e => { console.warn('BOM load error:', e); return null; }),
            fetchAllRows(() => client.from('sklad').select('*')).catch(e => { console.warn('sklad load error:', e); return null; })
        ]);

        if (nomData) {
            nomList = nomData;
            const dl = document.getElementById('dl_trace_parts');
            let optHtml = '';
            nomData.forEach(n => {
                let code = String(n['ID Детайл'] || '').trim();
                let name = String(n['Вътрешно име'] || '').trim();
                let normC = normalizePartCode(code);
                let normN = normalizePartCode(name);
                if (normC) nomMap[normC] = n;
                if (normN) nomMap[normN] = n;
                if (code && name && code.toLowerCase() !== name.toLowerCase()) {
                    optHtml += `<option value="${escapeTraceHtml(code)}">${escapeTraceHtml(name)}</option>`;
                    optHtml += `<option value="${escapeTraceHtml(name)}">${escapeTraceHtml(code)}</option>`;
                } else if (code) {
                    optHtml += `<option value="${escapeTraceHtml(code)}"></option>`;
                }
            });
            if (dl) dl.innerHTML = optHtml;
        }

        if (bomData) {
            bomCache = bomData;
        }

        if (skladData) {
            skladData.forEach(s => {
                let code = String(s['ID Детайл'] || '').trim();
                if (!code) return;
                let cNorm = normalizePartCode(code);
                let entry = {
                    code: code,
                    stock: parseFloat(s['Остатък']) || 0,
                    unit: s['Мерна единица'] || 'бр.'
                };
                skladMap[code.toUpperCase()] = entry;
                if (cNorm) skladMap[cNorm] = entry;
            });
        }
    } catch (e) {
        console.warn('Номенклатура/BOM/Склад: грешка при начално зареждане:', e);
    }
}
let staticDataPromise = null;

window.addEventListener('DOMContentLoaded', () => {
    window.whenAdminSubpageReady(client, () => {
        staticDataPromise = loadStaticData();
        try {
            const urlParams = new URLSearchParams(window.location.search);
            const searchVal = urlParams.get('search');
            if (searchVal) {
                const inp = document.getElementById('searchInput');
                if (inp) {
                    inp.value = searchVal;
                    setTimeout(() => {
                        if (typeof startSearch === 'function') startSearch();
                    }, 400);
                }
            }
        } catch(e) {
            console.warn('URL search parse error:', e);
        }
    });
});

async function fetchInBatches(table, select, col, values, chunkSize = 25) {
    if (!values || values.length === 0) return [];
    const specialRe = /["'(),#\\]/;
    const uniqueVals = Array.from(new Set(values.map(v => String(v || '')).filter(Boolean)));
    const safeValues = uniqueVals.filter(v => !specialRe.test(v));
    const specialValues = uniqueVals.filter(v => specialRe.test(v));

    let chunks = [];
    for (let i = 0; i < safeValues.length; i += chunkSize) {
        chunks.push(safeValues.slice(i, i + chunkSize));
    }

    const safePromises = chunks.map(async (chunk) => {
        try {
            let rows = [];
            let sr = 0;
            while (true) {
                let { data, error } = await client.from(table).select(select).in(col, chunk).range(sr, sr + 999);
                if (error) {
                    console.warn(`fetchInBatches error (${table}):`, error);
                    break;
                }
                if (!data || data.length === 0) break;
                rows.push(...data);
                if (data.length < 1000) break;
                sr += 1000;
            }
            return rows;
        } catch (e) {
            console.warn(`fetchInBatches exception (${table}):`, e);
            return [];
        }
    });

    const specialPromises = specialValues.map(async (val) => {
        try {
            let rows = [];
            let sr = 0;
            while (true) {
                let { data, error } = await client.from(table).select(select).eq(col, val).range(sr, sr + 999);
                if (error) {
                    console.warn(`fetchInBatches eq error (${table}, ${val}):`, error);
                    break;
                }
                if (!data || data.length === 0) break;
                rows.push(...data);
                if (data.length < 1000) break;
                sr += 1000;
            }
            return rows;
        } catch (e) {
            console.warn(`fetchInBatches eq exception (${table}, ${val}):`, e);
            return [];
        }
    });

    const chunkResults = await Promise.all([...safePromises, ...specialPromises]);
    return chunkResults.flat();
}

async function fetchTargetRobust(table, searchCol, primaryStr, secondaryStr) {
    let exactIds = Array.from(new Set([primaryStr, secondaryStr].filter(Boolean)));
    let rows = await fetchInBatches(table, '*', searchCol, exactIds);
    if (rows.length > 0) return rows;

    // Fallback за търсене без значение от главни/малки букви, ако детайлът липсва в Номенклатура
    let tokens = (primaryStr || '').split(/[^а-яА-Яa-zA-Z0-9]+/).filter(t => t.length > 0);
    if (tokens.length === 0) return [];
    let allData = [];
    let sr = 0;
    while (true) {
        let q = client.from(table).select('*').range(sr, sr + 999);
        tokens.forEach(t => { q = q.ilike(searchCol, `%${t}%`); });
        let { data, error } = await q;
        if (error || !data || data.length === 0) break;
        allData.push(...data);
        if (data.length < 1000) break;
        sr += 1000;
    }
    return allData;
}

let globalTimeline = {}; // { 'YYYY-MM-DD': { rawOtcheti: [], parentOtcheti: [] } }
let globalAllData = { rawOtcheti: [], parentOtcheti: [], childrenBOM: [], parentsBOM: [], tRoutes: [], currentStock: 0, targetId: '', targetName: '', auditHistory: [], recentChecks: [] };
let currentSelectedDateKey = 'ALL';
let filterFromTs = 0;
let filterToTs = 0;

async function startSearch() {
  const input = document.getElementById('searchInput').value.trim();
  const dateFrom = document.getElementById('dateFrom').value;
  const dateTo = document.getElementById('dateTo').value;
  
  if (!input) return Swal.fire('Грешка', 'Въведете детайл или изберете от списъка!', 'warning');
  if (!dateFrom || !dateTo) return Swal.fire('Грешка', 'Изберете период!', 'warning');

  document.getElementById('workspace').innerHTML = '<div style="margin:auto; color:var(--text-muted); font-size:1.2rem; font-weight: 600;">Анализиране на потока... ⏳</div>';
  document.getElementById('timelineContainer').innerHTML = '';

  try {
      await fetchDataForPeriod(input, dateFrom, dateTo);
      currentSelectedDateKey = 'ALL';
      currentTraceLedgerFilter = 'all';
      renderTimeline();
      renderVSM('ALL');
  } catch (e) {
      console.error(e);
      document.getElementById('workspace').innerHTML = `<div style="margin:auto; color:var(--danger); font-size: 1.2rem;">Грешка: ${escapeTraceHtml(e.message)}</div>`;
  }
}

window.jumpToPart = function(partName) {
  if (!partName) return;
  const sInput = document.getElementById('searchInput');
  if (sInput) {
      sInput.value = partName;
      startSearch();
  }
};

async function fetchDataForPeriod(rawInput, dateFrom, dateTo) {
    if (typeof window.ensureAdminSubpageAuth === 'function') {
        await window.ensureAdminSubpageAuth(client);
    }
    if (!staticDataPromise) staticDataPromise = loadStaticData();
    await staticDataPromise;

    let cleanInput = rawInput.trim();
    let inputLower = cleanInput.toLowerCase();
    let inputNorm = normalizePartCode(cleanInput);
    let inputHasHash = inputNorm.includes('#');

    // 0. Търсим съответствие в Номенклатура (първо точно съвпадение, после нормализирано с '#', накрая частично със същия '#' признак)
    let matchedNom = nomList.find(n => {
        let c = String(n['ID Детайл'] || '').trim().toLowerCase();
        let nm = String(n['Вътрешно име'] || '').trim().toLowerCase();
        return (c && c === inputLower) || (nm && nm === inputLower);
    }) || nomMap[inputNorm] || null;
    if (!matchedNom && nomList.length > 0) {
        matchedNom = nomList.find(n => {
            let c = normalizePartCode(n['ID Детайл']);
            let nm = normalizePartCode(n['Вътрешно име']);
            return (c && c.includes('#') === inputHasHash && (c === inputNorm || inputNorm.includes(c) || c.includes(inputNorm))) ||
                   (nm && nm.includes('#') === inputHasHash && (nm === inputNorm || inputNorm.includes(nm) || nm.includes(inputNorm)));
        });
    }

    let searchCode = matchedNom ? String(matchedNom['ID Детайл'] || '').trim() : cleanInput;
    let searchName = matchedNom ? String(matchedNom['Вътрешно име'] || '').trim() : cleanInput;

    let normCodes = new Set([
        inputNorm,
        normalizePartCode(searchCode),
        normalizePartCode(searchName)
    ]);
    normCodes.delete('');

    globalAllData.targetId = searchCode || cleanInput;
    globalAllData.targetName = searchName || searchCode || cleanInput;

    filterFromTs = parseLocalDayStart(dateFrom);
    filterToTs = parseLocalDayEndExclusive(dateTo);
    globalTimeline = {};

    // 3. Подготвяме BOM деца и суровини синхронно от кеша
    if (bomCache.length === 0) {
        try {
            let bData = await fetchAllRows(() => client.from('bom').select('*'));
            if (bData) bomCache = bData;
        } catch(e) { console.warn('BOM fetch error:', e); }
    }

    let childrenRaw = [];
    let seenChildNorms = new Set();

    // 3.1 Търсене в BOM таблицата (детайли и материали, вложени в детайла)
    (bomCache || []).forEach(b => {
        let pNorm = normalizePartCode(b['ID Родител']);
        let matchesParent = normCodes.has(pNorm);
        if (matchesParent) {
            let cCode = String(b['ID Компонент'] || '').trim();
            let cNorm = normalizePartCode(cCode);
            if (cCode && !seenChildNorms.has(cNorm) && !normCodes.has(cNorm)) {
                seenChildNorms.add(cNorm);
                let cNom = nomMap[cNorm] || null;
                let cSkl = skladMap[cCode.toUpperCase()] || skladMap[cNorm] || null;
                let cUnit = (cNom && cNom['Единици']) || (cSkl && cSkl.unit) || b['Единици'] || 'бр.';
                childrenRaw.push({
                    'ID Родител': b['ID Родител'],
                    'ID Компонент': cCode,
                    'Количество': b['Количество'] || 1,
                    'Единици': cUnit,
                    'Влага се на Оп. №': b['Влага се на Оп. №'],
                    'source': 'bom'
                });
            }
        }
    });

    // 3.2 Търсене в Номенклатура (детайли, чийто ID Родител сочи към текущия детайл)
    (nomList || []).forEach(n => {
        let pNorm = normalizePartCode(n['ID Родител']);
        let matchesParent = normCodes.has(pNorm);
        if (matchesParent) {
            let cCode = String(n['ID Детайл'] || '').trim();
            let cNorm = normalizePartCode(cCode);
            if (cCode && !seenChildNorms.has(cNorm) && !normCodes.has(cNorm)) {
                seenChildNorms.add(cNorm);
                let cNom = nomMap[cNorm] || null;
                let cSkl = skladMap[cCode.toUpperCase()] || skladMap[cNorm] || null;
                let cUnit = (cNom && cNom['Единици']) || (cSkl && cSkl.unit) || n['Единици'] || 'бр.';
                childrenRaw.push({
                    'ID Родител': globalAllData.targetName,
                    'ID Компонент': cCode,
                    'Количество': n['Разходна норма'] || 1,
                    'Единици': cUnit,
                    'source': 'nomenklatura'
                });
            }
        }
    });

    // 3.3 Изходен материал / Заготовка / Суровина на самия детайл (от Номенклатура)
    if (matchedNom) {
        let originMat = String(matchedNom['ID Родител'] || '').trim();
        let oNorm = normalizePartCode(originMat);
        if (originMat && !seenChildNorms.has(oNorm) && !normCodes.has(oNorm)) {
            seenChildNorms.add(oNorm);
            let oNom = nomMap[oNorm] || null;
            let oSkl = skladMap[originMat.toUpperCase()] || skladMap[oNorm] || null;
            let originUnit = (oNom && oNom['Единици']) || (oSkl && oSkl.unit) || 'бр.';
            childrenRaw.push({
                'ID Родител': globalAllData.targetName,
                'ID Компонент': originMat,
                'Количество': matchedNom['Разходна норма'] || 1,
                'Единици': originUnit,
                'isMaterial': true,
                'source': 'nom_parent'
            });
        }
    }

    globalAllData.childrenBOM = childrenRaw;

    // 4. Подготвяме BOM родители (изделия, в които се влага детайлът: от BOM и от Номенклатура -> ID Родител)
    let parentsRaw = [];
    let seenParentNorms = new Set();

    (bomCache || []).forEach(b => {
        let cNorm = normalizePartCode(b['ID Компонент']);
        let matchesComp = normCodes.has(cNorm);
        if (matchesComp) {
            let pCode = String(b['ID Родител'] || '').trim();
            let pNorm = normalizePartCode(pCode);
            if (pCode && !seenParentNorms.has(pNorm) && !normCodes.has(pNorm)) {
                seenParentNorms.add(pNorm);
                parentsRaw.push(b);
            }
        }
    });

    (nomList || []).forEach(n => {
        let originParent = normalizePartCode(n['ID Родител']);
        if (originParent && normCodes.has(originParent)) {
            let pCode = String(n['ID Детайл'] || '').trim();
            let pNorm = normalizePartCode(pCode);
            if (pCode && !seenParentNorms.has(pNorm) && !normCodes.has(pNorm)) {
                seenParentNorms.add(pNorm);
                parentsRaw.push({
                    'ID Родител': pCode,
                    'ID Компонент': globalAllData.targetName || searchCode,
                    'Количество': n['Разходна норма'] || 1,
                    'source': 'nom_parent'
                });
            }
        }
    });

    globalAllData.parentsBOM = parentsRaw;
    globalAllData.parentOtcheti = [];
    globalAllData.parentRoutes = {};

    // Събираме всички алиаси (код и вътрешно име) за родителите и ги свързваме към каноничното име в BOM
    let parentNamesUnique = [...new Set(globalAllData.parentsBOM.map(b => String(b['ID Родител'] || '').trim()).filter(Boolean))];
    let pNormsSet = new Set();
    let parentAliasMap = {};
    let parentAliasesSet = new Set();
    parentNamesUnique.forEach(p => {
        let canonicalNorm = normalizePartCode(p);
        if (canonicalNorm) {
            pNormsSet.add(canonicalNorm);
            parentAliasMap[canonicalNorm] = canonicalNorm;
        }
        parentAliasesSet.add(p);
        let pNom = nomMap[canonicalNorm];
        if (pNom) {
            if (pNom['ID Детайл']) {
                let idStr = String(pNom['ID Детайл']).trim();
                let idNorm = normalizePartCode(idStr);
                parentAliasesSet.add(idStr);
                if (idNorm) { pNormsSet.add(idNorm); parentAliasMap[idNorm] = canonicalNorm; }
            }
            if (pNom['Вътрешно име']) {
                let intStr = String(pNom['Вътрешно име']).trim();
                let intNorm = normalizePartCode(intStr);
                parentAliasesSet.add(intStr);
                if (intNorm) { pNormsSet.add(intNorm); parentAliasMap[intNorm] = canonicalNorm; }
            }
        }
    });
    globalAllData.parentAliasMap = parentAliasMap;
    let parentQueryIds = Array.from(parentAliasesSet);

    // 5. Паралелно извличане на маршрути, отчети, родители, склад, одити и ревизии
    const [
        rDataRes,
        targetOtchRes,
        pRoutesRes,
        pOtchRes,
        invRes,
        auditRes,
        chkRes
    ] = await Promise.all([
        fetchTargetRobust('marshruti', 'Код на детайла', searchCode, searchName !== searchCode ? searchName : cleanInput).catch(() => []),
        fetchTargetRobust('otcheti', 'ID Детайл', searchCode, searchName !== searchCode ? searchName : cleanInput).catch(() => []),
        parentQueryIds.length > 0 ? fetchInBatches('marshruti', '*', 'Код на детайла', parentQueryIds, 35).catch(() => []) : Promise.resolve([]),
        parentQueryIds.length > 0 ? fetchInBatches('otcheti', '*', 'ID Детайл', parentQueryIds, 25).catch(() => []) : Promise.resolve([]),
        fetchAllRows(() => client.from('inventory').select('*')).then(data => ({ data }), () => ({ data: [] })),
        fetchAllRows(() => client.from('audit_logs').select('*').in('table_name', ['inventory', 'inventory_gp', 'inventory_wip', 'sklad']).order('changed_at', { ascending: false })).then(data => ({ data }), () => ({ data: [] })),
        fetchAllRows(() => client.from('inventory_checks').select('*').order('created_at', { ascending: false })).then(data => ({ data }), () => ({ data: [] }))
    ]);

    // 1) Целеви маршрути
    let rData = rDataRes || [];
    globalAllData.routesSetNorm = new Set();
    rData.forEach(r => globalAllData.routesSetNorm.add(normalizePartCode(r['Код на детайла'])));
    globalAllData.tRoutes = rData.filter(r => normCodes.has(normalizePartCode(r['Код на детайла'])));
    globalAllData.tRoutes.sort((a,b) => parseInt(a['№ Операция']||0) - parseInt(b['№ Операция']||0));

    // 2) Целеви отчети
    let rawOtcheti = targetOtchRes || [];
    globalAllData.rawOtcheti = [];
    rawOtcheti.forEach(r => {
        let dbId = normalizePartCode(r['ID Детайл']);
        if (!normCodes.has(dbId)) return;
        globalAllData.rawOtcheti.push(r);
        let dTs = parseSafeTs(r['Дата']);
        if (dTs >= filterFromTs && dTs < filterToTs) {
            let dateStr = formatLocalDateYMD(parseSafeDate(r['Дата']));
            if (dateStr) {
                if (!globalTimeline[dateStr]) globalTimeline[dateStr] = { rawOtcheti: [], parentOtcheti: [] };
                globalTimeline[dateStr].rawOtcheti.push(r);
            }
        }
    });
    globalAllData.rawOtcheti.sort((a,b) => parseSafeTs(a['Дата']) - parseSafeTs(b['Дата']));
    let fChainSet = new Set();
    globalAllData.rawOtcheti.forEach(r => {
        let op = String(r['Операция'] || 'Без оп.').trim().toUpperCase();
        fChainSet.add(op);
    });
    globalAllData.fallbackOpChain = Array.from(fChainSet);

    // 4) Маршрути и отчети на родителите
    if (globalAllData.parentsBOM.length > 0) {
        (pRoutesRes || []).forEach(r => {
            let rawPN = normalizePartCode(r['Код на детайла']);
            let pN = (globalAllData.parentAliasMap && globalAllData.parentAliasMap[rawPN]) || rawPN;
            if (!globalAllData.parentRoutes[pN]) globalAllData.parentRoutes[pN] = [];
            globalAllData.parentRoutes[pN].push(r);
        });
        for (let pN in globalAllData.parentRoutes) {
            globalAllData.parentRoutes[pN].sort((a,b) => (parseInt(a['№ Операция'])||0) - (parseInt(b['№ Операция'])||0));
        }
        globalAllData.parentsBOM.forEach(b => {
            let pNorm = normalizePartCode(b['ID Родител']);
            let injOpNum = parseInt(b['Влага се на Оп. №']);
            let pR = globalAllData.parentRoutes[pNorm] || [];
            let targetOpName = null;
            if (pR.length > 0) {
                if (!isNaN(injOpNum)) {
                    let match = pR.find(r => parseInt(r['№ Операция']) === injOpNum);
                    if (match) targetOpName = String(match['Име на операция']).trim().toUpperCase();
                }
                if (!targetOpName) targetOpName = String(pR[0]['Име на операция']).trim().toUpperCase();
            }
            b.targetOpNameCache = targetOpName;
        });

        (pOtchRes || []).forEach(r => {
            let dbId = normalizePartCode(r['ID Детайл']);
            if (pNormsSet.has(dbId)) {
                globalAllData.parentOtcheti.push(r);
                let dTs = parseSafeTs(r['Дата']);
                if (dTs >= filterFromTs && dTs < filterToTs) {
                    let dateStr = formatLocalDateYMD(parseSafeDate(r['Дата']));
                    if (dateStr) {
                        if (!globalTimeline[dateStr]) globalTimeline[dateStr] = { rawOtcheti: [], parentOtcheti: [] };
                        globalTimeline[dateStr].parentOtcheti.push(r);
                    }
                }
            }
        });
    }

    // 5) Текущ склад от таблица 'inventory'
    globalAllData.currentStock = 0;
    globalAllData.stockByOp = {};
    globalAllData.invRows = [];
    let allStock = (invRes && invRes.data) ? invRes.data : [];
    allStock.forEach(i => {
        let dbId = normalizePartCode(i['ID Детайл']);
        let dbName = normalizePartCode(i['Име']);
        if (normCodes.has(dbId) || normCodes.has(dbName)) {
            let qty = (i['Общо'] !== undefined && i['Общо'] !== null)
                ? i['Общо']
                : ((i['Количество'] !== undefined && i['Количество'] !== null) ? i['Количество'] : i['Свободни']);
            let numQty = (parseFloat(String(qty || '0').replace(',', '.')) || 0);
            globalAllData.currentStock += numQty;

            let op = String(i['Операция'] || '').trim().toLowerCase();
            if (!globalAllData.stockByOp[op]) globalAllData.stockByOp[op] = 0;
            globalAllData.stockByOp[op] += numQty;
            globalAllData.invRows.push(i);
        }
    });

    // 6) Одит история за движенията в склада
    globalAllData.auditHistory = [];
    let auditData = (auditRes && auditRes.data) ? auditRes.data : [];
    auditData.forEach(l => {
        let n = l.new_data || {};
        let o = l.old_data || {};
        let id1 = normalizePartCode(n['ID Детайл'] || n['Име']);
        let id2 = normalizePartCode(o['ID Детайл'] || o['Име']);
        if (normCodes.has(id1) || normCodes.has(id2)) {
            globalAllData.auditHistory.push(l);
        }
    });

    // 7) Скорошни физически ревизии от inventory_checks
    globalAllData.recentChecks = [];
    let chkData = (chkRes && chkRes.data) ? chkRes.data : [];
    chkData.forEach(c => {
        let pId = normalizePartCode(c.part_id);
        let pNm = normalizePartCode(c.part_name);
        if (normCodes.has(pId) || normCodes.has(pNm)) {
            globalAllData.recentChecks.push(c);
        }
    });
}

function renderTimeline() {
    const container = document.getElementById('timelineContainer');
    let dates = Object.keys(globalTimeline).sort();
    
    if (dates.length === 0) {
        container.innerHTML = '<div style="color:var(--text-muted); margin:auto; font-weight:600;">Няма намерени отчети за избрания период.</div>';
        return;
    }
    
    let isAllActive = (currentSelectedDateKey === 'ALL');
    let html = `
        <div style="cursor:pointer; display:flex; flex-direction:column; align-items:center;" onclick="renderVSM('ALL')" id="tl_node_ALL">
            <div style="width:12px; height:12px; background:${isAllActive ? 'var(--primary)' : '#64748b'}; border-radius:50%; margin-bottom:5px; box-shadow:${isAllActive ? '0 0 10px var(--primary)' : 'none'}; transition:0.2s;"></div>
            <div style="color:${isAllActive ? 'white' : '#94a3b8'}; font-size:0.8rem; font-weight:bold;">ЦЕЛИЯТ ПЕРИОД</div>
        </div>
        <div style="width:2px; height:20px; background:#475569;"></div>
    `;
    
    dates.forEach(d => {
        let displayD = d.split('-').reverse().join('.');
        let isActive = (currentSelectedDateKey === d);
        let hasProba = false;
        if (globalTimeline[d]) {
            hasProba = (globalTimeline[d].rawOtcheti || []).some(isProbaOtchet) ||
                       (globalTimeline[d].parentOtcheti || []).some(isProbaOtchet);
        }
        let dotColor = isActive ? 'var(--primary)' : (hasProba ? '#a855f7' : '#94a3b8');
        let dotShadow = isActive ? '0 0 10px var(--primary)' : (hasProba ? '0 0 10px #a855f7' : 'none');
        html += `
        <div style="cursor:pointer; display:flex; flex-direction:column; align-items:center; opacity:${isActive ? '1' : '0.85'}; transition:0.2s;" onclick="renderVSM('${d}')" id="tl_node_${d}">
            <div style="width:${isActive ? '13px' : '10px'}; height:${isActive ? '13px' : '10px'}; background:${dotColor}; border-radius:50%; margin-bottom:5px; box-shadow:${dotShadow};"></div>
            <div style="color:${isActive ? '#38bdf8' : (hasProba ? '#c084fc' : '#cbd5e1')}; font-weight:${isActive || hasProba ? 'bold' : 'normal'}; font-size:0.75rem; display:flex; align-items:center; gap:2px;">
                ${hasProba ? '<span>🧪</span>' : ''}<span>${displayD}</span>
            </div>
        </div>
        <div style="height:1px; width:30px; background:#334155;"></div>
        `;
    });
    
    container.innerHTML = html;
}

let currentTraceLedgerFilter = 'all';
window.__currentTraceLedgerRows = [];

function extractAuditQtyInfo(log) {
    let o = log.old_data || {};
    let n = log.new_data || {};
    let oq = o['Количество'] !== undefined ? parseFloat(o['Количество']) : (o['Общо'] !== undefined ? parseFloat(o['Общо']) : null);
    let nq = n['Количество'] !== undefined ? parseFloat(n['Количество']) : (n['Общо'] !== undefined ? parseFloat(n['Общо']) : null);
    if (nq === null && n['Ново Количество'] !== undefined) nq = parseFloat(n['Ново Количество']);
    if (log.action_type === 'INSERT' && oq === null) oq = 0;
    let diffQty = (oq !== null && nq !== null) ? (nq - oq) : (nq || 0);
    let opRaw = String(n['Операция'] || o['Операция'] || '').trim();
    return { o, n, oq, nq, diffQty, opRaw };
}

function getAuditPriority(log) {
    if (log.action_type === 'REVISION') return 4;
    if (log.action_type === 'MANUAL_ADJUSTMENT') return 3;
    let n = log.new_data || {};
    if (n['Ново Количество'] !== undefined || n['Разлика'] !== undefined) return 2;
    return 1;
}

function isFinishedStockOp(opStr) {
    let s = String(opStr || '').toLowerCase();
    return s.includes('готов') || s.includes('склад');
}

function dedupeAuditLogs(logs) {
    if (!Array.isArray(logs) || logs.length <= 1) return logs || [];
    let sorted = logs.slice().sort((a, b) => {
        let ta = parseSafeTs(a.changed_at);
        let tb = parseSafeTs(b.changed_at);
        if (Math.abs(tb - ta) < 5000) {
            return getAuditPriority(b) - getAuditPriority(a);
        }
        return tb - ta;
    });

    let kept = [];
    sorted.forEach(log => {
        let ts = parseSafeTs(log.changed_at);
        let info = extractAuditQtyInfo(log);
        let opNorm = normalizePartCode(info.opRaw);
        let dupTarget = kept.find(k => {
            if (Math.abs(parseSafeTs(k.changed_at) - ts) >= 5000) return false;
            let kInfo = extractAuditQtyInfo(k);
            let kOpNorm = normalizePartCode(kInfo.opRaw);
            let sameOp = (!opNorm || !kOpNorm || opNorm === kOpNorm);
            if (sameOp && info.oq === kInfo.oq && info.nq === kInfo.nq) return true;
            // Сливане на REVISION (последна операция) с тригерния запис върху 'готов продукт' / 'склад'
            if (k.action_type === 'REVISION' && getAuditPriority(log) === 1 && info.nq === kInfo.nq && isFinishedStockOp(info.opRaw)) {
                k._mergedFinishedStock = true;
                return true;
            }
            return false;
        });
        if (!dupTarget) kept.push({ ...log });
    });
    return kept;
}

function formatOpDisplayLabel(opStr) {
    let raw = String(opStr || '').trim();
    if (!raw || raw.toLowerCase() === 'готов продукт') return 'Готов склад';
    return raw;
}

function classifyTraceAuditLog(log) {
    let dStr = parseSafeDate(log.changed_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    let logTs = parseSafeTs(log.changed_at);
    let { o, n, oq, nq, diffQty, opRaw } = extractAuditQtyInfo(log);
    let opDisplay = formatOpDisplayLabel(opRaw);
    let hasAdminPayload = (n['Ново Количество'] !== undefined || n['Разлика'] !== undefined);

    // 1. Проверка за Ревизия
    let matchRev = null;
    if (log.action_type === 'REVISION') {
        matchRev = { checked_by: n['Проверил'], notes: n['Бележка'] };
    } else if (globalAllData.recentChecks && globalAllData.recentChecks.length > 0) {
        matchRev = globalAllData.recentChecks.find(c => {
            let cTs = parseSafeTs(c.created_at);
            let tDiff = Math.abs(cTs - logTs);
            let qtyMatch = (nq !== null && Math.abs((parseFloat(c.actual_qty) || 0) - nq) < 0.01) ||
                           (Math.abs((parseFloat(c.difference) || 0) - diffQty) < 0.01);
            return tDiff < 300000 && qtyMatch;
        });
    }

    if (matchRev) {
        let checker = escapeTraceHtml(matchRev.checked_by || 'Админ');
        let noteText = matchRev.notes ? ` („${escapeTraceHtml(matchRev.notes)}“)` : '';
        let revOpLabel = (log._mergedFinishedStock || n['Готов склад'] === true) && opDisplay !== 'Готов склад'
            ? `${opDisplay} (Готов склад)`
            : opDisplay;
        return {
            ts: logTs, dateStr: dStr, category: 'revision',
            badge: '📋 Ревизия', badgeBg: 'rgba(56,189,248,0.18)', badgeColor: '#38bdf8',
            opLabel: revOpLabel, oq, nq, diffQty,
            detailText: `<b>${checker}</b> засече физически склада${noteText}`
        };
    }

    // 2. Търсим съвпадащ отчет на самия детайл
    let matchOtchet = null;
    if (globalAllData.rawOtcheti && globalAllData.rawOtcheti.length > 0) {
        let expectedDelta = (oq !== null && nq !== null) ? diffQty : (nq || 0);
        let targetQty = Math.abs(expectedDelta);
        let opRawNorm = normalizePartCode(opRaw);
        let opIsFinished = isFinishedStockOp(opRaw);
        let lastRouteOpNorm = (globalAllData.tRoutes && globalAllData.tRoutes.length > 0)
            ? normalizePartCode(globalAllData.tRoutes[globalAllData.tRoutes.length - 1]['Име на операция'] || globalAllData.tRoutes[globalAllData.tRoutes.length - 1]['Име'])
            : '';
        let isFinishedOrLast = opIsFinished || (lastRouteOpNorm && opRawNorm === lastRouteOpNorm);

        let candidates = globalAllData.rawOtcheti.filter(r => {
            if (String(r['Статус'] || '').trim().toLowerCase() === 'брак') return false;
            let rawQ = parseFloat(r['Количество']) || 0;
            // При намаление (diffQty < 0) положителен отчет на същия детайл важи САМО за преход от междинна към следваща операция (не и за Готов склад / последна оп.)
            if (expectedDelta < 0 && rawQ > 0) {
                if (!opRawNorm || isFinishedOrLast) return false;
                if (normalizePartCode(r['Операция']) === opRawNorm) return false;
            }
            let tDiff = Math.abs(parseSafeTs(r['Дата']) - logTs);
            return Math.abs(Math.abs(rawQ) - targetQty) < 0.01 && tDiff < 600000;
        });
        if (candidates.length > 0) {
            candidates.sort((a, b) => {
                let signA = ((parseFloat(a['Количество']) || 0) >= 0) === (expectedDelta >= 0) ? 0 : 1;
                let signB = ((parseFloat(b['Количество']) || 0) >= 0) === (expectedDelta >= 0) ? 0 : 1;
                if (signA !== signB) return signA - signB;
                if (opRawNorm && !opIsFinished) {
                    let aOpMatch = normalizePartCode(a['Операция']) === opRawNorm;
                    let bOpMatch = normalizePartCode(b['Операция']) === opRawNorm;
                    // При + бройки предпочитаме същата операция; при - бройки (преход напред) предпочитаме следващата операция
                    let prefA = expectedDelta >= 0 ? (aOpMatch ? 0 : 1) : (aOpMatch ? 1 : 0);
                    let prefB = expectedDelta >= 0 ? (bOpMatch ? 0 : 1) : (bOpMatch ? 1 : 0);
                    if (prefA !== prefB) return prefA - prefB;
                }
                let manA = isManualAdjustmentOtchet(a) === (hasAdminPayload || log.action_type === 'MANUAL_ADJUSTMENT') ? 0 : 1;
                let manB = isManualAdjustmentOtchet(b) === (hasAdminPayload || log.action_type === 'MANUAL_ADJUSTMENT') ? 0 : 1;
                if (manA !== manB) return manA - manB;
                return Math.abs(parseSafeTs(a['Дата']) - logTs) - Math.abs(parseSafeTs(b['Дата']) - logTs);
            });
            matchOtchet = candidates[0];
        }
    }

    let opWorker = matchOtchet ? String(matchOtchet['Оператор'] || '').trim() : '';
    let isSysManual = matchOtchet ? isManualAdjustmentOtchet(matchOtchet) : false;
    let isExp = matchOtchet ? isExpeditionOtchet(matchOtchet) : false;
    let isSys = matchOtchet ? isSystemOtchet(matchOtchet) : false;

    if (matchOtchet && isExp && log.action_type !== 'MANUAL_ADJUSTMENT' && !hasAdminPayload) {
        let expActor = opWorker.includes('—') ? opWorker.split('—').slice(1).join('—').trim() : '';
        let expBy = expActor ? ` от <b>${escapeTraceHtml(expActor)}</b>` : '';
        let pPlan = escapeTraceHtml(String(matchOtchet['ID План'] || '').trim());
        return {
            ts: logTs, dateStr: dStr, category: 'manual',
            badge: '🚚 Експедиция', badgeBg: 'rgba(139,92,246,0.18)', badgeColor: '#a78bfa',
            opLabel: formatOpDisplayLabel(opRaw || matchOtchet['Операция']), oq, nq, diffQty,
            detailText: `Експедирани / изписани бройки${expBy}${pPlan ? ' <span style="color:#94a3b8;">(План ' + pPlan + ')</span>' : ''}`
        };
    }

    if (matchOtchet && !isSysManual && !isExp && log.action_type !== 'MANUAL_ADJUSTMENT' && !hasAdminPayload) {
        if (opWorker === 'СИСТЕМА (Спасен)') {
            return {
                ts: logTs, dateStr: dStr, category: 'manual',
                badge: '♻️ Спасен при брак', badgeBg: 'rgba(16,185,129,0.18)', badgeColor: '#10b981',
                opLabel: formatOpDisplayLabel(opRaw || matchOtchet['Операция']), oq, nq, diffQty,
                detailText: 'Върнат здрав компонент след бракуване на сглобка'
            };
        }
        if (isSys) {
            return {
                ts: logTs, dateStr: dStr, category: 'manual',
                badge: '⚙️ Системна промяна', badgeBg: 'rgba(148,163,184,0.18)', badgeColor: '#cbd5e1',
                opLabel: formatOpDisplayLabel(opRaw || matchOtchet['Операция']), oq, nq, diffQty,
                detailText: escapeTraceHtml(opWorker || 'СИСТЕМА')
            };
        }
        let isPr = isProbaOtchet(matchOtchet);
        let pPlan = escapeTraceHtml(String(matchOtchet['ID План'] || '').trim());
        let workerEsc = escapeTraceHtml(opWorker || 'Оператор');
        let otchetQtyVal = parseFloat(matchOtchet['Количество']) || 0;
        let nextOpLabel = formatOpDisplayLabel(matchOtchet['Операция'] || opRaw);

        // Ако в склада операцията намалява при отчитане на положително количество (преход от предходна към следваща операция)
        if (diffQty < 0 && otchetQtyVal > 0) {
            let sourceOpLabel = opRaw ? formatOpDisplayLabel(opRaw) : 'Предходна операция';
            return {
                ts: logTs, dateStr: dStr, category: 'terminal',
                badge: '➡️ Към следваща оп.',
                badgeBg: 'rgba(56,189,248,0.16)',
                badgeColor: '#38bdf8',
                opLabel: sourceOpLabel, oq, nq, diffQty,
                detailText: `Прехвърлени към <b>${escapeTraceHtml(nextOpLabel)}</b> <span style="color:#94a3b8;">(${workerEsc}${pPlan ? ' • План ' + pPlan : ''})</span>`
            };
        }

        return {
            ts: logTs, dateStr: dStr, category: 'terminal',
            badge: isPr ? '🟣 Проба' : '🟢 Терминал',
            badgeBg: isPr ? 'rgba(168,85,247,0.2)' : 'rgba(16,185,129,0.18)',
            badgeColor: isPr ? '#c084fc' : '#10b981',
            opLabel: nextOpLabel, oq, nq, diffQty,
            detailText: isPr
                ? `<b>${workerEsc}</b> отчете по Проба (${pPlan || 'ПРОБА'})`
                : `<b>${workerEsc}</b> отчете работа${pPlan ? ' <span style="color:#94a3b8;">(План ' + pPlan + ')</span>' : ''}`
        };
    }

    // 3. Проверка дали намалението идва от влагане в родител (BOM / Номенклатура ID Родител)
    if (diffQty < 0 && log.action_type !== 'MANUAL_ADJUSTMENT' && !hasAdminPayload && !isSysManual && !isSys && globalAllData.parentOtcheti && globalAllData.parentOtcheti.length > 0) {
        let absDrop = Math.abs(diffQty);
        let parentCandidates = [];
        globalAllData.parentOtcheti.forEach(pr => {
            if (isManualAdjustmentOtchet(pr) || isSystemOtchet(pr)) return;
            let st = String(pr['Статус'] || '').trim().toLowerCase();
            if (st !== 'отчетено' && st !== 'завършено' && st !== 'брак') return;
            let tDiff = Math.abs(parseSafeTs(pr['Дата']) - logTs);
            if (tDiff >= 600000) return;

            let rawPrNorm = normalizePartCode(pr['ID Детайл']);
            let prNorm = (globalAllData.parentAliasMap && globalAllData.parentAliasMap[rawPrNorm]) || rawPrNorm;
            let bomLink = (globalAllData.parentsBOM || []).find(b => normalizePartCode(b['ID Родител']) === prNorm);
            let mult = bomLink ? (parseFloat(String(bomLink['Количество'] || '1').replace(',', '.')) || 1) : 1;
            let prQty = parseFloat(pr['Количество']) || 0;
            if (Math.abs((prQty * mult) - absDrop) < 0.01) {
                let targetOpUpper = bomLink && bomLink.targetOpNameCache ? bomLink.targetOpNameCache : '';
                let prOpUpper = String(pr['Операция'] || '').trim().toUpperCase();
                let opScore = (targetOpUpper && prOpUpper === targetOpUpper) ? 0 : 1;
                parentCandidates.push({ pr, tDiff, opScore });
            }
        });

        if (parentCandidates.length > 0) {
            parentCandidates.sort((a, b) => (a.opScore - b.opScore) || (a.tDiff - b.tDiff));
            let matchedParent = parentCandidates[0].pr;
            let pName = escapeTraceHtml(String(matchedParent['ID Детайл'] || '').trim());
            let pOp = escapeTraceHtml(String(matchedParent['Операция'] || '').trim());
            let pWorker = escapeTraceHtml(String(matchedParent['Оператор'] || 'Оператор').trim());
            let isParentScrap = String(matchedParent['Статус'] || '').trim().toLowerCase() === 'брак';
            return {
                ts: logTs, dateStr: dStr, category: 'consumed',
                badge: isParentScrap ? '🔴 Вложено (брак на родител)' : '🟠 Вложено в друг детайл',
                badgeBg: isParentScrap ? 'rgba(239,68,68,0.18)' : 'rgba(245,158,11,0.18)',
                badgeColor: isParentScrap ? '#f87171' : '#f59e0b',
                opLabel: opDisplay, oq, nq, diffQty,
                detailText: isParentScrap
                    ? `Бракувано при работа по <b>${pName}</b> <span style="color:#94a3b8;">(${pOp ? pOp + ' • ' : ''}${pWorker})</span>`
                    : `Отидоха в <b>${pName}</b> <span style="color:#94a3b8;">(${pOp ? pOp + ' • ' : ''}${pWorker})</span>`
            };
        }
    }

    // 4. Ръчна промяна в Админ
    const adminActorRaw = log.changed_by || n['Извършил'] || log.changed_by_email || (opWorker.includes('—') ? opWorker.split('—').slice(1).join('—').trim() : '');
    const adminActor = adminActorRaw ? escapeTraceHtml(adminActorRaw) : '';
    const whoText = adminActor ? ` от <b>${adminActor}</b>` : ' в Админ';

    if (log.action_type === 'INSERT') {
        return {
            ts: logTs, dateStr: dStr, category: 'manual',
            badge: '📦 Начален запис', badgeBg: 'rgba(16,185,129,0.18)', badgeColor: '#10b981',
            opLabel: opDisplay, oq: 0, nq: nq || 0, diffQty: nq || 0,
            detailText: `Записана наличност в Склад${whoText}`
        };
    }
    if (log.action_type === 'DELETE') {
        return {
            ts: logTs, dateStr: dStr, category: 'manual',
            badge: '🗑️ Изтрит запис', badgeBg: 'rgba(239,68,68,0.18)', badgeColor: '#ef4444',
            opLabel: opDisplay, oq, nq: 0, diffQty: -(oq || 0),
            detailText: `Изтрит ред от Склад${whoText}`
        };
    }
    return {
        ts: logTs, dateStr: dStr, category: 'manual',
        badge: '✏️ Ръчна промяна', badgeBg: 'rgba(245,158,11,0.18)', badgeColor: '#fbbf24',
        opLabel: opDisplay, oq, nq, diffQty,
        detailText: `Променено ръчно в Склад${whoText}`
    };
}

function buildTraceLedgerRows(curFromTs, curToTs) {
    let rows = [];
    let periodAudits = dedupeAuditLogs((globalAllData.auditHistory || []).filter(l => {
        let t = parseSafeTs(l.changed_at);
        return t >= curFromTs && t < curToTs;
    }));
    periodAudits.forEach(l => {
        rows.push(classifyTraceAuditLog(l));
    });

    (globalAllData.rawOtcheti || []).forEach(r => {
        let t = parseSafeTs(r['Дата']);
        if (t < curFromTs || t >= curToTs) return;
        if (String(r['Статус'] || '').trim().toLowerCase() === 'брак') {
            let q = Math.abs(parseFloat(r['Количество']) || 0);
            let w = escapeTraceHtml(String(r['Оператор'] || 'Оператор').trim());
            rows.push({
                ts: t,
                dateStr: parseSafeDate(r['Дата']).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
                category: 'scrap',
                badge: '🔴 Брак',
                badgeBg: 'rgba(239,68,68,0.18)',
                badgeColor: '#ef4444',
                opLabel: formatOpDisplayLabel(r['Операция']),
                oq: null,
                nq: null,
                diffQty: -q,
                detailText: `<b>${w}</b> бракува детайли`
            });
        }
    });

    rows.sort((a, b) => b.ts - a.ts);
    return rows;
}

function renderTraceLedgerRowsHtml(rows, filterCat) {
    let filtered = filterCat === 'all' ? rows : rows.filter(r => r.category === filterCat);
    if (!filtered || filtered.length === 0) {
        return `<tr><td colspan="5" style="text-align:center; padding:24px; color:#94a3b8;">Няма движения в тази категория за избрания период.</td></tr>`;
    }
    return filtered.map(r => {
        let diffVal = parseFloat(r.diffQty) || 0;
        let diffSign = diffVal > 0 ? '+' : '';
        let diffColor = diffVal > 0 ? '#10b981' : (diffVal < 0 ? '#ef4444' : '#94a3b8');
        let stockTransition = (r.oq !== null && r.nq !== null)
            ? `<span style="color:#94a3b8;">${r.oq}</span> <span style="color:#64748b;">➔</span> <b style="color:#f8fafc;">${r.nq} бр.</b>`
            : `<span style="color:#64748b;">—</span>`;
        return `
            <tr style="border-bottom:1px solid #1e293b;">
                <td style="padding:10px 12px; white-space:nowrap; color:#cbd5e1; font-size:0.88rem;">${r.dateStr}</td>
                <td style="padding:10px 12px; color:#f1f5f9; font-size:0.92rem;">
                    <span style="background:${r.badgeBg}; color:${r.badgeColor}; border:1px solid ${r.badgeColor}44; padding:2px 9px; border-radius:12px; font-weight:700; font-size:0.8rem; margin-right:8px; display:inline-block;">${r.badge}</span>
                    <span>${r.detailText}</span>
                </td>
                <td style="padding:10px 12px; color:#93c5fd; font-size:0.86rem; font-weight:600; white-space:nowrap;">${escapeTraceHtml(r.opLabel || '—')}</td>
                <td style="padding:10px 12px; text-align:right; font-weight:900; font-size:0.98rem; color:${diffColor}; white-space:nowrap;">${diffSign}${diffVal} бр.</td>
                <td style="padding:10px 12px; text-align:right; white-space:nowrap; font-size:0.92rem;">${stockTransition}</td>
            </tr>
        `;
    }).join('');
}

function renderTraceLedgerSectionHtml(rows) {
    let counts = { all: rows.length, terminal: 0, consumed: 0, manual: 0, scrap: 0, revision: 0 };
    rows.forEach(r => { if (counts[r.category] !== undefined) counts[r.category]++; });

    let filters = [
        { key: 'all', label: `Всички (${counts.all})` },
        { key: 'terminal', label: `🟢 От терминал (${counts.terminal})` },
        { key: 'consumed', label: `🟠 Вложени в други (${counts.consumed})` },
        { key: 'manual', label: `✏️ Ръчни промени (${counts.manual})` },
        { key: 'scrap', label: `🔴 Брак (${counts.scrap})` },
        { key: 'revision', label: `📋 Ревизии (${counts.revision})` }
    ];

    let buttonsHtml = filters.map(f => {
        let active = currentTraceLedgerFilter === f.key;
        let bg = active ? '#3b82f6' : '#1e293b';
        let color = active ? '#ffffff' : '#cbd5e1';
        let border = active ? '#60a5fa' : '#334155';
        return `<button type="button" class="trace-ledger-filter-btn" data-filter="${f.key}" onclick="setTraceLedgerFilter('${f.key}')" style="background:${bg}; color:${color}; border:1px solid ${border}; padding:5px 12px; border-radius:16px; font-size:0.84rem; font-weight:700; cursor:pointer;">${f.label}</button>`;
    }).join('');

    return `
        <div id="traceLedgerSection" style="width:100%; max-width:1280px; margin:20px auto 0 auto; flex-shrink:0; background:rgba(15,23,42,0.92); border:1px solid #334155; border-radius:10px; padding:18px 20px; box-sizing:border-box; box-shadow:0 8px 24px rgba(0,0,0,0.35);">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:14px;">
                <div>
                    <div style="font-size:1.15rem; font-weight:900; color:#f8fafc;">📜 Дневник на движенията в склада</div>
                    <div style="font-size:0.84rem; color:#94a3b8; margin-top:2px;">Всяка промяна на бройките — от терминал, влагане в друг детайл, ръчна промяна, брак или ревизия</div>
                </div>
                <div id="traceLedgerFilters" style="display:flex; flex-wrap:wrap; gap:6px;">
                    ${buttonsHtml}
                </div>
            </div>
            <div style="overflow-x:auto;">
                <table style="width:100%; border-collapse:collapse; text-align:left;">
                    <thead>
                        <tr style="background:#020617; color:#94a3b8; font-size:0.8rem; text-transform:uppercase; border-bottom:2px solid #334155;">
                            <th style="padding:10px 12px;">Кога</th>
                            <th style="padding:10px 12px;">Какво се случи</th>
                            <th style="padding:10px 12px;">Операция</th>
                            <th style="padding:10px 12px; text-align:right;">Бройки</th>
                            <th style="padding:10px 12px; text-align:right;">В склада (Преди ➔ След)</th>
                        </tr>
                    </thead>
                    <tbody id="traceLedgerTableBody">
                        ${renderTraceLedgerRowsHtml(rows, currentTraceLedgerFilter)}
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

window.setTraceLedgerFilter = function(filterCat) {
    currentTraceLedgerFilter = filterCat || 'all';
    document.querySelectorAll('.trace-ledger-filter-btn').forEach(btn => {
        let active = btn.getAttribute('data-filter') === currentTraceLedgerFilter;
        btn.style.background = active ? '#3b82f6' : '#1e293b';
        btn.style.color = active ? '#ffffff' : '#cbd5e1';
        btn.style.borderColor = active ? '#60a5fa' : '#334155';
    });
    const tbody = document.getElementById('traceLedgerTableBody');
    if (tbody) {
        tbody.innerHTML = renderTraceLedgerRowsHtml(window.__currentTraceLedgerRows || [], currentTraceLedgerFilter);
    }
};

async function renderVSM(dateKey) {
    currentSelectedDateKey = dateKey;
    renderTimeline();

    let curFromTs = 0;
    let curToTs = 0;
    let targetTs = 0;

    if (dateKey === 'ALL') {
        curFromTs = filterFromTs;
        curToTs = filterToTs;
        targetTs = filterToTs;
    } else {
        curFromTs = parseLocalDayStart(dateKey);
        curToTs = parseLocalDayEndExclusive(dateKey);
        targetTs = curToTs;
    }

    let opsProduced = {};       // Произведени в текущия интервал (за периода или за деня)
    let opsManualAdj = {};      // Ръчни админ корекции в текущия интервал
    let opsExpedition = {};     // Експедирани / изписани количества в текущия интервал
    let opsScrap = {};          // Общо брак в текущия интервал
    let opsOpScrap = {};        // Брак от оператор в текущия интервал (взима от предходна оп.)
    let opsManualScrap = {};    // Ръчен админ брак в текущия интервал (взима от текущата оп.)
    let opsPrior = {};          // Натрупани ПРЕДИ текущия интервал
    let cumProduced = {};       // Общо до края на текущия интервал
    let cumManualAdj = {};      // Общо ръчни админ корекции до края на интервала
    let cumExpedition = {};     // Общо експедирани до края на интервала
    let cumScrap = {};          // Общо брак до края на интервала
    let cumOpScrap = {};        // Общо брак от оператор до края на интервала
    let cumManualScrap = {};    // Общо ръчен админ брак до края на интервала

    let opsProba = {};      // 🧪 Произведени от Проба (Лилава карта) в текущия интервал
    let opsPriorProba = {}; // 🧪 Натрупани ПРЕДИ текущия интервал от Проба
    let cumProba = {};      // 🧪 Общо от Проба до края на текущия интервал
    let probaPlans = {};    // op -> Set of plan names (e.g. PROBA_1)

    (globalAllData.rawOtcheti || []).forEach(r => {
        let dTs = parseSafeTs(r['Дата']);
        let st = String(r['Статус'] || '').trim().toLowerCase();
        let q = parseFloat(r['Количество']) || 0;
        let op = String(r['Операция'] || 'Без оп.').trim().toUpperCase();
        let isPr = isProbaOtchet(r);
        let isManualAdj = isManualAdjustmentOtchet(r);
        let isExp = isExpeditionOtchet(r);
        let isSys = isSystemOtchet(r);
        let isNonProdSys = isManualAdj || isSys || q < 0;
        let pPlan = String(r['ID План'] || '').trim();

        if (dTs >= curFromTs && dTs < curToTs) {
            if (st === 'отчетено' || st === 'завършено') {
                if (isExp) {
                    opsExpedition[op] = (opsExpedition[op] || 0) + Math.abs(q);
                } else if (isNonProdSys) {
                    opsManualAdj[op] = (opsManualAdj[op] || 0) + q;
                } else {
                    opsProduced[op] = (opsProduced[op] || 0) + q;
                    if (isPr) {
                        opsProba[op] = (opsProba[op] || 0) + q;
                        if (!probaPlans[op]) probaPlans[op] = new Set();
                        if (pPlan) probaPlans[op].add(pPlan);
                    }
                }
            } else if (st === 'брак') {
                let absQ = Math.abs(q);
                opsScrap[op] = (opsScrap[op] || 0) + absQ;
                if (isNonProdSys) {
                    opsManualScrap[op] = (opsManualScrap[op] || 0) + absQ;
                } else {
                    opsOpScrap[op] = (opsOpScrap[op] || 0) + absQ;
                }
            }
        } else if (dTs < curFromTs) {
            if (st === 'отчетено' || st === 'завършено') {
                if (!isExp && !isNonProdSys) {
                    opsPrior[op] = (opsPrior[op] || 0) + q;
                    if (isPr) opsPriorProba[op] = (opsPriorProba[op] || 0) + q;
                }
            }
        }

        if (dTs < targetTs) {
            if (st === 'отчетено' || st === 'завършено') {
                if (isExp) {
                    cumExpedition[op] = (cumExpedition[op] || 0) + Math.abs(q);
                } else if (isNonProdSys) {
                    cumManualAdj[op] = (cumManualAdj[op] || 0) + q;
                } else {
                    cumProduced[op] = (cumProduced[op] || 0) + q;
                    if (isPr) cumProba[op] = (cumProba[op] || 0) + q;
                }
            } else if (st === 'брак') {
                let absQ = Math.abs(q);
                cumScrap[op] = (cumScrap[op] || 0) + absQ;
                if (isNonProdSys) {
                    cumManualScrap[op] = (cumManualScrap[op] || 0) + absQ;
                } else {
                    cumOpScrap[op] = (cumOpScrap[op] || 0) + absQ;
                }
            }
        }
    });

    let opChain = [];
    if (globalAllData.tRoutes.length > 0) {
        globalAllData.tRoutes.sort((a,b) => (parseInt(a['№ Операция'])||0) - (parseInt(b['№ Операция'])||0));
        globalAllData.tRoutes.forEach(r => opChain.push(String(r['Име на операция'] || r['Име'] || '').trim().toUpperCase()));
    } else {
        opChain = globalAllData.fallbackOpChain || [];
        if (opChain.length === 0) opChain = ['Без оп.'];
    }
    
    const normalizeOp = (s) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase();
    const opChainNorm = opChain.map(normalizeOp);
    const opChainNormSet = new Set(opChainNorm);
    const resolveOpToTarget = (rawOpKey) => {
        const kNorm = normalizeOp(rawOpKey);
        if (!kNorm) return null;
        if (opChainNormSet.has(kNorm)) return kNorm;
        let best = null;
        for (const rOp of opChainNorm) {
            if (rOp && (kNorm.includes(rOp) || rOp.includes(kNorm))) {
                if (!best || rOp.length > best.length) best = rOp;
            }
        }
        return best;
    };
    const sumMapForOp = (mapObj, targetOpNorm) => {
        let total = 0;
        for (let k in mapObj) {
            if (resolveOpToTarget(k) === targetOpNorm) {
                total += mapObj[k];
            }
        }
        return total;
    };

    let targetProduced = 0; 
    let targetProba = 0;
    if (opChain.length > 0) {
        let firstOpNorm = opChainNorm[0];
        targetProduced = sumMapForOp(opsProduced, firstOpNorm); 
        targetProba = sumMapForOp(opsProba, firstOpNorm);
        if (targetProduced === 0) {
            targetProduced = Math.max(0, ...Object.values(opsProduced));
            targetProba = Math.max(0, ...Object.values(opsProba));
        }
    }

    // Children (Суровини и компоненти)
    let childrenFlowHtml = '';
    if (globalAllData.childrenBOM.length > 0) {
        let filteredChildren = globalAllData.childrenBOM;

        let cNodes = [];
        filteredChildren.forEach(b => {
            let cName = String(b['ID Компонент']).toUpperCase();
            let normStr = String(b['Количество'] || '1').replace(',', '.');
            let norm = parseFloat(normStr) || 1;
            let injOpNum = parseInt(b['Влага се на Оп. №'], 10);
            let childTargetProd = targetProduced;
            let childTargetProba = targetProba;
            if (!isNaN(injOpNum) && injOpNum > 0 && globalAllData.tRoutes && globalAllData.tRoutes.length > 0) {
                let matchRoute = globalAllData.tRoutes.find(r => parseInt(r['№ Операция'], 10) === injOpNum);
                if (matchRoute) {
                    let matchOpNorm = normalizeOp(matchRoute['Име на операция'] || matchRoute['Име'] || '');
                    childTargetProd = sumMapForOp(opsProduced, matchOpNorm);
                    childTargetProba = sumMapForOp(opsProba, matchOpNorm);
                }
            }
            let consumedChild = Math.round((childTargetProd * norm) * 100) / 100;
            let consumedProbaChild = Math.round((childTargetProba * norm) * 100) / 100;
            let cNorm = normalizePartCode(cName);
            let sklEntry = skladMap[cName] || skladMap[cNorm] || null;
            let nomEntry = nomMap[cNorm] || null;
            let unit = (nomEntry ? nomEntry['Единици'] : (sklEntry ? sklEntry.unit : b['Единици'])) || 'бр.';
            let safeCNameJs = escapeTraceJsAttr(cName);
            let safeCNameHtml = escapeTraceHtml(cName);
            let safeUnitHtml = escapeTraceHtml(unit);
            
            let isProbaConsumed = childTargetProba > 0;
            let probaBadge = '';
            if (isProbaConsumed) {
                if (childTargetProba === childTargetProd && childTargetProd > 0) {
                    probaBadge = `<span style="background:rgba(124, 58, 237, 0.25); color:#c084fc; border:1px solid #a855f7; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:800; display:inline-flex; align-items:center; gap:4px; box-shadow:0 0 8px rgba(168,85,247,0.3);">🧪 Проба</span>`;
                } else if (consumedProbaChild > 0) {
                    probaBadge = `<span style="background:rgba(124, 58, 237, 0.25); color:#c084fc; border:1px solid #a855f7; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:800; display:inline-flex; align-items:center; gap:4px; box-shadow:0 0 8px rgba(168,85,247,0.3);">🧪 Проба (${consumedProbaChild} ${safeUnitHtml})</span>`;
                }
            }

            let isManufactured = (nomEntry && (nomEntry['Тип'] || '').toLowerCase().includes('детайл')) ||
                                 (bomCache.some(x => normalizePartCode(x['ID Родител']) === cNorm));
            let icon = isManufactured ? '🔍' : '📦';
            let sklStock = sklEntry ? escapeTraceHtml(sklEntry.stock) : '';
            let skladInfoHtml = sklEntry ? `<span style="color:#64748b; font-size:0.85rem;" title="Наличност в Склад материали">(Склад: <b style="color:#94a3b8;">${sklStock} ${safeUnitHtml}</b>)</span>` : '';

            cNodes.push(`
              <div class="vsm-node vsm-node-clickable" style="justify-content: flex-end; ${isProbaConsumed ? 'border-color: #8b5cf6; background: rgba(124, 58, 237, 0.08);' : ''}" onclick="jumpToPart('${safeCNameJs}')" title="Кликнете за анализ на ${safeCNameHtml} в Детектива">
                <span class="vsm-stat consumed" style="color:var(--text-muted); font-size:0.95rem;">(Норма: ${norm} ${safeUnitHtml})</span>
                <span class="vsm-stat consumed" style="color:var(--warning)">Изразходвани: ${consumedChild} ${safeUnitHtml}</span>
                ${skladInfoHtml}
                ${probaBadge ? `<span class="vsm-divider">|</span>${probaBadge}` : ''}
                <span class="vsm-divider">|</span>
                <span class="vsm-name">${icon} ${safeCNameHtml}</span>
              </div>
            `);
        });
        
        childrenFlowHtml = cNodes.length > 0 ? `<div class="col-layout">${cNodes.join('')}</div>` : `<div class="vsm-node" style="opacity:0.6"><span class="vsm-name" style="color:#94a3b8;">⚠️ Няма компоненти в състава</span></div>`;
    } else {
         childrenFlowHtml = `<div class="vsm-node" style="opacity:0.6"><span class="vsm-name" style="color:#94a3b8;">⚠️ Няма въведен състав / суровина</span></div>`;
    }

    // Parents (Влагане в по-горни изделия)
    let totalConsumed = 0;
    let cumTotalConsumed = 0;
    let parentsFlowHtml = '';
    
    if (globalAllData.parentsBOM.length > 0) {
        let parentOpStats = {}; 
        let cumParentOpStats = {};
        let parentOpScrap = {};
        let parentOpProba = {};
        let cumParentOpProba = {};
        let parentProbaPlans = {}; // pName -> Set

        (globalAllData.parentOtcheti || []).forEach(r => {
            if (isManualAdjustmentOtchet(r) || isSystemOtchet(r)) return;
            let dTs = parseSafeTs(r['Дата']);
            let st = String(r['Статус'] || '').trim().toLowerCase();
            if (st === 'отчетено' || st === 'завършено' || st === 'брак') {
                let rawPName = normalizePartCode(r['ID Детайл']);
                let pName = (globalAllData.parentAliasMap && globalAllData.parentAliasMap[rawPName]) || rawPName;
                let op = String(r['Операция'] || 'Без оп.').trim().toUpperCase();
                let q = Math.abs(parseFloat(r['Количество']) || 0);
                let isPr = isProbaOtchet(r);
                let pPlan = String(r['ID План'] || '').trim();

                if (dTs >= curFromTs && dTs < curToTs) {
                    if (!parentOpStats[pName]) parentOpStats[pName] = {};
                    parentOpStats[pName][op] = (parentOpStats[pName][op] || 0) + q;

                    if (st === 'брак') {
                        if (!parentOpScrap[pName]) parentOpScrap[pName] = {};
                        parentOpScrap[pName][op] = (parentOpScrap[pName][op] || 0) + q;
                    }

                    if (isPr && st !== 'брак') {
                        if (!parentOpProba[pName]) parentOpProba[pName] = {};
                        parentOpProba[pName][op] = (parentOpProba[pName][op] || 0) + q;
                        if (!parentProbaPlans[pName]) parentProbaPlans[pName] = new Set();
                        if (pPlan) parentProbaPlans[pName].add(pPlan);
                    }
                }
                if (dTs < targetTs) {
                    if (!cumParentOpStats[pName]) cumParentOpStats[pName] = {};
                    cumParentOpStats[pName][op] = (cumParentOpStats[pName][op] || 0) + q;

                    if (isPr && st !== 'брак') {
                        if (!cumParentOpProba[pName]) cumParentOpProba[pName] = {};
                        cumParentOpProba[pName][op] = (cumParentOpProba[pName][op] || 0) + q;
                    }
                }
            }
        });
        
        let pNodes = [];
        globalAllData.parentsBOM.forEach(b => {
            let originalName = String(b['ID Родител']).trim().toUpperCase();
            let pName = normalizePartCode(b['ID Родител']);
            let normStr = String(b['Количество'] || '1').replace(',', '.');
            let norm = parseFloat(normStr) || 1;
            
            let targetOpName = b.targetOpNameCache;
            let pProduced = 0;
            let pScrap = 0;
            let cumPProduced = 0;
            let pProba = 0;
            
            if (targetOpName && parentOpStats[pName] && parentOpStats[pName][targetOpName]) {
                pProduced = parentOpStats[pName][targetOpName];
            } else if (!targetOpName && parentOpStats[pName]) {
                pProduced = Math.max(0, ...Object.values(parentOpStats[pName]));
            }

            if (targetOpName && parentOpScrap[pName] && parentOpScrap[pName][targetOpName]) {
                pScrap = parentOpScrap[pName][targetOpName];
            } else if (!targetOpName && parentOpScrap[pName]) {
                pScrap = Math.max(0, ...Object.values(parentOpScrap[pName]));
            }

            if (targetOpName && parentOpProba[pName] && parentOpProba[pName][targetOpName]) {
                pProba = parentOpProba[pName][targetOpName];
            } else if (!targetOpName && parentOpProba[pName]) {
                pProba = Math.max(0, ...Object.values(parentOpProba[pName]));
            }
            
            if (targetOpName && cumParentOpStats[pName] && cumParentOpStats[pName][targetOpName]) {
                cumPProduced = cumParentOpStats[pName][targetOpName];
            } else if (!targetOpName && cumParentOpStats[pName]) {
                cumPProduced = Math.max(0, ...Object.values(cumParentOpStats[pName]));
            }
            
            let consumedHere = pProduced * norm;
            let consumedScrapHere = pScrap * norm;
            let cumConsumedHere = cumPProduced * norm;
            let consumedProbaHere = pProba * norm;
            totalConsumed += consumedHere;
            cumTotalConsumed += cumConsumedHere;
            
            // 🌟 Показваме родителя САМО когато реално са вложени бройки (> 0) в избрания период
            if (consumedHere > 0) {
                let safePNameJs = escapeTraceJsAttr(originalName);
                let safePNameHtml = escapeTraceHtml(originalName);
                let isProbaParent = consumedProbaHere > 0;
                let probaPlanNames = parentProbaPlans[pName] ? Array.from(parentProbaPlans[pName]).join(', ') : '';

                let parentProbaBadge = '';
                if (isProbaParent) {
                    let pLabel = probaPlanNames ? `Лилава карта (${escapeTraceHtml(probaPlanNames)})` : 'Лилава карта (Проба)';
                    if (consumedProbaHere === consumedHere) {
                        parentProbaBadge = `<span style="background:rgba(124, 58, 237, 0.25); color:#c084fc; border:1px solid #a855f7; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:800; display:inline-flex; align-items:center; gap:4px; box-shadow:0 0 8px rgba(168,85,247,0.3);">🧪 ${pLabel}</span>`;
                    } else {
                        parentProbaBadge = `<span style="background:rgba(124, 58, 237, 0.25); color:#c084fc; border:1px solid #a855f7; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:800; display:inline-flex; align-items:center; gap:4px; box-shadow:0 0 8px rgba(168,85,247,0.3);">🧪 Проба: ${consumedProbaHere} бр.</span>`;
                    }
                }
                let parentScrapBadge = consumedScrapHere > 0
                    ? `<span style="background:rgba(239,68,68,0.2); color:#f87171; border:1px solid #ef444466; padding:2px 8px; border-radius:10px; font-size:0.75rem; font-weight:800;">🔴 вкл. ${consumedScrapHere} брак</span>`
                    : '';

                pNodes.push(`
                  <div class="vsm-node vsm-node-clickable" style="display:flex; flex-direction:column; align-items:flex-start; ${isProbaParent ? 'border-color: #8b5cf6; background: rgba(124, 58, 237, 0.08);' : ''}" onclick="jumpToPart('${safePNameJs}')" title="Кликнете за анализ на ${safePNameHtml}">
                    <div style="display:flex; gap: 8px; align-items:center; flex-wrap:wrap;">
                        <span class="vsm-name">🔍 ${safePNameHtml}</span>
                        <span class="vsm-divider">|</span>
                        <span class="vsm-stat consumed">Вложени: ${consumedHere} бр.</span>
                        ${parentScrapBadge}
                        ${parentProbaBadge}
                    </div>
                    ${targetOpName ? `<div style="font-size:0.85rem; color:#94a3b8; margin-top: -3px;">(на оп. ${escapeTraceHtml(targetOpName)})</div>` : ''}
                  </div>
                `);
            }
        });
        
        parentsFlowHtml = pNodes.length > 0 ? `<div class="col-layout">${pNodes.join('')}</div>` : `<div class="vsm-node"><span class="vsm-stat" style="color:var(--text-muted)">Няма изразходвани</span></div>`;
    } else {
         parentsFlowHtml = `<div class="vsm-node"><span class="vsm-stat" style="color:var(--text-muted)">Не се влага никъде (Краен продукт)</span></div>`;
    }

    // Windows (Операции на детайла)
    let targetFlowHtml = '';
    for (let i = 0; i < opChain.length; i++) {
        let opName = opChain[i];
        let normOp = opChainNorm[i];
        let prodHere = sumMapForOp(opsProduced, normOp);
        let manualAdjHere = sumMapForOp(opsManualAdj, normOp);
        let scrapHere = sumMapForOp(opsScrap, normOp);
        let manualScrapHere = sumMapForOp(opsManualScrap, normOp);
        let priorHere = sumMapForOp(opsPrior, normOp);
        let cProdHere = sumMapForOp(cumProduced, normOp);
        let cManualAdjHere = sumMapForOp(cumManualAdj, normOp);
        let cScrapHere = sumMapForOp(cumScrap, normOp);
        let cManualScrapHere = sumMapForOp(cumManualScrap, normOp);
        
        let probaHere = sumMapForOp(opsProba, normOp);
        let priorProbaHere = sumMapForOp(opsPriorProba, normOp);
        let cProbaHere = sumMapForOp(cumProba, normOp);
        let opPlans = new Set();
        for (let k in probaPlans) {
            if (resolveOpToTarget(k) === normOp) {
                probaPlans[k].forEach(p => opPlans.add(p));
            }
        }
        
        let movedForward = 0;
        let cMovedForward = 0;
        let nextOpScrap = 0;
        if (i < opChain.length - 1) {
            let nextOpNorm = opChainNorm[i + 1];
            nextOpScrap = sumMapForOp(opsOpScrap, nextOpNorm);
            movedForward = sumMapForOp(opsProduced, nextOpNorm) + nextOpScrap;
            cMovedForward = sumMapForOp(cumProduced, nextOpNorm) + sumMapForOp(cumOpScrap, nextOpNorm);
        }
        
        let isLastOp = (i === opChain.length - 1);
        let expHere = sumMapForOp(opsExpedition, normOp);
        let cExpHere = sumMapForOp(cumExpedition, normOp);
        if (isLastOp) {
            for (let k in opsExpedition) {
                let kNorm = normalizeOp(k);
                if (!opChainNormSet.has(kNorm) && !resolveOpToTarget(k) && isFinishedStockOp(k)) {
                    expHere += opsExpedition[k];
                }
            }
            for (let k in cumExpedition) {
                let kNorm = normalizeOp(k);
                if (!opChainNormSet.has(kNorm) && !resolveOpToTarget(k) && isFinishedStockOp(k)) {
                    cExpHere += cumExpedition[k];
                }
            }
        }
        let consumedDisplay = isLastOp ? totalConsumed : 0;
        let cConsumedDisplay = isLastOp ? cumTotalConsumed : 0;
        
        let balance = prodHere + manualAdjHere - manualScrapHere - movedForward - consumedDisplay - expHere;
        let balanceColor = balance < 0 ? 'var(--danger)' : (balance > 0 ? 'var(--success)' : 'var(--text-main)');
        let balanceSign = balance > 0 ? '+' : '';
        
        let cBalance = cProdHere + cManualAdjHere - cManualScrapHere - cMovedForward - cConsumedDisplay - cExpHere;
        let cBalanceColor = cBalance < 0 ? 'var(--danger)' : (cBalance > 0 ? 'var(--success)' : 'var(--text-main)');
        let cBalanceSign = cBalance > 0 ? '+' : '';
        
        let stockHere = 0;
        for (let sOp in (globalAllData.stockByOp || {})) {
            if (!sOp) continue;
            let sNormLow = sOp.toLowerCase().trim();
            let sNormUp = normalizeOp(sOp);
            let isFinished = (sNormLow === 'готов продукт' || sNormLow.includes('готов') || sNormLow.includes('склад'));
            if (sNormUp === normOp) {
                stockHere += globalAllData.stockByOp[sOp];
            } else if (isLastOp && isFinished && !opChainNormSet.has(sNormUp)) {
                stockHere += globalAllData.stockByOp[sOp];
            } else if (!isFinished && resolveOpToTarget(sOp) === normOp) {
                stockHere += globalAllData.stockByOp[sOp];
            }
        }

        // Историята на движенията вече се показва в изчистения дневник под схемата
        let physicalStockHtml = '';
        if (isLastOp) {
            let diff = stockHere - cBalance;
            let diffSign = diff > 0 ? '+' : '';
            let diffColor = diff === 0 ? '#94a3b8' : (diff > 0 ? '#10b981' : '#ef4444');

            physicalStockHtml = `
               <div style="margin-top:15px; font-size: 0.95rem; text-align:center; color:var(--text-muted); background: rgba(0,0,0,0.3); padding: 10px; border-radius: 6px; border:1px solid #334155;">
                 <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                     <span>Склад (готов продукт / тази оп.):</span>
                     <b style="color:#10b981; font-size: 1.15rem;">${stockHere} бр.</b>
                 </div>
                 <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem; border-top:1px dashed #475569; padding-top:4px;">
                     <span style="color:#94a3b8;">Общо в склад (всички фази):</span>
                     <b style="color:white; font-size: 1rem;">${globalAllData.currentStock} бр.</b>
                 </div>
                 ${diff !== 0 ? `
                 <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem; border-top:1px dashed #475569; padding-top:4px; margin-top:4px;">
                     <span style="color:#94a3b8;">Разлика готов склад спрямо WIP:</span>
                     <b style="color:${diffColor}; font-weight:bold;">${diffSign}${diff} бр.</b>
                 </div>` : ''}
               </div>`;
        } else {
            let diff = stockHere - cBalance;
            let diffSign = diff > 0 ? '+' : '';
            let diffColor = diff === 0 ? '#94a3b8' : (diff > 0 ? '#38bdf8' : '#f59e0b');

            physicalStockHtml = `
               <div style="margin-top:15px; font-size: 0.95rem; text-align:center; color:var(--text-muted); background: rgba(0,0,0,0.3); padding: 10px; border-radius: 6px; border:1px solid #334155;">
                 <div style="display:flex; justify-content:space-between; align-items:center;">
                     <span>Склад (полуфабрикат на тази оп.):</span>
                     <b style="color:#38bdf8; font-size: 1.15rem;">${stockHere} бр.</b>
                 </div>
                 ${diff !== 0 && stockHere > 0 ? `
                 <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem; border-top:1px dashed #475569; padding-top:4px; margin-top:4px;">
                     <span style="color:#94a3b8;">Склад спрямо натрупани (WIP):</span>
                     <b style="color:${diffColor}; font-weight:bold;">${diffSign}${diff} бр.</b>
                 </div>` : ''}
               </div>`;
        }
        
        let periodLabel = dateKey === 'ALL' ? 'Произведени в периода:' : `Произведени за ${dateKey.split('-').reverse().join('.')}:`;
        
        let dailyMovementHtml = '';
        if (dateKey !== 'ALL') {
             dailyMovementHtml = `
               <div class="target-row" style="margin-top: 5px;">
                 <span style="color:#94a3b8; font-weight:700; font-size:0.85rem;">ДНЕВНО ДВИЖЕНИЕ:</span>
                 <span class="vsm-stat" style="color:${balanceColor}; font-weight:700; font-size: 1.1rem;">${balanceSign}${balance} бр.</span>
               </div>
               <div style="border-top: 1px dashed #334155; margin: 5px 0;"></div>
             `;
        }
        
        let priorInfoHtml = '';
        if (priorHere > 0) {
            priorInfoHtml = `
               <div class="target-row" style="font-size:0.85rem; color:#94a3b8; margin-top:-2px;">
                 <span>Натрупани преди това:</span>
                 <span style="color:#38bdf8; font-weight:600;">+${priorHere} бр.</span>
               </div>
            `;
        }

        let displayName = (globalAllData.targetName || globalAllData.targetId).toUpperCase();
        let displayCode = globalAllData.targetId && globalAllData.targetId !== globalAllData.targetName ? `(${globalAllData.targetId})` : '';

        let wipLabel = dateKey === 'ALL' ? 'ОБЩО НАТРУПАНИ (ГОДНИ):' : 'НАТРУПАНИ ДО ТОЗИ ДЕН (ГОДНИ):';

        // Check for recent spot-checks for this operation
        let opChecks = (globalAllData.recentChecks || []).filter(c => {
            let cOp = normalizeOp(c.operation);
            if (!cOp) return false;
            if (cOp === normOp) return true;
            return !opChainNormSet.has(cOp) && resolveOpToTarget(cOp) === normOp;
        });
        let lastCheckHtml = '';
        if (opChecks.length > 0) {
            let lc = opChecks[0];
            let chkDate = new Date(lc.created_at).toLocaleString('bg-BG');
            let diffSign = (lc.difference > 0 ? '+' : '');
            let diffColor = lc.difference === 0 ? '#94a3b8' : (lc.difference > 0 ? '#10b981' : '#ef4444');
            lastCheckHtml = `
               <div style="background: rgba(16, 185, 129, 0.12); border: 1px solid #10b981; border-radius: 6px; padding: 8px 10px; margin-top: 10px; font-size: 0.82rem; text-align: left;">
                  <div style="color: #10b981; font-weight: bold; display: flex; align-items: center; justify-content: space-between;">
                     <span>🛡️ Физическа проверка:</span>
                     <b style="color:#ffffff; font-size:0.95rem;">${lc.actual_qty} бр.</b>
                  </div>
                  <div style="color: #94a3b8; font-size: 0.75rem; margin-top: 3px;">
                     ${escapeTraceHtml(chkDate)} | От <b>${escapeTraceHtml(lc.checked_by || 'Администратор')}</b> <span style="color:${diffColor}; font-weight:bold;">(${diffSign}${lc.difference} бр.)</span>
                     ${lc.notes ? `<div style="color:#e2e8f0; font-style:italic; margin-top:2px;">"${escapeTraceHtml(lc.notes)}"</div>` : ''}
                  </div>
               </div>
            `;
        }

        let checkButtonHtml = `
            ${lastCheckHtml}
            <button type="button" onclick="openRevisionModal('${escapeTraceJsAttr(opName)}', ${cBalance}, ${stockHere}, ${isLastOp})" style="margin-top: 10px; width: 100%; background: #1e293b; border: 1px dashed #38bdf8; color: #38bdf8; padding: 7px 12px; border-radius: 6px; font-size: 0.85rem; font-weight: 700; cursor: pointer; transition: 0.2s; display: flex; align-items: center; justify-content: center; gap: 6px;" onmouseover="this.style.background='#0284c7'; this.style.color='#ffffff';" onmouseout="this.style.background='#1e293b'; this.style.color='#38bdf8';">
               <span>📋</span> <span>Засечи наличност (Ревизия)</span>
            </button>
        `;

        // 🧪 Оповестяване за Лилава карта (Проба) на самата операция
        let isProbaOperation = probaHere > 0;
        let probaBadgeHtml = '';
        if (isProbaOperation) {
            let planText = opPlans.size > 0 ? ` (${escapeTraceHtml(Array.from(opPlans).join(', '))})` : '';
            probaBadgeHtml = `
               <div style="display:flex; justify-content:center; margin-top:6px;">
                  <span style="background:linear-gradient(135deg, rgba(124,58,237,0.3) 0%, rgba(168,85,247,0.2) 100%); color:#e9d5ff; border:1px solid #a855f7; padding:4px 12px; border-radius:20px; font-size:0.85rem; font-weight:800; display:inline-flex; align-items:center; gap:6px; box-shadow:0 0 12px rgba(168,85,247,0.35);">
                     🧪 ЛИЛАВА КАРТА (ПРОБА: ${probaHere} бр.${planText})
                  </span>
               </div>
            `;
        }

        let cardStyle = isProbaOperation
            ? 'border: 2px solid #a855f7; background: linear-gradient(180deg, rgba(124, 58, 237, 0.18) 0%, rgba(15, 23, 42, 0.95) 100%); box-shadow: 0 0 25px rgba(124, 58, 237, 0.25);'
            : (!isLastOp ? 'border-color:#475569;' : '');

        let prodRowHtml = '';
        if (isProbaOperation && probaHere === prodHere && prodHere > 0) {
            prodRowHtml = `
               <div class="target-row">
                 <span style="color:#cbd5e1">${periodLabel}</span>
                 <span class="vsm-stat" style="color:#c084fc; font-weight:800;">+${prodHere} бр. <span style="font-size:0.82rem; background:rgba(124,58,237,0.25); border:1px solid #a855f7; padding:2px 7px; border-radius:8px;">🧪 Проба</span></span>
               </div>
            `;
        } else if (isProbaOperation && probaHere > 0) {
            prodRowHtml = `
               <div class="target-row">
                 <span style="color:#cbd5e1">${periodLabel}</span>
                 <span class="vsm-stat prod">+${prodHere} бр.</span>
               </div>
               <div class="target-row" style="margin-top:-4px; font-size:0.85rem; color:#c084fc;">
                 <span>↳ от Лилава карта (Проба):</span>
                 <b style="color:#e9d5ff; font-weight:800;">🧪 +${probaHere} бр.</b>
               </div>
            `;
        } else {
            prodRowHtml = `
               <div class="target-row">
                 <span style="color:#cbd5e1">${periodLabel}</span>
                 <span class="vsm-stat prod">+${prodHere} бр.</span>
               </div>
            `;
        }

        let windowHtml = `
         <div class="vsm-target-node" style="${cardStyle}">
            <div class="target-title" style="font-size:1.3rem;">
               ${escapeTraceHtml(displayName)} 
               ${displayCode ? `<br><span style="font-size:0.9rem; color:#94a3b8; font-weight:600;">${escapeTraceHtml(displayCode)}</span>` : ''}
               <br><span style="font-size:1rem; color:var(--primary)">(${escapeTraceHtml(opName)})</span>
               ${probaBadgeHtml}
            </div>
            <div class="target-stats">
               ${prodRowHtml}
               ${priorInfoHtml}
               ${i < opChain.length - 1 ? `
               <div class="target-row">
                 <span style="color:#cbd5e1">Към следваща оп.:</span>
                 <span class="vsm-stat" style="color:var(--text-muted)">-${movedForward} бр.${nextOpScrap > 0 ? ` <span style="font-size:0.8em; color:#f87171;">(вкл. ${nextOpScrap} брак на сл. оп.)</span>` : ''}</span>
               </div>` : `
               <div class="target-row">
                 <span style="color:#cbd5e1">Изразходвани в други:</span>
                 <span class="vsm-stat consumed">-${consumedDisplay} бр.</span>
               </div>`}
               <div class="target-row">
                 <span style="color:#cbd5e1">Брак:</span>
                 <span class="vsm-stat scrap">-${scrapHere} бр.</span>
               </div>
               ${expHere > 0 ? `
               <div class="target-row">
                 <span style="color:#cbd5e1">Експедиция:</span>
                 <span class="vsm-stat" style="color:#a78bfa;">-${expHere} бр.</span>
               </div>` : ''}
               ${manualAdjHere !== 0 ? `
               <div class="target-row">
                 <span style="color:#cbd5e1">Ръчна корекция (Админ):</span>
                 <span class="vsm-stat" style="color:#f59e0b;">${manualAdjHere > 0 ? '+' : ''}${manualAdjHere} бр.</span>
               </div>` : ''}
               <div style="border-top: 1px solid #334155; margin: 5px 0;"></div>
               ${dailyMovementHtml}
               <div class="target-row" style="margin-top: 5px;">
                 <span style="color:#cbd5e1; font-weight:900; font-size:0.90rem;">${wipLabel}</span>
                 <span class="vsm-stat" style="color:${cBalanceColor}; font-weight:900; font-size: 1.4rem;">${cBalanceSign}${cBalance} бр.</span>
               </div>
               ${cProbaHere > 0 ? `
               <div style="font-size:0.80rem; color:#c084fc; text-align:right; margin-top:-3px; font-weight:700;">
                  (вкл. 🧪 ${cProbaHere} бр. от Лилава карта)
               </div>` : ''}
               ${physicalStockHtml}
               ${checkButtonHtml}
            </div>
         </div>
        `;
        
        targetFlowHtml += windowHtml;
        if (i < opChain.length - 1) targetFlowHtml += `<div class="vsm-arrow">--▶</div>`;
    }

    if (!targetFlowHtml) {
        document.getElementById('workspace').innerHTML = `
          <div style="margin:auto; text-align:center; color:#94a3b8; padding:30px;">
             <div style="font-size:2.5rem; margin-bottom:10px;">🔍</div>
             <div style="font-size:1.3rem; font-weight:bold; color:#f8fafc; margin-bottom:8px;">Няма намерени записи</div>
             <div>Не бяха открити отчети или технологичен маршрут за <b>${escapeTraceHtml(globalAllData.targetName || globalAllData.targetId)}</b> в избрания период.</div>
          </div>
        `;
        return;
    }

    let allLedgerRows = buildTraceLedgerRows(curFromTs, curToTs);
    window.__currentTraceLedgerRows = allLedgerRows;

    document.getElementById('workspace').innerHTML = `
      <div class="vsm-flow-wrap">
        <div class="vsm-flow">
           ${childrenFlowHtml}
           <div class="vsm-arrow">--▶</div>
           ${targetFlowHtml}
           <div class="vsm-arrow">--▶</div>
           ${parentsFlowHtml}
        </div>
      </div>
      ${renderTraceLedgerSectionHtml(allLedgerRows)}
    `;
}

window.openRevisionModal = async function(opName, cBalance, currentStock, isLastOp = true) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return window.showViewerReadOnlyAlert();
    }
    let targetId = globalAllData.targetId;
    let targetName = globalAllData.targetName;
    let baseQty = (currentStock !== null && currentStock !== undefined) ? currentStock : (cBalance || 0);
    let savedChecker = localStorage.getItem('last_checker_name') || 'Спасимира';
    let opScopeHint = isLastOp
        ? '<span style="color:#64748b; font-size:0.85em;">(Готов склад)</span>'
        : '<span style="color:#0284c7; font-size:0.85em;">(Полуфабрикат / WIP)</span>';

    let html = `
      <div style="text-align:left; font-size:0.95rem; color:#334155;">
        <div style="margin-bottom:14px; padding:10px 14px; background:#f1f5f9; border-radius:6px; border-left:4px solid #3b82f6;">
          <div style="font-size:1.05rem; font-weight:bold; color:#0f172a; margin-bottom:2px;">${escapeTraceHtml(targetName)}</div>
          <div style="font-size:0.85rem; color:#64748b; margin-bottom:4px;">Код: <b>${escapeTraceHtml(targetId)}</b></div>
          <div style="display:flex; justify-content:space-between; align-items:center; border-top:1px dashed #cbd5e1; padding-top:6px; margin-top:4px;">
             <span>Операция: <b style="color:#2563eb;">${escapeTraceHtml(opName)}</b> ${opScopeHint}</span>
             <span>По система (WIP): <b>${cBalance} бр.</b></span>
          </div>
          ${currentStock !== null ? `<div style="font-size:0.85rem; color:#475569; text-align:right;">Склад (текущо): <b>${currentStock} бр.</b></div>` : ''}
        </div>

        <div style="margin-bottom:12px;">
          <label style="display:block; font-weight:bold; margin-bottom:4px; color:#1e293b;">Физически преброено количество (бр.):</label>
          <input type="number" id="swal_rev_qty" value="${escapeTraceHtml(baseQty)}" step="any" min="0" style="width:100%; padding:10px; border:2px solid #3b82f6; border-radius:6px; font-size:1.2rem; font-weight:bold; color:#0f172a; box-sizing:border-box;">
          <div id="swal_rev_diff" style="margin-top:5px; font-size:0.9rem; font-weight:bold; color:#64748b;">Разлика: 0 бр.</div>
        </div>

        <div style="margin-bottom:12px;">
          <label style="display:block; font-weight:bold; margin-bottom:4px; color:#1e293b;">Проверил (Име):</label>
          <input type="text" id="swal_rev_user" value="${escapeTraceHtml(savedChecker)}" style="width:100%; padding:8px 10px; border:1px solid #cbd5e1; border-radius:6px; font-size:0.95rem; box-sizing:border-box;">
        </div>

        <div style="margin-bottom:14px;">
          <label style="display:block; font-weight:bold; margin-bottom:4px; color:#1e293b;">Бележка / Забележка (по избор):</label>
          <input type="text" id="swal_rev_notes" placeholder="напр. Ревизия на стелаж 2 / намерени допълнителни" style="width:100%; padding:8px 10px; border:1px solid #cbd5e1; border-radius:6px; font-size:0.95rem; box-sizing:border-box;">
        </div>

        <div style="margin-bottom:6px; display:flex; align-items:center; gap:8px; background:#f8fafc; padding:10px; border-radius:6px; border:1px solid #e2e8f0;">
          <input type="checkbox" id="swal_rev_update_inv" checked style="width:18px; height:18px; cursor:pointer;">
          <label for="swal_rev_update_inv" style="font-size:0.88rem; color:#1e293b; cursor:pointer; font-weight:600;">
            Актуализирай текущата складова наличност на преброените бройки
          </label>
        </div>
      </div>
    `;

    Swal.fire({
        title: '📋 Засичане на наличност (Ревизия)',
        html: html,
        showCancelButton: true,
        confirmButtonText: '💾 Запази ревизията',
        cancelButtonText: 'Отказ',
        confirmButtonColor: '#059669',
        cancelButtonColor: '#64748b',
        focusConfirm: false,
        didOpen: () => {
            const qtyInput = document.getElementById('swal_rev_qty');
            const diffDiv = document.getElementById('swal_rev_diff');
            function calcDiff() {
                let actual = parseFloat(qtyInput.value) || 0;
                let diff = actual - baseQty;
                if (diff === 0) {
                    diffDiv.innerHTML = '<span style="color:#64748b;">⚖️ Няма разминаване (точно съвпадение)</span>';
                } else if (diff > 0) {
                    diffDiv.innerHTML = `<span style="color:#16a34a;">📈 +${diff} бр. излишък спрямо базата</span>`;
                } else {
                    diffDiv.innerHTML = `<span style="color:#dc2626;">📉 ${diff} бр. дефицит спрямо базата</span>`;
                }
            }
            qtyInput.addEventListener('input', calcDiff);
            calcDiff();
        },
        preConfirm: () => {
            const actualQty = parseFloat(document.getElementById('swal_rev_qty').value);
            const user = document.getElementById('swal_rev_user').value.trim();
            const notes = document.getElementById('swal_rev_notes').value.trim();
            const updateInv = document.getElementById('swal_rev_update_inv').checked;

            if (isNaN(actualQty) || actualQty < 0) {
                Swal.showValidationMessage('Моля, въведете валидно количество (0 или повече)!');
                return false;
            }
            if (!user) {
                Swal.showValidationMessage('Моля, въведете кой е извършил проверката!');
                return false;
            }
            return { actualQty, user, notes, updateInv };
        }
    }).then(async (result) => {
        if (result.isConfirmed) {
            let { actualQty, user, notes, updateInv } = result.value;
            localStorage.setItem('last_checker_name', user);
            
            Swal.fire({ title: 'Записване на проверката... ⏳', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

            try {
                let diff = actualQty - baseQty;
                let now = new Date().toISOString();

                // 1. Запис в inventory_checks (ако таблицата съществува)
                let revRecord = {
                    part_id: targetId,
                    part_name: targetName,
                    operation: opName,
                    system_qty: baseQty,
                    actual_qty: actualQty,
                    difference: diff,
                    checked_by: user,
                    notes: notes,
                    created_at: now
                };
                try {
                    const { error: revInsErr } = await client.from('inventory_checks').insert([revRecord]);
                    if (revInsErr) {
                        console.warn('inventory_checks записът върна грешка:', revInsErr);
                    } else {
                        globalAllData.recentChecks = globalAllData.recentChecks || [];
                        globalAllData.recentChecks.unshift(revRecord);
                    }
                } catch(e) {
                    console.warn('inventory_checks не е налична:', e);
                }

                // 2. Актуализация на склада в inventory
                if (updateInv) {
                    let allInv = await fetchAllRows(() => client.from('inventory').select('*'));

                    // Нормализирани кодове за надеждно намиране
                    let normCodes = new Set([
                        normalizePartCode(targetId),
                        normalizePartCode(targetName)
                    ]);
                    normCodes.delete('');

                    // Търсим запис за конкретната операция (точно съвпадение)
                    let curOp = normalizePartCode(opName);
                    let matchedInv = (allInv || []).find(i => {
                        let dbId = normalizePartCode(i['ID Детайл']);
                        let dbOp = normalizePartCode(i['Операция']);
                        return normCodes.has(dbId) && dbOp && dbOp === curOp;
                    });

                    // Ако е последна операция и няма ред с нейното име, търсим 'готов продукт' / 'склад'
                    if (!matchedInv && isLastOp) {
                        matchedInv = (allInv || []).find(i => {
                            let dbId = normalizePartCode(i['ID Детайл']);
                            let dbOp = String(i['Операция'] || '').toLowerCase();
                            return normCodes.has(dbId) && (dbOp.includes('готов') || dbOp.includes('склад'));
                        });
                    }

                    // Резервен вариант само при последна операция за стар запис без попълнена операция
                    if (!matchedInv && isLastOp) {
                        matchedInv = (allInv || []).find(i => {
                            let dbId = normalizePartCode(i['ID Детайл']);
                            return normCodes.has(dbId) && !String(i['Операция'] || '').trim();
                        });
                    }

                    let matchedIsFinished = matchedInv
                        ? isFinishedStockOp(matchedInv['Операция'])
                        : Boolean(isLastOp);

                    if (matchedInv) {
                        const { error: updErr } = await client.from('inventory')
                            .update({ 'Количество': actualQty })
                            .eq('id', matchedInv.id);
                        if (updErr) throw updErr;
                    } else {
                        const { error: insErr } = await client.from('inventory').insert([{
                            'ID Детайл': targetId,
                            'Операция': isLastOp ? 'готов продукт' : opName,
                            'Количество': actualQty
                        }]);
                        if (insErr) throw insErr;
                    }

                    // Записваме и одит за ревизия
                    try {
                        const revPayload = {
                            table_name: 'inventory',
                            action_type: 'REVISION',
                            old_data: { 'ID Детайл': targetId, 'Операция': opName, 'Количество': baseQty },
                            new_data: { 'ID Детайл': targetId, 'Операция': opName, 'Количество': actualQty, 'Разлика': diff, 'Проверил': user, 'Бележка': notes, 'Готов склад': matchedIsFinished },
                            changed_at: now,
                            changed_by: user
                        };
                        const { error: revErr } = await client.from('audit_logs').insert([revPayload]);
                        if (revErr && String(revErr.message || '').toLowerCase().includes('changed_by')) {
                            delete revPayload.changed_by;
                            await client.from('audit_logs').insert([revPayload]);
                        }
                    } catch(e) {
                        console.warn('Не можа да се запише REVISION в audit_logs:', e);
                    }
                }

                await Swal.fire({
                    icon: 'success',
                    title: 'Успешно документирано!',
                    html: `Наличността за <b>${escapeTraceHtml(targetName)}</b> на операция <b>${escapeTraceHtml(opName)}</b> е засечена на <b>${actualQty} бр.</b><br><span style="font-size:0.85em; color:#64748b;">Дата: ${escapeTraceHtml(new Date().toLocaleString('bg-BG'))}</span>`,
                    timer: 2500,
                    showConfirmButton: false
                });

                // Презареждаме Детектива
                startSearch();

            } catch(err) {
                Swal.fire('Грешка при запис', err.message, 'error');
            }
        }
    });
};
