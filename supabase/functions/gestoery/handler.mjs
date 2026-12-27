const encoder = new TextEncoder();
const response = (status, body = '') => new Response(body, {status});
const reference = /\bPRO[0-9]{8,9}\b/gi;
const deliveryStates = ['accepted', 'sent', 'delivered', 'read', 'failed'];

async function validSignature(secret, signature, payload) {
    if (!secret || !/^sha256=[0-9a-f]{64}$/i.test(signature || '')) return false;
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
        {name:'HMAC', hash:'SHA-256'}, false, ['verify']);
    const bytes = Uint8Array.from(signature.slice(7).match(/../g), h => parseInt(h, 16));
    return crypto.subtle.verify('HMAC', key, bytes, encoder.encode(payload));
}

export function createHandler(env, request = fetch) {
    async function db(path, body, method = body ? 'POST' : 'GET') {
        const key = env('SUPABASE_SERVICE_ROLE_KEY');
        if (!key || !env('SUPABASE_URL')) throw new Error('config');
        const result = await request(env('SUPABASE_URL') + '/rest/v1/' + path, {
            method, headers:{apikey:key, Authorization:'Bearer '+key,
                'Content-Type':'application/json', Prefer:'return=representation'},
            body:body && JSON.stringify(body), signal:AbortSignal.timeout(9000)
        });
        if (!result.ok) throw new Error('database');
        return result.json();
    }

    const record = (source, id, ref, kind, phone = null) => db('rpc/record_wash_event', {
        p_source:source, p_event_id:id, p_reference:ref, p_kind:kind, p_phone:phone
    });

    async function signCard(path) {
        const base = env('SUPABASE_URL');
        const key = env('SUPABASE_SERVICE_ROLE_KEY');
        if (!base || !key || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.png$/.test(path || '')) throw new Error('card-config');
        const result = await request(base + '/storage/v1/object/sign/gestoery-client-cards-private/' + path, {
            method:'POST', headers:{apikey:key, Authorization:'Bearer '+key, 'Content-Type':'application/json'},
            body:JSON.stringify({expiresIn:86400}), signal:AbortSignal.timeout(9000)
        });
        if (!result.ok) throw new Error('card-sign');
        const signed = (await result.json()).signedURL;
        if (!signed) throw new Error('card-sign');
        return signed.startsWith('http') ? signed : base + '/storage/v1' + signed;
    }

    async function receiveMeta(payload) {
        if (payload.object !== 'whatsapp_business_account' || !env('WA_PHONE_ID')) return response(400);
        let retry = false;
        for (const entry of payload.entry || []) {
            for (const change of entry.changes || []) {
                const value = change.value;
                if (change.field !== 'messages' || value?.metadata?.phone_number_id !== env('WA_PHONE_ID')) continue;
                for (const message of value.messages || []) {
                    if (message.type !== 'text' || !message.id) continue;
                    const refs = message.text?.body?.match(reference);
                    const sender = /^521?(\d{10})$/.exec(message.from);
                    if (!sender || refs?.length !== 1) continue;
                    // El texto del chat nunca autoriza un pago, cierre ni canje.
                    await record('meta', message.id, refs[0].toUpperCase(), 'whatsapp', sender[1]);
                }
                for (const status of value.statuses || []) {
                    const index = deliveryStates.indexOf(status.status);
                    if (!status.id || index < 1) continue;
                    const prior = deliveryStates.slice(0, Math.min(index, 3));
                    if (status.status === 'failed') prior.splice(2);
                    const match = 'wash_outbox?select=id&provider_id=eq.' + encodeURIComponent(status.id);
                    const update = () => db(match + '&delivery_status=in.(' + prior.join(',') + ')',
                        {delivery_status:status.status}, 'PATCH');
                    if ((await update()).length) continue;
                    // El acuse puede llegar mientras dispatch aún guarda el ID de Meta.
                    const recipient = /^521?(\d{10})$/.exec(status.recipient_id);
                    const phone = recipient ? '&phone=eq.52' + recipient[1] : '';
                    const pending = await db('wash_outbox?select=id&provider_id=is.null&last_error=is.null' + phone +
                        '&locked_until=gt.' + encodeURIComponent(new Date().toISOString()) + '&limit=1');
                    if (!(await update()).length && pending.length && !(await db(match)).length) retry = true;
                }
            }
        }
        return retry ? response(503) : response(200, 'ok');
    }

    async function dispatch() {
        const id = env('WA_PHONE_ID'), version = env('WA_GRAPH_VERSION');
        if (!/^\d+$/.test(id) || !/^v\d+\.\d+$/.test(version) || !env('WA_TOKEN') ||
            !env('WA_TEMPLATE') || !env('WA_LANGUAGE')) return response(503);
        const due = 'sent_at=is.null&attempts=lt.5&or=(locked_until.is.null,locked_until.lt.' +
            encodeURIComponent(new Date().toISOString()) + ')' +
            (env('WA_CARD_TEMPLATE') ? '&or=(card_image_required.eq.false,card_image_path.not.is.null)' : '&card_image_required=eq.false');
        const rows = await db('wash_outbox?select=id,attempts,card_image_path,card_image_required&' + due + '&order=created_at.asc&limit=5');
        for (const row of rows) {
            if (row.card_image_required && (!row.card_image_path || !env('WA_CARD_TEMPLATE'))) continue;
            const path = 'wash_outbox?id=eq.' + row.id;
            const attempts = row.attempts + 1;
            // Compare-and-set: un solo trabajador puede reservar esta versión de la fila.
            const [job] = await db(path + '&attempts=eq.' + row.attempts + '&' + due, {
                locked_until:new Date(Date.now() + 120000).toISOString(), attempts, last_error:null
            }, 'PATCH');
            if (!job) continue;
            let update;
            try {
                const components = [];
                let templateName = env('WA_TEMPLATE');
                if (job.card_image_required) {
                    templateName = env('WA_CARD_TEMPLATE');
                    components.push({type:'header', parameters:[{type:'image', image:{link:await signCard(job.card_image_path)}}]});
                }
                const bodyValues = job.card_image_required
                    ? [job.client_name, job.folio,
                        new Intl.DateTimeFormat('es-MX',{timeZone:'America/Mexico_City',dateStyle:'long'}).format(new Date(job.expires_at)),
                        job.promo_terms || 'Consulta vigencia y mecánica en tu pase.']
                    : [job.client_name, job.folio];
                components.push({type:'body', parameters:bodyValues.map(text => ({type:'text', text:String(text)}))});
                components.push({type:'button', sub_type:'url', index:'0', parameters:[{type:'text', text:job.token}]});
                const payload = {messaging_product:'whatsapp', to:job.phone, type:'template',
                    template:{name:templateName, language:{code:env('WA_LANGUAGE')}, components}};
                const result = await request('https://graph.facebook.com/' + version + '/' + id + '/messages', {
                    method:'POST', headers:{Authorization:'Bearer '+env('WA_TOKEN'),'Content-Type':'application/json'},
                    body:JSON.stringify(payload), signal:AbortSignal.timeout(10000)
                });
                const providerId = result.ok && (await result.json()).messages?.[0]?.id;
                if (providerId) {
                    update = {sent_at:new Date().toISOString(),provider_id:providerId, delivery_status:'accepted',
                        locked_until:null,last_error:null};
                } else {
                    update = {last_error:'HTTP '+result.status, delivery_status:'failed'};
                }
            } catch {
                update = {last_error:'Respuesta no confirmada',delivery_status:'unknown'};
            }
            // Reenviar el mismo enlace nunca crea otro pase.
            if (!update.sent_at) update.locked_until = new Date(Date.now()+60000*2**attempts).toISOString();
            await db(path + '&attempts=eq.' + attempts, update, 'PATCH');
        }
        return response(200, 'ok');
    }

    return async req => {
        const url = new URL(req.url);
        const route = url.pathname.split('/').pop();
        if (route === 'meta' && req.method === 'GET') {
            const q = url.searchParams;
            return env('WA_VERIFY_TOKEN') && q.get('hub.mode') === 'subscribe' &&
                q.get('hub.verify_token') === env('WA_VERIFY_TOKEN')
                ? response(200,q.get('hub.challenge')) : response(403);
        }
        if (req.method !== 'POST') return response(405);
        try {
            if (route === 'dispatch') {
                const key = env('DISPATCH_SECRET');
                if (!key || req.headers.get('authorization') !== 'Bearer '+key) return response(403);
                return await dispatch();
            }
            if (!['meta','billing','fulfillment'].includes(route)) return response(404);
            const raw = await req.text();
            if (raw.length > 1000000) return response(413);
            const meta = route === 'meta';
            const timestamp = req.headers.get('x-event-time');
            if (!meta && (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now()/1000 - Number(timestamp)) > 300)) return response(403);
            const secret = env(meta ? 'WA_APP_SECRET' : route.toUpperCase()+'_SECRET');
            if (!await validSignature(secret, req.headers.get(meta ? 'x-hub-signature-256' : 'x-signature'),
                meta ? raw : timestamp + '.' + raw)) return response(403);
            let data;
            try { data = JSON.parse(raw); } catch { return response(400); }
            if (meta) return await receiveMeta(data);
            const kind = route === 'billing' ? 'paid' : 'completed';
            if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(data?.id || '') || typeof data.id !== 'string' ||
                !/^PRO\d{8,9}$/.test(data.prefolio) || data.kind !== kind) return response(400);
            const result = await record(route,data.id,data.prefolio,kind);
            return response(result.ok ? 200 : 409, JSON.stringify(result));
        } catch {
            return response(503, 'Servicio no disponible');
        }
    };
}
