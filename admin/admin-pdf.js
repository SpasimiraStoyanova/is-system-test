pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';

const PDF_BG_MONTHS = [
    'Януари', 'Февруари', 'Март', 'Април', 'Май', 'Юни',
    'Юли', 'Август', 'Септември', 'Октомври', 'Ноември', 'Декември'
];

async function processPDF(event) {
    if (window.isViewerMode && window.isViewerMode()) {
        if (event && event.target) event.target.value = '';
        return window.showViewerReadOnlyAlert();
    }
    const file = event.target.files[0]; if (!file) return; event.target.value = ''; 
    const now = new Date();
    const defaultMonth = PDF_BG_MONTHS[now.getMonth()];
    const defaultYear = now.getFullYear();
    const monthDatalistHtml = PDF_BG_MONTHS.map(m => `<option value="${m}"></option>`).join('');
    const { value: formValues } = await Swal.fire({
        title: 'Детайли за плана',
        html: `<label style="display:block; text-align:left; font-size:14px; margin-bottom:5px;">Месец на плана:</label><input id="swal-month" class="swal2-input" list="swal-month-list" value="${defaultMonth}"><datalist id="swal-month-list">${monthDatalistHtml}</datalist><label style="display:block; text-align:left; font-size:14px; margin-top:15px; margin-bottom:5px;">Година:</label><input id="swal-year" type="number" class="swal2-input" value="${defaultYear}">`,
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'Продължи',
        cancelButtonText: 'Отказ',
        preConfirm: () => {
            const m = document.getElementById('swal-month').value.trim();
            const yStr = document.getElementById('swal-year').value.trim();
            const yNum = Number(yStr);
            if (!m) {
                Swal.showValidationMessage('Моля, въведете месец на плана!');
                return false;
            }
            if (!yStr || !Number.isInteger(yNum) || yNum < 2000 || yNum > 2100) {
                Swal.showValidationMessage('Моля, въведете валидна година (напр. 2026)!');
                return false;
            }
            return [m, yNum];
        }
    });
    if (!formValues) return;
    const [targetMonth, targetYear] = [formValues[0], parseInt(formValues[1], 10)];
    if (!targetMonth || !Number.isInteger(targetYear) || targetYear < 2000 || targetYear > 2100) {
        Swal.fire('Грешка', 'Невалиден месец или година за плана.', 'error');
        return;
    }
    Swal.fire({ title: 'Прецизно сканиране...', text: 'Сверяване с Номенклатура и изолиране на колоните...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

    try {
        let nomData = [];
        if (typeof window.fetchAllAdminRows === 'function') {
            const { data, error: nomErr } = await window.fetchAllAdminRows('Номенклатура', '*');
            if (nomErr) throw nomErr;
            nomData = data || [];
        } else {
            let start = 0;
            const step = 1000;
            while (true) {
                const { data, error: nomErr } = await client.from('Номенклатура').select('*').range(start, start + step - 1);
                if (nomErr) throw nomErr;
                if (!data || data.length === 0) break;
                nomData = nomData.concat(data);
                if (data.length < step) break;
                start += step;
            }
        }
        const nomCanonicalMap = new Map();
        if (nomData) {
            nomData.forEach(n => {
                const detId = String(n['ID Детайл'] || '').trim();
                if (detId && !nomCanonicalMap.has(detId.toUpperCase())) {
                    nomCanonicalMap.set(detId.toUpperCase(), detId);
                }
            });
            nomData.forEach(n => {
                const intName = String(n['Вътрешно име'] || '').trim();
                if (intName) {
                    nomCanonicalMap.set(intName.toUpperCase(), intName);
                }
            });
        }
        const arrayBuffer = await file.arrayBuffer(); const pdf = await pdfjsLib.getDocument({data: arrayBuffer}).promise; let extractedPlan = []; 
        
        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i); const content = await page.getTextContent();
            let validItems = content.items.filter(item => item.str.trim() !== '').map(item => ({ text: item.str.trim(), x: item.transform[4], y: item.transform[5] }));
            let rows = [];
            validItems.forEach(item => { let added = false; for (let row of rows) { if (Math.abs(row.y - item.y) < 5) { row.items.push(item); added = true; break; } } if (!added) rows.push({ y: item.y, items: [item] }); });
            rows.forEach(row => {
                row.items.sort((a, b) => a.x - b.x); 
                let qtyIndex = row.items.findIndex(i => i.x < 80 && /^[\d,.]+$/.test(i.text.trim()));
                if (qtyIndex !== -1) {
                    let qtyItem = row.items[qtyIndex];
                    let partItem = row.items.find((i, idx) => idx > qtyIndex && i.x > 50 && i.x < 250);
                    if (partItem) {
                        let cleanQtyStr = qtyItem.text.trim().replace(/\s+/g, '');
                        if (/^\d{1,3}([.,]\d{3})+$/.test(cleanQtyStr)) {
                            cleanQtyStr = cleanQtyStr.replace(/[.,]/g, '');
                        } else {
                            cleanQtyStr = cleanQtyStr.replace(/,/g, '');
                        }
                        let qty = parseInt(cleanQtyStr, 10);
                        let partUpper = partItem.text.trim().toUpperCase();
                        let partCode = nomCanonicalMap.get(partUpper) || partUpper;
                        if (qty > 0 && qty < 100000 && partUpper.length > 2 && !partUpper.includes("PART")) {
                            extractedPlan.push({ 'Вътрешно име': partCode, 'Целево количество': qty, 'Месец': targetMonth, 'Година': targetYear, 'Статус': 'Активен', _existsInNom: nomCanonicalMap.has(partUpper) });
                        }
                    }
                }
            });
        }

        if (extractedPlan.length === 0) { Swal.fire('Внимание', 'Не открих валидни данни в първите две колони.', 'warning'); return; }

        // Автоматично генериране на задни капаци (phantoms) за специфичните три вида резолвери
        const phantoms = {
            "575-91001-9": "Ф63.4 204J",
            "h25-f1e": "Кв. Фл. 22108201Е",
            "575-60021": "Капак с китайски отливки"
        };
        let phantomRows = [];
        extractedPlan.forEach(p => {
            let code = String(p['Вътрешно име'] || '').trim().toLowerCase();
            if (phantoms[code]) {
                let phantomRaw = phantoms[code];
                let phantomUpper = phantomRaw.toUpperCase();
                let phantomName = nomCanonicalMap.get(phantomUpper) || phantomRaw;
                phantomRows.push({
                    'Вътрешно име': phantomName,
                    'Целево количество': p['Целево количество'],
                    'Месец': p['Месец'],
                    'Година': p['Година'],
                    'Статус': p['Статус'] || 'Активен',
                    _existsInNom: nomCanonicalMap.has(phantomUpper),
                    _isPhantom: true,
                    _forResolver: p['Вътрешно име']
                });
            }
        });
        if (phantomRows.length > 0) {
            extractedPlan.push(...phantomRows);
        }
        
        let summaryHtml = `<div style="max-height: 350px; overflow-y: auto; text-align: left; font-size: 14px; border: 1px solid #cbd5e1; padding: 12px; border-radius: 8px; background:#f8fafc;"><ol style="margin:0; padding-left:20px;">`;
        let hasWarnings = false;
        const esc = (typeof window.escapeHtml === 'function')
            ? window.escapeHtml
            : (s) => (s === undefined || s === null) ? '' : String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

        extractedPlan.forEach(p => {
            const safeName = esc(p['Вътрешно име']);
            const safeQty = esc(p['Целево количество']);
            let phantomNote = p._isPhantom ? ` <span style="font-size:0.82em; color:#0284c7; font-weight:bold;">(🔗 Автоматичен заден капак за ${esc(p._forResolver)})</span>` : '';
            if (p._existsInNom) { summaryHtml += `<li style="margin-bottom: 6px; padding-bottom:4px; border-bottom:1px dashed #e2e8f0;"><b style="color: #16a34a; font-size:1.1em;">${safeQty} бр.</b> — <span style="font-family:monospace; font-weight:bold; color:#1e3a8a;">${safeName}</span>${phantomNote}</li>`; } 
            else { hasWarnings = true; summaryHtml += `<li style="margin-bottom: 6px; padding-bottom:4px; border-bottom:1px dashed #e2e8f0; background-color: #fef2f2; padding: 6px; border-radius: 6px; border-left: 4px solid #dc2626;"><b style="color: #dc2626; font-size:1.1em;">${safeQty} бр.</b> — <span style="font-family:monospace; font-weight:bold; color:#dc2626;">${safeName}</span><br><span style="color:#991b1b; font-size:0.85em; font-weight:bold;">⚠️ Внимание: Този детайл липсва в Номенклатурата!</span></li>`; }
            delete p._existsInNom;
            delete p._isPhantom;
            delete p._forResolver; 
        });
        summaryHtml += `</ol></div>`;

        let titleText = hasWarnings ? `<span style="color:#dc2626;">⚠️ Открити поръчки: ${extractedPlan.length} реда</span>` : `Открити поръчки: ${extractedPlan.length} реда`;

        const confirmRes = await Swal.fire({ title: titleText, html: '<p style="font-size:13px; color:#64748b; margin-top:0;">Списъкът е генериран само от първите 2 колони (Количество и Детайл):</p>' + summaryHtml, icon: hasWarnings ? 'warning' : 'question', showCancelButton: true, confirmButtonColor: '#4338ca', cancelButtonColor: '#94a3b8', confirmButtonText: '🚀 Зареди в плана', cancelButtonText: 'Отказ' });
        
        if (confirmRes.isConfirmed) { 
            Swal.fire({ title: 'Записване...', allowOutsideClick: false, didOpen: () => Swal.showLoading() }); 
            const { error } = await client.from('plan').insert(extractedPlan); 
            if (error) throw error; 
            
            try {
                let skladDataRes = null;
                if (typeof window.computeSkladData === 'function') {
                    skladDataRes = await window.computeSkladData();
                }
                if (skladDataRes) {
                    const { data: prevSnaps } = await client.from('plan_snapshots')
                        .select('*')
                        .eq('plan_name', targetMonth)
                        .eq('plan_year', targetYear)
                        .eq('snapshot_type', 'start');
                    const { error: delSnapErr } = await client.from('plan_snapshots')
                        .delete()
                        .eq('plan_name', targetMonth)
                        .eq('plan_year', targetYear)
                        .eq('snapshot_type', 'start');
                    if (delSnapErr) throw delSnapErr;
                    const { error: snapErr } = await client.from('plan_snapshots').insert([{
                        plan_name: targetMonth,
                        plan_year: targetYear,
                        snapshot_type: 'start',
                        inventory_data: skladDataRes
                    }]);
                    if (snapErr) {
                        if (Array.isArray(prevSnaps) && prevSnaps.length > 0) {
                            await client.from('plan_snapshots').insert(prevSnaps.map(s => {
                                const c = { ...s };
                                delete c.id;
                                return c;
                            }));
                        }
                        throw snapErr;
                    }
                }
            } catch (snapErr) {
                console.error("Грешка при запазване на начален snapshot:", snapErr);
            }

            if (typeof window.invalidateAdminCache === 'function') {
                window.invalidateAdminCache('plan');
            }
            Swal.fire({ icon: 'success', title: 'Успех!', text: `Планът беше добавен успешно. Началният склад е запаметен.`, timer: 2000, showConfirmButton: false }); 
            if (typeof loadCurrentTableData === 'function') {
                loadCurrentTableData(true);
            } 
        }
    } catch (err) { console.error(err); Swal.fire('Грешка при импорта', err.message, 'error'); }
}
