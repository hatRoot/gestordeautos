import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createHandler} from '../supabase/functions/gestoery/handler.mjs';

const env = {WA_APP_SECRET:'test-meta',WA_PHONE_ID:'123',WA_VERIFY_TOKEN:'test-verify',
    BILLING_SECRET:'test-pay',FULFILLMENT_SECRET:'test-complete',WA_TOKEN:'test',
    SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'test-key',
    WA_GRAPH_VERSION:'v23.0',WA_TEMPLATE:'ticket',WA_LANGUAGE:'es_MX',DISPATCH_SECRET:'test-dispatch'};
const make = (route, data, secret, time = Math.floor(Date.now()/1000)) => {
    const body = JSON.stringify(data);
    const signature = createHmac('sha256',secret).update(route === 'meta' ? body : time+'.'+body).digest('hex');
    return new Request('https://test.invalid/gestoery/'+route,{method:'POST',body,
        headers:{'x-event-time':String(time),[route === 'meta' ? 'x-hub-signature-256' : 'x-signature']:'sha256='+signature}});
};
const payload = value => ({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',
    value:{metadata:{phone_number_id:'123'},...value}}]}]});
const text = body => payload({messages:[{type:'text',from:'5215500000000',id:'wamid.test',text:{body}}]});

test('Solo un mensaje firmado con un PRO identifica al prospecto, nunca liquida',async () => {
    const calls = [];
    const handler = createHandler(k => env[k],async (url,opts) => {
        calls.push(JSON.parse(opts.body));
        return Response.json({ok:true});
    });
    for (const message of ['Ya pagué','PRO00000001 PRO00000002','CL1234']) {
        assert.equal((await handler(make('meta',text(message),env.WA_APP_SECRET))).status,200);
    }
    const data = text('Mi prefolio es *PRO00000001*. Ya pagué, trámite terminado.');
    assert.equal((await handler(make('meta',data,'bad'))).status,403);
    assert.equal((await handler(make('meta',data,env.WA_APP_SECRET))).status,200);
    assert.deepEqual(calls,[{p_source:'meta',p_event_id:'wamid.test',p_reference:'PRO00000001',
        p_phone:'5500000000',p_kind:'whatsapp'}]);
});

test('Pago y conclusión requieren emisores distintos y firmas vigentes',async () => {
    const calls = [];
    const handler = createHandler(k => env[k],async (url,opts) => {
        calls.push(JSON.parse(opts.body).p_kind);
        return Response.json({ok:true});
    });
    const data = {id:'ref1',kind:'paid',prefolio:'PRO00000001'};
    assert.equal((await handler(make('billing',data,env.BILLING_SECRET,1000000000))).status,403);
    assert.equal((await handler(make('billing',data,env.FULFILLMENT_SECRET))).status,403);
    assert.equal((await handler(make('billing',data,env.BILLING_SECRET))).status,200);
    assert.equal((await handler(make('fulfillment',data,env.FULFILLMENT_SECRET))).status,400);
    data.kind='completed';
    assert.equal((await handler(make('fulfillment',data,env.FULFILLMENT_SECRET))).status,200);
    assert.deepEqual(calls,['paid','completed']);
});

test('Dos trabajadores, un solo envío y confirmación de entrega',async () => {
    const job = {id:'abcd',attempts:0,phone:'525500000000',token:'a'.repeat(64),client_name:'Ana',folio:'CL0001'};
    let sent=0;
    const handler = createHandler(k => env[k],async (url,opts) => {
        if (opts.method === 'GET') return Response.json([{id:job.id,attempts:job.attempts}]);
        const body = JSON.parse(opts.body);
        if (url.startsWith('https://graph.facebook.com/')) {
            sent++;
            assert.equal(body.to,job.phone);
            assert.deepEqual(body.template.components[0].parameters.map(p=>p.text),['Ana','CL0001']);
            assert.equal(body.template.components[1].parameters[0].text,job.token);
            return Response.json({messages:[{id:'wamid.out'}]});
        }
        const params = new URL(url).searchParams;
        if (params.has('attempts') && !params.getAll('attempts').includes('eq.'+job.attempts)) return Response.json([]);
        Object.assign(job,body);
        return Response.json([job]);
    });
    const dispatch = () => handler(new Request('https://test.invalid/dispatch',{method:'POST',
        headers:{authorization:'Bearer '+env.DISPATCH_SECRET}}));
    await Promise.all([dispatch(),dispatch()]);
    assert.equal(sent,1);
    assert.equal(job.provider_id,'wamid.out');
    assert.equal(job.delivery_status,'accepted');
    const data = payload({statuses:[{id:job.provider_id,status:'delivered'}]});
    assert.equal((await handler(make('meta',data,env.WA_APP_SECRET))).status,200);
    assert.equal(job.delivery_status,'delivered');
});

test('Un acuse adelantado pide reintento y un acuse repetido no degrada la entrega', async () => {
    let state = null;
    const handler = createHandler(k => env[k], async (url,opts) => {
        if (opts.method === 'GET') return Response.json(url.includes('locked_until') || state ? [{id:1}] : []);
        if (!state || !new URL(url).searchParams.get('delivery_status').slice(4,-1).split(',').includes(state)) {
            return Response.json([]);
        }
        state = JSON.parse(opts.body).delivery_status;
        return Response.json([{id:1}]);
    });
    const notify = status => handler(make('meta',payload({statuses:[{id:'wamid.early',status}]}),env.WA_APP_SECRET));
    assert.equal((await notify('delivered')).status,503);
    state = 'accepted';
    assert.equal((await notify('delivered')).status,200);
    assert.equal((await notify('sent')).status,200);
    assert.equal(state,'delivered');
});
