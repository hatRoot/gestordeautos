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
        try {
            await window.gaSupabase.setRemember(true);
            const {data,error} = await window.gaSupabase.client.functions.invoke('root-login', {
                body:{action:'password-login',password}
            });
            if (error || data?.ok !== true || !data.access_token || !data.refresh_token) {
                throw new Error('credentials');
            }
            const {data:sessionData,error:sessionError} = await window.gaSupabase.client.auth.setSession({
                access_token:data.access_token, refresh_token:data.refresh_token
            });
            if (sessionError || !sessionData?.session?.user?.id) throw new Error('session');
            const profile = await window.gaSupabase.getProfile();
            if (profile?.user_id !== sessionData.session.user.id || profile.role !== 'owner' || profile.status !== 'active') {
                throw new Error('profile');
            }
            location.replace(destination(profile));
        } catch (error) {
            const credentials = error?.message === 'credentials';
            await window.gaSupabase.client?.auth.signOut({scope:'local'}).catch(() => {});
            notify(credentials ? 'Usuario o contraseña incorrectos.' : 'No se pudo verificar el acceso. Intenta de nuevo.', 'error');
        } finally {
            submit.disabled = recover.disabled = user.readOnly = secret.readOnly = false;
            secret.value = '';
        }
    });
}
