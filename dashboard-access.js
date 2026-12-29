(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const api = window.gaSupabase;
    const client = api?.client;
    const users = byId('usersList');
    const leads = byId('autoLavadoBody');
    const prospectSearch = document.querySelector('.search-box input');

    function message(body, text) {
        body.replaceChildren();
        if (body === users) {
            const note = document.createElement('div');
            note.className = 'users-empty';
            note.textContent = text;
            body.append(note);
            return;
        }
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
    let washProspects = [];
    const selectedWashLeadIds = new Set();
    const isStandard = () => window.dashboardProfile?.role === 'standard';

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

    const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es-MX').trim();
    const phoneDigits = value => String(value || '').replace(/\D/g,'');

    function renderProspects() {
        const raw = prospectSearch.value.trim();
        const query = normalize(raw);
        const phoneQuery = /^[+\d\s().-]+$/.test(raw) ? phoneDigits(raw) : '';
        const phoneQueries = [phoneQuery];
        if (phoneQuery.startsWith('52') && phoneQuery.length > 10) phoneQueries.push(phoneQuery.slice(2));
        if (phoneQuery.length === 10) phoneQueries.push('52' + phoneQuery);
        const matches = washProspects.filter(r => {
            if (!query) return true;
            const values = [r.prefolio,r.folio,r.client_name,r.client_phone];
            return values.some(value => normalize(value).includes(query)) ||
                phoneQueries.some(value => value.length >= 3 && phoneDigits(r.client_phone).includes(value));
        });
        const queue = matches.filter(r => !r.redeemed_at);
        const closed = matches.filter(r => r.redeemed_at).reverse();
        const visible = [...queue,...closed];
        leads.replaceChildren();
        if (!matches.length) {
            message(leads,query ? 'Sin coincidencias en el registro.' : 'Todavía no hay prospectos registrados.');
        }
        for (const r of visible) {
            const phase = r.status === 'concluido' ? (r.redeemed_at ? 'Finalizado · Pase canjeado' : 'Finalizado') :
                r.status === 'contactado' ? 'Concretado' :
                r.status === 'en_proceso' ? 'Cliente · En trámite' :
                r.status === 'no_concretado' ? 'No concluido' : 'Cotización';
            const pro = r.prefolio || r.folio;
            const isClient = r.folio !== pro;
            const row = addRow(leads,[isClient ? '—' : pro,isClient ? r.folio : '—',stamp(r.created_at),r.client_name,r.client_phone,r.service_interest,phase]);
            const actions = row.insertCell();
            actions.className = 'wash-row-actions';
            const edit = document.createElement('button');
            edit.type = 'button';
            edit.className = 'wash-icon-button wash-edit-button';
            edit.innerHTML = '<i class="fas fa-pen" aria-hidden="true"></i>';
            edit.setAttribute('aria-label',`Editar folio ${pro}`);
            edit.disabled = r.status === 'concluido' || Boolean(r.redeemed_at);
            edit.title = edit.disabled ? 'Los registros concluidos o canjeados se conservan.' : 'Editar';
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
            remove.className = 'wash-icon-button wash-delete-button';
            remove.innerHTML = '<i class="fas fa-trash-alt" aria-hidden="true"></i>';
            remove.setAttribute('aria-label',`Eliminar folio ${pro}`);
            remove.disabled = Boolean(r.status === 'concluido' || r.commission_paid || r.concluded_at || r.redeemed_at);
            remove.title = remove.disabled ? 'Los clientes concluidos, con comisión pagada o canje no se pueden borrar.' : 'Eliminar';
            remove.onclick = async () => {
                if (!confirm(`¿Eliminar el prospecto ${r.folio}? Esta acción no se puede deshacer.`)) return;
                const {data,error} = await client.rpc('admin_delete_qr_prospects',{p_ids:[r.id]});
                if (error) return alert('No se pudo eliminar. Revisa los permisos o el estado del prospecto.');
                if (Number(data) !== 1) return alert('Se conservó porque está concluido, tiene comisión pagada o fue canjeado.');
                await window.loadAutoLavadoLeads();
            };
            const selectionCell = row.insertCell();
            selectionCell.className = 'wash-row-select';
            const select = document.createElement('input');
            select.type = 'checkbox';
            select.className = 'wash-row-checkbox';
            select.dataset.folioId = r.id;
            select.checked = selectedWashLeadIds.has(r.id);
            select.disabled = isStandard() ? r.status === 'concluido' || Boolean(r.redeemed_at) : remove.disabled;
            select.title = select.disabled ? 'Este registro ya está finalizado.' : `Seleccionar folio ${pro}`;
            select.setAttribute('aria-label',`Seleccionar folio ${pro}`);
            select.addEventListener('change', () => {
                if (select.checked) selectedWashLeadIds.add(r.id);
                else selectedWashLeadIds.delete(r.id);
                syncWashSelection(visible);
            });
            if (!isStandard()) actions.append(edit);
            if (!isStandard()) actions.append(remove);
            selectionCell.append(select);
        }
        syncWashSelection(visible);
        const clients = washProspects.filter(r => r.folio !== (r.prefolio || r.folio)).length;
        const prospects = washProspects.length - clients;
        const redeemed = washProspects.filter(r => r.redeemed_at).length;
        const prefix = query ? `${matches.length} coincidencias de ${washProspects.length} · ` : '';
        byId('queueNotice').textContent = prefix + prospects + ' prospectos · ' + clients + ' clientes · ' + redeemed + (redeemed === 1 ? ' canjeado · ' : ' canjeados · ') + stamp(Date.now()) + ' CDMX';
    }

    function syncWashSelection(visible) {
        const eligibleVisible = visible.filter(r => !r.redeemed_at && r.status !== 'concluido' && !r.commission_paid && !r.concluded_at);
        const selectedVisible = eligibleVisible.filter(r => selectedWashLeadIds.has(r.id)).length;
        const selectAll = byId('selectAllWashLeads');
        selectAll.checked = eligibleVisible.length > 0 && selectedVisible === eligibleVisible.length;
        selectAll.indeterminate = selectedVisible > 0 && selectedVisible < eligibleVisible.length;
        selectAll.disabled = eligibleVisible.length === 0;
        const bulkDelete = byId('deleteSelectedWashLeads');
        bulkDelete.disabled = selectedWashLeadIds.size === 0;
        bulkDelete.querySelector('span').textContent = isStandard()
            ? (selectedWashLeadIds.size ? `Finalizar seleccionado (${selectedWashLeadIds.size})` : 'Finalizar seleccionado')
            : (selectedWashLeadIds.size ? `Eliminar seleccionados (${selectedWashLeadIds.size})` : 'Eliminar seleccionados');
        const selectedFinalizable = washProspects.filter(r => selectedWashLeadIds.has(r.id) &&
            !['concluido','no_concretado'].includes(r.status) && !r.redeemed_at);
        const finish = byId('finishSelectedWashLead');
        finish.disabled = selectedWashLeadIds.size !== 1 || selectedFinalizable.length !== 1;
        finish.title = finish.disabled
            ? (washProspects.length ? 'Selecciona un solo folio disponible para finalizar' : 'No hay folios para finalizar')
            : 'Finalizar el folio seleccionado';
    }

    byId('finishSelectedWashLead').addEventListener('click', () => {
        if (byId('finishSelectedWashLead').disabled || selectedWashLeadIds.size !== 1) return;
        const selected = washProspects.find(r => selectedWashLeadIds.has(r.id) &&
            !['concluido','no_concretado'].includes(r.status) && !r.redeemed_at);
        if (!selected) return;
        location.assign('gestoery-finalizar.html?folio=' + encodeURIComponent(selected.prefolio || selected.folio));
    });

    byId('selectAllWashLeads').addEventListener('change', () => {
        const visibleRows = [...leads.querySelectorAll('tr')];
        for (const row of visibleRows) {
            const checkbox = row.querySelector('.wash-row-checkbox');
            if (!checkbox || checkbox.disabled) continue;
            checkbox.checked = byId('selectAllWashLeads').checked;
            if (checkbox.checked) selectedWashLeadIds.add(checkbox.dataset.folioId);
            else selectedWashLeadIds.delete(checkbox.dataset.folioId);
        }
        const visible = [...leads.querySelectorAll('.wash-row-checkbox:not(:disabled)')].map(checkbox =>
            washProspects.find(r => r.id === checkbox.dataset.folioId)).filter(Boolean);
        syncWashSelection(visible);
    });

    byId('deleteSelectedWashLeads').addEventListener('click', async event => {
        if (isStandard()) {
            const selected = washProspects.filter(r => selectedWashLeadIds.has(r.id) &&
                !['concluido','no_concretado'].includes(r.status) && !r.redeemed_at);
            if (selected.length !== 1) return alert('Selecciona un solo prefólio disponible para finalizar.');
            location.assign('gestoery-finalizar.html?folio=' + encodeURIComponent(selected[0].prefolio || selected[0].folio));
            return;
        }
        const selected = washProspects.filter(r => selectedWashLeadIds.has(r.id) && r.status !== 'concluido' &&
            !r.commission_paid && !r.concluded_at && !r.redeemed_at);
        if (!selected.length) return;
        if (!confirm(`¿Eliminar ${selected.length} prospecto${selected.length === 1 ? '' : 's'} seleccionado${selected.length === 1 ? '' : 's'}? Esta acción no se puede deshacer.`)) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
            const {data,error} = await client.rpc('admin_delete_qr_prospects',{p_ids:selected.map(r => r.id)});
            if (error) throw error;
            if (Number(data) !== selected.length) alert(`Se eliminaron ${Number(data) || 0} de ${selected.length}. Los registros protegidos se conservaron.`);
            selectedWashLeadIds.clear();
            await window.loadAutoLavadoLeads();
        } catch {
            alert('No se pudieron eliminar los folios seleccionados. Revisa los permisos o el estado de los prospectos.');
            button.disabled = false;
        }
    });

    prospectSearch.addEventListener('input',() => { selectedWashLeadIds.clear(); renderProspects(); });
    window.loadAutoLavadoLeads = async function () {
        if (!await window.dashboardReady || loading) return;
        loading = true;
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
            washProspects = rows.filter(r => r.partner_code === 'AL1');
            for (const id of selectedWashLeadIds) {
                if (!washProspects.some(r => r.id === id)) selectedWashLeadIds.delete(id);
            }
            renderProspects();
        } catch {
            byId('queueNotice').textContent = 'No se pudo actualizar el registro. Revisa la conexión.';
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

    async function loadUsers() {
        if (window.dashboardProfile?.role !== 'owner') return;
        message(users, 'Cargando usuarios…');
        try {
            const { data, error } = await client.from('profiles')
                .select('user_id, full_name, role, partner_id, partners(name,code)')
                .order('full_name', { ascending: true });
            if (error) throw error;
            window.renderUserList(data || []);
        } catch {
            message(users, 'No se pudieron cargar los perfiles. Revisa los permisos y la conexión.');
        }
    }
    window.loadManagedUsers = loadUsers;

    function deny(text) {
        document.body.replaceChildren(text);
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
            const allowedDashboardRoles = new Set(['owner', 'admin', 'standard']);
            if (profile?.user_id !== session.user.id || profile.status !== 'active' ||
                !allowedDashboardRoles.has(profile.role)) {
                if (!profile?.error) await client.auth.signOut({ scope: 'local' });
                return deny('No se pudo verificar el acceso administrativo.');
            }
            window.dashboardProfile = profile;
            const auditButton = byId('showAuditLog');
            if (auditButton) auditButton.hidden = profile.role !== 'owner';
            if (profile.role === 'standard') {
                const action = byId('deleteSelectedWashLeads');
                action.hidden = true;
            }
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
