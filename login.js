(() => {
    'use strict';

    const byId = id => document.getElementById(id);
    const form = byId('loginForm');
    const user = byId('username');
    const secret = byId('password');
    const remember = byId('rememberMe');
    const submit = byId('btnSubmit');
    const recover = byId('recoverPassword');
    const togglePassword = byId('togglePassword');
    const local = false;

    togglePassword.addEventListener('click', () => {
        const visible = secret.type === 'password';
        secret.type = visible ? 'text' : 'password';
        togglePassword.setAttribute('aria-pressed', String(visible));
        togglePassword.setAttribute('aria-label', visible ? 'Ocultar contraseña' : 'Mostrar contraseña');
    });

    window.showAlert = (message, type = '') => {
        const box = byId('alertBox');
        box.textContent = message;
        box.className = type;
    };

    function destination(profile) {
        if (profile.role === 'cajero' && profile.partner_id) return 'canje.html';
        if (profile.role === 'standard') return 'gestoery-finalizar.html';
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
            const {data:loginData,error:loginError} = await api.client.functions.invoke('root-login', {
                body:{action:'username-login',username,password:secret.value}
            });
            if (loginError || loginData?.ok !== true || !loginData.access_token || !loginData.refresh_token) {
                window.showAlert('Usuario o contraseña incorrectos.', 'error');
                return;
            }

            const {data:sessionData,error:sessionError} = await api.client.auth.setSession({
                access_token:loginData.access_token,
                refresh_token:loginData.refresh_token
            });
            if (sessionError || !sessionData?.session?.user?.id) throw new Error();

            signedIn = true;
            const profile = await api.getProfile();
            const target = profile?.status === 'active' &&
                profile.user_id === sessionData.session.user.id && destination(profile);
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
