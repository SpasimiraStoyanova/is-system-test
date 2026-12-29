// ============================================================================
// shared/salary-formula.js — Чиста бизнес логика за заплати, 3S и дисциплина
// Единствен източник на истина за Admin (admin-salaries.js) и Terminal (terminal-dossier.js).
// Без DOM, без Supabase заявки — лесна за тестване.
// ============================================================================
(function (global) {
    if (global.MesSalaryFormula) return;

    const BONUS_CONSTANTS = Object.freeze({
        SHIFT_START_HOUR: 8,
        DEFAULT_GRACE_MINUTES: 0,      // След 08:00 ч.
        DEFAULT_NOMINAL_DAYS: 20,      // 20 работни дни × 8 часа
        HOURS_PER_DAY: 8,
        MAX_3S_INDIVIDUAL: 60,         // 25% тежест
        MAX_3S_AREA: 12,               // 5% тежест
        MAX_3S_TOTAL: 72,              // 30% общо
        WEIGHT_3S: 0.30,
        WEIGHT_DISCIPLINE: 0.60,
        WEIGHT_MANAGER: 0.10,
        START_DISCIPLINE_POINTS: 100,
        LATE_TOLERANCE: 3,             // До 3 закъснения без санкция
        LATE_DEDUCTION: 10,            // -10 т. от 4-тото
        MISSING_REPORT_TOLERANCE: 2,   // До 2 пропуска без санкция
        MISSING_REPORT_DEDUCTION: 8,   // -8 т. от 3-тия
        WRONG_REPORT_DEDUCTION: 5,     // -5 т. (няма толеранс)
        SCRAP_DEDUCTION: 15,           // -15 т. (няма толеранс, по отметка)
        ADMIN_VIOLATION_DEDUCTION: 15, // -15 т. (няма толеранс)
        LOCATION_VIOLATION_TOLERANCE: 0,
        LOCATION_VIOLATION_DEDUCTION: 15,
        PERFECT_MONTH_BONUS_EUR: 20,
        PERFECT_MONTH_MIN_ATTENDANCE_RATIO: 1.00
    });

    function roundTo(num, decimals) {
        const factor = Math.pow(10, decimals);
        return Math.round((Number(num) || 0) * factor) / factor;
    }

    function calc3sPoints(activeAudits, maxPts, decimals = 2) {
        if (!Array.isArray(activeAudits) || activeAudits.length === 0) return 0;
        const sum = activeAudits.reduce((acc, a) => acc + ((parseFloat(a && a.percentage) || 0) / 100) * maxPts, 0);
        return roundTo(sum / activeAudits.length, decimals);
    }

    function calcDisciplinePoints(params) {
        const p = params || {};
        const c = BONUS_CONSTANTS;
        const lates = Math.max(0, Number(p.lates) || 0);
        const locViolations = Math.max(0, Number(p.locViolations) || 0);
        const missingReports = Math.max(0, Number(p.missingReports) || 0);
        const wrongReports = Math.max(0, Number(p.wrongReports) || 0);
        const scrapFaults = Math.max(0, Number(p.scrapFaults) || 0);
        const adminViolations = Math.max(0, Number(p.adminViolations) || 0);

        const locActive = p.locRuleActive !== false;
        const parsedLocThreshold = (p.locRuleThreshold !== undefined && p.locRuleThreshold !== null && String(p.locRuleThreshold).trim() !== '') ? parseInt(p.locRuleThreshold, 10) : NaN;
        const locThreshold = isNaN(parsedLocThreshold) ? c.LOCATION_VIOLATION_TOLERANCE : Math.max(0, parsedLocThreshold);
        const parsedLocPenalty = (p.locRulePenalty !== undefined && p.locRulePenalty !== null && String(p.locRulePenalty).trim() !== '') ? parseFloat(p.locRulePenalty) : NaN;
        const locPenalty = isNaN(parsedLocPenalty) ? c.LOCATION_VIOLATION_DEDUCTION : Math.max(0, parsedLocPenalty);

        const lateDed = Math.max(0, lates - c.LATE_TOLERANCE) * c.LATE_DEDUCTION;
        const locDed = locActive ? Math.max(0, locViolations - locThreshold) * locPenalty : 0;
        const missDed = Math.max(0, missingReports - c.MISSING_REPORT_TOLERANCE) * c.MISSING_REPORT_DEDUCTION;
        const wrongDed = wrongReports * c.WRONG_REPORT_DEDUCTION;
        const scrapDed = scrapFaults * c.SCRAP_DEDUCTION;
        const adminDed = adminViolations * c.ADMIN_VIOLATION_DEDUCTION;

        const totalDed = lateDed + locDed + missDed + wrongDed + scrapDed + adminDed;
        return {
            lateDed,
            locDed,
            missDed,
            wrongDed,
            scrapDed,
            adminDed,
            totalDed,
            points: Math.max(0, c.START_DISCIPLINE_POINTS - totalDed)
        };
    }

    function calcAttendanceCoeff(workedDays, effectiveBaseDays) {
        const w = Math.max(0, Number(workedDays) || 0);
        const base = Math.max(1, Number(effectiveBaseDays) || BONUS_CONSTANTS.DEFAULT_NOMINAL_DAYS);
        return Math.min(1.0, roundTo(w / base, 2));
    }

    function calcQualityScorePct(total3sPts, disciplinePts, managerScorePct) {
        const c = BONUS_CONSTANTS;
        const s3sRatio = Math.max(0, Math.min(1, (Number(total3sPts) || 0) / c.MAX_3S_TOTAL));
        const discRatio = Math.max(0, Math.min(1, (Number(disciplinePts) || 0) / c.START_DISCIPLINE_POINTS));
        const mgrRatio = Math.max(0, Math.min(1, (Number(managerScorePct) || 0) / 100));
        return roundTo((c.WEIGHT_3S * s3sRatio + c.WEIGHT_DISCIPLINE * discRatio + c.WEIGHT_MANAGER * mgrRatio) * 100, 1);
    }

    global.MesSalaryFormula = Object.freeze({
        BONUS_CONSTANTS,
        calc3sPoints,
        calcDisciplinePoints,
        calcAttendanceCoeff,
        calcQualityScorePct
    });
})(window);
