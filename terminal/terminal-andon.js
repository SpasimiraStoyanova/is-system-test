// ==============================================================================
// terminal-andon.js - Andon signals, barrier promotion & direct reconcile
// Extracted verbatim from terminal/terminal-tasks.js (Architecture Stage 6)
// ==============================================================================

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

        (async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                const { data, error: selErr } = await client.from('material_requests')
                    .select('notes')
                    .eq('id', reqId)
                    .single();
                if (selErr) {
                    console.warn('acknowledgeTerminalAndon select error:', selErr);
                    return;
                }
                const origNotes = data ? data.notes : null;
                let notesObj = {};
                if (origNotes) {
                    try {
                        notesObj = origNotes.startsWith('{') ? JSON.parse(origNotes) : { raw_notes: origNotes };
                    } catch(e) {
                        notesObj = { raw_notes: origNotes };
                    }
                }
                notesObj.ack_by = ackOperator;
                notesObj.ack_at = ackTime;
                if (ackMachine) notesObj.ack_machine = ackMachine;

                let updQ = client.from('material_requests')
                    .update({ notes: JSON.stringify(notesObj) })
                    .eq('id', reqId)
                    .eq('status', 'Чакаща');
                updQ = (origNotes === null || origNotes === undefined)
                    ? updQ.is('notes', null)
                    : updQ.eq('notes', origNotes);
                const { data: updated, error: updErr } = await updQ.select('id');
                if (updErr) {
                    console.warn('acknowledgeTerminalAndon update error:', updErr);
                    return;
                }
                if (updated && updated.length > 0) return;
                // Ако е имало конкурентна промяна, опитваме още веднъж със свежия notes
            }
        })().catch(err => console.warn('acknowledgeTerminalAndon error:', err));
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
                .in('status', ['Чакаща', 'Обработва се'])
                .limit(500);
            rows = data || [];
        }

        let hasOpenChildBranch = false;
        const waitingBarriers = [];
        const openTargetKeys = new Set();

        rows.forEach(r => {
            const rStatus = String(r.status || '').trim();
            if (rStatus !== 'Чакаща' && rStatus !== 'Обработва се') return;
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

                    const rawReqOpStr = String(tObj.target_op_num !== undefined && tObj.target_op_num !== null ? tObj.target_op_num : (req.target_op_num || '')).trim();
                    const reqTargetMachStr = String(tObj.target_machine || req.target_machine || '').trim().toLowerCase();
                    if (reqTargetMachStr === 'склад' || reqTargetMachStr === 'склад материали') continue;
                    const reqTargetOpNum = parseInt(rawReqOpStr, 10) || 0;
                    if (claimedReqId && String(req.id) !== String(claimedReqId)) continue;
                    if (tPart && normalizeStr(tPart) === taskPartNorm && (reqTargetOpNum === 0 || reqTargetOpNum === taskOpNum)) {
                        const origMissingQty = parseFloat(tObj.missing_qty) || 0;
                        const resolvedQtyNum = Math.max(0, parseFloat(val) || 0);
                        const remainingAfterThis = Math.max(0, origMissingQty - resolvedQtyNum);

                        // КАСКАДНО ДООТЧИТАНЕ: Ако има следващи операции по веригата (вкл. преход дете -> родител), прехвърляме щафетата напред!
                        if (tObj.phase === 'reconciliation_cascade' && tObj.remaining_cascade_ops && tObj.remaining_cascade_ops.length > 0) {
                            const nextCascadeOp = tObj.remaining_cascade_ops[0];
                            const remaining = tObj.remaining_cascade_ops.slice(1);
                            const nextPart = nextCascadeOp.part || tPart;
                            const rawNextQty = parseFloat(nextCascadeOp.missingQty) || 0;
                            const nextStepQty = (origMissingQty > 0 && remainingAfterThis > 0)
                                ? Math.max(1, Math.min(rawNextQty || resolvedQtyNum, resolvedQtyNum))
                                : (rawNextQty || resolvedQtyNum || origMissingQty);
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

        const escAndonAttr = (typeof escapeUnblockHtml === 'function')
            ? escapeUnblockHtml
            : (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        const partAttr = escAndonAttr(targetPart || '');
        const opNumAttr = escAndonAttr(targetOpNum || '');
        const opNameAttr = escAndonAttr(targetOpName || '');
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
    window.andonPollInterval = setInterval(() => {
        if (typeof isUserCheckedIn !== 'undefined' && !isUserCheckedIn) return;
        checkTerminalAndonAlerts();
    }, 15000);
}

