(async () => {
    'use strict';
    if (!await window.dashboardReady) return;
    const client = window.gaSupabase.client;
    const $ = selector => document.querySelector(selector);
    const all = selector => [...document.querySelectorAll(selector)];
    const body = $('#dashboardView tbody');
    const message = $('#folioMessage');
    const exportButton = $('#exportFolios');
    const setExportDisabled = value => { if (exportButton) exportButton.disabled = value; };
    const setMessage = value => { if (message) message.textContent = value; };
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

    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const buttons = all('.folio-range button[data-range]');
    const glass = $('.range-glass');
    let range = '30d', loadedRange = range, revision = 0;

    function positionGlass() {
        const active = buttons.find(button => button.dataset.range === range);
        if (!active.offsetWidth) return;
        glass.style.transform = 'translateX(' + active.offsetLeft + 'px)';
        glass.style.width = active.offsetWidth + 'px';
    }

    function selectRange(value) {
        range = value;
        buttons.forEach(button => button.setAttribute('aria-pressed', button.dataset.range === range));
        positionGlass();
    }

    const observer = new ResizeObserver(positionGlass);
    observer.observe($('.folio-range'));
    buttons.forEach(button => {
        observer.observe(button);
        button.onclick = () => {
            if (button.dataset.range === range) return;
            selectRange(button.dataset.range);
            refresh();
        };
    });
    positionGlass();

    function period(now) {
        const start = new Date(now);
        const size = parseInt(range, 10);
        const hourly = range === '24h', monthly = range === '12m';
        if (hourly) start.setTime(now.getTime() - 86400000);
        else {
            start.setHours(0,0,0,0);
            if (monthly) start.setMonth(now.getMonth()-11, 1);
            else start.setDate(now.getDate()-size+1);
        }
        const dates = Array.from({length:size}, (_,i) => {
            const date = new Date(start);
            if (hourly) date.setTime(start.getTime()+i*3600000);
            else if (monthly) date.setMonth(start.getMonth()+i);
            else date.setDate(start.getDate()+i);
            return date;
        });
        const format = hourly ? {hour:'2-digit',minute:'2-digit',hourCycle:'h23'}
            : monthly ? {month:'short',year:'2-digit'} : {day:'numeric',month:'short'};
        return {start, dates, format, unit: hourly ? 'hora' : monthly ? 'mes' : 'día'};
    }

    // Keep the displayed frame as the origin even when a second query finishes mid-animation.
    // Share every vertex across periods so switching to fewer bins never drops a peak mid-slide.
    const positions = [...new Set(buttons.flatMap(button => {
        const count = parseInt(button.dataset.range, 10);
        return Array.from({length:count}, (_,i) => i/(count-1));
    }))].sort((a,b) => a-b);
    let frame, current = {values:Array(13).fill(0), line:positions.map(() => 110)};
    function animateMetrics({dates, format, unit}, redeemedCount) {
        const done = records.filter(r => r.status === 'concluido');
        const totals = [0,0,0,0], bins = dates.map(() => 0);
        for (const item of records) {
            const service = item.service_interest;
            totals[/placa/i.test(service) ? 0 : /licencia/i.test(service) ? 1 : /permiso/i.test(service) ? 2 : 3]++;
            const time = Date.parse(item.created_at);
            const index = dates.findLastIndex(date => time >= date);
            if (index >= 0) bins[index]++;
        }
        const percentages = totals.map(n => n*100/(records.length || 1));
        const target = [records.length, records.filter(r => r.status === 'en_proceso').length,
            done.length, redeemedCount, done.reduce((sum,r) => sum+Number(r.commission_mxn),0),
            ...totals, ...percentages];
        const peak = Math.max(1,...bins);
        const line = positions.map(position => {
            const x = position*(bins.length-1);
            const a = bins[Math.floor(x)], b = bins[Math.ceil(x)];
            return 110-(a+(b-a)*(x%1))*90/peak;
        });
        const plot = '.charts-grid .chart-card:last-child ';
        $(plot+'h3').textContent = 'Registros por ' + unit;
        all(plot+'.chart-date-labels span').forEach((label,i) => {
            label.textContent = dates[Math.round(i*(dates.length-1)/3)].toLocaleString('es-MX',format);
        });
        const paths = all(plot+'svg path'), dot = $(plot+'svg circle');
        const numbers = all('#dashboardView .kpi-num'), commission = $('.kpi-sub-pill');
        const circles = all('.donut-wrap circle[stroke-dasharray]');
        const legend = all('.legend-row'), total = $('.donut-wrap text');
        cancelAnimationFrame(frame);
        const from = current;
        const start = performance.now();
        function draw(now) {
            const t = reduced.matches ? 1 : Math.min(1,Math.max(0,(now-start)/600));
            const progress = 1-(1-t)**4;
            const mix = (a,b) => t === 1 ? b : a+(b-a)*progress;
            const values = target.map((n,i) => mix(from.values[i],n));
            const heights = line.map((n,i) => mix(from.line[i],n));
            current = {values,line:heights};
            numbers.forEach((el,i) => el.textContent = Math.round(values[i]));
            commission.textContent = money(Math.round(values[4]*100)/100)+' en comisiones';
            total.textContent = Math.round(values[0]);
            let offset = 25;
            circles.forEach((circle,i) => {
                const percent = values[9+i];
                circle.setAttribute('stroke-dasharray', percent+' '+(100-percent));
                circle.setAttribute('stroke-dashoffset',offset);
                offset -= percent;
                legend[i].lastElementChild.textContent = Math.round(percent)+'% ('+Math.round(values[5+i])+')';
            });
            const path = 'M'+heights.map((y,i) => (20+378*positions[i])+' '+y).join(' L');
            paths[0].setAttribute('d',path+' L398 112 L20 112 Z');
            paths[1].setAttribute('d',path);
            dot.setAttribute('cy',heights.at(-1));
            if (t < 1) frame = requestAnimationFrame(draw);
        }
        draw(start);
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
        setExportDisabled(range !== loadedRange || !visible.length);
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
        const request = ++revision;
        setExportDisabled(true);
        setMessage('Consultando folios…');
        try {
            const windowPeriod = period(new Date());
            const {start} = windowPeriod;
            const rows = [];
            for (;;) {
                const { data, error } = await client.from('referral_folios')
                    .select('id,prefolio,folio,created_at,client_name,client_phone,service_interest,status,commission_mxn,redeemed_at,expires_at,completed_at')
                    .gte('created_at',start.toISOString()).order('created_at',{ascending:false}).order('id')
                    .range(rows.length, rows.length+499);
                if (request !== revision) return;
                if (error) throw error;
                rows.push(...data);
                if (data.length < 500) break;
            }
            const {count:redeemedCount,error:redeemedError} = await client.from('referral_folios')
                .select('id',{count:'exact',head:true})
                .gte('redeemed_at',start.toISOString()).lt('redeemed_at',new Date().toISOString());
            if (redeemedError) throw redeemedError;
            const ids = rows.filter(r => r.completed_at && r.status === 'concluido').map(r => r.id);
            const deliveries = new Map();
            for (let i=0; i<ids.length; i+=50) {
                const {data,error} = await client.from('wash_delivery').select('folio_id,delivery_status')
                    .in('folio_id',ids.slice(i,i+50));
                if (request !== revision) return;
                if (error) throw error;
                for (const d of data) deliveries.set(d.folio_id,d.delivery_status);
            }
            records = rows.map(r => ({...r,delivery_status:deliveries.get(r.id)}));
            loadedRange = range;
            animateMetrics(windowPeriod,redeemedCount || 0);
            $('.charts-grid').style.display = '';
            render();
            setMessage('');
        } catch {
            if (request !== revision) return;
            selectRange(loadedRange);
            setExportDisabled(!visible.length);
            setMessage('No se pudieron actualizar los folios. Vuelve a abrir Dashboard para reintentar.');
        }
    }

    filters.forEach((button,i) => button.onclick = () => { filter = i; render(); });
    $('#navDashboard').addEventListener('click',refresh);
    search.oninput = () => {
        if (search.disabled) return;
        if ($('#navDashboard').classList.contains('active')) render();
    };
    document.addEventListener('keydown',event => {
        if (search.disabled) return;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            search.focus();
        }
    });
    if (exportButton) exportButton.onclick = () => {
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
    $('.actions-row .act-blue')?.addEventListener('click', () => dialog.showModal());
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
