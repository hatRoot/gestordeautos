function setupRootLogin(form, notify, destination) {
    const user = document.getElementById('username');
    const secret = document.getElementById('password');
    const submit = document.getElementById('btnSubmit');
    const recover = document.getElementById('recoverPassword');
    const isRoot = () => user.value.trim().toLowerCase() === 'root';

    user.type = 'text';
    user.pattern = '[Rr][Oo][Oo][Tt]';
    user.title = 'Escribe root para continuar.';

    form.addEventListener('submit', async event => {
        if (!isRoot()) return;
        event.preventDefault();
        if (submit.disabled) return;
        const password = secret.value;
        if (password.length < 4) {
            notify('Escribe la contraseña de root.', 'error');
            secret.focus();
            return;
        }
        submit.disabled = recover.disabled = user.readOnly = secret.readOnly = true;
        secret.value = '';
        let sessionInstalled = false;
        try {
            await window.gaSupabase.setRemember(true);
            const {data,error} = await window.gaSupabase.client.functions.invoke('root-login', {
                body:{action:'password-login',password}
            });
            if (error) {
                const status = error.context?.status;
                throw new Error(status === 401 ? 'credentials' : status === 403 ? 'server-version' : 'service');
            }
            if (data?.ok !== true || !data.access_token || !data.refresh_token) throw new Error('service');
            const {data:sessionData,error:sessionError} = await window.gaSupabase.client.auth.setSession({
                access_token:data.access_token, refresh_token:data.refresh_token
            });
            if (sessionError || !sessionData?.session?.user?.id) throw new Error('session');
            sessionInstalled = true;
            const profile = await window.gaSupabase.getProfile();
            if (profile?.user_id !== sessionData.session.user.id || profile.role !== 'owner' || profile.status !== 'active') {
                throw new Error('profile');
            }
            location.replace(destination(profile));
        } catch (error) {
            if (sessionInstalled) await window.gaSupabase.client?.auth.signOut({scope:'local'}).catch(() => {});
            const message = error?.message === 'credentials' ? 'Usuario o contraseña incorrectos.' :
                error?.message === 'server-version' ? 'Supabase aún tiene la versión anterior de root-login. Hay que desplegar la función actualizada.' :
                'No se pudo verificar el acceso. Intenta de nuevo.';
            notify(message, 'error');
        } finally {
            submit.disabled = recover.disabled = user.readOnly = secret.readOnly = false;
            secret.value = '';
        }
    });
}
