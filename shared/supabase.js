// ============================================================================
// shared/supabase.js — Единствен източник за Supabase конфиг, клиент и pagination
// Заменя дублираните createClient() и fetchAll* функции в отделните модули.
// ============================================================================
(function (global) {
    if (global.MesSupabase) return;

    // Тестова среда (при прехвърляне към PROD се сменя само ТУК!)
    const SUPABASE_URL = 'https://zdythzcgcjxwbxufunuh.supabase.co';
    const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpkeXRoemNnY2p4d2J4dWZ1bnVoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA2MTcxNTMsImV4cCI6MjA5NjE5MzE1M30.XGZX5DHhJCGz9X5s__3iuSghukjanyJmGKv8MLig_jE';

    const TABLES_WITHOUT_ID = new Set(['sklad', 'sklad_bufferi']);
    const DEFAULT_ORDER_BY_TABLE = {
        sklad: { column: 'ID Детайл', ascending: true }
    };

    function createClient(options) {
        if (typeof global.supabase === 'undefined' || typeof global.supabase.createClient !== 'function') {
            throw new Error('Supabase SDK не е зареден преди shared/supabase.js');
        }
        return global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, options);
    }

    async function fetchAllRows(sbClient, table, select = '*', extraFilter = null, orderBy = null) {
        const PAGE_SIZE = 1000;
        let useDefaultIdOrder = !orderBy && !TABLES_WITHOUT_ID.has(table) && !DEFAULT_ORDER_BY_TABLE[table];
        const fallbackOrder = !orderBy ? (DEFAULT_ORDER_BY_TABLE[table] || null) : null;

        while (true) {
            let allRows = [];
            let start = 0;
            let retryWithoutIdOrder = false;

            while (true) {
                let query = sbClient.from(table).select(select);
                if (typeof extraFilter === 'function') {
                    query = extraFilter(query) || query;
                }
                const effectiveOrder = orderBy || (useDefaultIdOrder ? { column: 'id', ascending: true } : fallbackOrder);
                if (effectiveOrder) {
                    if (typeof effectiveOrder === 'string') {
                        query = query.order(effectiveOrder, { ascending: true });
                    } else if (Array.isArray(effectiveOrder)) {
                        effectiveOrder.forEach(o => {
                            if (o && o.column) {
                                query = query.order(o.column, { ascending: o.ascending !== false });
                            }
                        });
                    } else if (typeof effectiveOrder === 'object' && effectiveOrder.column) {
                        query = query.order(effectiveOrder.column, { ascending: effectiveOrder.ascending !== false });
                    }
                }
                query = query.range(start, start + PAGE_SIZE - 1);

                const { data, error } = await query;
                if (error) {
                    const errMsg = String(error.message || '');
                    if (useDefaultIdOrder && start === 0 && (error.code === '42703' || /column.*id.*does not exist|Could not find.*'id'/i.test(errMsg))) {
                        TABLES_WITHOUT_ID.add(table);
                        useDefaultIdOrder = false;
                        retryWithoutIdOrder = true;
                        break;
                    }
                    return { data: allRows, error };
                }
                if (!data || data.length === 0) break;

                allRows = allRows.concat(data);
                if (data.length < PAGE_SIZE) break;
                start += PAGE_SIZE;
            }

            if (!retryWithoutIdOrder) {
                return { data: allRows, error: null };
            }
        }
    }

    global.MesSupabase = Object.freeze({
        SUPABASE_URL,
        SUPABASE_ANON_KEY,
        createClient,
        fetchAllRows
    });
})(window);
