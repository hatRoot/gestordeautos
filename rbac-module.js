/**
 * rbac-module.js
 * Módulo de Administración: Usuarios, Roles (9 niveles) y Auditoría
 */
(function () {
    const ROLES_CATALOG = [
        { id: 'owner', label: '👑 Superadministrador (Owner)' },
        { id: 'admin', label: '🛡️ Administrador General' },
        { id: 'supervisor', label: '👔 Supervisor' },
        { id: 'ventas', label: '💬 Ejecutivo de Ventas' },
        { id: 'gestor', label: '📋 Gestor de Trámites' },
        { id: 'contador', label: '💰 Contador' },
        { id: 'socio', label: '🤝 Socio Comercial' },
        { id: 'cajero', label: '🚗 Cajero de Autolavado' },
        { id: 'cliente', label: '👤 Cliente' }
    ];

    function initRbacModule() {
        const menuBtn = document.querySelector('[data-menu="rbac"]');
        const rbacView = document.getElementById('rbacView');
        if (!menuBtn || !rbacView) return;

        menuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.querySelectorAll('.mac-sidebar-item').forEach(el => el.classList.remove('active'));
            menuBtn.classList.add('active');

            const hideOthers = () => {
                ['cotizacionesView', 'cotizadorView', 'remisionesView', 'sociosView'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.style.display = 'none';
                });
                rbacView.style.display = 'flex';
            };
            hideOthers();
            setTimeout(hideOthers, 20);

            const titleEl = document.getElementById('viewTitle');
            if (titleEl) titleEl.textContent = 'Administración · Usuarios y Roles';

            loadUsers();
        });

        const btnRefresh = document.getElementById('btnRefreshRbac');
        if (btnRefresh) btnRefresh.addEventListener('click', loadUsers);

        const roleFilter = document.getElementById('rbacRoleFilter');
        if (roleFilter) roleFilter.addEventListener('change', loadUsers);
    }

    async function loadUsers() {
        const tbody = document.getElementById('rbacUsersBody');
        const banner = document.getElementById('rbacSetupBanner');
        if (!tbody) return;

        const client = window.gaSupabase && window.gaSupabase.client;
        if (!client) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#64748b;padding:24px;">Supabase no está conectado en este entorno.</td></tr>';
            return;
        }

        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#64748b;padding:20px;">Cargando usuarios...</td></tr>';

        const filterVal = (document.getElementById('rbacRoleFilter') || {}).value || 'all';
        let query = client
            .from('profiles')
            .select('user_id, email, full_name, role, status, partner_id, partners(code, name)')
            .order('email', { ascending: true });

        if (filterVal !== 'all') {
            query = query.eq('role', filterVal);
        }

        const { data, error } = await query;
        if (error) {
            if (banner) banner.style.display = 'flex';
            tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#b45309;padding:20px;">Ejecuta <code>supabase-rbac-setup.sql</code> en Supabase para habilitar la tabla de usuarios y roles. (${error.message})</td></tr>`;
            return;
        }

        if (banner) banner.style.display = 'none';
        if (!data || !data.length) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#64748b;padding:24px;">No hay usuarios registrados con ese filtro.</td></tr>';
            return;
        }

        tbody.innerHTML = data.map(u => {
            const isOwner = u.role === 'owner';
            const isSuspended = u.status === 'suspended';
            const partnerTxt = u.partners ? `${u.partners.code} · ${u.partners.name}` : 'General (GESTOERY)';
            const roleOptions = ROLES_CATALOG.map(r =>
                `<option value="${r.id}" ${u.role === r.id ? 'selected' : ''}>${r.label}</option>`
            ).join('');

            return `
                <tr>
                    <td><strong>${u.full_name || 'Sin nombre'}</strong></td>
                    <td style="font-size:12px;color:#475569;">${u.email || '—'}</td>
                    <td>
                        <select class="mac-select rbac-role-select" data-uid="${u.user_id}" ${isOwner ? 'disabled title="El propietario no puede ser modificado"' : ''} style="height:28px;font-size:11.5px;">
                            ${roleOptions}
                        </select>
                    </td>
                    <td style="font-size:12px;">${partnerTxt}</td>
                    <td>
                        <button type="button" class="mac-btn rbac-toggle-status" data-uid="${u.user_id}" data-status="${u.status || 'active'}" ${isOwner ? 'disabled' : ''} style="font-size:11px;padding:4px 10px;">
                            ${isSuspended ? '🔴 Suspendido (Activar)' : '🟢 Activo (Suspender)'}
                        </button>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('.rbac-role-select').forEach(sel => {
            sel.addEventListener('change', async (e) => {
                const uid = e.target.dataset.uid;
                const newRole = e.target.value;
                const { error: upErr } = await client.from('profiles').update({ role: newRole, updated_at: new Date().toISOString() }).eq('user_id', uid);
                if (upErr) {
                    alert('No se pudo actualizar el rol: ' + upErr.message);
                    loadUsers();
                } else {
                    logAudit(client, 'update_role', 'profiles', uid, { role: newRole });
                }
            });
        });

        tbody.querySelectorAll('.rbac-toggle-status').forEach(btn => {
            btn.addEventListener('click', async () => {
                const uid = btn.dataset.uid;
                const nextStatus = btn.dataset.status === 'suspended' ? 'active' : 'suspended';
                const { error: stErr } = await client.from('profiles').update({ status: nextStatus, updated_at: new Date().toISOString() }).eq('user_id', uid);
                if (stErr) {
                    alert('No se pudo cambiar el estado: ' + stErr.message);
                } else {
                    logAudit(client, 'toggle_status', 'profiles', uid, { status: nextStatus });
                    loadUsers();
                }
            });
        });
    }

    async function logAudit(client, action, targetTable, targetId, details) {
        try {
            const session = await window.gaSupabase.getSession();
            if (!session || !session.user) return;
            await client.from('audit_logs').insert({
                actor_id: session.user.id,
                actor_email: session.user.email,
                action,
                target_table: targetTable,
                target_id: targetId,
                details
            });
        } catch (e) {
            console.warn('Audit log skipped:', e);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initRbacModule);
    } else {
        initRbacModule();
    }
})();
