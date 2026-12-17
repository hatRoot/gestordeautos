(() => {
    const token = (new URLSearchParams(location.hash.slice(1)).get('t') || new URLSearchParams(location.search).get('t'))?.trim();
    const el = id => document.getElementById(id);
    const formatDate = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short'
    });
    let timer;
    let pending;

    function hideCode() {
        clearTimeout(timer);
        el('code').hidden = true;
        el('qr').replaceChildren();
        el('status').classList.remove('active');
    }

    function render(pass) {
        if (!pass?.ok) {
            el('status').textContent = 'Pase no encontrado o reemplazado';
            return;
        }
        const used = Boolean(pass.redeemed_at) || pass.status === 'canjeado';
        const expiry = Date.parse(pass.expires_at);
        const date = used ? Date.parse(pass.redeemed_at) : expiry;
        el('name').textContent = pass.client_name || '—';
        el('folio').textContent = pass.folio || '—';
        el('branch').textContent = [pass.partner_name, pass.partner_code].filter(Boolean).join(' · ');
        el('service').textContent = pass.service_interest || '—';
        el('dateLabel').textContent = used ? 'Canjeado' : 'Vence';
        el('date').textContent = Number.isFinite(date) ? formatDate.format(date) + ' (CDMX)' : '—';
        el('terms').textContent = pass.promo_terms || '';
        el('details').hidden = false;
        if (used) el('status').textContent = 'Lavado ya canjeado';
        else if (expiry <= Date.now()) el('status').textContent = 'Pase vencido';
        else if (pass.status !== 'concluido' || !Number.isFinite(expiry)) {
            el('status').textContent = 'Pase no disponible';
        } else {
            const url = new URL('canje.html', location.href);
            const qrExpiry = Date.parse(pass.qr_expires_at);
            if (!/^[a-f0-9]{64}$/.test(pass.qr_token) || !(qrExpiry > Date.now() + 8000) || !navigator.onLine) {
                el('status').textContent = 'Código no disponible. Actualiza el estado.';
                return;
            }
            url.hash = 't=' + pass.qr_token;
            new QRCode(el('qr'), {
                text: url.href, width: 384, height: 384,
                correctLevel: QRCode.CorrectLevel.M
            });
            el('qr').removeAttribute('title');
            el('status').textContent = 'Disponible para canje';
            el('status').classList.add('active');
            el('code').hidden = false;
            timer = setTimeout(load, Math.max(0, Math.min(expiry, qrExpiry - 8000) - Date.now()));
        }
    }

    async function load() {
        hideCode();
        el('details').hidden = true;
        if (!token) {
            el('status').textContent = 'Abre el enlace completo de tu pase';
            el('refresh').hidden = true;
            return;
        }
        pending?.abort();
        const controller = pending = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        el('refresh').disabled = true;
        el('status').textContent = 'Consultando pase…';
        try {
            const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_public_wash_pass', {
                method: 'POST', cache: 'no-store', signal: controller.signal,
                headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ p_token: token })
            });
            if (!response.ok) throw new Error();
            const pass = await response.json();
            if (pending === controller) render(pass);
        } catch {
            if (pending === controller) el('status').textContent = 'No pudimos verificar tu pase. Intenta de nuevo.';
        } finally {
            clearTimeout(timeout);
            if (pending === controller) el('refresh').disabled = false;
        }
    }

    window.addEventListener('offline', () => {
        pending?.abort();
        pending = null;
        hideCode();
        el('status').textContent = 'Sin conexión. Verifica tu red.';
        el('refresh').disabled = false;
    });
    window.addEventListener('online', load);
    el('refresh').onclick = load;
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return load();
        pending?.abort();
        hideCode();
        el('details').hidden = true;
    });
    window.addEventListener('pageshow', event => { if (event.persisted) load(); });
    load();
})();
