import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../canje.js', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/20261226110000_redeem_wash_from_membership_card.sql', import.meta.url), 'utf8');
const cardCss = readFileSync(new URL('../membership-card.css', import.meta.url), 'utf8');
const cardRenderer = readFileSync(new URL('../gestoery-finalizar.js', import.meta.url), 'utf8');
const start = source.indexOf('function membershipTokenFromScan(text) {');
assert.notEqual(start, -1, 'El escáner debe extraer el token del QR de la tarjeta');
let depth = 0;
let end = -1;
for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}' && --depth === 0) {
        end = index + 1;
        break;
    }
}
assert.notEqual(end, -1, 'La función de clasificación debe cerrar correctamente');
const membershipTokenFromScan = new Function('location', `return (${source.slice(start, end)});`)(
    new URL('https://gestordeautos.com.mx/canje.html')
);

test('extrae el token del QR real de tarjeta con ticket.html#t=64hex', () => {
    const token = 'a'.repeat(64);
    assert.equal(membershipTokenFromScan(`https://gestordeautos.com.mx/ticket.html#t=${token}`), token);
    assert.equal(membershipTokenFromScan(`https://gestordeautos.com.mx/ticket.html?nombre=Joel&folio=CL261226100&alta=2026#t=${token}`), token);
});

test('rechaza sitios externos y tokens mal formados', () => {
    assert.equal(membershipTokenFromScan(`https://otro-sitio.example/ticket.html#t=${'a'.repeat(64)}`), null);
    assert.equal(membershipTokenFromScan('https://gestordeautos.com.mx/ticket.html#t=corto'), null);
    assert.equal(membershipTokenFromScan(`https://gestordeautos.com.mx/ticket.html?x=externo#t=${'a'.repeat(64)}`), null);
});

test('manda el QR estático al RPC único de canje y mantiene el control del servidor', () => {
    assert.match(source, /client\.rpc\('redeem_wash_card'/);
    assert.match(source, /data\.code !== 'VALID_REDEEMED_CARD'/);
    assert.match(source, /authorized\(cashier\)/);
    assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.redeem_wash_card\(TEXT\) TO authenticated/);
    assert.match(migration, /f\.expires_at\s*<=\s*ts/);
    assert.match(migration, /redeemed_at IS NULL/);
});

test('el QR de membresía es cuadrado e incluye campos de búsqueda manual', () => {
    assert.match(cardCss, /\.card-qr\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/s);
    assert.match(cardRenderer, /searchParams\.set\('nombre'/);
    assert.match(cardRenderer, /searchParams\.set\('folio'/);
    assert.match(cardRenderer, /searchParams\.set\('alta'/);
});
