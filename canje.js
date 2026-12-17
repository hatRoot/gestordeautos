(async () => {
    if (location.hash || location.search) history.replaceState(null, '', location.pathname);
    const byId = id => document.getElementById(id);
    const scan = byId('scan');
    const logout = byId('logout');
    const client = window.gaSupabase?.client;
    let camera;
    let reading = false;
    let profile;

    function show(kind, title, detail) {
        byId('scanCard').className = 'scan-card ' + kind;
        byId('resultTitle').textContent = title;
        byId('resultDesc').textContent = detail;
        byId('scanCard').querySelector('i').className = 'fas fa-' +
            ({ok:'check', danger:'times', warn:'exclamation', info:'qrcode'})[kind];
    }

    function authorized(p) {
        return p?.role === 'cajero' && p.status === 'active' && !!p.partner_id;
    }

    // Nunca usar la URL de la pestaña como autorización de canje.
    function tokenFromScan(text) {
        try {
            const url = new URL(text);

            if (url.origin !== location.origin || url.pathname !== location.pathname ||
                url.username || url.password || url.search) return null;
            return /^#t=([a-f0-9]{64})$/.exec(url.hash)?.[1] || null;
        } catch { return null; }
    }

    async function stop() {
        reading = false;
        if (camera?.isScanning) await camera.stop();
        camera?.clear();
        camera = null;
        scan.textContent = 'Escanear y canjear';
    }

    function ready() {
        show('info', 'Caja de autolavado', 'Al escanear un pase válido se canjeará el lavado de inmediato.');
        scan.hidden = false;
    }

    async function decoded(text) {
        if (!reading) return;
        reading = false;
        scan.disabled = logout.disabled = true;
        try {
            await stop();
            const token = tokenFromScan(text);
            if (!token) return show('warn', 'QR no reconocido', 'Escanea un pase de lavado de este sitio.');
            show('info', 'Validando pase…', 'Espera la confirmación antes de autorizar el lavado.');
            const current = await window.gaSupabase.getProfile();
            if (!authorized(current) || current.user_id !== profile.user_id || current.partner_id !== profile.partner_id) {
                scan.hidden = true;
                return show('danger', 'Acceso cambiado', 'Vuelve a iniciar sesión en la sucursal asignada.');
            }
            const {data, error} = await client.rpc('redeem_wash_pass', {p_token: token});
            if (error || !data) throw new Error();
            if (data.ok === true) {
                show('ok', 'Lavado autorizado', 'Canje registrado' + (data.folio ? ' · ' + data.folio : ''));
            } else {
                show('danger', 'Lavado no autorizado', data.message || 'El pase no es válido para esta sucursal.');
            }
        } catch {
            show('warn', 'Canje sin confirmar', 'Verifica el estado del folio antes de repetir la operación.');
        } finally {
            scan.disabled = logout.disabled = false;
        }
    }

    scan.onclick = async () => {
        scan.disabled = logout.disabled = true;
        try {
            if (reading) {
                await stop();
                return ready();
            }
            camera = new Html5Qrcode('reader');
            await camera.start({facingMode: 'environment'}, {fps: 10}, decoded);
            reading = true;
            scan.textContent = 'Cancelar escaneo';
            show('info', 'Escaneando', 'Enfoca el QR del pase para canjearlo.');
        } catch {
            await stop().catch(() => {});
            show('warn', 'Cámara no disponible', 'Comprueba la conexión segura y el permiso de cámara del navegador.');
        } finally {
            scan.disabled = logout.disabled = false;
        }
    };

    logout.onclick = async () => {
        scan.hidden = true;
        await stop().catch(() => {});
        await window.gaSupabase.logout();
        location.replace('login.html');
    };
    window.addEventListener('pagehide', () => { stop().catch(() => {}); });

    try {
        if (!client) throw new Error();
        const {data, error} = await client.auth.getSession();
        if (error) throw error;
        if (!data.session?.user) {
            byId('login').hidden = false;
            return show('info', 'Pase de lavado', 'Muestra el QR original al cajero. Abrir esta página no consume tu pase.');
        }
        logout.hidden = false;
        profile = await window.gaSupabase.getProfile();
        if (!authorized(profile)) {
            return show('danger', 'Caja restringida', 'Se requiere una cuenta de cajero activa con sucursal asignada.');
        }
        byId('branch').textContent = profile.partner?.name || 'Sucursal asignada';
        byId('branch').hidden = false;
        ready();
    } catch {
        show('warn', 'Acceso sin verificar', 'Comprueba tu conexión y vuelve a cargar la página.');
    }
})();
