(() => {
    'use strict';
    const el = id => document.getElementById(id);
    const local = documentsOnly;
    const sections = {dashboard:'Dashboard', cotizador:'Cotizador Vehicular', remisiones:'Notas de Remisión',
        autolavado:'Auto Lavado', config:'Configuración'};
    const start = el('settingsStart');
    for (const [key, label] of Object.entries(sections)) start.add(new Option(label,key));
    try {
        const saved = localStorage.getItem('gestoery.startView');
        if (Object.hasOwn(sections, saved)) start.value = saved;
    } catch { el('startNotice').textContent = 'Almacenamiento no disponible.'; }
    start.onchange = () => {
        try {
            localStorage.setItem('gestoery.startView',start.value);
            el('startNotice').textContent = 'Preferencia guardada en este navegador.';
        } catch { el('startNotice').textContent = 'No se pudo guardar la preferencia.'; }
    };
    const tab = new URLSearchParams(location.search).get('tab');
    window.settingsStartView = Object.hasOwn(sections,tab) ? tab : start.value;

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
    async function passwordDigest(password) {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password),
            'PBKDF2', false, ['deriveBits']);
        const options = {name:'PBKDF2', hash:'SHA-256', salt, iterations:600000};
        const digest = await crypto.subtle.deriveBits(options, material, 256);
        const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
        return {algorithm:'PBKDF2-SHA256', iterations:options.iterations, salt:encode(salt), hash:encode(digest)};
    }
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
    function home() {
        el('settingsHome').hidden = false;
        el('usersPane').hidden = true;
    }
    el('navConfig').addEventListener('click',home);
    el('settingsBack').onclick = () => { home(); el('showUsers').focus(); };
    el('showUsers').onclick = () => {
        el('settingsHome').hidden = true;
        el('usersPane').hidden = false;
        list.hidden = !local;
        el('serverUsers').hidden = local;
        const owner = window.dashboardProfile?.role === 'owner' && !window.dashboardProfile.legacyMode;
        el('addGroup').hidden = !local && !owner;
        el('userScope').textContent = local
            ? 'Perfiles de este navegador. No permiten iniciar sesión y son visibles para quien use este navegador.'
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
    fields.full_name.oninput = () => { el('userAvatar').textContent = initials(fields.full_name.value); };
    function open(row) {
        editing = row?.id ?? null;
        form.reset();
        el('sheetHeading').textContent = editing ? 'Editar usuario' : 'Nuevo usuario';
        el('userError').textContent = '';
        el('emailRow').hidden = fields.email.disabled = local;
        fields.password.required = !row?.credential;
        fields.password.placeholder = row?.credential ? 'Sin cambios' : 'Mínimo 12 caracteres';
        el('localActive').hidden = !local;
        el('deleteProfile').hidden = !editing;
        el('sheetHint').textContent = local
            ? 'Solo se guarda en este navegador. Este perfil no concede acceso al sistema.'
            : 'Se creará una cuenta en Supabase. El rol determina los permisos.';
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
    el('addUser').onclick = () => open();
    el('cancelUser').onclick = () => sheet.close();
    sheet.oncancel = e => { if (saving) e.preventDefault(); };
    sheet.onclose = () => { fields.password.value = ''; };
    el('deleteProfile').onclick = () => {
        if (!local || !editing || !confirm('¿Eliminar este perfil de este navegador?')) return;
        try {
            localStorage.setItem(key,JSON.stringify(read().filter(row => row.id !== editing)));
            draw();
            sheet.close();
            notice.textContent = 'Perfil local eliminado.';
        } catch { el('userError').textContent = 'No se pudo eliminar el perfil.'; }
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (saving) return;
        const input = {full_name:fields.full_name.value.trim(),
            role:fields.role.value, partner_code:fields.partner_code.disabled ? '' : fields.partner_code.value.trim().toUpperCase()};
        const error = el('userError');
        error.textContent = '';
        if (input.full_name.length < 2) { error.textContent = 'Escribe el nombre completo.'; return; }
        saving = el('saveUser').disabled = el('cancelUser').disabled = true;
        try {
            if (local) {
                const credential = fields.password.value ? await passwordDigest(fields.password.value) : null;
                const rows = read();
                const previous = rows.find(r => r.id === editing);
                const row = {...previous, ...input, id:editing || crypto.randomUUID(), enabled:fields.enabled.checked,
                    credential:credential || previous?.credential};
                if (!row.credential) throw new Error();
                if (editing) {
                    const index = rows.findIndex(r => r.id === editing);
                    if (index < 0) throw new Error();
                    rows[index] = row;
                } else rows.push(row);
                localStorage.setItem(key,JSON.stringify(rows));
                draw();
                notice.textContent = editing ? 'Perfil local actualizado.' : 'Perfil local creado.';
            } else {
                if (window.dashboardProfile?.role !== 'owner' || window.dashboardProfile.legacyMode) return;
                const result = await window.gaSupabase.client.functions.invoke('create-user',
                    {body:{...input,email:fields.email.value.trim().toLowerCase(),password:fields.password.value}});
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
