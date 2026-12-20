(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const pane = byId('recoveryPane');
    const login = byId('loginPane');
    const open = byId('recoverPassword');
    if (open.hidden) return;

    pane.innerHTML = `
        <h1>Recuperar contraseña</h1>
        <form id="recoveryStart">
            <label for="recoveryChannel">Recibir código por</label>
            <select id="recoveryChannel">
                <option value="email">Correo electrónico</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">SMS</option>
            </select>
            <label id="contactLabel" for="recoveryContact">Correo electrónico</label>
            <input id="recoveryContact" required maxlength="254">
            <button type="submit">Enviar código</button>
        </form>
        <form id="recoveryFinish" hidden>
            <p>Si los datos corresponden a una cuenta habilitada, recibirás un código por el medio elegido.</p>
            <label for="recoveryCode">Código de verificación</label>
            <input id="recoveryCode" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" maxlength="10">
            <label for="recoveryPassword">Nueva contraseña <span>(12 a 64 caracteres)</span></label>
            <input id="recoveryPassword" type="password" autocomplete="new-password" required>
            <button type="submit">Guardar contraseña</button>
        </form>
        <button type="button" id="recoveryBack">Volver al inicio de sesión</button>`;

    const start = byId('recoveryStart');
    const finish = byId('recoveryFinish');
    const channel = byId('recoveryChannel');
    const contact = byId('recoveryContact');
    const code = byId('recoveryCode');
    const password = byId('recoveryPassword');
    let request = null;
    let generation = 0;

    function configureContact() {
        const email = channel.value === 'email';
        byId('contactLabel').textContent = email ? 'Correo electrónico' : 'Teléfono con indicativo de país';
        contact.type = contact.autocomplete = email ? 'email' : 'tel';
        contact.value = email ? '' : '+52';
    }
    channel.onchange = configureContact;

    function close() {
        generation++;
        request = null;
        channel.disabled = contact.disabled = false;
        start.querySelector('button').disabled = finish.querySelector('button').disabled = false;
        start.reset();
        finish.reset();
        start.hidden = false;
        finish.hidden = pane.hidden = true;
        login.hidden = false;
        window.showAlert('', '');
        open.focus();
    }
    byId('recoveryBack').onclick = close;
    window.addEventListener('pagehide', () => { if (!pane.hidden) close(); });
    open.onclick = () => {
        const user = byId('username').value.trim();
        byId('password').value = '';
        if (user.toLowerCase() === 'root') {
            window.showAlert('La recuperación de contraseña no está disponible para root.', 'error');
            return;
        }
        window.showAlert('', '');
        login.hidden = true;
        pane.hidden = false;
        configureContact();
        if (user.includes('@')) contact.value = user;
        channel.focus();
    };

    async function send(form, body) {
        const current = generation;
        const submit = form.querySelector('button');
        if (submit.disabled || pane.hidden || form.hidden) return;
        submit.disabled = channel.disabled = contact.disabled = true;
        window.showAlert('Procesando…', '');
        try {
            const {data, error} = await window.gaSupabase.client.functions.invoke('recover-password', {body});
            if (current !== generation) return;
            if (error || data?.ok !== true) throw new Error();
            if (form === start) {
                request = body;
                window.showAlert('', '');
                start.hidden = true;
                finish.hidden = false;
                code.focus();
            } else {
                close();
                window.showAlert('Contraseña actualizada. Inicia sesión con tu nueva contraseña.', 'success');
                byId('username').focus();
            }
        } catch {
            if (current !== generation) return;
            window.showAlert(form === start ? 'No se pudo enviar la solicitud. Intenta de nuevo.' :
                'No se pudo actualizar la contraseña. Revisa el código o solicita otro.', 'error');
        } finally {
            if (current === generation) submit.disabled = channel.disabled = contact.disabled = false;
        }
    }

    start.onsubmit = event => {
        event.preventDefault();
        const email = channel.value === 'email';
        const value = email ? contact.value.trim() : contact.value.replace(/[\s().-]/g, '');
        if (!email && !/^\+[1-9]\d{7,14}$/.test(value)) {
            window.showAlert('Escribe el número completo con el indicativo de país, por ejemplo +52 seguido de 10 dígitos.', 'error');
            contact.focus();
            return;
        }
        send(start, {action: 'start', channel: channel.value, contact: value});
    };

    finish.onsubmit = event => {
        event.preventDefault();
        if (!request || !/^[0-9]{6,10}$/.test(code.value)) return;
        const value = password.value;
        const length = Array.from(value).length;
        if (length < 12 || length > 64 || new TextEncoder().encode(value).length > 72) {
            window.showAlert('Usa entre 12 y 64 caracteres y un máximo de 72 bytes. Algunos símbolos ocupan varios bytes.', 'error');
            password.focus();
            return;
        }
        send(finish, {...request, action: 'finish', code: code.value, password: value});
        password.value = code.value = '';
    };
})();
