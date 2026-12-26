(() => {
    'use strict';
    const params = new URLSearchParams(location.search);
    const el = id => document.getElementById(id);
    const local = documentsOnly;
    if (local && !localAllowed) return;

    window.settingsStartView = 'dashboard';

    const list = el('usersList');
    const key = 'gestoery.localProfiles.v1';
    const descriptions = {
        localOwner: 'Administra los perfiles guardados en este navegador.',
        admin: 'Administra usuarios, socios, operaciones y trámites.',
        standard: 'Opera Autolavado y finaliza trámites para emitir la tarjeta QR del cliente.',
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
        localOwner: ['Gestión local de perfiles','No concede acceso al sistema Supabase.'],
        admin: ['Administración de operaciones','Gestión de socios y empleados','Acceso a trámites y prospectos'],
        standard: ['Acceso al módulo de autolavado','Seleccionar y finalizar trámites','Emitir tarjeta QR de cliente','Sin permisos para editar o eliminar expedientes'],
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
    const humanRole = role => ({owner:'Superusuario',admin:'Administrador',standard:'Estándar'})[role] || 'Estándar';
    const globalSearchInput = document.querySelector('.search-box input');
    function filterUsers(value = globalSearchInput?.value || '') {
        const query = String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX').trim();
        list.querySelectorAll('.user-row').forEach(row => {
            row.hidden = Boolean(query) && !row.dataset.searchText.includes(query);
        });
    }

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
        row.dataset.searchText = [name.textContent,role.textContent,user.email,user.phone].filter(Boolean).join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX');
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
        filterUsers();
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
    globalSearchInput?.addEventListener('input',event => filterUsers(event.target.value));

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
        el('userRoleSection').hidden = protectedRoot;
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
        el('addUserButton').hidden = !local && window.dashboardProfile?.role !== 'owner';
        el('settingsBack').focus();
    };

    const addDialog = el('addUserDialog');
    const addForm = el('addUserForm');
    const addRole = el('newUserRole');
    let userCreatedToastTimer = null;
    function showUserCreatedToast() {
        const toast = el('remSaveToast');
        const label = el('remSaveToastMsg');
        if (!toast || !label) return;
        label.textContent = '✓ Usuario agregado y guardado en Supabase';
        toast.style.display = 'flex';
        clearTimeout(userCreatedToastTimer);
        userCreatedToastTimer = setTimeout(() => { toast.style.display = 'none'; }, 3200);
    }
    addRole.onchange = () => {
        const needed = ['socio','cajero'].includes(addRole.value);
        el('newUserBranchRow').hidden = !needed;
        addForm.elements.partner_code.disabled = !needed;
        addForm.elements.partner_code.required = needed;
    };
    el('addUserButton').onclick = () => {
        if (local) {
            const redirect = 'dashboard.html?admin=1&tab=users&add=1';
            location.assign('login.html?admin=1&redirect=' + encodeURIComponent(redirect));
            return;
        }
        addForm.reset();
        addRole.onchange();
        el('addUserError').textContent = '';
        addDialog.showModal();
        addForm.elements.username.focus();
    };
    el('cancelAddUser').onclick = () => addDialog.close();
    addDialog.onclose = () => { addForm.reset(); el('saveNewUser').disabled = false; };
    addForm.querySelectorAll('.toggle-password').forEach(button => {
        button.onclick = () => {
            const input = button.closest('.password-entry').querySelector('input');
            const visible = input.type === 'password';
            input.type = visible ? 'text' : 'password';
            button.setAttribute('aria-pressed', String(visible));
            button.setAttribute('aria-label', visible ? 'Ocultar contraseña' : 'Mostrar contraseña');
            button.textContent = visible ? '◉' : '◎';
        };
    });
    addForm.onsubmit = async event => {
        event.preventDefault();
        if (el('saveNewUser').disabled || window.dashboardProfile?.role !== 'owner') return;
        const values = addForm.elements;
        const username = values.username.value.trim().toLowerCase();
        const password = values.password.value;
        el('addUserError').textContent = '';
        if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) {
            el('addUserError').textContent = 'Usa de 3 a 32 caracteres: letras, números, punto, guion o guion bajo.';
            values.username.focus();
            return;
        }
        if (password.length < 4 || new TextEncoder().encode(password).length > 72) {
            el('addUserError').textContent = 'La contraseña debe tener al menos 4 caracteres y máximo 72 bytes.';
            values.password.focus();
            return;
        }
        if (password !== values.password_confirm.value) {
            el('addUserError').textContent = 'Las contraseñas no coinciden.';
            values.password_confirm.focus();
            return;
        }
        const save = el('saveNewUser');
        save.disabled = true;
        save.textContent = 'Guardando…';
        try {
            const session = await window.gaSupabase.getSession();
            if (!session?.access_token) {
                el('addUserError').textContent = 'La sesión administrativa venció. Inicia sesión de nuevo.';
                return;
            }
            const response = await fetch(`${window.gaSupabase.url}/functions/v1/create-user`,{
                method:'POST',
                headers:{
                    apikey:window.gaSupabase.anonKey,
                    Authorization:`Bearer ${session.access_token}`,
                    'x-gestoery-authorization':`Bearer ${session.access_token}`,
                    'Content-Type':'application/json'
                },
                body:JSON.stringify({
                    username,
                    full_name:username,
                    password,
                    role:values.role.value,
                    partner_code:values.partner_code.disabled ? '' : values.partner_code.value.trim().toUpperCase()
                })
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || data?.ok !== true) {
                el('addUserError').textContent = data?.message || `No se pudo agregar el usuario (HTTP ${response.status}). Intenta de nuevo.`;
                return;
            }
            addDialog.close();
            showUserCreatedToast();
            Promise.resolve().then(() => window.loadManagedUsers?.()).catch(error => {
                console.error('El usuario se creó, pero no se pudo refrescar la lista.', error);
            });
        } catch (error) {
            el('addUserError').textContent = error instanceof Error && error.message
                ? `Falló la solicitud de alta: ${error.message}`
                : 'Falló la solicitud de alta. Revisa la conexión y vuelve a intentarlo.';
        } finally {
            save.disabled = false;
            save.textContent = 'Guardar';
        }
    };

    if (!local && params.get('tab') === 'users') {
        window.documentsReady.then(ready => {
            if (ready && window.dashboardProfile?.role === 'owner') {
                el('navConfig').click();
                el('showUsers').click();
                if (params.get('add') === '1') el('addUserButton').click();
            }
        });
    }
})();
