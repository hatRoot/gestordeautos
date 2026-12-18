(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const api = window.gaSupabase;
    const client = api?.client;
    const users = byId('cfgUsersBody');
    const leads = byId('autoLavadoBody');

    function message(body, text) {
        body.replaceChildren();
        const cell = body.insertRow().insertCell();
        cell.colSpan = body === users ? 5 : 9;
        cell.textContent = text;
    }

    function addRow(body, values) {
        const row = body.insertRow();
        for (const value of values) row.insertCell().textContent = value || '—';
        return row;
    }

    const dateTime = new Intl.DateTimeFormat('es-MX',{
        timeZone:'America/Mexico_City',dateStyle:'short',timeStyle:'short'
    });
    const stamp = iso => iso ? dateTime.format(new Date(iso)) : 'Pendiente';
    let loading = false;
    let editingProspect = null;
    const selectedIds = () => Array.from(leads.querySelectorAll('.wash-lead-select:checked:not(:disabled)'), input => input.value);
    function refreshSelectionControls() {
        const ids = selectedIds();
        byId('autoLavadoBulkActions').hidden = !ids.length;
        byId('deleteSelectedWash').textContent = `Eliminar seleccionados (${ids.length})`;
        const boxes = Array.from(leads.querySelectorAll('.wash-lead-select:not(:disabled)'));
        byId('selectAllWash').checked = Boolean(boxes.length) && boxes.every(box => box.checked);
        byId('selectAllWash').indeterminate = boxes.some(box => box.checked) && !byId('selectAllWash').checked;
    }

    async function setProspectStatus(id, status, fields = {}) {
        const {error} = await client.rpc('admin_set_folio_status', {
            p_folio_id: id,
            p_status: status,
            p_status_note: null,
            p_client_name: fields.client_name ?? null,
            p_client_phone: fields.client_phone ?? null,
            p_service: fields.service_interest ?? null,
            p_review_confirmed: null,
            p_commission_paid: null
        });
        if (error) throw error;
    }

    async function updateProspect(r, fields) {
        const {error} = await client.rpc('admin_update_qr_prospect', {
            p_folio_id: r.id,
            p_client_name: fields.client_name,
            p_client_phone: fields.client_phone,
            p_service: fields.service_interest,
            p_status: fields.status
        });
        if (error) throw error;
    }

    byId('selectAllWash').addEventListener('change', event => {
        leads.querySelectorAll('.wash-lead-select:not(:disabled)').forEach(box => { box.checked = event.target.checked; });
        refreshSelectionControls();
    });

    byId('cancelWashLeadEdit').onclick = () => byId('washLeadEditDialog').close();
    byId('washLeadEditForm').addEventListener('submit', async event => {
        event.preventDefault();
        if (!editingProspect) return;
        const form = event.currentTarget;
        const save = byId('saveWashLeadEdit');
        const status = form.elements.status.value;
        save.disabled = true;
        try {
            await updateProspect(editingProspect, {
                client_name: form.elements.client_name.value.trim(),
                client_phone: form.elements.client_phone.value.trim(),
                service_interest: form.elements.service_interest.value.trim(),
                status
            });
            byId('washLeadEditDialog').close();
            await window.loadAutoLavadoLeads();
        } catch {
            alert('No se pudieron guardar los cambios. Revisa el teléfono, el estado y los permisos.');
        } finally {
            save.disabled = false;
        }
    });

    byId('cancelWashBulkStatus').onclick = () => byId('washBulkStatusDialog').close();
    byId('editSelectedWash').onclick = () => {
        if (!selectedIds().length) return;
        byId('washBulkStatusDialog').showModal();
    };
    byId('washBulkStatusForm').addEventListener('submit', async event => {
        event.preventDefault();
        const ids = selectedIds();
        const status = event.currentTarget.elements.status.value;
        if (!ids.length) return;
        try {
            for (const id of ids) await setProspectStatus(id, status);
            byId('washBulkStatusDialog').close();
            await window.loadAutoLavadoLeads();
        } catch {
            alert('No se pudieron actualizar todos los prospectos. Recarga la lista para revisar cuáles cambiaron.');
            await window.loadAutoLavadoLeads();
        }
    });

    byId('deleteSelectedWash').onclick = async () => {
        const ids = selectedIds();
        if (!ids.length || !confirm(`¿Eliminar ${ids.length} prospectos seleccionados? Los registros concluidos, con comisión pagada o canje se conservarán. Esta eliminación no se puede deshacer.`)) return;
        try {
            const {data, error} = await client.rpc('admin_delete_qr_prospects', {p_ids: ids});
            if (error) throw error;
            const deleted = Number(data) || 0;
            await window.loadAutoLavadoLeads();
            if (deleted < ids.length) alert(`Se eliminaron ${deleted}. ${ids.length - deleted} se conservaron porque están concluidos, tienen comisión pagada o fueron canjeados.`);
        } catch {
            alert('No se pudieron eliminar los prospectos. Verifica que esté aplicada la función de eliminación en Supabase.');
        }
    };

    window.loadAutoLavadoLeads = async function () {
        if (!await window.dashboardReady || loading) return;
        loading = true;
        const notice = byId('queueNotice');
        try {
            const rows = [];
            for (;;) {
                const {data,error} = await client.from('referral_folios')
                    .select('id,prefolio,folio,partner_code,qr_request_id,created_at,client_name,client_phone,service_interest,status,commission_paid,concluded_at,redeemed_at')
                    .not('qr_request_id','is',null).order('created_at').order('id')
                    .range(rows.length,rows.length+499);
                if (error) throw error;
                rows.push(...data);
                if (data.length < 500) break;
            }
            const prospects = rows.filter(r => r.partner_code === 'AL1');
            const queue = prospects.filter(r => !r.redeemed_at);
            const closed = prospects.filter(r => r.redeemed_at).reverse();
            leads.replaceChildren();
            if (!queue.length && !closed.length) message(leads,'Todavía no hay prospectos QR para mostrar.');
            for (const r of [...queue,...closed]) {
                const phase = r.status === 'concluido' ? (r.redeemed_at ? 'Cliente · Pase canjeado' : 'Cliente') :
                    r.status === 'contactado' ? 'Contactado' :
                    r.status === 'en_proceso' ? 'En trámite' :
                    r.status === 'no_concretado' ? 'No concretado' : 'Prospecto';
                const pro = r.prefolio || r.folio;
                const clientFolio = r.folio !== pro ? r.folio : '—';
                const row = addRow(leads,[pro,clientFolio,stamp(r.created_at),r.client_name,r.client_phone,r.service_interest,phase]);
                const selectCell = row.insertCell(0);
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.className = 'wash-lead-select';
                checkbox.value = r.id;
                checkbox.setAttribute('aria-label',`Seleccionar prospecto ${r.folio}`);
                checkbox.disabled = r.status === 'concluido' || Boolean(r.redeemed_at);
                checkbox.title = checkbox.disabled ? 'Los clientes o registros canjeados se conservan.' : '';
                checkbox.addEventListener('change', refreshSelectionControls);
                selectCell.append(checkbox);
                const actions = row.insertCell();
                const edit = document.createElement('button');
                edit.type = 'button';
                edit.className = 'act-btn act-blue';
                edit.textContent = 'Editar';
                edit.disabled = r.status === 'concluido' || Boolean(r.redeemed_at);
                edit.title = edit.disabled ? 'Los registros concluidos o canjeados se conservan.' : '';
                edit.onclick = () => {
                    editingProspect = r;
                    const form = byId('washLeadEditForm');
                    form.elements.client_name.value = r.client_name || '';
                    form.elements.client_phone.value = r.client_phone || '';
                    form.elements.service_interest.value = r.service_interest || '';
                    form.elements.status.value = r.status || 'generado';
                    byId('washLeadEditDialog').showModal();
                };
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'act-btn';
                remove.textContent = 'Eliminar';
                remove.style.cssText = 'margin-left:6px;background:#fee2e2;color:#b91c1c';
                remove.disabled = Boolean(r.status === 'concluido' || r.commission_paid || r.concluded_at || r.redeemed_at);
                remove.title = remove.disabled ? 'Los clientes concluidos, con comisión pagada o canje no se pueden borrar.' : '';
                remove.onclick = async () => {
                    if (!confirm(`¿Eliminar el prospecto ${r.folio}? Esta acción no se puede deshacer.`)) return;
                    const {data,error} = await client.rpc('admin_delete_qr_prospects',{p_ids:[r.id]});
                    if (error) return alert('No se pudo eliminar. Revisa los permisos o el estado del prospecto.');
                    if (Number(data) !== 1) return alert('Se conservó porque está concluido, tiene comisión pagada o fue canjeado.');
                    await window.loadAutoLavadoLeads();
                };
                actions.append(edit);
                if (!['concluido','no_concretado'].includes(r.status) && !r.redeemed_at && /^PRO[0-9]{8}$/.test(pro)) {
                    const finish = document.createElement('a');
                    finish.className = 'act-btn act-finish-tramite';
                    finish.href = 'gestoery-finalizar.html?folio=' + encodeURIComponent(pro);
                    finish.textContent = 'Finalizar trámite';
                    finish.title = 'Abrir Spotlight para cerrar y emitir el pase';
                    actions.append(finish);
                }
                actions.append(remove);
            }
            refreshSelectionControls();
            notice.textContent = prospects.filter(r => r.status !== 'concluido').length + ' prospectos · ' + prospects.filter(r => r.status === 'concluido').length + ' clientes · ' + closed.length + (closed.length === 1 ? ' canjeado · ' : ' canjeados · ') + stamp(Date.now()) + ' CDMX';
        } catch {
            notice.textContent = 'No se pudo actualizar la fila de WhatsApp. Revisa la conexión.';
            if (!leads.querySelector('details')) message(leads,'Consulta no disponible.');
        } finally {
            loading = false;
        }
    };
    setInterval(() => {
        if (!document.hidden && byId('autoLavadoView')?.offsetWidth && !leads.querySelector('details[open]')) {
            window.loadAutoLavadoLeads();
        }
    },30000);

    async function changeProfile(user, patch) {
        try {
            const { data, error } = await client.from('profiles')
                .update({ ...patch, updated_at: new Date().toISOString() })
                .eq('user_id', user.user_id).eq('role', user.role).eq('status', user.status)
                .select('user_id').single();
            if (error || !data) throw new Error();
            const audit = await client.from('audit_logs').insert({
                actor_id: window.dashboardProfile.user_id,
                actor_email: window.dashboardProfile.email,
                action: patch.role ? 'update_role' : 'toggle_status',
                target_table: 'profiles', target_id: user.user_id, details: patch
            });
            if (audit.error) alert('Cambio guardado. No se pudo registrar la auditoría.');
        } catch {
            alert('No se pudo confirmar el cambio. Revisa el estado actualizado del perfil.');
        }
        await loadUsers();
    }

    async function loadUsers() {
        if (window.dashboardProfile?.role !== 'owner') return;
        message(users, 'Cargando usuarios…');
        try {
            const { data, error } = await client.from('profiles')
                .select('user_id, full_name, email, role, status, partner_id')
                .order('email', { ascending: true });
            if (error) throw error;
            users.replaceChildren();
            if (!data.length) message(users, 'No hay perfiles disponibles.');
            for (const user of data) {
                const suspended = user.status === 'suspended';
                const row = addRow(users, [user.full_name, user.email, user.role,
                    suspended ? 'Suspendido' : 'Activo', '—']);
                if (user.role === 'owner' || user.user_id === window.dashboardProfile.user_id) continue;
                const select = byId('cfgUserRole').cloneNode(true);
                select.removeAttribute('id');
                select.setAttribute('aria-label', 'Rol de ' + user.email);
                if (user.role === 'partner') select.add(new Option('Socio (partner)', 'partner'));
                select.value = user.role;
                for (const option of select.options) {
                    if (['socio', 'cajero'].includes(option.value) && !user.partner_id) option.disabled = true;
                }
                select.onchange = () => {
                    select.disabled = true;
                    changeProfile(user, { role: select.value });
                };
                row.cells[2].replaceChildren(select);
                const toggle = document.createElement('button');
                toggle.textContent = suspended ? 'Activar' : 'Suspender';
                toggle.className = 'f-pill';
                toggle.onclick = () => {
                    toggle.disabled = true;
                    changeProfile(user, { status: suspended ? 'active' : 'suspended' });
                };
                row.cells[4].replaceChildren(toggle);
            }
        } catch {
            message(users, 'No se pudieron cargar los perfiles. Revisa los permisos y la conexión.');
        }
    }

    function deny(text) {
        const link = document.createElement('a');
        link.href = 'login.html?admin=1';
        link.textContent = 'Volver al inicio de sesión';
        document.body.replaceChildren(text + ' ', link);
        document.documentElement.classList.add('access-ready');
        return false;
    }

    window.dashboardReady = (async () => {
        try {
            if (!client) return deny('Supabase no está disponible.');
            const session = await api.getSession();
            if (!session?.user) {
                location.replace('login.html?admin=1');
                return false;
            }
            const profile = await api.getProfile();
            if (profile?.user_id !== session.user.id || profile.status !== 'active' ||
                !['owner', 'admin'].includes(profile.role)) {
                if (!profile?.error) await client.auth.signOut({ scope: 'local' });
                return deny('No se pudo verificar el acceso administrativo.');
            }
            window.dashboardProfile = profile;
            byId('cfgSessionEmail').textContent = session.user.email;
            byId('cfgSessionRole').textContent = profile.role;
            byId('settingsLogin').hidden = true;
            byId('btnCfgLogout').hidden = false;
            if (profile.role === 'owner') {
                byId('showUsers').addEventListener('click', loadUsers);
                byId('btnCfgRefreshUsers').onclick = loadUsers;
            } else {
                byId('btnCfgRefreshUsers').hidden = true;
                message(users, 'Solo el propietario puede gestionar usuarios.');
            }
            byId('btnCfgLogout').onclick = async () => {
                await api.logout();
                location.replace('login.html?admin=1');
            };
            byId('btnRefreshAutoLavado').onclick = window.loadAutoLavadoLeads;
            const refreshVisibleLeads = () => {
                if (!document.hidden && byId('autoLavadoView').getClientRects().length) window.loadAutoLavadoLeads();
            };
            window.addEventListener('pageshow', event => { if (event.persisted) refreshVisibleLeads(); });
            document.addEventListener('visibilitychange', refreshVisibleLeads);
            client.auth.onAuthStateChange?.((event, current) => {
                if (event === 'SIGNED_OUT' || (current && current.user.id !== profile.user_id)) {
                    location.replace('login.html?admin=1');
                }
            });
            document.documentElement.classList.add('access-ready');
            return true;
        } catch {
            return deny('Error al verificar la sesión. Revisa la conexión.');
        }
    })();
})();
