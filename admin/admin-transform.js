let transformSourceData = [];
let bomDataForTransform = [];
let nomenclatureDataForTransform = [];
let transformAvailableQty = 0;
let currentSourceResolver = null;

async function openTransformModal() {
    currentSourceResolver = null;
    transformAvailableQty = 0;
    document.getElementById('transformModalBackdrop').style.display = 'flex';
    document.getElementById('transQtyInput').value = '';
    document.getElementById('transTargetSelect').innerHTML = '<option value="">-- Изберете Цел --</option>';
    document.getElementById('transTargetSelect').disabled = true;
    
    let btn = document.getElementById('transformResolverBtn');
    let oldBtnText = btn ? btn.innerText : '🔄 Трансформация';
    if(btn) { btn.innerText = 'Зареждане...'; btn.disabled = true; }
    
    try {
        // 1. Fetch current inventory with pagination, filter locally
        let invData = [];
        let from = 0; const step = 1000;
        while(true) {
            let { data, error } = await client.from('inventory').select('*').order('id', { ascending: true }).range(from, from + step - 1);
            if (error) throw error;
            if (!data || data.length === 0) break;
            invData.push(...data);
            if (data.length < step) break;
            from += step;
        }
        
        transformSourceData = invData.filter(item => 
            String(item['ID Детайл'] || '').includes('#') && 
            parseFloat(item['Количество'] || 0) > 0
        );
        
        // Fetch Номенклатура locally filtering by #
        let nomData = [];
        from = 0;
        while(true) {
            let { data, error } = await client.from('Номенклатура').select('*').order('id', { ascending: true }).range(from, from + step - 1);
            if (error) throw error;
            if (!data || data.length === 0) break;
            nomData.push(...data);
            if (data.length < step) break;
            from += step;
        }
        
        // Filter loosely by type and #
        nomData = nomData.filter(n => String(n['ID Детайл'] || '').includes('#') && String(n['Тип'] || '').trim().toLowerCase().includes('резолвер'));
        nomenclatureDataForTransform = nomData;
        
        let validResolverIds = new Set(nomData.map(n => String(n['ID Детайл']).trim().toLowerCase()));
        
        transformSourceData = transformSourceData.filter(item => validResolverIds.has(String(item['ID Детайл']).trim().toLowerCase()));
        
        // Populate Source Dropdown
        let uniqueSourceIds = [...new Set(transformSourceData.map(item => item['ID Детайл']))].sort();
        let sourceSelect = document.getElementById('transSourceSelect');
        sourceSelect.innerHTML = '<option value="">-- Изберете Източник --</option>';
        uniqueSourceIds.forEach(id => {
            let opt = document.createElement('option'); opt.value = id; opt.innerText = id;
            sourceSelect.appendChild(opt);
        });
        
        // Fetch BOM once to be ready for fast checking
        bomDataForTransform = [];
        from = 0;
        while(true) {
            let { data, error } = await client.from('bom').select('*').order('id', { ascending: true }).range(from, from + step - 1);
            if (error) throw error;
            if (!data || data.length === 0) break;
            bomDataForTransform.push(...data);
            if (data.length < step) break;
            from += step;
        }
        
        bomDataForTransform = bomDataForTransform.filter(b => String(b['ID Родител'] || '').includes('#'));
        
        document.getElementById('transOpSelect').innerHTML = '<option value="">-- Изберете Операция --</option>';
        document.getElementById('transMaxQty').innerText = '0';
    } catch (e) {
        console.error("Грешка при зареждане:", e);
        if (typeof Swal !== 'undefined') {
            Swal.fire('Грешка', 'Грешка при зареждане на данните за трансформация: ' + (e.message || e), 'error');
        }
    } finally {
        if(btn) { btn.innerText = oldBtnText; btn.disabled = false; }
    }
}

function onTransformSourceChange() {
    currentSourceResolver = null;
    transformAvailableQty = 0;
    let sourceId = document.getElementById('transSourceSelect').value;
    let opSelect = document.getElementById('transOpSelect');
    opSelect.innerHTML = '<option value="">-- Изберете Операция --</option>';
    document.getElementById('transMaxQty').innerText = '0';
    document.getElementById('transTargetSelect').innerHTML = '<option value="">-- Изберете Цел --</option>';
    document.getElementById('transTargetSelect').disabled = true;
    
    if (!sourceId) return;
    
    let ops = transformSourceData.filter(item => item['ID Детайл'] === sourceId);
    ops.forEach(item => {
        let opt = document.createElement('option');
        opt.value = item['Операция'];
        let qtyStr = item['Количество'] !== undefined && item['Количество'] !== null ? item['Количество'] : 0;
        opt.innerText = `${item['Операция']} (Налични: ${qtyStr} бр.)`;
        opSelect.appendChild(opt);
    });
    
    if (ops.length === 1) {
        opSelect.value = ops[0]['Операция'];
        onTransformOpChange();
    }
}

function onTransformOpChange() {
    let sourceId = document.getElementById('transSourceSelect').value;
    let op = document.getElementById('transOpSelect').value;
    
    if (!sourceId || !op) {
        document.getElementById('transMaxQty').innerText = '0';
        return;
    }
    
    let item = transformSourceData.find(x => x['ID Детайл'] === sourceId && x['Операция'] === op);
    if (item) {
        transformAvailableQty = parseFloat(item['Количество'] || 0);
        document.getElementById('transMaxQty').innerText = transformAvailableQty;
        document.getElementById('transQtyInput').value = transformAvailableQty;
        currentSourceResolver = item;
        
        findCompatibleTargets(sourceId);
    }
}

function findCompatibleTargets(sourceId) {
    let targetSelect = document.getElementById('transTargetSelect');
    targetSelect.innerHTML = '<option value="">Определяне на съвместимост...</option>';
    
    // 1. Get Source BOM children
    let sourceChildren = bomDataForTransform.filter(b => String(b['ID Родител']).trim().toLowerCase() === String(sourceId).trim().toLowerCase());
    
    if (sourceChildren.length === 0) {
        targetSelect.innerHTML = '<option value="">⚠️ Този източник няма въведен BOM. Трансформацията е невъзможна.</option>';
        targetSelect.disabled = true;
        return;
    }
    
    // Sort and normalize source children string for exact matching
    let sourceFingerprint = sourceChildren.map(c => `${String(c['ID Компонент']).trim().toLowerCase()}|${parseFloat(c['Количество'])}`).sort().join('||');
    
    let compatibleTargets = [];
    
    // 2. Check all other # resolvers
    nomenclatureDataForTransform.forEach(nom => {
        let targetId = String(nom['ID Детайл']).trim();
        if (targetId.toLowerCase() === String(sourceId).trim().toLowerCase()) return; // Skip self
        
        let targetChildren = bomDataForTransform.filter(b => String(b['ID Родител']).trim().toLowerCase() === targetId.toLowerCase());
        
        // Must have exact same number of children
        if (targetChildren.length !== sourceChildren.length) return;
        
        let targetFingerprint = targetChildren.map(c => `${String(c['ID Компонент']).trim().toLowerCase()}|${parseFloat(c['Количество'])}`).sort().join('||');
        
        if (sourceFingerprint === targetFingerprint) {
            compatibleTargets.push(targetId);
        }
    });
    
    if (compatibleTargets.length === 0) {
        targetSelect.innerHTML = '<option value="">⚠️ Няма други резолвери с абсолютно същия BOM!</option>';
        targetSelect.disabled = true;
        return;
    }
    
    targetSelect.innerHTML = '<option value="">-- Изберете Цел --</option>';
    compatibleTargets.forEach(tId => {
        let opt = document.createElement('option');
        opt.value = tId;
        opt.innerText = tId;
        targetSelect.appendChild(opt);
    });
    
    targetSelect.disabled = false;
}

async function executeTransformation(btnEl) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return window.showViewerReadOnlyAlert();
    }

    let sourceId = document.getElementById('transSourceSelect').value;
    let op = document.getElementById('transOpSelect').value;
    let qty = parseFloat(document.getElementById('transQtyInput').value);
    let targetId = document.getElementById('transTargetSelect').value;
    
    if (!sourceId || !op || !targetId || isNaN(qty) || qty <= 0) {
        Swal.fire('Грешка', 'Моля, попълнете всички полета коректно!', 'error');
        return;
    }
    
    if (qty > transformAvailableQty) {
        Swal.fire('Грешка', `Количеството (${qty}) надвишава наличното (${transformAvailableQty})!`, 'error');
        return;
    }
    
    if (!confirm(`Потвърждавате ли трансформация на ${qty} бр.\nОт: ${sourceId}\nКъм: ${targetId}\nНа операция: ${op}?`)) return;
    
    // Loading state
    let btn = btnEl || document.querySelector('#transformModalBackdrop button.btn-primary');
    let oldBtnText = btn ? btn.innerText : '';
    if (btn) {
        btn.innerText = 'Обработка...';
        btn.disabled = true;
    }
    
    try {
        if (!currentSourceResolver || currentSourceResolver.id === undefined || currentSourceResolver.id === null) {
            throw new Error('Не е избран валиден изходен детайл за трансформация.');
        }
        const escapeLike = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');

        // Re-fetch source inventory row to prevent stale balance deduction
        const { data: freshSrc, error: freshSrcErr } = await client.from('inventory')
            .select('id, "Количество"')
            .eq('id', currentSourceResolver.id)
            .single();
        if (freshSrcErr) throw freshSrcErr;

        const origSourceQty = parseFloat(freshSrc['Количество'] || 0);
        if (origSourceQty < qty) {
            throw new Error(`Наличността на източника беше променена междувременно (Налични: ${origSourceQty} бр.)!`);
        }

        // 1. Deduct from Source with optimistic concurrency guard
        const newSourceQty = origSourceQty - qty;
        const { data: srcUpdRows, error: err1 } = await client.from('inventory')
            .update({ 'Количество': newSourceQty })
            .eq('id', currentSourceResolver.id)
            .eq('Количество', freshSrc['Количество'])
            .select();
        if (err1) throw err1;
        if (!srcUpdRows || srcUpdRows.length === 0) {
            throw new Error('Наличността на източника беше променена едновременно от друг потребител. Моля, опреснете и опитайте отново.');
        }

        let targetRollbackInfo = null;
        try {
            // 2. Add to Target (case-insensitive escaped lookup, preferring exact match)
            const cleanTarget = targetId.trim();
            const cleanOp = op.trim();
            const { data: targetExists, error: targetFetchErr } = await client.from('inventory')
                .select('*')
                .ilike('ID Детайл', escapeLike(cleanTarget))
                .ilike('Операция', escapeLike(cleanOp));
            if (targetFetchErr) throw targetFetchErr;

            if (targetExists && targetExists.length > 0) {
                const exactTarget = targetExists.find(r =>
                    String(r['ID Детайл'] || '').trim() === cleanTarget &&
                    String(r['Операция'] || '').trim() === cleanOp
                );
                if (!exactTarget && targetExists.length > 1) {
                    throw new Error(`Намерени са няколко двусмислени записа за "${cleanTarget}" / "${cleanOp}" в склада.`);
                }
                const targetRec = exactTarget || targetExists[0];
                const origTargetQty = parseFloat(targetRec['Количество'] || 0);
                const { error: err2 } = await client.from('inventory')
                    .update({ 'Количество': origTargetQty + qty })
                    .eq('id', targetRec.id);
                if (err2) throw err2;
                targetRollbackInfo = { type: 'update', id: targetRec.id, origQty: origTargetQty };
            } else {
                const insertPayload = {
                    'ID Детайл': cleanTarget,
                    'Операция': cleanOp,
                    'Количество': qty
                };
                const { data: insertedRows, error: err3 } = await client.from('inventory')
                    .insert([insertPayload])
                    .select('id');
                if (err3) throw err3;
                if (insertedRows && insertedRows[0] && insertedRows[0].id !== undefined) {
                    targetRollbackInfo = { type: 'insert', id: insertedRows[0].id };
                }
            }
        } catch (targetErr) {
            const { error: rbSrcErr } = await client.from('inventory')
                .update({ 'Количество': origSourceQty })
                .eq('id', currentSourceResolver.id);
            if (rbSrcErr) {
                throw new Error(`${targetErr.message} (Неуспешно възстановяване на източника: ${rbSrcErr.message})`);
            }
            throw targetErr;
        }

        // 3. Log to Otcheti for traceability. 
        // We MUST use 'СИСТЕМА (Корекция...' prefix to bypass the DB trigger which would otherwise deduct BOM again and double-add inventory!
        const adminActor = (typeof getAdminDisplayName === 'function') ? getAdminDisplayName() : 'Администратор';
        const transformOperator = `СИСТЕМА (Корекция - Трансформация) — ${adminActor}`;
        let insertedOtch1Id = null;
        try {
            const { data: ot1Rows, error: otErr1 } = await client.from('otcheti').insert([{
                'ID Детайл': targetId,
                'Операция': op,
                'Количество': qty,
                'Статус': 'Отчетено',
                'Оператор': transformOperator,
                'ID План': `TRANSFORM FROM ${sourceId}`,
                'Дата': new Date().toISOString()
            }]).select('id');
            if (otErr1) throw otErr1;
            if (ot1Rows && ot1Rows[0] && ot1Rows[0].id !== undefined) insertedOtch1Id = ot1Rows[0].id;

            // Log the negative from source just in case we need history
            const { error: otErr2 } = await client.from('otcheti').insert([{
                'ID Детайл': sourceId,
                'Операция': op,
                'Количество': -qty,
                'Статус': 'Отчетено',
                'Оператор': transformOperator,
                'ID План': `TRANSFORM TO ${targetId}`,
                'Дата': new Date().toISOString()
            }]);
            if (otErr2) throw otErr2;
        } catch (otLogErr) {
            // Rollback first otcheti row + target and source inventory on log failure
            if (insertedOtch1Id !== null) {
                await client.from('otcheti').delete().eq('id', insertedOtch1Id);
            }
            if (targetRollbackInfo) {
                if (targetRollbackInfo.type === 'update') {
                    await client.from('inventory').update({ 'Количество': targetRollbackInfo.origQty }).eq('id', targetRollbackInfo.id);
                } else if (targetRollbackInfo.type === 'insert') {
                    await client.from('inventory').delete().eq('id', targetRollbackInfo.id);
                }
            }
            await client.from('inventory').update({ 'Количество': origSourceQty }).eq('id', currentSourceResolver.id);
            throw otLogErr;
        }

        if (typeof insertAdminAuditLog === 'function') {
            await insertAdminAuditLog({
                table_name: 'inventory',
                action_type: 'MANUAL_ADJUSTMENT',
                old_data: { 'ID Детайл': sourceId, 'Операция': op, 'Количество': qty },
                new_data: { 'ID Детайл': targetId, 'Операция': op, 'Количество': qty, 'Бележка': `Трансформация: ${sourceId} ➔ ${targetId}` }
            });
        }
        
        Swal.fire('Успех!', 'Трансформацията е завършена.', 'success');
        document.getElementById('transformModalBackdrop').style.display = 'none';
        
        // Refresh table and invalidate cache immediately
        if (typeof window.invalidateAdminCache === 'function') {
            window.invalidateAdminCache('sklad_inventory');
            window.invalidateAdminCache('otcheti');
        }
        if (typeof loadCurrentTableData === 'function') {
            loadCurrentTableData(true);
        }
        
    } catch(err) {
        Swal.fire('Грешка при запис', err.message, 'error');
    } finally {
        if (btn) {
            btn.innerText = oldBtnText;
            btn.disabled = false;
        }
    }
}
