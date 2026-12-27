(() => {
    'use strict';
    const el = id => document.getElementById(id);
    const api = window.gaSupabase;
    const client = api?.client;
    const byDate = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Mexico_City', dateStyle: 'medium'
    });
    const bucket = 'gestoery-client-cards-private';
    let currentProspect = null;
    let currentCardData = null;
    let busy = false;
    let currentUserId = null;
    let standardFinishUser = false;

    function lock(value) {
        busy = value;
        el('folioInput').readOnly = value;
        el('lookupButton').disabled = value;
        el('recoveryResults').inert = value;
    }

    function scrollToTop() {
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({top: 0, behavior: reduceMotion ? 'auto' : 'smooth'});
    }

    function say(id, text, error = false) {
        const target = el(id);
        target.textContent = text || '';
        target.classList.toggle('error', Boolean(error));
    }

    function redirectToSignIn() {
        const destination = 'gestoery-finalizar.html' + location.search;
        location.replace('login.html?admin=1&redirect=' + encodeURIComponent(destination));
    }

    function setSwitch(enabled, locked = false) {
        const control = el('completeSwitch');
        control.setAttribute('aria-checked', String(Boolean(enabled)));
        control.disabled = Boolean(locked || busy || !currentProspect?.can_complete);
    }

    function showProspect(data) {
        currentProspect = data;
        el('prospectCard').hidden = false;
        el('prospectName').textContent = data.client_name || 'Cliente sin nombre';
        el('prospectPro').textContent = data.prefolio || '—';
        el('prospectCl').textContent = data.client_folio || 'Se asignará al concluir';
        el('prospectPhone').textContent = data.client_phone || '—';
        el('prospectService').textContent = data.service_interest || '—';
        const closed = data.status === 'concluido';
        el('statusBadge').textContent = closed ? 'Cliente' : data.status === 'no_concretado' ? 'No concretado' : data.status === 'en_proceso' ? 'En trámite' : 'Prospecto';
        el('statusBadge').classList.toggle('client', closed);
        setSwitch(closed, closed || !data.can_complete);
        el('cardResult').hidden = true;

        if (closed) {
            say('completionStatus', 'Este trámite ya se cerró. El folio PRO se conserva y el CL mantiene el mismo número.');
            if (data.ticket_token) {
                renderCard(data);
                el('retryCardUpload').hidden = !data.card_pending;
                if (data.card_pending) say('completionStatus', 'La tarjeta está lista. Reintenta su preparación para adjuntar el PNG al WhatsApp GESTOERY.');
            }
            else say('completionStatus', data.redeemed_at ? 'El pase ya fue canjeado.' :
                el('recovery').hidden ? 'Trámite concluido. Administración puede recuperar la tarjeta.' :
                'Trámite concluido. Busca la tarjeta abajo por nombre, teléfono, trámite o folio.');
            return;
        }
        if (data.status === 'no_concretado') {
            say('completionStatus', 'Este expediente está marcado como no concretado y no se puede cerrar.');
            return;
        }
        say('completionStatus', 'Al encender el control confirmas que el trámite terminó y quedó liquidado. La acción queda registrada con tu usuario.');
    }

    async function findProspect(raw) {
        if (busy) return;
        const folio = String(raw || '').trim().toUpperCase();
        if (!/^PRO[0-9]{8,9}$/.test(folio)) {
            currentProspect = null;
            el('prospectCard').hidden = true;
            say('lookupStatus', 'Escribe un folio con formato PRO261226100.', true);
            return;
        }
        lock(true);
        el('prospectCard').hidden = true;
        say('lookupStatus', 'Buscando expediente…');
        try {
            const {data, error} = await client.rpc('admin_find_wash_prospect', {p_prefolio: folio});
            if (error) throw error;
            if (!data?.ok) {
                currentProspect = null;
                el('prospectCard').hidden = true;
                say('lookupStatus', 'No encontramos un prospecto de Auto Lavado con ese folio.', true);
                return;
            }
            say('lookupStatus', 'Expediente verificado.');
            showProspect(data);
        } catch (error) {
            currentProspect = null;
            el('prospectCard').hidden = true;
            say('lookupStatus', error?.message || 'No se pudo consultar el expediente.', true);
        } finally {
            lock(false);
            setSwitch(el('completeSwitch').getAttribute('aria-checked') === 'true', currentProspect?.status === 'concluido');
        }
    }

    function renderCard(data) {
        if (!data.ticket_token || !/^[a-f0-9]{64}$/.test(data.ticket_token)) {
            el('cardResult').hidden = true;
            return;
        }
        const passUrl = new URL('ticket.html', location.href);
        passUrl.hash = 't=' + data.ticket_token;
        el('cardQr').replaceChildren();
        new QRCode(el('cardQr'), {
            text: passUrl.href, width: 300, height: 300,
            correctLevel: QRCode.CorrectLevel.M
        });
        el('cardName').textContent = data.client_name || 'CLIENTE GESTOERY';
        el('cardFolio').textContent = data.client_folio || 'CL';
        el('cardSince').textContent = String(new Date().getFullYear());
        currentCardData = data;
        el('expiryLine').textContent = data.expires_at
            ? 'Vigencia hasta ' + byDate.format(new Date(data.expires_at)) + ' · Consulta mecánica y términos en la tarjeta.'
            : 'Consulta vigencia y mecánica en la tarjeta.';
        el('cardResult').hidden = false;
        el('retryCardUpload').hidden = true;
    }

    async function completeCurrent(requireConfirmation = true) {
        if (!currentProspect?.can_complete || busy) return;
        if (requireConfirmation && !confirm('¿Confirmas que el trámite ' + currentProspect.prefolio + ' terminó y quedó liquidado? Se asignará CL con el mismo número, se emitirá el pase QR y se registrará tu usuario.')) return;
        lock(true);
        setSwitch(false, true);
        say('completionStatus', 'Cerrando el trámite y generando la tarjeta…');
        try {
            const {data, error} = await client.rpc('admin_complete_wash_prospect', {p_prefolio: currentProspect.prefolio});
            if (error) throw error;
            currentProspect = {...currentProspect, ...data, status: 'concluido', can_complete: false};
            el('prospectCl').textContent = data.client_folio || '—';
            el('statusBadge').textContent = 'Cliente';
            el('statusBadge').classList.add('client');
            el('cardResult').hidden = true;
            el('retryCardUpload').hidden = true;
            setSwitch(true, true);
            if (data.ticket_token) {
                renderCard(data);
                if (data.card_pending === false) {
                    say('completionStatus', 'Este trámite ya se había cerrado.');
                    return;
                }
                try {
                    await uploadCardImage(data);
                    currentProspect.card_pending = false;
                    currentCardData.card_pending = false;
                    el('retryCardUpload').hidden = true;
                    say('completionStatus', 'Listo: ' + data.prefolio + ' ahora es ' + data.client_folio + '. La tarjeta PNG y la felicitación quedaron en la cola de WhatsApp GESTOERY.');
                } catch {
                    el('retryCardUpload').hidden = false;
                    say('completionStatus', 'El trámite ya está cerrado y la tarjeta está lista, pero no se pudo adjuntar. Pulsa «Reintentar envío de tarjeta».', true);
                }
            } else {
                say('completionStatus', 'El trámite se cerró como ' + data.client_folio + '. Busca el expediente abajo para recuperar el enlace QR.');
            }
        } catch (error) {
            say('completionStatus', error?.message || 'No se pudo cerrar el trámite. Revisa el estado del expediente y vuelve a intentar.', true);
            setSwitch(false, !currentProspect?.can_complete);
        } finally {
            lock(false);
            setSwitch(el('completeSwitch').getAttribute('aria-checked') === 'true', currentProspect?.status === 'concluido');
        }
    }

    function buildCardCanvas() {
        const qr = el('cardQr').querySelector('canvas') || el('cardQr').querySelector('img');
        if (!qr) return;
        const canvas = document.createElement('canvas');
        canvas.width = 1200;
        canvas.height = 760;
        const ctx = canvas.getContext('2d');
        const gradient = ctx.createLinearGradient(0, 0, 1200, 760);
        gradient.addColorStop(0, '#555b57');
        gradient.addColorStop(.48, '#343a37');
        gradient.addColorStop(1, '#252b29');
        ctx.fillStyle = gradient;
        ctx.beginPath(); ctx.roundRect(0, 0, 1200, 760, 56); ctx.fill();
        ctx.strokeStyle = 'rgba(235,238,233,.92)'; ctx.lineWidth = 4; ctx.stroke();
        ctx.strokeStyle = 'rgba(206,211,207,.8)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(18, 18, 1164, 724, 43); ctx.stroke();
        ctx.save();
        ctx.beginPath(); ctx.roundRect(24, 24, 1152, 712, 38); ctx.clip();
        for (let y = 29; y < 731; y += 8) {
            ctx.beginPath();
            for (let x = 24; x <= 1176; x += 4) {
                const py = y + Math.sin(x / 18 + y / 14) * 4 + Math.sin(x / 41 - y / 17) * 2;
                if (x === 24) ctx.moveTo(x, py); else ctx.lineTo(x, py);
            }
            ctx.strokeStyle = 'rgba(235,238,233,.095)'; ctx.lineWidth = 1; ctx.stroke();
        }
        for (const y of [42, 718]) {
            for (let x = 28; x < 1172; x += 28) {
                ctx.beginPath(); ctx.moveTo(x, y); ctx.bezierCurveTo(x + 8, y - 15, x + 20, y - 15, x + 28, y);
                ctx.bezierCurveTo(x + 20, y + 15, x + 8, y + 15, x, y);
                ctx.strokeStyle = 'rgba(244,245,240,.72)'; ctx.lineWidth = 2; ctx.stroke();
            }
        }
        ctx.restore();
        ctx.fillStyle = '#f0f1ed'; ctx.font = '700 36px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '6px';
        ctx.fillText('GESTOERY', 470, 92);
        ctx.fillStyle = '#d1d5d1'; ctx.font = '600 14px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '3px';
        ctx.fillText('MEMBRESÍA DE CLIENTE', 470, 120);
        const chipGradient = ctx.createLinearGradient(90, 250, 195, 330);
        chipGradient.addColorStop(0, '#c4cac6'); chipGradient.addColorStop(.5, '#727975'); chipGradient.addColorStop(1, '#b0b6b2');
        ctx.fillStyle = chipGradient; ctx.beginPath(); ctx.roundRect(95, 276, 104, 80, 14); ctx.fill();
        ctx.strokeStyle = 'rgba(28,34,31,.8)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(102, 283, 90, 66, 9); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(104, 316); ctx.lineTo(190, 316); ctx.moveTo(147, 285); ctx.lineTo(147, 347); ctx.stroke();
        const medal = ctx.createRadialGradient(596, 305, 12, 600, 350, 138);
        medal.addColorStop(0, '#9da39f'); medal.addColorStop(.65, '#444b47'); medal.addColorStop(1, '#252b29');
        ctx.fillStyle = medal; ctx.beginPath(); ctx.arc(600, 355, 122, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#e7e9e5'; ctx.lineWidth = 3; ctx.stroke();
        ctx.beginPath(); ctx.arc(600, 355, 105, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#f1f2ed'; ctx.font = '700 120px Georgia, serif'; ctx.textAlign = 'center'; ctx.fillText('G', 600, 397); ctx.textAlign = 'left';
        ctx.fillStyle = '#eaebe6'; ctx.textAlign = 'center'; ctx.font = '700 13px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '2px';
        ctx.fillText('CLIENTE DESDE', 1000, 308);
        ctx.font = '600 36px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '4px'; ctx.fillText(el('cardSince').textContent, 1000, 360); ctx.textAlign = 'left';
        ctx.fillStyle = '#f2f2ed'; ctx.font = '650 34px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '0px';
        const name = String(el('cardName').textContent || '').toUpperCase();
        for (let i = 0; i < Math.min(3, Math.ceil(name.length / 40)); i++) {
            ctx.fillText(name.slice(i * 40, (i + 1) * 40), 78, 626 + i * 40, 680);
        }
        ctx.fillStyle = '#d6dad6'; ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '5px';
        ctx.fillText(el('cardFolio').textContent, 80, 692);
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(1010, 490, 125, 125, 13); ctx.fill();
        ctx.imageSmoothingEnabled = false; ctx.drawImage(qr, 1020, 500, 105, 105);
        ctx.fillStyle = '#e0e2de'; ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.letterSpacing = '2px';
        ctx.textAlign = 'center'; ctx.fillText('ABRIR PASE', 1072, 638); ctx.textAlign = 'left';
        return canvas;
    }

    function downloadCard() {
        const canvas = buildCardCanvas();
        if (!canvas) return;
        const link = document.createElement('a');
        link.download = 'GESTOERY-' + (el('cardFolio').textContent || 'CLIENTE') + '.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
    }

    async function uploadCardImage(data) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const canvas = buildCardCanvas();
        if (!canvas || !data?.ticket_token) throw new Error('Tarjeta todavía no disponible.');
        const blob = await new Promise((resolve, reject) => canvas.toBlob(
            file => file ? resolve(file) : reject(new Error('No se pudo generar la imagen.')), 'image/png'));
        const path = currentUserId + '/' + crypto.randomUUID() + '.png';
        const {error: uploadError} = await client.storage.from(bucket).upload(path, blob, {
            cacheControl: '3600', contentType: 'image/png', upsert: false
        });
        if (uploadError) throw uploadError;
        const {error: attachError} = await client.rpc('admin_attach_wash_card', {
            p_prefolio: data.prefolio, p_ticket_token: data.ticket_token, p_object_path: path
        });
        if (attachError) {
            await client.storage.from(bucket).remove([path]);
            throw attachError;
        }
    }

    async function searchRecovery(query) {
        say('recoveryStatus', 'Buscando por nombre, teléfono, trámite o folio…');
        el('recoveryResults').replaceChildren();
        try {
            const {data, error} = await client.rpc('admin_search_wash_passes', {p_query: query});
            if (error) throw error;
            if (!data?.length) {
                say('recoveryStatus', 'No hay expedientes que coincidan con esa búsqueda.');
                return;
            }
            say('recoveryStatus', data.length + (data.length === 50 ? '+ coincidencias' : ' coincidencias'));
            for (const row of data) {
                const item = document.createElement('article');
                item.className = 'result-row';
                const summary = document.createElement('div');
                const heading = document.createElement('strong');
                heading.textContent = [row.client_name || 'Sin nombre', row.client_folio || row.prefolio].filter(Boolean).join(' · ');
                const meta = document.createElement('small');
                const delivery = {accepted: 'WhatsApp aceptado', sent: 'WhatsApp enviado', delivered: 'Entregado', read: 'Leído', failed: 'Envío fallido', unknown: 'Entrega sin confirmar'};
                meta.textContent = [row.client_phone, row.service_interest, row.status === 'concluido' ? 'Cliente' : 'Prospecto',
                    delivery[row.delivery_status] || (row.status === 'concluido' ? 'WhatsApp en cola o pendiente' : '')].filter(Boolean).join(' · ');
                summary.append(heading, meta);
                const actions = document.createElement('div');
                actions.style.cssText = 'display:flex;gap:7px;flex-wrap:wrap';
                const open = document.createElement('button');
                open.type = 'button';
                open.textContent = 'Abrir PRO';
                open.onclick = () => {
                    if (busy) return;
                    el('folioInput').value = row.prefolio;
                    findProspect(row.prefolio);
                    scrollToTop();
                };
                actions.append(open);
                if (row.status === 'concluido' && !row.redeemed_at && row.expires_at && Date.parse(row.expires_at) > Date.now()) {
                    if (row.card_image_path) {
                        const download = document.createElement('button');
                        download.type = 'button';
                        download.textContent = 'Descargar tarjeta vigente';
                        download.onclick = async () => {
                            download.disabled = true;
                            try {
                                const {data: png, error} = await client.storage.from(bucket).download(row.card_image_path);
                                if (error) throw error;
                                const link = document.createElement('a');
                                link.href = URL.createObjectURL(png);
                                link.download = 'GESTOERY-' + row.client_folio + '.png';
                                link.click();
                                setTimeout(() => URL.revokeObjectURL(link.href), 60000);
                            } catch {
                                say('recoveryStatus', 'No se pudo descargar la tarjeta. Actualiza la búsqueda y comprueba su vigencia.', true);
                            } finally {
                                download.disabled = false;
                            }
                        };
                        actions.append(download);
                    }
                    const recover = document.createElement('button');
                    recover.type = 'button';
                    recover.textContent = 'Regenerar tarjeta y reencolar';
                    recover.onclick = async () => {
                        if (!confirm('El QR anterior dejará de servir. ¿Regenerar el pase y volver a ponerlo en la cola del WhatsApp GESTOERY?')) return;
                        if (busy) return;
                        lock(true);
                        recover.disabled = true;
                        try {
                            const {data: pass, error} = await client.rpc('admin_reissue_wash_pass', {p_prefolio: row.prefolio});
                            if (error) throw error;
                            el('folioInput').value = row.prefolio;
                            const cardData = {...row, ...pass, ticket_token: pass.ticket_token};
                            showProspect({...cardData, can_complete: false});
                            try {
                                await uploadCardImage(cardData);
                                currentProspect.card_pending = false;
                                currentCardData.card_pending = false;
                                el('retryCardUpload').hidden = true;
                                say('completionStatus', 'Tarjeta actualizada. El QR anterior quedó invalidado y el PNG volvió a la cola de WhatsApp GESTOERY.');
                            } catch {
                                el('retryCardUpload').hidden = false;
                                say('completionStatus', 'Se renovó el enlace, pero no se pudo adjuntar el PNG. Pulsa «Reintentar envío de tarjeta».', true);
                            }
                            scrollToTop();
                        } catch (error) {
                            say('recoveryStatus', error?.message || 'No se pudo regenerar el pase.', true);
                        } finally {
                            lock(false);
                            recover.disabled = false;
                        }
                    };
                    actions.append(recover);
                }
                item.append(summary, actions);
                el('recoveryResults').append(item);
            }
        } catch (error) {
            say('recoveryStatus', error?.message || 'No se pudo buscar el expediente.', true);
        }
    }

    async function initialize() {
        try {
            if (!client) throw new Error('Supabase no está disponible.');
            const session = await api.getSession();
            if (!session?.user) {
                redirectToSignIn();
                return;
            }
            currentUserId = session.user.id;
            const profile = await api.getProfile();
            if (profile?.user_id !== session.user.id || profile.status !== 'active' || !['owner','admin','gestor','standard'].includes(profile.role)) {
                await client.auth.signOut({scope: 'local'});
                document.body.replaceChildren('Acceso administrativo requerido.');
                return;
            }
            standardFinishUser = profile.role === 'standard';
            if (standardFinishUser) {
                document.body.classList.add('standard-finish');
                el('lookupButton').textContent = 'Procesar folio';
                el('lookupButton').disabled = true;
                el('folioInput').placeholder = 'Escribe el folio PRO';
                el('standardWashActions').hidden = false;
                el('pageIntro').textContent = 'Escribe el folio PRO y pulsa Procesar folio para convertirlo en cliente y emitir su tarjeta de membresía.';
            }
            if (['gestor','standard'].includes(profile.role)) el('recovery').hidden = true;
            client.auth.onAuthStateChange?.((event, sessionNow) => {
                if (event === 'SIGNED_OUT' || (sessionNow && sessionNow.user.id !== currentUserId)) redirectToSignIn();
            });
            el('lookupForm').addEventListener('submit', async event => {
                event.preventDefault();
                await findProspect(el('folioInput').value);
                if (standardFinishUser && currentProspect?.can_complete) await completeCurrent(false);
            });
            el('folioInput').addEventListener('input', event => {
                const input = event.currentTarget;
                input.value = input.value.toUpperCase();
                currentProspect = currentCardData = null;
                el('prospectCard').hidden = true;
                say('lookupStatus', '');
                if (standardFinishUser) el('lookupButton').disabled = !/^PRO[0-9]{8,9}$/.test(input.value);
                if (!standardFinishUser && /^PRO[0-9]{8,9}$/.test(input.value)) findProspect(input.value);
            });
            el('completeSwitch').addEventListener('click', completeCurrent);
            el('downloadCard').addEventListener('click', downloadCard);
            el('retryCardUpload').addEventListener('click', async event => {
                if (!currentCardData || busy) return;
                const button = event.currentTarget;
                lock(true);
                button.disabled = true;
                try {
                    await uploadCardImage(currentCardData);
                    currentProspect.card_pending = false;
                    button.hidden = true;
                    say('completionStatus', 'La tarjeta PNG y la felicitación quedaron en la cola de WhatsApp GESTOERY.');
                } catch (error) {
                    say('completionStatus', error?.message || 'No se pudo adjuntar la tarjeta. Revisa permisos de Storage y vuelve a intentar.', true);
                } finally {
                    lock(false);
                    button.disabled = false;
                }
            });
            el('recoveryForm').addEventListener('submit', event => {
                event.preventDefault();
                const query = el('recoveryInput').value.trim();
                if (query.length < 2) return say('recoveryStatus', 'Escribe al menos dos caracteres para buscar.', true);
                searchRecovery(query);
            });
            const initial = new URLSearchParams(location.search).get('folio');
            if (initial) {
                el('folioInput').value = initial.toUpperCase();
                findProspect(initial);
            } else el('folioInput').focus();
        } catch (error) {
            say('lookupStatus', error?.message || 'No se pudo validar el acceso. Recarga la página para continuar.', true);
        }
    }

    initialize();
})();
