import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('El folio público empieza en 100 y reserva cada consecutivo de forma única', async()=>{
    const migration = await read('supabase/migrations/20261226100000_start_wash_prefolios_at_100.sql');
    assert.match(migration, /FOR n IN 100\.\.999 LOOP/);
    assert.match(migration, /day_code \|\| lpad\(n::text, 3, '0'\)/);
    assert.match(migration, /INSERT INTO private\.referral_suffixes \(suffix\) VALUES \(candidate\)\s+ON CONFLICT DO NOTHING/);
    assert.match(migration, /\^PRO\[0-9\]\{8,9\}\$/);
});

test('Un envío idéntico nuevo no reutiliza el id de idempotencia de un envío ya confirmado', async()=>{
    const form = await read('qr-prospecto.js');
    assert.match(form, /pending = undefined;\s+const message =/);
});

test('Concretado convierte PRO en CL y cotización/no concluido regresan a PRO', async()=>{
    const migration = await read('supabase/migrations/20261226120000_promote_concretado_wash_prospects.sql');
    assert.match(migration, /NEW\.status IN \('contactado', 'en_proceso'\)/);
    assert.match(migration, /NEW\.folio := 'CL' \|\| SUBSTRING\(NEW\.prefolio FROM 4\)/);
    assert.match(migration, /NEW\.status IN \('generado', 'no_concretado'\)[\s\S]*?NEW\.folio := NEW\.prefolio/);
    assert.match(migration, /status = 'contactado'[\s\S]*?folio = prefolio/);
});

test('La membresía carga el arte optimizado y ofrece descarga 4K con confirmación animada', async()=>{
    const {stat} = await import('node:fs/promises');
    const [page, css, script, ticketScript] = await Promise.all([
        read('gestoery-finalizar.html'), read('gestoery-finalizar.css'), read('gestoery-finalizar.js'), read('ticket.js')
    ]);
    assert.ok((await stat(new URL('../assets/images/membership-spartan-security.jpg', import.meta.url))).size < 300_000);
    assert.match(page, /rel="preload" as="image"/);
    assert.match(script, /buildCardCanvas\(3840\)/);
    assert.match(script, /image\/jpeg', \.86\)/);
    assert.match(page, /id="sendCardWhatsapp"/);
    assert.match(script, /https:\/\/wa\.me\/.*encodeURIComponent\(message\)/);
    assert.match(script, /data\.client_phone/);
    assert.match(css, /@keyframes switch-confirm/);
    assert.match(css, /@keyframes card-reveal/);
    assert.match(ticketScript, /classList\.add\('art-ready'\)/);
});
