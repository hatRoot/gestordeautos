/**
 * partners-module.js
 * Módulo de Socios QR, Comisiones ($500), Escáner en Caja, Canje Folio+PIN y Cupones Apple Wallet.
 * Soporta perfil 'admin' (acceso total) y perfil 'partner' (solo lectura de sus folios + escáner/canje).
 */
(function (global) {
    'use strict';

    const P = global.gaPartners;
    if (!P) return;

    const state = {
        role: 'admin',          // 'admin' | 'partner'
        legacyMode: false,
        profile: null,
        partners: [],
        folios: [],
        secretsByFolioId: {},   // Solo admin
        selectedPartnerId: 'all',
        currentFilter: 'todos',
        searchQuery: '',
        isDemo: false,
        scannerInstance: null,
        scannerRunning: false,
        nativeScanTimer: null,
        activePreviewPass: null
    };

    const $ = (id) => document.getElementById(id);

    function getClient() {
        return (global.gaSupabase && global.gaSupabase.client) ? global.gaSupabase.client : null;
    }

    /**
     * Verifica rol real en Supabase al arrancar el dashboard y restringe vista de Socio.
     */
    async function enforceRoleAccess() {
        let profile = null;
        if (global.gaSupabase) {
            profile = await global.gaSupabase.getProfile();
        }
        const localSession = JSON.parse(localStorage.getItem('ga_active_session') || sessionStorage.getItem('ga_active_session') || 'null');

        // Si existe sesión en Supabase pero sin perfil autorizado en tabla profiles
        if (profile && profile.role === 'unauthorized') {
            alert('Tu usuario no tiene un perfil autorizado en Supabase (tabla profiles). Contacta al administrador.');
            if (global.gaSupabase) await global.gaSupabase.logout();
            global.location.href = 'login.html';
            return { role: 'unauthorized' };
        }

        if (profile) {
            state.profile = profile;
            state.role = profile.role || 'admin';
            state.legacyMode = Boolean(profile.legacyMode);
        } else if (localSession && localSession.role) {
            state.role = localSession.role;
            state.legacyMode = true;
        } else {
            state.role = 'admin';
            state.legacyMode = true;
        }

        applyRoleRestrictionsToDom();
        await loadAllData();
        return { role: state.role, profile: state.profile };
    }

    function applyRoleRestrictionsToDom() {
        const userNameEl = $('currentUserName');
        const userRoleEl = document.querySelector('.mac-user-role');
        const sociosItem = document.querySelector('.mac-sidebar-item[data-menu="socios"]');

        if (state.role === 'partner') {
            const partnerTitle = state.profile?.partner?.name || state.profile?.full_name || 'Autolavado Aliado';
            if (userNameEl) userNameEl.textContent = partnerTitle;
            if (userRoleEl) {
                userRoleEl.innerHTML = '<i class="fas fa-circle" style="color: #16a34a; font-size: 8px;"></i> Socio · Solo Caja/Folios';
            }

            // Ocultar y deshabilitar herramientas internas de administración
            ['liberaciones', 'cotizador', 'remisiones'].forEach(menu => {
                const el = document.querySelector(`.mac-sidebar-item[data-menu="${menu}"]`);
                if (el) el.remove();
            });
            ['btnOpenTrash', 'btnNewItem', 'liberacionesView', 'cotizadorView', 'remisionesView', 'sociosAdminTools'].forEach(id => {
                const el = $(id);
                if (el) el.style.display = 'none';
            });

            if (sociosItem) sociosItem.click();
        } else {
            if (userRoleEl && !state.legacyMode) {
                userRoleEl.innerHTML = '<i class="fas fa-circle" style="color: #10b981; font-size: 8px;"></i> Administrador';
            }
            const adminTools = $('sociosAdminTools');
            if (adminTools) adminTools.style.display = 'flex';
        }
    }

    async function loadAllData() {
        const client = getClient();
        let loadedFromSupabase = false;

        if (client && !state.legacyMode) {
            try {
                const { data: partnersData, error: pErr } = await client
                    .from('partners')
                    .select('*')
                    .order('created_at', { ascending: true });

                if (!pErr && Array.isArray(partnersData)) {
                    state.partners = partnersData;
                    loadedFromSupabase = true;
                } else if (pErr && !P.isMissingBackendError(pErr)) {
                    console.warn('Error cargando socios:', pErr.message);
                }

                const { data: foliosData, error: fErr } = await client
                    .from('referral_folios')
                    .select('*')
                    .order('created_at', { ascending: false });

                if (!fErr && Array.isArray(foliosData)) {
                    state.folios = foliosData;
                    loadedFromSupabase = true;
                }

                if (state.role === 'admin' && loadedFromSupabase) {
                    const { data: secretsData, error: sErr } = await client
                        .from('referral_pass_secrets')
                        .select('*');
                    if (!sErr && Array.isArray(secretsData)) {
                        const map = {};
                        secretsData.forEach(s => { map[s.folio_id] = s; });
                        state.secretsByFolioId = map;
                    }
                }
            } catch (err) {
                console.warn('Fallo consultando Supabase Socios:', err);
            }
        }

        if (!loadedFromSupabase) {
            state.isDemo = true;
            state.partners = P.getDemoPartners();
            state.folios = P.getDemoFolios();
            const demoSecrets = {};
            state.folios.forEach(f => {
                if (f.redeem_token) {
                    demoSecrets[f.id] = { folio_id: f.id, redeem_token: f.redeem_token, redeem_pin: f.redeem_pin };
                }
            });
            state.secretsByFolioId = demoSecrets;
        } else {
            state.isDemo = false;
        }

        const banner = $('sociosSetupBanner');
        if (banner) banner.style.display = state.isDemo ? 'flex' : 'none';

        populatePartnerSelects();
        updateStats();
        renderTable();
    }

    // Solo consultar la fila más reciente mientras el módulo está visible.
    let checkingQueue = false;
    async function checkProspectQueue() {
        const client = getClient();
        if (!client || checkingQueue || document.hidden || !$('sociosView')?.getClientRects().length ||
            state.legacyMode || state.isDemo || !state.profile) return;
        checkingQueue = true;
        try {
            const { data, error } = await client.from('referral_folios')
                .select('id').order('created_at', { ascending: false }).limit(1);
            if (!error && data?.[0] && data[0].id !== state.folios[0]?.id) {
                const result = await client.from('referral_folios')
                    .select('*').order('created_at', { ascending: false });
                if (result.error || !Array.isArray(result.data)) return;
                state.folios = result.data;
                updateStats();
                renderTable();
            }
        } catch {
            // Conservar la fila actual hasta que se restablezca la conexión.
        } finally {
            checkingQueue = false;
        }
    }

    function populatePartnerSelects() {
        const filterSel = $('sociosPartnerFilter');
        const bannerSel = $('bannerQrPartnerSelect');
        const manualSel = $('manualFolioPartnerSelect');

        if (filterSel) {
            const current = state.selectedPartnerId;
            filterSel.innerHTML = '<option value="all">Todas las sucursales</option>' +
                state.partners.map(pt => `<option value="${P.escapeHtml(pt.id)}">${P.escapeHtml(pt.name)} (${P.escapeHtml(pt.code)})</option>`).join('');
            filterSel.value = current;
        }
        [bannerSel, manualSel].forEach(sel => {
            if (!sel) return;
            sel.innerHTML = state.partners.map(pt =>
                `<option value="${P.escapeHtml(pt.code)}">${P.escapeHtml(pt.name)} (${P.escapeHtml(pt.code)})</option>`
            ).join('');
        });
    }

    function getScopedFolios() {
        let list = state.folios.slice();
        if (state.role === 'partner' && state.profile?.partner_id) {
            list = list.filter(f => f.partner_id === state.profile.partner_id);
        } else if (state.selectedPartnerId !== 'all') {
            list = list.filter(f => f.partner_id === state.selectedPartnerId);
        }
        return list;
    }

    function updateStats() {
        const scoped = getScopedFolios();
        const total = scoped.length;
        const enProceso = scoped.filter(f => ['generado', 'contactado', 'en_proceso'].includes(f.status)).length;
        const concluidosList = scoped.filter(f => f.status === 'concluido');
        const concluidos = concluidosList.length;
        const canjeados = scoped.filter(f => Boolean(f.redeemed_at)).length;

        const comisionTotal = concluidosList.reduce((acc, f) => acc + (Number(f.commission_mxn) || 500), 0);
        const comisionPagada = concluidosList.filter(f => f.commission_paid).reduce((acc, f) => acc + (Number(f.commission_mxn) || 500), 0);
        const comisionPendiente = comisionTotal - comisionPagada;

        if ($('kpiTotalFolios')) $('kpiTotalFolios').textContent = total;
        if ($('kpiEnProceso')) $('kpiEnProceso').textContent = enProceso;
        if ($('kpiConcluidos')) $('kpiConcluidos').textContent = concluidos;
        if ($('kpiLavadosCanjeados')) $('kpiLavadosCanjeados').textContent = canjeados;
        if ($('kpiComisionGanada')) $('kpiComisionGanada').textContent = `$${comisionTotal.toLocaleString('es-MX')}`;
        if ($('kpiComisionSub')) {
            $('kpiComisionSub').textContent = `Por cobrar: $${comisionPendiente.toLocaleString('es-MX')} · Pagado: $${comisionPagada.toLocaleString('es-MX')}`;
        }
        if ($('badgeSociosCount')) $('badgeSociosCount').textContent = total;

        const sociosView = $('sociosView');
        const totalCountEl = $('totalCount');
        if (sociosView && sociosView.style.display !== 'none' && totalCountEl) {
            totalCountEl.textContent = `${total} folios (${concluidos} concluidos · ${canjeados} lavados canjeados)`;
        }
    }

    function renderTable() {
        const tbody = $('sociosTableBody');
        if (!tbody) return;

        let filtered = getScopedFolios().filter(f => {
            if (state.currentFilter === 'canjeado') {
                if (!f.redeemed_at) return false;
            } else if (state.currentFilter !== 'todos') {
                if (f.status !== state.currentFilter) return false;
            }

            if (state.searchQuery) {
                const q = state.searchQuery.toLowerCase();
                return (
                    (f.folio || '').toLowerCase().includes(q) ||
                    (f.client_name || '').toLowerCase().includes(q) ||
                    (f.service_interest || '').toLowerCase().includes(q) ||
                    (f.status_note || '').toLowerCase().includes(q)
                );
            }
            return true;
        });

        if (filtered.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="8" style="text-align: center; color: #64748b; padding: 22px; font-size: 12px;">
                        <i class="fas fa-qrcode" style="margin-right: 6px; opacity: 0.7;"></i>
                        Aún no hay folios registrados con este filtro. Escanea el QR de la lona para probar o genera un folio.
                    </td>
                </tr>
            `;
            return;
        }

        tbody.innerHTML = filtered.map(item => {
            const meta = P.STATUS_META[item.status] || P.STATUS_META.generado;
            const isConcluido = item.status === 'concluido';
            const isRedeemed = Boolean(item.redeemed_at);
            const hasPass = Boolean(state.secretsByFolioId[item.id]);

            const washBadge = isRedeemed
                ? `<span class="socio-wash-badge used"><i class="fas fa-check-double"></i> Canjeado (${P.formatDateMx(item.redeemed_at, true)})</span>`
                : isConcluido
                    ? `<span class="socio-wash-badge ready"><i class="fas fa-gift"></i> Disponible p/ canje</span>`
                    : `<span class="socio-wash-badge pending">Pendiente de concluir</span>`;

            const commissionHtml = isConcluido
                ? `<strong style="color: #15803d;">$${Number(item.commission_mxn || 500).toLocaleString('es-MX')}</strong>
                   <div style="font-size: 10px; color: ${item.commission_paid ? '#047857' : '#d97706'}; font-weight: 700;">
                       ${item.commission_paid ? '✓ Liquidada' : 'Por cobrar'}
                   </div>`
                : `<span style="color: #94a3b8;">$0</span>`;

            let actionsHtml = '';
            if (state.role === 'admin') {
                actionsHtml = `
                    <button class="table-icon-btn" title="Editar estado / cliente" onclick="window.gaSociosModule.openEditFolio('${P.escapeHtml(item.id)}')" style="color: #2563eb;">
                        <i class="fas fa-edit"></i>
                    </button>
                    ${isConcluido && hasPass ? `
                        <button class="table-icon-btn" title="Ver Cupón Verde Apple + QR" onclick="window.gaSociosModule.openPassPreview('${P.escapeHtml(item.id)}')" style="color: #16a34a;">
                            <i class="fas fa-ticket-alt"></i>
                        </button>
                        <button class="table-icon-btn" title="Enviar enlace de ticket por WhatsApp" onclick="window.gaSociosModule.sendPassByWhatsApp('${P.escapeHtml(item.id)}')" style="color: #15803d;">
                            <i class="fab fa-whatsapp"></i>
                        </button>
                    ` : ''}
                `;
            } else {
                // Socio/Cajero: nunca ve PIN ni token; solo puede abrir canje manual si está disponible
                actionsHtml = (isConcluido && !isRedeemed)
                    ? `<button class="mac-btn" style="font-size: 10.5px; padding: 3px 8px;" onclick="window.gaSociosModule.openManualRedeemForFolio('${P.escapeHtml(item.folio)}')">
                           <i class="fas fa-key"></i> Canjear PIN
                       </button>`
                    : `<span style="color: #94a3b8; font-size: 11px;">${isRedeemed ? 'Cerrado' : 'Solo lectura'}</span>`;
            }

            const progressColor = isConcluido ? '#22c55e' : meta.color;

            return `
                <tr class="${isConcluido ? 'socio-row-concluded' : ''}">
                    <td><strong style="color: #1e3a8a; font-family: ui-monospace, monospace;">${P.escapeHtml(item.folio)}</strong></td>
                    <td style="font-size: 11px; color: #475569;">${P.formatDateMx(item.created_at, true)}</td>
                    <td>
                        <strong>${P.escapeHtml(item.client_name || 'Prospecto QR')}</strong>
                        ${state.role === 'admin' && item.client_phone ? `<div style="font-size: 10.5px; color: #64748b;">${P.escapeHtml(item.client_phone)}</div>` : ''}
                    </td>
                    <td style="font-size: 11.5px;">${P.escapeHtml(item.service_interest)}</td>
                    <td>
                        <span class="socio-status-pill" style="background: ${meta.bg}; color: ${meta.color}; border-color: ${meta.border};">
                            ${P.escapeHtml(meta.label)}
                        </span>
                        <div class="socio-progress-track">
                            <div class="socio-progress-fill" style="width: ${meta.progress}%; background: ${progressColor};"></div>
                        </div>
                        ${item.status_note ? `<div style="font-size: 10.5px; color: #64748b; margin-top: 2px;">${P.escapeHtml(item.status_note)}</div>` : ''}
                    </td>
                    <td>${commissionHtml}</td>
                    <td>${washBadge}</td>
                    <td style="white-space: nowrap; text-align: center;">${actionsHtml}</td>
                </tr>
            `;
        }).join('');
    }

    // =========================================================================
    // ACCIONES DE ADMINISTRADOR (ESTADO, CUPÓN APPLE, EXTRAVÍO, SOCIOS QR)
    // =========================================================================
    function openEditFolio(folioId) {
        if (state.role !== 'admin') return;
        const item = state.folios.find(f => f.id === folioId);
        if (!item) return;

        $('editFolioId').value = item.id;
        $('editFolioTitle').textContent = `Folio ${item.folio}`;
        $('editFolioClientName').value = item.client_name || '';
        $('editFolioClientPhone').value = item.client_phone || '';
        $('editFolioService').value = item.service_interest || 'Trámite Vehicular';
        $('editFolioStatus').value = item.status || 'generado';
        $('editFolioNote').value = item.status_note || '';
        $('editFolioCommissionPaid').checked = Boolean(item.commission_paid);
        $('editFolioReviewConfirmed').checked = Boolean(item.review_confirmed);

        $('folioAdminModal').style.display = 'flex';
    }

    async function saveAdminFolioEdit(e) {
        e.preventDefault();
        if (state.role !== 'admin') return;

        const folioId = $('editFolioId').value;
        const payload = {
            status: $('editFolioStatus').value,
            status_note: $('editFolioNote').value.trim(),
            client_name: $('editFolioClientName').value.trim() || 'Prospecto QR',
            client_phone: $('editFolioClientPhone').value.trim(),
            service_interest: $('editFolioService').value.trim() || 'Trámite Vehicular',
            commission_paid: $('editFolioCommissionPaid').checked,
            review_confirmed: $('editFolioReviewConfirmed').checked
        };

        const btn = $('btnSaveFolioAdmin');
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Guardando...';

        try {
            const client = getClient();
            if (client && !state.isDemo && !state.legacyMode) {
                const { data, error } = await client.rpc('admin_set_folio_status', {
                    p_folio_id: folioId,
                    p_status: payload.status,
                    p_status_note: payload.status_note,
                    p_client_name: payload.client_name,
                    p_client_phone: payload.client_phone,
                    p_service: payload.service_interest,
                    p_review_confirmed: payload.review_confirmed,
                    p_commission_paid: payload.commission_paid
                });
                if (error) throw new Error(error.message);
                if (data && data.redeem_token) {
                    state.secretsByFolioId[folioId] = {
                        folio_id: folioId,
                        redeem_token: data.redeem_token,
                        redeem_pin: data.redeem_pin
                    };
                }
            } else {
                const folios = P.getDemoFolios();
                const idx = folios.findIndex(f => f.id === folioId);
                if (idx !== -1) {
                    const prev = folios[idx];
                    const partner = state.partners.find(pt => pt.id === prev.partner_id) || state.partners[0];
                    const next = { ...prev, ...payload };
                    if (payload.status === 'concluido') {
                        next.concluded_at = next.concluded_at || new Date().toISOString();
                        const days = Number(partner?.validity_days || 30);
                        next.expires_at = next.expires_at || new Date(Date.now() + days * 86400000).toISOString();
                        next.redeem_token = next.redeem_token || P.randomToken(20);
                        next.redeem_pin = next.redeem_pin || P.randomPin();
                    }
                    folios[idx] = next;
                    P.saveDemoFolios(folios);
                }
            }

            $('folioAdminModal').style.display = 'none';
            await loadAllData();
        } catch (err) {
            alert(err.message || 'No se pudo actualizar el folio.');
        } finally {
            btn.disabled = false;
            btn.innerHTML = 'Guardar Cambios';
        }
    }

    function openPassPreview(folioId) {
        if (state.role !== 'admin') return;
        const item = state.folios.find(f => f.id === folioId);
        const secret = state.secretsByFolioId[folioId];
        if (!item || !secret) {
            alert('Primero marca este folio como "Concluido" para generar su Cupón Verde Apple y QR.');
            return;
        }
        const partner = state.partners.find(pt => pt.id === item.partner_id) || {};
        const passData = {
            ...item,
            partner_name: partner.name || item.partner_name || 'Autolavado Aliado',
            redeem_token: secret.redeem_token,
            redeem_pin: secret.redeem_pin
        };
        state.activePreviewPass = passData;

        $('previewPassPartner').textContent = passData.partner_name;
        $('previewPassClient').textContent = passData.client_name || 'Cliente';
        $('previewPassFolio').textContent = passData.folio;
        $('previewPassPin').textContent = passData.redeem_pin;
        $('previewPassConcluded').textContent = P.formatDateMx(passData.concluded_at, false);
        $('previewPassExpires').textContent = P.formatDateMx(passData.expires_at, false);
        $('previewTicketUrlInput').value = P.buildTicketUrl(passData.redeem_token);

        const qrEl = $('previewPassQrContainer');
        qrEl.innerHTML = '';
        if (typeof QRCode !== 'undefined') {
            new QRCode(qrEl, {
                text: P.buildCanjeUrl(passData.redeem_token),
                width: 170,
                height: 170,
                colorDark: '#0f172a',
                colorLight: '#ffffff',
                correctLevel: QRCode.CorrectLevel.M
            });
        }

        $('applePassPreviewModal').style.display = 'flex';
    }

    async function regenerateLostPass() {
        if (state.role !== 'admin' || !state.activePreviewPass) return;
        const item = state.activePreviewPass;
        if (item.redeemed_at) {
            alert('Este lavado ya fue canjeado en caja y no puede regenerarse.');
            return;
        }
        if (!confirm(`¿Regenerar un nuevo QR y PIN para el folio ${item.folio}?\nEl QR y PIN anteriores dejarán de funcionar inmediatamente.`)) {
            return;
        }

        const client = getClient();
        if (client && !state.isDemo && !state.legacyMode) {
            const { data, error } = await client.rpc('admin_regenerate_pass', { p_folio_id: item.id });
            if (error) {
                alert(error.message);
                return;
            }
            if (data) {
                state.secretsByFolioId[item.id] = {
                    folio_id: item.id,
                    redeem_token: data.redeem_token,
                    redeem_pin: data.redeem_pin
                };
            }
        } else {
            const folios = P.getDemoFolios();
            const idx = folios.findIndex(f => f.id === item.id);
            if (idx !== -1) {
                folios[idx].redeem_token = P.randomToken(20);
                folios[idx].redeem_pin = P.randomPin();
                P.saveDemoFolios(folios);
            }
        }

        await loadAllData();
        openPassPreview(item.id);
    }

    function sendPassByWhatsApp(folioId) {
        const item = state.folios.find(f => f.id === folioId);
        const secret = state.secretsByFolioId[folioId];
        if (!item || !secret) return;

        const ticketUrl = P.buildTicketUrl(secret.redeem_token);
        const rawPhone = String(item.client_phone || '').replace(/\D/g, '');
        const waTarget = rawPhone.length === 10 ? `52${rawPhone}` : rawPhone;
        const msg = `¡Hola ${item.client_name || ''}! Tu trámite con *Gestor de Autos* (Folio *${item.folio}*) quedó *CONCLUIDO*.\n\nActiva tu *Cupón Verde de Lavado Básico Gratis* (y consulta tu QR + PIN de respaldo) entrando aquí:\n${ticketUrl}`;
        const url = waTarget
            ? `https://wa.me/${waTarget}?text=${encodeURIComponent(msg)}`
            : `https://wa.me/?text=${encodeURIComponent(msg)}`;
        window.open(url, '_blank', 'noopener');
    }

    // =========================================================================
    // ESCÁNER DE CÁMARA EN CAJA + CANJE MANUAL POR EXTRAVÍO (FOLIO + PIN)
    // =========================================================================
    async function stopQrScanner() {
        if (state.nativeScanTimer) {
            clearInterval(state.nativeScanTimer);
            state.nativeScanTimer = null;
        }
        const video = $('nativeScannerVideo');
        if (video && video.srcObject) {
            video.srcObject.getTracks().forEach(t => t.stop());
            video.srcObject = null;
            video.style.display = 'none';
        }
        if (state.scannerInstance && state.scannerRunning) {
            try {
                await state.scannerInstance.stop();
                await state.scannerInstance.clear();
            } catch (e) { /* noop */ }
        }
        state.scannerRunning = false;
    }

    function showRedeemResultBanner(targetElId, res) {
        const box = $(targetElId);
        if (!box) return;
        box.style.display = 'block';

        if (res.ok) {
            box.className = 'redeem-result-banner ok';
            box.innerHTML = `
                <div class="redeem-result-icon"><i class="fas fa-check-circle"></i></div>
                <h3>FOLIO ORIGINAL VERIFICADO · LAVADO AUTORIZADO</h3>
                <p>Trámite concluido confirmado. El QR y la promoción quedan cerrados permanentemente.</p>
                <div class="redeem-meta">
                    <span><strong>Folio:</strong> ${P.escapeHtml(res.folio)}</span>
                    <span><strong>Cliente:</strong> ${P.escapeHtml(res.client_name)}</span>
                    <span><strong>Concluido:</strong> ${P.formatDateMx(res.concluded_at, false)}</span>
                    <span><strong>Canjeado:</strong> ${P.formatDateMx(res.redeemed_at, true)}</span>
                </div>
            `;
        } else if (res.code === 'ALREADY_REDEEMED') {
            box.className = 'redeem-result-banner danger';
            box.innerHTML = `
                <div class="redeem-result-icon"><i class="fas fa-ban"></i></div>
                <h3>QR YA USADO</h3>
                <p>${P.escapeHtml(res.message)}</p>
                <div class="redeem-meta">
                    <span><strong>Folio:</strong> ${P.escapeHtml(res.folio || '—')}</span>
                    <span><strong>Cliente:</strong> ${P.escapeHtml(res.client_name || '—')}</span>
                    <span><strong>Usado el:</strong> ${P.formatDateMx(res.redeemed_at, true)}</span>
                </div>
            `;
        } else if (res.code === 'NOT_CONCLUDED' || res.code === 'EXPIRED') {
            box.className = 'redeem-result-banner warn';
            box.innerHTML = `
                <div class="redeem-result-icon"><i class="fas fa-exclamation-triangle"></i></div>
                <h3>${res.code === 'EXPIRED' ? 'PROMOCIÓN VENCIDA' : 'TRÁMITE NO CONCLUIDO'}</h3>
                <p>${P.escapeHtml(res.message)}</p>
            `;
        } else {
            box.className = 'redeem-result-banner danger';
            box.innerHTML = `
                <div class="redeem-result-icon"><i class="fas fa-times-circle"></i></div>
                <h3>NO AUTORIZADO / INVÁLIDO</h3>
                <p>${P.escapeHtml(res.message || 'No se pudo validar el pase.')}</p>
            `;
        }
    }

    async function processScannedText(rawText) {
        const token = P.extractTokenFromQrText(rawText);
        if (!token) return;
        await stopQrScanner();
        const res = await P.redeemWashPass({ token });
        showRedeemResultBanner('qrScannerResult', res);
        await loadAllData();
    }

    async function openQrScannerModal() {
        const modal = $('qrScannerModal');
        const resBox = $('qrScannerResult');
        if (resBox) resBox.style.display = 'none';
        modal.style.display = 'flex';

        const readerEl = $('qrReaderViewport');
        readerEl.innerHTML = '';

        // 1. Preferir Html5Qrcode (funciona en iOS Safari, Android y Desktop)
        if (typeof global.Html5Qrcode !== 'undefined') {
            try {
                state.scannerInstance = new global.Html5Qrcode('qrReaderViewport');
                state.scannerRunning = true;
                await state.scannerInstance.start(
                    { facingMode: 'environment' },
                    { fps: 10, qrbox: { width: 220, height: 220 } },
                    (decodedText) => processScannedText(decodedText),
                    () => {}
                );
                return;
            } catch (err) {
                console.warn('No se pudo iniciar cámara Html5Qrcode:', err);
                state.scannerRunning = false;
            }
        }

        // 2. Respaldo nativo con BarcodeDetector si está disponible
        if ('BarcodeDetector' in global && navigator.mediaDevices?.getUserMedia) {
            try {
                const video = $('nativeScannerVideo');
                const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
                video.srcObject = stream;
                video.style.display = 'block';
                await video.play();
                const detector = new global.BarcodeDetector({ formats: ['qr_code'] });
                state.nativeScanTimer = setInterval(async () => {
                    try {
                        const codes = await detector.detect(video);
                        if (codes && codes.length > 0 && codes[0].rawValue) {
                            processScannedText(codes[0].rawValue);
                        }
                    } catch (e) { /* noop */ }
                }, 350);
                return;
            } catch (err) {
                console.warn('No se pudo iniciar BarcodeDetector:', err);
            }
        }

        readerEl.innerHTML = `
            <div style="padding: 18px; text-align: center; color: #475569; font-size: 12px;">
                <i class="fas fa-camera-slash" style="font-size: 24px; color: #94a3b8; margin-bottom: 8px; display: block;"></i>
                No se detectó cámara activa o falta permiso HTTPS. Usa <strong>Canje por Extravío (Folio + PIN)</strong> o pega el código abajo.
            </div>
        `;
    }

    function openManualRedeemForFolio(folioStr) {
        const resBox = $('pinRedeemResult');
        if (resBox) resBox.style.display = 'none';
        $('pinRedeemFolio').value = folioStr || '';
        $('pinRedeemPin').value = '';
        $('pinRedeemModal').style.display = 'flex';
        setTimeout(() => {
            if (folioStr) $('pinRedeemPin').focus();
            else $('pinRedeemFolio').focus();
        }, 60);
    }

    async function submitManualPinRedeem(e) {
        e.preventDefault();
        const folio = $('pinRedeemFolio').value.trim().toUpperCase();
        const pin = $('pinRedeemPin').value.trim();
        if (!folio || !pin) return;

        const btn = $('btnSubmitPinRedeem');
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Validando...';
        try {
            const res = await P.redeemWashPass({ folio, pin });
            showRedeemResultBanner('pinRedeemResult', res);
            await loadAllData();
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-check-circle"></i> Validar y Canjear Lavado';
        }
    }

    function renderBannerQrModal() {
        const sel = $('bannerQrPartnerSelect');
        const code = (sel && sel.value) || 'AL1';
        const url = P.buildQrLandingUrl(code);
        $('bannerQrUrlDisplay').value = url;

        const qrEl = $('bannerQrCodeRender');
        qrEl.innerHTML = '';
        if (typeof QRCode !== 'undefined') {
            new QRCode(qrEl, {
                text: url,
                width: 210,
                height: 210,
                colorDark: '#0f172a',
                colorLight: '#ffffff',
                correctLevel: QRCode.CorrectLevel.H
            });
        }
    }

    async function saveNewPartner(e) {
        e.preventDefault();
        const code = $('newPartnerCode').value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        const name = $('newPartnerName').value.trim();
        const commission = Number($('newPartnerCommission').value) || 500;
        const validity = Number($('newPartnerValidity').value) || 30;
        if (!code || !name) return;

        const client = getClient();
        if (client && !state.isDemo && !state.legacyMode) {
            const { error } = await client.from('partners').upsert({
                code, name, commission_mxn: commission, validity_days: validity, active: true
            }, { onConflict: 'code' });
            if (error) {
                alert(error.message);
                return;
            }
        } else {
            const list = P.getDemoPartners();
            const existingIdx = list.findIndex(pt => pt.code.toUpperCase() === code);
            const obj = {
                id: existingIdx !== -1 ? list[existingIdx].id : `demo-partner-${code.toLowerCase()}`,
                code, name, commission_mxn: commission, validity_days: validity,
                promo_headline: 'Escanea y activa un lavado básico gratis en tu próxima visita',
                promo_terms: `Válido por 1 lavado básico al concluir tu trámite vehicular. Vigencia de ${validity} días naturales.`,
                active: true
            };
            if (existingIdx !== -1) list[existingIdx] = obj;
            else list.push(obj);
            P.saveDemoPartners(list);
        }
        $('newPartnerForm').reset();
        await loadAllData();
        if ($('bannerQrPartnerSelect')) {
            $('bannerQrPartnerSelect').value = code;
            renderBannerQrModal();
        }
        alert(`✅ Socio ${name} (${code}) guardado.`);
    }

    function wireUiEvents() {
        $('sociosPartnerFilter')?.addEventListener('change', (e) => {
            state.selectedPartnerId = e.target.value;
            updateStats();
            renderTable();
        });

        document.querySelectorAll('#sociosFilterPills .mac-filter-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#sociosFilterPills .mac-filter-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                state.currentFilter = btn.dataset.sfilter || 'todos';
                renderTable();
            });
        });

        $('btnRefreshSocios')?.addEventListener('click', () => loadAllData());
        $('btnOpenQrScanner')?.addEventListener('click', () => openQrScannerModal());
        $('btnCloseQrScanner')?.addEventListener('click', async () => {
            await stopQrScanner();
            $('qrScannerModal').style.display = 'none';
        });
        $('btnValidateManualToken')?.addEventListener('click', () => {
            const txt = $('qrManualTokenInput').value.trim();
            if (txt) processScannedText(txt);
        });

        $('btnOpenManualRedeem')?.addEventListener('click', () => openManualRedeemForFolio(''));
        $('btnClosePinRedeem')?.addEventListener('click', () => { $('pinRedeemModal').style.display = 'none'; });
        $('pinRedeemForm')?.addEventListener('submit', submitManualPinRedeem);

        $('btnCloseFolioAdmin')?.addEventListener('click', () => { $('folioAdminModal').style.display = 'none'; });
        $('folioAdminForm')?.addEventListener('submit', saveAdminFolioEdit);

        $('btnCloseApplePreview')?.addEventListener('click', () => { $('applePassPreviewModal').style.display = 'none'; });
        $('btnDownloadAdminPassPng')?.addEventListener('click', () => {
            if (state.activePreviewPass) {
                P.downloadApplePassPng(state.activePreviewPass, $('previewPassQrContainer'));
            }
        });
        $('btnRegenerateLostPass')?.addEventListener('click', () => regenerateLostPass());
        $('btnSendPreviewWhatsApp')?.addEventListener('click', () => {
            if (state.activePreviewPass) sendPassByWhatsApp(state.activePreviewPass.id);
        });
        $('btnCopyTicketUrl')?.addEventListener('click', async () => {
            const val = $('previewTicketUrlInput').value;
            if (val && navigator.clipboard) {
                await navigator.clipboard.writeText(val);
                alert('✅ Enlace del ticket copiado.');
            }
        });

        $('btnShowBannerQr')?.addEventListener('click', () => {
            $('bannerQrModal').style.display = 'flex';
            renderBannerQrModal();
        });
        $('btnCloseBannerQr')?.addEventListener('click', () => { $('bannerQrModal').style.display = 'none'; });
        $('bannerQrPartnerSelect')?.addEventListener('change', renderBannerQrModal);
        $('newPartnerForm')?.addEventListener('submit', saveNewPartner);
        $('btnCopyBannerUrl')?.addEventListener('click', async () => {
            const val = $('bannerQrUrlDisplay').value;
            if (val && navigator.clipboard) {
                await navigator.clipboard.writeText(val);
                alert('✅ Enlace para lona copiado.');
            }
        });

        $('btnCreateManualFolio')?.addEventListener('click', async () => {
            const code = $('sociosPartnerFilter')?.value !== 'all'
                ? (state.partners.find(p => p.id === $('sociosPartnerFilter').value)?.code || 'AL1')
                : (state.partners[0]?.code || 'AL1');
            const name = prompt('Nombre del prospecto (opcional):', 'Cliente Prueba') || 'Prospecto QR';
            await P.createPartnerFolio({ partnerCode: code, service: 'Placas EdoMex', clientName: name });
            await loadAllData();
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        wireUiEvents();
        setInterval(checkProspectQueue, 15000);
        document.addEventListener('visibilitychange', checkProspectQueue);
    });

    global.gaSociosModule = {
        enforceRoleAccess,
        activate: async () => { await loadAllData(); },
        onGlobalSearch: (q) => {
            state.searchQuery = String(q || '');
            renderTable();
        },
        openEditFolio,
        openPassPreview,
        sendPassByWhatsApp,
        openManualRedeemForFolio
    };
})(window);
