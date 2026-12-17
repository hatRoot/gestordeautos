(async () => {
    'use strict';
    if (!await window.dashboardReady) return;
    const client = window.gaSupabase.client;
    const $ = selector => document.querySelector(selector);
    const all = selector => [...document.querySelectorAll(selector)];
    const body = $('#dashboardView tbody');
    const message = $('#folioMessage');
    const search = $('.search-box input');
    const dialog = $('#newFolioDialog');
    const form = $('#newFolioForm');
    const filters = all('.f-pill').filter(el => el.closest('#dashboardView'));
    const labels = ['Todos', 'En trámite', 'Concluidos'];
    const statuses = { generado:'Generado', contactado:'Contactado', en_proceso:'En trámite',
        concluido:'Concluido', no_concretado:'No concretado' };
    const delivery = {accepted:'Aceptado por WhatsApp',sent:'Enviado',delivered:'Entregado',
        read:'Leído',failed:'Envío fallido',unknown:'Envío sin confirmar'};
    function washStatus(r) {
        if (r.redeemed_at) return 'Canjeado';
        if (r.expires_at && Date.parse(r.expires_at) <= Date.now()) return 'Vencido';
        if (r.status !== 'concluido') return 'Pendiente';
        return delivery[r.delivery_status] || (r.completed_at ? 'En cola de envío' : 'Histórico');
    }
    const money = amount => '$' + amount.toLocaleString('es-MX');
    let records = [], visible = [], filter = 0;

    function charts() {
        const totals = [0, 0, 0, 0];
        const days = Array(30).fill(0);
        const today = new Date();
        const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
        for (const item of records) {
            const service = item.service_interest;
            totals[/placa/i.test(service) ? 0 : /licencia/i.test(service) ? 1 : /permiso/i.test(service) ? 2 : 3]++;
            const index = 29 - day(today) + day(new Date(item.created_at));
            if (index >= 0 && index < 30) days[index]++;
        }
        let offset = 25;
        const legend = all('.legend-row');
        all('.donut-wrap circle[stroke-dasharray]').forEach((circle, i) => {
            const percent = totals[i] * 100 / (records.length || 1);
            circle.setAttribute('stroke-dasharray', percent + ' ' + (100 - percent));
            circle.setAttribute('stroke-dashoffset', offset);
            offset -= percent;
            legend[i].lastElementChild.textContent = Math.round(percent) + '% (' + totals[i] + ')';
        });
        $('.donut-wrap text').textContent = records.length;
        const peak = Math.max(1, ...days);
        const points = days.map((n,i) => (20 + 13*i) + ' ' + (110 - n*90/peak));
        const plot = '.charts-grid .chart-card:last-child svg ';
        all(plot+'path').forEach((path,i) => path.setAttribute('d', 'M'+points.join(' L')+(i ? '' : ' L397 112 L20 112 Z')));
        $(plot+'circle').setAttribute('cy',110-days[29]*90/peak);
        all(plot+'text').forEach((text,i) => {
            const date = new Date(today);
            date.setDate(today.getDate()-[29,19,10,0][i]);
            text.textContent = date.toLocaleDateString('es-MX',{day:'numeric',month:'short'});
        });
    }

    function render() {
        const query = search.value.trim().toLowerCase();
        const matches = records.filter(r => [r.folio,r.prefolio,r.client_name,r.client_phone,r.service_interest]
            .some(value => value?.toLowerCase().includes(query)));
        const groups = [matches, ...['en_proceso','concluido'].map(status => matches.filter(r => r.status === status))];
        filters.forEach((button,i) => {
            button.classList.toggle('active', i === filter);
            button.textContent = labels[i] + ' (' + groups[i].length + ')';
        });
        visible = groups[filter];
        $('#exportFolios').disabled = !visible.length;
        body.replaceChildren();
        if (!visible.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 8;
            cell.textContent = 'Sin folios para esta selección.';
        }
        for (const r of visible) {
            const row = body.insertRow();
            const done = r.status === 'concluido';
            const converted = r.prefolio && r.prefolio !== r.folio;
            const reference = converted ? r.folio + ' · ' + r.prefolio : r.folio;
            const values = [reference,new Date(r.created_at).toLocaleDateString('es-MX'),r.client_name,
                r.service_interest,statuses[r.status],washStatus(r),
                money(done ? r.commission_mxn : 0)];
            for (const value of values) row.insertCell().textContent = value;
            row.cells[0].className = 'folio-cell';
            const phone = (r.client_phone || '').replace(/\D/g,'');
            const cell = row.insertCell();
            if (!phone) { cell.textContent = 'Sin teléfono'; continue; }
            const label = r.folio.startsWith('PRO') ? 'prefolio' : 'folio';
            const link = document.createElement('a');
            link.href = 'https://wa.me/' + (phone.length === 10 ? '52' : '') + phone +
                '?text=' + encodeURIComponent('Hola, te contacto sobre tu trámite de ' + r.service_interest + ', ' + label + ' *' + r.folio + '*.');
            link.textContent = 'WhatsApp';
            link.style.color = '#25D366';
            link.target = '_blank';
            cell.append(link);
        }
    }

    async function refresh() {
        message.textContent = 'Consultando folios…';
        try {
            const start = new Date();
            start.setDate(start.getDate()-29);
            start.setHours(0,0,0,0);
            const rows = [];
            for (;;) {
                const { data, error } = await client.from('referral_folios')
                    .select('id,prefolio,folio,created_at,client_name,client_phone,service_interest,status,commission_mxn,redeemed_at,expires_at,completed_at')
                    .gte('created_at',start.toISOString()).order('created_at',{ascending:false}).order('id')
                    .range(rows.length, rows.length+499);
                if (error) throw error;
                rows.push(...data);
                if (data.length < 500) break;
            }
            const ids = rows.filter(r => r.completed_at && r.status === 'concluido').map(r => r.id);
            const deliveries = new Map();
            for (let i=0; i<ids.length; i+=50) {
                const {data,error} = await client.from('wash_delivery').select('folio_id,delivery_status')
                    .in('folio_id',ids.slice(i,i+50));
                if (error) throw error;
                for (const d of data) deliveries.set(d.folio_id,d.delivery_status);
            }
            records = rows.map(r => ({...r,delivery_status:deliveries.get(r.id)}));
            const done = records.filter(r => r.status === 'concluido');
            const counts = [records.length,records.filter(r => r.status === 'en_proceso').length,done.length,done.length];
            all('.kpi-num').forEach((el,i) => el.textContent = counts[i]);
            $('.kpi-sub-pill').textContent = money(done.reduce((sum,r) => sum+r.commission_mxn,0))+' en comisiones';
            charts();
            $('.charts-grid').style.display = '';
            render();
            message.textContent = '';
        } catch {
            message.textContent = 'No se pudieron actualizar los folios. Vuelve a abrir Dashboard para reintentar.';
        }
    }

    filters.forEach((button,i) => button.onclick = () => { filter = i; render(); });
    $('#navDashboard').addEventListener('click',refresh);
    $('#openProfile').onclick = () => $('#navConfig').click();
    search.oninput = () => {
        if (!$('#navDashboard').classList.contains('active')) $('#navDashboard').click();
        render();
    };
    document.addEventListener('keydown',event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            search.focus();
        }
    });
    $('#exportFolios').onclick = () => {
        const rows = all('#dashboardView table tr').map(row => [...row.cells].slice(0,7).map(cell => {
            const value = cell.textContent.replace(/^\s*[=+@-]/, match => "'" + match);
            return '"' + value.replaceAll('"','""') + '"';
        }).join(','));
        const link = document.createElement('a');
        link.download = 'folios.csv';
        link.href = URL.createObjectURL(new Blob(['\uFEFF'+rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),1000);
    };
    $('.actions-row .act-blue').onclick = () => dialog.showModal();
    form.querySelector('[type=button]').onclick = () => dialog.close();
    let pending;
    form.onsubmit = async event => {
        event.preventDefault();
        const submit = form.querySelector('[type=submit]');
        if (submit.disabled) return;
        submit.disabled = true;
        const alert = form.querySelector('p');
        alert.textContent = '';
        try {
            const fields = {
                p_client_phone:form.elements.phone.value.trim(),
                p_partner_code:form.elements.partner.value.trim().toUpperCase(),
                p_client_name:form.elements.client.value.trim(),
                p_service:form.elements.service.value.trim()
            };
            const key = JSON.stringify(fields);
            if (pending?.key !== key) pending = {key,id:crypto.randomUUID()};
            const {data,error} = await client.rpc('create_qr_prospect',{...fields,p_request_id:pending.id});
            if (error || !data?.ok || !data.folio) throw new Error();
            dialog.close();
            pending = null;
            form.reset();
            filter = 0;
            search.value = '';
            await refresh();
            message.textContent = 'Prefolio creado: ' + data.folio + '. ' + message.textContent;
        } catch {
            alert.textContent = 'No se pudo confirmar el prefolio. Revisa la lista y el código de socio antes de reintentar.';
        } finally {
            submit.disabled = false;
        }
    };
    refresh();
})();
