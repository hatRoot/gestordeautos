(() => {
    'use strict';
    const el = id => document.getElementById(id);
    const local = documentsOnly;
    if (local && !localAllowed) return;
    const sections = ['dashboard','cotizador','remisiones','autolavado','config'];
    const tab = new URLSearchParams(location.search).get('tab');
    let saved;
    try { saved = localStorage.getItem('gestoery.startView'); } catch {}
    window.settingsStartView = [tab, saved].find(value => sections.includes(value)) || 'dashboard';

    const sheet = el('userSheet');
    const form = el('cfgCreateUserForm');
    const fields = form.elements;
    const list = el('localUsers');
    const notice = el('usersNotice');
    const key = 'gestoery.localProfiles.v1';
    const roles = new Map(Array.from(fields.role.options, option => [option.value,option.text]));
    let editing = null;
    let saving = false;
    const initials = name => name.trim().split(/\s+/).slice(0,2).map(word => word[0]).join('').toUpperCase() || '+';
    if (local) roles.set('owner','Propietario local');
    function showOwner() {
        const user = localOwner.owner();
        if (!user || !localOwner.active(user)) return;
        el('btnCfgLogout').hidden = false;
        el('btnCfgLogout').onclick = localOwner.logout;
        el('openProfile').textContent = 'Cerrar sesión';
        el('openProfile').onclick = localOwner.logout;
        el('userScope').textContent = 'Solo el propietario puede entrar al panel local en este navegador.';
    }
    if (local) document.addEventListener('DOMContentLoaded',showOwner);
    function read() {
        const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
        if (!Array.isArray(rows) || rows.some(row => typeof row?.full_name !== 'string' ||
            !roles.has(row.role) || typeof row.id !== 'string')) throw new Error();
        return rows;
    }
    function draw() {
        list.replaceChildren();
        try {
            const rows = read();
            list.hidden = !rows.length;
            for (const row of rows) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'settings-row';
                const avatar = document.createElement('span');
                avatar.className = 'profile-avatar';
                avatar.textContent = initials(row.full_name);
                const info = document.createElement('span');
                const name = document.createElement('b');
                name.textContent = row.full_name;
                const detail = document.createElement('small');
                detail.textContent = [roles.get(row.role),row.partner_code,row.enabled ? '' : 'Desactivado'].filter(Boolean).join(' · ');
                info.append(name,detail);
                const arrow = document.createElement('i');
                arrow.className = 'settings-chevron';
                button.append(avatar,info,arrow);
                button.onclick = () => open(row);
                list.append(button);
            }
        } catch { notice.textContent = 'No se pudieron leer los perfiles de este navegador.'; }
    }
    const rootForm = el('rootPasswordForm');
    const rootInput = el('rootPassword');
    const rootNotice = el('rootNotice');
    const canChangeRoot = () => !local && window.dashboardProfile?.role === 'owner'
        && window.dashboardProfile.status === 'active' && !window.dashboardProfile.legacyMode;
    function clearRoot() {
        rootForm.reset();
        rootNotice.textContent = '';
    }
    window.addEventListener('pagehide',clearRoot);
    document.querySelectorAll('.nav-item').forEach(item => item.addEventListener('click',clearRoot));
    rootForm.onsubmit = async event => {
        event.preventDefault();
        const save = el('rootSave');
        if (save.disabled || !canChangeRoot()) return;
        const password = rootInput.value;
        if (Array.from(password).length < 12 || new TextEncoder().encode(password).length > 72) {
            rootNotice.textContent = 'Usa al menos 12 caracteres sin superar 72 bytes.';
            return;
        }
        save.disabled = rootInput.disabled = true;
        rootNotice.textContent = 'Guardando…';
        try {
            const {data,error} = await window.gaSupabase.client.rpc('change_root_password',{p_password:password});
            if (error || data !== true) throw new Error();
            rootNotice.textContent = 'Contraseña actualizada.';
        } catch {
            rootNotice.textContent = 'No se pudo cambiar la contraseña. Verifica tu sesión de root.';
        } finally {
            rootForm.reset();
            save.disabled = rootInput.disabled = false;
        }
    };
    function home() {
        clearRoot();
        el('settingsHome').hidden = false;
        el('usersPane').hidden = true;
        el('financesPane').hidden = true;
    }
    el('navConfig').addEventListener('click',home);
    el('settingsBack').onclick = () => { home(); el('showUsers').focus(); };
    el('financesBack').onclick = () => { home(); el('showFinances').focus(); };
    el('showFinances').onclick = () => {
        el('settingsHome').hidden = true;
        el('financesPane').hidden = false;
        el('financesBack').focus();
    };
    el('showUsers').onclick = () => {
        el('settingsHome').hidden = true;
        el('usersPane').hidden = false;
        el('rootLogin').hidden = !local;
        rootForm.hidden = !canChangeRoot();
        el('rootState').textContent = local
            ? 'Sin conexión a la cuenta del sistema. El propietario local solo gestiona este navegador.'
            : canChangeRoot() ? 'Sesión de propietario activa. Solo puedes cambiar la contraseña.'
            : 'Se requiere una sesión de propietario activa para cambiar la contraseña.';
        list.hidden = !local;
        el('serverUsers').hidden = local;
        const owner = window.dashboardProfile?.role === 'owner' && !window.dashboardProfile.legacyMode;
        el('addGroup').hidden = !local && !owner;
        el('userScope').textContent = local
            ? 'Los perfiles locales solo funcionan en este navegador. Para agregar usuarios del sistema, inicia sesión como root.'
            : owner ? 'Gestiona las cuentas y sus permisos.' : 'El alta requiere una cuenta de propietario con los permisos actualizados.';
        notice.textContent = '';
        if (local) draw();
        el('settingsBack').focus();
    };
    fields.role.onchange = () => {
        const needed = ['socio','cajero'].includes(fields.role.value);
        el('branchRow').hidden = fields.partner_code.disabled = !needed;
        fields.partner_code.required = needed;
    };
    fields.email.oninput = fields.phone.oninput = () => { fields.contacts_verified.checked = false; };
    fields.full_name.oninput = () => { el('userAvatar').textContent = initials(fields.full_name.value); };
    function open(row) {
        editing = row?.id ?? null;
        form.reset();
        const isOwner = local && (row ? row.role === 'owner' : !localOwner.owner());
        fields.role.querySelector('[value=owner]')?.remove();
        if (isOwner) fields.role.add(new Option('Propietario local','owner',true,true));
        fields.role.disabled = isOwner;
        el('cfgUserName').parentElement.firstChild.textContent = isOwner ? 'Usuario' : 'Nombre completo';
        fields.full_name.placeholder = isOwner ? 'Tu nombre de usuario' : 'Nombre y apellidos';
        fields.full_name.autocomplete = isOwner ? 'username' : 'off';
        el('sheetHeading').textContent = editing ? 'Editar usuario' : 'Nuevo usuario';
        el('userError').textContent = '';
        el('emailRow').hidden = fields.email.disabled = local;
        el('phoneRow').hidden = fields.phone.disabled = local;
        el('verifyContacts').hidden = fields.contacts_verified.disabled = local;
        fields.password.required = !row?.credential;
        fields.password.minLength = local ? 4 : 12;
        fields.password.placeholder = row?.credential ? 'Sin cambios' : 'Mínimo ' + fields.password.minLength + ' caracteres';
        el('localActive').hidden = !local || isOwner;
        el('deleteProfile').hidden = !editing || isOwner;
        el('sheetHint').textContent = local
            ? (isOwner ? 'Recuerda tu usuario y contraseña. El acceso solo funciona en este navegador y no tiene recuperación por correo.'
                : 'Este perfil no concede acceso al sistema.')
            : 'Incluye el indicativo internacional del teléfono. Para México usa +52 y los 10 dígitos del número.';
        if (row) {
            fields.full_name.value = row.full_name;

            fields.role.value = row.role;
            fields.partner_code.value = row.partner_code || '';
            fields.enabled.checked = row.enabled;
        }
        fields.role.onchange();
        fields.full_name.oninput();
        sheet.showModal();
        fields.full_name.focus();
    }
    el('addUser').onclick = () => {
        if (local) {
            location.assign('login.html?admin=1&redirect=' + encodeURIComponent('dashboard.html?admin=1&tab=users'));
            return;
        }
        open();
    };
    if (!local && tab === 'users') {
        window.documentsReady.then(ready => {
            if (!ready) return;
            el('navConfig').click();
            el('showUsers').click();
            if (canChangeRoot()) open();
        });
    }
    el('cancelUser').onclick = () => sheet.close();
    sheet.oncancel = e => { if (saving) e.preventDefault(); };
    sheet.onclose = () => { fields.password.value = ''; };
    el('deleteProfile').onclick = () => {
        if (!local || !editing || editing === localOwner.owner()?.id || !confirm('¿Eliminar este perfil de este navegador?')) return;
        try {
            localStorage.setItem(key,JSON.stringify(read().filter(row => row.id !== editing)));
            draw();
            sheet.close();
            notice.textContent = 'Perfil local eliminado.';
        } catch { el('userError').textContent = 'No se pudo eliminar el perfil.'; }
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (saving || (local && !editing)) return;
        const input = {full_name:fields.full_name.value.trim(),
            role:fields.role.value, partner_code:fields.partner_code.disabled ? '' : fields.partner_code.value.trim().toUpperCase()};
        const error = el('userError');
        error.textContent = '';
        if (input.full_name.toLowerCase() === 'root') { error.textContent = 'El nombre root está reservado.'; return; }
        if (input.full_name.length < 2) { error.textContent = 'Escribe el nombre completo.'; return; }
        saving = el('saveUser').disabled = el('cancelUser').disabled = true;
        try {
            if (local) {
                const credential = fields.password.value ? await localOwner.digest(fields.password.value) : null;
                const rows = read();
                const previous = rows.find(r => r.id === editing);
                const owner = rows.find(r => r.role === 'owner');
                if (owner && !localOwner.active(owner)) return localOwner.logout();
                if ((input.role === 'owner') !== (editing ? previous?.role === 'owner' : !owner)) {
                    error.textContent = 'El propietario cambió. Recarga el panel.'; return;
                }
                if (rows.some(r => r.id !== editing && localOwner.normalize(r.full_name) === localOwner.normalize(input.full_name))) {
                    error.textContent = 'Ese nombre de usuario ya está en uso.'; return;
                }
                const row = {...previous, ...input, id:editing, enabled:fields.enabled.checked,
                    credential:credential || previous?.credential};
                if (!row.credential) throw new Error();
                if (row.role === 'owner') row.enabled = true;
                const index = rows.findIndex(r => r.id === editing);
                if (index < 0) throw new Error();
                rows[index] = row;
                localStorage.setItem(key,JSON.stringify(rows));
                if (row.role === 'owner') {
                    localOwner.begin(row,false);
                    showOwner();
                }
                draw();
                notice.textContent = 'Perfil local actualizado.';
            } else {
                if (window.dashboardProfile?.role !== 'owner' || window.dashboardProfile.legacyMode) return;
                const phone = fields.phone.value.replace(/[\s().-]/g,'');
                if (!/^\+[1-9]\d{7,14}$/.test(phone) || (phone.startsWith('+52') && phone.length !== 13)) {
                    error.textContent = 'Escribe el teléfono con indicativo internacional. Para México usa +52 y 10 dígitos.';
                    fields.phone.focus();
                    return;
                }
                if (!fields.contacts_verified.checked) {
                    error.textContent = 'Confirma el correo y el teléfono antes de guardar.';
                    return;
                }
                const result = await window.gaSupabase.client.functions.invoke('create-user',
                    {body:{...input,phone,contacts_verified:true,email:fields.email.value.trim().toLowerCase(),password:fields.password.value}});
                if (result.error || result.data?.ok !== true) {
                    const details = await result.error?.context?.json?.().catch(() => null);
                    error.textContent = details?.message || 'No se pudo confirmar el alta. Revisa las cuentas antes de reintentar.';
                    return;
                }
                el('btnCfgRefreshUsers').click();
                notice.textContent = 'Cuenta creada.';
            }
            sheet.close();
        } catch {
            error.textContent = local ? 'No se pudo guardar el perfil en este navegador.' : 'No se pudo confirmar el alta. Comprueba las cuentas.';
        } finally {
            saving = el('saveUser').disabled = el('cancelUser').disabled = false;
        }
    };
})();
