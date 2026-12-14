/**
 * partners-service.js
 * Servicio compartido para flujo QR de Autolavados Aliados, Cupones Apple Wallet y Canje único.
 * Reutiliza window.gaSupabase (supabase-client.js) y ofrece respaldo local si aún no se ejecuta el SQL en Supabase.
 */
(function (global) {
    'use strict';

    const WHATSAPP_NUMBER = '525535757364';
    const GOOGLE_MAPS_REVIEW_URL = 'https://maps.app.goo.gl/HEGvNwtQ4kYn3rpS7';
    const DEMO_STORAGE_KEY = 'ga_demo_partner_folios_v1';
    const DEMO_PARTNERS_KEY = 'ga_demo_partners_v1';

    const STATUS_META = {
        generado: {
            label: 'Folio generado',
            shortLabel: 'Folio generado',
            color: '#64748b',
            bg: '#f1f5f9',
            border: '#cbd5e1',
            progress: 20
        },
        contactado: {
            label: 'Contactado / En cotización',
            shortLabel: 'En cotización',
            color: '#0369a1',
            bg: '#eff6ff',
            border: '#93c5fd',
            progress: 45
        },
        en_proceso: {
            label: 'Aceptó · En trámite',
            shortLabel: 'En trámite',
            color: '#b45309',
            bg: '#fffbeb',
            border: '#fcd34d',
            progress: 75
        },
        concluido: {
            label: 'Concluido · Comisión $500',
            shortLabel: 'Concluido',
            color: '#15803d',
            bg: '#dcfce7',
            border: '#4ade80',
            progress: 100
        },
        no_concretado: {
            label: 'No concretado',
            shortLabel: 'No concretado',
            color: '#b91c1c',
            bg: '#fef2f2',
            border: '#fca5a5',
            progress: 0
        }
    };

    const DEFAULT_DEMO_PARTNERS = [
        {
            id: 'demo-partner-al1',
            code: 'AL1',
            name: 'Autolavado Aliado #1',
            commission_mxn: 500,
            validity_days: 30,
            promo_headline: 'Escanea y activa un lavado básico gratis en tu próxima visita',
            promo_terms: 'Válido por 1 lavado básico (auto sedán/compacto) al concluir y liquidar un trámite vehicular con Gestor de Autos. Vigencia de 30 días naturales posteriores a la conclusión del trámite. Personal, intransferible y de un solo uso.',
            active: true
        }
    ];

    function getClient() {
        return (global.gaSupabase && global.gaSupabase.client) ? global.gaSupabase.client : null;
    }

    function isMissingBackendError(error) {
        if (!error) return false;
        const msg = String(error.message || error.details || '').toLowerCase();
        const code = String(error.code || '');
        return (
            code === 'PGRST202' ||
            code === '42883' ||
            code === '42P01' ||
            msg.includes('could not find the function') ||
            msg.includes('does not exist')
        );
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getBaseDirUrl() {
        const path = global.location.pathname || '/';
        const dir = path.substring(0, path.lastIndexOf('/') + 1);
        return global.location.origin + dir;
    }

    function buildQrLandingUrl(code) {
        return `${getBaseDirUrl()}qr.html?c=${encodeURIComponent(String(code || 'AL1').toUpperCase())}`;
    }

    function buildTicketUrl(token) {
        return `${getBaseDirUrl()}ticket.html?t=${encodeURIComponent(token || '')}`;
    }

    function buildCanjeUrl(token) {
        return `${getBaseDirUrl()}canje.html?t=${encodeURIComponent(token || '')}`;
    }

    function extractTokenFromQrText(rawText) {
        const clean = String(rawText || '').trim();
        if (!clean) return '';
        try {
            if (clean.includes('://') || clean.includes('?')) {
                const parsed = new URL(clean, global.location.origin);
                const t = parsed.searchParams.get('t');
                if (t) return t.trim();
            }
        } catch (e) {
            // Ignorar error de URL y usar valor directo
        }
        return clean.replace(/^GA_PASS:/i, '').trim();
    }

    function formatDateMx(isoStr, withTime) {
        if (!isoStr) return '—';
        try {
            const d = new Date(isoStr);
            if (Number.isNaN(d.getTime())) return String(isoStr);
            return d.toLocaleString('es-MX', withTime
                ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
                : { day: '2-digit', month: '2-digit', year: 'numeric' });
        } catch (e) {
            return String(isoStr);
        }
    }

    function randomToken(len) {
        const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
        let out = '';
        for (let i = 0; i < (len || 20); i++) {
            out += chars[Math.floor(Math.random() * chars.length)];
        }
        return out;
    }

    function randomPin() {
        return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    }

    function getDemoPartners() {
        try {
            const stored = JSON.parse(localStorage.getItem(DEMO_PARTNERS_KEY) || 'null');
            if (Array.isArray(stored) && stored.length > 0) return stored;
        } catch (e) { /* noop */ }
        localStorage.setItem(DEMO_PARTNERS_KEY, JSON.stringify(DEFAULT_DEMO_PARTNERS));
        return DEFAULT_DEMO_PARTNERS;
    }

    function saveDemoPartners(list) {
        localStorage.setItem(DEMO_PARTNERS_KEY, JSON.stringify(list));
    }

    function getDemoFolios() {
        try {
            const list = JSON.parse(localStorage.getItem(DEMO_STORAGE_KEY) || '[]');
            return Array.isArray(list) ? list : [];
        } catch (e) {
            return [];
        }
    }

    function saveDemoFolios(list) {
        localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(list));
    }

    function todayDdMmYy() {
        const d = new Date();
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const yy = String(d.getFullYear()).slice(-2);
        return `${dd}${mm}${yy}`;
    }

    /**
     * Obtiene info pública de un autolavado/socio para qr.html
     */
    async function getPartnerInfo(code) {
        const targetCode = String(code || 'AL1').trim().toUpperCase();
        const client = getClient();
        if (client) {
            const { data, error } = await client.rpc('get_partner_public_info', { p_code: targetCode });
            if (!error && data) {
                return { ...data, isDemo: false };
            }
            if (error && !isMissingBackendError(error)) {
                return { ok: false, message: error.message || 'No se pudo validar el código QR' };
            }
        }
        const partner = getDemoPartners().find(p => p.code.toUpperCase() === targetCode && p.active);
        if (!partner) {
            return { ok: false, isDemo: true, message: 'Socio no encontrado o inactivo' };
        }
        return { ok: true, isDemo: true, ...partner };
    }

    /**
     * Genera folio consecutivo único al escanear y activar el QR
     */
    async function createPartnerFolio({ partnerCode, service, clientName }) {
        const code = String(partnerCode || 'AL1').trim().toUpperCase();
        const cleanService = String(service || 'Trámite Vehicular').trim();
        const cleanName = String(clientName || '').trim();
        const client = getClient();

        if (client) {
            const { data, error } = await client.rpc('create_partner_folio', {
                p_partner_code: code,
                p_service: cleanService,
                p_client_name: cleanName || null
            });
            if (!error && data) {
                return { ...data, isDemo: false };
            }
            if (error && !isMissingBackendError(error)) {
                throw new Error(error.message || 'No se pudo generar el folio');
            }
        }

        // Modo vista previa local
        const partner = getDemoPartners().find(p => p.code.toUpperCase() === code) || DEFAULT_DEMO_PARTNERS[0];
        const folios = getDemoFolios();
        const ddmmyy = todayDdMmYy();
        const todayIso = new Date().toISOString().slice(0, 10);
        const sameDay = folios.filter(f => f.partner_code === code && f.seq_date === todayIso);
        const nextSeq = sameDay.reduce((max, f) => Math.max(max, Number(f.seq_number) || 0), 0) + 1;
        const folioStr = `${code}-${ddmmyy}-${String(nextSeq).padStart(2, '0')}`;

        const record = {
            id: `demo-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            partner_id: partner.id,
            partner_code: code,
            partner_name: partner.name,
            folio: folioStr,
            seq_date: todayIso,
            seq_number: nextSeq,
            client_name: cleanName || 'Prospecto QR',
            client_phone: '',
            service_interest: cleanService,
            status: 'generado',
            status_note: '',
            commission_mxn: partner.commission_mxn || 500,
            commission_paid: false,
            concluded_at: null,
            expires_at: null,
            review_clicked_at: null,
            reviewer_name: '',
            review_confirmed: false,
            redeemed_at: null,
            redeem_method: null,
            redeem_token: null,
            redeem_pin: null,
            created_at: new Date().toISOString()
        };
        folios.unshift(record);
        saveDemoFolios(folios);
        return { ok: true, isDemo: true, ...record };
    }

    /**
     * Consulta los datos públicos seguros de un pase para ticket.html
     */
    async function getWashPass(token) {
        const cleanToken = extractTokenFromQrText(token);
        if (!cleanToken) return { ok: false, code: 'NOT_FOUND', message: 'Token de ticket faltante' };

        const client = getClient();
        if (client) {
            const { data, error } = await client.rpc('get_public_wash_pass', { p_token: cleanToken });
            if (!error && data) {
                return { ...data, isDemo: false };
            }
            if (error && !isMissingBackendError(error)) {
                return { ok: false, code: 'ERROR', message: error.message };
            }
        }

        const folios = getDemoFolios();
        const found = folios.find(f => f.redeem_token === cleanToken);
        if (!found) {
            return { ok: false, isDemo: true, code: 'NOT_FOUND', message: 'Pase no encontrado o reemplazado por extravío' };
        }
        const partner = getDemoPartners().find(p => p.code === found.partner_code) || DEFAULT_DEMO_PARTNERS[0];
        const unlocked = Boolean(found.review_clicked_at || found.review_confirmed);
        return {
            ok: true,
            isDemo: true,
            folio: found.folio,
            client_name: found.client_name,
            partner_name: partner.name,
            partner_code: partner.code,
            promo_terms: partner.promo_terms,
            service_interest: found.service_interest,
            status: found.status,
            concluded_at: found.concluded_at,
            expires_at: found.expires_at,
            redeemed_at: found.redeemed_at,
            review_unlocked: unlocked,
            reviewer_name: found.reviewer_name || '',
            redeem_pin: (unlocked && found.status === 'concluido') ? found.redeem_pin : null
        };
    }

    /**
     * Registra el clic de reseña en Google Maps y desbloquea el Cupón Verde Apple
     */
    async function markReviewStep(token, reviewerName) {
        const cleanToken = extractTokenFromQrText(token);
        const client = getClient();
        if (client) {
            const { data, error } = await client.rpc('mark_pass_review_step', {
                p_token: cleanToken,
                p_reviewer_name: String(reviewerName || '').trim()
            });
            if (!error && data) {
                return { ...data, isDemo: false };
            }
            if (error && !isMissingBackendError(error)) {
                return { ok: false, message: error.message };
            }
        }

        const folios = getDemoFolios();
        const idx = folios.findIndex(f => f.redeem_token === cleanToken);
        if (idx === -1) return { ok: false, isDemo: true, code: 'NOT_FOUND', message: 'Pase no encontrado' };
        folios[idx].review_clicked_at = folios[idx].review_clicked_at || new Date().toISOString();
        if (reviewerName && String(reviewerName).trim()) {
            folios[idx].reviewer_name = String(reviewerName).trim();
        }
        saveDemoFolios(folios);
        return getWashPass(cleanToken);
    }

    /**
     * Valida y canjea atómicamente por QR o por Folio + PIN
     */
    async function redeemWashPass({ token, folio, pin }) {
        const cleanToken = token ? extractTokenFromQrText(token) : null;
        const cleanFolio = folio ? String(folio).trim().toUpperCase() : null;
        const cleanPin = pin ? String(pin).trim() : null;

        const client = getClient();
        if (client) {
            const { data, error } = await client.rpc('redeem_wash_pass', {
                p_token: cleanToken,
                p_folio: cleanFolio,
                p_pin: cleanPin
            });
            if (!error && data) {
                return { ...data, isDemo: false };
            }
            if (error && !isMissingBackendError(error)) {
                return { ok: false, code: 'ERROR', message: error.message };
            }
        }

        // Modo vista previa local
        const folios = getDemoFolios();
        const idx = cleanToken
            ? folios.findIndex(f => f.redeem_token === cleanToken)
            : folios.findIndex(f => String(f.folio).toUpperCase() === cleanFolio);

        if (idx === -1) {
            return { ok: false, isDemo: true, code: 'NOT_FOUND', message: cleanToken ? 'QR no válido o reemplazado por extravío' : 'Folio no encontrado' };
        }

        const item = folios[idx];
        if (item.redeemed_at) {
            return {
                ok: false,
                isDemo: true,
                code: 'ALREADY_REDEEMED',
                message: 'QR YA USADO — Este lavado ya fue canjeado anteriormente',
                folio: item.folio,
                client_name: item.client_name,
                redeemed_at: item.redeemed_at,
                redeem_method: item.redeem_method
            };
        }
        if (item.status !== 'concluido') {
            return {
                ok: false,
                isDemo: true,
                code: 'NOT_CONCLUDED',
                message: 'Trámite aún no concluido — No aplica lavado gratis todavía',
                folio: item.folio,
                client_name: item.client_name,
                status: item.status
            };
        }
        if (item.expires_at && new Date(item.expires_at).getTime() < Date.now()) {
            return {
                ok: false,
                isDemo: true,
                code: 'EXPIRED',
                message: 'Promoción vencida',
                folio: item.folio,
                client_name: item.client_name,
                expires_at: item.expires_at
            };
        }
        if (!cleanToken) {
            if (!item.redeem_pin || cleanPin !== item.redeem_pin) {
                return { ok: false, isDemo: true, code: 'INVALID_PIN', message: 'PIN de seguridad incorrecto' };
            }
        }

        item.redeemed_at = new Date().toISOString();
        item.redeem_method = cleanToken ? 'qr' : 'pin';
        folios[idx] = item;
        saveDemoFolios(folios);

        return {
            ok: true,
            isDemo: true,
            code: 'VALID_REDEEMED',
            message: 'FOLIO ORIGINAL VERIFICADO · TRÁMITE CONCLUIDO — LAVADO AUTORIZADO',
            folio: item.folio,
            client_name: item.client_name,
            partner_name: item.partner_name || 'Autolavado Aliado #1',
            service_interest: item.service_interest,
            concluded_at: item.concluded_at,
            redeemed_at: item.redeemed_at,
            redeem_method: item.redeem_method
        };
    }

    /**
     * Genera y descarga una imagen PNG de alta resolución del Cupón Verde estilo Apple Wallet
     */
    function downloadApplePassPng(passData, qrContainerEl) {
        const canvas = document.createElement('canvas');
        canvas.width = 900;
        canvas.height = 1360;
        const ctx = canvas.getContext('2d');

        // Fondo exterior suave
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Tarjeta Verde Apple redondeada
        const x = 44, y = 44, w = 812, h = 1272, r = 46;
        const grad = ctx.createLinearGradient(x, y, x + w, y + h);
        grad.addColorStop(0, '#34c759');
        grad.addColorStop(0.55, '#28a745');
        grad.addColorStop(1, '#1b7a34');

        ctx.save();
        roundRectPath(ctx, x, y, w, h, r);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.clip();

        // Brillo superior sutil estilo Apple Wallet
        const shine = ctx.createRadialGradient(x + 180, y + 60, 20, x + 220, y + 140, 520);
        shine.addColorStop(0, 'rgba(255,255,255,0.28)');
        shine.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = shine;
        ctx.fillRect(x, y, w, 520);

        // Cabecera
        ctx.fillStyle = 'rgba(255,255,255,0.2)';
        roundRectPath(ctx, x + 48, y + 48, 360, 44, 22);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.font = '700 20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText('PASE OFICIAL · LAVADO GRATIS', x + 70, y + 77);

        ctx.font = '800 44px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText('GESTOR DE AUTOS', x + 48, y + 150);

        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.font = '600 25px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText(String(passData.partner_name || 'Autolavado Aliado'), x + 48, y + 190);

        // Línea divisoria punteada tipo ticket
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 10]);
        ctx.beginPath();
        ctx.moveTo(x + 36, y + 228);
        ctx.lineTo(x + w - 36, y + 228);
        ctx.stroke();
        ctx.setLineDash([]);

        // Caja blanca para QR
        const qrBoxSize = 410;
        const qrBoxX = x + (w - qrBoxSize) / 2;
        const qrBoxY = y + 266;
        ctx.fillStyle = '#ffffff';
        roundRectPath(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 28);
        ctx.fill();

        // Dibujar el QR dentro de la caja blanca
        const qrSource = qrContainerEl ? qrContainerEl.querySelector('canvas, img') : null;
        if (qrSource) {
            ctx.drawImage(qrSource, qrBoxX + 35, qrBoxY + 35, qrBoxSize - 70, qrBoxSize - 70);
        }

        // Etiqueta debajo del QR
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText('Presenta este QR en caja (uso único)', x + w / 2, qrBoxY + qrBoxSize + 44);

        // Panel inferior translúcido de datos
        const infoX = x + 48;
        const infoY = qrBoxY + qrBoxSize + 78;
        const infoW = w - 96;
        const infoH = 420;
        ctx.fillStyle = 'rgba(10, 46, 20, 0.28)';
        roundRectPath(ctx, infoX, infoY, infoW, infoH, 24);
        ctx.fill();

        ctx.textAlign = 'left';
        drawPassField(ctx, 'CLIENTE', String(passData.client_name || 'Cliente'), infoX + 32, infoY + 62, 36);
        drawPassField(ctx, 'FOLIO OFICIAL', String(passData.folio || '—'), infoX + 32, infoY + 170, 34);
        drawPassField(ctx, 'PIN DE RESPALDO', String(passData.redeem_pin || '••••'), infoX + 410, infoY + 170, 34);
        drawPassField(ctx, 'CONCLUIDO', formatDateMx(passData.concluded_at, false), infoX + 32, infoY + 278, 28);
        drawPassField(ctx, 'VÁLIDO HASTA', formatDateMx(passData.expires_at, false), infoX + 410, infoY + 278, 28);

        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.font = '500 20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText('En caso de falla de cámara, dicta Folio + PIN al cajero.', infoX + 32, infoY + 368);

        ctx.restore();

        const link = document.createElement('a');
        link.download = `Pase-Lavado-${passData.folio || 'GestorDeAutos'}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    }

    function drawPassField(ctx, label, value, x, y, valueSize) {
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '700 18px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText(label, x, y);
        ctx.fillStyle = '#ffffff';
        ctx.font = `800 ${valueSize || 30}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        ctx.fillText(String(value).slice(0, 28), x, y + 40);
    }

    function roundRectPath(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    global.gaPartners = {
        WHATSAPP_NUMBER,
        GOOGLE_MAPS_REVIEW_URL,
        STATUS_META,
        DEMO_STORAGE_KEY,
        DEMO_PARTNERS_KEY,
        escapeHtml,
        isMissingBackendError,
        buildQrLandingUrl,
        buildTicketUrl,
        buildCanjeUrl,
        extractTokenFromQrText,
        formatDateMx,
        randomToken,
        randomPin,
        getDemoPartners,
        saveDemoPartners,
        getDemoFolios,
        saveDemoFolios,
        getPartnerInfo,
        createPartnerFolio,
        getWashPass,
        markReviewStep,
        redeemWashPass,
        downloadApplePassPng
    };
})(window);
