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
        cell.colSpan = body === users ? 5 : 8;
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
        leads.replaceChildren();
        if (!matches.length) {
            message(leads,query ? 'Sin coincidencias en el registro.' : 'Todavía no hay prospectos registrados.');
        }
        for (const r of [...queue,...closed]) {
            const phase = r.status === 'concluido' ? (r.redeemed_at ? 'Cliente · Pase canjeado' : 'Cliente') :
                r.status === 'contactado' ? 'Contactado' :
                r.status === 'en_proceso' ? 'En trámite' :
                r.status === 'no_concretado' ? 'No concretado' : 'Prospecto';
            const pro = r.prefolio || r.folio;
            const clientFolio = r.folio !== pro ? r.folio : '—';
            const row = addRow(leads,[pro,clientFolio,stamp(r.created_at),r.client_name,r.client_phone,r.service_interest,phase]);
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
        const active = washProspects.filter(r => r.status !== 'concluido').length;
        const completed = washProspects.filter(r => r.status === 'concluido').length;
        const redeemed = washProspects.filter(r => r.redeemed_at).length;
        const prefix = query ? `${matches.length} coincidencias de ${washProspects.length} · ` : '';
        byId('queueNotice').textContent = prefix + active + ' prospectos · ' + completed + ' clientes · ' + redeemed + (redeemed === 1 ? ' canjeado · ' : ' canjeados · ') + stamp(Date.now()) + ' CDMX';
    }

    prospectSearch.addEventListener('input',renderProspects);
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
                .select('user_id, full_name, email, role, status, partner_id, created_at, updated_at, partners(name,code)')
                .order('email', { ascending: true });
            if (error) throw error;
            window.renderUserList(data || []);
        } catch {
            message(users, 'No se pudieron cargar los perfiles. Revisa los permisos y la conexión.');
        }
    }
    window.loadManagedUsers = loadUsers;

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
            if (profile.role !== 'owner') {
                byId('showUsers').hidden = true;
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
