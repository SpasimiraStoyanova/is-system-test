// ==============================================================
// 🔍 ВАЛИДАТОР ЗА ГОТОВНОСТ НА МЕСЕЧЕН ПЛАН
// ==============================================================

let validatorResults = [];
let validatorAggregatedDeficits = [];
let currentValidatorFilter = 'all';

function escapeValidatorHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeValidatorUrl(url) {
    const clean = String(url || '').trim();
    return /^https?:\/\//i.test(clean) ? escapeValidatorHtml(clean) : '';
}

function encodeValidatorUriArg(str) {
    return encodeURIComponent(String(str == null ? '' : str)).replace(/'/g, '%27');
}

async function fetchAllValidatorRows(tableName, selectCols = '*', extraFilter = null) {
    if (!extraFilter && selectCols === '*' && typeof window.fetchAllAdminRows === 'function') {
        const { data, error } = await window.fetchAllAdminRows(tableName);
        if (error) throw error;
        return data || [];
    }
    const all = [];
    let from = 0;
    const step = 1000;
    while (true) {
        let query = client.from(tableName).select(selectCols).range(from, from + step - 1);
        if (typeof extraFilter === 'function') {
            query = extraFilter(query);
        }
        const { data, error } = await query;
        if (error) throw error;
        if (data && data.length > 0) all.push(...data);
        if (!data || data.length < step) break;
        from += step;
    }
    return all;
}

window.openPlanValidatorModal = async function () {
    const backdrop = document.getElementById('planValidatorModalBackdrop');
    if (!backdrop) return;
    backdrop.style.display = 'flex';

    // Populate month and year select boxes based on plans
    await initValidatorSelectors();

    // Run validation immediately for selected month/year
    await runPlanValidation();
};

window.closePlanValidatorModal = function () {
    const backdrop = document.getElementById('planValidatorModalBackdrop');
    if (backdrop) backdrop.style.display = 'none';
};

async function initValidatorSelectors() {
    const monthSel = document.getElementById('validatorMonthSelect');
    const yearSel = document.getElementById('validatorYearSelect');
    if (!monthSel || !yearSel) return;

    const months = ['Януари', 'Февруари', 'Март', 'Април', 'Май', 'Юни', 'Юли', 'Август', 'Септември', 'Октомври', 'Ноември', 'Декември'];
    const currentMonthIndex = new Date().getMonth();
    const currentYear = new Date().getFullYear();

    try {
        const plans = await fetchAllValidatorRows('plan', 'Месец, Година');
        let foundMonths = new Set();
        let foundYears = new Set();

        if (plans && plans.length > 0) {
            plans.forEach(p => {
                if (p['Месец']) foundMonths.add(p['Месец']);
                if (p['Година']) foundYears.add(p['Година']);
            });
        }

        monthSel.innerHTML = '';
        months.forEach(m => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.innerText = m;
            if (m === months[currentMonthIndex]) opt.selected = true;
            monthSel.appendChild(opt);
        });

        yearSel.innerHTML = '';
        const yearsToUse = foundYears.size > 0 ? Array.from(foundYears).sort((a, b) => b - a) : [currentYear, currentYear - 1];
        yearsToUse.forEach(y => {
            const opt = document.createElement('option');
            opt.value = y;
            opt.innerText = y;
            if (parseInt(y) === currentYear) opt.selected = true;
            yearSel.appendChild(opt);
        });
    } catch (e) {
        console.error("Error initializing validator selectors:", e);
    }
}

window.runPlanValidation = async function () {
    const monthSel = document.getElementById('validatorMonthSelect');
    const yearSel = document.getElementById('validatorYearSelect');
    const content = document.getElementById('validatorContent');
    const statusText = document.getElementById('validatorStatusText');

    if (!monthSel || !yearSel || !content) return;
    const selectedMonth = monthSel.value;
    const selectedYear = yearSel.value;

    content.innerHTML = `
        <div style="text-align: center; padding: 50px 20px;">
            <div style="font-size: 2.2em; animation: spin 1s linear infinite; display: inline-block;">⚙️</div>
            <div style="font-size: 1.1em; font-weight: 700; color: #475569; margin-top: 15px;">Анализиране на план за ${escapeValidatorHtml(selectedMonth)} ${escapeValidatorHtml(selectedYear)}...</div>
            <div style="font-size: 0.85em; color: #94a3b8; margin-top: 5px;">Проверка на технологични маршрути, Номенклатура (заготовки), BOM състав и склад материали</div>
        </div>
    `;
    if (statusText) statusText.innerText = 'Зареждане...';

    try {
        // 1. Fetch active plans for selected month/year (paginated)
        const plans = await fetchAllValidatorRows('plan', '*', q => q.eq('Месец', selectedMonth).eq('Година', selectedYear).eq('Статус', 'Активен'));

        if (!plans || plans.length === 0) {
            content.innerHTML = `
                <div style="text-align:center; padding:50px 20px; color:#64748b;">
                    <div style="font-size: 3em; margin-bottom: 10px;">📅</div>
                    <div style="font-weight: 700; font-size: 1.15em; color: #334155;">Няма въведени детайли в плана за ${escapeValidatorHtml(selectedMonth)} ${escapeValidatorHtml(selectedYear)}.</div>
                    <div style="margin-top: 8px;">Можете да заредите план от PDF или да добавите детайли от таб "Месечен План".</div>
                </div>
            `;
            if (statusText) statusText.innerText = '0 детайла';
            return;
        }

        // 2. Fetch routes, BOMs, inventory and nomenclature (paginated)
        const [routesData, bomData, skladData, invData, nomData] = await Promise.all([
            fetchAllValidatorRows('marshruti'),
            fetchAllValidatorRows('bom'),
            fetchAllValidatorRows('sklad'),
            fetchAllValidatorRows('inventory'),
            fetchAllValidatorRows('Номенклатура')
        ]);

        // Build Nomenclature map (Keyed by both ID Детайл and Вътрешно име)
        const nomMap = {};
        nomData.forEach(n => {
            const code = String(n['ID Детайл'] || '').trim().toUpperCase();
            const name = String(n['Вътрешно име'] || '').trim().toUpperCase();
            if (code) nomMap[code] = n;
            if (name) nomMap[name] = n;
        });

        function findNomFor(code, name) {
            const upperC = (code || '').trim().toUpperCase();
            const upperN = (name || '').trim().toUpperCase();
            if (upperC && nomMap[upperC]) return nomMap[upperC];
            if (upperN && nomMap[upperN]) return nomMap[upperN];
            return null;
        }

        // Group Marshruti by normalized detail code/name
        const marshrutiMap = {};
        routesData.forEach(r => {
            const code = String(r['Код на детайла'] || r['ID Детайл'] || '').trim().toUpperCase();
            if (!code) return;
            if (!marshrutiMap[code]) marshrutiMap[code] = [];
            marshrutiMap[code].push(r);
        });
        Object.keys(marshrutiMap).forEach(k => {
            marshrutiMap[k].sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
        });

        // Group BOM by normalized parent code/name
        const bomMap = {};
        bomData.forEach(b => {
            const parent = String(b['ID Родител'] || b['ID Детайл'] || b['Детайл'] || b['Вътрешно име'] || '').trim().toUpperCase();
            if (!parent) return;
            if (!bomMap[parent]) bomMap[parent] = [];
            bomMap[parent].push(b);
        });

        // Map Sklad (Raw materials & blanks)
        const skladMap = {};
        skladData.forEach(s => {
            const itemCode = String(s['ID Детайл'] || s['Код'] || '').trim().toUpperCase();
            if (!itemCode) return;
            const qty = parseFloat(s['Остатък'] !== undefined && s['Остатък'] !== null ? s['Остатък'] : (s['Наличност'] || s['Количество'] || 0)) || 0;
            skladMap[itemCode] = (skladMap[itemCode] || 0) + qty;
        });

        function resolveSkladEntry(materialName) {
            if (!materialName) return null;
            const upper = String(materialName).trim().toUpperCase();
            const cleanUpper = upper.replace(/\s+/g, ' ');
            const tryLookup = (candidate) => {
                if (!candidate) return null;
                const cu = String(candidate).trim().toUpperCase();
                if (skladMap[cu] !== undefined) return { key: cu, stock: skladMap[cu] };
                const cc = cu.replace(/\s+/g, ' ');
                for (const key of Object.keys(skladMap)) {
                    if (key.replace(/\s+/g, ' ') === cc) {
                        return { key, stock: skladMap[key] };
                    }
                }
                return null;
            };
            const direct = tryLookup(upper);
            if (direct) return direct;
            const nom = nomMap[upper] || nomMap[cleanUpper];
            if (nom) {
                return tryLookup(nom['ID Детайл']) || tryLookup(nom['Вътрешно име']) || null;
            }
            return null;
        }

        function getSkladStock(materialName) {
            const entry = resolveSkladEntry(materialName);
            return entry ? entry.stock : 0;
        }

        function isRawMaterialNom(code) {
            const nom = findNomFor(code, code);
            if (!nom) return false;
            return String(nom['Тип'] || '').trim().toLowerCase().includes('материал');
        }

        // Virtual remaining stock pool across all plan rows in the month
        const remainingSklad = {};
        Object.keys(skladMap).forEach(k => { remainingSklad[k] = skladMap[k]; });
        const negativeCharged = {};
        const aggregatedDemandMap = {};

        function consumeSkladMaterial(rawCode, neededQty, unitLabel) {
            const entry = resolveSkladEntry(rawCode);
            const cleanKey = entry ? entry.key : String(rawCode || '').trim().toUpperCase().replace(/\s+/g, ' ');
            if (!aggregatedDemandMap[cleanKey]) {
                aggregatedDemandMap[cleanKey] = {
                    code: rawCode,
                    needed: 0,
                    initialStock: entry ? entry.stock : 0,
                    tracked: !!entry,
                    unit: unitLabel || 'бр.'
                };
            }
            aggregatedDemandMap[cleanKey].needed += neededQty;

            if (!entry) {
                return { tracked: false, available: 0, deficit: neededQty };
            }
            const availBefore = remainingSklad[entry.key] !== undefined ? remainingSklad[entry.key] : entry.stock;
            remainingSklad[entry.key] = availBefore - neededQty;
            if (availBefore >= neededQty) {
                return { tracked: true, available: availBefore, deficit: 0 };
            }
            let deficit;
            if (availBefore > 0) {
                deficit = neededQty - availBefore;
                negativeCharged[entry.key] = true;
            } else if (availBefore < 0 && !negativeCharged[entry.key]) {
                negativeCharged[entry.key] = true;
                deficit = neededQty - availBefore;
            } else {
                deficit = neededQty;
            }
            return { tracked: true, available: availBefore, deficit };
        }

        // Map Inventory (WIP / shopfloor semi-finished products & buffers)
        const invMap = {};
        invData.forEach(item => {
            const itemCode = String(item['ID Детайл'] || item['Име'] || '').trim().toUpperCase();
            if (!itemCode) return;
            const rawQty = (item['Количество'] !== undefined && item['Количество'] !== null)
                ? item['Количество']
                : (item['Свободни'] !== undefined && item['Свободни'] !== null ? item['Свободни'] : (item['Общо'] || 0));
            const freeQty = parseFloat(rawQty) || 0;
            invMap[itemCode] = (invMap[itemCode] || 0) + freeQty;
        });

        // Virtual remaining shopfloor buffer pool across all plan rows in the month
        const remainingInv = {};
        Object.keys(invMap).forEach(k => { remainingInv[k] = invMap[k]; });

        function resolveInvKey(rawCode) {
            const upper = String(rawCode || '').trim().toUpperCase();
            if (!upper) return '';
            if (remainingInv[upper] !== undefined) return upper;
            const nomEntry = nomMap[upper];
            const nomAlias = (nomEntry && nomEntry['ID Детайл']) ? String(nomEntry['ID Детайл']).trim().toUpperCase() : '';
            if (nomAlias && remainingInv[nomAlias] !== undefined) return nomAlias;
            return upper;
        }

        function consumeShopBuffer(rawCode, neededQty) {
            const key = resolveInvKey(rawCode);
            const avail = (key && remainingInv[key] !== undefined) ? remainingInv[key] : 0;
            const used = Math.min(Math.max(0, avail), Math.max(0, neededQty));
            if (key && remainingInv[key] !== undefined) {
                remainingInv[key] = Math.max(0, avail - used);
            }
            return { avail, used, netNeeded: Math.max(0, neededQty - used) };
        }

        // Helper to find routes
        function findRoutesFor(code, name) {
            const upperC = (code || '').trim().toUpperCase();
            const upperN = (name || '').trim().toUpperCase();
            if (upperC && marshrutiMap[upperC]) return marshrutiMap[upperC];
            if (upperN && marshrutiMap[upperN]) return marshrutiMap[upperN];
            const nomItem = findNomFor(upperC, upperN);
            if (nomItem) {
                const nomCode = String(nomItem['ID Детайл'] || '').trim().toUpperCase();
                const nomName = String(nomItem['Вътрешно име'] || '').trim().toUpperCase();
                if (nomCode && marshrutiMap[nomCode]) return marshrutiMap[nomCode];
                if (nomName && marshrutiMap[nomName]) return marshrutiMap[nomName];
            }
            return [];
        }

        // Helper to find BOM
        function findBomsFor(code, name) {
            const upperC = (code || '').trim().toUpperCase();
            const upperN = (name || '').trim().toUpperCase();
            if (upperC && bomMap[upperC]) return bomMap[upperC];
            if (upperN && bomMap[upperN]) return bomMap[upperN];
            const nomItem = findNomFor(upperC, upperN);
            if (nomItem) {
                const nomCode = String(nomItem['ID Детайл'] || '').trim().toUpperCase();
                const nomName = String(nomItem['Вътрешно име'] || '').trim().toUpperCase();
                if (nomCode && bomMap[nomCode]) return bomMap[nomCode];
                if (nomName && bomMap[nomName]) return bomMap[nomName];
            }
            return [];
        }

        // 3. Analyze each detail in the plan
        validatorResults = plans.map(p => {
            const rawName = String(p['Вътрешно име'] || '').trim();
            const upperName = rawName.toUpperCase();
            const nomByPlan = nomMap[upperName] || null;
            const rawCode = nomByPlan ? String(nomByPlan['ID Детайл'] || '').trim() : rawName;
            const upperCode = rawCode.toUpperCase();
            const targetQty = parseFloat(p['Целево количество']) || 0;
            const status = String(p['Статус'] || 'Активен');

            // Find matching routes for main product
            const routes = findRoutesFor(upperCode, upperName);

            // Find matching BOM for main product
            const boms = findBomsFor(upperCode, upperName);

            // Find Nomenclature entry
            const nomItem = findNomFor(upperCode, upperName);
            const nomParent = nomItem ? String(nomItem['ID Родител'] || '').trim() : '';
            const norm = nomItem ? (parseFloat(nomItem['Разходна норма']) || 0) : 0;
            const unit = nomItem ? String(nomItem['Единици'] || 'бр.').trim() : 'бр.';
            const drawingLink = nomItem ? String(nomItem['Линк към чертеж'] || '').trim() : '';

            const errors = [];
            const warnings = [];
            const inHouseParts = [];
            const warehouseMaterialsOk = [];
            const materialDeficits = [];

            // Check 1: Main product Route
            if (routes.length === 0) {
                errors.push({
                    type: 'missing_route',
                    title: 'Липсва маршрутна карта',
                    desc: 'Детайлът няма въведени технологични операции и няма да се появи на терминалите в цеха.'
                });
            } else {
                const unassignedOps = routes.filter(r => !r['Машина'] || String(r['Машина']).trim() === '');
                if (unassignedOps.length > 0) {
                    warnings.push({
                        type: 'unassigned_machine',
                        title: 'Операция без машина',
                        desc: `${unassignedOps.length} оп. нямат посочена машина: ` + unassignedOps.map(o => o['Име на операция'] || o['Операция'] || 'Без име').join(', ')
                    });
                }
            }

            // Check 2: Recipe (BOM or Nomenclature Source Material / Заготовка)
            let recipeType = 'none'; // 'bom' or 'nom' or 'none'

            if (boms.length > 0) {
                // Assembly / Resolver with multi-part BOM
                recipeType = 'bom';
                boms.forEach(b => {
                    const compCode = String(b['ID Компонент'] || b['ID Съставна част'] || b['ID Материал'] || b['Съставна част'] || b['Материал'] || '').trim();
                    if (!compCode) return;
                    const compUpper = compCode.toUpperCase();
                    const ratio = parseFloat(b['Количество']) || 1;
                    const needed = Math.ceil(targetQty * ratio);

                    const compRoutes = findRoutesFor(compUpper, compUpper);
                    const hasRoutes = compRoutes.length > 0;
                    const subBoms = findBomsFor(compUpper, compUpper);
                    const hasSubBom = subBoms.length > 0;
                    const compNom = findNomFor(compUpper, compUpper);
                    const compHasNomParent = !!(compNom && String(compNom['ID Родител'] || '').trim());
                    const skladEntry = resolveSkladEntry(compCode);
                    const isTrackedInSklad = !!skladEntry;
                    const isMatNom = isRawMaterialNom(compCode);

                    const bufInfo = consumeShopBuffer(compCode, needed);
                    const shopBuffer = bufInfo.avail;
                    const netSubNeeded = bufInfo.netNeeded;

                    // Child detail manufactured in-house vs warehouse material
                    const isChildPart = hasRoutes || hasSubBom || (!isTrackedInSklad && !isMatNom);

                    if (isChildPart) {
                        // In-house child detail (дете на резолвер):
                        if (!hasRoutes && !hasSubBom) {
                            warnings.push({
                                type: 'missing_child_route',
                                title: `Съставен детайл: ${compCode}`,
                                desc: `Детайлът се влага като съставна част, но няма въведена маршрутна карта за изработка в цеха.`
                            });
                        } else if (!hasRoutes) {
                            warnings.push({
                                type: 'missing_child_route',
                                title: `Съставен детайл без маршрут: ${compCode}`,
                                desc: `Има BOM структура, но липсва маршрутна карта за изработка в цеха.`
                            });
                        }
                        inHouseParts.push({
                            code: compCode,
                            needed,
                            shopBuffer,
                            netNeeded: netSubNeeded,
                            hasRoutes,
                            routesCount: compRoutes.length,
                            opsSummary: compRoutes.map(o => o['Име на операция'] || o['Операция']).filter(Boolean).slice(0, 3).join(' → ')
                        });
                        // Recurse into sub-assembly BOM and Nomenclature blanks to catch nested material deficits
                        const explodeSubBom = (subCode, subNeeded, visitedSet) => {
                            const subUpper = String(subCode || '').trim().toUpperCase();
                            if (!subUpper || visitedSet.has(subUpper)) return;
                            const nextVis = new Set(visitedSet);
                            nextVis.add(subUpper);
                            const nestedBoms = findBomsFor(subUpper, subUpper);
                            const seenNestedUpper = new Set();
                            nestedBoms.forEach(nb => {
                                const nc = String(nb['ID Компонент'] || nb['ID Съставна част'] || nb['ID Материал'] || nb['Съставна част'] || nb['Материал'] || '').trim();
                                if (!nc) return;
                                const ncUpper = nc.toUpperCase();
                                seenNestedUpper.add(ncUpper);
                                const ncRatio = parseFloat(nb['Количество']) || 1;
                                const ncNeeded = Math.ceil(subNeeded * ncRatio);
                                const ncHasRoutes = findRoutesFor(ncUpper, ncUpper).length > 0;
                                const ncSubBoms = findBomsFor(ncUpper, ncUpper);
                                const ncHasSubBom = ncSubBoms.length > 0;
                                const ncNom = findNomFor(ncUpper, ncUpper);
                                const ncHasNomParent = !!(ncNom && String(ncNom['ID Родител'] || '').trim());
                                const ncSkladEntry = resolveSkladEntry(nc);
                                const ncIsMatNom = isRawMaterialNom(nc);
                                const ncUnit = (ncNom && ncNom['Единици']) ? String(ncNom['Единици']).trim() : 'бр.';

                                if (ncHasRoutes || ncHasSubBom) {
                                    if (!ncHasRoutes) {
                                        warnings.push({
                                            type: 'missing_child_route',
                                            title: `Съставен детайл без маршрут (под-възел ${subCode}): ${nc}`,
                                            desc: `Има BOM структура, но липсва маршрутна карта за изработка в цеха.`
                                        });
                                    }
                                    const ncBuf = consumeShopBuffer(nc, ncNeeded);
                                    explodeSubBom(ncUpper, ncBuf.netNeeded, nextVis);
                                } else if (ncSkladEntry || ncIsMatNom) {
                                    if (ncNeeded <= 0) return;
                                    const res = consumeSkladMaterial(nc, ncNeeded, ncUnit);
                                    if (res.deficit > 0) {
                                        materialDeficits.push({ code: nc, needed: ncNeeded, available: res.available, unit: ncUnit, deficit: res.deficit });
                                        errors.push({
                                            type: 'material_deficit',
                                            title: res.tracked
                                                ? `Дефицит в Склад Материали (под-възел ${subCode}): ${nc}`
                                                : `Липсващ материал в Склад Материали (под-възел ${subCode}): ${nc}`,
                                            desc: res.tracked
                                                ? `Нужни: ${ncNeeded} ${ncUnit} | Свободни: ${res.available} ${ncUnit} (Недостигат: ${res.deficit} ${ncUnit})`
                                                : `Нужни: ${ncNeeded} ${ncUnit} | Материалът няма запис в Склад Материали!`
                                        });
                                    } else {
                                        warehouseMaterialsOk.push({ code: nc, needed: ncNeeded, available: res.available, unit: ncUnit });
                                    }
                                } else if (ncHasNomParent) {
                                    warnings.push({
                                        type: 'missing_child_route',
                                        title: `Съставен детайл без маршрут (под-възел ${subCode}): ${nc}`,
                                        desc: `Има посочена заготовка в Номенклатура, но липсва маршрутна карта за изработка в цеха.`
                                    });
                                    const ncBuf = consumeShopBuffer(nc, ncNeeded);
                                    explodeSubBom(ncUpper, ncBuf.netNeeded, nextVis);
                                } else {
                                    warnings.push({
                                        type: 'missing_child_route',
                                        title: `Съставен детайл (под-възел ${subCode}): ${nc}`,
                                        desc: `Няма маршрутна карта и липсва запис в Склад Материали.`
                                    });
                                }
                            });

                            const subNom = findNomFor(subUpper, subUpper);
                            const subNomParent = subNom ? String(subNom['ID Родител'] || '').trim() : '';
                            if (subNomParent && !seenNestedUpper.has(subNomParent.toUpperCase())) {
                                const subNorm = parseFloat(subNom['Разходна норма']) || 0;
                                const subUnit = String(subNom['Единици'] || 'бр.').trim();
                                const blankNeeded = Math.ceil(subNeeded * (subNorm > 0 ? subNorm : 1));
                                if (blankNeeded > 0) {
                                    const res = consumeSkladMaterial(subNomParent, blankNeeded, subUnit);
                                    if (res.deficit > 0) {
                                        materialDeficits.push({ code: subNomParent, needed: blankNeeded, available: res.available, unit: subUnit, deficit: res.deficit });
                                        errors.push({
                                            type: 'material_deficit',
                                            title: res.tracked
                                                ? `Дефицит на заготовка (под-възел ${subCode}): ${subNomParent}`
                                                : `Липсваща заготовка в Склад Материали (под-възел ${subCode}): ${subNomParent}`,
                                            desc: res.tracked
                                                ? `Нужни: ${blankNeeded} ${subUnit} | Свободни: ${res.available} ${subUnit} (Недостигат: ${res.deficit} ${subUnit})`
                                                : `Нужни: ${blankNeeded} ${subUnit} | Заготовката няма запис в Склад Материали!`
                                        });
                                    } else {
                                        warehouseMaterialsOk.push({ code: subNomParent, needed: blankNeeded, available: res.available, unit: subUnit });
                                    }
                                }
                            }
                        };
                        if (hasSubBom || compHasNomParent) {
                            explodeSubBom(compUpper, netSubNeeded, new Set([upperCode, compUpper]));
                        }
                    } else {
                        // Purchased material / standard component from warehouse
                        const compUnit = (compNom && compNom['Единици']) ? String(compNom['Единици']).trim() : 'бр.';
                        const res = consumeSkladMaterial(compCode, needed, compUnit);
                        if (res.deficit > 0) {
                            materialDeficits.push({
                                code: compCode,
                                needed,
                                available: res.available,
                                unit: compUnit,
                                deficit: res.deficit
                            });
                            errors.push({
                                type: 'material_deficit',
                                title: res.tracked
                                    ? `Дефицит в Склад Материали: ${compCode}`
                                    : `Липсващ материал в Склад Материали: ${compCode}`,
                                desc: res.tracked
                                    ? `Нужни: ${needed} ${compUnit} | Свободни: ${res.available} ${compUnit} (Недостигат: ${res.deficit} ${compUnit})`
                                    : `Нужни: ${needed} ${compUnit} | Материалът няма запис в Склад Материали!`
                            });
                        } else {
                            warehouseMaterialsOk.push({
                                code: compCode,
                                needed,
                                available: res.available,
                                unit: compUnit
                            });
                        }
                    }
                });
            } else if (nomParent) {
                // Single machined / fabricated detail:
                // Source material (заготовка / родител) and consumption norm are defined in Nomenclature!
                recipeType = 'nom';
                const totalMatNeeded = Math.ceil(targetQty * (norm > 0 ? norm : 1));
                const res = consumeSkladMaterial(nomParent, totalMatNeeded, unit);

                if (res.deficit > 0) {
                    materialDeficits.push({
                        code: nomParent,
                        needed: totalMatNeeded,
                        available: res.available,
                        unit: unit,
                        deficit: res.deficit
                    });
                    errors.push({
                        type: 'material_deficit',
                        title: res.tracked
                            ? `Дефицит на заготовка: ${nomParent}`
                            : `Липсваща заготовка в Склад Материали: ${nomParent}`,
                        desc: res.tracked
                            ? `Нужни за плана: ${totalMatNeeded} ${unit} | Свободни: ${res.available} ${unit} (Недостигат: ${res.deficit} ${unit})`
                            : `Нужни за плана: ${totalMatNeeded} ${unit} | Заготовката няма запис в Склад Материали!`
                    });
                } else {
                    warehouseMaterialsOk.push({
                        code: nomParent,
                        needed: totalMatNeeded,
                        available: res.available,
                        unit: unit
                    });
                }
            } else {
                // Neither BOM nor Nomenclature parent material found
                warnings.push({
                    type: 'missing_recipe',
                    title: 'Няма въведена заготовка или BOM',
                    desc: 'Липсва посочен изходен материал (ID Родител) в Номенклатура и няма въведена BOM разбивка.'
                });
            }

            // Overall rating:
            // Error only if main detail lacks route OR required raw materials are in deficit
            let rating = 'ok';
            if (errors.length > 0) rating = 'error';
            else if (warnings.length > 0) rating = 'warn';

            return {
                id: p.id,
                code: rawCode,
                name: rawName || rawCode,
                targetQty,
                status,
                routesCount: routes.length,
                recipeType,
                bomsCount: boms.length,
                nomParent,
                norm,
                unit,
                drawingLink,
                inHouseParts,
                warehouseMaterialsOk,
                materialDeficits,
                errors,
                warnings,
                rating
            };
        });

        validatorAggregatedDeficits = Object.values(aggregatedDemandMap)
            .map(m => ({
                ...m,
                deficit: Math.max(0, m.needed - m.initialStock)
            }))
            .filter(m => m.deficit > 0)
            .sort((a, b) => b.deficit - a.deficit);

        // Render UI
        renderValidatorResults();
        if (statusText) statusText.innerText = `Общо ${validatorResults.length} детайла`;

    } catch (err) {
        console.error('Validation error:', err);
        content.innerHTML = `<div style="text-align:center; padding:30px; color:#ef4444; font-weight:700;">Грешка при валидиране: ${escapeValidatorHtml(err.message)}</div>`;
    }
};

window.filterValidatorList = function (filter) {
    currentValidatorFilter = filter;
    renderValidatorResults();
};

function renderValidatorResults() {
    const content = document.getElementById('validatorContent');
    if (!content) return;

    const total = validatorResults.length;
    const errorsCount = validatorResults.filter(r => r.rating === 'error').length;
    const warnsCount = validatorResults.filter(r => r.rating === 'warn').length;
    const okCount = validatorResults.filter(r => r.rating === 'ok').length;
    const okPct = total > 0 ? Math.round((okCount / total) * 100) : 0;

    // Filter items
    let items = validatorResults;
    if (currentValidatorFilter === 'error') items = items.filter(r => r.rating === 'error');
    else if (currentValidatorFilter === 'warn') items = items.filter(r => r.rating === 'warn');
    else if (currentValidatorFilter === 'ok') items = items.filter(r => r.rating === 'ok');

    let headerTitle = '';
    let subTitle = '';
    if (errorsCount > 0) {
        headerTitle = `Открити са ${errorsCount} блокиращи проблема в плана`;
        subTitle = `Има детайли без маршрутна карта или с недостиг на изходни суровини в Склад Материали.`;
    } else if (warnsCount > 0) {
        headerTitle = `Няма блокиращи проблеми (${warnsCount} позиции с препоръки)`;
        subTitle = `${okCount} от ${total} позиции (${okPct}%) са напълно готови. Препоръките са за липсващ материал в Номенклатура или ненасочена машина.`;
    } else {
        headerTitle = `Планът е 100% готов за старт!`;
        subTitle = `Всички ${total} детайла са напълно обезпечени с маршрутни карти и заготовки.`;
    }

    let html = `
        <!-- Summary Health Bar -->
        <div style="background: linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%); border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px 24px; margin-bottom: 20px; box-shadow: 0 2px 4px rgba(0,0,0,0.02);">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 15px;">
                <div style="display: flex; align-items: center; gap: 14px;">
                    <div style="background: ${errorsCount > 0 ? '#ef4444' : (warnsCount > 0 ? '#f59e0b' : '#10b981')}; color: white; width: 48px; height: 48px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 1.5em; font-weight: 900; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);">
                        ${errorsCount > 0 ? '🚨' : (warnsCount > 0 ? '⚠️' : '✅')}
                    </div>
                    <div>
                        <div style="font-size: 1.15em; font-weight: 800; color: #1e293b;">
                            ${headerTitle}
                        </div>
                        <div style="font-size: 0.88em; color: #64748b; margin-top: 3px;">
                            ${subTitle}
                        </div>
                    </div>
                </div>

                <!-- Metrics Pills -->
                <div style="display: flex; gap: 10px; flex-wrap: wrap;">
                    <div style="background: white; border: 1px solid #e2e8f0; padding: 6px 14px; border-radius: 8px; text-align: center;">
                        <div style="font-size: 0.75em; color: #64748b; font-weight: 700;">ОБЩО</div>
                        <div style="font-size: 1.15em; font-weight: 800; color: #0f172a;">${total}</div>
                    </div>
                    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; padding: 6px 14px; border-radius: 8px; text-align: center;">
                        <div style="font-size: 0.75em; color: #15803d; font-weight: 700;">ГОТОВИ</div>
                        <div style="font-size: 1.15em; font-weight: 800; color: #16a34a;">${okCount}</div>
                    </div>
                    <div style="background: #fffbeb; border: 1px solid #fef3c7; padding: 6px 14px; border-radius: 8px; text-align: center;">
                        <div style="font-size: 0.75em; color: #b45309; font-weight: 700;">ПРЕПОРЪКИ</div>
                        <div style="font-size: 1.15em; font-weight: 800; color: #d97706;">${warnsCount}</div>
                    </div>
                    <div style="background: #fef2f2; border: 1px solid #fecaca; padding: 6px 14px; border-radius: 8px; text-align: center;">
                        <div style="font-size: 0.75em; color: #b91c1c; font-weight: 700;">БЛОКИРАЩИ</div>
                        <div style="font-size: 1.15em; font-weight: 800; color: #dc2626;">${errorsCount}</div>
                    </div>
                </div>
            </div>

            <!-- Health Progress Bar -->
            <div style="margin-top: 15px; background: #e2e8f0; height: 10px; border-radius: 5px; overflow: hidden; display: flex;">
                <div style="background: #10b981; width: ${total > 0 ? (okCount / total) * 100 : 0}%; transition: width 0.3s;"></div>
                <div style="background: #f59e0b; width: ${total > 0 ? (warnsCount / total) * 100 : 0}%; transition: width 0.3s;"></div>
                <div style="background: #ef4444; width: ${total > 0 ? (errorsCount / total) * 100 : 0}%; transition: width 0.3s;"></div>
            </div>
        </div>

        <!-- Filter Buttons -->
        <div style="display: flex; gap: 8px; margin-bottom: 15px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px;">
            <button type="button" onclick="filterValidatorList('all')" style="padding: 6px 14px; border-radius: 6px; font-weight: 700; font-size: 0.85em; cursor: pointer; border: 1px solid ${currentValidatorFilter === 'all' ? '#2563eb' : '#cbd5e1'}; background: ${currentValidatorFilter === 'all' ? '#eff6ff' : 'white'}; color: ${currentValidatorFilter === 'all' ? '#1d4ed8' : '#64748b'};">Всички (${total})</button>
            <button type="button" onclick="filterValidatorList('error')" style="padding: 6px 14px; border-radius: 6px; font-weight: 700; font-size: 0.85em; cursor: pointer; border: 1px solid ${currentValidatorFilter === 'error' ? '#ef4444' : '#cbd5e1'}; background: ${currentValidatorFilter === 'error' ? '#fef2f2' : 'white'}; color: ${currentValidatorFilter === 'error' ? '#b91c1c' : '#64748b'};">Блокиращи (${errorsCount})</button>
            <button type="button" onclick="filterValidatorList('warn')" style="padding: 6px 14px; border-radius: 6px; font-weight: 700; font-size: 0.85em; cursor: pointer; border: 1px solid ${currentValidatorFilter === 'warn' ? '#f59e0b' : '#cbd5e1'}; background: ${currentValidatorFilter === 'warn' ? '#fffbeb' : 'white'}; color: ${currentValidatorFilter === 'warn' ? '#b45309' : '#64748b'};">Препоръки (${warnsCount})</button>
            <button type="button" onclick="filterValidatorList('ok')" style="padding: 6px 14px; border-radius: 6px; font-weight: 700; font-size: 0.85em; cursor: pointer; border: 1px solid ${currentValidatorFilter === 'ok' ? '#10b981' : '#cbd5e1'}; background: ${currentValidatorFilter === 'ok' ? '#f0fdf4' : 'white'}; color: ${currentValidatorFilter === 'ok' ? '#15803d' : '#64748b'};">Напълно готови (${okCount})</button>
        </div>

        ${validatorAggregatedDeficits.length > 0 ? `
            <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 12px 16px; margin-bottom: 15px;">
                <div style="font-weight: 800; color: #991b1b; font-size: 0.92em; margin-bottom: 6px;">📦 Обобщен месечен дефицит по материали (${validatorAggregatedDeficits.length} позиции):</div>
                <div style="display: flex; flex-wrap: wrap; gap: 8px; font-size: 0.82em;">
                    ${validatorAggregatedDeficits.map(d => `
                        <span style="background: #ffffff; border: 1px solid #fca5a5; border-radius: 6px; padding: 4px 8px; color: #7f1d1d;">
                            <b>${escapeValidatorHtml(d.code)}</b>: нужни ${d.needed} ${escapeValidatorHtml(d.unit)}, ${d.tracked ? `налични ${d.initialStock}` : 'липсва в Склад'} → <b style="color:#dc2626;">-${d.deficit} ${escapeValidatorHtml(d.unit)}</b>
                        </span>
                    `).join('')}
                </div>
            </div>
        ` : ''}

        <!-- Detail Cards List -->
        <div style="display: flex; flex-direction: column; gap: 12px;">
    `;

    if (items.length === 0) {
        html += `
            <div style="text-align: center; padding: 35px 20px; color: #64748b;">
                Няма детайли в избраната категория.
            </div>
        `;
    } else {
        items.forEach(item => {
            const isError = item.rating === 'error';
            const isWarn = item.rating === 'warn';
            const borderColor = isError ? '#fecaca' : (isWarn ? '#fef3c7' : '#bbf7d0');
            const bgColor = isError ? '#fffafb' : (isWarn ? '#fffdf7' : '#ffffff');
            const badgeBg = isError ? '#fee2e2' : (isWarn ? '#fef3c7' : '#dcfce7');
            const badgeColor = isError ? '#b91c1c' : (isWarn ? '#92400e' : '#166534');
            const badgeText = isError ? '🔴 БЛОКИРАЩ ПРОБЛЕМ' : (isWarn ? '🟡 ПРЕПОРЪКА' : '🟢 100% ГОТОВ ЗА СТАРТ');

            const safeItemArg = encodeValidatorUriArg(item.code || item.name);
            const safeDrawingHref = safeValidatorUrl(item.drawingLink);
            const safeUnit = escapeValidatorHtml(item.unit);

            html += `
                <div style="background: ${bgColor}; border: 1px solid ${borderColor}; border-radius: 10px; padding: 14px 18px; box-shadow: 0 1px 3px rgba(0,0,0,0.03); display: flex; flex-direction: column; gap: 10px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                        <div>
                            <span style="font-weight: 800; font-size: 1.05em; color: #0f172a;">${escapeValidatorHtml(item.name)}</span>
                            ${item.code && item.code !== item.name ? `<span style="color: #64748b; font-size: 0.88em; margin-left: 6px;">(${escapeValidatorHtml(item.code)})</span>` : ''}
                            <span style="margin-left: 10px; background: #f1f5f9; color: #334155; font-weight: 700; padding: 2px 8px; border-radius: 6px; font-size: 0.82em;">План: ${item.targetQty} бр.</span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 8px;">
                            ${item.recipeType === 'bom' ? `
                                <button type="button" onclick="openResolverTree(decodeURIComponent('${safeItemArg}'))" style="background:#f1f5f9; color:#0284c7; border:1px solid #cbd5e1; padding:4px 10px; border-radius:6px; font-weight:700; cursor:pointer; font-size:0.8em;" title="Визуален състав и дърво на изделието">🌳 Състав (Резолвер)</button>
                            ` : ''}
                            ${safeDrawingHref ? `
                                <a href="${safeDrawingHref}" target="_blank" rel="noopener noreferrer" style="background:#f8fafc; color:#475569; border:1px solid #cbd5e1; padding:4px 10px; border-radius:6px; font-weight:700; font-size:0.8em; text-decoration:none; display:inline-flex; align-items:center; gap:4px;" title="Отвори чертеж">📐 Чертеж</a>
                            ` : ''}
                            <span style="background: ${badgeBg}; color: ${badgeColor}; font-weight: 800; font-size: 0.78em; padding: 4px 10px; border-radius: 12px; letter-spacing: 0.3px;">${badgeText}</span>
                        </div>
                    </div>

                    <!-- Checklist row -->
                    <div style="display: flex; gap: 15px; flex-wrap: wrap; font-size: 0.85em; background: rgba(0,0,0,0.02); padding: 8px 12px; border-radius: 6px;">
                        <div>
                            ${item.routesCount > 0 ? `✅ <b>Маршрут:</b> ${item.routesCount} операции` : `<span style="color:#dc2626; font-weight:bold;">❌ Липсва технологичен маршрут</span>`}
                        </div>
                        <div>
                            ${item.recipeType === 'bom' ? `
                                ✅ <b>BOM:</b> ${item.bomsCount} съставни части
                            ` : (item.recipeType === 'nom' ? `
                                ✅ <b>Заготовка:</b> ${escapeValidatorHtml(item.nomParent)} <span style="color:#64748b;">(${item.norm > 0 ? item.norm + ' ' + safeUnit + '/бр.' : 'по спецификация'})</span>
                            ` : `
                                <span style="color:#d97706; font-weight:bold;">⚠️ Липсва заготовка / BOM</span>
                            `)}
                        </div>
                        <div>
                            ${item.materialDeficits.length > 0 ? `
                                <span style="color:#dc2626; font-weight:bold;">🚨 Дефицит на склад: ${item.materialDeficits.length} позиции</span>
                            ` : (item.inHouseParts.length > 0 ? `
                                <span style="color:#0284c7; font-weight:bold;">⚙️ Цехови детайли: ${item.inHouseParts.length} бр.</span>
                            ` : (item.warehouseMaterialsOk.length > 0 ? `
                                <span style="color:#16a34a; font-weight:bold;">✅ Материал на склад: Наличен (${item.warehouseMaterialsOk[0].available} ${escapeValidatorHtml(item.warehouseMaterialsOk[0].unit || '')})</span>
                            ` : `
                                <span style="color:#16a34a; font-weight:bold;">✅ Материали: На склад</span>
                            `))}
                        </div>
                    </div>

                    <!-- In-house child parts list (for assemblies/resolvers) -->
                    ${item.inHouseParts.length > 0 ? `
                        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; font-size: 0.84em; display: flex; flex-direction: column; gap: 6px;">
                            <div style="font-weight: 700; color: #475569; display: flex; justify-content: space-between; align-items: center;">
                                <span>🏭 Детайли за изработка в цеха (${item.inHouseParts.length}):</span>
                                <span style="font-size: 0.85em; color: #64748b; font-weight: normal;">Изработват се по маршрутни карти в цеха</span>
                            </div>
                            ${item.inHouseParts.map(p => `
                                <div style="display: flex; justify-content: space-between; align-items: center; padding: 3px 0; border-bottom: 1px dashed #e2e8f0;">
                                    <div>
                                        <b style="color: #0f172a;">${escapeValidatorHtml(p.code)}</b> — ${p.needed} бр.
                                        <span style="color: #64748b; font-size: 0.9em; margin-left: 6px;">
                                            (${p.hasRoutes ? `⚙️ ${p.routesCount} оп.: ${escapeValidatorHtml(p.opsSummary)}` : '<span style="color:#d97706; font-weight:700;">⚠️ Липсва маршрут</span>'})
                                        </span>
                                    </div>
                                    <div>
                                        ${p.shopBuffer > 0 ? `
                                            <span style="color: #16a34a; font-weight: 700;">✅ Буфер: ${p.shopBuffer} бр.${p.netNeeded > 0 ? ` (остават ${p.netNeeded} бр. за материал/производство)` : ' (покрито изцяло)'}</span>
                                        ` : `
                                            <span style="color: #0284c7; font-weight: 600;">🔧 За изработка по план</span>
                                        `}
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    ` : ''}

                    <!-- Issues list (if any) -->
                    ${item.errors.length > 0 || item.warnings.length > 0 ? `
                        <div style="display: flex; flex-direction: column; gap: 6px; margin-top: 2px;">
                            ${item.errors.map(e => `
                                <div style="display: flex; align-items: center; justify-content: space-between; background: #fef2f2; border: 1px solid #fecaca; padding: 6px 12px; border-radius: 6px; font-size: 0.85em; color: #991b1b;">
                                    <div><b>❌ ${escapeValidatorHtml(e.title)}:</b> ${escapeValidatorHtml(e.desc)}</div>
                                    ${e.type === 'missing_route' ? `
                                        <button type="button" onclick="quickAddRouteFromValidator(decodeURIComponent('${safeItemArg}'))" style="background:#dc2626; color:white; border:none; padding:4px 10px; border-radius:4px; font-weight:700; cursor:pointer; font-size:0.8em; white-space:nowrap; margin-left:10px;">➕ Добави Маршрут</button>
                                    ` : ''}
                                </div>
                            `).join('')}

                            ${item.warnings.map(w => `
                                <div style="display: flex; align-items: center; justify-content: space-between; background: #fffbeb; border: 1px solid #fef3c7; padding: 6px 12px; border-radius: 6px; font-size: 0.85em; color: #92400e;">
                                    <div><b>⚠️ ${escapeValidatorHtml(w.title)}:</b> ${escapeValidatorHtml(w.desc)}</div>
                                    ${w.type === 'missing_recipe' ? `
                                        <button type="button" onclick="quickEditNomenclatureFromValidator(decodeURIComponent('${safeItemArg}'))" style="background:#d97706; color:white; border:none; padding:4px 10px; border-radius:4px; font-weight:700; cursor:pointer; font-size:0.8em; white-space:nowrap; margin-left:10px;">➕ Задай в Номенклатура</button>
                                    ` : ''}
                                </div>
                            `).join('')}
                        </div>
                    ` : ''}
                </div>
            `;
        });
    }

    html += `</div>`;
    content.innerHTML = html;
}

// Quick action helpers to bridge directly to forms
window.quickAddRouteFromValidator = function (detailName) {
    window.closePlanValidatorModal();
    switchTab('marshruti');
    setTimeout(() => {
        openAddModal();
        setTimeout(() => {
            const el = document.getElementById('inp_Код на детайла') || document.getElementById('inp_ID Детайл');
            if (el) el.value = detailName;
        }, 150);
    }, 100);
};

window.quickEditNomenclatureFromValidator = function (detailName) {
    window.closePlanValidatorModal();
    switchTab('nomenklatura');
    setTimeout(() => {
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
            searchInput.value = detailName;
            if (typeof filterTable === 'function') filterTable();
        }
    }, 200);
};
