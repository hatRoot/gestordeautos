(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const api = window.gaSupabase;
    const client = api?.client;
    const form = byId('cfgCreateUserForm');
    const users = byId('cfgUsersBody');
    const leads = byId('autoLavadoBody');

    function message(body, text) {
        body.replaceChildren();
        const cell = body.insertRow().insertCell();
        cell.colSpan = body === users ? 5 : 6;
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
    window.loadAutoLavadoLeads = async function () {
        if (!await window.dashboardReady || loading) return;
        loading = true;
        const notice = byId('queueNotice');
        try {
            const rows = [];
            for (;;) {
                const {data,error} = await client.from('referral_folios')
                    .select('id,prefolio,folio,client_name,client_phone,service_interest,whatsapp_at,paid_at,completed_at,redeemed_at')
                    .not('whatsapp_at','is',null).order('whatsapp_at').order('id')
                    .range(rows.length,rows.length+499);
                if (error) throw error;
                rows.push(...data);
                if (data.length < 500) break;
            }
            const queue = rows.filter(r => r.whatsapp_at && !r.redeemed_at);
            const closed = rows.filter(r => r.whatsapp_at && r.redeemed_at).reverse();
            leads.replaceChildren();
            if (!queue.length && !closed.length) message(leads,'Aún no hay mensajes de WhatsApp vinculados.');
            for (const r of [...queue,...closed]) {
                const ref = r.prefolio && r.prefolio !== r.folio ? r.prefolio + ' → ' + r.folio : r.folio;
                const phase = r.redeemed_at ? 'Canjeado' : r.completed_at && r.paid_at ? 'Ticket emitido' :
                    r.completed_at ? 'Falta liquidar' : r.paid_at ? 'Pagado · en trámite' : 'WhatsApp recibido';
                const row = addRow(leads,[ref,stamp(r.whatsapp_at),r.client_name,r.client_phone,r.service_interest,phase]);
                const log = document.createElement('details');
                const title = document.createElement('summary');
                title.textContent = phase;
                log.append(title);
                for (const [label,value] of [['Pago',r.paid_at],['Conclusión',r.completed_at],['Canje',r.redeemed_at]]) {
                    const line = document.createElement('div');
                    line.textContent = label + ' · ' + stamp(value);
                    log.append(line);
                }
                row.cells[5].replaceChildren(log);
            }
            notice.textContent = queue.length + ' sin canjear · ' + closed.length + (closed.length === 1 ? ' canjeado · ' : ' canjeados · ') + stamp(Date.now()) + ' CDMX';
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
            // Auth admin requiere un servicio privilegiado fuera del navegador.
            form.style.display = 'none';
            const note = document.createElement('p');
            note.textContent = 'El alta de cuentas requiere un administrador de Supabase.';
            form.after(note);
            if (profile.role === 'owner') {
                byId('navConfig').addEventListener('click', loadUsers);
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
