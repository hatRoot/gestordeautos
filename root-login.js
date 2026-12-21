function setupRootLogin(form, notify, destination) {
    const user = document.getElementById('username');
    const secret = document.getElementById('password');
    const verify = document.getElementById('rootVerify');
    const code = document.getElementById('rootCode');
    const submit = document.getElementById('btnSubmit');
    const recover = document.getElementById('recoverPassword');
    const confirm = verify.querySelector('button');
    const isRoot = () => user.value.trim().toLowerCase() === 'root';
    let password = '';
    let expiry;

    user.type = 'text';
    user.pattern = '[Rr][Oo][Oo][Tt]';
    user.title = 'Escribe root para continuar.';
    function updateFields() {
        secret.minLength = isRoot() ? 4 : 6;
    }
    user.addEventListener('input', updateFields);
    updateFields();

    function reset() {
        clearTimeout(expiry);
        password = secret.value = code.value = '';
        verify.hidden = true;
        form.hidden = false;
    }
    window.addEventListener('pagehide', reset);

    async function invoke(body) {
        const {data, error} = await window.gaSupabase.client.functions.invoke('root-login', {body});
        if (error || data?.ok !== true) throw new Error();
        return data;
    }

    form.addEventListener('submit', async event => {
        if (!isRoot()) return;
        event.preventDefault();
        if (submit.disabled || form.hidden) return;
        if (secret.value.length < 4) {
            notify('Escribe la contraseña de root.', 'error');
            return;
        }
        submit.disabled = recover.disabled = user.readOnly = secret.readOnly = true;
        password = secret.value;
        secret.value = '';
        try {
            const session = await window.gaSupabase.getSession();
            if (session?.user?.id) {
                const profile = await window.gaSupabase.getProfile();
                if (profile?.user_id === session.user.id && profile.role === 'owner' && profile.status === 'active') {
                    try {
                        await invoke({action: 'resume', password});
                    } catch {
                        notify('No se pudo validar la contraseña de root. Revisa la contraseña e inténtalo de nuevo.', 'error');
                        return;
                    }
                    password = '';
                    location.replace(destination(profile));
                    return;
                }
            }
            // Root keeps an account session across dashboard modules and tabs.
            await window.gaSupabase.setRemember(true);
            await invoke({action: 'start', password});
            if (!password) return;
            form.hidden = true;
            verify.hidden = false;
            notify('Ingresa el código enviado a tu correo.', 'success');
            code.focus();
            expiry = setTimeout(() => {
                reset();
                notify('Vuelve a iniciar sesión para solicitar otro código.', 'error');
            }, 600000);
        } catch {
            reset();
            notify('No se pudo iniciar la verificación. Revisa tus datos e intenta de nuevo.', 'error');
        } finally {
            submit.disabled = recover.disabled = user.readOnly = secret.readOnly = false;
        }
    });

    verify.addEventListener('submit', async event => {
        event.preventDefault();
        if (!password || confirm.disabled || !/^[0-9]{6,10}$/.test(code.value)) return;
        confirm.disabled = true;
        const auth = window.gaSupabase.client.auth;
        let installing = false;
        try {
            const tokens = await invoke({action: 'verify', password, code: code.value});
            if (!password || !tokens.access_token || !tokens.refresh_token) throw new Error();
            clearTimeout(expiry);
            password = code.value = '';
            installing = true;
            const {data, error} = await auth.setSession({
                access_token: tokens.access_token,
                refresh_token: tokens.refresh_token
            });
            if (error || !data?.session?.user?.id) throw new Error();
            const profile = await window.gaSupabase.getProfile();
            if (profile?.role !== 'owner' || profile.status !== 'active' ||
                profile.user_id !== data.session.user.id) throw new Error();
            location.replace(destination(profile));
        } catch {
            code.value = '';
            if (installing) {
                reset();
                await auth.signOut({scope: 'local'}).catch(() => {});
                notify('No se pudo confirmar el acceso de propietario.', 'error');
            } else if (password) {
                notify('No se pudo verificar el código. Intenta de nuevo.', 'error');
                code.focus();
            }
        } finally {
            confirm.disabled = false;
        }
    });
}
