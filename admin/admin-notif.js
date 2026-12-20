function escapeNotifHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function openNotificationDialog() {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return window.showViewerReadOnlyAlert();
    }
    const { data } = await client.from('personal').select('Имейл').eq('Статус', 'Активен');
    let emails = [];
    if (data) emails = [...new Set(data.map(i => i['Имейл']?.trim().toLowerCase()).filter(e => e))].sort();
    
    let optionsHtml = '<option value="ALL">Всички (Активен персонал)</option>';
    emails.forEach(e => {
        const safeEmail = escapeNotifHtml(e);
        optionsHtml += `<option value="${safeEmail}">${safeEmail}</option>`;
    });

    const { value: formValues } = await Swal.fire({
        title: 'Изпрати известие',
        html: `
            <label style="display:block; text-align:left; font-size:14px; font-weight:bold; margin-bottom:5px;">До кого:</label>
            <select id="notif-target" class="swal2-input" style="margin-top:0;">${optionsHtml}</select>
            <label style="display:block; text-align:left; font-size:14px; font-weight:bold; margin-top:15px; margin-bottom:5px;">Заглавие:</label>
            <input id="notif-title" class="swal2-input" style="margin-top:0;" value="Важно съобщение">
            <label style="display:block; text-align:left; font-size:14px; font-weight:bold; margin-top:15px; margin-bottom:5px;">Съобщение:</label>
            <textarea id="notif-body" class="swal2-textarea" style="margin-top:0;" placeholder="Напишете съобщението тук..."></textarea>
        `,
        focusConfirm: false, showCancelButton: true, confirmButtonText: 'Изпрати 🚀', cancelButtonText: 'Отказ', confirmButtonColor: '#4338ca',
        preConfirm: () => { return { target: document.getElementById('notif-target').value, title: document.getElementById('notif-title').value, body: document.getElementById('notif-body').value } }
    });

    if (formValues && formValues.body) sendOneSignalNotification(formValues.target, formValues.title, formValues.body);
}

async function sendOneSignalNotification(target, title, body) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return window.showViewerReadOnlyAlert();
    }
    Swal.fire({ title: 'Изпращане...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const terminalBaseUrl = (typeof window !== 'undefined' && window.location && /^https?:/i.test(window.location.protocol))
            ? new URL('terminal.html', window.location.href).href
            : 'https://is-systems.github.io/monitor-ceh/terminal.html';

        // 1. Записваме съобщението в таблица chekiraniya, за да се появи в терминала независимо от Push абонамента
        const { error: dbErr } = await client.from('chekiraniya').insert([{
            "Имейл": "СИСТЕМА",
            "Действие": "Съобщение",
            "Време": new Date().toISOString(),
            "Локация": target,
            "Бележка": title + "|||" + body
        }]);
        if (dbErr) throw new Error('Грешка при запис в базата: ' + dbErr.message);

        // 2. Изпращаме външното OneSignal Push известие през сървърната Edge функция send-push
        const { data: pushData, error: pushErr } = await client.functions.invoke('send-push', {
            body: {
                type: 'admin_broadcast',
                target,
                title,
                body,
                terminalUrl: terminalBaseUrl
            }
        });

        if (pushErr || !pushData?.ok) {
            const errMsg = pushErr?.message || pushData?.error || 'Неуспешно Push известие';
            console.warn('OneSignal send-push notice:', errMsg);
            Swal.fire(
                'Записано в терминала',
                `Съобщението е записано за терминала, но външното Push известие не беше доставено (${errMsg}).`,
                'warning'
            );
            return;
        }

        Swal.fire('Успех!', 'Известието беше изпратено успешно.', 'success');
    } catch (err) { console.error(err); Swal.fire('Грешка при изпращане', err.message, 'error'); }
}

// ==============================================================================
// AMCI ИЗВЕСТИЯ НА ТЕЛЕФОНА (GOOGLE PUSH WEBHOOK)
// ==============================================================================
// По сигурностни причини webhook URL не се съхранява в публичния код.
// Задава се локално в браузъра: localStorage.setItem('amci_notif_webhook_url', 'https://script.google.com/macros/...')
const DEFAULT_AMCI_NOTIF_WEBHOOK = "";

window.sendAmciPushNotification = async function (title, text) {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return false;
    }
    try {
        const webhookUrl = (localStorage.getItem('amci_notif_webhook_url') || DEFAULT_AMCI_NOTIF_WEBHOOK || '').trim();
        if (!webhookUrl || !/^https:\/\/script\.google\.com\/macros\//i.test(webhookUrl)) return false;

        const payload = JSON.stringify({
            title: String(title || '🔔 AMCI Сигнал'),
            text: String(text || '')
        });

        // text/plain не задейства CORS preflight OPTIONS проверка и Google Apps Script го приема директно
        await fetch(webhookUrl, {
            method: 'POST',
            mode: 'no-cors',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: payload
        });

        console.log('[AMCI PUSH] Изпратено известие към Google:', title);
        return true;
    } catch (err) {
        console.warn('[AMCI PUSH ERROR]:', err);
        return false;
    }
};

// Функция за бърз тест от административния панел
window.testAmciPushNotification = async function () {
    if (typeof window.isViewerMode === 'function' && window.isViewerMode()) {
        return window.showViewerReadOnlyAlert();
    }
    Swal.fire({
        title: 'Тестване на известието...',
        text: 'Изпращане на тестово известие към телефона ви...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const sent = await window.sendAmciPushNotification(
            '🔔 AMCI Тестово Известие',
            'Връзката със системата работи перфектно! Всички важни сигнали от цеха ще звънят директно на телефона ви.'
        );
        if (!sent) {
            Swal.fire({
                icon: 'info',
                title: 'Webhook не е настроен',
                text: 'По сигурностни причини Google Webhook URL вече не е записан в кода. Задайте го локално чрез localStorage.setItem("amci_notif_webhook_url", "https://script.google.com/macros/...") в конзолата на браузъра.',
                confirmButtonColor: '#4338ca'
            });
            return;
        }
        Swal.fire({
            icon: 'success',
            title: 'Изпратено!',
            text: 'Проверете телефона си – до 2 секунди ще чуете известието!',
            confirmButtonColor: '#059669'
        });
    } catch (e) {
        Swal.fire('Грешка', e.message, 'error');
    }
};

