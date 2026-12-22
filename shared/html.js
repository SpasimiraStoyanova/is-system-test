// ============================================================================
// shared/html.js — Споделени помощници за безопасно HTML/URL/LIKE ескейпване
// Единствен източник на истина за escapeHtml, escapeIlike и safeUrl.
// ============================================================================
(function (global) {
    if (global.MesHtml) return;

    function escapeHtml(str) {
        if (str === undefined || str === null) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeIlike(val) {
        return String(val === undefined || val === null ? '' : val)
            .trim()
            .replace(/[\\%_]/g, '\\$&');
    }

    function safeUrl(url) {
        const clean = String(url === undefined || url === null ? '' : url).trim();
        return /^https?:\/\//i.test(clean) ? clean : '';
    }

    function encodeDataArg(val) {
        return escapeHtml(encodeURIComponent(String(val === undefined || val === null ? '' : val)));
    }

    global.MesHtml = Object.freeze({
        escapeHtml,
        escapeAttr: escapeHtml,
        escapeIlike,
        safeUrl,
        encodeDataArg
    });

    // Обратна съвместимост за модули, които очакват глобален escapeHtml
    if (typeof global.escapeHtml !== 'function') {
        global.escapeHtml = escapeHtml;
    }
})(window);
