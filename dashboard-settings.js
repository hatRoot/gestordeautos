(() => {
    'use strict';
    const params = new URLSearchParams(location.search);
    const el = id => document.getElementById(id);
    const local = documentsOnly;
    if (local && !localAllowed) return;

    window.settingsStartView = 'dashboard';

    const list = el('usersList');
    const key = 'gestoery.localProfiles.v1';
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
        name.textContent = options.protected ? 'root' : user.full_name || 'Usuario';
        const role = document.createElement('small');
        role.textContent = options.protected ? 'Superusuario' :
            options.mode === 'local' && user.role === 'owner' ? 'Usuario administrador' : cleanRole(user.role);
        identity.append(name,role);
        row.dataset.searchText = [name.textContent,role.textContent].filter(Boolean).join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX');
        const info = document.createElement('button');
        info.type = 'button';
        info.className = 'user-info';
        info.textContent = 'i';
        info.setAttribute('aria-label','Información de ' + name.textContent);
        info.onclick = () => showDetails(user, options);
        row.append(identity,info);
        const canDelete = options.mode !== 'local' && !options.protected &&
            window.dashboardProfile?.role === 'owner' && user.user_id !== window.dashboardProfile?.user_id;
        if (canDelete) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'user-delete';
            remove.textContent = 'Eliminar';
            remove.setAttribute('aria-label','Eliminar usuario ' + name.textContent);
            remove.onclick = () => deleteUser(user, remove);
            row.append(remove);
        }
        return row;
    }

    async function deleteUser(user, button) {
        const username = user.full_name || 'este usuario';
        if (!window.confirm(`¿Eliminar la cuenta de ${username}? Se cerrará su acceso y no podrá iniciar sesión.`)) return;
        button.disabled = true;
        try {
            const {data,error} = await window.gaSupabase.client.functions.invoke('delete-user',{
                body:{user_id:user.user_id}
            });
            if (error || data?.ok !== true) throw new Error();
            await window.loadManagedUsers?.();
            if (data.audit_warning) window.alert('Usuario eliminado. No se pudo confirmar el registro en la bitácora.');
            else window.alert('Usuario eliminado y registrado en la bitácora.');
        } catch {
            button.disabled = false;
            window.alert('No se pudo eliminar el usuario. Revisa la conexión y el registro de auditoría.');
        }
    }

    function renderUsers(users, mode = 'server') {
        list.replaceChildren();
        const root = mode === 'server' ? users.find(user => user.role === 'owner') : null;
        list.append(userRow(root || {full_name:'root',role:'owner'}, {protected:true, localRoot:mode === 'local'}));
        const others = mode === 'local' ? [...users] : users.filter(user => user !== root);
        others.sort((a,b) => (a.role === 'admin' ? -1 : 0) - (b.role === 'admin' ? -1 : 0) ||
            String(a.full_name || 'Usuario').localeCompare(String(b.full_name || 'Usuario'),'es'));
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
        el('userDetailTitle').textContent = protectedRoot ? 'root' : user.full_name || 'Usuario';
        const attributes = el('userAttributes');
        attributes.replaceChildren();
        addAttribute('Nombre',protectedRoot ? 'root' : user.full_name);
        if (!protectedRoot && !options.localRoot) {
            addAttribute('Rol',localOwnerRole ? 'Propietario local' : humanRole(role));
            addAttribute('Teléfono',user.phone);
            addAttribute('Sucursal',user.partner?.name || user.partner_code);
        }
        const passwordForm = el('userPasswordForm');
        passwordForm.hidden = protectedRoot;
        passwordForm.reset();
        const passwordMin = 4;
        el('userNewPassword').minLength = passwordMin;
        el('userConfirmPassword').minLength = passwordMin;
        el('userNewPassword').autocomplete = el('userConfirmPassword').autocomplete = 'new-password';
        passwordForm.querySelectorAll('.toggle-password').forEach(button => {
            const input = button.closest('.password-entry').querySelector('input');
            input.type = 'password';
            button.setAttribute('aria-pressed','false');
            button.setAttribute('aria-label',input.id === 'userNewPassword' ? 'Mostrar nueva contraseña' : 'Mostrar repetición de contraseña');
            button.textContent = '◉';
        });
        el('userPasswordNotice').textContent = '';
        el('userDetailBack').focus();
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
        const confirmation = el('userConfirmPassword');
        const button = el('saveUserPassword');
        const password = input.value;
        const min = 4;
        if (Array.from(password).length < min || password.length > 64 || new TextEncoder().encode(password).length > 72) {
            el('userPasswordNotice').className = '';
            el('userPasswordNotice').textContent = `Usa entre ${min} y 64 caracteres; máximo 72 bytes.`;
            return;
        }
        if (password !== confirmation.value) {
            el('userPasswordNotice').className = '';
            el('userPasswordNotice').textContent = 'Las contraseñas no coinciden.';
            confirmation.focus();
            return;
        }
        button.disabled = input.disabled = confirmation.disabled = true;
        el('userPasswordNotice').className = '';
        el('userPasswordNotice').textContent = 'Guardando…';
        let auditWarning = false;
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
                if (error || data?.ok !== true) {
                    const status = error?.context?.status || error?.status || '';
                    throw new Error(status ? `HTTP ${status}` : (error?.message || 'Error en servidor'));
                }
                auditWarning = data.audit_warning === true;
            }
            input.value = confirmation.value = '';
            const notice = el('userPasswordNotice');
            notice.className = 'password-success';
            const message = auditWarning ? 'Contraseña actualizada; no se pudo confirmar su registro en bitácora' : 'Contraseña actualizada';
            notice.innerHTML = '<span class="password-success-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="m6.5 12.5 3.7 3.7 7.4-8"/></svg></span><span></span>';
            notice.querySelector('span:last-child').textContent = message;
        } catch (err) {
            el('userPasswordNotice').className = '';
            const detail = err?.message ? ` (${err.message})` : '';
            el('userPasswordNotice').textContent = `No se pudo cambiar la contraseña${detail}.`;
        } finally {
            input.disabled = confirmation.disabled = button.disabled = false;
        }
    };

    function home() {
        el('settingsHome').hidden = false;
        el('usersPane').hidden = true;
        el('userDetailPane').hidden = true;
        el('financesPane').hidden = true;
        if (auditPane) auditPane.hidden = true;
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
        if (auditPane) auditPane.hidden = true;
        el('usersPane').hidden = false;
        if (local) drawLocal();
        else window.loadManagedUsers?.();
        el('addUserButton').hidden = !local && window.dashboardProfile?.role !== 'owner';
        el('settingsBack').focus();
    };
    const auditButton = el('showAuditLog');
    const auditPane = el('auditLogPane');
    if (auditButton) {
        auditButton.hidden = window.dashboardProfile?.role !== 'owner';
        auditButton.onclick = async () => {
            el('settingsHome').hidden = true;
            el('usersPane').hidden = true;
            el('userDetailPane').hidden = true;
            el('financesPane').hidden = true;
            auditPane.hidden = false;
            const output = el('auditLogList');
            output.replaceChildren();
            const status = document.createElement('p');
            status.textContent = 'Cargando bitácora…';
            output.append(status);
            try {
                const {data,error} = await window.gaSupabase.client.from('audit_logs')
                    .select('id,actor_email,action,target_id,details,remote_ip,user_agent,created_at')
                    .order('created_at',{ascending:false}).limit(200);
                if (error) throw error;
                output.replaceChildren();
                if (!data?.length) {
                    status.textContent = 'Aún no hay movimientos registrados.';
                    output.append(status);
                    return;
                }
                for (const entry of data) {
                    const item = document.createElement('article');
                    item.className = 'audit-entry';
                    const title = document.createElement('strong');
                    const labels = {create_user:'Usuario creado',reset_password:'Contraseña cambiada',
                        delete_user:'Usuario eliminado',delete_user_requested:'Eliminación solicitada',delete_user_failed:'Eliminación fallida'};
                    title.textContent = labels[entry.action] || entry.action;
                    const detail = document.createElement('p');
                    const targetName = entry.details?.username || entry.target_id || '—';
                    detail.textContent = `${targetName} · por ${entry.actor_email || 'cuenta eliminada'} · ` +
                        `${new Date(entry.created_at).toLocaleString('es-MX')}`;
                    const meta = document.createElement('small');
                    meta.textContent = `IP: ${entry.remote_ip || 'no disponible'} · ${entry.user_agent || 'dispositivo no identificado'}`;
                    item.append(title,detail,meta);
                    output.append(item);
                }
            } catch {
                output.replaceChildren();
                status.textContent = 'No se pudo leer la bitácora. Verifica que la migración de auditoría esté instalada.';
                output.append(status);
            }
            el('auditLogBack').focus();
        };
        el('auditLogBack').onclick = () => {
            auditPane.hidden = true;
            el('settingsHome').hidden = false;
            auditButton.focus();
        };
    }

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
    function bindPasswordVisibility(form) {
        form.querySelectorAll('.toggle-password').forEach(button => {
            button.onclick = () => {
                const input = button.closest('.password-entry').querySelector('input');
                const visible = input.type === 'password';
                input.type = visible ? 'text' : 'password';
                button.setAttribute('aria-pressed',String(visible));
                const fieldName = input.id === 'userNewPassword' ? 'nueva contraseña' :
                    input.id === 'userConfirmPassword' ? 'repetición de contraseña' : 'contraseña';
                button.setAttribute('aria-label',`${visible ? 'Ocultar' : 'Mostrar'} ${fieldName}`);
                button.textContent = visible ? '◉' : '◎';
            };
        });
    }
    bindPasswordVisibility(addForm);
    bindPasswordVisibility(el('userPasswordForm'));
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
