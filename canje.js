(async () => {
    if (location.hash || location.search) history.replaceState(null, '', location.pathname);
    const byId = id => document.getElementById(id);
    const scan = byId('scan');
    const logout = byId('logout');
    const client = window.gaSupabase?.client;
    let active;
    let profile;
    let approvalTimer;

    function show(kind, title, detail) {
        clearTimeout(approvalTimer);
        if (kind === 'ok') approvalTimer = setTimeout(ready, 15000);
        byId('scanCard').className = 'scan-card ' + kind;
        byId('resultTitle').textContent = title;
        byId('resultDesc').textContent = detail;
        byId('scanCard').querySelector('i').className = 'fas fa-' +
            ({ok:'check', danger:'times', warn:'exclamation', info:'qrcode'})[kind];
    }

    function authorized(p) {
        return p?.status === 'active' && (
            p.role === 'owner' || p.role === 'admin' || p.role === 'standard' ||
            (p.role === 'cajero' && !!p.partner_id)
        );
    }

    // Nunca usar la URL de la pestaña como autorización de canje.
    function tokenFromScan(text) {
        try {
            const url = new URL(text);

            if (url.origin !== location.origin || !['/canje', '/canje.html'].includes(url.pathname) ||
                url.username || url.password || url.search) return null;
            return /^#([tr])=([a-f0-9]{64})$/.exec(url.hash);
        } catch { return null; }
    }

    function membershipTokenFromScan(text) {
        try {
            const url = new URL(text);
            const queryToken = url.searchParams.get('t');
            const queryFormat = url.searchParams.size === 1 && /^[a-f0-9]{64}$/i.test(queryToken || '') && url.hash === '';
            const hashToken = /^#t=([a-f0-9]{64})$/i.exec(url.hash)?.[1];
            const allowedCardFields = new Set(['nombre', 'folio', 'alta']);
            const cardFormat = !!hashToken && [...url.searchParams.keys()].every(key => allowedCardFields.has(key));
            if (url.origin !== location.origin || url.pathname.split('/').pop() !== 'ticket.html' ||
                url.username || url.password) return null;
            return cardFormat ? hashToken : queryFormat ? queryToken : null;
        } catch { return null; }
    }

    async function stop() {
        const session = active;
        active = null;
        if (!session) return;
        clearTimeout(session.timer);
        session.challenge = null;
        scan.disabled = logout.disabled = true;
        try {
            if (session.camera.isScanning) await session.camera.stop();
            session.camera.clear();
        } catch {
            byId('reader').querySelectorAll('video').forEach(video => {
                video.srcObject?.getTracks().forEach(track => track.stop());
            });
            byId('reader').replaceChildren();
        } finally {
            scan.textContent = 'Escanear y canjear';
            scan.disabled = logout.disabled = false;
        }
    }

    function ready() {
        show('info', 'Caja de autolavado', 'Escanea el QR de la tarjeta de membresía para registrar el lavado. También puedes usar el QR temporal del pase abierto en el celular del cliente.');
        scan.hidden = false;
    }

    function finish(session, kind, title, detail) {
        if (active !== session) return;
        show(kind, title, detail);
        return stop();
    }

    function expire(session) {
        if (session.submitted) {
            return finish(session, 'warn', 'Canje sin confirmar', 'Verifica el estado del folio antes de repetir la operación.');
        }
        return finish(session, 'warn', 'Tiempo agotado', 'Vuelve a escanear el pase desde el primer código.');
    }

    function current(session) {
        if (active !== session) return false;
        if (Date.now() < session.deadline) return true;
        expire(session);
        return false;
    }

    async function decoded(session, text) {
        if (active !== session || session.busy) return;
        const match = tokenFromScan(text);
        const second = !!session.challenge;
        const membershipToken = !second ? membershipTokenFromScan(text) : null;
        if (membershipToken) {
            session.busy = true;
            show('info', 'Canjeando lavado…', 'Tarjeta reconocida. Validando el pase de un solo uso.');
            try {
                const cashier = await window.gaSupabase.getProfile();
                if (!authorized(cashier) || cashier.user_id !== profile.user_id || cashier.partner_id !== profile.partner_id) {
                    scan.hidden = true;
                    return finish(session, 'danger', 'Acceso cambiado', 'Actualiza la página para continuar en la sucursal asignada.');
                }
                const {data, error} = await client.rpc('redeem_wash_card', {p_ticket_token: membershipToken});
                if (active !== session) return;
                if (error || !data) throw new Error();
                if (data.ok !== true || data.code !== 'VALID_REDEEMED_CARD') {
                    return finish(session, 'danger', 'Lavado no autorizado', data.message || 'El pase no es válido o ya fue utilizado.');
                }
                return finish(session, 'ok', 'Lavado autorizado', 'Cupón canjeado' + (data.folio ? ' · ' + data.folio : ''));
            } catch {
                return finish(session, 'warn', 'Canje sin confirmar', 'Consulta el folio antes de repetir el escaneo.');
            }
        }
        if (second && (!match || match[1] !== 'r' || match[2] === session.first)) return;
        if (!second && match?.[1] !== 't') {
            return show('warn', 'QR no reconocido', 'Enfoca el QR de la tarjeta de membresía o el QR temporal del pase.');
        }

        session.busy = true;
        const token = match[2];
        if (!second) {
            session.first = token;
            session.deadline = Date.now() + 25000;
            session.timer = setTimeout(() => expire(session), 25000);
        }
        show('info', second ? 'Confirmando canje…' : 'Validando pase…', 'Espera la confirmación antes de autorizar el lavado.');
        try {
            const cashier = await window.gaSupabase.getProfile();
            if (!current(session)) return;
            if (!authorized(cashier) || cashier.user_id !== profile.user_id || cashier.partner_id !== profile.partner_id) {
                scan.hidden = true;
                return finish(session, 'danger', 'Acceso cambiado', 'Actualiza la página para continuar en la sucursal asignada.');
            }
            // Una vez enviado el canje, cancelar la cámara no revierte el registro.
            if (second) {
                session.submitted = true;
                scan.disabled = logout.disabled = true;
            }
            const {data, error} = second
                ? await client.rpc('redeem_wash_pass', {p_token: token, p_challenge: session.challenge})
                : await client.rpc('start_wash_scan', {p_token: token});
            if (!current(session)) return;
            if (error || !data) throw new Error();
            if (data.ok !== true) {
                return finish(session, 'danger', 'Lavado no autorizado', data.message || 'El pase no es válido para esta sucursal.');
            }
            if (second) {
                if (data.code !== 'VALID_REDEEMED') throw new Error();
                return finish(session, 'ok', 'Lavado autorizado', 'Canje registrado' + (data.folio ? ' · ' + data.folio : ''));
            }
            if (data.code !== 'SCAN_STARTED' || typeof data.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(data.challenge)) throw new Error();
            session.challenge = data.challenge;
            session.busy = false;
            show('info', 'Primer código leído', 'Sigue enfocando la pantalla. El segundo código se leerá automáticamente.');
        } catch {
            return finish(session, 'warn', 'Canje sin confirmar', 'Verifica el estado del folio antes de repetir la operación.');
        }
    }

    scan.onclick = async () => {
        if (active) {
            ready();
            return stop();
        }
        show('info', 'Abriendo cámara…', 'Prepara el pase de lavado.');
        scan.disabled = logout.disabled = true;
        const session = active = {busy: true};
        try {
            session.camera = new Html5Qrcode('reader');
            await session.camera.start({facingMode: 'environment'}, {fps: 10}, text => decoded(session, text));
            if (active !== session) return session.camera.stop().catch(() => {});
            session.busy = false;
            scan.disabled = logout.disabled = false;
            scan.textContent = 'Cancelar escaneo';
            show('info', 'Escaneando', 'Enfoca el QR del pase y espera la segunda lectura.');
        } catch {
            await finish(session, 'warn', 'Cámara no disponible', 'Comprueba la conexión segura y el permiso de cámara del navegador.');
        }
    };

    logout.onclick = async () => {
        scan.hidden = true;
        show('info', 'Cerrando sesión…', '');
        await stop();
        await window.gaSupabase.logout();
        location.replace('login.html');
    };
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && byId('scanCard').classList.contains('ok')) ready();
    });
    window.addEventListener('pagehide', () => {
        show('info', 'Caja pausada', 'Vuelve a verificar la sesión.');
        stop();
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) location.reload();
    });

    try {
        if (!client) throw new Error();
        const {data, error} = await client.auth.getSession();
        if (error) throw error;
        if (!data.session?.user) {
            return show('info', 'Pase de lavado', 'Muestra el QR original al cajero. Abrir esta página no consume tu pase.');
        }
        logout.hidden = false;
        profile = await window.gaSupabase.getProfile();
        if (!authorized(profile)) {
            return show('danger', 'Caja restringida', 'Se requiere una cuenta activa autorizada para Autolavado.');
        }
        byId('branch').textContent = profile.partner?.name || 'Autolavado GESTOERY';
        byId('branch').hidden = false;
        ready();
    } catch {
        show('warn', 'Acceso sin verificar', 'Comprueba tu conexión y vuelve a cargar la página.');
    }
})();
