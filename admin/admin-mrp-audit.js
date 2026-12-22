// ==============================================================================
// admin-mrp-audit.js - MRP, Audit log, Material dossier, Terminal reload
// Extracted verbatim from admin/admin-core.js (Architecture Stage 6)
// ==============================================================================

window.openMrpModal = async function () {
    try {
        Swal.fire({ title: 'Анализ на нуждите...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        const [
            { data: plans, error: planErr },
            { data: bomList, error: bomErr },
            { data: skladList, error: skladErr },
            { data: nomList, error: nomErr },
            { data: pendingOrdersList, error: pendingErr }
        ] = await Promise.all([
            window.fetchAllAdminRows('plan', '*', q => q.eq('Статус', 'Активен')),
            window.fetchAllAdminRows('bom', '*'),
            window.fetchAllAdminRows('sklad', '*'),
            window.fetchAllAdminRows('Номенклатура', '"ID Детайл", "Вътрешно име", "ID Родител", "Разходна норма"'),
            window.fetchAllAdminRows('porachki_materiali', '"Материал", "Количество", "Статус"', q => q.eq('Статус', 'Поръчано'))
        ]);
        if (planErr) throw planErr;
        if (bomErr) throw bomErr;
        if (skladErr) throw skladErr;
        if (nomErr) throw nomErr;
        if (pendingErr) throw pendingErr;

        const pendingOrdersMap = {};
        (pendingOrdersList || []).forEach(po => {
            const matKey = String(po['Материал'] || '').trim().toLowerCase();
            const q = parseFloat(po['Количество']) || 0;
            if (matKey && q > 0) {
                pendingOrdersMap[matKey] = (pendingOrdersMap[matKey] || 0) + q;
            }
        });

        const nomInternalToId = {};
        const nomParentMap = {};
        (nomList || []).forEach(n => {
            const detId = String(n['ID Детайл'] || '').trim();
            const internal = String(n['Вътрешно име'] || '').trim().toLowerCase();
            if (internal && detId) nomInternalToId[internal] = detId;
            if (detId) nomInternalToId[detId.toLowerCase()] = detId;
            if (detId && n['ID Родител']) {
                nomParentMap[detId.toLowerCase()] = {
                    child: String(n['ID Родител']).trim().toLowerCase(),
                    qty: parseFloat(n['Разходна норма']) || 1
                };
            }
        });

        const bomMap = {};
        bomList.forEach(b => {
            let parent = b['ID Родител']?.trim()?.toLowerCase();
            if (!bomMap[parent]) bomMap[parent] = [];
            bomMap[parent].push({ child: b['ID Компонент']?.trim()?.toLowerCase(), qty: parseFloat(b['Количество']) || 1 });
        });

        const skladMap = {};
        skladList.forEach(s => {
            skladMap[s['ID Детайл']?.trim()?.toLowerCase()] = {
                name: s['ID Детайл'],
                stock: parseFloat(s['Остатък']) || 0,
                min: parseFloat(s['Минимално количество']) || 0
            };
        });

        let totalDemands = {};

        function explode(itemId, qty, visited = new Set()) {
            if (!itemId) return;
            let rawKey = itemId.trim().toLowerCase();
            let key = (nomInternalToId[rawKey] || itemId).trim().toLowerCase();
            if (visited.has(key)) {
                console.warn('Cyclic BOM detected in MRP for item:', key);
                return;
            }
            if (bomMap[key] && bomMap[key].length > 0) {
                const nextVisited = new Set(visited);
                nextVisited.add(key);
                bomMap[key].forEach(childNode => {
                    explode(childNode.child, qty * childNode.qty, nextVisited);
                });
            } else if (nomParentMap[key] && !skladMap[key]) {
                const nextVisited = new Set(visited);
                nextVisited.add(key);
                explode(nomParentMap[key].child, qty * nomParentMap[key].qty, nextVisited);
            } else {
                if (!totalDemands[key]) totalDemands[key] = 0;
                totalDemands[key] += qty;
            }
        }

        plans.forEach(p => {
            let planItem = p['ID Детайл'] || p['Вътрешно име'];
            let planQty = parseFloat(p['Целево количество']) || 0;
            explode(planItem, planQty);
        });

        let deficits = [];
        for (let itemKey in totalDemands) {
            let demand = totalDemands[itemKey];
            let sk = skladMap[itemKey];

            if (sk) {
                let stock = sk.stock;
                let ordered = pendingOrdersMap[itemKey] || 0;
                let min = sk.min;
                let free = stock + ordered - demand;

                if (free < min) {
                    deficits.push({
                        item: sk.name,
                        stock: stock,
                        ordered: ordered,
                        demand: demand,
                        free: free,
                        min: min,
                        missing: min - free
                    });
                }
            }
        }

        let html = '';
        if (deficits.length === 0) {
            html = `<div style="text-align:center; padding: 40px; font-size:1.2em; color:#059669; font-weight:bold;">✅ Няма критични липси! Всички материали са над минимума (вкл. чакащите поръчки).</div>`;
        } else {
            deficits.sort((a, b) => b.missing - a.missing);
            window.__mrpDeficits = deficits;
            html = `<table class="minimal-table" style="width:100%; text-align:left; border-collapse:collapse;">
                <thead><tr style="background:#f1f5f9; border-bottom:2px solid #cbd5e1;">
                    <th style="padding:10px;">Материал</th>
                    <th style="padding:10px; text-align:center;">Наличност</th>
                    <th style="padding:10px; text-align:center;">Поръчани</th>
                    <th style="padding:10px; text-align:center;">Нужно за Планове</th>
                    <th style="padding:10px; text-align:center;" title="Наличност + Поръчани - Нужно за Планове">Свободно</th>
                    <th style="padding:10px; text-align:center;">Минимум</th>
                    <th style="padding:10px; text-align:center;">Действие</th>
                </tr></thead>
                <tbody>`;
            deficits.forEach((d, idx) => {
                html += `<tr style="border-bottom:1px solid #e2e8f0;">
                    <td style="padding:10px; font-weight:bold; color:#0f172a;">${escapeHtml(d.item)}</td>
                    <td style="padding:10px; text-align:center;">${d.stock}</td>
                    <td style="padding:10px; text-align:center; color:#0284c7; font-weight:bold;">${d.ordered > 0 ? '+' + d.ordered : '0'}</td>
                    <td style="padding:10px; text-align:center; color:#d97706;">${d.demand}</td>
                    <td style="padding:10px; text-align:center; color:#ef4444; font-weight:bold;">${d.free}</td>
                    <td style="padding:10px; text-align:center;">${d.min}</td>
                    <td style="padding:10px; text-align:center;">
                        <button type="button" class="btn-primary" onclick="window.createOrderForDeficitByIndex(${idx})" style="background:#3b82f6; padding: 4px 10px; font-size: 0.85em; cursor:pointer;">➕ Поръчай</button>
                    </td>
                </tr>`;
            });
            html += `</tbody></table>`;
        }

        Swal.close();
        document.getElementById('mrpContent').innerHTML = html;
        document.getElementById('mrpModalBackdrop').style.display = 'flex';

    } catch (err) {
        Swal.fire('Грешка при анализа', err.message, 'error');
    }
};

window.createOrderForDeficitByIndex = function (index) {
    const d = window.__mrpDeficits && window.__mrpDeficits[index];
    if (!d) return;
    window.createOrderForDeficit(d.item, d.missing);
};

window.createOrderForDeficit = function (item, recommendedQty) {
    const mrpModal = document.getElementById('mrpModalBackdrop');
    if (mrpModal) mrpModal.style.display = 'none';

    if (typeof openCreateMaterialOrderModal === 'function') {
        openCreateMaterialOrderModal(item, recommendedQty);
    } else {
        if (typeof switchTab === 'function' && currentTab !== 'porachki') {
            switchTab('porachki');
        }
        if (typeof openAddModal === 'function') {
            openAddModal();
        }

        const fillInputs = () => {
            const itemInput = document.getElementById('inp_Материал');
            const qtyInput = document.getElementById('inp_Количество');
            if (itemInput) itemInput.value = item || '';
            if (qtyInput) qtyInput.value = (recommendedQty !== undefined && recommendedQty !== null) ? recommendedQty : '';
        };

        fillInputs();
        setTimeout(fillInputs, 50);
        setTimeout(fillInputs, 200);
    }
};

function openAuditModal() {
    if (typeof window.applyFinanceVisibilityGuards === 'function') {
        window.applyFinanceVisibilityGuards();
    }
    document.getElementById('auditModalBackdrop').style.display = 'flex';
    fetchAuditLogs();
}

function resolveAuditActor(log) {
    if (!log) return 'Система';
    const newData = log.new_data || {};
    const oldData = log.old_data || {};
    const directName = (log.changed_by || '').trim();
    if (directName) {
        const lower = directName.toLowerCase();
        if (window.adminNamesByEmail && window.adminNamesByEmail[lower]) {
            return window.adminNamesByEmail[lower];
        }
        return directName;
    }
    const directEmail = (log.changed_by_email || '').toLowerCase().trim();
    if (directEmail) {
        if (window.adminNamesByEmail && window.adminNamesByEmail[directEmail]) {
            return window.adminNamesByEmail[directEmail];
        }
        return log.changed_by_email;
    }
    const embedded = newData['Извършил'] || newData['Проверил'] || newData['Приел'] || newData['user'] || newData['changed_by'] || oldData['Извършил'];
    if (embedded && String(embedded).trim()) {
        const empStr = String(embedded).trim();
        const lower = empStr.toLowerCase();
        if (window.adminNamesByEmail && window.adminNamesByEmail[lower]) {
            return window.adminNamesByEmail[lower];
        }
        return empStr;
    }
    return 'Система / Терминал';
}

function formatAuditActorBadge(actorName) {
    const safeName = String(actorName || 'Система / Терминал')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const isSystem = safeName === 'Система / Терминал' || safeName === 'Система';
    if (isSystem) {
        return `<span style="display:inline-block; background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; padding:2px 8px; border-radius:999px; font-size:0.82em; font-weight:700;">🤖 ${safeName}</span>`;
    }
    return `<span style="display:inline-block; background:#eef2ff; color:#3730a3; border:1px solid #c7d2fe; padding:2px 8px; border-radius:999px; font-size:0.82em; font-weight:800;">👤 ${safeName}</span>`;
}

function formatAuditLogDetails(log) {
    let oldData = log.old_data || {};
    let newData = log.new_data || {};
    let tName = log.table_name || '';
    let action = log.action_type || '';
    const ignoredMetaKeys = new Set(['Извършил', 'changed_by', 'changed_by_email']);

    // 1. Склад
    if (['inventory', 'inventory_gp', 'inventory_wip'].includes(tName)) {
        let det = escapeHtml(newData['ID Детайл'] || oldData['ID Детайл'] || 'Детайл');
        let op = escapeHtml(newData['Операция'] || oldData['Операция'] || '');
        let opBadge = op ? `<span style="background:#e0f2fe; color:#0369a1; padding:2px 7px; border-radius:4px; font-size:0.85em; font-weight:700; margin-left:6px;">${op}</span>` : '';
        let oldQty = parseFloat(oldData['Количество'] !== undefined && oldData['Количество'] !== null ? oldData['Количество'] : (oldData['Общо'] || 0));
        let newQty = parseFloat(newData['Количество'] !== undefined && newData['Количество'] !== null ? newData['Количество'] : (newData['Общо'] || 0));
        if (action === 'INSERT') oldQty = 0;
        let diff = newQty - oldQty;

        if (action === 'INSERT') {
            return `🏭 <b>Добавен в склад:</b> <b>${det}</b>${opBadge} ➔ Заприходени: <b style="color:#16a34a;">+${newQty} бр.</b>`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Премахнат от склад:</b> <b>${det}</b>${opBadge} (последно салдо: ${oldQty} бр.)`;
        }
        let diffColor = diff > 0 ? '#16a34a' : (diff < 0 ? '#dc2626' : '#64748b');
        let diffSign = diff > 0 ? '+' : '';
        return `🏭 <b>Корекция в склад:</b> <b>${det}</b>${opBadge} | <span style="text-decoration:line-through; color:#94a3b8;">${oldQty} бр.</span> ➔ <b style="font-size:1.05em; color:#0f172a;">${newQty} бр.</b> (<b style="color:${diffColor};">${diffSign}${diff} бр.</b>)`;
    }

    // 2. Маршрутни карти
    if (tName === 'marshruti') {
        let code = escapeHtml(newData['Код на детайла'] || oldData['Код на детайла'] || 'Детайл');
        let opNum = escapeHtml(newData['№ Операция'] || oldData['№ Операция'] || '');
        let opName = escapeHtml(newData['Име на операция'] || oldData['Име на операция'] || '');
        let header = `🔄 <b>Маршрут за:</b> <b>${code}</b> ${opNum ? `(Оп. ${opNum}: ${opName})` : ''}`;
        if (action === 'INSERT') {
            return `${header} ➔ Създадена нова операция на машина: <b>${escapeHtml(newData['Машина'] || 'Без машина')}</b>`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Изтрита операция от маршрут:</b> <b>${code}</b> (Оп. ${opNum})`;
        }
        let changes = [];
        for (let k in newData) {
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov) || 'няма'}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv) || 'няма'}</span>`);
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.length > 0 ? changes.join(' | ') : '<span style="color:#94a3b8;">Няма съществена промяна</span>'}</div>`;
    }

    // 3. План
    if (tName === 'plan') {
        let name = escapeHtml(newData['Вътрешно име'] || oldData['Вътрешно име'] || newData['ID Детайл'] || oldData['ID Детайл'] || 'Детайл');
        let month = escapeHtml(newData['Месец'] || oldData['Месец'] || '');
        let year = escapeHtml(newData['Година'] || oldData['Година'] || '');
        let header = `📅 <b>План (${month} ${year}):</b> <b>${name}</b>`;
        if (action === 'INSERT') {
            return `${header} ➔ Заложен за производство: <b style="color:#16a34a;">${escapeHtml(newData['Целево количество'] || 0)} бр.</b> (Статус: ${escapeHtml(newData['Статус'] || 'Активен')})`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Премахнат от плана:</b> <b>${name}</b> (${month} ${year})`;
        }
        let changes = [];
        for (let k in newData) {
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov)}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv)}</span>`);
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.join(' | ')}</div>`;
    }

    // 4. Склад Материали
    if (tName === 'sklad') {
        let mat = escapeHtml(newData['ID Детайл'] || oldData['ID Детайл'] || 'Материал');
        let header = `📦 <b>Материал:</b> <b>${mat}</b>`;
        if (action === 'INSERT') return `${header} ➔ Добавен нов материал с наличност: <b>${escapeHtml(newData['Начална наличност'] || 0)}</b>`;
        if (action === 'DELETE') return `🗑️ <b>Изтрит материал:</b> <b>${mat}</b>`;
        let changes = [];
        for (let k in newData) {
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov)}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv)}</span>`);
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.join(' | ')}</div>`;
    }

    // 5. Персонал (маскираме паролата и финансовите полета, ако не са отключени)
    if (tName === 'salary_monthly_logs' || tName === 'salary_bonus_rules') {
        if (!window.isFinanceUnlocked()) {
            return `<span style="color:#64748b; font-weight:700;">🔒 Финансова информация (скрита)</span>`;
        }
    }
    if (tName === 'personal') {
        let workerTitle = escapeHtml(newData['Име'] || oldData['Име'] || newData['Имейл'] || oldData['Имейл'] || 'Служител');
        let workerEmail = escapeHtml(newData['Имейл'] || oldData['Имейл'] || '');
        let header = `👤 <b>Служител:</b> <b>${workerTitle}</b>${workerEmail && workerEmail !== workerTitle ? ` <span style="color:#64748b; font-size:0.88em;">(${workerEmail})</span>` : ''}`;
        if (action === 'INSERT') {
            return `${header} ➔ Добавен в персонал (Статус: <b>${escapeHtml(newData['Статус'] || 'Активен')}</b>)`;
        }
        if (action === 'DELETE') {
            return `🗑️ <b>Изтрит служител:</b> <b>${workerTitle}</b>`;
        }
        let changes = [];
        for (let k in newData) {
            if (ignoredMetaKeys.has(k)) continue;
            let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
            let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
            if (ov !== nv) {
                if (k === 'password') {
                    changes.push(nv ? `<b>Парола / ПИН:</b> <span style="color:#4338ca; font-weight:bold;">•••• (зададена / променена)</span>` : `<b>Парола / ПИН:</b> <span style="color:#dc2626; font-weight:bold;">премахната</span>`);
                } else if ((k === 'Ниво' || k === 'Базов бонус' || k === 'Основна заплата') && !window.isFinanceUnlocked()) {
                    changes.push(`<b>${escapeHtml(k)}:</b> <span style="color:#64748b; font-weight:bold;">🔒 Скрито</span>`);
                } else {
                    changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov) || 'няма'}</span> ➔ <span style="color:#16a34a; font-weight:bold;">${escapeHtml(nv) || 'няма'}</span>`);
                }
            }
        }
        return `${header}<br><div style="margin-top:4px; font-size:0.9em; color:#334155;">${changes.length > 0 ? changes.join(' | ') : '<span style="color:#94a3b8;">Няма съществена промяна</span>'}</div>`;
    }

    // 6. Общ случай
    let idStr = escapeHtml(newData['ID Детайл'] || newData['Вътрешно име'] || newData['Име'] || newData['Материал'] || newData['item'] || newData['id'] || '');
    let header = idStr ? `<div style="font-weight:bold; color:#1e293b; margin-bottom:3px;">🔑 Запис: <b>${idStr}</b></div>` : '';
    if (action === 'INSERT' || action === 'DELIVERY_RECEIVE' || action === 'DELIVERY_RECEIPT' || action === 'MONTHLY_MATERIAL_ORDER_20TH' || action === 'MONTHLY_MATERIAL_BATCH_ORDER_20TH') {
        let fields = [];
        for (let k in newData) {
            if (k !== 'id' && k !== 'created_at' && !ignoredMetaKeys.has(k) && newData[k] !== null && String(newData[k]).trim() !== '') {
                fields.push(`<b>${escapeHtml(k)}:</b> ${escapeHtml(newData[k])}`);
            }
        }
        return `${header}<div style="color:#166534; font-size:0.9em;">${fields.join(', ')}</div>`;
    }
    if (action === 'DELETE') {
        return `${header}<div style="color:#dc2626; font-size:0.9em;">Записът е изтрит.</div>`;
    }
    let changes = [];
    for (let k in newData) {
        if (ignoredMetaKeys.has(k)) continue;
        let ov = String(oldData[k] === null || oldData[k] === undefined ? '' : oldData[k]).trim();
        let nv = String(newData[k] === null || newData[k] === undefined ? '' : newData[k]).trim();
        if (ov !== nv) {
            changes.push(`<b>${escapeHtml(k)}:</b> <span style="text-decoration:line-through; color:#ef4444;">${escapeHtml(ov) || 'няма'}</span> ➔ <span style="color:#16a34a;">${escapeHtml(nv) || 'няма'}</span>`);
        }
    }
    return `${header}<div style="font-size:0.9em; color:#334155;">${changes.length > 0 ? changes.join(' | ') : '<span style="color:#94a3b8;">Няма съществена промяна в полетата</span>'}</div>`;
}

async function fetchAuditLogs() {
    let container = document.getElementById('auditContent');
    container.innerHTML = '<div style="text-align:center; padding:20px; color:#64748b;">Зареждане на историята... ⏳</div>';

    let tableFilter = document.getElementById('auditTableFilter').value;
    let searchInput = document.getElementById('auditSearchFilter');
    let searchTerm = searchInput ? searchInput.value.trim().toLowerCase() : '';

    try {
        if (searchTerm) {
            let isTraceabilityMode = (tableFilter === 'all' || tableFilter === 'inventory');

            let auditQ = client.from('audit_logs').select('*').order('changed_at', { ascending: false }).limit(500);
            if (tableFilter !== 'all') {
                if (tableFilter === 'inventory') {
                    auditQ = auditQ.in('table_name', ['inventory', 'inventory_gp', 'inventory_wip']);
                } else {
                    auditQ = auditQ.eq('table_name', tableFilter);
                }
            }

            let [auditRes, otchetiRes, recentOtchetiRes] = await Promise.all([
                auditQ,
                isTraceabilityMode ? client.from('otcheti').select('*').ilike('ID Детайл', `%${String(searchTerm).replace(/[\\%_]/g, '\\$&')}%`).order('Дата', { ascending: false }).limit(300) : Promise.resolve({ data: [], error: null }),
                isTraceabilityMode ? client.from('otcheti').select('"ID Детайл", Дата').order('Дата', { ascending: false }).limit(1000) : Promise.resolve({ data: [], error: null })
            ]);

            if (auditRes.error) throw auditRes.error;
            if (otchetiRes.error) throw otchetiRes.error;
            if (recentOtchetiRes.error) throw recentOtchetiRes.error;

            let filteredAudit = (auditRes.data || []).filter(log => {
                if (!window.isFinanceUnlocked() && (log.table_name === 'salary_monthly_logs' || log.table_name === 'salary_bonus_rules')) {
                    return false;
                }
                const sanitizeObj = (obj) => {
                    if (!obj || typeof obj !== 'object') return {};
                    const copy = { ...obj };
                    delete copy.password;
                    if (!window.isFinanceUnlocked() && log.table_name === 'personal') {
                        delete copy['Ниво'];
                        delete copy['Базов бонус'];
                        delete copy['Основна заплата'];
                    }
                    return copy;
                };
                let str = JSON.stringify(sanitizeObj(log.new_data)) + JSON.stringify(sanitizeObj(log.old_data));
                return str.toLowerCase().includes(searchTerm);
            });

            let combined = [];
            (otchetiRes.data || []).forEach(o => {
                combined.push({ type: 'otchet', time: new Date(normalizeUtcIsoString(o['Дата'])), data: o });
            });
            filteredAudit.forEach(a => {
                combined.push({ type: 'audit', time: new Date(normalizeUtcIsoString(a.changed_at)), data: a });
            });

            combined.sort((a, b) => b.time - a.time);

            if (combined.length === 0) {
                container.innerHTML = '<div style="text-align:center; padding:20px; color:#64748b;">Няма намерена история за "' + escapeHtml(searchTerm) + '".</div>';
                return;
            }

            let html = '<table style="width:100%; border-collapse:collapse; background:white; font-size:0.9em; box-shadow:0 1px 3px rgba(0,0,0,0.1);">';
            html += '<thead style="background:#f8fafc; color:#0f172a;"><tr><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:150px;">Време</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:165px;">Потребител</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:120px;">Събитие</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left;">Детайли (Проследимост)</th></tr></thead><tbody>';

            combined.forEach(item => {
                let dateStr = item.time.toLocaleString('bg-BG');

                if (item.type === 'otchet') {
                    let o = item.data;
                    let actorBadge = formatAuditActorBadge(o['Оператор'] || 'Оператор');
                    html += `<tr>
                        <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                        <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                        <td style="padding:10px; border:1px solid #e2e8f0;"><span style="background:#dbeafe; color:#1e40af; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ОТЧЕТЕНО</span></td>
                        <td style="padding:10px; border:1px solid #e2e8f0;">
                            Отчетен <b>${escapeHtml(o['ID Детайл'])}</b> от <b>${escapeHtml(o['Оператор'])}</b> (Оп: ${escapeHtml(o['Операция'])}) ➡️ <span style="color:#16a34a; font-weight:bold;">+${escapeHtml(o['Количество'])} бр.</span>
                        </td>
                    </tr>`;
                } else {
                    let log = item.data;
                    let oldData = log.old_data || {};
                    let newData = log.new_data || {};
                    let actorBadge = formatAuditActorBadge(resolveAuditActor(log));

                    if (['inventory', 'inventory_gp', 'inventory_wip'].includes(log.table_name)) {
                        let actionBadge = '<span style="background:#fef3c7; color:#d97706; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">СКЛАД</span>';
                        if (log.action_type === 'INSERT') actionBadge = '<span style="background:#dcfce7; color:#166534; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">НОВ В СКЛАД</span>';

                        let detailsHtml = '';
                        let oldQty = parseFloat(oldData['Количество'] || oldData['Общо']) || 0;
                        let newQty = parseFloat(newData['Количество'] || newData['Общо']) || 0;
                        let detailId = escapeHtml(newData['ID Детайл'] || oldData['ID Детайл'] || 'Неизвестен детайл');
                        let opName = escapeHtml(newData['Операция'] || oldData['Операция'] || '');
                        let opHtml = opName ? ` <span style="font-size:0.9em; color:#64748b;">(Оп: ${opName})</span>` : '';

                        if (log.action_type === 'INSERT') oldQty = 0;
                        let diff = newQty - oldQty;
                        let diffStr = diff > 0 ? `<span style="color:#16a34a; font-weight:bold;">(+${diff})</span>` : (diff < 0 ? `<span style="color:#ef4444; font-weight:bold;">(${diff})</span>` : '');

                        detailsHtml = `Склад: <b>${detailId}</b>${opHtml} | <span style="text-decoration:line-through; color:#94a3b8;">${oldQty} бр.</span> ➡️ <b>${newQty} бр.</b> ${diffStr}`;

                        if (diff < 0 && recentOtchetiRes && recentOtchetiRes.data) {
                            let parentMatch = recentOtchetiRes.data.find(ro => ro['Дата'] && Math.abs(new Date(normalizeUtcIsoString(ro['Дата'])) - item.time) < 3000);
                            if (parentMatch) {
                                detailsHtml += `<br><span style="color:#d97706; font-size:0.9em;">🔗 Вероятно вложено в отчет: <b>${escapeHtml(parentMatch['ID Детайл'])}</b></span>`;
                            }
                        }

                        html += `<tr>
                            <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${actionBadge}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${detailsHtml}</td>
                        </tr>`;
                    } else {
                        // Generic rendering for other tables in search results
                        let actionBadge = '';
                        if (log.action_type === 'DELETE') actionBadge = '<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ИЗТРИВАНЕ</span>';
                        else if (log.action_type === 'INSERT') actionBadge = '<span style="background:#dcfce7; color:#166534; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ДОБАВЯНЕ</span>';
                        else actionBadge = '<span style="background:#fef3c7; color:#d97706; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">РЕДАКЦИЯ</span>';

                        let detailsHtml = formatAuditLogDetails(log);

                        html += `<tr>
                            <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                            <td style="padding:10px; border:1px solid #e2e8f0; text-align:center;">${actionBadge}<br><span style="font-size:0.85em; color:#64748b;">${escapeHtml(log.table_name)}</span></td>
                            <td style="padding:10px; border:1px solid #e2e8f0;">${detailsHtml}</td>
                        </tr>`;
                    }
                }
            });

            html += '</tbody></table>';
            container.innerHTML = html;
            return;
        }

        // --- Стандартно поведение (без търсене) ---
        let query = client.from('audit_logs').select('*').order('changed_at', { ascending: false }).limit(200);

        if (tableFilter !== 'all') {
            if (tableFilter === 'inventory') {
                query = query.in('table_name', ['inventory', 'inventory_gp', 'inventory_wip']);
            } else {
                query = query.eq('table_name', tableFilter);
            }
        }

        const { data, error } = await query;
        if (error) throw error;

        const visibleData = (data || []).filter(log =>
            window.isFinanceUnlocked() || (log.table_name !== 'salary_monthly_logs' && log.table_name !== 'salary_bonus_rules')
        );

        if (visibleData.length === 0) {
            container.innerHTML = '<div style="text-align:center; padding:20px; color:#64748b;">Няма записани промени за тази таблица.</div>';
            return;
        }

        let html = '<table style="width:100%; border-collapse:collapse; background:white; font-size:0.9em; box-shadow:0 1px 3px rgba(0,0,0,0.1);">';
        html += '<thead style="background:#e2e8f0; color:#475569;"><tr><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:150px;">Време</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:170px;">Потребител</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left; width:120px;">Таблица</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:center; width:90px;">Действие</th><th style="padding:10px; border:1px solid #cbd5e1; text-align:left;">Детайли</th></tr></thead><tbody>';

        visibleData.forEach(log => {
            let dateStr = new Date(normalizeUtcIsoString(log.changed_at)).toLocaleString('bg-BG');
            let actorBadge = formatAuditActorBadge(resolveAuditActor(log));
            let actionBadge = '';
            if (log.action_type === 'DELETE') actionBadge = '<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ИЗТРИВАНЕ</span>';
            else if (log.action_type === 'INSERT') actionBadge = '<span style="background:#dcfce7; color:#166534; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">ДОБАВЯНЕ</span>';
            else actionBadge = '<span style="background:#fef3c7; color:#d97706; padding:3px 8px; border-radius:12px; font-weight:bold; font-size:0.8em;">РЕДАКЦИЯ</span>';

            let detailsHtml = formatAuditLogDetails(log);

            html += `<tr>
                <td style="padding:10px; border:1px solid #e2e8f0; color:#475569;">${dateStr}</td>
                <td style="padding:10px; border:1px solid #e2e8f0;">${actorBadge}</td>
                <td style="padding:10px; border:1px solid #e2e8f0; font-weight:bold; color:#1e293b;">${escapeHtml(log.table_name)}</td>
                <td style="padding:10px; border:1px solid #e2e8f0; text-align:center;">${actionBadge}</td>
                <td style="padding:10px; border:1px solid #e2e8f0; font-family:monospace; word-break:break-word;">${detailsHtml}</td>
            </tr>`;
        });

        html += '</tbody></table>';
        container.innerHTML = html;

    } catch (err) {
        container.innerHTML = '<div style="text-align:center; padding:20px; color:#ef4444;">Грешка: ' + escapeHtml(err.message) + '</div>';
    }
}

window.forceReloadTerminals = async function () {
    if (window.isViewerMode()) return window.showViewerReadOnlyAlert();
    Swal.fire({
        title: 'Сигурни ли сте?',
        text: 'Това ще презареди екраните на всички терминали в цеха.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        confirmButtonText: 'Да, синхронизирай!',
        cancelButtonText: 'Отказ'
    }).then(async (result) => {
        if (result.isConfirmed) {
            Swal.fire({ title: 'Изпращане...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            try {
                const { error } = await client.from('system_commands').upsert({ id: 1, command_name: 'reload_terminals', last_triggered_at: new Date().toISOString() });
                if (error) throw error;
                Swal.fire('Готово!', 'Сигналът е изпратен. Всички терминали ще се презаредят след малко.', 'success');
            } catch (err) {
                Swal.fire('Грешка', err.message, 'error');
            }
        }
    });
};

window.buildPartBufferSectionHtml = function (bufRows, routeRows, invRows) {
    const activeBufs = (bufRows || []).filter(b => (parseFloat(b['Буфер']) || 0) > 0);
    if (activeBufs.length === 0) {
        return `<div style="font-size:0.8em; color:#64748b; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:6px; padding:6px 10px; margin-bottom:12px;">🛡️ Заложен буфер по операции: <b>няма активен буфер (0 бр.)</b></div>`;
    }
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const opOrderMap = {};
    (routeRows || []).forEach(r => {
        const opL = String(r['Име на операция'] || '').trim().toLowerCase();
        const num = parseInt(r['№ Операция'], 10);
        if (opL && !isNaN(num) && !(opL in opOrderMap)) opOrderMap[opL] = num;
    });
    const invByOp = {};
    (invRows || []).forEach(r => {
        const opL = String(r['Операция'] || 'готов продукт').trim().toLowerCase();
        invByOp[opL] = (invByOp[opL] || 0) + (parseFloat(r['Количество']) || 0);
    });
    const sorted = activeBufs.slice().sort((a, b) => {
        const aL = String(a['Операция'] || '').trim().toLowerCase();
        const bL = String(b['Операция'] || '').trim().toLowerCase();
        const oa = (aL in opOrderMap) ? opOrderMap[aL] : 99999;
        const ob = (bL in opOrderMap) ? opOrderMap[bL] : 99999;
        if (oa !== ob) return oa - ob;
        return aL.localeCompare(bL, 'bg');
    });
    return `
        <div style="margin-bottom:12px; border:1px solid #86efac; border-radius:8px; overflow:hidden; background:#f0fdf4;">
            <div style="background:#dcfce7; padding:6px 10px; font-weight:800; font-size:0.82em; color:#166534; border-bottom:1px solid #bbf7d0;">
                🛡️ Заложен буфер по операции (${sorted.length})
            </div>
            <div style="padding:6px 10px; display:flex; flex-direction:column; gap:5px;">
                ${sorted.map(b => {
                    const opRaw = String(b['Операция'] || 'готов продукт').trim();
                    const opL = opRaw.toLowerCase();
                    const opNum = opOrderMap[opL];
                    const bufQty = parseFloat(b['Буфер']) || 0;
                    const scrapPct = parseFloat(b['% Брак']) || 0;
                    const stockQty = invByOp[opL] || 0;
                    const statusHtml = stockQty >= bufQty
                        ? `<span style="color:#15803d; font-weight:700;">🟢 Налични: ${stockQty.toLocaleString('bg-BG')} бр. (покрит)</span>`
                        : `<span style="color:#c2410c; font-weight:700;">⚠️ Налични: ${stockQty.toLocaleString('bg-BG')} бр. (недостиг ${(bufQty - stockQty).toLocaleString('bg-BG')} бр.)</span>`;
                    return `
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:0.82em; background:#ffffff; border:1px solid #bbf7d0; border-radius:6px; padding:5px 8px;">
                            <div>
                                ${opNum ? `<span style="color:#4338ca; font-weight:800; margin-right:4px;">Оп. ${opNum}:</span>` : ''}
                                <span style="font-weight:800; color:#1e293b;">${esc(opRaw)}</span>
                                ${scrapPct > 0 ? `<span style="margin-left:6px; font-size:0.9em; color:#b45309; font-weight:700;">(+${scrapPct}% брак)</span>` : ''}
                            </div>
                            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                                <span style="background:#16a34a; color:#ffffff; padding:2px 8px; border-radius:999px; font-weight:800;">Буфер: ${bufQty.toLocaleString('bg-BG')} бр.</span>
                                ${statusHtml}
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        </div>
    `;
};

window.openMaterialDossier = async function (materialCode) {
    if (!materialCode) return;
    const cleanCode = String(materialCode).trim();
    const encodedClean = encodeURIComponent(cleanCode).replace(/'/g, '%27');

    Swal.fire({
        title: 'Зареждане на картон...',
        html: `Справка за <b>${escapeHtml(cleanCode)}</b>`,
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const escDosIlike = (v) => String(v || '').trim().replace(/[\\%_]/g, '\\$&');
        const safeDosCode = escDosIlike(cleanCode);
        const [skRes, invRes, bufRes, routeRes, porRes, bomRes, nomParentRes, nomDetailRes] = await Promise.all([
            client.from('sklad').select('*').ilike('ID Детайл', safeDosCode),
            client.from('inventory').select('*').ilike('ID Детайл', safeDosCode),
            client.from('sklad_bufferi').select('*').ilike('ID Детайл', safeDosCode),
            client.from('marshruti').select('*').ilike('Код на детайла', safeDosCode),
            client.from('porachki_materiali').select('*').ilike('Материал', safeDosCode).order('Дата на поръчка', { ascending: false }),
            client.from('bom').select('*').ilike('ID Компонент', safeDosCode),
            client.from('Номенклатура').select('*').ilike('ID Родител', safeDosCode),
            client.from('Номенклатура').select('*').ilike('ID Детайл', safeDosCode)
        ]);

        const skItem = (skRes.data && skRes.data.length > 0) ? skRes.data[0] : null;
        const invRows = invRes.data || [];
        const bufRows = bufRes.data || [];
        const routeRows = (routeRes.data || []).slice().sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
        const porList = porRes.data || [];
        const bomParents = bomRes.data || [];
        const nomItems = [...(nomParentRes.data || []), ...(nomDetailRes.data || [])];

        const whereUsed = [];
        const seenWhereUsed = new Set();
        bomParents.forEach(b => {
            const p = String(b['ID Родител'] || '').trim();
            if (p && !seenWhereUsed.has(p.toUpperCase())) {
                seenWhereUsed.add(p.toUpperCase());
                whereUsed.push({
                    code: p,
                    norm: parseFloat(b['Количество']) || 1,
                    opNum: b['Влага се на Оп. №'] ? parseInt(b['Влага се на Оп. №'], 10) : null,
                    unit: 'бр.',
                    source: 'BOM'
                });
            }
        });
        nomItems.forEach(n => {
            const r = String(n['ID Родител'] || '').trim();
            if (r.toLowerCase() === cleanCode.toLowerCase()) {
                const p = String(n['ID Детайл'] || '').trim();
                if (p && !seenWhereUsed.has(p.toUpperCase())) {
                    seenWhereUsed.add(p.toUpperCase());
                    whereUsed.push({
                        code: p,
                        norm: parseFloat(n['Разходна норма']) || 1,
                        opNum: null,
                        unit: n['Единици'] || 'бр.',
                        source: 'Номенклатура'
                    });
                }
            }
        });

        const isManufacturedPart = !skItem && (invRows.length > 0 || routeRows.length > 0 || bufRows.length > 0);

        let kpiHtml = '';
        let historySectionHtml = '';
        let modalTitle = `📜 Картон на материала: ${escapeHtml(cleanCode)}`;

        if (isManufacturedPart) {
            modalTitle = `📜 Картон на детайл / полуфабрикат: ${escapeHtml(cleanCode)}`;
            const parentCodes = whereUsed.map(w => w.code);
            const fetchSafeByList = async (table, col, list, orderCol = null) => {
                if (!list || list.length === 0) return { data: [] };
                const specialRe = /["'(),#\\]/;
                const safeVals = list.filter(v => !specialRe.test(String(v)));
                const specialVals = list.filter(v => specialRe.test(String(v)));
                const orderBy = orderCol ? { column: orderCol, ascending: false } : null;
                const reqs = [];
                for (let i = 0; i < safeVals.length; i += 100) {
                    const chunk = safeVals.slice(i, i + 100);
                    reqs.push(window.fetchAllAdminRows(table, '*', q => q.in(col, chunk), orderBy));
                }
                specialVals.forEach(sv => {
                    reqs.push(window.fetchAllAdminRows(table, '*', q => q.eq(col, sv), orderBy));
                });
                const resArr = await Promise.all(reqs);
                for (const r of resArr) {
                    if (r && r.error) throw r.error;
                }
                return { data: resArr.flatMap(r => (r && r.data) ? r.data : []) };
            };
            const safeCleanCodeLike = typeof safeDosCode !== 'undefined' ? safeDosCode : String(cleanCode || '').replace(/[\\%_]/g, '\\$&');
            const [selfOtchRes, parentOtchRes, parentRoutesRes] = await Promise.all([
                window.fetchAllAdminRows('otcheti', '*', q => q.ilike('ID Детайл', safeCleanCodeLike), { column: 'Дата', ascending: false }),
                fetchSafeByList('otcheti', 'ID Детайл', parentCodes, 'Дата'),
                fetchSafeByList('marshruti', 'Код на детайла', parentCodes, null)
            ]);

            const selfOtcheti = selfOtchRes.data || [];
            const parentOtcheti = parentOtchRes.data || [];
            const parentRoutesMap = {};
            (parentRoutesRes.data || []).forEach(r => {
                const k = String(r['Код на детайла'] || '').trim().toUpperCase();
                if (!parentRoutesMap[k]) parentRoutesMap[k] = [];
                parentRoutesMap[k].push(r);
            });
            Object.keys(parentRoutesMap).forEach(k => {
                parentRoutesMap[k].sort((a, b) => (parseInt(a['№ Операция']) || 0) - (parseInt(b['№ Операция']) || 0));
            });

            const isManualSys = (r) => {
                const w = String(r['Оператор'] || '').trim().toLowerCase();
                return w.includes('корекция наличност') || w.includes('система (корекция');
            };

            const prodByOp = {};
            let scrapTotal = 0;
            selfOtcheti.forEach(r => {
                const st = String(r['Статус'] || '').trim().toLowerCase();
                const q = parseFloat(r['Количество']) || 0;
                const op = String(r['Операция'] || '').trim().toUpperCase();
                if ((st === 'отчетено' || st === 'завършено') && !isManualSys(r)) {
                    prodByOp[op] = (prodByOp[op] || 0) + q;
                } else if (st === 'брак') {
                    scrapTotal += Math.abs(q);
                }
            });

            let producedTotal = 0;
            if (routeRows.length > 0) {
                const lastOpUpper = String(routeRows[routeRows.length - 1]['Име на операция'] || '').trim().toUpperCase();
                producedTotal = prodByOp[lastOpUpper] || Math.max(0, ...Object.values(prodByOp));
            } else {
                producedTotal = Math.max(0, ...Object.values(prodByOp), 0);
            }

            let consumedInParents = 0;
            let consumedGoodInParents = 0;
            let consumedScrapInParents = 0;
            const parentConsumedList = [];
            whereUsed.forEach(w => {
                const pUpper = w.code.toUpperCase();
                const pRoutes = parentRoutesMap[pUpper] || [];
                let targetOpUpper = '';
                if (pRoutes.length > 0) {
                    const matchR = w.opNum ? pRoutes.find(r => parseInt(r['№ Операция'], 10) === w.opNum) : null;
                    targetOpUpper = String((matchR || pRoutes[0])['Име на операция'] || '').trim().toUpperCase();
                }
                let pDoneGood = 0;
                let pDoneScrap = 0;
                parentOtcheti.forEach(r => {
                    if (String(r['ID Детайл'] || '').trim().toUpperCase() !== pUpper) return;
                    if (isManualSys(r)) return;
                    const st = String(r['Статус'] || '').trim().toLowerCase();
                    if (st !== 'отчетено' && st !== 'завършено' && st !== 'брак') return;
                    const opUpper = String(r['Операция'] || '').trim().toUpperCase();
                    if (!targetOpUpper || opUpper === targetOpUpper) {
                        const qtyAbs = Math.abs(parseFloat(r['Количество']) || 0);
                        if (st === 'брак') pDoneScrap += qtyAbs;
                        else pDoneGood += qtyAbs;
                    }
                });
                const usedGood = pDoneGood * w.norm;
                const usedScrap = pDoneScrap * w.norm;
                const usedForParent = usedGood + usedScrap;
                consumedGoodInParents += usedGood;
                consumedScrapInParents += usedScrap;
                consumedInParents += usedForParent;
                if (usedForParent > 0) {
                    parentConsumedList.push({ parent: w.code, qty: usedForParent, scrapQty: usedScrap });
                }
            });

            const invStockTotal = invRows.reduce((s, r) => s + (parseFloat(r['Количество']) || 0), 0);
            const invBreakdown = invRows.map(r => `${escapeHtml(r['Операция'] || 'готов продукт')}: <b>${escapeHtml(parseFloat(r['Количество']) || 0)} бр.</b>`).join(' &bull; ');
            const bufferSectionHtml = window.buildPartBufferSectionHtml(bufRows, routeRows, invRows);

            kpiHtml = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:8px; margin-bottom:10px; text-align:center;">
                    <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#15803d; font-weight:700;">ПРОИЗВЕДЕНО (+)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#166534;">+${producedTotal.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#c2410c; font-weight:700;">ВЛОЖЕНО В РОДИТЕЛ (-)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#9a3412;">-${consumedInParents.toLocaleString('bg-BG')}</div>
                        ${consumedScrapInParents > 0 ? `<div style="font-size:0.68em; color:#b91c1c; font-weight:700;">(${consumedGoodInParents} годни + ${consumedScrapInParents} брак в родител)</div>` : ''}
                    </div>
                    <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#b91c1c; font-weight:700;">БРАК (-)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#dc2626;">-${scrapTotal.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#eff6ff; border:1.5px solid #bfdbfe; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#1d4ed8; font-weight:800;">В СКЛАД ДЕТАЙЛИ</div>
                        <div style="font-size:1.3em; font-weight:900; color:#1e40af;">${invStockTotal.toLocaleString('bg-BG')} бр.</div>
                    </div>
                </div>
                ${invBreakdown ? `<div style="font-size:0.8em; color:#475569; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:5px 10px; margin-bottom:10px;">🏭 Разбивка в Склад Детайли: ${invBreakdown}</div>` : ''}
                ${bufferSectionHtml}
            `;

            const recentEvents = [];
            selfOtcheti.forEach(r => {
                const st = String(r['Статус'] || '').trim();
                if (st === 'Започната' || st === 'Прекъсната' || st === 'Авто приключена' || st === 'Авто-приключена') return;
                const q = parseFloat(r['Количество']) || 0;
                const ts = new Date(r['Дата']).getTime() || 0;
                const dStr = new Date(r['Дата']).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                if (st === 'Брак') {
                    recentEvents.push({ ts, dStr, label: '🔴 Брак', who: r['Оператор'] || '—', op: r['Операция'] || '', qtyTxt: `-${Math.abs(q)} бр.`, color: '#dc2626' });
                } else if (isManualSys(r)) {
                    recentEvents.push({ ts, dStr, label: '✏️ Корекция', who: r['Оператор'] || 'Админ', op: r['Операция'] || '', qtyTxt: `${q > 0 ? '+' : ''}${q} бр.`, color: '#d97706' });
                } else {
                    recentEvents.push({ ts, dStr, label: '🟢 Произведено', who: r['Оператор'] || '—', op: r['Операция'] || '', qtyTxt: `+${q} бр.`, color: '#16a34a' });
                }
            });
            parentOtcheti.forEach(r => {
                if (isManualSys(r)) return;
                const st = String(r['Статус'] || '').trim().toLowerCase();
                if (st !== 'отчетено' && st !== 'завършено' && st !== 'брак') return;
                const pName = String(r['ID Детайл'] || '').trim();
                const link = whereUsed.find(w => w.code.toUpperCase() === pName.toUpperCase());
                if (!link) return;
                const pRoutes = parentRoutesMap[pName.toUpperCase()] || [];
                let targetOpUpper = '';
                if (pRoutes.length > 0) {
                    const matchR = link.opNum ? pRoutes.find(pr => parseInt(pr['№ Операция'], 10) === link.opNum) : null;
                    targetOpUpper = String((matchR || pRoutes[0])['Име на операция'] || '').trim().toUpperCase();
                }
                const opUpper = String(r['Операция'] || '').trim().toUpperCase();
                if (targetOpUpper && opUpper !== targetOpUpper) return;
                const usedQ = Math.abs(parseFloat(r['Количество']) || 0) * link.norm;
                if (usedQ <= 0) return;
                const ts = new Date(r['Дата']).getTime() || 0;
                const dStr = new Date(r['Дата']).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                const isParentScrap = (st === 'брак');
                recentEvents.push({
                    ts,
                    dStr,
                    label: isParentScrap ? `🔴 Вложено при брак на ${pName}` : `🟠 Вложено в ${pName}`,
                    who: r['Оператор'] || '—',
                    op: r['Операция'] || '',
                    qtyTxt: `-${usedQ} бр.`,
                    color: isParentScrap ? '#dc2626' : '#ea580c'
                });
            });
            recentEvents.sort((a, b) => b.ts - a.ts);
            const shownEvents = recentEvents.slice(0, 15);

            historySectionHtml = `
                <div style="margin-bottom:14px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f1f5f9; padding:6px 12px; font-weight:800; font-size:0.85em; color:#334155;">
                        🕒 Последни движения по детайла (${recentEvents.length})
                    </div>
                    <div style="max-height:175px; overflow-y:auto; padding:8px;">
                        ${shownEvents.length > 0 ? `
                            <table style="width:100%; border-collapse:collapse; font-size:0.82em;">
                                <thead>
                                    <tr style="color:#64748b; border-bottom:1px solid #e2e8f0; text-align:left;">
                                        <th style="padding:4px 6px;">Дата</th>
                                        <th style="padding:4px 6px;">Движение</th>
                                        <th style="padding:4px 6px;">Оператор</th>
                                        <th style="padding:4px 6px; text-align:right;">Кол-во</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${shownEvents.map(ev => `
                                        <tr style="border-bottom:1px solid #f8fafc;">
                                            <td style="padding:4px 6px; color:#475569; white-space:nowrap;">${ev.dStr}</td>
                                            <td style="padding:4px 6px; font-weight:700; color:#1e293b;">${escapeHtml(ev.label)} <span style="font-weight:500; color:#64748b;">(${escapeHtml(ev.op)})</span></td>
                                            <td style="padding:4px 6px; color:#475569;">${escapeHtml(ev.who)}</td>
                                            <td style="padding:4px 6px; text-align:right; font-weight:800; color:${ev.color}; white-space:nowrap;">${ev.qtyTxt}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        ` : '<div style="color:#94a3b8; font-size:0.85em; text-align:center; padding:8px;">Няма отчетени движения за този детайл.</div>'}
                    </div>
                </div>
            `;
        } else {
            const startQty = skItem ? (parseFloat(skItem['Начална наличност']) || 0) : 0;
            const delivQty = skItem ? (parseFloat(skItem['Доставено']) || 0) : 0;
            const usedQty = skItem ? (parseFloat(skItem['Изразходено']) || 0) : 0;
            const stockQty = skItem ? (parseFloat(skItem['Остатък']) || 0) : 0;
            const minQty = skItem ? (parseFloat(skItem['Минимално количество']) || 0) : 0;
            const unit = skItem ? (skItem['Мерна единица'] || 'бр.') : 'бр.';
            const safeUnit = escapeHtml(unit);
            const isCritical = (minQty > 0 && stockQty <= minQty);

            kpiHtml = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:8px; margin-bottom:14px; text-align:center;">
                    <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#64748b; font-weight:700;">НАЧАЛНА</div>
                        <div style="font-size:1.2em; font-weight:900; color:#1e293b;">${startQty.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#15803d; font-weight:700;">ДОСТАВЕНО (+)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#166534;">+${delivQty.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:#c2410c; font-weight:700;">ИЗРАЗХОДЕНО (-)</div>
                        <div style="font-size:1.2em; font-weight:900; color:#9a3412;">-${usedQty.toLocaleString('bg-BG')}</div>
                    </div>
                    <div style="background:${isCritical ? '#fef2f2' : '#eff6ff'}; border:1.5px solid ${isCritical ? '#fca5a5' : '#bfdbfe'}; border-radius:8px; padding:8px;">
                        <div style="font-size:0.75em; color:${isCritical ? '#b91c1c' : '#1d4ed8'}; font-weight:800;">ТЕКУЩ ОСТАТЪК</div>
                        <div style="font-size:1.3em; font-weight:900; color:${isCritical ? '#dc2626' : '#1e40af'};">${stockQty.toLocaleString('bg-BG')} ${safeUnit}</div>
                        ${minQty > 0 ? `<div style="font-size:0.7em; color:${isCritical ? '#b91c1c' : '#475569'}; font-weight:bold;">${isCritical ? '⚠️ Под минимум' : '🛡️ Мин. буфер'}: ${minQty.toLocaleString('bg-BG')} ${safeUnit}</div>` : ''}
                    </div>
                </div>
            `;

            historySectionHtml = `
                <div style="margin-bottom:14px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f1f5f9; padding:6px 12px; font-weight:800; font-size:0.85em; color:#334155;">
                        🛒 История на заявките & доставките (${porList.length})
                    </div>
                    <div style="max-height:160px; overflow-y:auto; padding:8px;">
                        ${porList.length > 0 ? `
                            <table style="width:100%; border-collapse:collapse; font-size:0.82em;">
                                <thead>
                                    <tr style="color:#64748b; border-bottom:1px solid #e2e8f0; text-align:left;">
                                        <th style="padding:4px 6px;">Дата</th>
                                        <th style="padding:4px 6px;">Доставчик</th>
                                        <th style="padding:4px 6px; text-align:center;">Кол-во</th>
                                        <th style="padding:4px 6px; text-align:center;">Статус</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${porList.map(p => {
                const isReceived = (p['Статус'] === 'Прието');
                const dateStr = p['Дата на приемане'] || p['Дата на поръчка'] || '—';
                return `
                                            <tr style="border-bottom:1px solid #f8fafc;">
                                                <td style="padding:4px 6px; color:#475569;">${escapeHtml(dateStr)}</td>
                                                <td style="padding:4px 6px; font-weight:600; color:#1e293b;">${escapeHtml(p['Доставчик'] || '—')}</td>
                                                <td style="padding:4px 6px; text-align:center; font-weight:bold; color:#15803d;">${escapeHtml(p['Количество'])} бр.</td>
                                                <td style="padding:4px 6px; text-align:center;">
                                                    <span style="background:${isReceived ? '#dcfce7' : '#fef3c7'}; color:${isReceived ? '#15803d' : '#b45309'}; padding:2px 6px; border-radius:10px; font-size:0.85em; font-weight:800;">
                                                        ${isReceived ? '🟢 Прието' : '⏳ Поръчано'}
                                                    </span>
                                                </td>
                                            </tr>
                                        `;
            }).join('')}
                                </tbody>
                            </table>
                        ` : '<div style="color:#94a3b8; font-size:0.85em; text-align:center; padding:8px;">Няма регистрирани поръчки в таб Поръчки материали.</div>'}
                    </div>
                </div>
            `;
        }

        let html = `
            <div style="text-align:left; font-size:0.95em;">
                ${kpiHtml}

                <div style="margin-bottom:14px; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden;">
                    <div style="background:#f1f5f9; padding:6px 12px; font-weight:800; font-size:0.85em; color:#334155; display:flex; justify-content:space-between; align-items:center;">
                        <span>🧩 Къде се влага в производството (${whereUsed.length} детайла)</span>
                        <button type="button" onclick="Swal.close(); openResolverTree(decodeURIComponent('${encodedClean}'));" style="background:none; border:none; color:#2563eb; font-weight:bold; font-size:0.8em; cursor:pointer; text-decoration:underline;">Виж в Резолвер ➔</button>
                    </div>
                    <div style="max-height:140px; overflow-y:auto; padding:8px;">
                        ${whereUsed.length > 0 ? `
                            <table style="width:100%; border-collapse:collapse; font-size:0.85em;">
                                <thead>
                                    <tr style="color:#64748b; border-bottom:1px solid #e2e8f0; text-align:left;">
                                        <th style="padding:4px 6px;">Детайл / Изделие</th>
                                        <th style="padding:4px 6px; text-align:center;">Норма</th>
                                        <th style="padding:4px 6px; text-align:right;">Източник</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${whereUsed.map(w => `
                                        <tr style="border-bottom:1px solid #f8fafc;">
                                            <td style="padding:4px 6px; font-weight:700; color:#1e293b;">${escapeHtml(w.code)}</td>
                                            <td style="padding:4px 6px; text-align:center; font-weight:bold; color:#4338ca;">${escapeHtml(w.norm)} ${escapeHtml(w.unit)}</td>
                                            <td style="padding:4px 6px; text-align:right; font-size:0.8em; color:#64748b;">${escapeHtml(w.source)}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        ` : '<div style="color:#94a3b8; font-size:0.85em; text-align:center; padding:8px;">Няма намерени рецепти къде се влага този артикул.</div>'}
                    </div>
                </div>

                ${historySectionHtml}

                <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap; margin-top:10px;">
                    <button type="button" class="btn-primary" onclick="Swal.close(); window.open('traceability.html?search=${encodedClean}', '_blank', 'noopener,noreferrer');" style="background:#0f172a; font-size:0.85em; padding:6px 12px;">
                        🕵️ Инвентарен Детектив (Timeline) ➔
                    </button>
                    <button type="button" class="btn-primary" onclick="Swal.close(); if(typeof openSpotlightPartDossier==='function'){openSpotlightPartDossier(decodeURIComponent('${encodedClean}'));}" style="background:#4338ca; font-size:0.85em; padding:6px 12px;">
                        🔍 Единно Досие (Spotlight) ➔
                    </button>
                </div>
            </div>
        `;

        Swal.fire({
            title: modalTitle,
            html: html,
            width: 680,
            showCloseButton: true,
            confirmButtonText: 'Затвори',
            confirmButtonColor: '#64748b'
        });

    } catch (err) {
        console.error('Error fetching material dossier:', err);
        Swal.fire('Грешка', 'Неуспешно зареждане на данните за картона: ' + err.message, 'error');
    }
};

