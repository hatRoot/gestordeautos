import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../canje.js', import.meta.url), 'utf8');
const start = source.indexOf('function isMembershipCardQr(text) {');
assert.notEqual(start, -1, 'El escáner debe clasificar el QR de la tarjeta');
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
const isMembershipCardQr = new Function('location', `return (${source.slice(start, end)});`)(
    new URL('https://gestordeautos.com.mx/canje.html')
);

test('reconoce el QR real de tarjeta con ticket.html#t=64hex', () => {
    const token = 'a'.repeat(64);
    assert.equal(isMembershipCardQr(`https://gestordeautos.com.mx/ticket.html#t=${token}`), true);
});

test('rechaza sitios externos y tokens mal formados', () => {
    assert.equal(isMembershipCardQr(`https://otro-sitio.example/ticket.html#t=${'a'.repeat(64)}`), false);
    assert.equal(isMembershipCardQr('https://gestordeautos.com.mx/ticket.html#t=corto'), false);
});
