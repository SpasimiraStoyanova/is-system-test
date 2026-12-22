// ============================================================================
// 🔐 Споделена автентикация и Viewer защита за самостоятелни админ страници
// (accounting.html, traceability.html, workplace-tasks.html,
//  planner-bobini.html, statistics.html)
// ============================================================================
(function () {
    if (window.__adminSubpageAuthLoaded) return;
    window.__adminSubpageAuthLoaded = true;

    window.isAdminViewer = false;

    window.isViewerMode = function () {
        return window.isAdminViewer === true;
    };

    window.showViewerReadOnlyAlert = function () {
        const msg = 'Вашият акаунт е с права само за четене (Viewer). Нямате права да добавяте, редактирате или изтривате данни.';
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                icon: 'info',
                title: '👁️ Режим „Само преглед“',
                text: msg,
                confirmButtonColor: '#4338ca'
            });
        } else {
            alert('👁️ Режим „Само преглед“: ' + msg);
        }
        return false;
    };

    const READ_ONLY_RPCS = new Set([
        'verify_finance_pin',
        'get_worker_pin_lock_statuses'
    ]);

    function installViewerGuard(client) {
        if (!client || client.__viewerGuardInstalled) return;
        client.__viewerGuardInstalled = true;

        const origFrom = client.from.bind(client);
        client.from = function (tableName) {
            const builder = origFrom(tableName);
            if (!window.isViewerMode() || !builder) return builder;

            const createBlockedChain = (errMessage) => {
                window.showViewerReadOnlyAlert();
                const errObj = { message: errMessage };
                const blockedRes = Promise.resolve({ data: null, error: errObj });
                const chain = {
                    eq: () => chain, neq: () => chain, in: () => chain,
                    ilike: () => chain, like: () => chain, is: () => chain,
                    not: () => chain, or: () => chain, contains: () => chain,
                    containedBy: () => chain, overlaps: () => chain, filter: () => chain,
                    gte: () => chain, lte: () => chain, gt: () => chain, lt: () => chain,
                    match: () => chain, order: () => chain, limit: () => chain,
                    range: () => chain, select: () => chain,
                    single: () => blockedRes, maybeSingle: () => blockedRes,
                    then: (resolve, reject) => blockedRes.then(resolve, reject),
                    catch: (reject) => blockedRes.catch(reject)
                };
                return chain;
            };

            const blockWrite = () => createBlockedChain('Режим само за преглед (Viewer): нямате права за редакция.');
            builder.insert = blockWrite;
            builder.update = blockWrite;
            builder.upsert = blockWrite;
            builder.delete = blockWrite;
            return builder;
        };

        if (typeof client.rpc === 'function') {
            const origRpc = client.rpc.bind(client);
            client.rpc = function (fnName, params, options) {
                const cleanName = String(fnName || '').trim();
                if (window.isViewerMode() && !READ_ONLY_RPCS.has(cleanName)) {
                    window.showViewerReadOnlyAlert();
                    const errObj = { message: 'Режим само за преглед (Viewer): нямате права за изпълнение на RPC операции.' };
                    const blockedRes = Promise.resolve({ data: null, error: errObj });
                    const chain = {
                        eq: () => chain, neq: () => chain, in: () => chain,
                        ilike: () => chain, like: () => chain, is: () => chain,
                        not: () => chain, or: () => chain, contains: () => chain,
                        containedBy: () => chain, overlaps: () => chain, filter: () => chain,
                        gte: () => chain, lte: () => chain, gt: () => chain, lt: () => chain,
                        match: () => chain, order: () => chain, limit: () => chain,
                        range: () => chain, select: () => chain,
                        single: () => blockedRes, maybeSingle: () => blockedRes,
                        then: (resolve, reject) => blockedRes.then(resolve, reject),
                        catch: (reject) => blockedRes.catch(reject)
                    };
                    return chain;
                }
                return origRpc(fnName, params, options);
            };
        }

        if (client.storage && typeof client.storage.from === 'function') {
            const origStorageFrom = client.storage.from.bind(client.storage);
            client.storage.from = function (bucketName) {
                const bucket = origStorageFrom(bucketName);
                if (!window.isViewerMode() || !bucket) return bucket;

                const blockStorage = () => {
                    window.showViewerReadOnlyAlert();
                    return Promise.resolve({ data: null, error: { message: 'Режим само за преглед (Viewer): нямате права за промяна на файлове.' } });
                };
                bucket.upload = blockStorage;
                bucket.update = blockStorage;
                bucket.remove = blockStorage;
                bucket.move = blockStorage;
                return bucket;
            };
        }

        if (client.functions && typeof client.functions.invoke === 'function') {
            const origInvoke = client.functions.invoke.bind(client.functions);
            client.functions.invoke = function (fnName, options) {
                if (window.isViewerMode()) {
                    window.showViewerReadOnlyAlert();
                    return Promise.resolve({ data: null, error: { message: 'Режим само за преглед (Viewer): нямате права за изпълнение на сървърни функции.' } });
                }
                return origInvoke(fnName, options);
            };
        }
    }

    async function detectViewerRole(client, user) {
        // Fail-closed: по подразбиране режим само за преглед, освен при изрична роля 'admin' в admin_roles
        let isViewer = true;
        try {
            const appRole = String(user?.app_metadata?.role || '').trim().toLowerCase();
            if (appRole === 'viewer') {
                isViewer = true;
            } else if (user && user.email) {
                const cleanEmail = String(user.email).trim().toLowerCase();
                const safeEmailLike = cleanEmail.replace(/[\\%_]/g, '\\$&');
                const { data, error } = await client
                    .from('admin_roles')
                    .select('role')
                    .ilike('email', safeEmailLike)
                    .limit(1);
                if (error) {
                    console.warn('detectViewerRole failed closed due to query error:', error);
                    isViewer = true;
                } else if (data && data.length > 0) {
                    const dbRole = String(data[0].role || '').trim().toLowerCase();
                    isViewer = (dbRole !== 'admin');
                } else {
                    console.warn('detectViewerRole: user has no row in admin_roles — defaulting to read-only Viewer.');
                    isViewer = true;
                }
            }
        } catch (e) {
            console.warn('detectViewerRole warning (failing closed):', e);
            isViewer = true;
        }

        window.isAdminViewer = isViewer;
        if (document.body) {
            document.body.classList.toggle('admin-viewer-mode', isViewer);
        }
        if (isViewer) {
            installViewerGuard(client);
            renderViewerBadge();
        } else {
            const badge = document.getElementById('adminSubpageViewerPill');
            if (badge) badge.remove();
        }
        return isViewer;
    }

    function renderViewerBadge() {
        if (!document.body || document.getElementById('adminSubpageViewerPill')) return;
        const pill = document.createElement('div');
        pill.id = 'adminSubpageViewerPill';
        pill.textContent = '👁️ Само преглед (Viewer)';
        pill.title = 'Акаунтът е в режим само за четене — промените и изтриванията са забранени.';
        pill.style.cssText = 'position:fixed; bottom:14px; right:14px; z-index:99990; background:#ede9fe; color:#5b21b6; border:1.5px solid #c4b5fd; padding:6px 12px; border-radius:9999px; font-size:12px; font-weight:800; font-family:inherit; box-shadow:0 4px 12px rgba(79,70,229,0.2); pointer-events:auto; user-select:none;';
        document.body.appendChild(pill);
    }

    function ensureAuthGateOverlay(showForm) {
        let overlay = document.getElementById('adminSubpageAuthGate');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'adminSubpageAuthGate';
            overlay.style.cssText = 'position:fixed; inset:0; z-index:2147483000; background:rgba(15,23,42,0.94); backdrop-filter:blur(6px); display:flex; align-items:center; justify-content:center; padding:16px; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
            const parent = document.body || document.documentElement;
            parent.appendChild(overlay);
        }

        if (!showForm) {
            overlay.innerHTML = `
                <div style="background:#ffffff; color:#1e293b; border-radius:14px; padding:28px 32px; max-width:380px; width:100%; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,0.4);">
                    <div style="font-size:28px; margin-bottom:10px;">🔐</div>
                    <div style="font-weight:800; font-size:1.08rem; margin-bottom:6px;">Проверка на административна сесия...</div>
                    <div style="color:#64748b; font-size:0.88rem;">Моля, изчакайте секунда.</div>
                </div>
            `;
            return overlay;
        }

        let lastEmail = '';
        try { lastEmail = localStorage.getItem('last_admin_email') || ''; } catch (e) {}

        overlay.innerHTML = `
            <form id="adminSubpageLoginForm" style="background:#ffffff; color:#1e293b; border-radius:14px; padding:28px; max-width:410px; width:100%; box-shadow:0 24px 60px rgba(0,0,0,0.45); text-align:left;">
                <div style="text-align:center; margin-bottom:16px;">
                    <div style="font-size:28px; margin-bottom:6px;">🔐</div>
                    <h2 style="margin:0; font-size:1.25rem; font-weight:800; color:#1e293b;">AMCI Административен Вход</h2>
                    <p style="margin:8px 0 0; font-size:0.86rem; color:#64748b; line-height:1.45;">
                        Тази страница изисква активен административен акаунт (или Viewer акаунт).
                    </p>
                </div>
                <div style="margin-bottom:12px;">
                    <label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:5px;">Имейл адрес:</label>
                    <input id="subAuthEmail" type="email" autocomplete="username" required placeholder="admin@amci.bg" style="width:100%; box-sizing:border-box; padding:10px 12px; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.95rem; color:#0f172a; background:#fff; outline:none;">
                </div>
                <div style="margin-bottom:14px;">
                    <label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:5px;">Парола:</label>
                    <input id="subAuthPassword" type="password" autocomplete="current-password" required placeholder="••••••••" style="width:100%; box-sizing:border-box; padding:10px 12px; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.95rem; color:#0f172a; background:#fff; outline:none;">
                </div>
                <div id="subAuthError" style="display:none; background:#fef2f2; border:1px solid #fecaca; color:#b91c1c; border-radius:8px; padding:8px 10px; font-size:0.83rem; font-weight:600; margin-bottom:12px;"></div>
                <button id="subAuthSubmitBtn" type="submit" style="width:100%; padding:11px 16px; border:none; border-radius:8px; background:#4338ca; color:#ffffff; font-size:0.95rem; font-weight:800; cursor:pointer;">🚀 ВХОД В СИСТЕМАТА</button>
                <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; margin-top:12px; font-size:0.76rem; color:#64748b; line-height:1.4;">
                    💡 Ако сте влезли в <strong>admin.html</strong> в същия браузър, тази страница се отключва автоматично.
                </div>
            </form>
        `;

        const emailEl = overlay.querySelector('#subAuthEmail');
        const passEl = overlay.querySelector('#subAuthPassword');
        if (emailEl) {
            emailEl.value = lastEmail;
            setTimeout(() => { (lastEmail && passEl ? passEl : emailEl).focus(); }, 30);
        }
        return overlay;
    }

    function removeAuthGateOverlay() {
        const overlay = document.getElementById('adminSubpageAuthGate');
        if (overlay) overlay.remove();
    }

    function showLoginGate(client, onAuthenticated) {
        const overlay = ensureAuthGateOverlay(true);
        const form = overlay.querySelector('#adminSubpageLoginForm');
        const errBox = overlay.querySelector('#subAuthError');
        const btn = overlay.querySelector('#subAuthSubmitBtn');
        if (!form) return;

        form.onsubmit = async (e) => {
            e.preventDefault();
            const email = String(overlay.querySelector('#subAuthEmail')?.value || '').trim();
            const password = String(overlay.querySelector('#subAuthPassword')?.value || '');
            if (!email || !password) return;

            if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
            if (btn) { btn.disabled = true; btn.textContent = '⏳ Проверка...'; }

            try {
                const { data, error } = await client.auth.signInWithPassword({ email, password });
                if (error) {
                    let msg = error.message;
                    if (msg === 'Invalid login credentials') {
                        msg = '❌ Грешен имейл или парола!';
                    } else if (msg && msg.includes('Email not confirmed')) {
                        msg = '⚠️ Имейлът не е потвърден в Supabase.';
                    }
                    if (errBox) { errBox.textContent = msg; errBox.style.display = 'block'; }
                    if (btn) { btn.disabled = false; btn.textContent = '🚀 ВХОД В СИСТЕМАТА'; }
                    return;
                }
                if (!data || !data.user) {
                    if (errBox) { errBox.textContent = 'Възникна грешка при автентикация.'; errBox.style.display = 'block'; }
                    if (btn) { btn.disabled = false; btn.textContent = '🚀 ВХОД В СИСТЕМАТА'; }
                    return;
                }
                try { localStorage.setItem('last_admin_email', email); } catch (ex) {}
                await onAuthenticated(data.user);
            } catch (err) {
                if (errBox) { errBox.textContent = 'Грешка: ' + (err.message || err); errBox.style.display = 'block'; }
                if (btn) { btn.disabled = false; btn.textContent = '🚀 ВХОД В СИСТЕМАТА'; }
            }
        };
    }

    let authPromise = null;
    let authListenerAttached = false;

    window.ensureAdminSubpageAuth = function (client) {
        if (authPromise) return authPromise;
        if (!client || !client.auth) {
            return Promise.reject(new Error('Липсва Supabase Auth клиент.'));
        }

        const waitDom = () => new Promise((resolve) => {
            if (document.readyState !== 'loading') resolve();
            else document.addEventListener('DOMContentLoaded', resolve, { once: true });
        });

        authPromise = (async () => {
            await waitDom();
            ensureAuthGateOverlay(false);

            const finishAuth = async (user) => {
                window.currentAdminUser = user;
                await detectViewerRole(client, user);
                removeAuthGateOverlay();
                return user;
            };

            if (!authListenerAttached) {
                authListenerAttached = true;
                client.auth.onAuthStateChange((event) => {
                    if (event === 'SIGNED_OUT') {
                        window.currentAdminUser = null;
                        showLoginGate(client, async () => {
                            location.reload();
                        });
                    }
                });
            }

            try {
                const { data: { session }, error } = await client.auth.getSession();
                if (!error && session && session.user) {
                    return await finishAuth(session.user);
                }
            } catch (e) {
                console.warn('Subpage getSession warning:', e);
            }

            return await new Promise((resolve) => {
                showLoginGate(client, async (user) => {
                    resolve(await finishAuth(user));
                });
            });
        })();

        return authPromise;
    };

    window.whenAdminSubpageReady = function (client, callback) {
        return window.ensureAdminSubpageAuth(client).then((user) => {
            if (typeof callback === 'function') {
                return callback(user);
            }
            return user;
        });
    };
})();

