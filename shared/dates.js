// ============================================================================
// shared/dates.js — Споделена UTC / Europe/Sofia работа с дати и координати
// ============================================================================
(function (global) {
    if (global.MesDates) return;

    const WORKSHOP_GEO = Object.freeze({
        lat: 41.893865,
        lng: 23.487354,
        radiusMeters: 200
    });

    function normalizeUtcIsoString(raw) {
        if (raw === undefined || raw === null || raw === '') return '';
        let s = String(raw).trim();
        if (!s) return '';
        // Postgres timestamp без часова зона (напр. "2026-12-22T08:00:00" или "2026-12-22 08:00:00")
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) {
            s = s.replace(' ', 'T');
        }
        if (s.includes('T') && !s.endsWith('Z') && !/[+-]\d{2}:?\d{2}$/.test(s)) {
            s += 'Z';
        }
        return s;
    }

    function parseUtcDate(raw, fallbackNow = true) {
        if (!raw) return fallbackNow ? new Date() : null;
        if (raw instanceof Date) return isNaN(raw.getTime()) ? (fallbackNow ? new Date() : null) : raw;
        const normalized = normalizeUtcIsoString(raw);
        const dt = new Date(normalized);
        if (isNaN(dt.getTime())) return fallbackNow ? new Date() : null;
        return dt;
    }

    function toSofiaIsoDate(raw) {
        const dt = parseUtcDate(raw, false);
        if (!dt) return '';
        try {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Europe/Sofia',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(dt);
        } catch (e) {
            const y = dt.getFullYear();
            const m = String(dt.getMonth() + 1).padStart(2, '0');
            const d = String(dt.getDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        }
    }

    global.MesDates = Object.freeze({
        WORKSHOP_GEO,
        normalizeUtcIsoString,
        parseUtcDate,
        toSofiaIsoDate
    });
})(window);
