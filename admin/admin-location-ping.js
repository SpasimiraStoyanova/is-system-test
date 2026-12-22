// ==============================================================================
// admin-location-ping.js - Silent location ping & check history
// Extracted verbatim from admin/admin-core.js (Architecture Stage 6)
// ==============================================================================

// ==============================================================================
// ДИСКРЕТНА / ВНЕЗАПНА ПРОВЕРКА НА ЛОКАЦИЯ В РЕАЛНО ВРЕМЕ
// ==============================================================================

async function sendSilentPingPushNotification(targetEmail, pushText = '🔄 Синхронизиране на работния плот') {
    if (!targetEmail) return false;

    const terminalUrl = window.location.origin + window.location.pathname.replace(/[^/]*$/, '') + 'terminal.html';

    try {
        const { data, error } = await client.functions.invoke('send-push', {
            body: {
                type: 'silent_ping',
                targetEmail: targetEmail.toLowerCase().trim(),
                pushText,
                terminalUrl
            }
        });
        if (error || !data?.ok) {
            console.warn("OneSignal Push error:", error?.message || data?.error || 'unknown');
            return false;
        }
        return true;
    } catch (e) {
        console.warn("OneSignal Push connection error:", e);
        return false;
    }
}

let _chekiraniyaPingSyncLock = Promise.resolve();
function runWithChekiraniyaPingSyncLock(taskFn) {
    const next = _chekiraniyaPingSyncLock.then(() => taskFn(), () => taskFn());
    _chekiraniyaPingSyncLock = next.catch(() => {});
    return next;
}

function buildSafeGoogleMapsUrl(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return '';
    const latNum = Number(lat);
    const lngNum = Number(lng);
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return '';
    if (latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) return '';
    return `https://www.google.com/maps?q=${encodeURIComponent(`${latNum},${lngNum}`)}`;
}

window.openSilentLocationCheckModal = async function () {
    if (window.isViewerMode && window.isViewerMode()) {
        if (typeof window.showViewerReadOnlyAlert === 'function') window.showViewerReadOnlyAlert();
        return;
    }
    Swal.fire({ title: 'Зареждане на служителите...', didOpen: () => Swal.showLoading() });

    try {
        // 1. Всички активни служители от персонал
        const { data: workers, error: wErr } = await client
            .from('personal')
            .select('Име, Имейл, Длъжност')
            .eq('Статус', 'Активен')
            .order('Име');

        if (wErr) throw wErr;
        if (!workers || workers.length === 0) {
            Swal.fire('Информация', 'Няма намерени активни служители.', 'info');
            return;
        }

        // 2. Днешни чекирания за смяна (гледаме само Влизане / Излизане, игнорираме 'Проверка локация' и съобщения)
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const { data: todayLogs } = await client
            .from('chekiraniya')
            .select('Имейл, Действие, Време')
            .gte('Време', todayStart.toISOString())
            .in('Действие', ['Влизане', 'Излизане', 'Авто излизане'])
            .order('Време', { ascending: false });

        const statusMap = {};
        if (todayLogs) {
            todayLogs.forEach(log => {
                const em = (log['Имейл'] || '').toLowerCase().trim();
                if (!statusMap[em]) {
                    statusMap[em] = log['Действие'];
                }
            });
        }

        // Подреждане: първо тези с 'Влизане' днес (на смяна)
        workers.sort((a, b) => {
            const emA = (a['Имейл'] || '').toLowerCase().trim();
            const emB = (b['Имейл'] || '').toLowerCase().trim();
            let stA = statusMap[emA] === 'Влизане' ? 1 : 0;
            let stB = statusMap[emB] === 'Влизане' ? 1 : 0;
            if (stA !== stB) return stB - stA;
            return (a['Име'] || '').localeCompare(b['Име'] || '', 'bg');
        });

        const optionsHtml = workers.map(w => {
            const em = (w['Имейл'] || '').toLowerCase().trim();
            const lastSt = statusMap[em];
            let badgeText = '⚪ Не е чекиран за днес';
            if (lastSt === 'Влизане') badgeText = '🟢 На смяна (Влязъл)';
            else if (lastSt === 'Излизане' || lastSt === 'Авто излизане') badgeText = '🔴 Изписан';
            return `<option value="${escapeHtml(w['Имейл'])}" data-name="${escapeHtml(w['Име'] || w['Имейл'])}">${escapeHtml(w['Име'] || w['Имейл'])} — ${badgeText}</option>`;
        }).join('');

        const { value: selectedEmail } = await Swal.fire({
            title: '🕵️ Дискретна проверка на локация',
            width: 580,
            html: `
                <div style="text-align: left; font-size: 0.9em; display: flex; flex-direction: column; gap: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">
                        <span style="font-weight: 800; color: #7c3aed; font-size: 0.95em;">📍 Нова проверка</span>
                        <button type="button" onclick="openLocationChecksHistoryModal()" style="background: #f1f5f9; border: 1px solid #cbd5e1; color: #475569; padding: 4px 10px; border-radius: 6px; font-weight: 800; font-size: 0.82em; cursor: pointer;">
                            📜 Виж дневника на проверките ➔
                        </button>
                    </div>
                    <div style="background: #fdf4ff; border: 1.5px solid #e9d5ff; border-radius: 10px; padding: 12px 14px; font-size: 0.88em; color: #6b21a8; line-height: 1.45;">
                        🤫 <b>Напълно невидимо за служителя:</b><br>
                        Терминалът на служителя ще измери спътниковите GPS координати <b>без звук, без известие и без съобщение на екрана</b>.
                        Резултатът ще се отрази веднага като нов ред в таблица <b>„Хронология Чекирания“</b> с точен час, разстояние и линк към Google Maps.
                    </div>

                    <div>
                        <label style="font-weight: 700; color: #334155; display: block; margin-bottom: 6px;">
                            Изберете служител за измерване на координатите:
                        </label>
                        <select id="swalPingWorkerSelect" class="swal2-input" style="margin: 0; width: 100%; box-sizing: border-box; height: 42px; font-weight: 700;">
                            ${optionsHtml}
                        </select>
                    </div>

                    <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 12px 14px;">
                        <label style="display: flex; align-items: center; gap: 8px; font-weight: 700; color: #1e293b; cursor: pointer;">
                            <input type="checkbox" id="swalPingSendPush" checked style="width: 18px; height: 18px; accent-color: #7c3aed; cursor: pointer;" onchange="document.getElementById('swalPingPushWrap').style.display = this.checked ? 'block' : 'none';">
                            <span>📲 Изпрати дискретно Push известие към телефона</span>
                        </label>
                        <div id="swalPingPushWrap" style="margin-top: 10px; display: block;">
                            <label style="font-size: 0.82em; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">
                                Текст на известието (рутинно, без да подсказва за локация):
                            </label>
                            <select id="swalPingPushPreset" class="swal2-input" style="margin: 0 0 6px 0; width: 100%; box-sizing: border-box; height: 38px; font-size: 0.88em; font-weight: 700;" onchange="if(this.value!=='custom'){document.getElementById('swalPingPushText').value=this.value;}">
                                <option value="🔄 Синхронизиране на работния плот" selected>🔄 Синхронизиране на работния плот (Препоръчително)</option>
                                <option value="📋 Обновен производствен график">📋 Обновен производствен график</option>
                                <option value="⚙️ Актуализация на сесията">⚙️ Актуализация на сесията</option>
                                <option value="📶 Връзката със сървъра е възстановена">📶 Връзката със сървъра е възстановена</option>
                                <option value="custom">✏️ Друг собствен текст...</option>
                            </select>
                            <input type="text" id="swalPingPushText" class="swal2-input" value="🔄 Синхронизиране на работния плот" placeholder="Текст на известието" style="margin: 0; width: 100%; box-sizing: border-box; height: 38px; font-size: 0.9em; font-weight: 600;">
                            <div style="font-size: 0.78em; color: #94a3b8; margin-top: 5px; line-height: 1.35;">
                                💡 Известието изглежда като нормална фонова синхронизация на софтуера. Служителят просто го докосва, терминалът се отваря и веднага тихо прихваща координатите. <b>Не се изисква нищо от него и никой няма да дойде да пита!</b>
                            </div>
                        </div>
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '📍 Измери локация сега',
            cancelButtonText: 'Отказ',
            confirmButtonColor: '#7c3aed',
            preConfirm: () => {
                const sel = document.getElementById('swalPingWorkerSelect');
                if (!sel || !sel.value) {
                    Swal.showValidationMessage('Моля, изберете служител!');
                    return false;
                }
                const sendPush = document.getElementById('swalPingSendPush')?.checked || false;
                const pushText = document.getElementById('swalPingPushText')?.value.trim() || '🔄 Синхронизиране на работния плот';
                return {
                    email: sel.value,
                    name: sel.options[sel.selectedIndex]?.dataset?.name || sel.value,
                    sendPush: sendPush,
                    pushText: pushText
                };
            }
        });

        if (!selectedEmail) return;

        const { email: targetEmail, name: targetName } = selectedEmail;
        const adminActor = getAdminDisplayName();

        // Създаваме заявката в таблица location_ping_requests
        const { data: pingRow, error: pErr } = await client
            .from('location_ping_requests')
            .insert([{
                worker_email: targetEmail,
                worker_name: targetName,
                requested_by: adminActor,
                status: 'PENDING'
            }])
            .select()
            .single();

        if (pErr) throw pErr;

        // Изпращаме дискретното Push известие, ако е избрано
        if (selectedEmail.sendPush) {
            try {
                const pushSent = await sendSilentPingPushNotification(targetEmail, selectedEmail.pushText);
                if (!pushSent) {
                    console.warn('Silent ping push notification failed or was not delivered.');
                }
            } catch (pushErr) {
                console.warn('Silent ping push error:', pushErr);
            }
        }

        let timeLeft = 12;
        let pingChannel = null;
        let pollTimer = null;
        let hasResolved = false;

        Swal.fire({
            title: `📡 Извличане на GPS за ${escapeHtml(targetName)}`,
            allowOutsideClick: false,
            showConfirmButton: false,
            showCancelButton: true,
            cancelButtonText: 'Спри изчакването',
            html: `
                <div style="font-size: 0.95em; color: #475569; padding: 10px 0; line-height: 1.5;">
                    Свързване със сателитния приемник на устройството...<br>
                    <div style="font-size: 1.6em; font-weight: 900; color: #7c3aed; margin: 12px 0;">
                        ⏱️ <span id="locPingTimer">${timeLeft}</span> сек
                    </div>
                    <div style="font-size: 0.82em; color: #94a3b8; font-style: italic;">
                        (Служителят не вижда нищо на своя телефон/таблет)
                    </div>
                </div>
            `,
            didOpen: () => {
                const timerSpan = document.getElementById('locPingTimer');

                let isCheckingDone = false;
                const checkDone = async () => {
                    if (hasResolved || isCheckingDone) return;
                    isCheckingDone = true;
                    try {
                        const { data: chk } = await client
                            .from('location_ping_requests')
                            .select('*')
                            .eq('id', pingRow.id)
                            .single();

                        if (chk && chk.status === 'SUCCESS') {
                            finishPingSuccess(chk);
                        }
                    } finally {
                        isCheckingDone = false;
                    }
                };

                // Realtime абонамент
                try {
                    pingChannel = client.channel('loc-ping-' + pingRow.id)
                        .on('postgres_changes', {
                            event: 'UPDATE',
                            schema: 'public',
                            table: 'location_ping_requests',
                            filter: `id=eq.${pingRow.id}`
                        }, (payload) => {
                            if (payload.new && payload.new.status === 'SUCCESS') {
                                finishPingSuccess(payload.new);
                            }
                        })
                        .subscribe();
                } catch (e) { }

                pollTimer = setInterval(async () => {
                    if (hasResolved) return;
                    timeLeft--;
                    if (timerSpan) timerSpan.innerText = Math.max(0, timeLeft);
                    await checkDone();
                    if (timeLeft <= 0 && !hasResolved) {
                        finishPingTimeout();
                    }
                }, 1000);
            },
            willClose: () => {
                if (pollTimer) clearInterval(pollTimer);
                if (pingChannel) client.removeChannel(pingChannel);
            }
        });

        const finishPingSuccess = async (resultData) => {
            if (hasResolved) return;
            hasResolved = true;
            if (pollTimer) clearInterval(pollTimer);
            if (pingChannel) client.removeChannel(pingChannel);

            // Резервен запис в chekiraniya от страна на Администратора (сериализиран срещу конкурентни синхронизации)
            try {
                await runWithChekiraniyaPingSyncLock(async () => {
                    const pingTargetEmail = targetEmail || (resultData && resultData.worker_email);
                    if (pingTargetEmail) {
                        const pingTime = resultData.responded_at || resultData.created_at || new Date().toISOString();
                        const pingMs = new Date(normalizeUtcIsoString(pingTime)).getTime();
                        const windowStart = new Date((Number.isFinite(pingMs) ? pingMs : Date.now()) - 120000).toISOString();
                        const windowEnd = new Date((Number.isFinite(pingMs) ? pingMs : Date.now()) + 120000).toISOString();
                        const safePingEmailLike = String(pingTargetEmail).trim().replace(/[\\%_]/g, '\\$&');
                        const { data: existingRows } = await client.from('chekiraniya')
                            .select('id')
                            .ilike('Имейл', safePingEmailLike)
                            .eq('Действие', 'Проверка локация')
                            .gte('Време', windowStart)
                            .lte('Време', windowEnd);

                        if (!existingRows || existingRows.length === 0) {
                            const coords = (resultData.result_lat != null && resultData.result_lng != null) ? `${resultData.result_lat},${resultData.result_lng}` : 'Няма GPS';
                            await client.from('chekiraniya').insert([{
                                "Имейл": pingTargetEmail,
                                "Действие": "Проверка локация",
                                "Време": pingTime,
                                "Локация": coords,
                                "Бележка": resultData.result_note || (resultData.result_distance !== null ? `В обекта (~${resultData.result_distance}м)` : 'В обекта')
                            }]);
                        }
                    }
                });
            } catch (fallbackErr) {
                console.warn('Fallback insert chekiraniya error:', fallbackErr);
            }

            if (typeof playNotificationChime === 'function') playNotificationChime();
            if (window.invalidateAdminCache) window.invalidateAdminCache('chekiraniya');
            if (currentTab === 'chekiraniya') {
                loadCurrentTableData(true);
            }

            const isOutside = (resultData.result_note && resultData.result_note.includes('ИЗВЪН ОБЕКТА')) || (Number(resultData.result_distance) > 200);
            const distStr = (resultData.result_distance !== null && resultData.result_distance !== undefined) ? `${escapeHtml(resultData.result_distance)} м` : 'Неизвестно';
            const mapsUrl = buildSafeGoogleMapsUrl(resultData.result_lat, resultData.result_lng);
            const mapsBtn = mapsUrl
                ? `<div style="margin-top: 14px;"><a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="background:#2563eb; color:white; padding:8px 16px; border-radius:8px; font-weight:800; text-decoration:none; display:inline-flex; align-items:center; gap:6px;">📍 Отвори точната локация в Google Maps</a></div>`
                : '';

            Swal.fire({
                icon: isOutside ? 'warning' : 'success',
                title: isOutside ? '🚨 ИЗВЪН ОБЕКТА!' : '🟢 В ОБЕКТА',
                width: 550,
                html: `
                    <div style="text-align: left; font-size: 0.95em; line-height: 1.5;">
                        <div>Служител: <b>${escapeHtml(targetName)}</b> (${escapeHtml(targetEmail)})</div>
                        <div style="margin-top: 4px;">Разстояние от цеха: <b style="color:${isOutside ? '#dc2626' : '#15803d'}; font-size:1.1em;">${distStr}</b></div>
                        <div style="margin-top: 4px;">Час на засичане: <b>${new Date(resultData.responded_at || Date.now()).toLocaleTimeString('bg-BG')}</b></div>
                        <div style="margin-top: 4px; font-size: 0.85em; color: #64748b;">Бележка: ${escapeHtml(resultData.result_note || '')}</div>
                        ${mapsBtn}
                        <div style="margin-top: 14px; padding: 8px 12px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; font-size: 0.85em; color: #166534; font-weight: 700;">
                            ✅ Записът за проверката вече е добавен в таблица „Хронология Чекирания“!
                        </div>
                    </div>
                `,
                confirmButtonText: 'Разбрах',
                confirmButtonColor: '#2563eb'
            });
        };

        const finishPingTimeout = () => {
            if (hasResolved) return;
            hasResolved = true;
            if (pollTimer) clearInterval(pollTimer);
            if (pingChannel) client.removeChannel(pingChannel);

            Swal.fire({
                icon: 'info',
                title: selectedEmail.sendPush ? '📲 Изпратено е известие към телефона' : '⏳ Устройството в момента спи',
                width: 580,
                html: `
                    <div style="text-align: left; font-size: 0.92em; line-height: 1.5; color: #334155;">
                        <p style="margin-top: 0;">
                            Телефонът на <b>${escapeHtml(targetName)}</b> в момента спи с изгасен екран в джоба.
                            ${selectedEmail.sendPush ? `<br>Към телефона му беше изпратено дискретно известие: <b>„${escapeHtml(selectedEmail.pushText)}“</b>.` : ''}
                        </p>
                        <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 8px; padding: 10px 14px; font-size: 0.88em; color: #475569;">
                            ℹ️ <b>Какво следва:</b> В момента, в който служителят докосне известието и отвори терминала (или отключи телефона си), координатите му <b>ще се запишат автоматично в таблица „Чекирания“</b> без да се изисква абсолютно нищо от него!
                        </div>
                    </div>
                `,
                confirmButtonText: 'Разбрах',
                confirmButtonColor: '#7c3aed'
            });
        };

    } catch (err) {
        Swal.fire('Грешка', 'Неуспешна проверка: ' + err.message, 'error');
    }
};

// ==============================================================================
// ДНЕВНИК / ИСТОРИЯ НА ИЗНЕЗАДВАЩИТЕ ПРОВЕРКИ НА ЛОКАЦИЯ
// ==============================================================================
window.openLocationChecksHistoryModal = async function () {
    Swal.fire({ title: 'Зареждане на дневника...', didOpen: () => Swal.showLoading() });

    try {
        const { data: pings, error } = await client
            .from('location_ping_requests')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100);

        if (error) {
            if (error.code === '42P01') {
                Swal.fire('Информация', 'Таблицата за проверки още не е създадена в базата данни.', 'info');
                return;
            }
            throw error;
        }

        if (!pings || pings.length === 0) {
            Swal.fire({
                title: '📜 Дневник на проверките',
                html: '<div style="padding: 25px; color: #64748b; font-size: 0.95em;">Все още няма регистрирани проверки на локация.</div>',
                icon: 'info',
                confirmButtonColor: '#7c3aed'
            });
            return;
        }

        let rowsHtml = pings.map((p) => {
            const timeStr = p.responded_at
                ? new Date(p.responded_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : (p.created_at ? new Date(p.created_at).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-');

            let statusBadge = '<span style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; padding:2px 7px; border-radius:6px; font-weight:800; font-size:0.8em;">⏳ Чакаща (спи)</span>';
            const isOutside = (p.result_note && p.result_note.includes('ИЗВЪН ОБЕКТА')) || (p.result_distance > 200);

            if (p.status === 'SUCCESS') {
                if (isOutside) {
                    statusBadge = '<span style="background:#fef2f2; color:#dc2626; border:1.5px solid #fecaca; padding:2px 7px; border-radius:6px; font-weight:800; font-size:0.8em;">🚨 ИЗВЪН ОБЕКТА</span>';
                } else {
                    statusBadge = '<span style="background:#f0fdf4; color:#15803d; border:1px solid #bbf7d0; padding:2px 7px; border-radius:6px; font-weight:800; font-size:0.8em;">🟢 В обекта</span>';
                }
            }

            const distStr = (p.result_distance !== null && p.result_distance !== undefined) ? `<b>${escapeHtml(p.result_distance)} м</b>` : '<span style="color:#94a3b8;">-</span>';
            const mapUrl = buildSafeGoogleMapsUrl(p.result_lat, p.result_lng);
            const mapLink = mapUrl
                ? `<a href="${escapeHtml(mapUrl)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb; font-weight:bold; text-decoration:none; font-size:0.88em; background:#eff6ff; padding:2px 6px; border-radius:4px; border:1px solid #bfdbfe;">📍 Карта</a>`
                : '<span style="color:#94a3b8;">-</span>';

            return `
                <tr style="border-bottom: 1px solid #e2e8f0; font-size: 0.88em;">
                    <td style="padding: 7px 8px; color: #475569;">${escapeHtml(timeStr)}</td>
                    <td style="padding: 7px 8px;">
                        <div style="font-weight: 800; color: #1e293b;">${escapeHtml(p.worker_name || p.worker_email)}</div>
                        <div style="font-size: 0.78em; color: #64748b;">${escapeHtml(p.worker_email)}</div>
                    </td>
                    <td style="padding: 7px 8px; text-align: center;">${statusBadge}</td>
                    <td style="padding: 7px 8px; text-align: center;">${distStr}</td>
                    <td style="padding: 7px 8px; text-align: center;">${mapLink}</td>
                    <td style="padding: 7px 8px; font-size: 0.8em; color: #64748b;">${escapeHtml(p.requested_by || 'Админ')}</td>
                </tr>
            `;
        }).join('');

        const isViewer = (typeof window.isViewerMode === 'function' && window.isViewerMode());
        Swal.fire({
            title: '📜 Дневник: Изненадващи проверки на локация',
            width: 780,
            html: `
                <div style="text-align: left; max-height: 460px; overflow-y: auto;">
                    <table style="width: 100%; border-collapse: collapse;">
                        <thead>
                            <tr style="background: #f1f5f9; border-bottom: 2px solid #cbd5e1; text-align: left; font-size: 0.82em; color: #475569;">
                                <th style="padding: 8px;">Време</th>
                                <th style="padding: 8px;">Служител</th>
                                <th style="padding: 8px; text-align: center;">Резултат</th>
                                <th style="padding: 8px; text-align: center;">Разстояние</th>
                                <th style="padding: 8px; text-align: center;">Google Maps</th>
                                <th style="padding: 8px;">Заявил</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
            `,
            showCancelButton: !isViewer,
            confirmButtonText: isViewer ? 'Затвори' : '📍 Нова проверка сега',
            cancelButtonText: 'Затвори',
            confirmButtonColor: isViewer ? '#64748b' : '#7c3aed',
            cancelButtonColor: '#64748b'
        }).then((res) => {
            if (!isViewer && res.isConfirmed) {
                openSilentLocationCheckModal();
            }
        });

    } catch (err) {
        Swal.fire('Грешка', err.message, 'error');
    }
};
