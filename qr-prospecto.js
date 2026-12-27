// El prefolio solo se confirma tras la respuesta de la base. Nunca usar folios de demostración.
(() => {
    const form = document.getElementById('leadForm');
    const phone = document.getElementById('leadPhone');
    const name = document.getElementById('leadName');
    const service = document.getElementById('leadService');
    const submit = document.getElementById('leadSubmit');
    const label = submit.querySelector('span');
    const status = document.getElementById('leadStatus');
    const partner = (new URLSearchParams(location.search).get('c') ?? 'AL1').trim().toUpperCase();
    let pending;
    const receipt = document.getElementById('receipt');
    const title = document.getElementById('receiptTitle');
    const chat = document.getElementById('continueChat');
    let redirect;
    function cancelRedirect() {
        clearTimeout(redirect);
    }
    chat.addEventListener('click', cancelRedirect);
    window.addEventListener('pagehide', cancelRedirect);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) cancelRedirect();
    });
    document.getElementById('menuToggle').addEventListener('click', cancelRedirect);
    submit.disabled = false;

    form.addEventListener('input', event => {
        event.target.setCustomValidity('');
        status.textContent = '';
        label.textContent = 'Enviar por WhatsApp';
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        const number = phone.value.trim().replace(/[\s().-]/g, '').replace(/^\+?52(?=\d{10}$)/, '');
        const client = name.value.trim().replace(/\s+/g, ' ');
        phone.setCustomValidity(/^\d{10}$/.test(number) ? '' : 'Ingresa los 10 dígitos de tu WhatsApp.');
        name.setCustomValidity(client.length >= 2 && /[a-záéíóúüñ]/i.test(client) ? '' : 'Escribe tu nombre.');
        if (!form.reportValidity()) return;

        const fields = {
            p_partner_code: partner,
            p_client_phone: number,
            p_client_name: client,
            p_service: service.value
        };
        const fingerprint = JSON.stringify(fields);
        const controls = [phone, name, service, submit];
        controls.forEach(el => el.disabled = true);
        label.textContent = 'Generando tu prefolio…';
        status.textContent = '';
        showScreen(receipt);
        title.focus({ preventScroll: true });
        await wait(260);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
            if (pending?.fingerprint !== fingerprint) {
                pending = { fingerprint, id: crypto.randomUUID() };
            }
            const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/create_qr_prospect', {
                method: 'POST',
                headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...fields, p_request_id: pending.id }),
                signal: controller.signal
            });
            const result = await response.json();
            if (!response.ok || !result.ok || !result.folio) {
                if (result.code === 'P1001') status.textContent = 'Se agotaron los folios de hoy. Vuelve a intentarlo mañana, a partir de la medianoche de Ciudad de México.';
                else if (result.code === 'P0001') status.textContent = 'No se pudo validar el autolavado. Revisa el código QR.';
                throw new Error('Prefolio no confirmado');
            }
            // Un envío nuevo con los mismos datos debe pedir un folio nuevo;
            // el mismo id solo se conserva para reintentar una respuesta incierta.
            pending = undefined;
            const message = [
                '¡Hola, GESTOERY! Soy ' + client + '.',
                'Quiero cotizar hoy este trámite: ' + service.value + '.',
                'Mi prefolio es *' + result.folio + '*.',
                '¿Me ayudan con los requisitos y el costo?'
            ].join('\n');
            chat.href = 'https://wa.me/525522917267?text=' + encodeURIComponent(message);
            document.getElementById('leadFolio').textContent = result.folio;
            title.textContent = '¡Solicitud registrada!';
            receipt.classList.add('confirmed');
            // Conservar el enlace manual al volver de la app o si el navegador bloquea el salto.
            if (!document.hidden && document.getElementById('menu').hidden) {
                redirect = setTimeout(() => location.assign(chat.href), 3000);
            }
        } catch {
            controls.forEach(el => el.disabled = false);
            label.textContent = 'Reintentar por WhatsApp';
            if (!status.textContent) status.textContent = 'No pudimos confirmar tu prefolio. Conservamos tus datos en esta pantalla para reintentar.';
            showScreen(document.getElementById('promo'));
            submit.focus({ preventScroll: true });
        } finally {
            clearTimeout(timer);
        }
    });
})();
