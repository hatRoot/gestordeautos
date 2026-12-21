(() => {
    'use strict';
    const el = id => document.getElementById(id);
    const local = documentsOnly;
    if (local && !localAllowed) return;

    const sections = ['dashboard','cotizador','remisiones','autolavado','config'];
    const params = new URLSearchParams(location.search);
    let saved;
    try { saved = localStorage.getItem('gestoery.startView'); } catch {}
    window.settingsStartView = [params.get('tab'),saved].find(value => sections.includes(value)) || 'dashboard';

    const list = el('usersList');
    const key = 'gestoery.localProfiles.v1';
    const descriptions = {
        owner: 'Superusuario protegido con control total del sistema.',
        localOwner: 'Administra los perfiles guardados en este navegador.',
        admin: 'Administra usuarios, socios, operaciones y trámites.',
        supervisor: 'Asigna prospectos y supervisa resultados del equipo.',
        ventas: 'Atiende prospectos asignados y da seguimiento.',
        gestor: 'Procesa trámites y actualiza expedientes asignados.',
        contador: 'Consulta ingresos, gastos, comisiones y pagos.',
        socio: 'Gestiona la operación de su sucursal y sus comisiones.',
        partner: 'Gestiona la operación de su sucursal y sus comisiones.',
        cajero: 'Valida y canjea folios de su sucursal.',
        cliente: 'Consulta sus trámites y beneficios.'
    };
    const features = {
        owner: ['Control total del sistema','Cuenta protegida; solo lectura en esta pantalla.'],
        localOwner: ['Gestión local de perfiles','No concede acceso al sistema Supabase.'],
        admin: ['Administración de operaciones','Gestión de socios y empleados','Acceso a trámites y prospectos'],
        supervisor: ['Asignación de prospectos','Supervisión de resultados'],
        ventas: ['Atención de prospectos asignados','Seguimiento comercial'],
        gestor: ['Procesamiento de trámites','Actualización de expedientes'],
        contador: ['Consulta de ingresos y gastos','Consulta de comisiones y pagos'],
        socio: ['Operación de sucursal','Consulta de comisiones'],
        partner: ['Operación de sucursal','Consulta de comisiones'],
        cajero: ['Validación de folios','Canje de lavados'],
        cliente: ['Consulta de trámites propios','Consulta de beneficios']
    };
    let selected = null;
    let selectedButton = null;

    const cleanRole = role => role === 'owner' ? 'Superusuario' : role === 'admin' ? 'Usuario administrador' : 'Usuario estándar';
    const humanRole = role => ({owner:'Superusuario',admin:'Administrador',supervisor:'Supervisor',ventas:'Ventas',gestor:'Gestor de trámites',contador:'Contador',socio:'Socio comercial',partner:'Socio comercial',cajero:'Cajero',cliente:'Cliente'})[role] || 'Estándar';

    function userRow(user, options = {}) {
        const row = document.createElement('div');
        row.className = 'user-row' + (options.protected ? ' user-row-protected' : '');
        row.setAttribute('role','listitem');
        const identity = document.createElement('span');
        identity.className = 'user-identity';
        const name = document.createElement('b');
        name.textContent = options.protected ? 'root' : user.full_name || user.email || 'Usuario';
        const role = document.createElement('small');
        role.textContent = options.protected ? 'Superusuario' :
            options.mode === 'local' && user.role === 'owner' ? 'Usuario administrador' : cleanRole(user.role);
        identity.append(name,role);
        const info = document.createElement('button');
        info.type = 'button';
        info.className = 'user-info';
        info.textContent = 'i';
        info.setAttribute('aria-label','Información de ' + name.textContent);
        info.onclick = () => showDetails(user, options);
        row.append(identity,info);
        return row;
    }

    function renderUsers(users, mode = 'server') {
        list.replaceChildren();
        const root = mode === 'server' ? users.find(user => user.role === 'owner') : null;
        list.append(userRow(root || {full_name:'root',role:'owner'}, {protected:true, localRoot:mode === 'local'}));
        const others = mode === 'local' ? [...users] : users.filter(user => user !== root);
        others.sort((a,b) => (a.role === 'admin' ? -1 : 0) - (b.role === 'admin' ? -1 : 0) ||
            String(a.full_name || a.email).localeCompare(String(b.full_name || b.email),'es'));
        for (const user of others) list.append(userRow(user,{mode}));
        if (!others.length && mode === 'local') {
            const empty = document.createElement('div');
            empty.className = 'users-empty';
            empty.textContent = 'No hay más usuarios.';
            list.append(empty);
        }
    }

    function readLocal() {
        const rows = JSON.parse(localStorage.getItem(key) || '[]');
        if (!Array.isArray(rows)) throw new Error();
        return rows;
    }
    function drawLocal() {
        try { renderUsers(readLocal(),'local'); }
        catch { list.replaceChildren(); }
    }
    window.renderUserList = users => renderUsers(Array.isArray(users) ? users : [],'server');

    function addAttribute(label, value) {
        if (value === null || value === undefined || value === '') return;
        const item = document.createElement('div');
        item.className = 'user-attribute';
        const term = document.createElement('dt');
        term.textContent = label;
        const detail = document.createElement('dd');
        detail.textContent = String(value);
        item.append(term,detail);
        el('userAttributes').append(item);
    }

    function showDetails(user, options) {
        selected = {user,options};
        selectedButton = document.activeElement;
        const protectedRoot = Boolean(options.protected);
        const role = user.role || (protectedRoot ? 'owner' : '');
        const localOwnerRole = options.mode === 'local' && role === 'owner' && !protectedRoot;
        el('usersPane').hidden = true;
        el('userDetailPane').hidden = false;
        el('userDetailTitle').textContent = protectedRoot ? 'root' : user.full_name || user.email || 'Usuario';
        const attributes = el('userAttributes');
        attributes.replaceChildren();
        addAttribute('Nombre',protectedRoot ? 'root' : user.full_name);
        if (!options.localRoot) {
            if (protectedRoot) addAttribute('Nombre de perfil',user.full_name);
            addAttribute('Correo',user.email);
            addAttribute('Rol',localOwnerRole ? 'Propietario local' : humanRole(role));
            if (user.role !== humanRole(role)) addAttribute('Rol del sistema',user.role);
            addAttribute('Estado',user.enabled === false || user.status === 'suspended' ? 'Suspendido' : user.status === 'active' || user.enabled ? 'Activo' : '—');
            addAttribute('Teléfono',user.phone);
            addAttribute('Sucursal',user.partner?.name || user.partner_code || user.partner_id);
            addAttribute('ID',user.id || user.user_id);
            addAttribute('Creado',user.created_at ? new Date(user.created_at).toLocaleString('es-MX') : '');
            addAttribute('Actualizado',user.updated_at ? new Date(user.updated_at).toLocaleString('es-MX') : '');
            addAttribute('Correo confirmado',user.email_confirmed_at ? 'Sí' : user.email_confirmed_at === null ? 'No' : '');
            addAttribute('Teléfono confirmado',user.phone_confirmed_at ? 'Sí' : user.phone_confirmed_at === null ? 'No' : '');
            addAttribute('Último acceso',user.last_sign_in_at ? new Date(user.last_sign_in_at).toLocaleString('es-MX') : '');
        }
        el('userRoleDescription').textContent = descriptions[localOwnerRole ? 'localOwner' : role] || 'Perfil estándar con permisos asignados por el sistema.';
        const items = el('userRoleFeatures');
        items.replaceChildren();
        for (const text of features[localOwnerRole ? 'localOwner' : role] || ['Acceso limitado al perfil estándar.']) {
            const item = document.createElement('li');
            item.textContent = text;
            items.append(item);
        }
        const passwordForm = el('userPasswordForm');
        passwordForm.hidden = protectedRoot;
        passwordForm.reset();
        el('userNewPassword').minLength = options.mode === 'local' ? 4 : 12;
        el('userNewPassword').autocomplete = 'new-password';
        el('userPasswordNotice').textContent = '';
        el('rootLogin').hidden = !(protectedRoot && options.localRoot);
        el('userDetailBack').focus();
        if (options.mode !== 'local' && user.user_id && window.gaSupabase?.client) {
            const id = user.user_id;
            window.gaSupabase.client.functions.invoke('admin-user-details',{body:{user_id:id}}).then(({data,error}) => {
                if (error || data?.ok !== true || selected?.user.user_id !== id) return;
                selected.user = {...selected.user,...data.user};
                const extra = data.user;
                addAttribute('Teléfono',extra.phone);
                addAttribute('Correo confirmado',extra.email_confirmed_at ? 'Sí' : 'No');
                addAttribute('Teléfono confirmado',extra.phone_confirmed_at ? 'Sí' : 'No');
                addAttribute('Cuenta Auth creada',extra.auth_created_at ? new Date(extra.auth_created_at).toLocaleString('es-MX') : '');
                addAttribute('Último acceso',extra.last_sign_in_at ? new Date(extra.last_sign_in_at).toLocaleString('es-MX') : '');
                const known = new Set(['user_id','full_name','email','role','status','partner_id','partners','created_at','updated_at','phone','email_confirmed_at','phone_confirmed_at','auth_created_at','last_sign_in_at']);
                for (const [key,value] of Object.entries(extra)) {
                    if (known.has(key) || value === null || value === '') continue;
                    addAttribute(key.replaceAll('_',' '),typeof value === 'object' ? JSON.stringify(value) : value);
                }
            }).catch(() => {});
        }
    }

    el('userDetailBack').onclick = () => {
        el('userDetailPane').hidden = true;
        el('usersPane').hidden = false;
        selected = null;
        selectedButton?.focus();
    };

    el('userPasswordForm').onsubmit = async event => {
        event.preventDefault();
        if (!selected || selected.options.protected) return;
        const input = el('userNewPassword');
        const button = el('saveUserPassword');
        const password = input.value;
        const min = selected.options.mode === 'local' ? 4 : 12;
        if (Array.from(password).length < min || password.length > 64 || new TextEncoder().encode(password).length > 72) {
            el('userPasswordNotice').textContent = `Usa entre ${min} y 64 caracteres; máximo 72 bytes.`;
            return;
        }
        button.disabled = input.disabled = true;
        el('userPasswordNotice').textContent = 'Guardando…';
        try {
            if (selected.options.mode === 'local') {
                const rows = readLocal();
                const index = rows.findIndex(row => row.id === selected.user.id);
                if (index < 0) throw new Error();
                const owner = localOwner.owner();
                if (owner && !localOwner.active(owner)) return localOwner.logout();
                rows[index].credential = await localOwner.digest(password);
                localStorage.setItem(key,JSON.stringify(rows));
                if (rows[index].role === 'owner') localOwner.begin(rows[index],false);
                selected.user = rows[index];
            } else {
                const {data,error} = await window.gaSupabase.client.functions.invoke('admin-set-user-password',{
                    body:{user_id:selected.user.user_id,password}
                });
                if (error || data?.ok !== true) throw new Error();
            }
            input.value = '';
            el('userPasswordNotice').textContent = 'Contraseña actualizada.';
        } catch {
            el('userPasswordNotice').textContent = 'No se pudo cambiar la contraseña.';
        } finally {
            input.disabled = button.disabled = false;
        }
    };

    function home() {
        el('settingsHome').hidden = false;
        el('usersPane').hidden = true;
        el('userDetailPane').hidden = true;
        el('financesPane').hidden = true;
    }
    el('navConfig').addEventListener('click',home);
    el('settingsBack').onclick = () => { home(); el('showUsers').focus(); };
    el('userDetailBack').addEventListener('keydown',event => {
        if (event.key === 'Escape') el('userDetailBack').click();
    });
    el('financesBack').onclick = () => { home(); el('showFinances').focus(); };
    el('showFinances').onclick = () => {
        el('settingsHome').hidden = true;
        el('usersPane').hidden = true;
        el('userDetailPane').hidden = true;
        el('financesPane').hidden = false;
        el('financesBack').focus();
    };
    el('showUsers').onclick = () => {
        el('settingsHome').hidden = true;
        el('financesPane').hidden = true;
        el('userDetailPane').hidden = true;
        el('usersPane').hidden = false;
        if (local) drawLocal();
        else window.loadManagedUsers?.();
        el('settingsBack').focus();
    };

    if (local) {
        const owner = localOwner.owner();
        if (owner && localOwner.active(owner)) {
            el('openProfile').textContent = 'Cerrar sesión';
            el('openProfile').onclick = localOwner.logout;
        }
    }
    if (!local && params.get('tab') === 'users') {
        window.documentsReady.then(ready => {
            if (ready && window.dashboardProfile?.role === 'owner') {
                el('navConfig').click();
                el('showUsers').click();
            }
        });
    }
})();
