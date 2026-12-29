// ==============================================================================
// МОДУЛ ЗА ИЗНЕНАДВАЩИ / ЕКСПРЕСНИ РЕВИЗИИ (SPOT AUDITS) - ТЕРМИНАЛ
// ==============================================================================

let activeSpotAudits = [];
let spotAuditRealtimeChannel = null;
window.pendingBlockingSpotAudit = null;
const _submittingSpotAuditIds = new Set();

function escapeSpotIlike(val) {
    return String(val || '').trim().replace(/[\\%_]/g, '\\$&');
}

function normalizeAuditStr(str) {
    if (!str) return '';
    return String(str).replace(/[\u00A0\s]+/g, ' ').trim().toLowerCase();
}

function matchTerminalMachine(targetMachine) {
    if (!targetMachine) return false;
    if (!currentMachine || currentMachine.trim() === '' || currentMachine === 'ВСИЧКИ') return true;
    const selected = currentMachine.split(',').map(m => normalizeAuditStr(m)).filter(Boolean);
    if (selected.includes('всички')) return true;
    const targets = String(targetMachine).split(',').map(t => normalizeAuditStr(t)).filter(Boolean);
    return selected.some(m => targets.includes(m));
}

/**
 * Проверка дали работникът в момента има текущо поета активна задача
 */
function hasWorkerActiveTask() {
    if (typeof activeTaskId !== 'undefined' && activeTaskId !== null) return true;
    if (typeof globalTasks !== 'undefined' && Array.isArray(globalTasks) && globalTasks.some(t => t.isTaken)) return true;
    return false;
}

/**
 * Проверка дали има висяща ревизия, която блокира поемането на нови задачи
 * Направено НЕБЛОКИРАЩО според изискванията: не спира работата и поемането на задачи.
 */
function isSpotAuditPendingBlocking() {
    return false;
}

/**
 * Звуков сигнал (звънец) при поява на блокираща изненадваща ревизия
 */
function playSpotAuditChime() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') ctx.resume();
        const now = ctx.currentTime;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(523.25, now);         // C5
        osc.frequency.setValueAtTime(659.25, now + 0.12);   // E5
        osc.frequency.setValueAtTime(783.99, now + 0.24);   // G5
        osc.frequency.setValueAtTime(1046.50, now + 0.36);  // C6

        gain.gain.setValueAtTime(0.35, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.9);
    } catch (e) {
        console.warn('Spot audit audio skipped:', e);
    }
}

async function checkPendingSpotAudits() {
    const area = document.getElementById('terminalSpotAuditArea');

    try {
        const { data, error } = await client
            .from('spot_audits')
            .select('*')
            .eq('status', 'PENDING')
            .order('created_at', { ascending: false });

        if (error) {
            console.warn('Грешка при проверка за ревизии:', error.message);
            return;
        }

        if (!data || data.length === 0) {
            activeSpotAudits = [];
            if (window.pendingBlockingSpotAudit) {
                window.pendingBlockingSpotAudit = null;
                Swal.close();
            }
            if (area) {
                area.style.display = 'none';
                area.innerHTML = '';
            }
            return;
        }

        // Филтрираме само проверките, отнасящи се за това работно място И за този работник (ако е насочена персонално)
        let myAudits = data.filter(audit => {
            // 1. Проверка на работното място
            if (!matchTerminalMachine(audit.target_machine)) return false;

            // 2. Проверка за конкретен работник (ако ревизията е насочена персонално)
            if (audit.target_worker && audit.target_worker.trim() !== '' && audit.target_worker !== 'ВСИЧКИ') {
                let curOp = normalizeAuditStr(currentOperator);
                let targetW = normalizeAuditStr(audit.target_worker);
                if (!curOp || (curOp !== targetW && !curOp.includes(targetW) && !targetW.includes(curOp))) {
                    // Тази ревизия е насочена персонално към друг колега
                    return false;
                }
            }

            return true;
        });

        if (myAudits.length === 0) {
            activeSpotAudits = [];
            if (window.pendingBlockingSpotAudit) {
                window.pendingBlockingSpotAudit = null;
                Swal.close();
            }
            if (area) {
                area.style.display = 'none';
                area.innerHTML = '';
            }
            return;
        }

        activeSpotAudits = myAudits;

        // Показваме само информационен банер в горната част, БЕЗ да блокираме модално терминала!
        if (window.pendingBlockingSpotAudit) {
            window.pendingBlockingSpotAudit = null;
            Swal.close();
        }
        renderSpotAuditBanners(myAudits);

    } catch (err) {
        console.error('Грешка в checkPendingSpotAudits:', err);
    }
}

function renderSpotAuditBanners(audits, isBusyWithTask = false) {
    const area = document.getElementById('terminalSpotAuditArea');
    if (!area) return;

    window._draftSpotAuditInputs = window._draftSpotAuditInputs || {};
    let focusedId = null;
    let focusedSelStart = null;
    let focusedSelEnd = null;
    const activeEl = document.activeElement;
    if (activeEl && activeEl.id && activeEl.id.startsWith('spot_input_')) {
        focusedId = activeEl.id;
        try {
            focusedSelStart = activeEl.selectionStart;
            focusedSelEnd = activeEl.selectionEnd;
        } catch (e) {}
    }
    area.querySelectorAll('input[id^="spot_input_"]').forEach(inp => {
        const aId = inp.id.slice(11);
        if (inp.value !== '') {
            window._draftSpotAuditInputs[aId] = inp.value;
        } else {
            delete window._draftSpotAuditInputs[aId];
        }
    });
    const validIds = new Set((audits || []).map(a => String(a.id)));
    Object.keys(window._draftSpotAuditInputs).forEach(k => {
        if (!validIds.has(String(k))) delete window._draftSpotAuditInputs[k];
    });

    let html = '';
    audits.forEach(audit => {
        let expQty = parseFloat(audit.expected_qty) || 0;
        let createdTime = '';
        try {
            let d = new Date(audit.created_at);
            createdTime = d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
        } catch(e) {}

        let deficitReasonHtml = '';
        try {
            const aNotes = JSON.parse(audit.notes || '{}');
            if (aNotes && aNotes.type === 'auto_deficit_check') {
                const repOp = aNotes.reported_op_num
                    ? `Оп. ${escapeAuditHtml(aNotes.reported_op_num)}${aNotes.reported_op_name ? ' (' + escapeAuditHtml(aNotes.reported_op_name) + ')' : ''}`
                    : escapeAuditHtml(aNotes.reported_op_name || 'следваща операция');
                const missTxt = parseFloat(aNotes.missing_qty) || 1;
                deficitReasonHtml = `
                    <div style="margin-top: 8px; padding: 7px 10px; border-radius: 8px; background: #fff7ed; border: 1px solid #fed7aa; color: #9a3412; font-size: 0.86em; font-weight: 700;">
                        🔄 Автоматична проверка за дефицит (<b>-${missTxt} бр.</b> при <b>${repOp}</b>): пребройте колко физически бройки са останали пред машината.
                    </div>
                `;
            }
        } catch(e) {}

        html += `
            <div class="spot-audit-card" id="spot_card_${audit.id}" style="
                background: linear-gradient(135deg, #fdf4ff 0%, #fae8ff 100%);
                border: 2px solid #c084fc;
                border-left: 8px solid #9333ea;
                border-radius: 16px;
                padding: 16px 18px;
                margin-bottom: 14px;
                box-shadow: 0 10px 25px -5px rgba(147, 51, 234, 0.18);
                position: relative;
                animation: pulseBorder 2.5s infinite;
            ">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 1.5em; line-height: 1;">📋</span>
                        <span style="font-weight: 900; color: #6b21a8; font-size: 1.05em; text-transform: uppercase; letter-spacing: 0.5px;">
                            ЕКСПРЕСНА РЕВИЗИЯ НА НАЛИЧНОСТТА
                        </span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <span style="background: #f3e8ff; color: #7e22ce; font-weight: 800; font-size: 0.82em; padding: 3px 10px; border-radius: 12px; border: 1px solid #d8b4fe;">
                            📋 Ревизия на наличност
                        </span>
                        <span style="background: #f1f5f9; color: #475569; font-weight: 800; font-size: 0.82em; padding: 3px 10px; border-radius: 12px; border: 1px solid #cbd5e1;">
                            ⏰ ${createdTime ? createdTime + ' ч.' : 'Сега'}
                        </span>
                    </div>
                </div>

                <div style="background: white; border-radius: 10px; padding: 12px 14px; border: 1px solid #e9d5ff; margin-bottom: 12px;">
                    <div style="display: flex; justify-content: space-between; margin-bottom: 6px; flex-wrap: wrap; gap: 6px;">
                        <span style="font-size: 0.9em; color: #64748b; font-weight: 700;">
                            Работно място: <b style="color: #1e293b; font-size: 1.05em;">${escapeAuditHtml(audit.target_machine)}</b>
                        </span>
                        <span style="font-size: 0.9em; color: #64748b; font-weight: 700;">
                            Операция: <b style="color: #4338ca;">${escapeAuditHtml(audit.operation)}</b>
                        </span>
                    </div>
                    ${audit.target_worker ? `
                        <div style="margin-bottom: 6px;">
                            <span style="background: #e0e7ff; color: #3730a3; font-weight: 800; font-size: 0.85em; padding: 2px 8px; border-radius: 6px; border: 1px solid #c7d2fe;">
                                🎯 Персонална проверка за: <b>${escapeAuditHtml(audit.target_worker)}</b>
                            </span>
                        </div>
                    ` : ''}
                    <div style="font-size: 1.15em; font-weight: 900; color: #1e293b;">
                        📦 Детайл: <span style="color: #7e22ce;">${escapeAuditHtml(audit.part_code)}</span>
                    </div>
                    ${deficitReasonHtml}
                </div>

                <div style="background: #fdf4ff; border: 1px solid #e9d5ff; border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; color: #6b21a8; font-size: 0.88em; font-weight: 600;">
                    💡 Банерът е информативен и не прекъсва работата ви. Моля, пребройте наличността пред машината и въведете отчета, когато сте готови.
                </div>

                <div style="font-size: 0.95em; font-weight: 700; color: #3b0764; margin-bottom: 8px;">
                    Моля, пребройте физическите бройки пред машината и въведете отчета:
                </div>

                <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                    <input type="number" id="spot_input_${audit.id}" min="0" value="${escapeAuditHtml((window._draftSpotAuditInputs && window._draftSpotAuditInputs[audit.id] !== undefined) ? window._draftSpotAuditInputs[audit.id] : '')}" data-audit-id="${audit.id}" oninput="window._draftSpotAuditInputs = window._draftSpotAuditInputs || {}; var aid = this.dataset.auditId; if (this.value !== '') { window._draftSpotAuditInputs[aid] = this.value; } else { delete window._draftSpotAuditInputs[aid]; }" placeholder="Въведете преброената бройка..." inputmode="numeric" style="
                        flex: 1 1 200px;
                        padding: 12px 14px;
                        font-size: 1.15em;
                        font-weight: 800;
                        border: 2px solid #a855f7;
                        border-radius: 10px;
                        outline: none;
                        box-sizing: border-box;
                        color: #1e293b;
                        background: white;
                    ">
                    <button type="button" id="spot_btn_${audit.id}" ${_submittingSpotAuditIds.has(audit.id) ? 'disabled' : ''} onclick="submitSpotAuditCustom(${audit.id}, ${expQty})" style="
                        flex: 0 0 auto;
                        background: #7c3aed;
                        color: white;
                        border: none;
                        border-radius: 10px;
                        padding: 12px 22px;
                        font-size: 1em;
                        font-weight: 900;
                        cursor: pointer;
                        white-space: nowrap;
                        box-shadow: 0 4px 10px rgba(124, 58, 237, 0.3);
                    ">
                        ${_submittingSpotAuditIds.has(audit.id) ? '⏳ ЗАПИС...' : '🚀 ИЗПРАТИ РЕВИЗИЯ'}
                    </button>
                </div>
            </div>
        `;
    });

    area.innerHTML = html;
    area.style.display = 'block';
    if (focusedId) {
        const restoredInp = document.getElementById(focusedId);
        if (restoredInp) {
            restoredInp.focus({ preventScroll: true });
            try {
                if (focusedSelStart !== null && restoredInp.setSelectionRange) {
                    restoredInp.setSelectionRange(focusedSelStart, focusedSelEnd);
                }
            } catch (e) {}
        }
    }
}

/**
 * Показва НАПЪЛНО БЛОКИРАЩ модален екран за ревизия (при липса на текуща задача)
 */
function showBlockingSpotAuditModal(audit) {
    if (!audit) return;
    if (window.pendingBlockingSpotAudit && window.pendingBlockingSpotAudit.id === audit.id) {
        // Вече е отворен за тази ревизия
        return;
    }
    window.pendingBlockingSpotAudit = audit;

    playSpotAuditChime();
    if (navigator.vibrate) navigator.vibrate([250, 100, 250, 100, 450]);

    const expQty = parseFloat(audit.expected_qty) || 0;
    let createdTime = '';
    try {
        let d = new Date(audit.created_at);
        createdTime = d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
    } catch(e) {}

    const isZeroExpected = (expQty === 0);

    const modalHtml = `
        <div style="text-align: left; font-size: 1em; color: #1e293b; line-height: 1.5; padding: 2px;">
            <div style="background: linear-gradient(135deg, #fdf4ff 0%, #fae8ff 100%); border: 2px solid #c084fc; border-left: 8px solid #9333ea; border-radius: 12px; padding: 14px; margin-bottom: 14px; box-shadow: 0 4px 12px rgba(147,51,234,0.12);">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
                    <span style="font-weight: 900; color: #6b21a8; font-size: 1.05em; text-transform: uppercase;">
                        📋 ЕКСПРЕСНА РЕВИЗИЯ НА НАЛИЧНОСТТА
                    </span>
                    <span style="background: #f3e8ff; color: #7e22ce; font-weight: 800; font-size: 0.82em; padding: 2px 8px; border-radius: 10px; border: 1px solid #d8b4fe;">
                        ⏰ ${createdTime ? createdTime + ' ч.' : 'Сега'}
                    </span>
                </div>
                <div style="background: white; border-radius: 8px; padding: 10px 12px; border: 1px solid #e9d5ff;">
                    <div style="display: flex; justify-content: space-between; margin-bottom: 4px; flex-wrap: wrap; gap: 4px; font-size: 0.92em; color: #64748b; font-weight: 700;">
                        <span>Работно място: <b style="color: #1e293b;">${escapeAuditHtml(audit.target_machine)}</b></span>
                        <span>Операция: <b style="color: #4338ca;">${escapeAuditHtml(audit.operation)}</b></span>
                    </div>
                    ${audit.target_worker ? `
                        <div style="margin-bottom: 4px;">
                            <span style="background: #e0e7ff; color: #3730a3; font-weight: 800; font-size: 0.82em; padding: 2px 6px; border-radius: 6px; border: 1px solid #c7d2fe;">
                                🎯 Персонална проверка за: <b>${escapeAuditHtml(audit.target_worker)}</b>
                            </span>
                        </div>
                    ` : ''}
                    <div style="font-size: 1.18em; font-weight: 900; color: #1e293b; margin-top: 4px;">
                        📦 Детайл: <span style="color: #7e22ce;">${escapeAuditHtml(audit.part_code)}</span>
                    </div>
                </div>
            </div>

            <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 10px; padding: 12px; margin-bottom: 14px; color: #991b1b; font-size: 0.95em; font-weight: 700; line-height: 1.4;">
                🔒 <b>Внимание:</b> Терминалът е блокиран. За да поемете нова задача, първо трябва да преброите и потвърдите физическата наличност пред машината!
            </div>

            <div style="background: #f8fafc; border: 1.5px solid #e2e8f0; border-radius: 10px; padding: 16px; margin-bottom: 4px;">
                <label style="display: block; font-size: 1.05em; font-weight: 800; color: #1e293b; margin-bottom: 8px;">
                    🔢 Преброени физически бройки пред машината:
                </label>
                <div style="display: flex; flex-direction: column; gap: 12px;">
                    <input type="number" id="input_modal_custom_qty" min="0" placeholder="Въведете преброената бройка..." inputmode="numeric" autofocus style="
                        width: 100%;
                        border: 2px solid #a855f7;
                        border-radius: 10px;
                        padding: 12px 14px;
                        font-size: 1.3em;
                        font-weight: 900;
                        color: #581c87;
                        background: white;
                        box-sizing: border-box;
                        outline: none;
                        text-align: center;
                    ">
                    <button type="button" id="btn_modal_submit_custom" style="
                        width: 100%;
                        background: #7c3aed;
                        color: white;
                        border: none;
                        border-radius: 10px;
                        padding: 14px;
                        font-size: 1.1em;
                        font-weight: 900;
                        cursor: pointer;
                        box-shadow: 0 4px 12px rgba(124, 58, 237, 0.35);
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        gap: 8px;
                    ">
                        <span>🚀 ИЗПРАТИ РЕВИЗИЯТА</span>
                    </button>
                </div>
            </div>
        </div>
    `;

    Swal.fire({
        title: '📋 РЕВИЗИЯ НА НАЛИЧНОСТ',
        html: modalHtml,
        icon: 'info',
        allowOutsideClick: false,
        allowEscapeKey: false,
        showConfirmButton: false,
        showCancelButton: false,
        showCloseButton: false,
        allowEnterKey: false,
        backdrop: 'rgba(15, 23, 42, 0.92)',
        didOpen: () => {
            const btnCustom = document.getElementById('btn_modal_submit_custom');
            const inputCustom = document.getElementById('input_modal_custom_qty');

            if (inputCustom) {
                setTimeout(() => inputCustom.focus(), 150);
                inputCustom.addEventListener('keydown', async (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (btnCustom) btnCustom.click();
                    }
                });
            }

            if (btnCustom && inputCustom) {
                btnCustom.onclick = async () => {
                    const val = parseFloat(inputCustom.value);
                    if (isNaN(val) || val < 0) {
                        alert('Моля, въведете валидна бройка (0 или повече)!');
                        inputCustom.focus();
                        return;
                    }
                    await submitSpotAuditResponse(audit.id, expQty, val);
                };
            }
        }
    });
}

function escapeAuditHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function submitSpotAuditCustom(auditId, expectedQty) {
    const input = document.getElementById('spot_input_' + auditId);
    if (!input) return;
    const val = parseFloat(input.value);
    if (isNaN(val) || val < 0) {
        Swal.fire('Въведете бройка', 'Моля, въведете реално преброения брой (0 или повече)!', 'warning');
        return;
    }
    await submitSpotAuditResponse(auditId, expectedQty, val);
}

/**
 * Оценява резултат от автоматична ревизия за дефицит ("Скачени съдове"),
 * включително при частичен остатък (напр. 8 от 9 при дефицит 1 бр.).
 */
function evaluateAutoDeficitAudit(expectedQty, missingQty, reportedQty) {
    const exp = Math.max(0, parseFloat(expectedQty) || 0);
    const miss = Math.max(0, parseFloat(missingQty) || 0);
    const rep = Math.max(0, parseFloat(reportedQty) || 0);

    const transitQty = Math.max(0, Math.min(miss, exp - rep));
    const overReportedQty = Math.max(0, miss - transitQty);
    const expectedRemainingAfterTransit = Math.max(0, exp - transitQty);
    const remainingDiff = rep - expectedRemainingAfterTransit;

    return {
        expectedQty: exp,
        missingQty: miss,
        reportedQty: rep,
        transitQty,
        overReportedQty,
        expectedRemainingAfterTransit,
        remainingDiff,
        hasTransit: transitQty > 0
    };
}

async function submitSpotAuditResponse(auditId, expectedQty, reportedQty) {
    if (_submittingSpotAuditIds.has(auditId)) return;
    _submittingSpotAuditIds.add(auditId);

    const cardBtn = document.getElementById('spot_btn_' + auditId) || document.querySelector('#spot_card_' + auditId + ' button');
    const modalBtn = document.getElementById('btn_modal_submit_custom');
    const btns = [cardBtn, modalBtn].filter(Boolean);
    const prevBtnStates = btns.map(b => ({ el: b, disabled: b.disabled, text: b.innerHTML }));
    btns.forEach(b => { b.disabled = true; });

    try {
        let diff = reportedQty - expectedQty;
        let isDiscrepancy = (diff !== 0);

        const confirmRes = await Swal.fire({
            title: 'Потвърждение на ревизия',
            html: `Потвърждавате ли, че пред машината са преброени точно <b style="color:#7e22ce; font-size:1.3em;">${escapeAuditHtml(reportedQty)} бр.</b>?`,
            icon: 'question',
            showCancelButton: true,
            confirmButtonColor: '#7e22ce',
            cancelButtonColor: '#94a3b8',
            confirmButtonText: '✅ ДА, ПОТВЪРЖДАВАМ',
            cancelButtonText: 'Отказ',
            allowOutsideClick: false,
            allowEscapeKey: false
        });

        if (!confirmRes.isConfirmed) {
            window.pendingBlockingSpotAudit = null;
            return;
        }

        btns.forEach(b => { b.innerHTML = '⏳ ЗАПИС...'; });
        Swal.fire({ title: 'Запис на ревизията...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        let targetAudit = activeSpotAudits.find(a => a.id === auditId);
        if (!targetAudit) {
            try {
                const { data } = await client.from('spot_audits').select('*').eq('id', auditId).single();
                if (data) targetAudit = data;
            } catch(e) {}
        }
        let auditNotes = {};
        try {
            auditNotes = JSON.parse((targetAudit && targetAudit.notes) || '{}');
        } catch(e) {}

        const worker = (typeof currentOperator !== 'undefined' && currentOperator) ? currentOperator : 'ОПЕРАТОР';
        const nowIso = new Date().toISOString();

        const isAutoDeficit = (auditNotes && auditNotes.type === 'auto_deficit_check');
        let status = isDiscrepancy ? 'DISCREPANCY' : 'MATCH';
        let diffQtyForSave = diff;
        let evalRes = null;

        if (isAutoDeficit) {
            evalRes = evaluateAutoDeficitAudit(expectedQty, auditNotes.missing_qty, reportedQty);
            if (evalRes.hasTransit) {
                // Поне част от липсващите бройки физически са напуснали машината без отчет (транзит)
                status = 'TRANSIT_CONFIRMED';
                diffQtyForSave = evalRes.remainingDiff;
            }
            auditNotes = {
                ...auditNotes,
                expected_qty: evalRes.expectedQty,
                confirmed_qty: evalRes.reportedQty,
                transit_qty: evalRes.transitQty,
                over_reported_qty: evalRes.overReportedQty,
                remaining_diff: evalRes.remainingDiff
            };
        }

        const updatePayload = {
            reported_qty: reportedQty,
            difference_qty: diffQtyForSave,
            status: status,
            worker_name: worker,
            answered_at: nowIso
        };
        if (isAutoDeficit) {
            updatePayload.notes = JSON.stringify(auditNotes);
        }

        const { data: updatedRows, error } = await client
            .from('spot_audits')
            .update(updatePayload)
            .eq('id', auditId)
            .eq('status', 'PENDING')
            .select();

        if (error) throw error;

        if (!updatedRows || updatedRows.length === 0) {
            window.pendingBlockingSpotAudit = null;
            if (window._draftSpotAuditInputs) delete window._draftSpotAuditInputs[auditId];
            const card = document.getElementById('spot_card_' + auditId);
            if (card) card.remove();
            await Swal.fire({
                icon: 'info',
                title: 'Ревизията вече е отчетена',
                text: 'Тази проверка вече е попълнена от друг оператор или администратор.',
                timer: 2500,
                showConfirmButton: false
            });
            await checkPendingSpotAudits();
            return;
        }

        // Автоматична обработка при ревизия за дефицит
        if (isAutoDeficit) {
            await handleAutoDeficitAuditResult(targetAudit, auditNotes, reportedQty, worker, evalRes);
        }

        window.pendingBlockingSpotAudit = null;
        if (window._draftSpotAuditInputs) delete window._draftSpotAuditInputs[auditId];

        if (navigator.vibrate) navigator.vibrate([100, 50, 100]);

        if (status === 'TRANSIT_CONFIRMED' && evalRes) {
            const remTxt = evalRes.remainingDiff < 0
                ? `<br><span style="color:#d97706; font-size:0.9em;">⚠️ Допълнителна липса пред машината: ${evalRes.remainingDiff} бр. (докладвано към Админ).</span>`
                : '';
            const overTxt = evalRes.overReportedQty > 0
                ? `<br><span style="color:#dc2626; font-size:0.9em;">⚠️ Оставащите ${evalRes.overReportedQty} бр. са отбелязани като надписани на следващата операция.</span>`
                : '';
            await Swal.fire({
                icon: 'info',
                title: '🟢 Потвърден транзит!',
                html: `Отчетени <b>${evalRes.reportedQty} бр.</b> при очаквани <b>${evalRes.expectedQty} бр.</b> — потвърден транзит за <b style="color:#16a34a;">${evalRes.transitQty} бр.</b><br><b style="color:#16a34a; font-size:1.02em;">Нямате грешка за преминалите бройки!</b>${remTxt}${overTxt}<br><br><span style="color:#475569; font-size:0.9em;">Системата прехвърля доотчитането за ${evalRes.transitQty} бр. към следващите операции по веригата.</span>`,
                timer: 3500,
                showConfirmButton: false
            });
        } else {
            await Swal.fire({
                icon: 'success',
                title: 'Ревизията е записана!',
                html: `Отчетът беше записан успешно на името на:<br><b style="color:#4338ca; font-size:1.15em;">${escapeAuditHtml(worker)}</b><br><small style="color:#64748b;">Дата и час: ${new Date().toLocaleTimeString('bg-BG')}</small>`,
                timer: 2000,
                showConfirmButton: false
            });
        }

        // Премахваме банера от екрана
        const card = document.getElementById('spot_card_' + auditId);
        if (card) card.remove();
        
        // Презареждаме проверките за следваща висяща ревизия
        await checkPendingSpotAudits();

        if (typeof loadTasks === 'function') {
            loadTasks();
        }

    } catch (err) {
        console.error('Грешка при запис на ревизия:', err);
        Swal.fire('Грешка при запис', err.message, 'error');
    } finally {
        _submittingSpotAuditIds.delete(auditId);
        const liveCardBtn = document.getElementById('spot_btn_' + auditId) || document.querySelector('#spot_card_' + auditId + ' button');
        if (liveCardBtn && !btns.includes(liveCardBtn)) {
            liveCardBtn.disabled = false;
            liveCardBtn.innerHTML = '🚀 ИЗПРАТИ РЕВИЗИЯ';
        }
        prevBtnStates.forEach(s => {
            if (document.body.contains(s.el)) {
                s.el.disabled = s.disabled;
                s.el.innerHTML = s.text;
            }
        });
    }
}

// Realtime абонамент за мигновен сигнал при пусната проверка
function initSpotAuditsRealtime() {
    try {
        if (!client) return;
        spotAuditRealtimeChannel = client.channel('spot-audits-live-terminal')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'spot_audits' }, (payload) => {
                checkPendingSpotAudits();
            })
            .subscribe();
    } catch (e) {
        console.warn('Realtime subscription error for spot_audits:', e);
    }
}

// Автоматично стартиране при зареждане
document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
        checkPendingSpotAudits();
        initSpotAuditsRealtime();
    }, 1500);

    // Периодична фонова проверка на всеки 25 секунди (само след вход в терминала)
    setInterval(() => {
        if (typeof isUserCheckedIn !== 'undefined' && !isUserCheckedIn) return;
        checkPendingSpotAudits();
    }, 25000);
});

async function handleAutoDeficitAuditResult(audit, auditNotes, reportedQty, worker, evalRes = null) {
    try {
        const partName = String(auditNotes.reported_part || (audit && audit.part_code) || '').trim();
        if (!partName) return;
        const rawMissingQty = parseFloat(auditNotes.missing_qty) || 0;
        const expectedQty = (audit && audit.expected_qty !== undefined && audit.expected_qty !== null)
            ? (parseFloat(audit.expected_qty) || 0)
            : (parseFloat(auditNotes.upstream_expected_qty) || 0);
        const evaluation = evalRes || evaluateAutoDeficitAudit(expectedQty, rawMissingQty, reportedQty);
        const intermediateOps = auditNotes.intermediate_ops || [];
        const upstreamOpNum = auditNotes.upstream_op_num;
        const upstreamOpName = auditNotes.upstream_op_name;
        const upstreamMachine = auditNotes.upstream_machine;
        const reportedOpNum = auditNotes.reported_op_num;
        const reportedOpName = auditNotes.reported_op_name;
        const reportedMachine = auditNotes.reported_machine;

        const { data: pendingList } = await client
            .from('material_requests')
            .select('*')
            .ilike('part_name', escapeSpotIlike(partName))
            .eq('status', 'Чакаща')
            .order('created_at', { ascending: false })
            .limit(40);

        const normCtx = v => String(v || '').trim().toLowerCase();
        const auditTargetPart = String(auditNotes.audit_target_part || (audit && audit.part_code) || '').trim();
        const auditTargetPartNorm = normCtx(auditTargetPart);
        const upstreamOpNumStr = (upstreamOpNum !== undefined && upstreamOpNum !== null && String(upstreamOpNum).trim() !== '') ? String(upstreamOpNum).trim() : '';
        const upstreamMachNorm = normCtx(upstreamMachine);
        const reportedOpNumStr = (reportedOpNum !== undefined && reportedOpNum !== null && String(reportedOpNum).trim() !== '') ? String(reportedOpNum).trim() : '';

        const parsedDiscReqs = (pendingList || []).map(r => {
            let n = {};
            try { n = JSON.parse(r.notes || '{}'); } catch (e) { n = {}; }
            return { row: r, notes: n };
        }).filter(({ notes: n }) =>
            n.type === 'discrepancy' &&
            n.phase !== 'waiting_sibling_branches' &&
            n.branch_role !== 'parent_barrier'
        );

        const scoreReqMatch = ({ row: r, notes: n }) => {
            let score = 0;
            if (n.phase === 'spot_audit_pending' || !n.phase) score += 100;
            const reqTargetPart = normCtx(r.target_part || n.target_part);
            if (auditTargetPartNorm && reqTargetPart) {
                if (reqTargetPart === auditTargetPartNorm) score += 50;
                else return -1; // Different target_part in a parallel branch must never match
            }
            const reqUpOp = String(n.upstream_op_num !== undefined && n.upstream_op_num !== null ? n.upstream_op_num : (r.target_op_num || '')).trim();
            if (upstreamOpNumStr && reqUpOp) {
                if (reqUpOp === upstreamOpNumStr) score += 20;
                else score -= 5;
            }
            const reqUpMach = normCtx(n.upstream_machine || r.target_machine);
            if (upstreamMachNorm && reqUpMach && reqUpMach === upstreamMachNorm) score += 10;
            const reqRepOp = String(n.reported_by_op_num !== undefined && n.reported_by_op_num !== null ? n.reported_by_op_num : '').trim();
            if (reportedOpNumStr && reqRepOp && reqRepOp === reportedOpNumStr) score += 5;
            return score;
        };

        const rankedDiscReqs = parsedDiscReqs
            .map(item => ({ row: item.row, score: scoreReqMatch(item) }))
            .filter(item => item.score >= 0)
            .sort((a, b) => b.score - a.score)
            .map(item => item.row);

        const fallbackDiscReqs = rankedDiscReqs;

        if (evaluation.hasTransit) {
            // СЛУЧАЙ А: Физически липсват бройки пред предходната операция с буфер (пълен или частичен транзит!)
            // Не пипаме ръчно inventory на upstream операцията: при каскадно доотчитане тригерът ще извади точните бройки.
            const cascadeQty = evaluation.transitQty;
            if (intermediateOps.length > 0) {
                const nextOp = intermediateOps[0];
                const remainingOps = intermediateOps.slice(1);

                const prevReqNotes = (fallbackDiscReqs && fallbackDiscReqs[0] && fallbackDiscReqs[0].notes)
                    ? (() => { try { return JSON.parse(fallbackDiscReqs[0].notes); } catch(e) { return {}; } })()
                    : {};
                const targetCascadePart = nextOp.part || auditNotes.audit_target_part || (audit && audit.part_code) || partName;
                const stepMissingQty = (evaluation.overReportedQty > 0)
                    ? cascadeQty
                    : (nextOp.missingQty ? Math.min(nextOp.missingQty, cascadeQty) : cascadeQty);
                const nextNotes = {
                    type: 'discrepancy',
                    phase: 'reconciliation_cascade',
                    cascade_group_id: prevReqNotes.cascade_group_id || null,
                    branch_role: prevReqNotes.branch_role || null,
                    reported_by_part: partName,
                    reported_qty: auditNotes.reported_qty,
                    reported_by_op_num: reportedOpNum,
                    reported_by_op_name: reportedOpName,
                    missing_qty: stepMissingQty,
                    original_missing_qty: rawMissingQty,
                    transit_qty: evaluation.transitQty,
                    over_reported_qty: evaluation.overReportedQty,
                    remaining_diff: evaluation.remainingDiff,
                    current_reconcile_op: nextOp,
                    remaining_cascade_ops: remainingOps,
                    upstream_op_num: upstreamOpNum,
                    upstream_op_name: upstreamOpName,
                    upstream_machine: upstreamMachine,
                    upstream_confirmed_qty: evaluation.reportedQty,
                    upstream_expected_qty: evaluation.expectedQty,
                    target_part: targetCascadePart,
                    target_op_num: nextOp.opNum,
                    target_op_name: nextOp.opName,
                    target_machine: nextOp.machine,
                    audit_confirmed_by: worker,
                    audit_result: 'TRANSIT_CONFIRMED'
                };

                const extraWarnings = [];
                if (evaluation.overReportedQty > 0) {
                    extraWarnings.push(`Внимание: ${evaluation.overReportedQty} бр. остават надписани на Оп. ${reportedOpNum} (${reportedOpName})`);
                }
                if (evaluation.remainingDiff < 0) {
                    extraWarnings.push(`Допълнителна липса пред ${upstreamMachine}: ${evaluation.remainingDiff} бр.`);
                }
                const extraTxt = extraWarnings.length > 0 ? ` [${extraWarnings.join('; ')}]` : '';

                const nextReasons = `Разминаване в отчетите: Ревизията на Оп. ${upstreamOpNum} (${upstreamOpName}) на ${upstreamMachine} потвърди ${evaluation.reportedQty} бр. при очаквани ${evaluation.expectedQty} бр. (${cascadeQty} бр. са преминали транзит). Моля, доотчетете ${cascadeQty} бр. на Оп. ${nextOp.opNum} (${nextOp.opName}) на ${nextOp.machine}!${extraTxt}`;

                if (fallbackDiscReqs && fallbackDiscReqs.length > 0) {
                    const { error: reqUpdErr } = await client
                        .from('material_requests')
                        .update({
                            target_part: targetCascadePart,
                            target_op_num: String(nextOp.opNum),
                            target_op_name: nextOp.opName,
                            target_machine: nextOp.machine,
                            reasons: nextReasons,
                            notes: JSON.stringify(nextNotes)
                        })
                        .eq('id', fallbackDiscReqs[0].id);
                    if (reqUpdErr) throw reqUpdErr;
                } else {
                    const { error: reqInsErr } = await client
                        .from('material_requests')
                        .insert([{
                            task_id: 'reconcile_' + Date.now(),
                            part_name: partName,
                            op_name: nextOp.opName,
                            machine: nextOp.machine,
                            operator: worker,
                            status: 'Чакаща',
                            reasons: nextReasons,
                            target_part: targetCascadePart,
                            target_op_num: String(nextOp.opNum),
                            target_op_name: nextOp.opName,
                            target_machine: nextOp.machine,
                            notes: JSON.stringify(nextNotes)
                        }]);
                    if (reqInsErr) throw reqInsErr;
                }
            } else if (fallbackDiscReqs && fallbackDiscReqs.length > 0) {
                const hasIssue = evaluation.overReportedQty > 0 || evaluation.remainingDiff < 0;
                let prevA2Notes = {};
                try { prevA2Notes = JSON.parse(fallbackDiscReqs[0].notes || '{}'); } catch (e) {}
                const a2Phase = evaluation.overReportedQty > 0
                    ? 'over_reporting_detected'
                    : (evaluation.remainingDiff < 0 ? 'upstream_shortage' : 'transit_confirmed');
                const transitNotes = {
                    type: 'discrepancy',
                    phase: a2Phase,
                    cascade_group_id: prevA2Notes.cascade_group_id || null,
                    branch_role: prevA2Notes.branch_role || null,
                    reported_by_part: partName,
                    reported_qty: auditNotes.reported_qty,
                    reported_by_op_num: reportedOpNum,
                    reported_by_op_name: reportedOpName,
                    missing_qty: rawMissingQty,
                    transit_qty: evaluation.transitQty,
                    over_reported_qty: evaluation.overReportedQty,
                    remaining_diff: evaluation.remainingDiff,
                    upstream_op_num: upstreamOpNum,
                    upstream_op_name: upstreamOpName,
                    upstream_machine: upstreamMachine,
                    upstream_confirmed_qty: evaluation.reportedQty,
                    upstream_expected_qty: evaluation.expectedQty,
                    audit_confirmed_by: worker,
                    audit_result: 'TRANSIT_CONFIRMED'
                };
                const transitReasons = `Ревизията на Оп. ${upstreamOpNum} (${upstreamOpName}) на ${upstreamMachine} потвърди ${evaluation.reportedQty} бр. при очаквани ${evaluation.expectedQty} бр. (${cascadeQty} бр. потвърден транзит, без междинни операции).` +
                    (evaluation.overReportedQty > 0 ? ` Надписани на Оп. ${reportedOpNum}: ${evaluation.overReportedQty} бр.` : '') +
                    (evaluation.remainingDiff < 0 ? ` Допълнителна липса пред ${upstreamMachine}: ${evaluation.remainingDiff} бр.` : '');
                const updPayload = {
                    reasons: transitReasons,
                    notes: JSON.stringify(transitNotes)
                };
                if (!hasIssue) {
                    updPayload.status = 'Осигурена';
                    updPayload.resolved_at = new Date().toISOString();
                    updPayload.resolved_by = `${worker} (потвърден транзит ${cascadeQty} бр.)`;
                }
                const { error: updTransitErr } = await client
                    .from('material_requests')
                    .update(updPayload)
                    .eq('id', fallbackDiscReqs[0].id);
                if (updTransitErr) throw updTransitErr;
                if (!hasIssue && typeof window.tryPromoteWaitingParentBarriers === 'function') {
                    let prevNotes = {};
                    try { prevNotes = JSON.parse(fallbackDiscReqs[0].notes || '{}'); } catch (e) {}
                    if (prevNotes && prevNotes.cascade_group_id && prevNotes.branch_role === 'child_branch') {
                        await window.tryPromoteWaitingParentBarriers(prevNotes.cascade_group_id);
                    }
                }
            }
        } else {
            // СЛУЧАЙ Б: Всички очаквани бройки стоят физически пред машината -> грешка/надписване при последния отчет!
            const alertNotes = {
                type: 'discrepancy',
                phase: 'over_reporting_detected',
                reported_by_part: partName,
                reported_qty: auditNotes.reported_qty,
                reported_by_op_num: reportedOpNum,
                reported_by_op_name: reportedOpName,
                missing_qty: rawMissingQty,
                upstream_op_num: upstreamOpNum,
                upstream_op_name: upstreamOpName,
                upstream_machine: upstreamMachine,
                upstream_confirmed_qty: evaluation.reportedQty,
                upstream_expected_qty: evaluation.expectedQty,
                audit_confirmed_by: worker,
                audit_result: 'STOCK_PRESENT'
            };

            const alertReasons = `🚨 Внимание: Оп. ${upstreamOpNum} (${upstreamOpName}) на ${upstreamMachine} потвърди физическа наличност от ${evaluation.reportedQty} бр. (очаквани ${evaluation.expectedQty} бр.)! Грешка при отчет на Оп. ${reportedOpNum} (${reportedOpName}) - надписани ${rawMissingQty} бр. Сигнал към Началник смяна.`;

            if (fallbackDiscReqs && fallbackDiscReqs.length > 0) {
                let prevBNotes = {};
                try { prevBNotes = JSON.parse(fallbackDiscReqs[0].notes || '{}'); } catch (e) {}
                alertNotes.cascade_group_id = prevBNotes.cascade_group_id || null;
                alertNotes.branch_role = prevBNotes.branch_role || null;
                const { error: reqOverUpdErr } = await client
                    .from('material_requests')
                    .update({
                        target_part: partName,
                        target_machine: reportedMachine || 'Склад',
                        target_op_num: String(reportedOpNum),
                        target_op_name: reportedOpName,
                        reasons: alertReasons,
                        notes: JSON.stringify(alertNotes)
                    })
                    .eq('id', fallbackDiscReqs[0].id);
                if (reqOverUpdErr) throw reqOverUpdErr;
            } else {
                const { error: reqOverInsErr } = await client
                    .from('material_requests')
                    .insert([{
                        task_id: 'overrep_' + Date.now(),
                        part_name: partName,
                        op_name: reportedOpName,
                        machine: reportedMachine || 'Обща',
                        operator: worker,
                        status: 'Чакаща',
                        reasons: alertReasons,
                        target_part: partName,
                        target_op_num: String(reportedOpNum),
                        target_op_name: reportedOpName,
                        target_machine: reportedMachine || 'Склад',
                        notes: JSON.stringify(alertNotes)
                    }]);
                if (reqOverInsErr) throw reqOverInsErr;
            }
        }
    } catch(err) {
        console.error('handleAutoDeficitAuditResult error:', err);
    }
}

