(() => {
    'use strict';

    const byId = id => document.getElementById(id);
    const form = byId('loginForm');
    const user = byId('username');
    const secret = byId('password');
    const remember = byId('rememberMe');
    const submit = byId('btnSubmit');
    const recover = byId('recoverPassword');
    const local = false;

    window.showAlert = (message, type = '') => {
        const box = byId('alertBox');
        box.textContent = message;
        box.className = type;
    };

    function destination(profile) {
        if (profile.role === 'cajero' && profile.partner_id) return 'canje.html';
        if (!['owner', 'admin', 'gestor'].includes(profile.role)) return null;
        const target = new URLSearchParams(location.search).get('redirect') || '';
        if (profile.role === 'owner' && /^dashboard\.html\?admin=1&tab=users(?:&add=1)?$/.test(target)) return target;
        const match = /^\/?gestoery-finalizar\.html(?:\?folio=(PRO[0-9]{8}))?$/.exec(target);
        if (match || profile.role === 'gestor') {
            return 'gestoery-finalizar.html' + (match?.[1] ? '?folio=' + match[1] : '');
        }
        return 'dashboard.html?admin=1';
    }

    if (local) {
        secret.minLength = 4;
        recover.hidden = true;
    } else {
        setupRootLogin(form, window.showAlert, destination);
        // The remembered root session is already protected by the server's
        // approved session_id. Reuse it instead of starting email OTP again.
        window.gaSupabase.getSession().then(async session => {
            if (!session?.user?.id) return;
            const profile = await window.gaSupabase.getProfile();
            if (profile?.user_id === session.user.id && profile.role === 'owner' && profile.status === 'active') {
                location.replace(destination(profile));
            }
        }).catch(() => {});
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        const username = user.value.trim();
        if (submit.disabled || username.toLowerCase() === 'root') return;
        submit.disabled = recover.disabled = true;
        let signedIn = false;
        const api = window.gaSupabase;

        try {
            if (local) {
                if (await localOwner.login(username, secret.value, remember.checked)) {
                    location.replace('dashboard.html');
                } else window.showAlert('Usuario o contraseña incorrectos.', 'error');
                return;
            }

            await api.setRemember(remember.checked);
            if (!api.client) throw new Error();
            const {data, error} = await api.login(username.toLowerCase() + '@accounts.gestor-autos.invalid', secret.value);
            if (error || !data?.session?.user?.id) {
                window.showAlert('Usuario o contraseña incorrectos.', 'error');
                return;
            }

            signedIn = true;
            const profile = await api.getProfile();
            const target = profile?.status === 'active' &&
                profile.user_id === data.session.user.id && destination(profile);
            if (!target) throw new Error();
            location.replace(target);
        } catch {
            if (signedIn) await api.client.auth.signOut({scope: 'local'}).catch(() => {});
            window.showAlert('No se pudo verificar el acceso. Intenta de nuevo.', 'error');
        } finally {
            secret.value = '';
            submit.disabled = recover.disabled = false;
        }
    });
})();
