(() => {
    const token = /^#t=([a-f0-9]{64})$/.exec(location.hash)?.[1];
    const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const el = id => document.getElementById(id);
    const cardArt = document.querySelector('.card-art');
    if (cardArt) {
        const revealArt = () => cardArt.closest('.member-card')?.classList.add('art-ready');
        if (cardArt.complete && cardArt.naturalWidth) revealArt();
        else cardArt.addEventListener('load', revealArt, {once:true});
    }
    const formatDate = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short'
    });
    let storageKey;
    let shown;
    let timer;
    let poll;
    let pending;

    function hideCode() {
        clearTimeout(timer);
        clearTimeout(poll);
        shown = null;
        el('code').hidden = true;
        el('qr').replaceChildren();
        el('status').classList.remove('active');
    }

    function render(pass, elapsed) {
        const now = Date.parse(pass?.server_time) + elapsed;
        const used = Boolean(pass?.redeemed_at) || pass?.status === 'canjeado';
        const expiry = Date.parse(pass?.expires_at);
        const qrExpiry = Date.parse(pass?.qr_expires_at);
        const remaining = Math.min(expiry, qrExpiry) - now;
        const valid = pass?.ok && !used && pass.status === 'concluido'
            && remaining > 0 && /^[a-f0-9]{64}$/.test(pass.qr_token) && navigator.onLine;
        if (!valid) hideCode();
        if (!pass?.ok) {
            el('details').hidden = true;
            el('status').textContent = pass?.code === 'DEVICE_MISMATCH'
                ? 'Este pase ya fue activado. Ábrelo en el navegador original.'
                : 'Pase no encontrado o reemplazado';
            return;
        }
        const date = used ? Date.parse(pass.redeemed_at) : expiry;
        el('name').textContent = pass.client_name || '—';
        el('folio').textContent = pass.folio || '—';
        const concludedYear = Date.parse(pass.concluded_at);
        el('memberSince').textContent = Number.isFinite(concludedYear)
            ? String(new Date(concludedYear).getFullYear()) : '2026';
        el('branch').textContent = [pass.partner_name, pass.partner_code].filter(Boolean).join(' · ');
        el('service').textContent = pass.service_interest || '—';
        el('dateLabel').textContent = used ? 'Canjeado' : 'Vence';
        el('date').textContent = Number.isFinite(date) ? formatDate.format(date) + ' (CDMX)' : '—';
        el('terms').textContent = pass.promo_terms || '';
        el('details').hidden = false;
        if (used) el('status').textContent = 'Lavado ya canjeado';
        else if (expiry <= now) el('status').textContent = 'Pase vencido';
        else if (pass.status !== 'concluido' || !Number.isFinite(expiry)) {
            el('status').textContent = 'Pase no disponible';
        } else {
            const url = new URL('canje.html', location.href);
            if (!valid) {
                el('status').textContent = 'Código no disponible. Actualiza el estado.';
                return;
            }
            url.hash = (pass.scan_active ? 'r=' : 't=') + pass.qr_token;
            if (shown !== url.href) {
                el('qr').replaceChildren();
                new QRCode(el('qr'), {
                    text: url.href, width: 384, height: 384,
                    correctLevel: QRCode.CorrectLevel.M
                });
                el('qr').removeAttribute('title');
                shown = url.href;
                el('status').textContent = pass.scan_active ? 'Confirmando canje…' : 'Disponible para canje';
                el('status').classList.add('active');
                el('code').hidden = false;
            }
            clearTimeout(timer);
            timer = setTimeout(() => {
                hideCode();
                el('status').textContent = 'Renovando código…';
                load();
            }, remaining);
            poll = setTimeout(load, Math.max(0, 2000 - elapsed));
        }
    }

    async function load() {
        if (document.hidden || pending || !storageKey) return;
        clearTimeout(poll);
        const controller = pending = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        el('refresh').disabled = true;
        const start = performance.now();
        try {
            const device = localStorage.getItem(storageKey);
            if (!/^[a-f0-9]{64}$/.test(device)) {
                hideCode();
                el('activate').hidden = false;
                el('refresh').hidden = true;
                el('status').textContent = 'Activa tu pase en este navegador';
                return;
            }
            el('activate').hidden = true;
            el('refresh').hidden = false;
            if (!shown) el('status').textContent = 'Consultando pase…';
            if (!navigator.onLine) throw new Error();

            const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_public_wash_pass', {
                method: 'POST', cache: 'no-store', signal: controller.signal,
                headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ p_token: token, p_device: device })
            });
            if (!response.ok) throw new Error();
            const pass = await response.json();
            if (pending === controller) render(pass, performance.now() - start);
        } catch {
            if (pending === controller) {
                hideCode();
                el('details').hidden = true;
                el('refresh').hidden = false;
                el('status').textContent = 'No pudimos verificar tu pase. Intenta de nuevo.';
            }
        } finally {
            clearTimeout(timeout);
            if (pending === controller) {
                pending = null;
                el('refresh').disabled = false;
            }
        }
    }

    function suspend() {
        pending?.abort();
        pending = null;
        hideCode();
        el('details').hidden = true;
        el('status').textContent = 'Pase en pausa';
    }

    async function init() {
        if (!token) {
            el('status').textContent = 'Abre el enlace completo de tu pase';
            return;
        }
        try {
            storageKey = 'wash:' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
            load();
        } catch {
            el('status').textContent = 'Abre el enlace en un navegador seguro.';
        }
    }

    el('activate').onclick = async () => {
        el('activate').disabled = true;
        try {
            const bind = () => {
                if (localStorage.getItem(storageKey) === null) {
                    localStorage.setItem(storageKey, hex(crypto.getRandomValues(new Uint8Array(32))));
                }
                if (!/^[a-f0-9]{64}$/.test(localStorage.getItem(storageKey))) throw new Error();
            };
            if (navigator.locks) await navigator.locks.request(storageKey, bind);
            else bind();
            load();
        } catch {
            el('status').textContent = 'No pudimos guardar la activación. Verifica el almacenamiento del navegador.';
        } finally {
            el('activate').disabled = false;
        }
    };
    window.addEventListener('offline', () => {
        suspend();
        el('status').textContent = 'Sin conexión. Verifica tu red.';
    });
    window.addEventListener('online', load);
    el('refresh').onclick = load;
    document.addEventListener('visibilitychange', () => document.hidden ? suspend() : load());
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', event => { if (event.persisted) load(); });
    window.addEventListener('hashchange', () => { suspend(); location.reload(); });
    init();
})();
